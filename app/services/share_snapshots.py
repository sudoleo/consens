"""Share-Snapshots: serverseitige Persistenz von Konsens-Ergebnissen.

Ablauf:
  1. Der Server legt das fertige Ergebnis als ``pending_results/{result_id}``
     ab (24h TTL), gebaut aus einem gespeicherten Turn: eine Agent-Antwort
     oder ein gespeicherter Consensus-Chat (``bookmarks.py``, share-result).
  2. POST /api/share kopiert das Pending-Ergebnis serverseitig nach
     ``shares/{share_id}``. Nur bei öffentlichen Agent-Antworten können
     zusätzlich vom Nutzer gewählte, neu kodierte Bildkopien dazukommen.

Öffentliche Payloads kommen aus ``public_share_payload()`` und auf der
Antwortseite zusätzlich ``shared_pictures()`` (Whitelist). ``owner_uid``,
Report-Zähler und Moderations-Flags verlassen den Server nie.
"""

from __future__ import annotations

import base64
import hashlib
import io
import ipaddress
import logging
import re
import secrets
import string
import unicodedata
from datetime import datetime, timedelta, timezone
from threading import BoundedSemaphore, RLock
from urllib.parse import parse_qsl, urlsplit

from cachetools import TTLCache
from firebase_admin import firestore
from google.api_core.exceptions import FailedPrecondition
from google.cloud.firestore_v1.base_query import FieldFilter

import app.core.config as cfg
from app.core import i18n
from app.core.observability import safe_exception
from app.core.security import db_firestore
from app.services import connect_access, drift_signal, link_credentials, opinion_map, persistence_guard, quote_refs
from app.services.review_places import places_of

PENDING_COLLECTION = "pending_results"
SHARES_COLLECTION = "shares"


def _where(collection, field: str, operator: str, value):
    """Use keyword filters without breaking lightweight Firestore doubles."""
    try:
        return collection.where(filter=FieldFilter(field, operator, value))
    except TypeError:
        return collection.where(field, operator, value)

# Hinweis Betrieb: Für pending_results sollte zusätzlich eine Firestore-
# TTL-Policy auf dem Feld "expires_at" konfiguriert werden; der periodische
# Retention-Task bleibt der anwendungsseitige Fallback.
PENDING_TTL_HOURS = 24
SHARE_DAILY_LIMIT = 20

MAX_QUESTION_CHARS = 2000
MAX_CONSENSUS_CHARS = 100_000
MAX_DIFFERENCES_TEXT_CHARS = 50_000
MAX_SOURCES = 50

# Ab so vielen anonymen Reports wird ein Share für die Admin-Review priorisiert.
# Reports ändern nie selbst `indexed`: anonyme Meldungen lassen sich
# nicht als unabhängig nachweisen, eine einzelne Person könnte sonst eine Seite
# durch wiederholtes Melden deindexieren. Deindexieren ist eine Moderations-
# entscheidung (moderate_share).
REPORT_REVIEW_THRESHOLD = 5

# Hard-Delete-Frist für widerrufene Shares (DSGVO-Zusage in den Rechtstexten).
REVOKED_RETENTION_DAYS = 30

# Bewusst ohne '-' und '_': die ID ist das letzte '-'-Segment der URL
# (/s/{slug}-{id}); ein Bindestrich in der ID würde das Parsen brechen.
_ID_ALPHABET = string.ascii_letters + string.digits
SHARE_ID_LENGTH = 16  # 62^16 ≈ 95 Bit – nicht erratbar (IDOR-Schutz)
_SHARE_ID_RE = re.compile(r"^[A-Za-z0-9]{%d}$" % SHARE_ID_LENGTH)

MAX_SLUG_CHARS = 60

PROVIDER_ORDER = tuple(cfg.PROVIDER_LABEL_BY_ID.values())
# Anzeige-Labels analog zu buildConsensusCitation() im Frontend -- dieselbe
# Quelle wie dort: die Provider-Registry.
PROVIDER_CITATION_LABELS = {
    provider.label: provider.citation_label for provider in cfg.PROVIDERS.values()
}
# Provider-Logos analog zum Model-Picker auf /app (static/icons/chat_icons/).
# Aus der Registry abgeleitet, damit neue Familien auch auf Share-Seiten ihr
# Icon erhalten, ohne hier eine zweite Anbieter-Liste pflegen zu muessen.
PROVIDERS_BY_LABEL = {provider.label: provider for provider in cfg.PROVIDERS.values()}
# Reverse-Map: Zitations-Label -> Provider-Key (Labels sind eindeutig).
_CITATION_LABEL_TO_PROVIDER = {v: k for k, v in PROVIDER_CITATION_LABELS.items()}
# Wortstamm einer Modell-ID -> Familie ("gpt" -> OpenAI, "gemma" -> Gemini).
# Alte Konsens-Seiten speichern direkte Modell-IDs ("gpt-5.6-luna"), die in
# keiner Admin-Liste mehr stehen; ihre Familie steckt nur noch in der ID.
_FAMILY_BY_MODEL_STEM = {
    re.match(r"[a-z]+", model_id).group(): provider.label
    for provider in cfg.PROVIDERS.values()
    for model_id in provider.required_models
}


def _retired_model_family(model_id):
    stem = re.match(r"[a-z]+", model_id) if "-" in model_id and " " not in model_id else None
    return _FAMILY_BY_MODEL_STEM.get(stem.group()) if stem else None

_UMLAUT_MAP = str.maketrans({
    "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss",
    "Ä": "ae", "Ö": "oe", "Ü": "ue",
})

_SOURCE_ID_RE = re.compile(r"^S?(\d{1,4})$", re.IGNORECASE)


class ShareError(Exception):
    """Fehler mit stabilem Code, den der Router auf HTTP-Status mappt."""

    def __init__(self, code, message, details=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details if isinstance(details, dict) else {}


def _utcnow():
    return datetime.now(timezone.utc)


def _clip(value, limit):
    text = str(value if value is not None else "").strip()
    if len(text) <= limit:
        return text
    return text[:limit].rstrip()


def generate_share_id():
    return "".join(secrets.choice(_ID_ALPHABET) for _ in range(SHARE_ID_LENGTH))


def stable_id(seed):
    """A share-shaped ID derived from ``seed``: same seed, same ID.

    Modulo 62^16 retains the same roughly 95-bit space as randomly generated
    browser shares; the seed itself cannot be read back from it.
    """
    number = int.from_bytes(
        hashlib.sha256(seed.encode("utf-8")).digest(), "big"
    ) % (len(_ID_ALPHABET) ** SHARE_ID_LENGTH)
    chars = []
    for _ in range(SHARE_ID_LENGTH):
        number, remainder = divmod(number, len(_ID_ALPHABET))
        chars.append(_ID_ALPHABET[remainder])
    return "".join(reversed(chars))


def share_id_for_api_run(run_id):
    """Stable, non-reversible public ID for one API run.

    The run ID itself stays private.
    """
    value = str(run_id or "").strip().lower()
    if len(value) != 32 or any(char not in "0123456789abcdef" for char in value):
        raise ShareError("not_found", "Run not found.")
    return stable_id("api-run-share:" + value)


def agent_pending_result_id(uid, chat_id, turn_id):
    """The pending result of one Agent answer, the same on every Share.

    A second Share (after a reload, from the chat list or under the answer)
    finds the same snapshot and the link for the chosen pictures. The chat ID
    is the owner's secret, so nobody else can derive it.
    """
    return stable_id(f"agent-turn-share:{uid}:{chat_id}:{turn_id}")


def is_valid_share_id(share_id):
    return bool(isinstance(share_id, str) and _SHARE_ID_RE.match(share_id))


def slugify_question(question):
    text = str(question or "").translate(_UMLAUT_MAP)
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    text = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if len(text) > MAX_SLUG_CHARS:
        text = text[:MAX_SLUG_CHARS]
        if "-" in text:
            text = text.rsplit("-", 1)[0]
    return text or "consensus"


def split_slug_id(slug_id):
    """Zerlegt '{slug}-{id}' – der Slug darf selbst Bindestriche enthalten."""
    raw = str(slug_id or "")
    if "-" not in raw:
        return "", raw
    slug, share_id = raw.rsplit("-", 1)
    return slug, share_id


def share_path(slug, share_id):
    return "/s/%s-%s" % (slug, share_id) if slug else "/s/%s" % share_id


def question_hash(question):
    normalized = re.sub(r"\s+", " ", str(question or "").strip().lower()).rstrip("?!. ")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _source_sort_key(source):
    match = _SOURCE_ID_RE.match(str(source.get("id") or ""))
    return int(match.group(1)) if match else 10_000


def sanitize_sources(model_sources):
    """Vereinigt die per-Modell-Quellen zu einer deduplizierten Liste.

    Die IDs ("S1", "S2", …) sind bereits die global nummerierten IDs aus dem
    Frontend, auf die sich die [S1]-Tags im Konsens-Markdown beziehen.
    Nur http(s)-URLs werden übernommen. Die Zahl der Quellen wird nicht
    abgeschnitten; Request-/Dokument-Bytebudgets begrenzen die Gesamtgröße.
    URL-Pfade bleiben case-sensitive, und verschiedene zitierte IDs derselben
    URL bleiben auflösbar, da dieser Sanitizer keine Antworttexte umschreibt.
    """
    from app.services.source_catalog import canonical_source_url

    if isinstance(model_sources, dict):
        ordered_keys = [k for k in PROVIDER_ORDER if k in model_sources]
        ordered_keys += [k for k in model_sources if k not in PROVIDER_ORDER]
        candidates = (item for key in ordered_keys
                      if isinstance(model_sources.get(key), list)
                      for item in model_sources[key])
    elif isinstance(model_sources, list):
        candidates = model_sources
    else:
        candidates = []

    sanitized = []
    seen_references = set()
    seen_ids = set()
    for item in candidates:
        if not isinstance(item, dict):
            continue
        url = _clip(item.get("url"), 2000)
        url_key = canonical_source_url(url)
        if not url_key:
            continue

        raw_id = _clip(item.get("id"), 10)
        id_match = _SOURCE_ID_RE.match(raw_id)
        source_id = "S%d" % int(id_match.group(1)) if id_match else ""
        reference_key = (source_id, url_key)
        if reference_key in seen_references:
            continue
        if source_id and source_id in seen_ids:
            source_id = ""

        seen_references.add(reference_key)
        if source_id:
            seen_ids.add(source_id)
        sanitized.append({
            "id": source_id,
            "title": _clip(item.get("title"), 300) or url,
            "url": url,
            "provider": _clip(item.get("provider"), 40),
        })

    sanitized.sort(key=_source_sort_key)
    return sanitized


# Modell-Label aus dem Client (Option-Text des Model-Pickers): nur harmlose
# Zeichen, insbesondere kein Komma – die Zitation joint mit ", ", ein Komma im
# Label könnte dort zusätzliche Modelle vortäuschen.
_MODEL_LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._:()/+&-]{0,79}$")


def sanitize_model_labels(model_labels, included_providers=None):
    """Labels nur für tatsächlich beteiligte Provider, sonst Provider-Fallback.

    Schlüssel außerhalb von included_providers werden verworfen (begrenzt
    damit auch die Anzahl), Werte gegen Zeichen-Whitelist + Längenlimit
    geprüft; ungültige Labels fallen still auf den Provider-Namen zurück.
    """
    if not isinstance(model_labels, dict):
        return {}
    allowed = set(PROVIDER_ORDER)
    if included_providers is not None:
        allowed &= {str(p) for p in included_providers}
    sanitized = {}
    for provider in PROVIDER_ORDER:
        if provider not in allowed:
            continue
        cleaned = clean_model_label(model_labels.get(provider))
        if cleaned:
            sanitized[provider] = cleaned
    return sanitized


def clean_model_label(label):
    """A model name fit for a public page and a citation, or ""."""
    if not isinstance(label, str):
        return ""
    cleaned = re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f]", "", label)).strip()
    # Der Option-Text aus dem Frontend trägt teils ein Badge-Suffix
    # (" · New", "• Pro"). Für die Zitation nur den reinen Modellnamen
    # behalten – sonst scheitert die Whitelist am "·" und der Name fiele
    # ganz auf den Provider-Namen zurück.
    cleaned = re.split(r"\s*[·•]\s*", cleaned, maxsplit=1)[0].strip()
    return cleaned if _MODEL_LABEL_RE.match(cleaned) else ""


def build_included_models(included_providers, model_labels=None):
    labels = sanitize_model_labels(model_labels, included_providers)
    included = {str(p) for p in (included_providers or [])}
    result = []
    for provider in PROVIDER_ORDER:
        if provider not in included:
            continue
        display = PROVIDER_CITATION_LABELS[provider]
        model_name = labels.get(provider)
        result.append("%s: %s" % (display, model_name) if model_name else display)
    return result


# Konsens-Engine-Key -> konkretes Modell (deterministisch, analog zu
# cfg.CONSENSUS_ENGINE_ALIASES). Der Snapshot speichert nur den Engine-Key,
# das konkrete Modell wird hier rekonstruiert – gilt auch für Alt-Snapshots.
# Deshalb Literale, wo cfg weitergezogen ist: eine Share-Seite nennt das
# Modell, das die Engine damals war, nicht den heutigen Alias.
_CONSENSUS_ENGINE_MODELS = {
    "OpenAI": "gpt-5.4-mini",
    "OpenAI-Pro": "gpt-5.5",
    "Mistral": cfg.DEFAULT_MISTRAL_MODEL,
    "Mistral-Pro": cfg.MISTRAL_PRO_MODEL,
    "Anthropic": "claude-haiku-4-5",
    "Anthropic-Pro": "claude-opus-4-8",
    "Gemini": cfg.GEMINI_FLASH_MODEL,
    "Gemini-Pro": "gemini-3.1-pro-preview",
    "DeepSeek": cfg.DEFAULT_DEEPSEEK_MODEL,
    "DeepSeek-Pro": cfg.DEEPSEEK_PRO_MODEL,
    "Grok": cfg.DEFAULT_GROK_MODEL,
    "Grok-Pro": cfg.GROK_PRO_MODEL,
    "Kimi": cfg.KIMI_BASE_MODEL,
    "Kimi-Pro": cfg.KIMI_PRO_MODEL,
    "GLM": cfg.GLM_BASE_MODEL,
    "GLM-Pro": cfg.GLM_PRO_MODEL,
    "Meta": cfg.MUSE_BASE_MODEL,
    "Meta-Pro": cfg.MUSE_PRO_MODEL,
    "Qwen": cfg.QWEN_BASE_MODEL,
    "Qwen-Pro": "qwen3.8-max-prime",
    "Xiaomi": cfg.MIMO_BASE_MODEL,
    "Xiaomi-Pro": cfg.MIMO_PRO_MODEL,
}


# Whose sign stands beside a model of the user's own plan.
PLANS = {name: cfg.PROVIDERS[plan.family].label for name, plan in connect_access.PLANS.items()}


def consensus_model_view(consensus_model, model_label=""):
    """Strukturierte Ansicht des Konsens-Modells (Icon + konkretes Modell).

    Der gespeicherte Wert ist ein Engine-Key wie "Anthropic" oder
    "Gemini-Pro"; daraus werden Provider (für das Logo), das konkrete Modell
    (lesbares Label) und das Pro-Flag rekonstruiert. Unbekannte Werte bleiben
    ohne Icon erhalten. Agent-Shares speichern den Namen ihres Modells mit
    (``answer_model_label``): ihr Modell-Slug ("anthropic/claude-sonnet-5.5")
    steht in keiner der beiden Tabellen.
    """
    raw = str(consensus_model or "").strip()
    if not raw:
        return None
    is_pro = raw.endswith("-Pro")
    base = raw[:-4] if is_pro else raw
    provider = base if base in PROVIDERS_BY_LABEL else None
    if provider is None:
        low = raw.lower()
        for key in PROVIDERS_BY_LABEL:
            if key.lower() in low:
                provider = key
                break
    model_id = _CONSENSUS_ENGINE_MODELS.get(raw)
    model_label = clean_model_label(model_label) or (cfg.get_model_label(model_id) if model_id else "")
    if not model_label and raw in cfg.MODEL_CONFIGS:
        # Agent runs store the model id itself ("gpt-5.6-luna"); the page
        # shows its label, as the list that names the same model "GPT-5.6
        # Luna" does.
        config = cfg.MODEL_CONFIGS[raw]
        model_label = config.label
        provider = provider or next(
            (key for key in PROVIDERS_BY_LABEL if key.lower() == str(config.provider or "").lower()),
            None,
        )
    elif not model_label and model_id is None and _retired_model_family(raw):
        # A model that has left the admin lists keeps the name and logo the
        # page showed while it was listed.
        model_label = cfg.get_model_label(raw)
        provider = provider or _retired_model_family(raw)
    return {
        "provider": provider or "",
        "label": PROVIDER_CITATION_LABELS.get(provider) if provider else raw,
        "model": model_label,
        "icon": PROVIDERS_BY_LABEL[provider].icon_url if provider else "",
        "pro": is_pro,
    }


def consulted_models_view(included_models):
    """Strukturierte Ansicht der konsultierten Modelle für die Share-Seite.

    Macht aus den flachen Zitations-Strings ("Anthropic Claude: opus-4")
    wieder Provider-Label, Modellname und passendes Logo, damit das Template
    je Anbieter ein Icon-Chip rendern kann. Unbekannte Einträge bleiben ohne
    Icon erhalten (graceful fallback).
    """
    view = []
    for entry in included_models or []:
        label, _, model_name = str(entry).partition(": ")
        label = label.strip()
        provider = _CITATION_LABEL_TO_PROVIDER.get(label)
        model_name = model_name.strip()
        if model_name and "-" in model_name and " " not in model_name:
            model_name = cfg.get_model_label(model_name)
        # "Google Gemini Gemini 3.5 Flash-Lite": a model name that already
        # carries the family needs no label in front.
        family_words = {word.lower() for word in re.findall(r"[A-Za-z]{3,}", label)}
        named = bool(model_name) and bool(family_words & {word.lower() for word in re.findall(r"[A-Za-z]{3,}", model_name)})
        view.append({
            "provider": provider or "",
            "label": label,
            "model": model_name,
            "display": model_name if named else " ".join(part for part in (label, model_name) if part),
            "icon": PROVIDERS_BY_LABEL[provider].icon_url if provider else "",
        })
    return view


def _sanitize_str_list(value, item_limit, max_items):
    if not isinstance(value, list):
        return []
    return [_clip(item, item_limit) for item in value[:max_items] if isinstance(item, str) and item.strip()]


def _coerce_bounded_int(value, lo, hi):
    if isinstance(value, bool):
        return lo
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return lo
    return max(lo, min(hi, parsed))


_RESOLVE_OUTCOMES = {"resolved", "standoff", "mutual_revision"}
_RESOLVE_DECISIONS = {"maintain", "revise", "error"}


def _sanitize_resolution(raw):
    """Whitelist der persistierten Resolve-Runde eines Widerspruchs.

    Übernimmt nur bekannte Outcomes/Decisions mit gekappten Texten; ohne
    verwertbares Ergebnis wird nichts persistiert (None)."""
    if not isinstance(raw, dict):
        return None
    outcome = str(raw.get("outcome") or "").strip()
    if outcome not in _RESOLVE_OUTCOMES:
        return None
    results = []
    for entry in (raw.get("results") or [])[:6]:
        if not isinstance(entry, dict) or not entry.get("model"):
            continue
        decision = str(entry.get("decision") or "").strip()
        if decision not in _RESOLVE_DECISIONS:
            decision = "error"
        results.append({
            "model": _clip(entry.get("model"), 40),
            "decision": decision,
            "position": _clip(entry.get("position"), 500),
            "reason": _clip(entry.get("reason"), 500),
        })
    if not results:
        return None
    return {"outcome": outcome, "results": results}


def sanitize_differences_data(data):
    """Whitelist-Validierung des strukturierten Differences-JSON.

    Übernimmt nur bekannte Schlüssel mit erwarteten Typen und kappt Längen –
    unbekannte Felder (oder API-Metadaten) gelangen nie in den Snapshot.
    """
    if not isinstance(data, dict):
        return None

    claims = []
    for claim in (data.get("claims") or [])[:80]:
        if not isinstance(claim, dict):
            continue
        anchor = _clip(claim.get("anchor"), 500)
        if not anchor:
            continue
        dissent = []
        for entry in (claim.get("dissent") or [])[:6]:
            if isinstance(entry, dict) and entry.get("model"):
                item = {
                    "model": _clip(entry.get("model"), 40),
                    "quote": _clip(entry.get("quote"), 500),
                }
                # The disputed words of the sentence: the app marks only them.
                target = _clip(entry.get("target"), 200)
                if target:
                    item["target"] = target
                dissent.append(item)
        sanitized_claim = {
            "anchor": anchor,
            "agree": _sanitize_str_list(claim.get("agree"), 40, 12),
            "dissent": dissent,
        }
        # Anzeigezustand des Coverage-Judges. Ohne ihn faellt ein duenn
        # belegter Satz im geteilten Snapshot auf den Support-Zustand zurueck
        # und behauptet mehr Rueckhalt, als der Lauf gemessen hat.
        coverage_state = _clip(claim.get("coverage"), 20)
        if coverage_state in {"supported", "split", "thin"}:
            sanitized_claim["coverage"] = coverage_state
        sentence_id = claim.get("sentence_id")
        occurrence = claim.get("anchor_occurrence")
        if isinstance(sentence_id, int) and not isinstance(sentence_id, bool) and 1 <= sentence_id <= 80:
            sanitized_claim["sentence_id"] = sentence_id
            sanitized_claim["anchor_occurrence"] = (
                occurrence if isinstance(occurrence, int)
                and not isinstance(occurrence, bool) and 0 <= occurrence < 80 else 0
            )
        claims.append(sanitized_claim)

    differences = []
    for diff in (data.get("differences") or [])[:20]:
        if not isinstance(diff, dict):
            continue
        claim_text = _clip(diff.get("claim"), 500)
        positions = []
        for position in (diff.get("positions") or [])[:6]:
            if not isinstance(position, dict):
                continue
            positions.append({
                "stance": _clip(position.get("stance"), 500),
                "models": _sanitize_str_list(position.get("models"), 40, 12),
                "quote": _clip(position.get("quote"), 500),
                **({"in_answer": True} if position.get("in_answer") is True else {}),
            })
        if not claim_text or not positions:
            continue
        entry = {
            "claim": claim_text,
            "consensus_anchor": _clip(diff.get("consensus_anchor"), 500),
            "type": _clip(diff.get("type"), 40),
            "severity": _clip(diff.get("severity"), 20),
            "positions": positions,
            "verify": _clip(diff.get("verify"), 500),
        }
        sentence_id = diff.get("sentence_id")
        occurrence = diff.get("anchor_occurrence")
        if isinstance(sentence_id, int) and not isinstance(sentence_id, bool) and 1 <= sentence_id <= 80:
            entry["sentence_id"] = sentence_id
            entry["anchor_occurrence"] = (
                occurrence if isinstance(occurrence, int)
                and not isinstance(occurrence, bool) and 0 <= occurrence < 80 else 0
            )
        # Ergebnis einer Resolve-Runde (Pro): bleibt am Widerspruch hängen,
        # damit Bookmarks den gelösten Zustand wieder anzeigen können.
        resolution = _sanitize_resolution(diff.get("resolution"))
        if resolution:
            entry["resolution"] = resolution
        differences.append(entry)

    result = {
        "claims": claims,
        "differences": differences,
        "best_model": _clip(data.get("best_model"), 40),
        "models_compared": _sanitize_str_list(data.get("models_compared"), 40, 12),
    }

    agreement = data.get("agreement")
    if isinstance(agreement, dict):
        result["agreement"] = {
            "score": (_coerce_bounded_int(agreement.get("score"), 0, 100)
                      if agreement.get("score") is not None else None),
            "level": _clip(agreement.get("level"), 20),
            "model_count": _coerce_bounded_int(agreement.get("model_count"), 0, 12),
            "major_contradictions": _coerce_bounded_int(agreement.get("major_contradictions"), 0, 50),
            "minor_contradictions": _coerce_bounded_int(agreement.get("minor_contradictions"), 0, 50),
            "emphases": _coerce_bounded_int(agreement.get("emphases"), 0, 50),
        }
        for field in ("scored_claims", "thin_claims", "total_claims", "coverage_percent"):
            if field in agreement:
                result["agreement"][field] = _coerce_bounded_int(agreement[field], 0, 100 if field == "coverage_percent" else 10000)
        if agreement.get("coverage_status") in {"insufficient", "limited", "sufficient"}:
            result["agreement"]["coverage_status"] = agreement["coverage_status"]
            result["agreement"]["evidence_incomplete"] = bool(agreement.get("evidence_incomplete"))
            if agreement["coverage_status"] == "insufficient":
                result["agreement"]["score"] = None
                result["agreement"]["level"] = "insufficient"

    for field, keys in (
        ("evidence_coverage", ("unindexed_sentences", "truncated_answers")),
        ("analysis_runtime", ("attempts", "duration_ms")),
    ):
        if isinstance(data.get(field), dict):
            result[field] = {key: _coerce_bounded_int(data[field].get(key), 0, 1_000_000) for key in keys}

    # Judge-Metadaten (Provider/Modell/Stufe, keine Texte): bleiben im
    # Snapshot, damit Bookmarks/Shares die Judge-Fußnote anzeigen können.
    judges = data.get("judges")
    if isinstance(judges, dict):
        sanitized_judges = {}
        for role in ("differences", "adjudicator", "coverage"):
            entry = judges.get(role)
            if isinstance(entry, dict) and entry.get("provider"):
                sanitized_judges[role] = {
                    "provider": _clip(entry.get("provider"), 40),
                    "model": _clip(entry.get("model"), 80),
                    "tier": _clip(entry.get("tier"), 20),
                }
                for key in ("attempts", "duration_ms", "sentences", "covered", "repaired", "missing"):
                    if key in entry:
                        sanitized_judges[role][key] = _coerce_bounded_int(entry[key], 0, 1_000_000)
        if sanitized_judges:
            result["judges"] = sanitized_judges

    return result


def _quality_limit(key, fallback):
    try:
        value = int(cfg.LIMITS.get(key, fallback))
    except (TypeError, ValueError):
        return fallback
    return value if value >= 0 else fallback


def compute_index_eligible(question, consensus_md, sources, included_models):
    """Qualitätsfilter aus der limits-Config (Admin-UI); nur Eligibility-
    Anzeige – ``indexed`` setzt ausschließlich der Admin."""
    question = str(question or "")
    return bool(
        len(str(consensus_md or "")) >= _quality_limit("share_min_consensus_chars", 600)
        and len(sources or []) >= _quality_limit("share_min_sources", 2)
        and len(included_models or []) >= _quality_limit("share_min_models", 3)
        and _quality_limit("share_question_min_chars", 15)
            <= len(question)
            <= _quality_limit("share_question_max_chars", 300)
    )


def _sanitize_pending_model_responses(model_responses):
    if not isinstance(model_responses, dict):
        return {}
    limit = cfg.get_consensus_answer_char_limit()
    return {
        provider: _clip(model_responses.get(provider), limit)
        for provider in PROVIDER_ORDER
        if provider in model_responses
    }


def build_pending_result(uid, question, consensus_md, differences_data,
                         differences_text, model_sources, included_providers,
                         model_labels, consensus_model, model_responses=None, answer_provenance=None):
    """Baut das pending_results-Dokument; None, wenn Pflichtfelder fehlen."""
    question = _clip(link_credentials.strip(str(question or "")), MAX_QUESTION_CHARS)
    consensus_md = link_credentials.strip(quote_refs.strip(consensus_md)).strip()
    if not uid or not question or not consensus_md:
        return None
    if len(consensus_md) > MAX_CONSENSUS_CHARS:
        consensus_md = consensus_md[:MAX_CONSENSUS_CHARS].rstrip() + "\n\n*[truncated]*"

    payload = {
        "schema_version": 1,
        "owner_uid": uid,
        "question": question,
        "consensus_md": consensus_md,
        "differences_data": link_credentials.strip_all(sanitize_differences_data(differences_data)),
        "differences_text": link_credentials.strip(_clip(differences_text, MAX_DIFFERENCES_TEXT_CHARS)),
        "sources": link_credentials.strip_all(sanitize_sources(model_sources)),
        "included_models": build_included_models(included_providers, model_labels),
        "consensus_model": _clip(consensus_model, 80),
        "answered_at": _utcnow().isoformat(),
    }
    sanitized_responses = _sanitize_pending_model_responses(model_responses)
    if sanitized_responses:
        payload["model_responses"] = sanitized_responses
    if answer_provenance in {"developer", "byok"}:
        # "byok" answers came from the user's own key; such results
        # are flagged so that model rankings can leave them out.
        payload["answer_provenance"] = answer_provenance
    return payload


# Shares of an Agent answer carry this mode; Consensus shares have no
# `answer_mode` at all.
AGENT_ANSWER_MODE = "agent"
# An answer from the person's own computer (connect_share.py): consens did not
# produce it, and its page says so.
ORIGIN_PLAN = "plan"


def origin_of(turn):
    """ORIGIN_PLAN for an answer from the person's own computer, also where the
    conversation went on at consens (carried_chats.py) or in a branch of it.
    Everything that makes an answer public asks here: such a page shows only
    the words its author saw and confirmed."""
    model = str(turn.get("consensus_model") or "")
    return ORIGIN_PLAN if turn.get("answer_origin") == ORIGIN_PLAN or model.startswith("plan:") else ""


def has_origin_plan(turns):
    """Whether a chat's turns hold such an answer."""
    return any(True for _ in _where(turns, "answer_origin", "==", ORIGIN_PLAN).limit(1).stream())


# The reviewers' notes a share carries: the kinds of
# agent_audit.KINDS, most serious first, and bounds on what the page shows.
REVIEW_KINDS = ("wrong", "doubtful", "incomplete")
MAX_REVIEW_NOTES = 40
MAX_REVIEW_ITEMS = 12
MAX_REVIEW_SENTENCE_CHARS = 1000
MAX_REVIEW_NOTE_CHARS = 600
MAX_REVIEW_SOURCE_CHARS = 1000
MAX_WITHHELD_NOTES = 1000


# A reviewer saw what the agent saw, the user's workspace and its browser
# included: a share links no page that only the user's own machine or
# network reaches, and no address that carries a credential.
_PRIVATE_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet",
                          ".flycast", ".sprites.dev", ".sprites.app")
_SECRET_PARAM = re.compile(r"token|key|sig|secret|passw|auth|session|credential|code", re.IGNORECASE)


def _public_host(host):
    host = (host or "").rstrip(".")
    if "." not in host or host.endswith(_PRIVATE_HOST_SUFFIXES):
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        return True


def reachable_link(value):
    """A link of an answer from consens, else "" where only the author's own
    machine or network answers."""
    url = str(value or "")
    try:
        parts = urlsplit(url)
        return "" if parts.scheme in {"http", "https"} and not _public_host(parts.hostname) else url
    except ValueError:
        return ""


def public_link(value):
    """A public http(s) link of a note or of a chat on the user's computer, else "": no credentials, no IP
    address, no local or internal host, no other port, no secret in the
    query. Sign-in details behind its "#" are cut off."""
    url = link_credentials.strip_fragment(str(value or "").strip())
    if not url or len(url) > MAX_REVIEW_SOURCE_CHARS:
        return ""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return ""
    if (parts.scheme not in {"http", "https"} or parts.username or parts.password
            or port not in {None, 80, 443} or not _public_host(parts.hostname)):
        return ""
    if any(_SECRET_PARAM.search(name) for name, _ in parse_qsl(parts.query, keep_blank_values=True)):
        return ""
    return url


def sanitize_review_notes(value):
    """The reviewers' notes of a share in their one shape, or None.

    ``{"reviewers": [{"provider", "model"?}], "notes": [{"sentence", "kind",
    "items": [{"provider", "kind", "note", "source"?}]}]}``: who reviewed,
    and per marked sentence of the answer (in its order) what each noted.
    ``instructed``: the reviewers read the author's own instructions
    (agent_audit.AnswerAudit.instructions); the page says so, never what
    they were.
    Built from the turn (build_agent_pending_result) and read back the
    same way, so a stored document can hold nothing else.
    """
    if not isinstance(value, dict):
        return None
    reviewers = []
    for row in value.get("reviewers") or []:
        if not isinstance(row, dict):
            continue
        provider = str(row.get("provider") or "")
        if provider not in PROVIDER_ORDER or any(item["provider"] == provider for item in reviewers):
            continue
        model = clean_model_label(row.get("model"))
        reviewers.append({"provider": provider, **({"model": model} if model else {})})
    if not reviewers:
        return None
    notes = []
    for note in value.get("notes") or []:
        if not isinstance(note, dict) or len(notes) >= MAX_REVIEW_NOTES:
            continue
        items = []
        for item in note.get("items") or []:
            if not isinstance(item, dict) or len(items) >= MAX_REVIEW_ITEMS:
                continue
            provider, kind = str(item.get("provider") or ""), item.get("kind")
            text = link_credentials.strip(_clip(item.get("note"), MAX_REVIEW_NOTE_CHARS))
            if provider not in PROVIDER_ORDER or kind not in REVIEW_KINDS or not text:
                continue
            source = public_link(item.get("source"))
            items.append({"provider": provider, "kind": kind, "note": text, **({"source": source} if source else {})})
        sentence = link_credentials.strip(_clip(note.get("sentence"), MAX_REVIEW_SENTENCE_CHARS))
        if sentence and items:
            kind = min((item["kind"] for item in items), key=REVIEW_KINDS.index)
            notes.append({"sentence": sentence, "kind": kind, "items": items})
    # How many marks stay in the app (_agent_review_notes): the page must not
    # call the answer unobjected then.
    withheld = value.get("withheld")
    withheld = min(withheld, MAX_WITHHELD_NOTES) if type(withheld) is int and withheld > 0 else 0
    return {"reviewers": reviewers, "notes": notes, **({"withheld": withheld} if withheld else {}),
            **({"instructed": True} if value.get("instructed") is True else {})}


def _agent_review_notes(review, text):
    """The reviewers' notes on this exact answer, for its share; None without.

    Only marks the reviewers placed on sentences of the answer: a mark on the
    work or one whose quote the answer does not hold stays in the app, since
    it may tell what the run read or did. A mark on the work names its log
    entry (the reviewers' prompt), even where its quote also stands in the
    answer. Nothing when the review belongs to another text or did not end
    with a final round (a stop, every reviewer failed). ``withheld`` counts
    the marks left out: the page then says nothing of an answer nobody
    objected to.
    """
    review = review if isinstance(review, dict) else {}
    audit = review.get("audit") if isinstance(review.get("audit"), dict) else {}
    if (review.get("mode") != "audit" or review.get("status") not in {"succeeded", "partial"}
            or review.get("answer_hash") != hashlib.sha256(text.encode("utf-8")).hexdigest()
            or not isinstance(audit.get("claims"), list)):
        return None
    # One note per place, as the chat counts them (review_places.py): a mark
    # over several sentences is one note under all of its words.
    on_answer = {**audit, "claims": [
        {**claim, "dissent": [item for item in claim.get("dissent") or [] if isinstance(item, dict) and not item.get("entry")]}
        for claim in audit["claims"] if isinstance(claim, dict)]}
    notes = [{
        "sentence": " ".join(str(claim.get("anchor") or "") for claim in place["claims"]),
        # Each reviewer's mark names its family (agent_audit.place_marks).
        "items": [{"provider": item.get("model"), "kind": item.get("kind"), "note": item.get("note"),
                   "source": item.get("source")} for item in place["items"]],
    } for place in places_of(on_answer) if place["claims"]]
    withheld = sum(isinstance(item, dict) and bool(item.get("entry"))
                   for claim in audit["claims"] if isinstance(claim, dict) for item in claim.get("dissent") or [])
    withheld += sum(isinstance(item, dict) for key in ("unplaced", "process")
                    for item in (audit.get(key) if isinstance(audit.get(key), list) else []))
    noted = {item["provider"] for note in notes for item in note["items"]}
    reviewers = [{"provider": row.get("provider_label"),
                  "model": (row.get("model") if isinstance(row.get("model"), dict) else {}).get("label")}
                 for row in audit.get("reviewers") or []
                 if isinstance(row, dict) and (row.get("status") == "completed" or row.get("provider_label") in noted)]
    return sanitize_review_notes({"reviewers": reviewers, "notes": notes, "withheld": withheld,
                                  "instructed": audit.get("instructed")})


def _agent_share_basis(review, text):
    """The comparison an Agent share shows, and its check of this exact text.

    The app marks an answer with its first comparison (agent-review.js); the
    share takes the first one whose check of this text found something to
    show, else the first one. A check bound to another text or to other
    answers (its hashes, below) counts as none. Only turns saved in the
    retired comparison mode have such checks: its judges.
    """
    review = review if isinstance(review, dict) else {}
    if review.get("mode") == "audit":
        # Audit mode: the models the agent asked (compare_models)
        # answered its own question, not the user's. The
        # reviewers checked the answer: the share shows their notes
        # (_agent_review_notes) instead of a comparison.
        return None, None
    comparisons = [
        comparison for comparison in review.get("comparisons") or []
        if isinstance(comparison, dict) and comparison.get("answers")
    ]
    if not comparisons:
        return None, None
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    checks = {
        str(check.get("comparison_id")): check
        for check in review.get("checks") or [] if isinstance(check, dict)
    }

    def bound(comparison):
        check = checks.get(str(comparison.get("id")))
        if (check and review.get("answer_hash") == digest
                and check.get("answer_hash") == digest
                and check.get("basis_hash") == comparison.get("basis_hash")):
            return check
        return None

    chosen = next(
        (c for c in comparisons if isinstance((bound(c) or {}).get("differences_data"), dict)),
        comparisons[0],
    )
    return chosen, bound(chosen)


def made_images(data) -> int:
    """How many pictures the agent made for this answer (create_image,
    agent_runs.finish_run). The private originals stay with the chat."""
    count = data.get("made_images")
    return count if type(count) is int and 0 < count < 100 else 0


def build_agent_pending_result(uid, turn, *, question=None):
    """The pending result of one completed Agent turn; None without an answer
    and for one from the person's own computer (origin_of): that one is built
    from what they confirmed (connect_share.py). ``question``: its public
    wording where that is not the whole message.

    Everything comes from the server-written turn: the question, the agent's
    answer, the sources it and its comparison models cited, and the
    reviewers' notes on this exact text (_agent_review_notes). A turn
    saved in the retired comparison mode brings the models of its comparison
    and their check of this exact text instead. A direct answer, or one whose check was off, has none of these,
    and the page leaves them out.
    """
    if (not isinstance(turn, dict) or turn.get("execution_mode") != "agent"
            or turn.get("status") != "completed" or origin_of(turn)):
        return None
    text = turn.get("consensus") if isinstance(turn.get("consensus"), str) else ""
    comparison, check = _agent_share_basis(turn.get("agent_review"), text)
    providers, labels, responses = [], {}, {}
    for answer in (comparison or {}).get("answers") or []:
        # A late answer arrived after the agent started writing: it is no
        # part of the answer, nor of its check.
        if not isinstance(answer, dict) or answer.get("late"):
            continue
        provider = str(answer.get("provider_label") or "")
        if provider not in PROVIDER_ORDER or provider in providers:
            continue
        providers.append(provider)
        model = answer.get("model") if isinstance(answer.get("model"), dict) else {}
        if model.get("label"):
            labels[provider] = model["label"]
        responses[provider] = str(answer.get("text") or "")
    differences_data = None
    if check and check.get("status") in {"succeeded", "partial"}:
        differences_data = check.get("differences_data")
    payload = build_pending_result(
        uid, turn.get("question") if question is None else question, text, differences_data, "",
        turn.get("sources") or [], providers, labels,
        turn.get("consensus_model"), model_responses=responses,
    )
    if payload is None:
        return None
    payload["answer_mode"] = AGENT_ANSWER_MODE
    review_notes = _agent_review_notes(turn.get("agent_review"), text)
    if review_notes:
        payload["review_notes"] = review_notes
    if made_images(turn):
        payload["made_images"] = made_images(turn)
    settings = turn.get("agent_settings") if isinstance(turn.get("agent_settings"), dict) else {}
    label = clean_model_label(settings.get("label"))
    if label:
        payload["answer_model_label"] = label
    completed_at = turn.get("completed_at")
    if isinstance(completed_at, datetime):
        payload["answered_at"] = completed_at.isoformat()
    return payload


def save_pending_result(payload, db=None, result_id=None):
    """Store a pending result; returns its ID.

    With a given ``result_id`` (``agent_pending_result_id``) a still valid
    result of the same owner stays as it is, together with the public link
    it already backs.
    """
    db = db if db is not None else db_firestore
    # A random ID is new by construction and costs no read.
    stable = bool(result_id)
    result_id = result_id or generate_share_id()
    doc = dict(payload)
    doc["vote_subject_id"] = str(doc.get("vote_subject_id") or result_id)
    doc["created_at"] = firestore.SERVER_TIMESTAMP
    doc["expires_at"] = _utcnow() + timedelta(hours=PENDING_TTL_HOURS)
    owner_uid = str(doc.get("owner_uid") or "").strip()
    if not owner_uid:
        raise ValueError("owner_uid must not be empty")
    result_ref = db.collection(PENDING_COLLECTION).document(result_id)

    def persist(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=owner_uid,
            db=db,
            transaction=transaction,
        )
        if stable:
            current = result_ref.get(transaction=transaction)
            existing = current.to_dict() if current.exists else None
            if (existing and existing.get("owner_uid") == owner_uid
                    and _pending_expiry_is_valid(existing.get("expires_at"))):
                return
            # Expired or gone, the answer still has its links.
            doc.update(_active_share_backlinks(db, owner_uid, result_id))
        transaction.set(result_ref, doc)

    _run_transaction(db, persist)
    return result_id


def _active_share_backlinks(db, uid, result_id) -> dict:
    """The links a stable result backed before it expired, by their source.

    A pending result lives PENDING_TTL_HOURS and an expired one is dropped on
    the next Share; without its backlinks, sharing the same answer again would
    make a second public link. Read only when the result is prepared anew.
    """
    backlinks = {}
    try:
        query = _where(db.collection(SHARES_COLLECTION), "source_result_id", "==", result_id)
        for snapshot in query.select(["owner_uid", "status", "visibility", "picture_key"]).stream():
            share = snapshot.to_dict() or {}
            if share.get("owner_uid") != uid or share.get("status") != "active":
                continue
            if key := share.get("picture_key"):
                backlinks.setdefault(f"picture_share_{key}", snapshot.id)
                continue
            visibility = str(share.get("visibility") or "public")
            backlinks.setdefault(f"{visibility}_share_id", snapshot.id)
            if visibility == "public":
                backlinks.setdefault("share_id", snapshot.id)
    except Exception as exc:
        # A partial lookup would charge the next retry for another link.
        logging.warning("share backlink lookup failed category=%s", safe_exception(exc))
        raise
    return backlinks


def pending_result_is_available(uid, result_id, db=None):
    """Return whether a pending result can still be reused by its owner."""
    if not uid or not is_valid_share_id(result_id):
        return False
    db = db if db is not None else db_firestore
    snap = db.collection(PENDING_COLLECTION).document(result_id).get()
    if not snap.exists:
        return False
    pending = snap.to_dict() or {}
    if pending.get("owner_uid") != uid:
        return False
    return _pending_expiry_is_valid(pending.get("expires_at"))


def _pending_expiry_is_valid(value, *, now=None) -> bool:
    """Pending provenance is valid only with a timezone-aware future TTL."""
    if not isinstance(value, datetime) or value.tzinfo is None:
        return False
    current = now or _utcnow()
    return value.astimezone(timezone.utc) >= current.astimezone(timezone.utc)


def get_pending_result(uid, result_id, db=None) -> dict | None:
    """Return one unexpired owner-bound pending result."""
    if not pending_result_is_available(uid, result_id, db=db):
        return None
    db = db if db is not None else db_firestore
    snap = db.collection(PENDING_COLLECTION).document(result_id).get()
    if not snap.exists:
        return None
    return {"id": result_id, **(snap.to_dict() or {})}


def consume_daily_share_quota(uid, db=None, limit=SHARE_DAILY_LIMIT):
    """Firestore-Zähler pro UID und Tag (slowapi kann nur IP/in-memory)."""
    db = db if db is not None else db_firestore
    ref = db.collection("users").document(uid).collection("counters").document("shares_daily")
    today = _utcnow().strftime("%Y-%m-%d")
    transaction = db.transaction()

    @firestore.transactional
    def _consume(tx):
        snap = ref.get(transaction=tx)
        data = snap.to_dict() if snap.exists else {}
        data = data or {}
        count = data.get("count", 0) if data.get("date") == today else 0
        if not isinstance(count, int) or count < 0:
            count = 0
        if count >= limit:
            return False
        tx.set(ref, {"date": today, "count": count + 1})
        return True

    return _consume(transaction)


def _run_transaction(db, operation):
    """Run one Firestore transaction with the lightweight test seam."""
    fake_runner = getattr(db, "run_transaction", None)
    if callable(fake_runner):
        return fake_runner(operation)
    transaction = db.transaction(max_attempts=12)

    @firestore.transactional
    def run(tx):
        return operation(tx)

    return run(transaction)


def _daily_share_quota_ref(db, uid):
    return (
        db.collection("users").document(uid).collection("counters")
        .document("shares_daily")
    )


def _consume_share_quota_in_transaction(
    transaction, quota_ref, *, today: str, limit: int
):
    snapshot = quota_ref.get(transaction=transaction)
    data = snapshot.to_dict() if snapshot.exists else {}
    data = data or {}
    count = data.get("count", 0) if data.get("date") == today else 0
    if not isinstance(count, int) or count < 0:
        count = 0
    if count >= limit:
        raise ShareError(
            "quota_exceeded",
            "Daily share limit reached. Please try again tomorrow.",
        )
    transaction.set(quota_ref, {"date": today, "count": count + 1})


def get_share(share_id, db=None):
    if not is_valid_share_id(share_id):
        return None
    db = db if db is not None else db_firestore
    snap = db.collection(SHARES_COLLECTION).document(share_id).get()
    if not snap.exists:
        return None
    return snap.to_dict() or {}


# In-Process-TTL-Cache für die öffentliche /s/-Seite. Misses werden nicht
# gecacht, damit frisch erstellte Shares sofort sichtbar sind; Revoke/Block/
# Moderation invalidieren explizit, aber nur im eigenen Prozess. Ein anderer
# Worker sieht einen Widerruf deshalb erst nach Ablauf der TTL: sie ist Teil
# der zugesagten maximalen Widerrufsverzögerung und muss zusammen
# mit den HTTP-Cache-Headern in app/api/routers/share.py darunter bleiben.
SHARE_CACHE_TTL_SECONDS = 60
# Längste Zeit, die eine widerrufene öffentliche Seite über consens.io noch
# ausgeliefert werden darf (Server-Cache + Browser/Proxy-Cache). Die Rechtstexte
# sagen "within a few minutes".
PUBLIC_REVOCATION_MAX_DELAY_SECONDS = 300
# Bound the extra memory taken by image copies to at most 64 full sets.
_share_cache = TTLCache(maxsize=1024, ttl=SHARE_CACHE_TTL_SECONDS,
                        getsizeof=lambda data: 16 if data.get("picture_copies") else 1)
# Dedup-Canonical-Lookups (question_hash -> Ziel oder None) separat cachen;
# jede Moderation kann Canonical-Ziele ändern, daher wird er mit invalidiert.
_canonical_cache = TTLCache(maxsize=1024, ttl=SHARE_CACHE_TTL_SECONDS)
# "Verwandte Fragen": gemeinsamer Kandidatenbestand, bei Moderation invalidiert.
RELATED_CACHE_TTL_SECONDS = 900
# A single compact indexed pool serves different share pages. Serialize fills
# with invalidation so a concurrent moderation cannot refill stale candidates.
_related_candidates_cache = TTLCache(maxsize=8, ttl=RELATED_CACHE_TTL_SECONDS)
_related_cache_lock = RLock()
# Öffentliche /questions-Hub-Seite: eine Liste für alle Besucher, daher ein
# einzelner Cache-Eintrag; bei Moderation mit-invalidiert.
_hub_cache = TTLCache(maxsize=1, ttl=RELATED_CACHE_TTL_SECONDS)


def get_share_cached(share_id, db=None):
    if share_id in _share_cache:
        return _share_cache[share_id]
    data = get_share(share_id, db=db)
    if data is not None:
        _share_cache[share_id] = data
    return data


def invalidate_share_cache(share_id=None):
    if share_id is None:
        _share_cache.clear()
    else:
        _share_cache.pop(share_id, None)
    _canonical_cache.clear()
    with _related_cache_lock:
        _related_candidates_cache.clear()
    _hub_cache.clear()
    _live_watch_cache.clear()


SHARE_VISIBILITIES = {"public", "private"}


def validate_share_visibility(value):
    visibility = str(value or "public").strip().lower()
    if visibility not in SHARE_VISIBILITIES:
        raise ShareError("bad_request", "Visibility must be public or private.")
    return visibility


def _build_share_document(
    uid,
    payload,
    *,
    visibility,
    source_result_id="",
    source_api_run_id="",
    publication_source="",
):
    payload = link_credentials.strip_all(payload)
    question = payload.get("question") or ""
    consensus_md = payload.get("consensus_md") or ""
    sources = payload.get("sources") or []
    included_models = payload.get("included_models") or []
    document = {
        "schema_version": 1,
        "slug": slugify_question(question),
        "status": "active",
        "question": question,
        "consensus_md": consensus_md,
        "differences_data": payload.get("differences_data"),
        "differences_text": payload.get("differences_text") or "",
        "sources": sources,
        "included_models": included_models,
        "consensus_model": payload.get("consensus_model") or "",
        "answered_at": payload.get("answered_at") or "",
        "created_at": firestore.SERVER_TIMESTAMP,
        "question_hash": question_hash(question),
        "owner_uid": uid,
        "visibility": visibility,
        "index_eligible": compute_index_eligible(
            question, consensus_md, sources, included_models
        ),
        "indexed": False,
        "reports_count": 0,
    }
    if payload.get("answer_mode") == AGENT_ANSWER_MODE:
        document["answer_mode"] = AGENT_ANSWER_MODE
        if payload.get("answer_model_label"):
            document["answer_model_label"] = clean_model_label(payload["answer_model_label"])
        review_notes = sanitize_review_notes(payload.get("review_notes"))
        if review_notes:
            document["review_notes"] = review_notes
        if made_images(payload):
            document["made_images"] = made_images(payload)
        if payload.get("answer_origin") == ORIGIN_PLAN:
            document["answer_origin"] = ORIGIN_PLAN
    if source_result_id:
        document["source_result_id"] = source_result_id
    if source_api_run_id:
        document["source_api_run_id"] = source_api_run_id
    if publication_source:
        document["publication_source"] = _clip(publication_source, 40)
    return document


def create_share_from_api_run(uid, run, db=None, consume_quota=None):
    """Publish one succeeded API run as an immutable public share.

    The share ID is deterministic per API run, making sequential retries
    idempotent without extending the browser pending-result retention window.
    """
    db = db if db is not None else db_firestore
    if not isinstance(run, dict) or run.get("uid") != uid:
        raise ShareError("not_found", "Run not found.")
    if run.get("status") != "succeeded":
        raise ShareError("run_not_succeeded", "Only succeeded runs can be published.")
    result = run.get("result")
    if not isinstance(result, dict):
        raise ShareError("bad_result", "The run has no publishable result.")

    run_id = str(run.get("run_id") or "")
    share_id = share_id_for_api_run(run_id)
    answers = result.get("model_answers")
    answers = answers if isinstance(answers, list) else []
    included_providers = []
    model_labels = {}
    model_sources = {}
    model_responses = {}
    for answer in answers:
        if not isinstance(answer, dict):
            continue
        provider = str(answer.get("provider") or "").strip()
        if provider not in PROVIDER_ORDER or provider in included_providers:
            continue
        included_providers.append(provider)
        model_labels[provider] = str(answer.get("model") or provider)
        model_responses[provider] = str(answer.get("response") or "")
        sources = answer.get("sources")
        model_sources[provider] = sources if isinstance(sources, list) else []

    request = run.get("request") if isinstance(run.get("request"), dict) else {}
    plan = run.get("model_plan") if isinstance(run.get("model_plan"), dict) else {}
    payload = build_pending_result(
        uid,
        request.get("question"),
        result.get("consensus_response"),
        result.get("differences_data"),
        result.get("differences"),
        model_sources,
        included_providers,
        model_labels,
        plan.get("consensus_model"),
        model_responses,
    )
    if payload is None:
        raise ShareError("bad_result", "The run has no publishable result.")
    succeeded_at = run.get("succeeded_at")
    if isinstance(succeeded_at, datetime):
        payload["answered_at"] = succeeded_at.isoformat()

    share_doc = _build_share_document(
        uid,
        payload,
        visibility="public",
        source_api_run_id=run_id,
    )
    share_ref = db.collection(SHARES_COLLECTION).document(share_id)
    quota_ref = _daily_share_quota_ref(db, uid)
    today = _utcnow().strftime("%Y-%m-%d")

    def publish(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        existing_snapshot = share_ref.get(transaction=transaction)
        existing = existing_snapshot.to_dict() if existing_snapshot.exists else None
        if existing is not None:
            if (
                existing.get("owner_uid") != uid
                or existing.get("source_api_run_id") != run_id
            ):
                raise ShareError("conflict", "The publication ID is already in use.")
            if existing.get("status") != "active":
                raise ShareError(
                    "share_not_active",
                    "This run's published page is no longer active.",
                )
            return {
                "share_id": share_id,
                "slug": existing.get("slug") or "",
                "created": False,
                "visibility": "public",
            }

        if consume_quota is not None:
            if not consume_quota():
                raise ShareError(
                    "quota_exceeded",
                    "Daily share limit reached. Please try again tomorrow.",
                )
        else:
            _consume_share_quota_in_transaction(
                transaction,
                quota_ref,
                today=today,
                limit=SHARE_DAILY_LIMIT,
            )
        transaction.set(share_ref, share_doc)
        return {
            "share_id": share_id,
            "slug": share_doc["slug"],
            "created": True,
            "visibility": "public",
        }

    return _run_transaction(db, publish)


_JPEG_PREFIX = "data:image/jpeg;base64,"
_MAX_PICTURES = 20
_MAX_PICTURE_BYTES = 400 * 1024
_MAX_PICTURE_EDGE = 1600
# Leave room under Firestore’s 1 MiB for nested fields, moderation and reports.
# The JSON estimate does not include binary data.
_SHARE_BUDGET = 900_000
# Limit full-resolution pixel buffers across simultaneous share requests.
_picture_slots = BoundedSemaphore(2)
_PICTURE_ERROR = "These pictures couldn’t be shared. Try fewer pictures or share the answer without them."


def _picture_target(data):
    return (data.get("answer_mode") == AGENT_ANSWER_MODE and not data.get("watch_id")
            and not data.get("latest_watch_run_id") and not data.get("awaiting_first_watch_run"))


def _picture_copies(pictures):
    if pictures == ():
        return []
    if not isinstance(pictures, list) or len(pictures) > _MAX_PICTURES:
        raise ShareError("invalid_pictures", _PICTURE_ERROR)
    if not pictures:
        return []

    from PIL import Image
    remaining = _MAX_PICTURE_BYTES
    originals = []
    for value in pictures:
        if (not isinstance(value, str) or not value.startswith(_JPEG_PREFIX)
                or len(value) > len(_JPEG_PREFIX) + 4 * ((remaining + 2) // 3)):
            raise ShareError("invalid_pictures", _PICTURE_ERROR)
        try:
            raw = base64.b64decode(value[len(_JPEG_PREFIX):], validate=True)
        except ValueError as exc:
            raise ShareError("invalid_pictures", _PICTURE_ERROR) from exc
        remaining -= len(raw)
        if remaining < 0:
            raise ShareError("invalid_pictures", _PICTURE_ERROR)
        originals.append(raw)

    copies = []
    with _picture_slots:
        for raw in originals:
            try:
                with Image.open(io.BytesIO(raw), formats=["JPEG"]) as image:
                    if image.format != "JPEG" or max(image.size) > _MAX_PICTURE_EDGE:
                        raise ValueError("Invalid shared picture")
                    # Decode every pixel. Encoder metadata, filenames, thumbnails
                    # and any bytes following the JPEG belong to the sender.
                    pixels = image.convert("RGB")
                pixels.info.clear()
                remaining += len(raw)
                for quality in (85, 65, 45, 25):
                    output = io.BytesIO()
                    pixels.save(output, "JPEG", quality=quality, optimize=True)
                    if output.tell() <= remaining:
                        copies.append(output.getvalue())
                        remaining -= output.tell()
                        break
                else:
                    raise ValueError("Oversized copy")
            except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
                raise ShareError("invalid_pictures", _PICTURE_ERROR) from exc
    return copies


def _picture_key(copies):
    # The selection includes its order. Metadata removed by the encoder
    # cannot create another public link to the same pictures.
    digest = hashlib.sha256()
    for copy in copies:
        digest.update(len(copy).to_bytes(4, "big"))
        digest.update(copy)
    return digest.hexdigest()


def shared_pictures(data) -> list[str]:
    """Only the public answer page may show these user-provided copies."""
    if data.get("status") != "active" or data.get("visibility") != "public" or not _picture_target(data):
        return []
    copies = data.get("picture_copies")
    if (not isinstance(copies, list) or not 0 < len(copies) <= _MAX_PICTURES
            or not all(isinstance(item, bytes) and item.startswith(b"\xff\xd8") and item.endswith(b"\xff\xd9") for item in copies)
            or sum(map(len, copies)) > _MAX_PICTURE_BYTES or _picture_key(copies) != data.get("picture_key")):
        return []
    return [_JPEG_PREFIX + base64.b64encode(item).decode("ascii") for item in copies]


def create_share_from_pending(uid, result_id, db=None, consume_quota=None,
                              visibility="public", *, pictures=()):
    """Kopiert ein Pending-Ergebnis in einen unveränderlichen Share-Snapshot.

    Idempotent: Wiederholtes Teilen mit derselben Bildauswahl liefert den
    bestehenden aktiven Link zurück, ohne das Tageskontingent zu belasten.
    Hat ein Admin eine Seite dieses Ergebnisses gesperrt, entsteht keine neue,
    auch nicht mit anderen Bildern oder als privater Link.
    """
    db = db if db is not None else db_firestore
    visibility = validate_share_visibility(visibility)
    if not is_valid_share_id(result_id):
        raise ShareError("not_found", "Result not found or expired.")

    pending_ref = db.collection(PENDING_COLLECTION).document(result_id)
    snap = pending_ref.get()
    if not snap.exists:
        raise ShareError("not_found", "Result not found or expired.")
    pending = snap.to_dict() or {}

    expires_at = pending.get("expires_at")
    if not _pending_expiry_is_valid(expires_at):
        try:
            if isinstance(expires_at, datetime) and expires_at.tzinfo is not None:
                pending_ref.delete()
        except Exception as exc:
            logging.error(
                "expired pending_result cleanup failed category=%s",
                safe_exception(exc),
            )
        raise ShareError("not_found", "Result not found or expired.")

    if pending.get("owner_uid") != uid:
        raise ShareError("forbidden", "You can only share your own results.")

    if pictures and (visibility != "public" or not _picture_target(pending)):
        raise ShareError("invalid_pictures", "Only public agent answers can include pictures.")
    copies = _picture_copies(pictures)
    picture_key = _picture_key(copies) if copies else ""
    share_id = generate_share_id()
    share_ref = db.collection(SHARES_COLLECTION).document(share_id)
    quota_ref = _daily_share_quota_ref(db, uid)
    today = _utcnow().strftime("%Y-%m-%d")
    visibility_id_field = f"picture_share_{picture_key}" if copies else f"{visibility}_share_id"
    # Über die Seiten selbst: Die Rückverweise des Ergebnisses verfallen mit ihm.
    pages = _where(db.collection(SHARES_COLLECTION), "source_result_id", "==", result_id)
    blocked = any(
        page.get("owner_uid") == uid and page.get("status") == "blocked"
        for page in (snapshot.to_dict() or {} for snapshot in pages.select(["owner_uid", "status"]).stream())
    )

    def publish(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        pending_snapshot = pending_ref.get(transaction=transaction)
        current = pending_snapshot.to_dict() if pending_snapshot.exists else None
        if not current:
            raise ShareError("not_found", "Result not found or expired.")
        current_expiry = current.get("expires_at")
        if not _pending_expiry_is_valid(current_expiry):
            raise ShareError("not_found", "Result not found or expired.")
        if current.get("owner_uid") != uid:
            raise ShareError("forbidden", "You can only share your own results.")

        if copies and not _picture_target(current):
            raise ShareError("invalid_pictures", "Only public agent answers can include pictures.")
        existing_id = current.get(visibility_id_field)
        if not existing_id and visibility == "public" and not copies:
            # Legacy pending documents used one public share_id backlink.
            existing_id = current.get("share_id")
        if existing_id:
            existing_ref = db.collection(SHARES_COLLECTION).document(str(existing_id))
            existing_snapshot = existing_ref.get(transaction=transaction)
            existing = (
                existing_snapshot.to_dict() if existing_snapshot.exists else None
            )
            existing_visibility = (
                str(existing.get("visibility") or "public") if existing else ""
            )
            if (
                existing is not None
                and existing.get("status") == "active"
                and existing_visibility == visibility
                and existing.get("owner_uid") == uid
                and existing.get("source_result_id", result_id) == result_id
                and existing.get("picture_key", "") == picture_key
            ):
                return {
                    "share_id": str(existing_id),
                    "slug": existing.get("slug") or "",
                    "created": False,
                    "visibility": visibility,
                }

        if blocked:
            raise ShareError("share_not_active", "A page of this answer was blocked. It can’t be shared again.")
        share_doc = _build_share_document(uid, current, visibility=visibility, source_result_id=result_id)
        if copies:
            if (persistence_guard.estimate_document_bytes(share_doc) + sum(map(len, copies)) > _SHARE_BUDGET
                    or persistence_guard.estimate_document_bytes({**current, visibility_id_field: share_id}) > _SHARE_BUDGET):
                raise ShareError("invalid_pictures", _PICTURE_ERROR)
            share_doc.update(picture_copies=copies, picture_key=picture_key)

        if consume_quota is not None:
            if not consume_quota():
                raise ShareError(
                    "quota_exceeded",
                    "Daily share limit reached. Please try again tomorrow.",
                )
        else:
            _consume_share_quota_in_transaction(
                transaction,
                quota_ref,
                today=today,
                limit=SHARE_DAILY_LIMIT,
            )
        backlinks = {visibility_id_field: share_id}
        if visibility == "public" and not copies:
            backlinks["share_id"] = share_id
        transaction.set(share_ref, share_doc)
        transaction.update(pending_ref, backlinks)
        return {
            "share_id": share_id,
            "slug": share_doc["slug"],
            "created": True,
            "visibility": visibility,
        }

    result = _run_transaction(db, publish)
    if result.get("created"):
        # Google-Weiterleitungen verfallen; die Share bekommt im Hintergrund
        # die Adressen, auf die sie zeigen (source_redirects.py).
        schedule_share_cleanup(result["share_id"])
    return result


def clean_share_sources(share_id, *, db=None, check_expired=False, apply=True):
    """Google-Weiterleitungen einer Share durch ihr Ziel ersetzen.

    Mit ``check_expired`` fallen eindeutig abgelaufene Weiterleitungen (404/410)
    aus der Quellenliste; ihre Nummern landen in ``expired_source_ids``,
    damit alte ``[S3]``-Verweise beim Rendern wegfallen. Gibt
    ``{"redirects", "resolved", "expired", "changed"}`` zurück.
    """
    from app.services import source_redirects

    db = db if db is not None else db_firestore
    ref = db.collection(SHARES_COLLECTION).document(str(share_id))
    snap = ref.get()
    data = snap.to_dict() if snap.exists else None
    stats = {"redirects": 0, "resolved": 0, "expired": 0, "changed": False}
    if not data:
        return stats
    redirects = set(source_redirects.collect_redirects([data.get("sources")]))
    stats["redirects"] = len(redirects)
    if not redirects:
        return stats
    mapping = source_redirects.resolve_urls(redirects)
    expired = source_redirects.expired_urls(redirects - set(mapping)) if check_expired else set()
    stats.update(resolved=len(mapping), expired=len(expired))
    updates = {}
    sources, changed = source_redirects.replace_urls(data.get("sources") or [], mapping)
    sources, dropped, removed = source_redirects.drop_urls(sources, expired)
    if changed or dropped:
        updates["sources"] = sources
    if removed:
        updates["expired_source_ids"] = list(dict.fromkeys([*_expired_ids(data), *removed]))
    stats["changed"] = bool(updates)
    if updates and apply:
        ref.update(updates)
        invalidate_share_cache(str(share_id))
    return stats


def schedule_share_cleanup(share_id) -> bool:
    """Nach dem Teilen im Hintergrund auflösen: der Klick wartet nie auf Google."""
    import os
    import threading

    from app.services.llm.mock_llm import mock_llm_enabled

    if mock_llm_enabled() or any(os.getenv(key) == "1" for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE")):
        return False

    def run():
        try:
            clean_share_sources(share_id)
        except Exception as exc:
            logging.warning("share source cleanup failed category=%s", safe_exception(exc))

    try:
        threading.Thread(target=run, name="share-source-cleanup", daemon=True).start()
    except Exception as exc:
        logging.warning("share source cleanup start failed category=%s", safe_exception(exc))
        return False
    return True


def build_share_for_watch_query(uid, question, *, visibility="private"):
    """Build, but do not persist, the page behind a query-first Watch."""
    visibility = validate_share_visibility(visibility)
    question = _clip(question, MAX_QUESTION_CHARS)
    if not question:
        raise ShareError("bad_request", "Enter a question for this watch.")

    share_id = generate_share_id()
    payload = {
        "question": question,
        "consensus_md": "",
        "differences_data": {},
        "differences_text": "",
        "sources": [],
        "included_models": [],
        "consensus_model": "",
        "answered_at": "",
    }
    share_doc = _build_share_document(uid, payload, visibility=visibility)
    share_doc.update({
        "watch_query_only": True,
        "awaiting_first_watch_run": True,
    })
    return share_id, share_doc


def create_share_for_watch_query(uid, question, *, visibility="private", db=None):
    """Create the empty, non-indexed page behind a query-first Watch.

    Unlike a regular Share this document has no generated answer yet.  The
    first scheduled Watch run atomically promotes its result to the immutable
    baseline and clears ``awaiting_first_watch_run``.
    """
    db = db if db is not None else db_firestore
    share_id, share_doc = build_share_for_watch_query(
        uid, question, visibility=visibility
    )
    share_ref = db.collection(SHARES_COLLECTION).document(share_id)

    def publish(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        transaction.set(share_ref, share_doc)

    _run_transaction(db, publish)
    return {
        "share_id": share_id,
        "slug": share_doc["slug"],
        "created": True,
        "visibility": visibility,
    }


def revoke_share(share_id, uid, is_admin=False, db=None):
    db = db if db is not None else db_firestore
    share_ref = db.collection(SHARES_COLLECTION).document(share_id)

    def revoke(transaction):
        snapshot = share_ref.get(transaction=transaction)
        data = snapshot.to_dict() if snapshot.exists else None
        if data is None:
            raise ShareError("not_found", "Share not found.")
        if data.get("owner_uid") != uid and not is_admin:
            raise ShareError("forbidden", "You can only revoke your own shares.")
        owner_uid = str(data.get("owner_uid") or "").strip()
        if owner_uid:
            persistence_guard.ensure_account_write_allowed(
                uid=owner_uid, db=db, transaction=transaction
            )
        updates = {"status": "revoked", "indexed": False}
        # A retry must finish the cleanup without restarting the retention period.
        if data.get("status") != "revoked" or not isinstance(data.get("revoked_at"), datetime):
            updates["revoked_at"] = firestore.SERVER_TIMESTAMP
        if "picture_copies" in data:
            updates.update(picture_copies=firestore.DELETE_FIELD, picture_key=firestore.DELETE_FIELD)
        transaction.update(share_ref, updates)

    _run_transaction(db, revoke)
    invalidate_share_cache(share_id)
    # Scheduler-Metadaten sofort entfernen; kompakte History bleibt bis zum
    # regulaeren Share-Hard-Delete erhalten. Follower ebenfalls sofort weg –
    # eine widerrufene Seite darf keine Mails mehr ausloesen.
    from app.services.watch_service import delete_watches_for_share
    from app.services.watch_followers import delete_followers_for_share
    try:
        delete_watches_for_share(share_id, db=db)
    finally:
        delete_followers_for_share(share_id, db=db)


def hard_delete_share(share_id, db=None, *, allow_account_deletion=False):
    """Permanently delete a share and all share-bound operational data.

    This is intentionally separate from the owner-facing revoke flow. It is
    only exposed through the admin router because it removes the immutable
    snapshot immediately instead of retaining it for the regular 30-day
    cleanup window.
    """
    db = db if db is not None else db_firestore
    data = get_share(share_id, db=db)
    if data is None:
        raise ShareError("not_found", "Share not found.")

    # Stop future work and notifications before removing the page itself.
    from app.services.watch_service import delete_watches_for_share
    from app.services.watch_followers import delete_followers_for_share

    watches_deleted = delete_watches_for_share(
        share_id, db=db, allow_account_deletion=allow_account_deletion
    )
    followers_deleted = delete_followers_for_share(share_id, db=db)

    share_ref = db.collection(SHARES_COLLECTION).document(share_id)
    history_deleted = 0
    # Unit-test doubles may not model subcollections; real Firestore refs do.
    if hasattr(share_ref, "collection"):
        for history_doc in share_ref.collection("watch_history").stream():
            history_doc.reference.delete()
            history_deleted += 1
    share_ref.delete()
    invalidate_share_cache(share_id)
    return {
        "share_id": share_id,
        "watches_deleted": watches_deleted,
        "followers_deleted": followers_deleted,
        "history_deleted": history_deleted,
    }


MODERATION_ACTIONS = ("block", "unblock")


def moderate_share(
    share_id,
    action=None,
    indexed=None,
    db=None,
    *,
    actor_uid="",
    actor_key_id="",
    source="",
):
    """Admin-Moderation: Status blocken/freigeben und/oder ``indexed`` setzen.

    ``indexed`` wird ausschließlich hier (also durch den Admin) auf True
    gesetzt – nirgends sonst im Code. Jede Moderation gilt als Review und
    nimmt den Share aus der priorisierten Review-Liste.
    """
    db = db if db is not None else db_firestore
    share_ref = db.collection(SHARES_COLLECTION).document(share_id)

    def moderate(transaction):
        snapshot = share_ref.get(transaction=transaction)
        data = snapshot.to_dict() if snapshot.exists else None
        if data is None:
            raise ShareError("not_found", "Share not found.")
        if action is not None and action not in MODERATION_ACTIONS:
            raise ShareError("bad_request", "Unknown moderation action.")
        if action is None and indexed is None:
            raise ShareError("bad_request", "Nothing to moderate: pass action and/or indexed.")
        if indexed is True and str(data.get("visibility") or "public") != "public":
            raise ShareError("bad_request", "Private pages cannot be indexed.")

        status = data.get("status")
        updates = {"needs_review": False, "reviewed_at": firestore.SERVER_TIMESTAMP}
        if actor_uid:
            updates["reviewed_by"] = _clip(actor_uid, 128)
        if actor_key_id:
            updates["reviewed_by_api_key_id"] = _clip(actor_key_id, 64)
        if source:
            updates["review_source"] = _clip(source, 40)
        if action == "block":
            if status == "revoked":
                raise ShareError("bad_request", "Share is already revoked.")
            updates["status"] = "blocked"
            updates["indexed"] = False
            updates["blocked_at"] = firestore.SERVER_TIMESTAMP
            status = "blocked"
        elif action == "unblock":
            if status != "blocked":
                raise ShareError("bad_request", "Only blocked shares can be unblocked.")
            updates["status"] = "active"
            status = "active"

        if indexed is not None:
            if bool(indexed) and status != "active":
                raise ShareError("bad_request", "Only active shares can be indexed.")
            updates["indexed"] = bool(indexed)
            updates["indexed_at"] = firestore.SERVER_TIMESTAMP if indexed else None

        # Jede Index-Entscheidung bzw. ein Block erledigt eine offene
        # Nutzer-Anfrage ("Request Google listing") – Flag zuruecksetzen.
        if indexed is not None or action == "block":
            updates["index_requested"] = False

        owner_uid = str(data.get("owner_uid") or "").strip()
        if owner_uid:
            persistence_guard.ensure_account_write_allowed(
                uid=owner_uid, db=db, transaction=transaction
            )
        transaction.update(share_ref, updates)
        return data, updates

    data, updates = _run_transaction(db, moderate)
    invalidate_share_cache(share_id)
    merged = dict(data)
    merged.update(updates)
    return merged


def set_api_share_indexing(
    share_id,
    uid,
    *,
    indexed,
    actor_key_id,
    db=None,
):
    """Admin-automation gate for direct index/noindex decisions."""
    db = db if db is not None else db_firestore
    data = get_share(share_id, db=db)
    if data is None or data.get("owner_uid") != uid:
        raise ShareError("not_found", "Share not found.")
    if str(data.get("visibility") or "public") != "public":
        raise ShareError("bad_request", "Only public pages can be indexed.")
    if data.get("status") != "active":
        raise ShareError("share_not_active", "Only active pages can be indexed.")
    if bool(indexed) and bool(data.get("indexed")):
        return data
    if bool(indexed) and not bool(data.get("index_eligible")):
        raise ShareError(
            "index_quality_failed",
            "This page does not meet the automatic indexing quality gate.",
        )
    if bool(indexed) and data.get("question_hash"):
        canonical = find_canonical_share(data["question_hash"], db=db)
        if canonical and canonical.get("share_id") != share_id:
            raise ShareError(
                "duplicate",
                "An indexed canonical page already exists for this question.",
                details={
                    "canonical_share_id": canonical.get("share_id"),
                    "canonical_path": share_path(
                        canonical.get("slug") or "", canonical.get("share_id") or ""
                    ),
                },
            )
    return moderate_share(
        share_id,
        indexed=bool(indexed),
        db=db,
        actor_uid=uid,
        actor_key_id=actor_key_id,
        source="consensus_api",
    )


def request_share_indexing(share_id, uid, want=True, db=None):
    """Selbstbedienung: Owner nominiert die eigene öffentliche Seite für den
    Google-Index (oder zieht die Anfrage zurück). Setzt NIE ``indexed`` –
    die Freigabe bleibt eine Admin-Entscheidung in moderate_share()."""
    db = db if db is not None else db_firestore
    share_ref = db.collection(SHARES_COLLECTION).document(share_id)

    def request(transaction):
        snapshot = share_ref.get(transaction=transaction)
        data = snapshot.to_dict() if snapshot.exists else None
        if data is None:
            raise ShareError("not_found", "Share not found.")
        if data.get("owner_uid") != uid:
            raise ShareError("forbidden", "You can only manage your own pages.")
        state = {
            "indexed": bool(data.get("indexed")),
            "index_requested": bool(data.get("index_requested")),
            "index_eligible": bool(data.get("index_eligible")),
        }
        if str(data.get("visibility") or "public") != "public":
            raise ShareError("bad_request", "Only public pages can be listed on Google.")
        if data.get("status") != "active":
            raise ShareError("bad_request", "Only active pages can be listed on Google.")
        if state["indexed"]:
            # Bereits gelistet: nichts zu tun, Anfrage-Flag bleibt aus.
            return state

        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        updates = {"index_requested": bool(want)}
        if want:
            updates["index_requested_at"] = firestore.SERVER_TIMESTAMP
            updates["needs_review"] = True
        else:
            # Zurückgezogen: Review-Priorisierung nur aufheben, wenn sie nicht
            # von der Report-Schwelle stammt.
            reports = data.get("reports_count")
            reports = reports if isinstance(reports, int) and reports > 0 else 0
            if reports < REPORT_REVIEW_THRESHOLD:
                updates["needs_review"] = False
        transaction.update(share_ref, updates)
        state["index_requested"] = bool(want)
        return state

    return _run_transaction(db, request)


def _ordered_page(collection, query, *, order_field, sort_key, keep, cursor, max_items):
    """One cursor page of ``query`` ordered by ``order_field`` descending.

    The filter and the order run inside Firestore, so relevant documents are
    never cut off by an arbitrary default-order window before filtering.
    Firestore breaks ties by document id, which makes the cursor stable.
    Lightweight test doubles without ordering fall back to the same
    semantics in memory.
    """
    max_items = max(1, int(max_items))
    try:
        # Owner and moderation lists can contain hundreds of rows. The
        # answers and picture copies are only needed on the individual page.
        query = query.select(["slug", "visibility", "question", "status", "owner_uid", "reports_count",
                              "report_reasons", "needs_review", "indexed", "index_requested",
                              "index_eligible", "created_at", "last_reported_at"])
        ordered = query.order_by(order_field, direction=firestore.Query.DESCENDING)
        if cursor:
            cursor_snapshot = collection.document(str(cursor)).get()
            if cursor_snapshot.exists:
                ordered = ordered.start_after(cursor_snapshot)
        docs = list(ordered.limit(max_items + 1).stream())
    except FailedPrecondition:
        # Composite index not deployed (yet): keep serving the filtered query
        # unordered and order it here.
        logging.warning("Share list index missing; ordering in memory")
        docs = _sorted_fallback(query.stream(), sort_key, keep, cursor, max_items)
    except (AttributeError, TypeError):
        docs = _sorted_fallback(collection.stream(), sort_key, keep, cursor, max_items)
    has_more = len(docs) > max_items
    page = docs[:max_items]
    return page, has_more, (page[-1].id if has_more and page else None)


def _sorted_fallback(stream, sort_key, keep, cursor, max_items):
    docs = [doc for doc in stream if keep(doc.to_dict() or {})]
    docs.sort(key=lambda doc: sort_key(doc.id, doc.to_dict() or {}))
    if cursor:
        ids = [doc.id for doc in docs]
        docs = docs[ids.index(cursor) + 1:] if cursor in ids else docs
    return docs[:max_items + 1]


def _positive_reports(data: dict) -> int:
    reports = data.get("reports_count")
    return reports if isinstance(reports, int) and reports > 0 else 0


def _timestamp_desc_key(value) -> float:
    return -value.timestamp() if isinstance(value, datetime) else float("inf")


def list_shares_for_admin_page(db=None, only_reported=False, max_items=200, cursor=""):
    """Moderation page with an explicit continuation contract.

    ``reported``: ``reports_count > 0`` ordered by report count (most reported
    first). ``all``: newest first. The result says whether more exist and how
    to continue, instead of implying that a bounded window is complete.
    """
    db = db if db is not None else db_firestore
    collection = db.collection(SHARES_COLLECTION)
    if only_reported:
        page, has_more, next_cursor = _ordered_page(
            collection, _where(collection, "reports_count", ">", 0),
            order_field="reports_count",
            sort_key=lambda doc_id, data: (-_positive_reports(data), doc_id),
            keep=lambda data: _positive_reports(data) > 0,
            cursor=cursor, max_items=max_items,
        )
    else:
        page, has_more, next_cursor = _ordered_page(
            collection, collection,
            order_field="created_at",
            sort_key=lambda doc_id, data: (_timestamp_desc_key(data.get("created_at")), doc_id),
            keep=lambda data: True,
            cursor=cursor, max_items=max_items,
        )
    shares = [_admin_share_row(doc.id, doc.to_dict() or {}) for doc in page]
    # Within one page the moderation priority stays: review first, then reports.
    shares.sort(key=lambda item: (
        not item["needs_review"],
        -item["reports_count"],
        item["created_at"],
    ))
    return {"items": shares, "has_more": has_more, "next_cursor": next_cursor}


def list_shares_for_admin(db=None, only_reported=False, max_items=500):
    """First moderation page as a plain list (see ``list_shares_for_admin_page``)."""
    return list_shares_for_admin_page(
        db=db, only_reported=only_reported, max_items=max_items,
    )["items"]


def _admin_share_row(share_id: str, data: dict) -> dict:
    created_at = data.get("created_at")
    last_reported = data.get("last_reported_at")
    return {
        "share_id": share_id,
        "path": share_path(
            "" if str(data.get("visibility") or "public") == "private" else data.get("slug") or "",
            share_id,
        ),
        "question": _clip(data.get("question"), 200),
        "status": data.get("status") or "active",
        "owner_uid": data.get("owner_uid") or "",
        "reports_count": _positive_reports(data),
        "report_reasons": data.get("report_reasons") if isinstance(data.get("report_reasons"), dict) else {},
        "needs_review": bool(data.get("needs_review")),
        "indexed": bool(data.get("indexed")),
        "index_requested": bool(data.get("index_requested")),
        "visibility": str(data.get("visibility") or "public"),
        "index_eligible": bool(data.get("index_eligible")),
        "created_at": created_at.isoformat() if isinstance(created_at, datetime) else "",
        "last_reported_at": last_reported.isoformat() if isinstance(last_reported, datetime) else "",
    }


def cleanup_revoked_shares(db=None, max_docs=500):
    """Delete every retention-eligible revoked share in deterministic pages."""
    db = db if db is not None else db_firestore
    cutoff = _utcnow() - timedelta(days=REVOKED_RETENTION_DAYS)
    collection = db.collection(SHARES_COLLECTION)
    batch_size = max(1, min(int(max_docs), 1000))
    query = _where(collection, "revoked_at", "<", cutoff)
    paginated = hasattr(query, "order_by") and hasattr(query, "start_after")
    if paginated:
        # The age query excludes fresh rows before paging without requiring a
        # composite index. Status is still fail-closed below before deletion;
        # Firestore adds document ID as deterministic cursor tie-breaker.
        query = query.order_by("revoked_at")
    deleted = 0
    cursor = None
    while True:
        page = query
        if cursor is not None:
            page = page.start_after(cursor)
        docs = list(page.limit(batch_size).stream())
        if not docs:
            break
        deleted_this_page = 0
        for doc in docs:
            data = doc.to_dict() or {}
            revoked_at = data.get("revoked_at")
            if (
                data.get("status") == "revoked"
                and isinstance(revoked_at, datetime)
                and revoked_at < cutoff
            ):
                # Alte Unit-Test-Doubles modellieren keine Subcollections; der
                # reale Firestore-DocumentReference tut es.
                if hasattr(doc.reference, "collection"):
                    for history_doc in doc.reference.collection("watch_history").stream():
                        history_doc.reference.delete()
                doc.reference.delete()
                invalidate_share_cache(doc.id)
                deleted += 1
                deleted_this_page += 1
        if len(docs) < batch_size:
            break
        if not paginated:
            # Lightweight test doubles have no cursor API. Requerying after
            # deletion still proves the bounded-page algorithm; stop if a page
            # contained only malformed/ineligible rows to avoid a busy loop.
            if deleted_this_page == 0:
                break
            continue
        cursor = docs[-1]
    if deleted:
        logging.info("cleanup_revoked_shares: hard-deleted %d revoked shares", deleted)
    return deleted


def find_canonical_share(question_hash_value, db=None, max_candidates=50):
    """Dedup-Ziel für rel=canonical: ältester aktiver UND indexierter Share
    mit derselben normalisierten Frage. None, wenn es keinen gibt – ein
    Canonical darf nie auf eine noindex-Seite zeigen."""
    if not question_hash_value:
        return None
    use_cache = db is None
    if use_cache and question_hash_value in _canonical_cache:
        return _canonical_cache[question_hash_value]
    db = db if db is not None else db_firestore
    docs = (
        _where(db.collection(SHARES_COLLECTION), "question_hash", "==", question_hash_value)
        .select(["status", "visibility", "indexed", "created_at", "slug"])
        .stream()
    )
    best = None
    for doc in docs:
        data = doc.to_dict() or {}
        if (data.get("status") != "active" or not data.get("indexed")
                or str(data.get("visibility") or "public") != "public"):
            continue
        created_at = data.get("created_at")
        created_key = created_at.isoformat() if isinstance(created_at, datetime) else "9999"
        candidate = {"share_id": doc.id, "slug": data.get("slug") or "", "created_key": created_key}
        if best is None or candidate["created_key"] < best["created_key"]:
            best = candidate
        max_candidates -= 1
        if max_candidates <= 0:
            break
    if use_cache:
        _canonical_cache[question_hash_value] = best
    return best


def list_indexed_share_urls(db=None, max_items=1000):
    """URLs für sitemap-shares.xml: nur indexed == True und status == active."""
    db = db if db is not None else db_firestore
    docs = (
        _where(db.collection(SHARES_COLLECTION), "indexed", "==", True)
        .limit(max_items)
        .select(["status", "visibility", "created_at", "last_watch_run_at", "slug"])
        .stream()
    )
    urls = []
    for doc in docs:
        data = doc.to_dict() or {}
        if (data.get("status") != "active"
                or str(data.get("visibility") or "public") != "public"):
            continue
        # Frische: der letzte Watch-Run zaehlt als inhaltliches Update der
        # Seite (History/Score aendern sich) – sonst das Erstelldatum.
        modified = data.get("last_watch_run_at")
        if not isinstance(modified, datetime):
            modified = data.get("created_at")
        urls.append({
            "path": share_path(data.get("slug") or "", doc.id),
            "lastmod": modified.strftime("%Y-%m-%d") if isinstance(modified, datetime) else "",
        })
    urls.sort(key=lambda item: item["path"])
    return urls


# Häufige Füllwörter (EN/DE), die für die Themen-Ähnlichkeit nichts beitragen.
_RELATED_STOPWORDS = frozenset("""
the and for are was were can could should would will what which who how why when
where does did with without from into about over under not yes vs versus this that
these those your our their its his her been being have has had any all more most
der die das und oder ist sind war wie warum wann wer wem wen ein eine einen einem
einer fuer von zu im in am an mit ohne auf ueber unter nicht kein keine ja auch
""".split())


def _question_tokens(question):
    """Themen-Tokens einer Frage für die Ähnlichkeitswertung (lower, entstoppt)."""
    tokens = re.findall(r"[a-z0-9]+", str(question or "").lower())
    return {t for t in tokens if len(t) >= 3 and t not in _RELATED_STOPWORDS}


def _load_related_candidates(db, scan_limit):
    candidates = []
    docs = (
        _where(db.collection(SHARES_COLLECTION), "indexed", "==", True)
        .limit(scan_limit)
        .select(["status", "visibility", "question", "created_at", "slug", "included_models"])
        .stream()
    )
    for doc in docs:
        data = doc.to_dict() or {}
        if (data.get("status") != "active"
                or str(data.get("visibility") or "public") != "public"):
            continue
        question = data.get("question") or ""
        created_at = data.get("created_at")
        candidates.append({
            "id": doc.id,
            "path": share_path(data.get("slug") or "", doc.id),
            "question": _clip(question, 200),
            "models_count": len(data.get("included_models") or []),
            "tokens": frozenset(_question_tokens(question)),
            "created_key": created_at.isoformat() if isinstance(created_at, datetime) else "",
        })
    return candidates


def list_related_shares(exclude_share_id, question, db=None, limit=4, scan_limit=400):
    """Vorschläge "verwandte Fragen" für die öffentliche Share-Seite.

    Bewusst NUR indexierte UND aktive Shares (admin-freigegeben) – nie
    noindex/private/gesperrte Snapshots. Relevanz über Token-Überlappung der
    Frage, Tie-Break und Fallback über Aktualität. Read-only, gecacht.
    """
    use_cache = db is None
    query_tokens = frozenset(_question_tokens(question))
    with _related_cache_lock:
        if use_cache and scan_limit in _related_candidates_cache:
            pool = _related_candidates_cache[scan_limit]
        else:
            pool = _load_related_candidates(db if db is not None else db_firestore, scan_limit)
            if use_cache:
                _related_candidates_cache[scan_limit] = pool
        candidates = [item for item in pool if item["id"] != exclude_share_id]
        candidates.sort(
            key=lambda item: (len(query_tokens & item["tokens"]), item["created_key"]),
            reverse=True,
        )
        related = [
            {name: item[name] for name in ("path", "question", "models_count")}
            for item in candidates[:limit]
        ]
        return related


def list_hub_shares(db=None, max_items=1000):
    """Einträge für die öffentliche /questions-Hub-Seite.

    Exakt dasselbe Set wie sitemap-shares.xml (nur indexed + active + public),
    damit die Hub-Seite genau die Seiten intern verlinkt, die auch indexiert
    werden sollen. Angereichert um die Verdict-Daten fürs Listing. Read-only,
    ein Cache-Eintrag für alle Besucher.
    """
    use_cache = db is None
    if use_cache and "hub" in _hub_cache:
        return _hub_cache["hub"]

    db = db if db is not None else db_firestore
    docs = (
        _where(db.collection(SHARES_COLLECTION), "indexed", "==", True)
        .limit(max_items)
        .select(["status", "visibility", "question", "created_at", "slug", "included_models",
                 "last_watch_run_at", "differences_data"])
        .stream()
    )

    entries = []
    tracked = {}
    for doc in docs:
        data = doc.to_dict() or {}
        if (data.get("status") != "active"
                or str(data.get("visibility") or "public") != "public"):
            continue

        differences_data = data.get("differences_data")
        differences_data = differences_data if isinstance(differences_data, dict) else {}
        agreement = differences_data.get("agreement")
        agreement = agreement if isinstance(agreement, dict) else {}
        score = agreement.get("score")
        contradictions = sum(
            1 for d in (differences_data.get("differences") or [])
            if isinstance(d, dict) and d.get("type") == "contradiction"
        )
        model_count = (
            len(differences_data.get("models_compared") or [])
            or len(data.get("included_models") or [])
        )

        created_at = data.get("created_at")
        modified = data.get("last_watch_run_at")
        if not isinstance(modified, datetime):
            modified = created_at
        is_watch = isinstance(data.get("last_watch_run_at"), datetime)
        entries.append({
            "path": share_path(data.get("slug") or "", doc.id),
            "question": _clip(data.get("question"), 300),
            "score": int(score) if isinstance(score, (int, float)) else None,
            "model_count": model_count,
            "contradiction_count": contradictions,
            "is_watch": is_watch,
            "watch": None,
            "date_display": modified.strftime("%b %Y") if isinstance(modified, datetime) else "",
            "sort_date": modified.strftime("%Y-%m-%d") if isinstance(modified, datetime) else "",
        })
        if is_watch:
            tracked[doc.id] = entries[-1]

    # Finish the share stream before reading Watches. A long history must
    # not keep the original query open until its deadline.
    _add_hub_watch_states(db, tracked)

    # Neueste zuerst (letzter Watch-Run zählt als Aktualisierung).
    entries.sort(key=lambda item: item["sort_date"], reverse=True)
    if use_cache:
        _hub_cache["hub"] = entries
    return entries


# watch_service.WATCHES_COLLECTION; importing it here would be circular.
WATCHES_COLLECTION = "watches"
_PUBLIC_WATCH_STATUSES = frozenset({"active", "paused", "paused_error", "resolved"})


def _add_hub_watch_states(db, tracked):
    # Firestore accepts up to 30 alternatives in one "in" query. Only
    # public, indexed pages with at least one check reach this point.
    ids = list(tracked)
    for start in range(0, len(ids), 30):
        batch = ids[start:start + 30]
        by_share = {key: [] for key in batch}
        try:
            query = _where(db.collection(WATCHES_COLLECTION), "share_id", "in", batch)
            fields = ["share_id", "status", "created_at", "last_run_at", "history_points", "resolution"]
            for snapshot in query.select(fields).stream():
                watch = snapshot.to_dict() or {}
                by_share[watch["share_id"]].append(watch)
        except Exception as exc:
            # Unknown is different from no Watch: don't load every page's
            # history on a failed batch or publish a partial state.
            logging.warning("hub watch state failed category=%s", safe_exception(exc))
            continue
        for share_id, candidates in by_share.items():
            state = _hub_watch_state(db, share_id, candidates)
            if state:
                # A Watch row leads with the state, not the score of its first answer.
                tracked[share_id].update(watch=state, score=None, model_count=0, contradiction_count=0)


def _hub_watch_state(db, share_id, candidates):
    """Match the newest public Watch of the page (watch_service.get_public_watch_meta).
    Its last 16 history points suffice unless the record may be longer.
    """
    from app.services import check_page

    candidates = [item for item in candidates if item.get("status") in _PUBLIC_WATCH_STATUSES]
    oldest = datetime.min.replace(tzinfo=timezone.utc)
    # Without a Watch the page still shows its record as archived history.
    watch = max(
        candidates,
        key=lambda item: item.get("created_at") if isinstance(item.get("created_at"), datetime) else oldest,
        default={"status": "history"},
    )
    points = watch.get("history_points")
    if not isinstance(points, list) or len(points) >= 16:
        try:
            points = list_watch_history(share_id, db=db)
        except Exception as exc:
            logging.warning("hub watch history failed category=%s", safe_exception(exc))
            points = points if isinstance(points, list) else []
    points = sorted(
        (point for point in points if isinstance(point, dict) and isinstance(point.get("ts"), datetime)),
        key=lambda point: point["ts"],
    )
    if not candidates and not points:
        # Neither a Watch nor a record to show: the row keeps its own data.
        return None
    resolution = watch.get("resolution") if isinstance(watch.get("resolution"), dict) else {}
    return check_page.watch_summary(
        str(watch.get("status") or ""), points,
        last_run=watch.get("last_run_at"), resolved_at=resolution.get("at"),
    )


_live_watch_cache = TTLCache(maxsize=1, ttl=RELATED_CACHE_TTL_SECONDS)
# After a failed read the landing does not ask again for a minute.
_live_watch_failed = TTLCache(maxsize=1, ttl=60)


def _stream_now(query, timeout=3.0):
    """Stream without retries and with a short deadline: the caller renders a
    page and would rather go without than wait out a Firestore outage."""
    try:
        return list(query.stream(retry=None, timeout=timeout))
    except TypeError:  # lightweight test doubles
        return list(query.stream())


# Active public Watches the landing looks at per cache entry. Only curated
# pages count, so uncurated ones must not crowd a curated one out of the read.
LIVE_WATCH_SCAN_LIMIT = 20


def live_watch_path(db=None) -> str:
    """The page of one curated public Watch that is still checked -- the
    landing's "See a live watch" link -- or "" when there
    is none.

    Only a page the operator indexed: "Public" in the app means "anyone with
    the link", never "show it on the start page". The link draws from the
    same set as /questions and the sitemap (indexed, active, public); a page
    nobody curated never reaches the landing, not even as a stand-in.
    Never a paused Watch either: without a curated live one the link stays
    away. Newest check first. One query (at most twenty Watch documents)
    plus one read per page up to the first fit, per cache entry (15 min;
    moderation clears it); the landing renders without the link rather than
    wait on a failing read.
    """
    if cfg.consensus_watches_archived():
        # Consensus Watches are archived: nothing is checked.
        return ""
    use_cache = db is None
    if use_cache and "path" in _live_watch_cache:
        return _live_watch_cache["path"]
    if use_cache and "failed" in _live_watch_failed:
        return ""
    db = db if db is not None else db_firestore
    path = ""
    try:
        query = _where(_where(db.collection(WATCHES_COLLECTION), "status", "==", "active"),
                       "visibility", "==", "public").limit(LIVE_WATCH_SCAN_LIMIT)
        watches = [snapshot.to_dict() or {} for snapshot in _stream_now(query)]
        oldest = datetime.min.replace(tzinfo=timezone.utc)
        watches.sort(
            key=lambda item: item.get("last_run_at") if isinstance(item.get("last_run_at"), datetime) else oldest,
            reverse=True,
        )
        for watch in watches:
            share_id = str(watch.get("share_id") or "")
            share = get_share(share_id, db=db) if is_valid_share_id(share_id) else None
            if (not share or share.get("indexed") is not True
                    or share.get("status") != "active"
                    or str(share.get("visibility") or "public") != "public"
                    or share.get("awaiting_first_watch_run")):
                continue
            path = share_path(share.get("slug") or "", share_id)
            break
    except Exception as exc:
        logging.warning("live watch lookup failed category=%s", safe_exception(exc))
        if use_cache:
            _live_watch_failed["failed"] = True
        return ""
    if use_cache:
        _live_watch_cache["path"] = path
    return path


REPORT_REASONS = ("inaccurate", "harmful", "spam", "copyright", "other")


def report_share(share_id, reason, db=None):
    """Atomically aggregate one privacy-preserving visitor report.

    Reports are counters only: they can move a page up the moderation queue
    but never change its indexing on their own.
    """
    db = db if db is not None else db_firestore
    if reason not in REPORT_REASONS:
        reason = "other"
    ref = db.collection(SHARES_COLLECTION).document(share_id)

    def aggregate(transaction):
        snapshot = ref.get(transaction=transaction)
        data = snapshot.to_dict() if snapshot.exists else None
        if (
            data is None
            or data.get("status") != "active"
            or str(data.get("visibility") or "public") != "public"
        ):
            raise ShareError("not_found", "Share not found.")
        reasons = data.get("report_reasons")
        reasons = dict(reasons) if isinstance(reasons, dict) else {}
        old_reason_count = reasons.get(reason)
        reasons[reason] = (
            old_reason_count + 1
            if isinstance(old_reason_count, int) and old_reason_count >= 0
            else 1
        )
        old_count = data.get("reports_count")
        count = old_count + 1 if isinstance(old_count, int) and old_count >= 0 else 1
        updates = {
            "reports_count": count,
            "report_reasons": reasons,
            "last_reported_at": firestore.SERVER_TIMESTAMP,
        }
        if count >= REPORT_REVIEW_THRESHOLD:
            updates["needs_review"] = True
        transaction.update(ref, updates)
        return count

    return _run_transaction(db, aggregate)


def list_shares_for_owner_page(uid, db=None, max_items=200, cursor=""):
    """Newest-first page of the owner's shares with a continuation cursor.

    Ordering happens in Firestore (``owner_uid`` + ``created_at`` desc,
    composite index in ``firestore.indexes.json``), so the newest links are
    never lost behind an arbitrary default-order window.
    """
    db = db if db is not None else db_firestore
    collection = db.collection(SHARES_COLLECTION)
    page, has_more, next_cursor = _ordered_page(
        collection, _where(collection, "owner_uid", "==", uid),
        order_field="created_at",
        sort_key=lambda doc_id, data: (_timestamp_desc_key(data.get("created_at")), doc_id),
        keep=lambda data: data.get("owner_uid") == uid,
        cursor=cursor, max_items=max_items,
    )
    return {
        "items": [_owner_share_row(doc.id, doc.to_dict() or {}) for doc in page],
        "has_more": has_more,
        "next_cursor": next_cursor,
    }


def list_shares_for_owner(uid, db=None, max_items=200):
    return list_shares_for_owner_page(uid, db=db, max_items=max_items)["items"]


def _owner_share_row(share_id, data):
    created_at = data.get("created_at")
    return {
        "share_id": share_id,
        "path": share_path(
            "" if str(data.get("visibility") or "public") == "private" else data.get("slug") or "",
            share_id,
        ),
        "question": _clip(data.get("question"), 200),
        "status": data.get("status") or "active",
        "visibility": str(data.get("visibility") or "public"),
        "indexed": bool(data.get("indexed")),
        "index_requested": bool(data.get("index_requested")),
        "index_eligible": bool(data.get("index_eligible")),
        "created_at": created_at.isoformat() if isinstance(created_at, datetime) else "",
    }


def _evidence_fields(data):
    """The evidence-model fields of one check (docs/watch-evidence-model.md)."""
    sources = []
    for item in data.get("evidence_sources") or []:
        if isinstance(item, dict) and str(item.get("url") or "").startswith(("http://", "https://")):
            sources.append({
                "id": _clip(item.get("id"), 10),
                "title": _clip(item.get("title"), 300),
                "url": _clip(item.get("url"), 2000),
            })
    return {
        "cause": _clip(data.get("cause"), 20),
        "held_summary": _clip(data.get("held_summary"), 240),
        "evidence_sources": sources[:4],
        "condition_status": _clip(data.get("condition_status"), 10),
        "condition_verified": bool(data.get("condition_verified")),
        "condition_hash": _clip(data.get("condition_hash"), 64),
    }


def list_watch_history(share_id, db=None, max_items=100):
    """Whitelist compact public history; never expose rerun consensus or raw answers.

    ``opinion_map`` contains only capped stance labels and provider grouping
    derived from structured Differences data. Full version snapshots are read
    separately through :func:`get_watch_version`, so dashboard/history callers
    keep receiving a compact payload.
    """
    db = db if db is not None else db_firestore
    ref = db.collection(SHARES_COLLECTION).document(share_id).collection("watch_history")
    points = []
    docs = ref.order_by("ts", direction=firestore.Query.DESCENDING).limit(max_items).stream()
    for doc in docs:
        data = doc.to_dict() or {}
        ts = data.get("ts")
        score = data.get("agreement_score")
        if not isinstance(ts, datetime) or (score is not None and not isinstance(score, (int, float))):
            continue
        points.append({
            "run_id": str(doc.id),
            "ts": ts,
            "agreement_score": max(0, min(100, int(score))) if score is not None else None,
            "verdict": _clip(data.get("verdict"), 80),
            "changed": bool(data.get("changed")),
            "severity": _clip(data.get("severity"), 10),
            "change_summary": _clip(data.get("change_summary"), 400),
            **_evidence_fields(data),
            "event_type": _clip(data.get("event_type"), 40),
            "baseline_changed": bool(data.get("baseline_changed")),
            "baseline_severity": _clip(data.get("baseline_severity"), 10),
            "baseline_summary": _clip(data.get("baseline_summary"), 400),
            "has_snapshot": bool(data.get("consensus_md")),
            "opinion_map": opinion_map.sanitize_opinion_map(data.get("opinion_map")),
        })
    points.sort(key=lambda item: item["ts"])
    # Movement is decided here, over the whole series, rather than trusted from
    # the stored trigger: older checks were written under a looser rule.
    points = drift_signal.annotate_points(link_credentials.strip_all(points))
    previous_map = None
    for point in points:
        current_map = opinion_map.recalculate_opinion_map(
            point.get("opinion_map"),
            previous_map,
            consensus_changed=bool(point.get("changed")),
        )
        point["opinion_map"] = current_map
        if current_map:
            previous_map = current_map
    return points


def _expired_ids(data) -> list[str]:
    """IDs entfernter, abgelaufener Quellen (``source_redirects``): ihre
    ``[S3]``-Verweise fallen beim Rendern weg statt als Text stehen zu bleiben."""
    values = data.get("expired_source_ids") if isinstance(data, dict) else None
    ids = []
    for value in values if isinstance(values, list) else []:
        match = _SOURCE_ID_RE.match(_clip(value, 10))
        if match and "S%d" % int(match.group(1)) not in ids:
            ids.append("S%d" % int(match.group(1)))
    return ids[:200]


def _watch_version_payload(run_id, data):
    """Whitelist one immutable Watch version for server-side page rendering."""
    if not isinstance(data, dict) or not data.get("consensus_md"):
        return None
    ts = data.get("ts")
    return link_credentials.strip_all({
        "run_id": str(run_id or ""),
        "ts": ts,
        "consensus_md": _clip(data.get("consensus_md"), MAX_CONSENSUS_CHARS),
        "differences_data": sanitize_differences_data(data.get("differences_data")),
        "differences_text": _clip(data.get("differences_text"), MAX_DIFFERENCES_TEXT_CHARS),
        "sources": sanitize_sources(data.get("sources")),
        "expired_source_ids": _expired_ids(data),
        "included_models": _sanitize_str_list(data.get("included_models"), 160, 6),
        "consensus_model": _clip(data.get("consensus_model"), 80),
        "answered_at": ts.isoformat() if isinstance(ts, datetime) else "",
        "agreement_score": data.get("agreement_score"),
        "changed": bool(data.get("changed")),
        "severity": _clip(data.get("severity"), 10),
        "change_summary": _clip(data.get("change_summary"), 400),
        **_evidence_fields(data),
        "trigger": "changed" if data.get("trigger") == "changed" else "stable",
        "event_type": _clip(data.get("event_type"), 40),
        "baseline_changed": bool(data.get("baseline_changed")),
        "baseline_severity": _clip(data.get("baseline_severity"), 10),
        "baseline_summary": _clip(data.get("baseline_summary"), 400),
        "opinion_map": opinion_map.sanitize_opinion_map(data.get("opinion_map")),
    })


def get_watch_version(share_id, run_id, db=None):
    """Return one full, public-safe Watch version by its immutable run id."""
    db = db if db is not None else db_firestore
    run_id = str(run_id or "").strip()
    if not run_id:
        return None
    snap = (
        db.collection(SHARES_COLLECTION).document(share_id)
        .collection("watch_history").document(run_id).get()
    )
    if not snap.exists:
        return None
    return _watch_version_payload(run_id, snap.to_dict() or {})


def get_latest_watch_version(share_id, db=None, max_items=20):
    """Find the newest full snapshot, skipping legacy compact history points."""
    db = db if db is not None else db_firestore
    ref = db.collection(SHARES_COLLECTION).document(share_id).collection("watch_history")
    docs = ref.order_by("ts", direction=firestore.Query.DESCENDING).limit(max_items).stream()
    for doc in docs:
        version = _watch_version_payload(doc.id, doc.to_dict() or {})
        if version:
            return version
    return None


def public_share_payload(data):
    """Whitelist-Serializer für alles, was die öffentliche Seite sehen darf.

    Bewusst KEIN doc.to_dict()-Durchreichen: owner_uid, reports_count,
    indexed/index_eligible, source_result_id usw. bleiben serverintern.
    ``strip_all`` auch hier: Gespeicherte Seiten können älter als die Regel sein.
    """
    created_at = data.get("created_at")
    return link_credentials.strip_all({
        "slug": data.get("slug") or "",
        "question": data.get("question") or "",
        "consensus_md": data.get("consensus_md") or "",
        "differences_data": data.get("differences_data"),
        "differences_text": data.get("differences_text") or "",
        "sources": data.get("sources") or [],
        # Abgelaufene, entfernte Quellen: nur ihre IDs, damit Verweise wegfallen.
        "expired_sources": [{"id": source_id} for source_id in _expired_ids(data)],
        "included_models": data.get("included_models") or [],
        "consensus_model": data.get("consensus_model") or "",
        "answer_mode": AGENT_ANSWER_MODE if data.get("answer_mode") == AGENT_ANSWER_MODE else "",
        "answer_model_label": clean_model_label(data.get("answer_model_label")),
        # The reviewers' notes of an Agent answer.
        "review_notes": (sanitize_review_notes(data.get("review_notes"))
                         if data.get("answer_mode") == AGENT_ANSWER_MODE else None),
        "made_images": made_images(data),
        "from_plan": data.get("answer_origin") == ORIGIN_PLAN,
        "answered_at": data.get("answered_at") or "",
        "created_at": created_at.isoformat() if isinstance(created_at, datetime) else "",
    })


def build_citation(payload, canonical_url, language=None):
    """Server-Pendant zu buildConsensusCitation() – mit kanonischer Share-URL.

    An Agent answer is cited by its own model; the compared models follow
    only when it compared, its reviewers when they reviewed it. Whole
    sentences in ``language``; the question and the names stay as they are.
    """
    included_models = payload.get("included_models") or []
    agent = payload.get("answer_mode") == AGENT_ANSWER_MODE
    if not included_models and not agent:
        return ""

    date_iso = payload.get("answered_at") or payload.get("created_at") or ""
    date = date_iso[:10] if len(date_iso) >= 10 else _utcnow().strftime("%Y-%m-%d")
    parts = []

    def say(text, **params):
        parts.append(i18n.t(text, language, params, context="citation"))

    if payload.get("from_plan"):
        say("Shared on consens.io. ({date}).", date=date)
    else:
        parts.append(f"consens.io. ({date}).")
    question = (payload.get("question") or "").strip()
    if question:
        say('Answer to "{question}".' if agent else 'Consensus answer to "{question}".', question=question)
    else:
        say("Answer." if agent else "Consensus answer.")
    if agent:
        view = consensus_model_view(payload.get("consensus_model"), payload.get("answer_model_label"))
        model = (view or {}).get("model") or (view or {}).get("label") or ""
        if model:
            say("Answer model: {model}.", model=model)
        if included_models:
            say("Models compared: {models}.", models=", ".join(included_models))
        reviewers = (payload.get("review_notes") or {}).get("reviewers") or []
        if reviewers:
            say("Reviewed by: {reviewers}.", reviewers=", ".join(row.get("model") or row["provider"] for row in reviewers))
    else:
        say("Models consulted: {models}.", models=", ".join(included_models))
    consensus_model = (payload.get("consensus_model") or "").strip()
    if consensus_model and not agent:
        say("Consensus model: {model}.", model=consensus_model)
    if payload.get("sources"):
        # Cite the answer's versioned bibliography, not a wall of expiring
        # provider redirect tokens. Original source links remain on the page.
        say("Sources: {url}.", url=f"{canonical_url}#shareSources")
    say("Retrieved from {url}", url=canonical_url)
    return " ".join(parts)


def cleanup_expired_pending(db=None, max_docs=500):
    """Aufräum-Fallback der Retention-Wartung (zusätzlich zur Firestore-TTL-Policy)."""
    db = db if db is not None else db_firestore
    docs = (
        _where(db.collection(PENDING_COLLECTION), "expires_at", "<", _utcnow())
        .limit(max_docs)
        .stream()
    )
    deleted = 0
    for doc in docs:
        doc.reference.delete()
        deleted += 1
    if deleted:
        logging.info("cleanup_expired_pending: removed %d expired pending results", deleted)
    return deleted
