from __future__ import annotations

import os
import threading
from dataclasses import dataclass, field
from typing import Any
from dotenv import load_dotenv

from app.core.entitlements import (
    TIER_FREE,
    TIER_PLUS,
    TIER_PRO,
    normalize_tier,
)

# A unit-test process, also one a test spawns, never reads the local .env.
if os.environ.get("UNIT_TEST_MODE") != "1":
    load_dotenv()


@dataclass(frozen=True)
class ModelConfig:
    internal_id: str
    provider: str
    api_model: str
    label: str
    is_free: bool = True
    is_pro: bool = False
    is_low_reasoning: bool = False
    accepts_attachments: bool = True
    request_config: dict[str, Any] = field(default_factory=dict)

DEFAULT_LIMITS = {
    # Keine Run-Kontingente: Compare, Consensus, Reasoning-Laeufe und Agent
    # teilen ein Tokenkonto pro Stufe (app/services/agent_budget_config.py,
    # Admin-Tab Limits). Gespeicherte Altwerte (free/plus/pro_consensus_run_limit,
    # *_deep_think_run_limit) laesst normalize_limits_config weg.
    "free_max_words": 500,
    "plus_max_words": 500,
    "pro_max_words": 500,
    "free_max_tokens": 4096,
    "plus_max_tokens": 4096,
    "pro_max_tokens": 4096,
    # Output-Cap eines Laufs mit eingeschaltetem Reasoning-Schalter, fuer
    # alle Stufen gleich: max(normales Stufenlimit, dieser Wert). Ein altes
    # pro_deep_search_max_tokens in Firestore wird einmalig hierher
    # uebernommen (normalize_limits_config).
    "reasoning_max_tokens": 8192,
    "consensus_max_tokens": 8192,
    "differences_max_tokens": 8192,
    # Der Coverage-Judge schreibt eine Zeile pro Konsens-Satz und Modell
    # (bis zu 80 Saetze x 8 Familien). Das ist mehr Ausgabe als beim
    # Differences-Judge, aber auf einem guenstigen Standard-Judge.
    "coverage_max_tokens": 12288,
    # Eingabe-Caps der Consensus-Pipeline: Antworten/Frage werden begrenzt,
    # bevor sie in den Engine-Prompt fliessen (Kosten-/Abuse-Schutz).
    # Grosszuegig gewaehlt, damit legitime Reasoning-Antworten (8192
    # Output-Tokens) nie gekappt werden.
    "consensus_max_answer_chars": 40_000,
    "consensus_max_question_chars": 8_000,
    # Die vorherige Frage, die ein Compare-Bookmark mitspeichert
    # (previousQuestion kommt vom Client).
    "followup_max_question_chars": 4_000,
    # Qualitätsfilter für index_eligible von Share-Snapshots:
    # steuert nur die Eligibility-Anzeige, indexed setzt weiterhin der Admin.
    "share_min_consensus_chars": 600,
    "share_min_sources": 2,
    "share_min_models": 3,
    "share_question_min_chars": 15,
    "share_question_max_chars": 300,
    "watch_free_active_limit": 1,
    "watch_plus_active_limit": 3,
    "watch_pro_active_limit": 5,
    "watch_max_runs_per_day": 50,
    # Watches that run the Agent (agent_watches.py): active
    # ones per tier and the shortest interval in hours (Max: Free 2 daily,
    # Plus 5 every 6 hours, Pro 20 hourly). Each run books on the account's
    # own allowance; the runs per day are a safety net for the whole server.
    "agent_watch_free_active_limit": 2,
    "agent_watch_plus_active_limit": 5,
    "agent_watch_pro_active_limit": 20,
    # One-time tasks still ahead, beside the recurring ones: each costs one run.
    "agent_watch_free_once_limit": 5,
    "agent_watch_plus_once_limit": 20,
    "agent_watch_pro_once_limit": 50,
    "agent_watch_free_min_hours": 24,
    "agent_watch_plus_min_hours": 6,
    "agent_watch_pro_min_hours": 1,
    # Runs a day: the server's runaway guard and each account's share of it,
    # so one account's Watches never stop everyone else's (Pro at most 20
    # hourly = 480).
    "agent_watch_max_runs_per_day": 3000,
    "agent_watch_max_runs_per_account_day": 500,
    # 1 = the Consensus Watches (watch_service.py) are archived: none is
    # made or checked, nothing more is sent, their pages stay as they last
    # were. New Watches run the Agent.
    "consensus_watches_archived": 1,
    # Daily evidence probes between two full checks (one cheap model with web
    # search each, see app/services/watch_probe.py). 0 switches them off.
    "watch_probe_max_per_day": 100,
    # 1 = taegliches Intervall bleibt Pro vorbehalten, 0 = auch Free darf
    # taeglich pruefen lassen (Boolean als 0/1, damit es ins numerische
    # Admin-Limits-Raster passt).
    "watch_daily_interval_requires_pro": 1,
    # 1 = Plus darf das taegliche Intervall auch dann, wenn es fuer Free
    # gesperrt ist. Greift nur, solange die Zeile darueber 1 ist.
    "watch_plus_daily_interval_allowed": 1,
}

# Eigene Konstante statt OPENAI_LUNA_MODEL: Prod speichert genau diese ID,
# und die Admin-Speicherung nimmt ein Modell ausserhalb der OpenAI-Liste nur
# an, solange es dem Code-Default gleicht (admin.update_models). Ein Wechsel
# des Memory-Edit-Modells ist eine eigene Entscheidung, kein Nebeneffekt des
# Familien-Defaults.
MEMORY_EDIT_MODEL = "gpt-5.6-luna"

# Persistente Admin-Konfiguration fuer explizite User-Memory-Edits. Diese
# Defaults sind absichtlich konservativ und werden fuer jedes fehlende oder
# ungueltige Firestore-Feld einzeln verwendet.
DEFAULT_MEMORY_EDIT_CONFIG = {
    "memory_edit_enabled": True,
    "memory_edit_model": MEMORY_EDIT_MODEL,
    "memory_free_chars": 12_000,
    "memory_plus_chars": 18_000,
    "memory_pro_chars": 24_000,
    "memory_free_ai_edits_daily": 5,
    "memory_plus_ai_edits_daily": 15,
    "memory_pro_ai_edits_daily": 30,
    "memory_ai_edits_per_minute": 5,
    "memory_edit_input_chars": 500,
    # The decision JSON with a memory of 300 characters (agent_memory.MAX_ITEM_CHARS):
    # about 115 tokens in German, 165 in Greek, 280 in Japanese or Chinese. A
    # reply cut off at the cap is no JSON and fails as invalid_model_patch.
    "memory_edit_output_tokens": 300,
    "memory_edit_timeout_seconds": 10,
    "memory_global_calls_daily": 5_000,
}

MEMORY_EDIT_CONFIG = DEFAULT_MEMORY_EDIT_CONFIG.copy()

LIMITS = DEFAULT_LIMITS.copy()
_RUNTIME_CONFIG_LOCK = threading.RLock()

MAX_TOKENS = LIMITS["pro_max_tokens"]
CONSENSUS_MAX_TOKENS = LIMITS["consensus_max_tokens"]
DIFFERENCES_MAX_TOKENS = LIMITS["differences_max_tokens"]
COVERAGE_MAX_TOKENS = LIMITS["coverage_max_tokens"]
# Reasoning-Schalter (Compare/Consensus): fuellt eine noch offene Modell-
# Policy mit diesem Effort. Explizite Modell-Policies gewinnen weiterhin.
REASONING_EFFORT_ON = "high"
# Zentrale Reasoning-Policy fuer alle festen Laufarten. Modellbezogene
# Overrides stehen weiter unten in MODEL_REQUEST_CONFIG. Aufrufer sollen
# keine String-Literale mehr verteilen: So kann das Admin-Dashboard denselben
# autoritativen Stand anzeigen, den die Requests tatsaechlich verwenden.
REASONING_EFFORT_FOR_JUDGE = "low"
REASONING_EFFORT_FOR_JUDGE_BY_PROVIDER = {"mistral": "none"}
REASONING_EFFORT_FOR_MEMORY_EDIT = "none"
# Je Familie die aktuelle Generation, wie die Admin-Listen in Prod. Alte IDs
# leben nur noch als Literale dort, wo gespeicherte Antworten oder Pins sie
# brauchen (MODEL_LABEL_OVERRIDES, share_snapshots, benchmark/config.py);
# migriert werden sie nicht, sonst truegen alte Antworten den neuen Namen.
OPENAI_LUNA_MODEL = "gpt-6-luna"
DEFAULT_OPENAI_MODEL = OPENAI_LUNA_MODEL
OPENAI_TERRA_MODEL = "gpt-6.1-terra"
OPENAI_SOL_MODEL = "gpt-6.2-sol"
OPENAI_ASTRA_MODEL = "gpt-6.3-astra"
# Offene Modelle (Gewichte auf Hugging Face) fuer das Preset "Open Models".
# gpt-oss-120b liest nur Text und denkt zwingend (Stufe "low", siehe
# MODEL_REQUEST_CONFIG); im Preset steht Qwen3.8 27B statt seiner,
# waehlbar bleibt es. Gemma 4 31B nimmt Text und Bilder.
OPENAI_OSS_MODEL = "gpt-oss-120b"
GEMMA_MODEL = "gemma-4-31b-it"
DEFAULT_MISTRAL_MODEL = "mistral-small-latest"
MISTRAL_PRO_MODEL = "mistral-medium-3-5"
DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5.5"
ANTHROPIC_SONNET_MODEL = "claude-sonnet-5.5"
ANTHROPIC_PRO_MODEL = "claude-opus-5.5"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
GEMINI_FLASH_MODEL = DEFAULT_GEMINI_MODEL
GEMINI_38_FLASH_MODEL = "gemini-3.8-flash"
GEMINI_HYDROGEN_MODEL = "gemini-4-hydrogen"
GEMINI_NEON_MODEL = "gemini-4-neon"
GEMINI_PRO_MODEL = "gemini-4-carbon"
# V4.1 Flash statt V4 Flash. Prod-Receipts 2026-09-30 bis 10-14: V4 Flash
# brauchte als Vergleichsantwort im Median 63 s (bis 299 s) und war in 10 von
# 16 Laeufen das langsamste Modell; V4.1 Flash 18 s (hoechstens 39 s), pro
# Antwort gleich teuer (~1,4 Cent, die Suche dominiert). Alte Auswahlen,
# Presets und Admin-Listen migrieren hierher (DEEPSEEK_MODEL_MIGRATIONS).
DEEPSEEK_FLASH_MODEL = "deepseek-v4.1-flash"
DEEPSEEK_V4_FLASH_MODEL = "deepseek-v4-flash"  # alte ID, migriert
# V4.1 Flash 1017 statt V4 Pro als DeepSeek-Pro. Artificial
# Analysis: 45 statt 39 Punkte gegenueber V4.1 Flash (Index v5: 32, mit GLM 5.3
# bestes offenes Modell), Nicht-Halluzinationsrate 33 statt 4 %; schon V4.1
# Flash lag dort vor V4 Pro 0813. Ueber die schnellste Route (Together) kostet
# sie 0,30/1,20 $ je Mio. Token, V4 Pro im Katalog 0,96/1,91 $. Live-Probe mit dem echten
# Vergleichsaufruf, 8 Fragen gegen V4.1 Flash: blind 8:8, sie denkt aber etwa
# doppelt so lang (267 statt 206 s gesamt). Deshalb nur im Pro-Slot, Daily und
# Open Models bleiben bei V4.1 Flash. Gespeicherte V4-Pro-Auswahlen migrieren
# hierher (DEEPSEEK_MODEL_MIGRATIONS).
DEEPSEEK_PRO_MODEL = "deepseek-v4.1-flash-1017"
DEEPSEEK_V4_PRO_MODEL = "deepseek-v4-pro"  # alte ID, migriert
# Basis-Default wie bei jeder anderen Familie das guenstige Modell: daran
# haengen die Consensus-Engine "DeepSeek" (als free ausgewiesen), der
# Standard-Judge der Differences-Engine und der Fallback in engines.py fuer
# Aufrufe ohne ausdrueckliche Modellwahl. Wo Pro gewollt ist, steht es
# ausdruecklich da -- Alias "DeepSeek-Pro" und judge_models_pro.
DEFAULT_DEEPSEEK_MODEL = DEEPSEEK_FLASH_MODEL
# Grok 4.3 ist ein Eintrag wie jedes andere Modell: es denkt von sich aus
# ("low"), der Reasoning-Schalter und das Reasoning-Menue des Agenten setzen
# die Stufe. Die alten Varianten "Grok 4.3/4.20 · No reasoning" und
# "· Reasoning" stellten eine Einstellung als eigenes Modell dar; ihre IDs
# migrieren hierher (GROK_MODEL_MIGRATIONS).
GROK_BASE_MODEL = "grok-4.3"
GROK_NO_REASONING_MODEL = "grok-4.3-no-reasoning"  # alte ID, migriert
GROK_FAST_MODEL = GROK_BASE_MODEL
DEFAULT_GROK_MODEL = GROK_BASE_MODEL
# Modelle hinter den "<Familie>-Pro"-Aliassen, soweit sie nicht schon oben
# stehen. Bewusst benannt, damit die Provider-Registry ohne Stringliterale
# auskommt.
# OpenAI-Pro ist Sol, nicht Astra: Astra kostet 8/40 $ je Mio. Token, das
# Vierfache von Sol (2/10) und das Doppelte von Opus 5.5 (4/20), und der
# Alias treibt Konsens-Engine und Pro-Bewerter.
OPENAI_PRO_MODEL = OPENAI_SOL_MODEL
GROK_PRO_MODEL = "grok-4.7"
KIMI_BASE_MODEL = "kimi-k2.6"
# K3.1 Pro statt K3: auf der Moonshot-Route, die Kimi faehrt,
# kostet es 2/10 $ je Mio. Token statt 3/15 $. Live-Probe mit Suche je 6
# Antworten: mit "low" suchte es jedes Mal und brauchte fuer die kurze
# Zinsfrage 19 s (K3 mit enabled=true 26 s); mit enabled=true
# (Moonshot denkt dann auf "max") blieben 2 von 6 Antworten leer, weil das
# Denken das Output-Limit aufbrauchte. Gespeicherte K3-Auswahlen migrieren
# hierher (KIMI_MODEL_MIGRATIONS).
KIMI_PRO_MODEL = "kimi-k3.1-pro"
KIMI_K3_MODEL = "kimi-k3"  # alte ID, migriert
GLM_BASE_MODEL = "glm-5.3-flash"
GLM_PRO_MODEL = "glm-5.3"
# Meta Superintelligence Labs fuehrt seine Modelle bei OpenRouter unter
# "meta/" als Muse-Reihe. Basis ist Ember (0,10/0,50 $ je Mio. Token, 1 Mio.
# Kontext, liest auch PDFs), ohne offene Gewichte. Glimmer 30B (0,30/1,20 $)
# bleibt als offenes Meta-Modell waehlbar. Pro ist Spark 1.3 (1,25/4,25 $).
# Der billigere "muse-spark-1.3-contributor"-Tarif ist bewusst NICHT
# aufgenommen: dort duerfen Prompts und Antworten in Metas Produkte
# einfliessen, was der Zusage in Terms/Privacy widerspricht, dass kein
# Anbieter Prompts sammelt (Routing data_collection=deny).
MUSE_BASE_MODEL = "muse-ember"
# Embers Nachfolger, Standard-Chatmodell jedes Kontos ohne eigene Wahl
# (agent_client.CHAT_DEFAULT_MODEL), bezahlt bei denselben Anbietern wie
# Ember (Meta, Google Vertex). Nie die Gratis-Variante ":free": OpenRouter
# begrenzt sie je Konto, also fuer alle Nutzer zusammen, und ein 429 mitten
# im Lauf kostet die schon bezahlte Arbeit davor.
MUSE_EMBER_11_MODEL = "muse-ember-1.1"
MUSE_GLIMMER_MODEL = "muse-glimmer-30b"
MUSE_PRO_MODEL = "muse-spark-1.3"
# Alibabas Qwen. Basis ist das offene, dichte
# Qwen3.8 27B (0,04/1,35 $ je Mio. Token, Text und Bilder, 20 Anbieter, am
# schnellsten bei Cerebras). Pro ist das Flaggschiff Qwen4 Max (1,50/4,50 $,
# ohne offene Gewichte, nur bei Alibaba).
QWEN_BASE_MODEL = "qwen3.8-27b"
QWEN_PRO_MODEL = "qwen4-max"
# Xiaomis MiMo. Beide Modelle haben offene
# Gewichte, lesen Text, Bilder, Video und Audio. Basis ist MiMo V2.6 Flash
# (0,14/0,28 $ je Mio. Token, zehn Anbieter), Pro MiMo V2.6 Pro (0,43/0,87 $).
# Live-Probe mit Suche: Flash 5-11 s, Pro 53-127 s (DeepInfra).
MIMO_BASE_MODEL = "mimo-v2.6-flash"
MIMO_PRO_MODEL = "mimo-v2.6-pro"

# Modelle, die OpenRouter mit provider.zdr=true nicht bedienen konnte: kein
# Endpunkt in GET /api/v1/endpoints/zdr, jeder Aufruf endete mit 404 "No
# endpoints found matching your data policy" (Muse Spark mit 403 wegen der
# fehlenden 18+-Bestaetigung). Live-Probe 2026-10-08. Sie bleiben Tombstones
# (REMOVED_MODEL_IDS): nicht waehlbar, auch wenn die Firestore-Modellliste sie
# noch fuehrt. ZDR gilt nur in Chats mit Google-Daten; wieder aufnehmen erst
# nach einem echten Aufruf mit dem heutigen Routing
# (openrouter_contract.DEFAULT_PROVIDER_ROUTING).
ZDR_UNAVAILABLE_MODEL_IDS = frozenset({
    "gpt-3.5-turbo",                  # nur OpenAI direkt, kein Azure-Endpunkt
    "chat-latest",                    # nur OpenAI direkt, nicht im Katalog
    "gemini-3.1-flash-lite-preview",  # nur Google AI Studio (kein ZDR)
    MUSE_PRO_MODEL,                   # nur Meta (kein ZDR, dazu 18+-Pflicht)
})

# ---------------------------------------------------------------------------
# Provider-Registry: die eine Quelle fuer alles, was je Modellfamilie gilt.
# Eine neue Familie ist ein Eintrag hier plus ihre Modelle in der Admin-DB --
# nicht ein Dutzend paralleler Dicts. Die abgeleiteten Strukturen darunter
# (Defaults, Labels, OpenRouter-Praefixe, Judge-Basis, Consensus-Aliasse)
# behalten ihre Namen, weil Module und Tests sie direkt importieren.
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class ProviderConfig:
    key: str
    label: str
    openrouter_prefix: str
    # Guenstiges Standardmodell der Familie (Alias "<Label>") und Premium-
    # Modell (Alias "<Label>-Pro"). Der Basis-Default ist IMMER das guenstige
    # Modell; wo Pro gewollt ist, steht es ausdruecklich da.
    base_model: str
    pro_model: str
    # Erlaubte Modelle. Wird von der Admin-Konfiguration IN PLACE mutiert --
    # die ALLOWED_*_MODELS-Aliasse zeigen auf genau dieses Set.
    models: set[str] = field(default_factory=set)
    # Modelle, die auch nach einem Admin-Override erlaubt bleiben muessen,
    # weil Presets/Aliasse auf sie zeigen (base/pro implizit).
    required_models: frozenset[str] = frozenset()
    # Praesentation. Die App zeigt eine Familie unter bis zu drei Namen; die
    # DOM-IDs sind Vertrag mit CSS, JS und den E2E-Tests und leiten sich aus
    # dom_key/short_label ab.
    dom_key: str = ""        # ID-Stamm im DOM ("anthropic" -> "claude")
    title: str = ""          # Ueberschrift der Antwortbox ("openai" -> "ChatGPT")
    short_label: str = ""    # data-short-label, Chips, Checkbox-ID
    icon: str = ""           # Datei unter static/icons/chat_icons/
    icon_class: str = ""     # zusaetzliche CSS-Klasse am <img>
    citation_label: str = "" # ausgeschriebener Name in Zitaten
    # Produktregel auf Modellebene: None = alle Modelle koennen Anhaenge
    # verarbeiten (nativ oder ueber Text-Fallback), leeres Set = keines. Das
    # ist bewusst feiner als Provider-Support: GLM 5.3 Flash ist multimodal,
    # GLM 5.3 dagegen text-only.
    attachment_models: frozenset[str] | None = None
    # Einzelne Modelle einer sonst anhangfaehigen Familie, die nur Text lesen
    # (gpt-oss-120b): eine Liste aller uebrigen waere bei jedem neuen
    # Admin-Modell nachzupflegen.
    text_only_models: frozenset[str] = frozenset()

    def model_accepts_attachments(self, model_id: str | None) -> bool:
        model = str(model_id or "")
        return model not in self.text_only_models and (
            self.attachment_models is None or model in self.attachment_models
        )

    @property
    def response_id(self) -> str:
        return f"{self.dom_key}Response"

    @property
    def select_id(self) -> str:
        return f"{self.dom_key}ModelSelect"

    @property
    def text_id(self) -> str:
        return f"{self.dom_key}ModelText"

    @property
    def checkbox_id(self) -> str:
        return f"select{self.short_label}"

    @property
    def ask_endpoint(self) -> str:
        return f"/ask_{self.dom_key}"

    @property
    def icon_url(self) -> str:
        # Mit Inhalts-Hash: Browser behalten das Logo ein Jahr, statt es auf
        # jeder Seite neu zu bestaetigen (/static ohne Hash ist no-cache).
        from app.core.assets import asset_url

        return asset_url(f"/static/icons/chat_icons/{self.icon}")


def _provider(key, label, prefix, base, pro, models, required=(),
              dom_key="", title="", short_label="", icon="", icon_class="",
              citation_label="", attachment_models=None, text_only_models=()):
    dom_key = dom_key or key
    title = title or label
    short_label = short_label or title
    return ProviderConfig(
        key=key,
        label=label,
        openrouter_prefix=prefix,
        base_model=base,
        pro_model=pro,
        models=set(models),
        required_models=frozenset({base, pro, *required}),
        dom_key=dom_key,
        title=title,
        short_label=short_label,
        icon=icon or f"{key}.png",
        icon_class=icon_class,
        citation_label=citation_label or label,
        attachment_models=(
            None if attachment_models is None else frozenset(attachment_models)
        ),
        text_only_models=frozenset(text_only_models),
    )


PROVIDERS: dict[str, ProviderConfig] = {
    provider.key: provider
    for provider in (
        _provider(
            "openai", "OpenAI", "openai/", DEFAULT_OPENAI_MODEL, OPENAI_PRO_MODEL,
            {
                OPENAI_LUNA_MODEL, OPENAI_SOL_MODEL, OPENAI_TERRA_MODEL,
                OPENAI_ASTRA_MODEL, OPENAI_OSS_MODEL,
            },
            required=(OPENAI_LUNA_MODEL, OPENAI_OSS_MODEL),
            title="ChatGPT", short_label="OpenAI",
            icon="chatgpt.png", icon_class="chatgpt-logo",
            text_only_models=(OPENAI_OSS_MODEL,),
        ),
        _provider(
            "mistral", "Mistral", "mistralai/", DEFAULT_MISTRAL_MODEL, MISTRAL_PRO_MODEL,
            {DEFAULT_MISTRAL_MODEL, MISTRAL_PRO_MODEL},
        ),
        _provider(
            "anthropic", "Anthropic", "anthropic/", DEFAULT_ANTHROPIC_MODEL, ANTHROPIC_PRO_MODEL,
            {DEFAULT_ANTHROPIC_MODEL, ANTHROPIC_SONNET_MODEL, ANTHROPIC_PRO_MODEL},
            dom_key="claude", title="Claude", icon="claude.png",
            citation_label="Anthropic Claude",
        ),
        _provider(
            "gemini", "Gemini", "google/", DEFAULT_GEMINI_MODEL, GEMINI_PRO_MODEL,
            {
                GEMINI_FLASH_MODEL, GEMINI_38_FLASH_MODEL, GEMINI_HYDROGEN_MODEL,
                GEMINI_PRO_MODEL, GEMINI_NEON_MODEL, GEMMA_MODEL,
            },
            required=(GEMINI_38_FLASH_MODEL, GEMMA_MODEL),
            icon="gemini-icon.png", citation_label="Google Gemini",
        ),
        _provider(
            "deepseek", "DeepSeek", "deepseek/", DEFAULT_DEEPSEEK_MODEL, DEEPSEEK_PRO_MODEL,
            {DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL},
            attachment_models=(),
        ),
        _provider(
            "grok", "Grok", "x-ai/", DEFAULT_GROK_MODEL, GROK_PRO_MODEL,
            {GROK_BASE_MODEL, GROK_PRO_MODEL},
            icon_class="grok-logo",
        ),
        _provider(
            "kimi", "Kimi", "moonshotai/", KIMI_BASE_MODEL, KIMI_PRO_MODEL,
            {KIMI_BASE_MODEL, KIMI_PRO_MODEL},
            icon="kimi.svg", icon_class="mono-logo", citation_label="Moonshot AI Kimi",
        ),
        _provider(
            "glm", "GLM", "z-ai/", GLM_BASE_MODEL, GLM_PRO_MODEL,
            {GLM_BASE_MODEL, GLM_PRO_MODEL},
            icon="zai.svg", icon_class="mono-logo", citation_label="Z.ai GLM",
            attachment_models=(GLM_BASE_MODEL,),
        ),
        _provider(
            "meta", "Meta", "meta/", MUSE_BASE_MODEL, MUSE_PRO_MODEL,
            {MUSE_BASE_MODEL, MUSE_EMBER_11_MODEL, MUSE_GLIMMER_MODEL, MUSE_PRO_MODEL},
            dom_key="muse", title="Muse", short_label="Muse",
            icon="meta.svg", icon_class="mono-logo", citation_label="Meta Muse",
        ),
        _provider(
            "qwen", "Qwen", "qwen/", QWEN_BASE_MODEL, QWEN_PRO_MODEL,
            {QWEN_BASE_MODEL, QWEN_PRO_MODEL},
            icon="qwen.svg", icon_class="mono-logo", citation_label="Alibaba Qwen",
        ),
        _provider(
            "xiaomi", "Xiaomi", "xiaomi/", MIMO_BASE_MODEL, MIMO_PRO_MODEL,
            {MIMO_BASE_MODEL, MIMO_PRO_MODEL},
            dom_key="mimo", title="MiMo", short_label="MiMo",
            icon="xiaomi.svg", icon_class="mono-logo", citation_label="Xiaomi MiMo",
        ),
    )
}

def _all_allowed_models() -> set[str]:
    """Alle erlaubten Modelle ueber alle Familien."""
    return set().union(*(provider.models for provider in PROVIDERS.values()))


DEFAULT_MODEL_BY_PROVIDER = {
    provider.key: provider.base_model for provider in PROVIDERS.values()
}

# Defaults fuer Nutzer ohne Pro: durchweg die guenstigen Basis-Modelle.
FREE_DEFAULT_MODEL_BY_PROVIDER = dict(DEFAULT_MODEL_BY_PROVIDER)

# Unveraenderliche Basis fuer den Free-Default je Provider. Der Admin kann den
# Free-Default pro Provider in Firestore (Feld "defaults") ueberschreiben; ohne
# Override gilt diese Basis (siehe apply_default_models).
_BASE_FREE_DEFAULTS = dict(FREE_DEFAULT_MODEL_BY_PROVIDER)

# Antwortmodelle fuer geplante Consensus-Watches. Pro Tier kann je Provider
# genau ein Modell aktiv sein; ohne gespeicherte Konfiguration gelten diese
# drei guenstigen Modelle.
_BASE_WATCH_MODELS_BY_TIER = {
    "free": {
        "openai": DEFAULT_OPENAI_MODEL,
        "mistral": DEFAULT_MISTRAL_MODEL,
        "gemini": DEFAULT_GEMINI_MODEL,
    },
    "pro": {
        "openai": DEFAULT_OPENAI_MODEL,
        "mistral": DEFAULT_MISTRAL_MODEL,
        "gemini": DEFAULT_GEMINI_MODEL,
    },
}
WATCH_MODELS_BY_TIER = {
    tier: dict(models) for tier, models in _BASE_WATCH_MODELS_BY_TIER.items()
}

PROVIDER_LABEL_BY_ID = {
    provider.key: provider.label for provider in PROVIDERS.values()
}


def provider_label(provider: str | None) -> str:
    value = str(provider or "").lower()
    return PROVIDER_LABEL_BY_ID.get(value, value or "Provider")

# Separate Synthese-Engine fuer Consensus-Watches. Sie ist bewusst nicht an
# eines der Antwortmodelle gebunden: der konfigurierte Provider kann den
# Consensus aus den unabhaengigen Antworten erzeugen, ohne selbst eine
# Antwortposition beizusteuern. Dokumente ohne gespeicherten Wert nehmen
# OpenAI, solange der Provider verfuegbar ist.
_BASE_WATCH_CONSENSUS_MODELS_BY_TIER = {
    "free": "OpenAI",
    "pro": "OpenAI",
}
WATCH_CONSENSUS_MODELS_BY_TIER = dict(_BASE_WATCH_CONSENSUS_MODELS_BY_TIER)

# Vom Admin gepflegte Anzeige-Reihenfolge der Modelle je Provider in den normalen
# Pickern. Leere Liste => deterministischer Auto-Sort (model_picker_sort_key).
MODEL_ORDER_BY_PROVIDER: dict[str, list[str]] = {
    provider: [] for provider in DEFAULT_MODEL_BY_PROVIDER
}

# Standard-Judges der Differences-Engine je Provider (Pro-Judges
# loesen weiterhin ueber die "<Familie>-Pro"-Aliasse auf, siehe
# consensus_engine._judge_engine). Vom Admin ueber Firestore (Feld
# "judge_models") umstellbar; ungueltige Werte fallen je Provider auf die
# Basis zurueck (siehe apply_judge_models). WICHTIG: das dict wird in-place
# mutiert, damit der Modul-Alias in consensus_engine live bleibt.
# OpenAI-Standard-Judge ist Luna (Max-Entscheidung), nicht das
# guenstige Basis-Antwortmodell.
_BASE_DIFFERENCES_JUDGE_BY_PROVIDER = {**DEFAULT_MODEL_BY_PROVIDER, "openai": OPENAI_LUNA_MODEL}
DIFFERENCES_JUDGE_MODEL_BY_PROVIDER = dict(_BASE_DIFFERENCES_JUDGE_BY_PROVIDER)

# Anzeige-Reihenfolge der Familien-Aliasse im Consensus-Picker. Familien ohne
# Eintrag haengen in Registry-Reihenfolge hinten an.
_CONSENSUS_ALIAS_ORDER = [
    "grok", "openai", "anthropic", "mistral", "gemini", "deepseek", "kimi", "glm",
    "meta", "qwen", "xiaomi",
]


def _consensus_alias_providers() -> list[ProviderConfig]:
    ordered = [PROVIDERS[key] for key in _CONSENSUS_ALIAS_ORDER if key in PROVIDERS]
    listed = {provider.key for provider in ordered}
    ordered += [
        provider for provider in PROVIDERS.values() if provider.key not in listed
    ]
    return ordered


DEFAULT_CONSENSUS_MODELS = [
    GEMINI_38_FLASH_MODEL,
    OPENAI_LUNA_MODEL,
    OPENAI_TERRA_MODEL,
    *(provider.label for provider in _consensus_alias_providers()),
    *(
        f"{provider.label}-Pro" for provider in _consensus_alias_providers()
        if provider.pro_model not in ZDR_UNAVAILABLE_MODEL_IDS
    ),
]

ALLOWED_CONSENSUS_MODELS = list(DEFAULT_CONSENSUS_MODELS)
# Produktdefinition der Model-Set-Presets. Die Antwortmodelle plus
# Consensus-Engine koennen getrennt davon aus Firestore ueberschrieben werden;
# "Custom" oeffnet weiterhin die volle Engine-Liste.
# High Quality (interne ID: thorough) bleibt als Produktregel Pro-only; Daily
# (interne ID: fast) und Open Models (interne ID: balanced) werden bei der
# Admin-Normalisierung strikt auf Free-faehige Modelle begrenzt.
# Die IDs sind Vertrag (Firestore-Overrides, gespeicherte Nutzerauswahl) und
# bleiben deshalb unveraendert, auch wenn sich das Label aendert.
# Open Models: Modelle mit offenen Gewichten als zweite Meinung. Free-Presets
# haben je Familie praktisch nur ein aktuelles Modell, ein zweites Free-Preset
# kann sich also nur in der Aufstellung unterscheiden.
# Daily und Open Models haben wenige Modelle statt sechs (Max): sie pruefen
# die Arbeit des Agenten, und jede Aktion mit Aussenwirkung wartet, bis alle
# "go" sagen; sechs Pruefer machten das zaeh.
# Ein Preset waehlt die Pruefer des Agenten
# (und die Modelle, die compare_models fragt); die Hinweise sagen, wie sie
# pruefen, keine Zahl, denn die Aufstellung kommt aus Firestore.
# Ein Preset hat so viele Modelle wie seine Basis (_normalize_preset_answers).
CONSENSUS_PRESET_DEFINITIONS = [
    {
        "id": "fast",
        "label": "Daily",
        "hint": "Fast reviewers from different labs",
        "pro_only": False,
    },
    {
        "id": "balanced",
        "label": "Open Models",
        "hint": "Only open models review",
        "pro_only": False,
    },
    {
        "id": "thorough",
        "label": "High Quality",
        "hint": "The strongest models, for more of your allowance",
        "pro_only": True,
    },
]

PRESET_MODELS_VERSION = 1
_BASE_CONSENSUS_PRESET_MODELS = {
    # Daily uses two reviewers from different labs. Open Models below
    # stays open-weight even when the default reviewers change.
    "fast": {
        "answers": {
            "anthropic": DEFAULT_ANTHROPIC_MODEL,
            "openai": OPENAI_LUNA_MODEL,
        },
        "consensus": "Gemini",
    },
    # Qwen statt gpt-oss-120b: gpt-oss kam vom selben Labor wie
    # der Schreiber (Luna), las nur Text und nannte in der Live-Probe trotz
    # Suche den EZB-Einlagezins von 2024 und die Foerderung von 2024.
    # Qwen, DeepSeek Flash und GLM Flash: offene Gewichte aus drei Laboren,
    # alle guenstig (ohne Kimi, Gemma und Muse: drei Pruefer reichen, Kimi
    # kostet ein Vielfaches).
    "balanced": {
        "answers": {
            "qwen": QWEN_BASE_MODEL,
            "deepseek": DEEPSEEK_FLASH_MODEL,
            "glm": GLM_BASE_MODEL,
        },
        "consensus": OPENAI_LUNA_MODEL,
    },
    # Drei starke Pruefer aus drei Laboren statt sechs: sechs
    # teure Modelle pruefen jeden Schritt und jede Aktion wartet auf alle; ohne
    # OpenAI, aus dem das Standard-Chatmodell kommt. Gemini mit 3.8 Flash wie
    # die Prod-Aufstellung, nicht mit dem Pro-Modell Gemini 4 Carbon.
    "thorough": {
        "answers": {
            "anthropic": ANTHROPIC_PRO_MODEL,
            "gemini": GEMINI_38_FLASH_MODEL,
            "grok": GROK_PRO_MODEL,
        },
        "consensus": "Gemini-Pro",
    },
}
# Alte gespeicherte Preset-Werte, die bei einem Deploy automatisch auf die
# aktuelle Basis migriert werden. Das Modell bleibt ausserhalb des Presets
# weiterhin erlaubt, solange andere Flows/Aliase es noch verwenden. Fuehrt die
# Basis die Familie gar nicht mehr (Open Models ohne OpenAI), faellt sie aus
# dem Preset, und die Basis fuellt den freien Platz.
DEPRECATED_CONSENSUS_PRESET_MODELS = {
    "thorough": {"openai": {"gpt-5.5"}},
    "balanced": {"openai": {OPENAI_OSS_MODEL}},
}
CONSENSUS_PRESET_MODELS = {
    preset_id: {
        "answers": dict(models["answers"]),
        "consensus": models["consensus"],
    }
    for preset_id, models in _BASE_CONSENSUS_PRESET_MODELS.items()
}
# The Agent's reviewers when a message names none: Daily. Open Models is a
# second opinion rather than a default.
DEFAULT_CONSENSUS_PRESET = "fast"
# The lineup of the consensus API: Open Models, not Daily with its two
# reviewers: a consensus needs two finished answers, and with three one
# failed model does not fail the run.
API_CONSENSUS_PRESET = "balanced"
# The preset the app's model picker starts from (static/js/user-settings.js).
APP_DEFAULT_CONSENSUS_PRESET = "fast"

VALID_LEADERBOARD_MODELS = {
    label
    for provider in PROVIDERS.values()
    for label in (provider.label, f"{provider.label}-Pro")
}

CONSENSUS_ENGINE_ALIASES = {
    alias: (provider.key, model)
    for provider in PROVIDERS.values()
    for alias, model in (
        (provider.label, provider.base_model),
        (f"{provider.label}-Pro", provider.pro_model),
    )
}

# Pro-Judges der Differences-/Resolve-Engine je Provider. Basis sind die
# API-Modelle der "<Familie>-Pro"-Aliasse; vom Admin ueber Firestore (Feld
# "judge_models_pro") umstellbar. Wie DIFFERENCES_JUDGE_MODEL_BY_PROVIDER
# in-place mutiert (Modul-Aliasse bleiben live).
_BASE_PRO_JUDGE_BY_PROVIDER = {
    # Ohne waehlbares Pro-Modell (Meta) urteilt das Basis-Modell der Familie.
    provider.key: (
        provider.base_model if provider.pro_model in ZDR_UNAVAILABLE_MODEL_IDS
        else provider.pro_model
    )
    for provider in PROVIDERS.values()
}
PRO_JUDGE_MODEL_BY_PROVIDER = dict(_BASE_PRO_JUDGE_BY_PROVIDER)

# Kleines Modell je Familie fuer Chat-Titel (app/services/chat_titles.py). Der eine
# OpenRouter-Key gilt fuer alle Familien. Das Modell
# INNERHALB der Familie ist vom Admin ueber Firestore (Feld
# "chat_memory_models") umstellbar. Basis sind bewusst die guenstigen
# Standardmodelle: die Aufgabe ist strukturierte Extraktion nach JSON-Schema,
# kein Denken. Wie die Judge-Dicts in-place mutiert.
_BASE_CHAT_MEMORY_MODEL_BY_PROVIDER = dict(DEFAULT_MODEL_BY_PROVIDER)
CHAT_MEMORY_MODEL_BY_PROVIDER = dict(_BASE_CHAT_MEMORY_MODEL_BY_PROVIDER)

# Familien-Prioritaet der Judge-Wahl: primaerer und Fallback-Judge nehmen die
# erste Familie mit verfuegbarem Key. OpenAI (Standard-Judge Luna) geht
# immer vor, auch fuer OpenAI-Engines (kein Fremd-Familien-Zwang, siehe
# consensus_engine._judge_families).
_JUDGE_FAMILY_PRIORITY_BASE = [
    "openai", "gemini", "deepseek", "grok", "anthropic", "mistral"
]
JUDGE_FAMILY_PRIORITY = [
    *_JUDGE_FAMILY_PRIORITY_BASE,
    *(provider for provider in PROVIDERS if provider not in _JUDGE_FAMILY_PRIORITY_BASE),
]

# Optionales Admin-Mapping Engine-Familie -> bevorzugte Judge-Familie
# (Firestore-Feld "judge_families"). Fehlt ein Eintrag, greift
# JUDGE_FAMILY_PRIORITY (Auto).
JUDGE_FAMILY_BY_ENGINE: dict[str, str] = {}
LEADERBOARD_MODEL_ALIASES = {
    "Claude": "Anthropic",
}

MISTRAL_REASONING_MODELS = {
    DEFAULT_MISTRAL_MODEL,
    MISTRAL_PRO_MODEL,
    "mistralai/mistral-small-2603",
    "mistralai/mistral-medium-3-5",
}
DEPRECATED_MISTRAL_MODELS = {
    "devstral-small-2507", "devstral-small-latest", "devstral-medium-2507",
    "mistral-large-2411", "pixtral-large-2411", "pixtral-large-latest",
}

# Alte xAI-Aliasse, die seit Mai 2026 ohnehin auf Grok 4.3 umgeleitet werden,
# und die Reasoning-Varianten von Grok 4.3 und 4.20 (gleicher
# Preis, 4.20 ist aelter). Beim Laden bestehender Admin-Daten und gespeicherter
# Auswahlen werden sie auf Grok 4.3 migriert, damit keine doppelten Zeilen im
# Picker und in der Admin-DB verbleiben.
GROK_MODEL_MIGRATIONS = {
    legacy: GROK_BASE_MODEL for legacy in (
        "grok-4-1-fast-non-reasoning", "grok-4-1-fast-non-reasoning-latest",
        "grok-4-fast-non-reasoning", "grok-4-fast-non-reasoning-latest",
        "grok-3", "grok-3-latest",
        "grok-4-1-fast-reasoning", "grok-4-1-fast-reasoning-latest",
        "grok-4-fast-reasoning", "grok-4-fast-reasoning-latest",
        "grok-4-0709", "grok-4", "grok-4-latest",
        GROK_NO_REASONING_MODEL, "grok-4.20-non-reasoning", "grok-4.20",
    )
}
DEPRECATED_GROK_MODELS = set(GROK_MODEL_MIGRATIONS)
# Ein Dokument, das noch eine dieser Varianten fuehrt, stammt von vor der
# Zusammenlegung: sein "grok-4.3" in "premium" meint die fruehere Pro-Variante
# "· Reasoning", nicht das heutige freie Grok 4.3. Nur dann faellt es aus der
# Premium-Liste; danach entscheidet der Admin wieder frei.
_PRE_MERGE_GROK_IDS = frozenset({GROK_NO_REASONING_MODEL, "grok-4.20-non-reasoning", "grok-4.20"})


def predates_grok_merge(document) -> bool:
    """Whether a stored models document still lists a Grok variant from before the merge."""
    data = document if isinstance(document, dict) else {}
    defaults = data.get("defaults") if isinstance(data.get("defaults"), dict) else {}
    stored = [*(data.get("grok") or []), *(data.get("premium") or []), defaults.get("grok")]
    return any(model in _PRE_MERGE_GROK_IDS for model in stored if isinstance(model, str))
REMOVED_MODEL_IDS = {
    # Nicht mehr im OpenRouter-Katalog vorhandene Legacy-IDs. Die Tombstones
    # verhindern, dass alte Firestore-Konfigurationen sie erneut aktivieren.
    "gpt-5-chat-latest",
    "gpt-5.3",
    "gpt-5.3-chat-latest",
    "mistral-large-latest",
    "mistral-medium-latest",
    "ministral-3b-latest",
    "ministral-8b-latest",
    "claude-sonnet-4-20250514",
    "claude-3-7-sonnet-20250219",
    "claude-3-5-haiku-20241022",
    "claude-sonnet-4-5",
    "claude-opus-4-5",
    "claude-sonnet-4-6",
    "claude-opus-4-6",
    "claude-opus-4-7",
    "gemini-2.0-flash",
    "gpt-5.5-frontier-low",
    "claude-opus-4-8-frontier-low",
    "gemini-3.1-pro-preview-frontier-low",
    # Neue Gemini-Modelle werden direkt ueber die Admin-Konfiguration
    # zugelassen; bekannte tote Preview-IDs bleiben Tombstones.
    "gemini-3.1-flash-preview",
    "gemini-3-pro-preview",
    "grok-4.3-frontier-low",
    "grok-4.3-low-reasoning",
    # Mit provider.zdr=true nicht bedienbar (ZDR_UNAVAILABLE_MODEL_IDS).
    *ZDR_UNAVAILABLE_MODEL_IDS,
}


def canonical_model_id(model_id: str | None, provider: str | None = None) -> str:
    """Migriert eine gespeicherte Modell-ID auf ihre aktuelle Form.

    Ohne Provider werden die Migrationen aller Familien geprueft -- Aufrufer
    ohne Familienkontext (Consensus-Werte, Preset-Engines) kommen sonst mit
    einer toten ID durch."""
    value = str(model_id or "").strip()
    if provider is None:
        for migrations in PROVIDER_MODEL_MIGRATIONS.values():
            if value in migrations:
                return migrations[value]
        return value
    return PROVIDER_MODEL_MIGRATIONS.get(
        str(provider).lower(), {}
    ).get(value, value)


def canonical_model_ids(models, provider: str) -> list[str]:
    return list(dict.fromkeys(
        canonical_model_id(model, provider)
        for model in (models or [])
        if canonical_model_id(model, provider)
    ))

# V4 Flash -> V4.1 Flash (Begruendung bei DEEPSEEK_FLASH_MODEL),
# V4 Pro -> V4.1 Flash 1017 (Begruendung bei DEEPSEEK_PRO_MODEL).
DEEPSEEK_MODEL_MIGRATIONS = {DEEPSEEK_V4_FLASH_MODEL: DEEPSEEK_FLASH_MODEL,
                             DEEPSEEK_V4_PRO_MODEL: DEEPSEEK_PRO_MODEL}
DEPRECATED_DEEPSEEK_MODELS = {"deepseek-chat", "deepseek-reasoner", *DEEPSEEK_MODEL_MIGRATIONS}
# K3 -> K3.1 Pro (Begruendung bei KIMI_PRO_MODEL).
KIMI_MODEL_MIGRATIONS = {KIMI_K3_MODEL: KIMI_PRO_MODEL}
DEPRECATED_KIMI_MODELS = set(KIMI_MODEL_MIGRATIONS)

# Familienspezifische Hygiene. Jede Familie ohne Eintrag braucht keine: der
# generische Lade-/Initialisierungspfad fragt hier nach, statt pro Familie
# einen eigenen Block zu fuehren.
PROVIDER_MODEL_MIGRATIONS: dict[str, dict[str, str]] = {
    "grok": GROK_MODEL_MIGRATIONS,
    "deepseek": DEEPSEEK_MODEL_MIGRATIONS,
    "kimi": KIMI_MODEL_MIGRATIONS,
}
PROVIDER_DEPRECATED_MODELS: dict[str, set[str]] = {
    "mistral": DEPRECATED_MISTRAL_MODELS,
    "deepseek": DEPRECATED_DEEPSEEK_MODELS,
    "grok": DEPRECATED_GROK_MODELS,
    "kimi": DEPRECATED_KIMI_MODELS,
}

def ensure_default_models_allowed():
    """Initialisiert ausschliesslich die Code-Fallback-Konfiguration.

    Firestore-Providerlisten sind nach einem erfolgreichen Load autoritativ;
    diese Funktion darf deshalb dort nicht erneut aufgerufen werden.
    """
    for provider in PROVIDERS.values():
        provider.models.difference_update(
            PROVIDER_DEPRECATED_MODELS.get(provider.key, set())
        )
        provider.models.update(provider.required_models)
        provider.models.difference_update(REMOVED_MODEL_IDS)

ensure_default_models_allowed()

# Pro-Slot ihrer Familie (Pro-Judge, Alias "<Familie>-Pro", High Quality),
# aber fuer jede Stufe waehlbar (Max): 1017 kostet je Token so viel wie V4.1
# Flash. Weder der Code-Default noch die Premium-Liste aus app_config/models
# macht sie zu Premium.
FREE_PRO_MODELS = frozenset({DEEPSEEK_PRO_MODEL})

PREMIUM_MODELS = {
    OPENAI_TERRA_MODEL, OPENAI_SOL_MODEL, OPENAI_ASTRA_MODEL,
    ANTHROPIC_SONNET_MODEL, ANTHROPIC_PRO_MODEL,
    MISTRAL_PRO_MODEL,
    GEMINI_38_FLASH_MODEL, GEMINI_HYDROGEN_MODEL, GEMINI_PRO_MODEL, GEMINI_NEON_MODEL,
    GROK_PRO_MODEL,
}
# Die Pro-Modelle der Registry sind per Definition Premium, bis auf
# FREE_PRO_MODELS.
PREMIUM_MODELS.update(provider.pro_model for provider in PROVIDERS.values())
PREMIUM_MODELS.difference_update(FREE_PRO_MODELS)
PREMIUM_MODELS.difference_update(REMOVED_MODEL_IDS)
PREMIUM_MODELS.difference_update(DEPRECATED_MISTRAL_MODELS)
PREMIUM_MODELS.difference_update(DEPRECATED_DEEPSEEK_MODELS)
PREMIUM_MODELS.difference_update(DEPRECATED_GROK_MODELS)

ALL_ALLOWED_MODELS = _all_allowed_models()

MODEL_LABEL_OVERRIDES = {
    OPENAI_LUNA_MODEL: "GPT-6 Luna",
    OPENAI_TERRA_MODEL: "GPT-6.1 Terra",
    OPENAI_SOL_MODEL: "GPT-6.2 Sol",
    OPENAI_ASTRA_MODEL: "GPT-6.3 Astra",
    DEFAULT_ANTHROPIC_MODEL: "Claude Haiku 5.5",
    ANTHROPIC_SONNET_MODEL: "Claude Sonnet 5.5",
    ANTHROPIC_PRO_MODEL: "Claude Opus 5.5",
    DEFAULT_GEMINI_MODEL: "Gemini 3.5 Flash-Lite",
    GEMINI_38_FLASH_MODEL: "Gemini 3.8 Flash",
    GEMINI_HYDROGEN_MODEL: "Gemini 4 Hydrogen",
    GEMINI_PRO_MODEL: "Gemini 4 Carbon",
    GEMINI_NEON_MODEL: "Gemini 4 Neon",
    # Nicht mehr waehlbare Modelle als Literale: gespeicherte Antworten,
    # Share-Seiten und Benchmark-Laeufe tragen diese IDs und behalten ihren
    # Namen, auch wenn die Konstanten oben weiterziehen.
    "gpt-6.1-sol": "GPT-6.1 Sol",
    "gpt-6.2-astra": "GPT-6.2 Astra",
    "gpt-6-astra": "GPT-6 Astra",
    "gpt-5.6-luna": "GPT-5.6 Luna",
    "gpt-5.6-sol": "GPT-5.6 Sol",
    "gpt-5.5": "GPT-5.5",
    "gpt-5.4-mini": "GPT-5.4 mini",
    "claude-haiku-4-5": "Claude Haiku 4.5",
    "claude-opus-4-8": "Claude Opus 4.8",
    "gemini-3.6-flash": "Gemini 3.6 Flash",
    "gemini-3.5-flash": "Gemini 3.5 Flash",
    "gemini-3.1-pro-preview": "Gemini 3.1",
    # Grok ohne Reasoning-Zusatz: die Stufe ist eine Einstellung, kein Modell.
    "grok-4.5": "Grok 4.5",
    "mistral-small-latest": "Mistral Small 4",
    MISTRAL_PRO_MODEL: "Mistral Medium 3.5",
    DEEPSEEK_FLASH_MODEL: "DeepSeek V4.1 Flash",
    DEEPSEEK_PRO_MODEL: "DeepSeek V4.1 Flash 1017",
    DEEPSEEK_V4_PRO_MODEL: "DeepSeek V4 Pro",
    KIMI_BASE_MODEL: "Kimi K2.6",
    KIMI_PRO_MODEL: "Kimi K3.1 Pro",
    KIMI_K3_MODEL: "Kimi K3",
    GLM_BASE_MODEL: "GLM 5.3 Flash",
    GLM_PRO_MODEL: "GLM 5.3",
    MUSE_BASE_MODEL: "Muse Ember",
    MUSE_EMBER_11_MODEL: "Muse Ember 1.1",
    MUSE_GLIMMER_MODEL: "Muse Glimmer 30B",
    MUSE_PRO_MODEL: "Muse Spark 1.3",
    QWEN_BASE_MODEL: "Qwen3.8 27B",
    QWEN_PRO_MODEL: "Qwen4 Max",
    "qwen3.8-max-prime": "Qwen3.8 Max Prime",
    MIMO_BASE_MODEL: "MiMo V2.6 Flash",
    MIMO_PRO_MODEL: "MiMo V2.6 Pro",
    OPENAI_OSS_MODEL: "gpt-oss-120b",
    GEMMA_MODEL: "Gemma 4 31B",
}

MODEL_CONFIGS: dict[str, ModelConfig] = {}

# Request-Zusaetze je Modell-ID. Reine Daten: eine Reasoning-Variante ist ein
# Eintrag hier, kein Sonderfall in rebuild_model_configs.
MODEL_REQUEST_CONFIG: dict[str, dict[str, Any]] = {
    # Live probes: automatic routing can emit tool syntax as answer text.
    # Moonshot preserves model-directed search; do not fall back to other hosts.
    KIMI_BASE_MODEL: {
        "provider": {"only": ["moonshotai"], "allow_fallbacks": False},
        "reasoning": {"enabled": False},
    },
    # K3 needed thinking: disabling it prevented search in the same route.
    # K3.1 Pro searched every time on "low"; enabled=true means "max" there
    # and emptied 2 of 6 answers at the output limit (probe 2026-10-25).
    KIMI_PRO_MODEL: {
        "provider": {"only": ["moonshotai"], "allow_fallbacks": False},
        "reasoning": {"effort": "low"},
    },
    GLM_BASE_MODEL: {"reasoning": {"effort": "low"}},
    GLM_PRO_MODEL: {"reasoning": {"effort": "low"}},
    # Muse denkt zwingend (OpenRouter meldet reasoning.mandatory=true); die
    # Modelle kennen kein Abschalten, nur einen Aufwand. "low" haelt die als
    # Output abgerechneten Reasoning-Tokens klein. Fuer Ember und Ember 1.1
    # gilt das nur ausserhalb des Agent-Chats (CHAT_MODEL_OWN_REASONING).
    MUSE_BASE_MODEL: {"reasoning": {"effort": "low"}},
    MUSE_EMBER_11_MODEL: {"reasoning": {"effort": "low"}},
    MUSE_GLIMMER_MODEL: {"reasoning": {"effort": "low"}},
    MUSE_PRO_MODEL: {"reasoning": {"effort": "low"}},
    # Ebenso zwingend denkend (OpenRouter: mandatory, Standard "medium").
    OPENAI_OSS_MODEL: {"reasoning": {"effort": "low"}},
    # Qwen kann das Denken abschalten, sucht dann aber oft nicht mehr: in der
    # Live-Probe 2026-10-22 rief Qwen3.8 27B ohne Reasoning die Websuche in 5
    # von 8 Antworten nicht auf und hielt 2025 fuer das laufende Jahr. Mit
    # Standard-Aufwand liefen 3 von 8 Antworten ins Output-Limit. "low" suchte
    # 8 von 8 Mal (Median 12 s, gpt-oss-120b 4 s). Qwen4 Max stuende sonst auf
    # "high"; mit "low" suchte es 3 von 3 Mal und endete in 33-43 s.
    QWEN_BASE_MODEL: {"reasoning": {"effort": "low"}},
    QWEN_PRO_MODEL: {"reasoning": {"effort": "low"}},
    # MiMo sucht auch ohne Denken (Live-Probe 2026-10-26: 6 von 6 Antworten mit
    # Quellen). Mit Denken leerte Flash eine von drei Antworten am Output-Limit,
    # Pro schnitt eine ab, ohne schneller oder genauer zu werden. Die Modelle
    # kennen nur an/aus, keine Stufen.
    MIMO_BASE_MODEL: {"reasoning": {"enabled": False}},
    MIMO_PRO_MODEL: {"reasoning": {"enabled": False}},
}

# As the Agent's chat model these reason at their own default under Auto
# (Ember: "max"), the pin above holds for reviewers, compare_models, the
# Consensus Engine and helper calls. Ember as a searching agent: answers
# complete at its default, about 10 s slower and 0.4 cents dearer than at
# "low" (probe 2026-11-14); the reviewers' final round has a 90 s cap and
# keeps "low".
CHAT_MODEL_OWN_REASONING = frozenset({MUSE_BASE_MODEL, MUSE_EMBER_11_MODEL})


def chat_request_config(entry) -> dict[str, Any]:
    """A registry entry's request_config for the Agent's chat model."""
    config = dict(entry.request_config or {})
    if entry.internal_id in CHAT_MODEL_OWN_REASONING:
        config.pop("reasoning", None)
    return config

# Die Produktkonfiguration verwendet stabile, providerneutrale interne IDs.
# Provider-Requests laufen dagegen über OpenRouter und benötigen dessen
# kanonische Publisher-Präfixe. Diese Auflösung bleibt absichtlich an einer
# Stelle, damit neue erlaubte IDs nicht in einzelnen Flows Sonderbehandlung
# brauchen.
OPENROUTER_MODEL_PREFIXES = {
    provider.key: provider.openrouter_prefix for provider in PROVIDERS.values()
}
OPENROUTER_MODEL_ALIASES = {
    ("mistral", "mistral-small-latest"): "mistral-small-2603",
    ("anthropic", "claude-haiku-4-5"): "claude-haiku-4.5",
    ("anthropic", "claude-opus-4-8"): "claude-opus-4.8",
    # Alte Grok-Varianten (migriert): falls eine ID ungeprueft durchkommt.
    ("grok", GROK_NO_REASONING_MODEL): "grok-4.3",
    ("grok", "grok-4.20-non-reasoning"): "grok-4.3",
    # DeepSeek V4 Flash und V4 Pro (migriert) ebenso.
    ("deepseek", DEEPSEEK_V4_FLASH_MODEL): DEEPSEEK_FLASH_MODEL,
    ("deepseek", DEEPSEEK_V4_PRO_MODEL): DEEPSEEK_PRO_MODEL,
}


def openrouter_model_id(model_id: str | None, provider: str | None) -> str:
    """Resolve an internal provider model ID to its OpenRouter model ID."""
    value = str(model_id or "").strip()
    prefix = OPENROUTER_MODEL_PREFIXES.get(str(provider or "").lower())
    if not value or not prefix or value.startswith(prefix):
        return value
    value = OPENROUTER_MODEL_ALIASES.get((str(provider or "").lower(), value), value)
    return f"{prefix}{value}"


def _fallback_label(model_id: str) -> str:
    override = MODEL_LABEL_OVERRIDES.get(model_id)
    if override:
        return override
    raw = str(model_id or "").strip()
    if not raw or " " in raw:
        return raw
    parts = [part for part in raw.lower().split("-") if part]
    if not parts:
        return raw
    family = parts.pop(0)
    family_labels = {
        "gpt": "GPT",
        "claude": "Claude",
        "mistral": "Mistral",
        "gemini": "Gemini",
        "deepseek": "DeepSeek",
        "grok": "Grok",
        "kimi": "Kimi",
        "glm": "GLM",
        "muse": "Muse",
    }
    if family not in family_labels:
        return raw
    ignored = {"latest", "preview"}
    words = []
    number_parts = []
    for part in parts:
        if part in ignored:
            continue
        if part.isdigit():
            number_parts.append(part)
            continue
        if number_parts:
            words.append(".".join(number_parts))
            number_parts = []
        words.append({
            "non": "No",
            "no": "No",
            "reasoning": "reasoning",
            "mini": "mini",
            "flash": "Flash",
            "lite": "Lite",
            "small": "Small",
            "medium": "Medium",
            "large": "Large",
            "haiku": "Haiku",
            "sonnet": "Sonnet",
            "opus": "Opus",
            "chat": "Chat",
            "pro": "Pro",
        }.get(part, part.capitalize()))
    if number_parts:
        words.append(".".join(number_parts))
    if family == "gpt" and words:
        label = "GPT-" + words[0]
        if len(words) > 1:
            label += " " + " ".join(words[1:])
    else:
        label = " ".join([family_labels[family], *words]).strip()
    label = label.replace("No reasoning", "· No reasoning")
    return label


def _replace_set(target: set, values) -> None:
    """Gives a shared set new members without an empty moment.

    Requests read the model sets without the config lock, and modules hold
    them by reference, so they change in place: first add, then drop what
    left. A reader sees old, old plus new, or new members, never none; a
    leaving Premium model stays Pro a moment longer, it never turns Free."""
    fresh = set(values)
    target |= fresh
    target &= fresh


def _replace_dict(target: dict, values) -> None:
    """dict counterpart of _replace_set: update, then drop stale keys."""
    fresh = dict(values)
    target.update(fresh)
    for key in [key for key in target if key not in fresh]:
        target.pop(key, None)


def _provider_allowed_sets() -> dict[str, set]:
    return {provider.key: provider.models for provider in PROVIDERS.values()}


def rebuild_model_configs():
    # Requests read MODEL_CONFIGS without a lock. Build the new mapping aside
    # and swap it in, so a reload never shows readers an empty or half-filled
    # catalog.
    fresh = {}
    for provider, models in _provider_allowed_sets().items():
        for model_id in models:
            fresh[model_id] = ModelConfig(
                internal_id=model_id,
                provider=provider,
                api_model=openrouter_model_id(model_id, provider),
                label=_fallback_label(model_id),
                is_free=model_id not in PREMIUM_MODELS,
                is_pro=model_id in PREMIUM_MODELS,
                accepts_attachments=PROVIDERS[provider].model_accepts_attachments(model_id),
                request_config=dict(MODEL_REQUEST_CONFIG.get(model_id, {})),
            )
    _replace_dict(MODEL_CONFIGS, fresh)


def virtual_model_ids() -> dict[str, str]:
    """Interne IDs -> API-Modell, wo beide voneinander abweichen.

    Produkt-IDs wie claude-haiku-4-5 heissen beim Provider anders
    (claude-haiku-4.5). Jede Stelle, die eine konfigurierte Modell-ID
    in einen Request schreibt, muss sie vorher hierueber aufloesen.
    """
    return {
        model_id: config.api_model
        for model_id, config in MODEL_CONFIGS.items()
        if config.api_model and config.api_model != model_id
    }


def get_model_config(model_id: str | None, provider: str | None = None) -> ModelConfig | None:
    if not model_id:
        return None
    model_id = canonical_model_id(model_id, provider)
    config = MODEL_CONFIGS.get(model_id)
    if config:
        return config
    return ModelConfig(
        internal_id=model_id,
        provider=provider or "",
        api_model=openrouter_model_id(model_id, provider),
        label=_fallback_label(model_id),
        is_free=model_id not in PREMIUM_MODELS,
        is_pro=model_id in PREMIUM_MODELS,
        accepts_attachments=(
            PROVIDERS[provider].model_accepts_attachments(model_id)
            if provider in PROVIDERS else True
        ),
    )


REASONING_POLICY = {"profile": "existing", "models": {}}


def reasoning_savings_models() -> set[str]:
    """Verified savings controls; see docs/reasoning-policy.md for sources.

    GPT-5.5 stays a literal: the low cap was verified for it, not for
    whichever model the OpenAI-Pro alias names today."""
    return {
        DEFAULT_MISTRAL_MODEL, MISTRAL_PRO_MODEL, GROK_PRO_MODEL,
        "gpt-5.5",
    }


def validate_reasoning_policy(value, *, drop_retired: bool = False) -> dict:
    """``drop_retired`` (stored documents): an override of a model that is no
    savings model any more is dropped instead of failing the whole load. The
    admin table offered one for grok-4.3 until it became the free base Grok;
    a stale entry must not leave prod on code defaults."""
    if not isinstance(value, dict) or set(value) != {"profile", "models"}:
        raise ValueError("reasoning_policy requires profile and models")
    if value["profile"] not in ("existing", "economy"):
        raise ValueError("reasoning_policy.profile must be existing or economy")
    overrides = value["models"]
    if not isinstance(overrides, dict) or len(overrides) > 100:
        raise ValueError("reasoning_policy.models must be a model mapping")
    kept = {}
    for model, setting in overrides.items():
        if model not in reasoning_savings_models() and drop_retired:
            continue
        if model not in reasoning_savings_models() or setting not in ("existing", "economy"):
            raise ValueError(f"Unsupported reasoning override: {model}")
        kept[model] = setting
    return {"profile": value["profile"], "models": kept}


def get_reasoning_policy() -> dict:
    return {"profile": REASONING_POLICY["profile"], "models": dict(REASONING_POLICY["models"])}


def apply_reasoning_policy(value=None) -> None:
    policy = validate_reasoning_policy(value if value is not None else {"profile": "existing", "models": {}},
                                       drop_retired=True)
    REASONING_POLICY.update(policy)


def cap_model_reasoning(model_id, reasoning, source, *, policy=None):
    """Cost cap, not a minimum: keep disabled/none/minimal reasoning intact.

    Required and binary reasoning models retain their original contract. A
    model exception restores all of its previous flow-specific settings.
    """
    policy = get_reasoning_policy() if policy is None else policy
    choice = policy["models"].get(model_id, policy["profile"])
    if choice != "economy" or model_id not in reasoning_savings_models():
        return reasoning, source
    if reasoning and (reasoning.get("enabled") is False or reasoning.get("effort") in ("none", "minimal", "low")):
        return reasoning, source
    # Mistral supports none/high, not low. Its existing helper calls already
    # use none. GPT-5.5 defaults to medium; explicitly low reduces that default.
    effort = "none" if model_id in (DEFAULT_MISTRAL_MODEL, MISTRAL_PRO_MODEL) else "low"
    return {"effort": effort}, "Admin savings cap"


def effective_engine_reasoning(provider, model_id, *, effort=None, policy=None):
    model_config = get_model_config(model_id, provider)
    explicit = (model_config.request_config or {}).get("reasoning") if model_config else None
    value = dict(explicit) if explicit else ({"effort": effort} if effort else None)
    source = "MODEL_REQUEST_CONFIG" if explicit else ("judge_reasoning_effort" if effort else "provider default")
    return cap_model_reasoning(canonical_model_id(model_id, provider), value, source, policy=policy)


def effective_model_reasoning(
    provider: str,
    model_id: str | None,
    *,
    reasoning: bool = False,
    policy=None,
) -> tuple[dict[str, Any] | None, str]:
    """Resolve the reasoning payload and its source for an answer-model call.

    The precedence intentionally matches ``build_provider_payload``: an
    explicit model policy wins, Mistral reasoning models default to ``high``,
    and the Reasoning switch only fills a still-unset policy with
    ``REASONING_EFFORT_ON``.
    Returning the source makes the exact runtime decision inspectable without
    duplicating the rules in the Admin UI.
    """
    provider_key = str(provider or "").lower()
    internal_model = canonical_model_id(model_id, provider_key)
    model_config = get_model_config(internal_model, provider_key)
    request_config = dict(model_config.request_config or {}) if model_config else {}
    explicit = request_config.get("reasoning")
    if isinstance(explicit, dict) and explicit:
        return cap_model_reasoning(internal_model, dict(explicit), "MODEL_REQUEST_CONFIG", policy=policy)
    if provider_key == "mistral" and internal_model in MISTRAL_REASONING_MODELS:
        return cap_model_reasoning(internal_model, {"effort": "high"}, "MISTRAL_REASONING_MODELS", policy=policy)
    if reasoning:
        return cap_model_reasoning(internal_model, {"effort": REASONING_EFFORT_ON}, "REASONING_EFFORT_ON", policy=policy)
    return cap_model_reasoning(internal_model, None, "provider default", policy=policy)


def judge_reasoning_effort(provider: str) -> str:
    """Provider-compatible effort requested by Differences/Coverage judges."""
    return REASONING_EFFORT_FOR_JUDGE_BY_PROVIDER.get(
        str(provider or "").lower(),
        REASONING_EFFORT_FOR_JUDGE,
    )


def resolve_api_model(model_id: str | None, default_model: str, provider: str) -> tuple[str, ModelConfig]:
    selected_model = model_id or default_model
    config = get_model_config(selected_model, provider) or get_model_config(default_model, provider)
    return config.api_model, config


def get_model_label(model_id: str) -> str:
    config = get_model_config(model_id)
    return config.label if config else _fallback_label(model_id)


def get_model_badge(model_id: str) -> str:
    config = get_model_config(model_id)
    return "Pro" if (config and config.is_pro) or model_id in PREMIUM_MODELS else ""


def get_consensus_model_config(model_id: str | None) -> ModelConfig | None:
    if not model_id:
        return None
    alias = CONSENSUS_ENGINE_ALIASES.get(model_id)
    if alias:
        provider, api_model = alias
        return ModelConfig(
            internal_id=model_id,
            provider=provider,
            api_model=openrouter_model_id(api_model, provider),
            label=_fallback_label(api_model),
            is_free=not str(model_id).endswith("-Pro"),
            is_pro=str(model_id).endswith("-Pro"),
        )
    return get_model_config(model_id)


def is_premium_consensus_model(model_id: str | None) -> bool:
    config = get_consensus_model_config(model_id)
    return bool(config and config.is_pro)


def get_consensus_model_label(model_id: str) -> str:
    config = get_consensus_model_config(model_id)
    return config.label if config else _fallback_label(model_id)


def get_consensus_model_badge(model_id: str) -> str:
    if str(model_id or "").endswith("-Pro"):
        return "Pro"
    config = get_consensus_model_config(model_id)
    return "Pro" if config and config.is_pro else ""


def get_consensus_presets() -> list[dict]:
    """Liefert die produktseitigen Preset-Metadaten plus das aktuell aus der
    Admin-Konfiguration aufgeloeste Antwort-/Consensus-Model-Set."""
    return [
        {
            **preset,
            "models": dict(CONSENSUS_PRESET_MODELS[preset["id"]]["answers"]),
            "consensus_model": CONSENSUS_PRESET_MODELS[preset["id"]]["consensus"],
        }
        for preset in CONSENSUS_PRESET_DEFINITIONS
    ]


def get_consensus_preset_models() -> dict[str, dict]:
    return {
        preset_id: {
            "answers": dict(models["answers"]),
            "consensus": models["consensus"],
        }
        for preset_id, models in CONSENSUS_PRESET_MODELS.items()
    }


def _preset_answer_mapping(value) -> dict:
    """Liest das neue ``answers``-Mapping und das alte Provider-Key-Schema.

    Altbestand hat je Registry-Familie einen Top-Level-Key. Ein Preset
    speichert die hoechstens sechs tatsaechlich gewaehlten Familien unter
    ``answers``.
    """
    supplied = value if isinstance(value, dict) else {}
    nested = supplied.get("answers")
    if isinstance(nested, dict):
        return nested
    return {
        provider: supplied.get(provider)
        for provider in PROVIDERS
        if supplied.get(provider)
    }


def _normalize_preset_answers(
    preset_id: str,
    supplied,
    *,
    allowed_sets: dict[str, set] | None = None,
    premium_models: set[str] | None = None,
    defaults: dict[str, str] | None = None,
) -> dict[str, str]:
    allowed_sets = allowed_sets or _provider_allowed_sets()
    premium_models = PREMIUM_MODELS if premium_models is None else premium_models
    defaults = FREE_DEFAULT_MODEL_BY_PROVIDER if defaults is None else defaults
    definitions = {preset["id"]: preset for preset in CONSENSUS_PRESET_DEFINITIONS}
    pro_only = bool(definitions[preset_id]["pro_only"])
    base_answers = _BASE_CONSENSUS_PRESET_MODELS[preset_id]["answers"]
    supplied_answers = _preset_answer_mapping(supplied)
    provider_order = list(dict.fromkeys([
        *supplied_answers,
        *base_answers,
        *PROVIDERS,
    ]))
    # As many models as the stored set has (2 to 6, the admin's choice), else
    # as many as its base (_BASE_CONSENSUS_PRESET_MODELS).
    size = len(supplied_answers) if MIN_PRESET_FAMILIES <= len(supplied_answers) <= MAX_RUN_FAMILIES \
        else len(base_answers)
    target_count = min(MAX_RUN_FAMILIES, len(PROVIDERS), size)
    clean: dict[str, str] = {}
    for provider in provider_order:
        if provider not in PROVIDERS or len(clean) >= target_count:
            continue
        chosen = canonical_model_id(supplied_answers.get(provider), provider)
        deprecated = (
            DEPRECATED_CONSENSUS_PRESET_MODELS
            .get(preset_id, {})
            .get(provider, set())
        )
        if chosen in deprecated:
            if provider not in base_answers:
                continue
            chosen = ""
        allowed = set(allowed_sets.get(provider, set()))
        if chosen not in allowed or (not pro_only and chosen in premium_models):
            candidates = (
                canonical_model_id(base_answers.get(provider), provider),
                defaults.get(provider),
                DEFAULT_MODEL_BY_PROVIDER.get(provider),
                *get_ordered_models(provider),
                *sorted(allowed),
            )
            chosen = next((
                candidate for candidate in candidates
                if candidate in allowed
                and (pro_only or candidate not in premium_models)
            ), "")
        if chosen:
            clean[provider] = chosen
    return clean


def _consensus_engine_available(model_id: str | None) -> bool:
    """Waehlbare Consensus-Engine: bekannter Alias oder konfigurierte Modell-ID.

    Ein Familien-Alias auf ein stillgelegtes Modell (z. B. "Meta-Pro" auf das
    stillgelegte Muse Spark) ist nicht waehlbar."""
    alias = CONSENSUS_ENGINE_ALIASES.get(str(model_id or ""))
    if alias and alias[1] in REMOVED_MODEL_IDS:
        return False
    config = get_consensus_model_config(model_id)
    return bool(config and config.provider)


def _stored_presets(data):
    """Only migrate the factory pair once. An admin can then pick it again."""
    presets = data.get("preset_models")
    if "preset_models_version" in data or not isinstance(presets, dict):
        return presets
    daily = presets.get("fast")
    answers = _preset_answer_mapping(daily)
    if (set(answers) == {"anthropic", "deepseek"}
            and canonical_model_id(answers["anthropic"], "anthropic") == DEFAULT_ANTHROPIC_MODEL
            and canonical_model_id(answers["deepseek"], "deepseek") == DEEPSEEK_FLASH_MODEL
            and OPENAI_LUNA_MODEL in PROVIDERS["openai"].models and OPENAI_LUNA_MODEL not in PREMIUM_MODELS):
        return {**presets, "fast": {**daily, "answers": _BASE_CONSENSUS_PRESET_MODELS["fast"]["answers"]}}
    return presets


def _backfill_presets(db, ref, data, normalized):
    """A startup read must not undo an intervening save by the admin.
    Replace the map as a field: a recursive merge retains removed reviewers."""
    from app.services import persistence_guard

    def save(transaction):
        snapshot = persistence_guard._get(ref, transaction)
        current = snapshot.to_dict() if snapshot.exists else None
        if (not current or model_config_revision_of(current) != model_config_revision_of(data)
                or current.get("preset_models") != data.get("preset_models")):
            return None
        fields = {"preset_models": normalized,
                  "preset_models_version": data.get("preset_models_version", PRESET_MODELS_VERSION)}
        if _stored_presets(data) != data.get("preset_models"):
            # An admin tab opened before the change must reload the new lineup.
            fields["revision"] = model_config_revision_of(data) + 1
        persistence_guard._set(transaction, ref, fields, merge=list(fields))
        return fields.get("revision")

    return persistence_guard._run_transaction(db, save)


def apply_consensus_preset_models(config: dict | None) -> None:
    """Validiert und aktiviert die Firestore-Model-Sets. Daily/Open Models duerfen
    keine Pro-Modelle enthalten; High Quality (ID: thorough) ist durch
    die Produktdefinition Pro-gated und darf die Premium-Modelle nutzen."""
    incoming = config if isinstance(config, dict) else {}
    definitions = {preset["id"]: preset for preset in CONSENSUS_PRESET_DEFINITIONS}

    for preset_id, base in _BASE_CONSENSUS_PRESET_MODELS.items():
        supplied = incoming.get(preset_id)
        supplied = supplied if isinstance(supplied, dict) else {}
        pro_only = bool(definitions[preset_id]["pro_only"])
        clean_answers = _normalize_preset_answers(preset_id, supplied)

        consensus = canonical_model_id(supplied.get("consensus"))
        if not _consensus_engine_available(consensus):
            consensus = canonical_model_id(base["consensus"])
        if not pro_only and is_premium_consensus_model(consensus):
            consensus = "Gemini"
        if not get_consensus_model_config(consensus):
            consensus = "Gemini"
        _replace_dict(CONSENSUS_PRESET_MODELS[preset_id], {
            "answers": clean_answers,
            "consensus": consensus,
        })


def normalize_consensus_models(models) -> list[str]:
    incoming = [canonical_model_id(model) for model in (models or []) if str(model or "").strip()]
    if not incoming:
        incoming = list(DEFAULT_CONSENSUS_MODELS)
    allowed = []
    for model in incoming:
        if model not in allowed and _consensus_engine_available(model):
            allowed.append(model)
    # Auch die Admin-konfigurierten Preset-Engines muessen im nativen Select
    # vorhanden sein; die sichtbare Preset-Ebene setzt genau diese Werte.
    for preset in CONSENSUS_PRESET_MODELS.values():
        model = preset["consensus"]
        if model not in allowed:
            allowed.append(model)
    return allowed


def is_valid_judge_model(provider: str, model_id) -> bool:
    """Gueltiger Standard-Judge: erlaubtes Modell des Providers."""
    chosen = str(model_id or "").strip()
    if not chosen:
        return False
    return chosen in _provider_allowed_sets().get(provider, set())


def apply_judge_models(overrides: dict | None) -> None:
    """Setzt den Standard-Differences-Judge je Provider. Ungueltige/fehlende
    Werte fallen je Provider auf die Basis zurueck. Mutiert das dict in-place
    (der Modul-Alias in consensus_engine bleibt live)."""
    data = overrides if isinstance(overrides, dict) else {}
    for provider, base in _BASE_DIFFERENCES_JUDGE_BY_PROVIDER.items():
        chosen = canonical_model_id(str(data.get(provider) or "").strip(), provider)
        if not (chosen and is_valid_judge_model(provider, chosen)):
            allowed = _provider_allowed_sets().get(provider, set())
            chosen = next(
                (
                    candidate for candidate in (
                        base,
                        FREE_DEFAULT_MODEL_BY_PROVIDER.get(provider),
                        *get_ordered_models(provider),
                    )
                    if candidate in allowed
                ),
                "",
            )
        DIFFERENCES_JUDGE_MODEL_BY_PROVIDER[provider] = chosen


def get_judge_models() -> dict:
    return dict(DIFFERENCES_JUDGE_MODEL_BY_PROVIDER)


def apply_pro_judge_models(overrides: dict | None) -> None:
    """Setzt den Pro-Differences-Judge je Provider. Ungueltige/fehlende Werte
    fallen je Provider auf die Basis (API-Modell des "<Familie>-Pro"-Alias)
    zurueck. Mutiert das dict in-place."""
    data = overrides if isinstance(overrides, dict) else {}
    for provider, base in _BASE_PRO_JUDGE_BY_PROVIDER.items():
        chosen = canonical_model_id(str(data.get(provider) or "").strip(), provider)
        if not (chosen and is_valid_judge_model(provider, chosen)):
            allowed = _provider_allowed_sets().get(provider, set())
            ordered = get_ordered_models(provider)
            chosen = next(
                (
                    candidate for candidate in (
                        base,
                        *(model for model in ordered if model in PREMIUM_MODELS),
                        FREE_DEFAULT_MODEL_BY_PROVIDER.get(provider),
                        *ordered,
                    )
                    if candidate in allowed
                ),
                "",
            )
        PRO_JUDGE_MODEL_BY_PROVIDER[provider] = chosen


def get_pro_judge_models() -> dict:
    return dict(PRO_JUDGE_MODEL_BY_PROVIDER)


def apply_chat_memory_models(overrides: dict | None) -> None:
    """Setzt das Chat-Memory-Modell je Provider. Ungueltige/fehlende Werte
    fallen je Provider auf die Basis zurueck. Mutiert das dict in-place."""
    data = overrides if isinstance(overrides, dict) else {}
    for provider, base in _BASE_CHAT_MEMORY_MODEL_BY_PROVIDER.items():
        chosen = canonical_model_id(str(data.get(provider) or "").strip(), provider)
        if not (chosen and is_valid_judge_model(provider, chosen)):
            allowed = _provider_allowed_sets().get(provider, set())
            chosen = next(
                (
                    candidate for candidate in (
                        FREE_DEFAULT_MODEL_BY_PROVIDER.get(provider),
                        base,
                        *get_ordered_models(provider),
                    )
                    if candidate in allowed
                ),
                "",
            )
        CHAT_MEMORY_MODEL_BY_PROVIDER[provider] = chosen


def get_chat_memory_models() -> dict:
    return dict(CHAT_MEMORY_MODEL_BY_PROVIDER)


def get_chat_memory_model(provider: str) -> str:
    """Modell, mit dem die Chat-Memory dieser Provider-Familie fortgeschrieben
    wird. Leer heisst: keine gueltige Wahl — der Aufrufer bleibt dann bei der
    Consensus-Engine des Turns."""
    return str(CHAT_MEMORY_MODEL_BY_PROVIDER.get(str(provider or "").strip().lower()) or "")


def apply_judge_families(overrides: dict | None) -> None:
    """Setzt das Mapping Engine-Familie -> bevorzugte Judge-Familie. Gueltig
    sind bekannte Provider, auch die Engine-Familie selbst; alles andere
    faellt auf Auto (Prioritaetsliste) zurueck. Mutiert das dict in-place."""
    data = overrides if isinstance(overrides, dict) else {}
    providers = set(_BASE_DIFFERENCES_JUDGE_BY_PROVIDER)
    families = {}
    for engine_provider in providers:
        chosen = str(data.get(engine_provider) or "").strip()
        if chosen in providers:
            families[engine_provider] = chosen
    _replace_dict(JUDGE_FAMILY_BY_ENGINE, families)


def get_judge_families() -> dict:
    return dict(JUDGE_FAMILY_BY_ENGINE)


# Wie viele Antwortmodelle ein Lauf hoechstens umfassen darf. Mehr Familien
# als das duerfen konfiguriert sein -- ein Lauf bleibt trotzdem ein
# Sechs-Modell-Vergleich (Prompt-Laenge, Kosten, Lesbarkeit).
MAX_RUN_FAMILIES = 6
# A preset needs at least two models: one alone cross-checks nothing.
MIN_PRESET_FAMILIES = 2


def get_model_families() -> list[dict]:
    """Familien-Metadaten fuer /app: Template und Frontend teilen sich genau
    diese Liste, damit Antwortbox, Picker und Sendepfad nie auseinanderlaufen."""
    return [
        {
            "provider": provider.key,
            "label": provider.label,
            "title": provider.title,
            "shortLabel": provider.short_label,
            "citationLabel": provider.citation_label,
            "icon": provider.icon_url,
            "iconClass": provider.icon_class,
            "apiPrefix": provider.openrouter_prefix,
            "domKey": provider.dom_key,
            "checkboxId": provider.checkbox_id,
            "selectId": provider.select_id,
            "responseId": provider.response_id,
            "textId": provider.text_id,
            "endpoint": provider.ask_endpoint,
            # None = alle Modelle; eine Liste = nur diese Modelle. Das alte
            # Boolean bleibt additiv fuer noch gecachte Browser erhalten.
            "attachmentModels": (
                None
                if provider.attachment_models is None
                else sorted(provider.attachment_models)
            ),
            "handlesAttachments": provider.model_accepts_attachments(
                provider.base_model
            ),
        }
        for provider in PROVIDERS.values()
    ]


def get_model_picker_metadata() -> dict[str, dict[str, str]]:
    return {
        model_id: {
            "label": get_model_label(model_id),
            "badge": get_model_badge(model_id),
        }
        for model_id in ALL_ALLOWED_MODELS
    }


def model_picker_sort_key(model_id: str):
    config = get_model_config(model_id)
    label = config.label if config else model_id
    is_premium = model_id in PREMIUM_MODELS
    return (is_premium, label.lower(), model_id.lower())


def get_ordered_models(provider: str) -> list[str]:
    """Modelle eines Providers in Anzeige-Reihenfolge fuer die normalen Picker.
    Die vom Admin gepflegte Reihenfolge (MODEL_ORDER_BY_PROVIDER) gewinnt; alle
    erlaubten Modelle ohne explizite Position werden deterministisch angehaengt,
    damit neu hinzugefuegte Modelle nie verschwinden."""
    allowed = _provider_allowed_sets().get(provider, set())
    ordered = [model for model in MODEL_ORDER_BY_PROVIDER.get(provider, []) if model in allowed]
    seen = set(ordered)
    rest = sorted((model for model in allowed if model not in seen), key=model_picker_sort_key)
    return ordered + rest


def apply_model_order(order_by_provider: dict | None) -> None:
    """Uebernimmt die Admin-Reihenfolge je Provider (auf erlaubte Modelle gefiltert)."""
    data = order_by_provider or {}
    allowed_sets = _provider_allowed_sets()
    for provider in MODEL_ORDER_BY_PROVIDER:
        incoming = data.get(provider)
        allowed = allowed_sets.get(provider, set())
        if isinstance(incoming, list):
            seen = set()
            ordered = []
            for model in incoming:
                model = canonical_model_id(model, provider)
                if model in allowed and model not in seen:
                    seen.add(model)
                    ordered.append(model)
            MODEL_ORDER_BY_PROVIDER[provider] = ordered
        else:
            MODEL_ORDER_BY_PROVIDER[provider] = []


def apply_default_models(defaults: dict | None) -> None:
    """Setzt den Free-Default je Provider. Ein Override gilt nur, wenn das Modell
    erlaubt und nicht Premium ist. Sonst greift die Basis."""
    overrides = defaults or {}
    allowed_sets = _provider_allowed_sets()
    for provider, base in _BASE_FREE_DEFAULTS.items():
        chosen = canonical_model_id(overrides.get(provider), provider)
        allowed = allowed_sets.get(provider, set())
        if not (chosen and chosen in allowed and chosen not in PREMIUM_MODELS):
            chosen = next(
                (
                    candidate for candidate in (base, *get_ordered_models(provider))
                    if candidate in allowed and candidate not in PREMIUM_MODELS
                ),
                "",
            )
        FREE_DEFAULT_MODEL_BY_PROVIDER[provider] = chosen


def apply_watch_models(config: dict | None) -> None:
    """Apply validated per-tier Watch model mappings with legacy fallbacks."""
    incoming = config if isinstance(config, dict) else {}
    allowed_sets = _provider_allowed_sets()
    for tier in ("free", "pro"):
        tier_data = incoming.get(tier)
        tier_data = tier_data if isinstance(tier_data, dict) else {}
        clean = {}
        for provider in DEFAULT_MODEL_BY_PROVIDER:
            model = canonical_model_id(tier_data.get(provider), provider)
            if not model or model not in allowed_sets.get(provider, set()):
                continue
            if tier == "free" and model in PREMIUM_MODELS:
                continue
            clean[provider] = model
        if len(clean) < 2:
            clean = {}
            for provider in DEFAULT_MODEL_BY_PROVIDER:
                candidates = (
                    FREE_DEFAULT_MODEL_BY_PROVIDER.get(provider),
                    _BASE_WATCH_MODELS_BY_TIER[tier].get(provider),
                    *get_ordered_models(provider),
                )
                model = next(
                    (
                        candidate for candidate in candidates
                        if candidate in allowed_sets.get(provider, set())
                        and (tier == "pro" or candidate not in PREMIUM_MODELS)
                    ),
                    "",
                )
                if model:
                    clean[provider] = model
                if len(clean) >= 3:
                    break
        _replace_dict(WATCH_MODELS_BY_TIER[tier], clean)


def get_watch_models(tier) -> dict[str, str]:
    """Watch-Modelle der Stufe. Plus faehrt bewusst die Free-Modelle: es
    bekommt mehr Watches, aber keine teureren Laeufe."""
    key = TIER_PRO if normalize_tier(tier) == TIER_PRO else TIER_FREE
    return dict(WATCH_MODELS_BY_TIER[key])


def runnable_model_id(model_id: str | None, provider: str, tier=TIER_FREE) -> str:
    """Eine gespeicherte Modell-ID so, wie sie heute laufen kann.

    Migrierte IDs bekommen ihre aktuelle Form. Ein inzwischen entferntes
    Modell vertritt das heutige Standardmodell der Familie fuer die Stufe:
    zuerst das Watch-Modell der Stufe, dann der Free-Default, dann das
    Basis-Modell; Free nie mit einem Premium-Ersatz. "" heisst: die Familie
    bietet kein Modell mehr an. Gespeicherte Daten bleiben unangetastet.
    """
    allowed = _provider_allowed_sets().get(provider, set())
    model = canonical_model_id(model_id, provider)
    if model in allowed:
        return model
    pro = normalize_tier(tier) == TIER_PRO
    family = PROVIDERS.get(provider)
    candidates = (
        get_watch_models(tier).get(provider),
        FREE_DEFAULT_MODEL_BY_PROVIDER.get(provider),
        family.base_model if family else "",
    )
    return next(
        (
            candidate for candidate in candidates
            if candidate in allowed and (pro or candidate not in PREMIUM_MODELS)
        ),
        "",
    )


def runnable_provider_models(models, tier=TIER_FREE) -> dict[str, str]:
    """``runnable_model_id`` fuer eine gespeicherte Familie->Modell-Zuordnung."""
    runnable = {}
    for provider, model in (models if isinstance(models, dict) else {}).items():
        if provider in PROVIDERS and model:
            if chosen := runnable_model_id(model, provider, tier):
                runnable[provider] = chosen
    return runnable


def apply_watch_consensus_models(config: dict | None) -> None:
    """Apply one valid Consensus engine per Watch tier with safe fallbacks."""
    incoming = config if isinstance(config, dict) else {}
    for tier in ("free", "pro"):
        chosen = canonical_model_id(incoming.get(tier))
        resolved = get_consensus_model_config(chosen)
        if not resolved or not resolved.provider:
            chosen = _BASE_WATCH_CONSENSUS_MODELS_BY_TIER[tier]
        if tier == "free" and is_premium_consensus_model(chosen):
            chosen = _BASE_WATCH_CONSENSUS_MODELS_BY_TIER[tier]
        WATCH_CONSENSUS_MODELS_BY_TIER[tier] = chosen


def get_watch_consensus_model(tier) -> str:
    key = TIER_PRO if normalize_tier(tier) == TIER_PRO else TIER_FREE
    return WATCH_CONSENSUS_MODELS_BY_TIER[key]


rebuild_model_configs()


def _coerce_limit(value, fallback: int, minimum: int = 0) -> int:
    if isinstance(value, bool):
        return fallback
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return fallback
    return parsed if parsed >= minimum else fallback


# Below these values a limit no longer tunes runs, it breaks them:
# an admin typo of 0 or 8 for 8192 output tokens silences every synthesis. A
# smaller value falls back to the default, like a negative one. Counters such
# as the Watch limits keep 0 as a real setting, and the follow-up caps only
# shorten the carried-over context.
_LIMIT_MINIMUMS = {
    **{key: 1024 for key in DEFAULT_LIMITS if key.endswith("_max_tokens")},
    **{key: 50 for key in DEFAULT_LIMITS if key.endswith("_max_words")},
    "consensus_max_answer_chars": 1_000,
    "consensus_max_question_chars": 200,
}


def _sync_limit_constants():
    global MAX_TOKENS, CONSENSUS_MAX_TOKENS, DIFFERENCES_MAX_TOKENS, COVERAGE_MAX_TOKENS

    MAX_TOKENS = LIMITS["pro_max_tokens"]
    CONSENSUS_MAX_TOKENS = LIMITS["consensus_max_tokens"]
    DIFFERENCES_MAX_TOKENS = LIMITS["differences_max_tokens"]
    COVERAGE_MAX_TOKENS = LIMITS["coverage_max_tokens"]


# Altes Deep-Think-Feld -> Reasoning-Feld. Greift nur, solange
# das neue Feld im gespeicherten Dokument noch fehlt (einmalige Uebernahme);
# die uebrigen free_/pro_deep_search_*-Felder werden ignoriert.
_LEGACY_LIMIT_ALIASES = {"reasoning_max_tokens": "pro_deep_search_max_tokens"}


def normalize_limits_config(limits_data=None) -> dict:
    incoming = dict(limits_data) if isinstance(limits_data, dict) else {}
    for key, legacy_key in _LEGACY_LIMIT_ALIASES.items():
        if key not in incoming and legacy_key in incoming:
            incoming[key] = incoming[legacy_key]
    return {
        key: _coerce_limit(incoming.get(key, fallback), fallback, _LIMIT_MINIMUMS.get(key, 0))
        for key, fallback in DEFAULT_LIMITS.items()
    }


def apply_limits(limits_data=None):
    _replace_dict(LIMITS, normalize_limits_config(limits_data))
    _sync_limit_constants()


def get_limits_config() -> dict:
    return dict(LIMITS)


_MEMORY_EDIT_INTEGER_RANGES = {
    "memory_free_chars": (1_000, 12_000),
    "memory_plus_chars": (1_000, 24_000),
    "memory_pro_chars": (1_000, 24_000),
    "memory_free_ai_edits_daily": (0, 100),
    "memory_plus_ai_edits_daily": (0, 500),
    "memory_pro_ai_edits_daily": (0, 500),
    "memory_ai_edits_per_minute": (1, 20),
    "memory_edit_input_chars": (50, 2_000),
    "memory_edit_output_tokens": (32, 500),
    "memory_edit_timeout_seconds": (1, 30),
    "memory_global_calls_daily": (0, 100_000),
}


def normalize_memory_edit_config(value=None) -> dict:
    incoming = value if isinstance(value, dict) else {}
    result = dict(DEFAULT_MEMORY_EDIT_CONFIG)
    if isinstance(incoming.get("memory_edit_enabled"), bool):
        result["memory_edit_enabled"] = incoming["memory_edit_enabled"]
    model = incoming.get("memory_edit_model")
    if isinstance(model, str) and model.strip() in PROVIDERS["openai"].models:
        result["memory_edit_model"] = model.strip()
    for key, (minimum, maximum) in _MEMORY_EDIT_INTEGER_RANGES.items():
        raw = incoming.get(key)
        if isinstance(raw, bool):
            continue
        try:
            parsed = int(raw)
        except (TypeError, ValueError):
            continue
        if minimum <= parsed <= maximum:
            result[key] = parsed
    if result["memory_pro_chars"] < result["memory_free_chars"]:
        result["memory_pro_chars"] = DEFAULT_MEMORY_EDIT_CONFIG["memory_pro_chars"]
    # Plus liegt zwischen Free und Pro. Ein Admin-Wert, der aus dieser Spanne
    # faellt, wuerde die Stufenordnung umdrehen - dann gilt wieder der Default.
    if not (result["memory_free_chars"] <= result["memory_plus_chars"] <= result["memory_pro_chars"]):
        result["memory_plus_chars"] = min(
            max(DEFAULT_MEMORY_EDIT_CONFIG["memory_plus_chars"], result["memory_free_chars"]),
            result["memory_pro_chars"],
        )
    return result


def apply_memory_edit_config(value=None) -> None:
    _replace_dict(MEMORY_EDIT_CONFIG, normalize_memory_edit_config(value))


def get_memory_edit_config() -> dict:
    return dict(MEMORY_EDIT_CONFIG)


# --- Tier-abhaengige Limits ------------------------------------------------
# Die Getter nehmen ``tier`` und auch einen Bool (True -> Pro, False -> Free),
# damit Aufrufer und Tests mit ``is_pro: bool`` weiter funktionieren;
# normalize_tier uebersetzt beides auf "free"/"plus"/"pro".


def _tier_limit(tier, keys: dict[str, str]) -> int:
    """Limit fuer die Stufe.

    Fehlt der Schluessel der Stufe - im Mapping oder in LIMITS selbst -, gilt
    der Free-Wert. Nie der Pro-Wert: eine Luecke in der Konfiguration darf
    hoechstens Komfort kosten, nie Geld.
    """
    key = keys.get(normalize_tier(tier))
    if key is None or key not in LIMITS:
        key = keys[TIER_FREE]
    return LIMITS[key]


def get_memory_char_limit(tier) -> int:
    keys = {
        TIER_FREE: "memory_free_chars",
        TIER_PLUS: "memory_plus_chars",
        TIER_PRO: "memory_pro_chars",
    }
    resolved = normalize_tier(tier)
    return int(MEMORY_EDIT_CONFIG[keys[resolved]])


def get_memory_ai_edit_limit(tier) -> int:
    keys = {
        TIER_FREE: "memory_free_ai_edits_daily",
        TIER_PLUS: "memory_plus_ai_edits_daily",
        TIER_PRO: "memory_pro_ai_edits_daily",
    }
    resolved = normalize_tier(tier)
    return int(MEMORY_EDIT_CONFIG[keys[resolved]])


def get_word_limit(tier, reasoning: bool = False) -> int:
    """Wortlimit der Frage. Haengt nicht vom Reasoning-Schalter ab; der
    Parameter bleibt fuer bestehende Aufrufer."""
    del reasoning
    return _tier_limit(tier, {
        TIER_FREE: "free_max_words",
        TIER_PLUS: "plus_max_words",
        TIER_PRO: "pro_max_words",
    })


def get_consensus_answer_char_limit() -> int:
    return LIMITS["consensus_max_answer_chars"]


def get_consensus_question_char_limit() -> int:
    return LIMITS["consensus_max_question_chars"]


def get_followup_question_char_limit() -> int:
    return LIMITS["followup_max_question_chars"]


def get_watch_active_limit(tier) -> int:
    return max(0, _tier_limit(tier, {
        TIER_FREE: "watch_free_active_limit",
        TIER_PLUS: "watch_plus_active_limit",
        TIER_PRO: "watch_pro_active_limit",
    }))


def get_watch_max_runs_per_day() -> int:
    return max(0, int(LIMITS["watch_max_runs_per_day"]))


def get_agent_watch_active_limit(tier) -> int:
    return max(0, _tier_limit(tier, {
        TIER_FREE: "agent_watch_free_active_limit",
        TIER_PLUS: "agent_watch_plus_active_limit",
        TIER_PRO: "agent_watch_pro_active_limit",
    }))


def get_agent_watch_once_limit(tier) -> int:
    return max(0, _tier_limit(tier, {
        TIER_FREE: "agent_watch_free_once_limit",
        TIER_PLUS: "agent_watch_plus_once_limit",
        TIER_PRO: "agent_watch_pro_once_limit",
    }))


def get_agent_watch_min_hours(tier) -> int:
    # A missing value falls back to Free's, the longest interval (_tier_limit).
    return max(1, int(_tier_limit(tier, {
        TIER_FREE: "agent_watch_free_min_hours",
        TIER_PLUS: "agent_watch_plus_min_hours",
        TIER_PRO: "agent_watch_pro_min_hours",
    })))


def consensus_watches_archived() -> bool:
    return int(LIMITS.get("consensus_watches_archived", 1)) != 0


def get_agent_watch_max_runs_per_day() -> int:
    return max(0, int(LIMITS["agent_watch_max_runs_per_day"]))


def get_agent_watch_max_runs_per_account_day() -> int:
    return max(0, int(LIMITS["agent_watch_max_runs_per_account_day"]))


def get_watch_probe_max_per_day() -> int:
    return max(0, int(LIMITS["watch_probe_max_per_day"]))


def watch_daily_requires_pro() -> bool:
    return int(LIMITS["watch_daily_interval_requires_pro"]) != 0


def watch_plus_daily_allowed() -> bool:
    return int(LIMITS["watch_plus_daily_interval_allowed"]) != 0


def is_watch_daily_allowed(tier) -> bool:
    resolved = normalize_tier(tier)
    if resolved == TIER_PRO:
        return True
    if not watch_daily_requires_pro():
        return True
    return resolved == TIER_PLUS and watch_plus_daily_allowed()


def get_output_token_limit(tier, reasoning: bool = False) -> int:
    """Output-Cap einer Antwort. Mit Reasoning-Schalter fuer jede Stufe
    max(normales Stufenlimit, reasoning_max_tokens), damit das laengere
    Nachdenken die sichtbare Antwort nicht abschneidet."""
    normal = _tier_limit(tier, {
        TIER_FREE: "free_max_tokens",
        TIER_PLUS: "plus_max_tokens",
        TIER_PRO: "pro_max_tokens",
    })
    if reasoning:
        return max(normal, int(LIMITS["reasoning_max_tokens"]))
    return normal


def _capture_runtime_config() -> dict:
    return {
        "providers": {
            provider: set(models) for provider, models in _provider_allowed_sets().items()
        },
        "premium": set(PREMIUM_MODELS),
        "consensus": list(ALLOWED_CONSENSUS_MODELS),
        "presets": get_consensus_preset_models(),
        "judges": dict(DIFFERENCES_JUDGE_MODEL_BY_PROVIDER),
        "pro_judges": dict(PRO_JUDGE_MODEL_BY_PROVIDER),
        "memory": dict(CHAT_MEMORY_MODEL_BY_PROVIDER),
        "families": dict(JUDGE_FAMILY_BY_ENGINE),
        "order": {key: list(value) for key, value in MODEL_ORDER_BY_PROVIDER.items()},
        "defaults": dict(FREE_DEFAULT_MODEL_BY_PROVIDER),
        "watch": {key: dict(value) for key, value in WATCH_MODELS_BY_TIER.items()},
        "watch_consensus": dict(WATCH_CONSENSUS_MODELS_BY_TIER),
        "limits": dict(LIMITS),
        "memory_edit_config": dict(MEMORY_EDIT_CONFIG),
        "reasoning_policy": get_reasoning_policy(),
    }


def _restore_runtime_config(state: dict) -> None:
    global ALL_ALLOWED_MODELS
    # Same order as load_models_from_db: Premium grows before the model sets
    # change and shrinks after, so the rollback never opens the Pro gate.
    PREMIUM_MODELS.update(state["premium"])
    for provider, target in _provider_allowed_sets().items():
        _replace_set(target, state["providers"].get(provider, set()))
    _replace_set(PREMIUM_MODELS, state["premium"])
    ALLOWED_CONSENSUS_MODELS[:] = state["consensus"]
    # The preset dicts themselves stay (modules hold them); their content is
    # swapped like everything else.
    for key, value in state["presets"].items():
        restored = {"answers": dict(value["answers"]), "consensus": value["consensus"]}
        if key in CONSENSUS_PRESET_MODELS:
            _replace_dict(CONSENSUS_PRESET_MODELS[key], restored)
        else:
            CONSENSUS_PRESET_MODELS[key] = restored
    for key in [key for key in CONSENSUS_PRESET_MODELS if key not in state["presets"]]:
        CONSENSUS_PRESET_MODELS.pop(key, None)
    for target, key in (
        (DIFFERENCES_JUDGE_MODEL_BY_PROVIDER, "judges"),
        (PRO_JUDGE_MODEL_BY_PROVIDER, "pro_judges"),
        (CHAT_MEMORY_MODEL_BY_PROVIDER, "memory"),
        (JUDGE_FAMILY_BY_ENGINE, "families"),
        (FREE_DEFAULT_MODEL_BY_PROVIDER, "defaults"),
    ):
        _replace_dict(target, state[key])
    for provider in MODEL_ORDER_BY_PROVIDER:
        MODEL_ORDER_BY_PROVIDER[provider] = list(state["order"].get(provider, []))
    for tier in WATCH_MODELS_BY_TIER:
        _replace_dict(WATCH_MODELS_BY_TIER[tier], state["watch"].get(tier, {}))
    _replace_dict(WATCH_CONSENSUS_MODELS_BY_TIER, state["watch_consensus"])
    _replace_dict(LIMITS, state["limits"])
    _replace_dict(MEMORY_EDIT_CONFIG, state["memory_edit_config"])
    apply_reasoning_policy(state["reasoning_policy"])
    _sync_limit_constants()
    ALL_ALLOWED_MODELS = _all_allowed_models()
    rebuild_model_configs()


# Revision of the Firestore model document this process last activated. Admin
# saves increment ``revision`` with a compare-and-swap; every process
# compares it periodically and reloads a newer published revision. The
# process that saves applies it at once (routers/admin.py); the look serves
# the others (a deploy's overlap, a local server against the same database),
# every 5 minutes: each look is a read, also on every local server (at 60 s
# about 1,440 a day per process).
ACTIVE_MODEL_CONFIG_REVISION: int | None = None
MODEL_CONFIG_SYNC_SECONDS = 300


def model_config_revision_of(document) -> int:
    value = (document or {}).get("revision") if isinstance(document, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def active_model_config_revision():
    return ACTIVE_MODEL_CONFIG_REVISION


def refresh_models_if_changed() -> bool:
    """Reload the model configuration when another process published a newer revision.

    One bounded read; the full activation (with its own rollback) runs only
    when the stored revision differs from the active one. Returns True when a
    reload happened.
    """
    from app.core.security import db_firestore

    snapshot = db_firestore.collection("app_config").document("models").get(
        timeout=5.0, retry=None,
    )
    stored = model_config_revision_of(snapshot.to_dict() if snapshot.exists else None)
    if ACTIVE_MODEL_CONFIG_REVISION is not None and stored == ACTIVE_MODEL_CONFIG_REVISION:
        return False
    return bool(load_models_from_db(strict=True, persist_backfill=False))


async def model_config_sync_loop() -> None:
    """Bring every process to the same published revision within one interval."""
    import asyncio
    import logging
    from app.core.background_tasks import task_succeeded
    from app.core.observability import safe_exception

    while True:
        await asyncio.sleep(MODEL_CONFIG_SYNC_SECONDS)
        try:
            reloaded = await asyncio.to_thread(refresh_models_if_changed)
        except Exception as exc:
            logging.warning(
                "Model configuration sync failed category=%s", safe_exception(exc)
            )
            reloaded = False
        task_succeeded(
            "model-configuration-sync",
            reloaded=bool(reloaded),
            revision=ACTIVE_MODEL_CONFIG_REVISION,
        )


def load_models_from_db(*, strict: bool = False, persist_backfill: bool = True) -> bool:
    global ALL_ALLOWED_MODELS, ACTIVE_MODEL_CONFIG_REVISION
    import logging
    from app.core.observability import safe_exception
    from app.core.security import db_firestore
    _RUNTIME_CONFIG_LOCK.acquire()
    previous_state = _capture_runtime_config()
    try:
        doc_ref = db_firestore.collection("app_config").document("models")
        # Model defaults are already present in code. On quota exhaustion we
        # must fail fast instead of letting Firestore's default retry policy
        # hold application startup for up to five minutes.
        doc = doc_ref.get(timeout=5.0, retry=None)
        if doc.exists:
            data = doc.to_dict()
            apply_reasoning_policy(data.get("reasoning_policy"))
            new_provider_keys = [
                provider for provider in PROVIDERS if provider not in data
            ]
            
            # Modellliste je Familie: Firestore ist autoritativ, danach
            # Migration alter IDs und Abzug der stillgelegten. Neue Mengen
            # werden erst berechnet und dann ohne leeren Moment getauscht
            # (_replace_set): Requests lesen sie ohne Lock.
            models_by_provider = {}
            for provider in PROVIDERS.values():
                incoming = data.get(provider.key)
                if incoming is None:
                    models_by_provider[provider.key] = set(provider.models)
                    continue
                models = set(canonical_model_ids(incoming, provider.key))
                models.difference_update(
                    PROVIDER_DEPRECATED_MODELS.get(provider.key, set())
                )
                models.difference_update(REMOVED_MODEL_IDS)
                models_by_provider[provider.key] = models

            premium = set(PREMIUM_MODELS)
            if "premium" in data:
                premium = set(data["premium"])
                premium.difference_update(REMOVED_MODEL_IDS)
                for deprecated in PROVIDER_DEPRECATED_MODELS.values():
                    premium.difference_update(deprecated)
                premium.intersection_update(set().union(*models_by_provider.values()))
                if predates_grok_merge(data):
                    premium.discard(GROK_BASE_MODEL)
                # Der <Familie>-Pro-Alias ist ein harter Produktvertrag. Bei
                # neuen Registry-Familien kennt ein altes Firestore-Dokument
                # deren Pro-Modell noch nicht; es darf dadurch nicht Free sein.
                premium.update(
                    provider.pro_model for provider in PROVIDERS.values()
                    if provider.pro_model in models_by_provider[provider.key]
                )
            premium.difference_update(FREE_PRO_MODELS)
            # Premium zuerst ergaenzen, dann die Modelle tauschen, dann erst
            # Premium kuerzen: ein neues Pro-Modell ist nie kurz Free, und
            # das Pro-Gate (z. B. agent.require_model_access) steht immer.
            PREMIUM_MODELS.update(premium)
            for provider in PROVIDERS.values():
                _replace_set(provider.models, models_by_provider[provider.key])
            _replace_set(PREMIUM_MODELS, premium)
            ALL_ALLOWED_MODELS = _all_allowed_models()
            rebuild_model_configs()

            # Picker-Reihenfolge und Free-Defaults zuerst: die Preset-, Judge-
            # und Watch-Normalisierung unten faellt auf sie zurueck. Kamen sie
            # erst danach, uebernahm der erste Reload nach einer Admin-Aenderung
            # noch die alte Reihenfolge (und z. B. ein Preset-Modell, das gar
            # nicht verfuegbar ist); erst ein zweiter Reload korrigierte das.
            apply_model_order({provider: data.get(provider) for provider in MODEL_ORDER_BY_PROVIDER})
            apply_default_models(data.get("defaults"))

            # Preset-Model-Sets brauchen die finalen Provider-/Tier-Listen und
            # muessen vor der Consensus-Normalisierung aktiv sein, damit ihre
            # Consensus-Engines sicher im nativen Picker landen.
            apply_consensus_preset_models(_stored_presets(data))

            # Ein altes Feld "deep_think_model" wird bewusst ignoriert und
            # nicht geschrieben.

            # Judges (Differences/Resolve) je Provider; braucht die
            # aktualisierten Provider-Listen fuer die Validierung.
            apply_judge_models(data.get("judge_models"))
            apply_pro_judge_models(data.get("judge_models_pro"))
            apply_judge_families(data.get("judge_families"))
            apply_chat_memory_models(data.get("chat_memory_models"))

            consensus_models = normalize_consensus_models(
                data["consensus"] if "consensus" in data else DEFAULT_CONSENSUS_MODELS
            )
            for provider_key in new_provider_keys:
                label = PROVIDERS[provider_key].label
                for alias in (label, f"{label}-Pro"):
                    if alias not in consensus_models:
                        consensus_models.append(alias)
            ALLOWED_CONSENSUS_MODELS[:] = consensus_models

            apply_watch_models(data.get("watch_models"))
            apply_watch_consensus_models(data.get("watch_consensus_models"))

            apply_limits(data.get("limits"))
            apply_memory_edit_config(data.get("memory_edit"))
            # Schema-Backfill: neue Limitfelder nicht nur im Prozess
            # defaulten, sondern im Admin-Dokument persistieren. Bestehende gueltige Adminwerte bleiben
            # durch apply_limits/get_limits_config erhalten.
            normalized_limits = get_limits_config()
            if persist_backfill and data.get("limits") != normalized_limits:
                doc_ref.set(
                    {"limits": normalized_limits}, merge=True,
                    timeout=5.0, retry=None,
                )
            normalized_memory_edit = get_memory_edit_config()
            if persist_backfill and data.get("memory_edit") != normalized_memory_edit:
                doc_ref.set(
                    {"memory_edit": normalized_memory_edit}, merge=True,
                    timeout=5.0, retry=None,
                )
            normalized_watch_consensus = dict(WATCH_CONSENSUS_MODELS_BY_TIER)
            if (
                persist_backfill
                and data.get("watch_consensus_models") != normalized_watch_consensus
            ):
                doc_ref.set(
                    {"watch_consensus_models": normalized_watch_consensus}, merge=True,
                    timeout=5.0, retry=None,
                )
            schema_backfill = {
                provider.key: sorted(provider.models)
                for provider in PROVIDERS.values()
                if provider.key not in data
            }
            normalized_runtime_fields = {
                "premium": sorted(PREMIUM_MODELS),
                "consensus": list(ALLOWED_CONSENSUS_MODELS),
                "defaults": dict(FREE_DEFAULT_MODEL_BY_PROVIDER),
                "judge_models": get_judge_models(),
                "judge_models_pro": get_pro_judge_models(),
                "chat_memory_models": get_chat_memory_models(),
            }
            for field_name, normalized_value in normalized_runtime_fields.items():
                current_value = data.get(field_name)
                if field_name == "premium":
                    current_value = sorted(current_value or [])
                if current_value != normalized_value:
                    schema_backfill[field_name] = normalized_value
            if schema_backfill and persist_backfill:
                doc_ref.set(
                    schema_backfill, merge=True, timeout=5.0, retry=None,
                )
            normalized_presets = get_consensus_preset_models()
            revision = model_config_revision_of(data)
            if persist_backfill and data.get("preset_models") != normalized_presets:
                revision = _backfill_presets(db_firestore, doc_ref, data, normalized_presets) or revision
            ALL_ALLOWED_MODELS = _all_allowed_models()
            rebuild_model_configs()
            ACTIVE_MODEL_CONFIG_REVISION = revision
            logging.info("Models configuration loaded from Firestore successfully.")
        elif persist_backfill:
            # If document doesn't exist, create it with default values
            apply_reasoning_policy()
            doc_ref.set({
                **{
                    provider.key: sorted(provider.models)
                    for provider in PROVIDERS.values()
                },
                "premium": list(PREMIUM_MODELS),
                "consensus": list(ALLOWED_CONSENSUS_MODELS),
                "preset_models": get_consensus_preset_models(),
                "preset_models_version": PRESET_MODELS_VERSION,
                "judge_models": get_judge_models(),
                "judge_models_pro": get_pro_judge_models(),
                "judge_families": get_judge_families(),
                "chat_memory_models": get_chat_memory_models(),
                "watch_models": {
                    tier: dict(models) for tier, models in WATCH_MODELS_BY_TIER.items()
                },
                "watch_consensus_models": dict(WATCH_CONSENSUS_MODELS_BY_TIER),
                "limits": get_limits_config(),
                "memory_edit": get_memory_edit_config(),
                "reasoning_policy": get_reasoning_policy(),
            }, timeout=5.0, retry=None)
            rebuild_model_configs()
            ACTIVE_MODEL_CONFIG_REVISION = 0
            logging.info("Created default models configuration in Firestore.")
        else:
            apply_reasoning_policy()
            ACTIVE_MODEL_CONFIG_REVISION = 0
            logging.info(
                "Models configuration is missing; using code defaults until the "
                "supervised post-readiness backfill runs."
            )
        return True
    except Exception as exc:
        _restore_runtime_config(previous_state)
        logging.error(
            "Failed to load models from Firestore category=%s",
            safe_exception(exc),
        )
        if strict:
            raise
        return False
    finally:
        _RUNTIME_CONFIG_LOCK.release()

