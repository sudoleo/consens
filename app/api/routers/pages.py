from __future__ import annotations

import json
import os
import logging
import re
import threading
import time
from datetime import date, datetime, timezone
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, Request, Body, HTTPException
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
import requests

import app.core.config as cfg
from app.core.rate_limit import limiter
from app.core.observability import safe_exception
from app.core import i18n, web_app
from app.core.i18n import TRANSLATED_LANGUAGES, catalog
from app.core.i18n_middleware import request_language
from app.core.site import SITE_URL
from app.core.version import REPO_URL, get_commit_short
from app.core.security import (
    verify_user_token, extract_id_token, db_firestore,
    AuthenticationUnavailable, TierStatusUnavailable, auth_unavailable_error,
)
from firebase_admin import firestore
from google.api_core.exceptions import FailedPrecondition
from google.cloud.firestore_v1.base_query import FieldFilter
from app.services import apple_sign_in, connect_access, connect_handover, model_pulse, persistence_guard, starter_questions
from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator
from app.services.llm.provider_runtime import (
    PROVIDER_KEY_CHECK_TIMEOUT_SECONDS,
    managed_provider_resource,
    provider_http_timeout,
)
from app.services.llm.attachments import MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES
from app.services.llm.engines import OPENROUTER_BASE_URL, openrouter_headers

from fastapi.templating import Jinja2Templates
from app.core.assets import frontend_assets, register_asset_globals
from app.core.seo_entity import register_seo_globals

templates = Jinja2Templates(directory="templates")
# Content-hashed asset URLs (asset_url) instead of hand-maintained ?v= marks.
register_asset_globals(templates)
# Organization/WebSite als EIN Knoten, siehe app/core/seo_entity.py.
register_seo_globals(templates)

router = APIRouter()


def warm_templates() -> None:
    """Let Jinja compile the two entry pages before a visitor pays for it.
    No rendered HTML is shared: it depends on language, cookies and settings.
    """
    templates.env.get_template("index.html")
    frontend_assets()
    for language in TRANSLATED_LANGUAGES:
        catalog(language)
    templates.env.get_template("landing.html")


class FeedbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id_token: StrictStr | None = Field(default=None, max_length=20_000)
    message: StrictStr = Field(min_length=1, max_length=4_000)
    email: StrictStr | None = Field(default=None, max_length=254)

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Feedback message must not be empty.")
        return cleaned

    @field_validator("email")
    @classmethod
    def clean_email(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        cleaned = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]{2,}", cleaned):
            raise ValueError("Enter a valid email address.")
        return cleaned


SITEMAP_URLS = (
    {"loc": f"{SITE_URL}/", "lastmod": "2026-06-03", "changefreq": "weekly", "priority": "1.0"},
    {"loc": f"{SITE_URL}/ai-model-comparison", "lastmod": "2026-06-03", "changefreq": "monthly", "priority": "0.8"},
    {"loc": f"{SITE_URL}/consensus-engine", "lastmod": "2026-12-11", "changefreq": "monthly", "priority": "0.8"},
    {"loc": f"{SITE_URL}/questions", "lastmod": "2026-07-19", "changefreq": "weekly", "priority": "0.8"},
    {"loc": f"{SITE_URL}/topics", "lastmod": "2026-07-23", "changefreq": "weekly", "priority": "0.9"},
    {"loc": f"{SITE_URL}/benchmark", "lastmod": "2026-06-30", "changefreq": "monthly", "priority": "0.7"},
    {"loc": f"{SITE_URL}/model-pulse", "lastmod": "2026-10-03", "changefreq": "weekly", "priority": "0.8"},
    {"loc": f"{SITE_URL}/about", "lastmod": "2026-06-03", "changefreq": "monthly", "priority": "0.6"},
)

CONNECT_GUIDE_SITEMAP = {"loc": f"{SITE_URL}/help/connect", "lastmod": "2026-12-22", "changefreq": "monthly", "priority": "0.6"}


@router.get("/robots.txt", response_class=PlainTextResponse)
def robots_txt():
    return "\n".join([
        "User-agent: *",
        "Allow: /",
        # Every stored version of a Topic or Watch page is its own URL and
        # noindex anyway: without this line a crawler reads the whole record
        # of every page, and that record grows with each check.
        "Disallow: /*?version=",
        f"Sitemap: {SITE_URL}/sitemap.xml",
        "",
    ])


def _web_app_response(content, media_type: str) -> Response:
    """The manifest and the search description speak the reader's language
    (cookie, else Accept-Language): no shared cache may hand one reader's
    language to the next."""
    response = Response(content=content, media_type=media_type)
    response.headers["Cache-Control"] = "private, max-age=3600"
    response.headers["Vary"] = "Accept-Language, Cookie"
    return response


@router.get("/manifest.webmanifest", include_in_schema=False)
def web_app_manifest(request: Request):
    body = json.dumps(web_app.manifest(request_language(request)), ensure_ascii=False, separators=(",", ":"))
    return _web_app_response(body, "application/manifest+json")


@router.get("/opensearch.xml", include_in_schema=False)
def opensearch_description(request: Request):
    return _web_app_response(web_app.opensearch(request_language(request)), "application/opensearchdescription+xml")


@router.get("/sitemap.xml")
def sitemap_xml():
    """Sitemap-Index: statische Seiten + vom Admin indexierte Share-Seiten."""
    sitemaps = "\n".join(
        "  <sitemap>\n"
        f"    <loc>{SITE_URL}{path}</loc>\n"
        "  </sitemap>"
        for path in ("/sitemap-pages.xml", "/sitemap-shares.xml", "/sitemap-topics.xml")
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{sitemaps}\n"
        "</sitemapindex>\n"
    )
    return Response(content=xml, media_type="application/xml")


@router.get("/sitemap-pages.xml")
def sitemap_pages_xml():
    pages = SITEMAP_URLS + ((CONNECT_GUIDE_SITEMAP,) if connect_access.public_plans() else ())
    urls = "\n".join(
        [
            "  <url>\n"
            f"    <loc>{item['loc']}</loc>\n"
            f"    <lastmod>{item['lastmod']}</lastmod>\n"
            f"    <changefreq>{item['changefreq']}</changefreq>\n"
            f"    <priority>{item['priority']}</priority>\n"
            "  </url>"
            for item in pages
        ]
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{urls}\n"
        "</urlset>\n"
    )
    return Response(content=xml, media_type="application/xml")

# Set by the app (static/js/auth-session-state.js) while someone is signed in
# on this browser; it says nothing about who.
APP_HINT_COOKIE = "consens_app"


def _opens_the_app(request: Request) -> bool:
    """A signed-in visitor who opens consens.io itself goes straight to /app.

    Only entries count -- typed, bookmarked, from a search result or another
    site. A click inside consens.io (logo, "Product", "/#watch") still shows
    the landing page; otherwise a signed-in user could never reach it again.
    Without Sec-Fetch-Site (old browsers) a same-site Referer marks a click.
    """
    if request.cookies.get(APP_HINT_COOKIE) != "1" or "home" in request.query_params:
        return False
    fetch_site = request.headers.get("sec-fetch-site", "").lower()
    if fetch_site:
        return fetch_site in {"none", "cross-site"}
    referer = request.headers.get("referer", "")
    return not referer.startswith(str(request.base_url).rstrip("/"))


@router.get("/", response_class=HTMLResponse)
def landing(request: Request):
    if _opens_the_app(request):
        query = request.url.query
        response = RedirectResponse(url="/app" + (f"?{query}" if query else ""), status_code=302)
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["Vary"] = "Cookie, Sec-Fetch-Site"
        return response
    response = templates.TemplateResponse(request=request, name="landing.html", context={
        "live_watch_path": landing_live_watch(),
        "providers": cfg.PROVIDERS,
    })
    # The same URL answers signed-in entries with a redirect.
    response.headers["Vary"] = "Cookie, Sec-Fetch-Site"
    return response

# German addresses people type from habit (and the legal-page convention).
@router.get("/impressum", include_in_schema=False)
def impressum_redirect():
    return RedirectResponse("/imprint", status_code=301)


@router.get("/datenschutz", include_in_schema=False)
def datenschutz_redirect():
    return RedirectResponse("/privacy", status_code=301)


@router.get("/privacy", response_class=HTMLResponse)
def privacy(req: Request):
    response = templates.TemplateResponse(request=req, name="privacy.html")
    response.headers["X-Robots-Tag"] = "noindex, noarchive"
    return response

@router.get("/imprint", response_class=HTMLResponse)
def imprint(req: Request):
    response = templates.TemplateResponse(request=req, name="imprint.html")
    response.headers["X-Robots-Tag"] = "noindex, noarchive"
    return response

# The App Store names this address for help (docs/ios-app.md).
@router.get("/support", response_class=HTMLResponse)
def support(req: Request):
    return templates.TemplateResponse(request=req, name="support.html")

@router.get("/terms", response_class=HTMLResponse)
def terms(req: Request):
    response = templates.TemplateResponse(request=req, name="terms.html")
    response.headers["X-Robots-Tag"] = "noindex, noarchive"
    return response

@router.get("/demo/sunday-ride", response_class=HTMLResponse, include_in_schema=False)
def sunday_ride(request: Request):
    return templates.TemplateResponse(request=request, name="sunday_ride.html")


_GUIDE_PICTURES = Path("static/help/connect")


@lru_cache(maxsize=1)
def _guide_sizes() -> dict[str, list[int]]:
    return json.loads((_GUIDE_PICTURES / "sizes.json").read_text(encoding="utf-8"))


def _guide_picture(name: str) -> dict | None:
    """One picture of the guide with the room it takes, or None while the
    app has nothing to show for it (scripts/render_connect_guide.py)."""
    size = _guide_sizes().get(name)
    return {"src": f"/{(_GUIDE_PICTURES / name).as_posix()}.avif", "width": size[0], "height": size[1]} if size else None


def _preview_plans(request: Request) -> str:
    """The plans open for the reader before they are for everyone (operator,
    test group): the session cookie of the app says who it is."""
    token = extract_id_token(request, {})
    if not token:
        return ""
    try:
        return connect_access.named(connect_access.open_providers(verify_user_token(token)))
    except (AuthenticationUnavailable, TierStatusUnavailable):
        raise
    except Exception:
        return ""


@router.get("/help/connect", response_class=HTMLResponse)
def connect_guide(request: Request):
    plans = public = connect_access.public_plans()
    if not public:
        try:
            plans = _preview_plans(request)
        except (AuthenticationUnavailable, TierStatusUnavailable):
            raise auth_unavailable_error() from None
        if not plans:
            raise HTTPException(status_code=404)
    response = templates.TemplateResponse(request=request, name="help_connect.html",
                                          context={"picture": _guide_picture, "public": public, "plans": plans})
    if not public:
        response.headers["X-Robots-Tag"] = "noindex, noarchive"
        response.headers["Cache-Control"] = "private, no-store"
    return response


@router.get("/about", response_class=HTMLResponse)
def about(req: Request):
    return templates.TemplateResponse(request=req, name="about.html", context={"providers": cfg.PROVIDERS})

@router.get("/ai-model-comparison", response_class=HTMLResponse)
def ai_model_comparison(req: Request):
    return templates.TemplateResponse(request=req, name="ai-model-comparison.html", context={"providers": cfg.PROVIDERS})

@router.get("/consensus-engine", response_class=HTMLResponse)
def consensus_engine_page(req: Request):
    return templates.TemplateResponse(request=req, name="consensus-engine.html")

@router.get("/benchmark", response_class=HTMLResponse)
def benchmark(req: Request):
    return templates.TemplateResponse(request=req, name="benchmark.html")


def _pulse_view(params) -> dict | None:
    """One Model Pulse view, or None when the ledger cannot be read. An
    unknown filter is the caller's error (400), never an empty ranking."""
    try:
        filters = model_pulse.normalize(
            period=params.get("period"), mode=params.get("mode"),
            rival=params.get("with"), sort=params.get("sort"),
        )
    except ValueError:
        raise HTTPException(status_code=400, detail="Unsupported model pulse filter") from None
    try:
        return model_pulse.public_view(db_firestore, **filters)
    except Exception as exc:
        logging.error("model pulse read failed category=%s", safe_exception(exc))
        return None


def landing_live_watch() -> str:
    """The page of a public Watch that is still checked, for "See a live
    watch" under the Watch example, or "" -- then the link stays away."""
    try:
        from app.services import share_snapshots
        return share_snapshots.live_watch_path()
    except Exception as exc:
        logging.warning("landing live watch unavailable category=%s", safe_exception(exc))
        return ""


@router.get("/model-pulse", response_class=HTMLResponse)
def model_pulse_page(req: Request):
    view = _pulse_view(req.query_params)
    comma = "," if request_language(req) == "de" else "."

    def decimal(value) -> str:
        """Numbers have no words, so the dictionary cannot give them a comma."""
        return f"{value:.1f}".replace(".", comma)

    since = date.fromisoformat(view["since"]) if view and view["since"] else None
    response = templates.TemplateResponse(request=req, name="model-pulse.html", context={
        "pulse": view,
        "decimal": decimal,
        "average_field": decimal(view["average_field"]) if view and view["average_field"] is not None else "",
        "since_day": f"{since:%b} {since.day}, {since.year}" if since else "",
        "families": [
            {"key": key, "short": model_pulse.FAMILY_SHORT[key]} for key in cfg.PROVIDERS
        ],
    }, status_code=200 if view is not None else 503)
    response.headers["Cache-Control"] = (
        "public, max-age=60, stale-while-revalidate=300" if view is not None else "no-store"
    )
    if view is None:
        response.headers["Retry-After"] = "60"
    return response


@router.get("/api/model-pulse")
@limiter.limit("30/minute")
def public_model_pulse(request: Request):
    """Pick rates per family for one filter (period, mode, with, sort)."""
    view = _pulse_view(request.query_params)
    if view is None:
        raise HTTPException(status_code=503, detail="Model pulse is temporarily unavailable")
    response = JSONResponse(view)
    response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=300"
    return response


_MODEL_PULSE_COMPARABLE_SINCE = datetime(2026, 8, 31, tzinfo=timezone.utc)
_MODEL_PULSE_PERIOD = "since-2026-08-31"
_LEADERBOARD_CACHE_TTL_SECONDS = 60
# Two bounded, independently locked entries: concurrent cache misses for the
# same period share one Firestore scan. Keep the client in the entry so a
# replaced database client can never reuse another database's totals.
_leaderboard_cache: dict[str, tuple[object, float, dict[str, int]]] = {}
_leaderboard_cache_locks = {
    period: threading.Lock() for period in ("all", _MODEL_PULSE_PERIOD)
}
_LEADERBOARD_FAMILY_BY_PROVIDER = {
    "openai": "OpenAI / ChatGPT",
    "mistral": "Mistral",
    "anthropic": "Anthropic / Claude",
    "gemini": "Google / Gemini",
    "deepseek": "DeepSeek",
    "grok": "xAI / Grok",
    "kimi": "Moonshot AI / Kimi",
    "glm": "Z.ai / GLM",
    "meta": "Meta / Muse",
    "qwen": "Alibaba / Qwen",
    "xiaomi": "Xiaomi / MiMo",
}
# Familien, die spaeter dazugekommen sind, tragen ihr Startdatum. Der
# gemeinsame Vergleichszeitraum (_MODEL_PULSE_PERIOD) bleibt der aelteste
# dieser Termine; juengere Familien werden mit ihrem eigenen Datum
# ausgewiesen, damit ein niedriger Stand nicht wie ein Ergebnis aussieht.
_LEADERBOARD_AVAILABLE_SINCE = {
    "kimi": "2026-08-31",
    "glm": "2026-08-31",
    "meta": "2026-09-02",
    "qwen": "2026-10-22",
    "xiaomi": "2026-10-26",
}
_LEADERBOARD_FAMILY_VIEW = {
    family: {
        "icon": cfg.PROVIDERS[provider].icon_url,
        "available_since": _LEADERBOARD_AVAILABLE_SINCE.get(provider),
    }
    for provider, family in _LEADERBOARD_FAMILY_BY_PROVIDER.items()
}


def _leaderboard_family(model: str) -> str:
    """Collapse model/product aliases into the provider families shown publicly."""
    key = str(model or "").strip().lower()
    if "anthropic" in key or "claude" in key:
        return "Anthropic / Claude"
    if "openai" in key or "chatgpt" in key or key.startswith("gpt"):
        return "OpenAI / ChatGPT"
    if "google" in key or "gemini" in key:
        return "Google / Gemini"
    if "mistral" in key:
        return "Mistral"
    if "deepseek" in key:
        return "DeepSeek"
    if "grok" in key or "xai" in key or "x.ai" in key:
        return "xAI / Grok"
    if "kimi" in key or "moonshot" in key:
        return "Moonshot AI / Kimi"
    if "glm" in key or "z.ai" in key or "z-ai" in key:
        return "Z.ai / GLM"
    if "meta" in key or "muse" in key:
        return "Meta / Muse"
    if "qwen" in key or "alibaba" in key:
        return "Alibaba / Qwen"
    if "mimo" in key or "xiaomi" in key:
        return "Xiaomi / MiMo"
    return "Other"


def _leaderboard_rows(totals: dict[str, int]) -> list[dict]:
    """Keep every supported family visible, including families with zero picks."""
    family_order = {
        family: index for index, family in enumerate(_LEADERBOARD_FAMILY_VIEW)
    }
    families = set(_LEADERBOARD_FAMILY_VIEW) | {
        family for family, selections in totals.items() if selections > 0
    }
    rows = []
    for family in sorted(
        families,
        key=lambda item: (
            -totals.get(item, 0), family_order.get(item, len(family_order)), item
        ),
    ):
        view = _LEADERBOARD_FAMILY_VIEW.get(family, {})
        row = {
            "family": family,
            "selections": totals.get(family, 0),
            "icon": view.get("icon", "/static/favicon.png"),
        }
        if view.get("available_since"):
            row["available_since"] = view["available_since"]
        rows.append(row)
    return rows


def _count_period_leaderboard(db) -> dict[str, int]:
    """Count indexed vote entries without transferring historical documents.

    The vote writer atomically creates a lifetime leaderboard document for
    every model label. Those IDs therefore also cover historical aliases;
    account deletion removes vote markers but retains that model catalog.
    Read the catalog and counts at one transactional snapshot so a new model
    or a concurrent deletion cannot split this refresh across database states.
    """
    @firestore.transactional
    def read(transaction):
        models = set(cfg.VALID_LEADERBOARD_MODELS) | set(cfg.LEADERBOARD_MODEL_ALIASES)
        models.update(
            snapshot.id
            for snapshot in db.collection("leaderboard").stream(transaction=transaction)
        )
        families: dict[str, list[str]] = {}
        for model in sorted(models):
            families.setdefault(_leaderboard_family(model), []).append(model)
        base_query = db.collection(persistence_guard.VOTES_COLLECTION).where(
            filter=FieldFilter("vote_type", "==", "BestModel")
        ).where(filter=FieldFilter("created_at", ">=", _MODEL_PULSE_COMPARABLE_SINCE))
        totals = {}
        for family, aliases in families.items():
            count = 0
            # Firestore caps `in` queries at 30 alternatives. The catalog can
            # retain more historical labels as models evolve.
            for offset in range(0, len(aliases), 30):
                result = base_query.where(
                    filter=FieldFilter("model", "in", aliases[offset:offset + 30])
                ).count(alias="selections").get(transaction=transaction, retry=None, timeout=10)
                value = result[0][0].value
                # The installed SDK decodes an integer zero as double 0.0.
                if (
                    not isinstance(value, (int, float)) or isinstance(value, bool)
                    or value < 0 or value != int(value)
                ):
                    raise ValueError("Invalid leaderboard aggregation count")
                count += int(value)
            if count:
                totals[family] = count
        return totals

    return read(db.transaction(read_only=True))


def _leaderboard_index_pending(exc: FailedPrecondition) -> bool:
    message = str(exc).lower()
    return "index" in message and any(
        marker in message for marker in ("requires an index", "not ready", "building")
    )


def _read_leaderboard_totals(period: str) -> dict[str, int]:
    """Cache public totals for one minute, including legitimate empty results.

    A failed or partial refresh is never published. Refreshes continue to derive
    period totals from live vote markers, so account deletion retains its
    existing behavior without a separate counter migration/decrement path.
    """
    db = db_firestore
    with _leaderboard_cache_locks[period]:
        cached = _leaderboard_cache.get(period)
        if cached and cached[0] is db and cached[1] > time.monotonic():
            return dict(cached[2])
        totals = {}
        if period == "all":
            for snapshot in db.collection("leaderboard").stream(retry=None, timeout=5):
                selections = int(snapshot.to_dict().get("BestModel") or 0)
                if selections <= 0:
                    continue
                family = _leaderboard_family(snapshot.id)
                totals[family] = totals.get(family, 0) + selections
        else:
            try:
                totals = _count_period_leaderboard(db)
            except FailedPrecondition as exc:
                if not _leaderboard_index_pending(exc):
                    raise
                # Deploying the code before its composite index is ready must
                # not break the public page. Only this specific index error
                # permits the legacy scan, still bounded to one refresh/minute.
                logging.warning("model leaderboard index pending; using cached legacy scan")
                votes = db.collection(persistence_guard.VOTES_COLLECTION).where(
                    filter=FieldFilter("created_at", ">=", _MODEL_PULSE_COMPARABLE_SINCE)
                )
                for snapshot in votes.stream():
                    vote = snapshot.to_dict() or {}
                    if vote.get("vote_type") != "BestModel":
                        continue
                    family = _leaderboard_family(vote.get("model"))
                    totals[family] = totals.get(family, 0) + 1
        _leaderboard_cache[period] = (
            db, time.monotonic() + _LEADERBOARD_CACHE_TTL_SECONDS, totals,
        )
        return dict(totals)


@router.get("/api/model-leaderboard")
@limiter.limit("30/minute")
def public_model_leaderboard(request: Request):
    """Return anonymized best-answer selections for the public model pulse."""
    period = str(request.query_params.get("period") or "all").strip().lower()
    if period not in {"all", _MODEL_PULSE_PERIOD}:
        raise HTTPException(status_code=400, detail="Unsupported model pulse period")

    try:
        totals = _read_leaderboard_totals(period)
    except Exception as exc:
        logging.error(
            "public model leaderboard read failed category=%s",
            safe_exception(exc),
        )
        raise HTTPException(status_code=503, detail="Model leaderboard is temporarily unavailable")

    rows = _leaderboard_rows(totals)
    response = JSONResponse({
        "rows": rows,
        "total_selections": sum(row["selections"] for row in rows),
        "period": period,
        "period_start": (
            _MODEL_PULSE_COMPARABLE_SINCE.date().isoformat()
            if period == _MODEL_PULSE_PERIOD else None
        ),
    })
    response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=300"
    return response

@router.post("/app", include_in_schema=False)
def unscripted_form():
    """A form of the app shell sent before its script took it over (the
    login, the feedback, a memory item; index.html posts them here). As POST
    its fields stay out of the address bar, the history and the access log:
    a login sent as GET once put an address and a password into Render's
    log. The body is never read; the app loads again."""
    return RedirectResponse(url="/app", status_code=303)


@router.get("/app", response_class=HTMLResponse)
# Deep-Link auf das Watch-Dashboard: gleiche App-Shell, das Frontend öffnet
# die Watch-Seite anhand des Pfads (watch.js).
@router.get("/app/watches", response_class=HTMLResponse)
# Likewise the page Tasks (tasks-page.js).
@router.get("/app/tasks", response_class=HTMLResponse)
# And the page Usage (usage-page.js).
@router.get("/app/usage", response_class=HTMLResponse)
# And All chats, where the sidebar is an inbox (chats-page.js).
@router.get("/app/chats", response_class=HTMLResponse)
# And one project, which the address names after its # (project-page.js).
@router.get("/app/project", response_class=HTMLResponse)
# And all of them (projects-page.js).
@router.get("/app/projects", response_class=HTMLResponse)
def read_root(request: Request):
    firebase_config = {
        "firebase_api_key": os.environ.get("FIREBASE_API_KEY"),
        "firebase_auth_domain": os.environ.get("FIREBASE_AUTH_DOMAIN"),
        "firebase_project_id": os.environ.get("FIREBASE_PROJECT_ID"),
        "firebase_storage_bucket": os.environ.get("FIREBASE_STORAGE_BUCKET"),
        "firebase_messaging_sender_id": os.environ.get("FIREBASE_MESSAGING_SENDER_ID"),
        "firebase_app_id": os.environ.get("FIREBASE_APP_ID")
    }
    from app.core.config import PREMIUM_MODELS

    # Reihenfolge je Provider kommt aus der Admin-Konfiguration (get_ordered_models);
    # ohne Override deterministischer Auto-Sort.
    models = {
        **{provider: cfg.get_ordered_models(provider) for provider in cfg.PROVIDERS},
        "premium": list(PREMIUM_MODELS)
    }
    # Familien-Metadaten fuer Antwortboxen, Picker und Sendepfad.
    model_families = cfg.get_model_families()
    model_metadata = cfg.get_model_picker_metadata()
    model_labels = {model_id: meta["label"] for model_id, meta in model_metadata.items()}
    model_badges = {model_id: meta["badge"] for model_id, meta in model_metadata.items() if meta["badge"]}
    consensus_models = [
        {
            "value": model,
            "label": cfg.get_consensus_model_label(model),
            "badge": cfg.get_consensus_model_badge(model),
            "is_premium": cfg.is_premium_consensus_model(model),
            "provider": (cfg.get_consensus_model_config(model).provider or ""),
        }
        for model in cfg.ALLOWED_CONSENSUS_MODELS
    ]

    # The chat model's name for the composer's first frame, before the
    # model list (/agent/models) has loaded. The same name
    # rule as the catalog's default, without reading it.
    try:
        from app.services.llm.agent_client import agent_model_label
        agent_default_label = agent_model_label()
    except Exception:
        agent_default_label = ""
    # A guest's composer is Agent's; its (+) menu shows the
    # Google entries only where every account has them.
    try:
        from app.services.google_connections import entries_for_everyone
        google_for_everyone = entries_for_everyone()
    except Exception:
        google_for_everyone = {"gmail": False, "drive": False}

    consensus_presets = cfg.get_consensus_presets()
    # The template checks the default preset's families, so the first frame
    # counts the reviewers the app settles on.
    default_families = next((list(preset["models"]) for preset in consensus_presets
                             if preset["id"] == cfg.APP_DEFAULT_CONSENSUS_PRESET), [])

    response = templates.TemplateResponse(request=request, name="index.html", context={
        "agent_default_label": agent_default_label,
        "google_for_everyone": google_for_everyone,
        "limits": cfg.get_limits_config(),
        "models": models,
        "model_families": model_families,
        "max_run_families": cfg.MAX_RUN_FAMILIES,
        "max_attachments": MAX_ATTACHMENTS,
        "compare_file_bytes": MAX_ATTACHMENT_TOTAL_BYTES,
        "default_families": default_families,
        "default_models": cfg.FREE_DEFAULT_MODEL_BY_PROVIDER,
        "pro_default_models": cfg.FREE_DEFAULT_MODEL_BY_PROVIDER,
        "consensus_default_models": cfg.DEFAULT_MODEL_BY_PROVIDER,
        "consensus_models": consensus_models,
        "consensus_presets": consensus_presets,
        "default_consensus_preset": cfg.APP_DEFAULT_CONSENSUS_PRESET,
        "model_labels": model_labels,
        "model_badges": model_badges,
        # Drei Beispielfragen pro Seitenaufruf (die Seite wird nie gecacht).
        "starters": starter_questions.pick_curated(language=getattr(request.state, "language", "en")),
        # In der Fusszeile steht der Commit, der gerade laeuft. Leer =
        # unbekannt: dann zeigt das Template gar nichts an.
        "app_commit": get_commit_short(),
        "repo_url": REPO_URL,
        # Settings › Memory names the read-only MCP server of this site to
        # the user's other AI tools (memory-connections.js).
        "site_url": SITE_URL,
        "apple_sign_in": apple_sign_in.offered(),
        **firebase_config
    })
    response.headers["X-Robots-Tag"] = "noindex, follow"
    # HTML embeds content-hashed asset names. Reusing it across deployments
    # can reference bundles that are no longer part of the active release.
    response.headers["Cache-Control"] = "private, no-store"
    return response


@router.get("/api/build", include_in_schema=False)
@limiter.limit("60/minute")
def live_build(request: Request):
    """The build this server runs. An open app window (an installed app, a tab
    left open for days) compares it with its own and reloads itself while
    idle (static/js/app-update.js). Reads no database."""
    build = get_commit_short()
    payload = {"build": build}
    visiting = request.headers.get("X-Consens-Build")
    if visiting and build and visiting != build:
        assets = frontend_assets()
        if assets.built:
            payload["assets"] = [assets.style, *(script.src for script in assets.scripts)]
    return JSONResponse(payload, headers={"Cache-Control": "no-store", connect_handover.HEADER: connect_handover.INSTANCE})

@router.get("/admin", response_class=HTMLResponse)
def admin_page(request: Request):
    firebase_config = {
        "firebase_api_key": os.environ.get("FIREBASE_API_KEY"),
        "firebase_auth_domain": os.environ.get("FIREBASE_AUTH_DOMAIN"),
        "firebase_project_id": os.environ.get("FIREBASE_PROJECT_ID"),
        "firebase_storage_bucket": os.environ.get("FIREBASE_STORAGE_BUCKET"),
        "firebase_messaging_sender_id": os.environ.get("FIREBASE_MESSAGING_SENDER_ID"),
        "firebase_app_id": os.environ.get("FIREBASE_APP_ID")
    }
    language = request_language(request)
    return templates.TemplateResponse(request=request, name="admin.html", context={
        **firebase_config, "connect_text": lambda text: i18n.t(text, language)
    })

@router.get("/admin/benchmark", response_class=HTMLResponse)
def admin_benchmark_page(request: Request):
    firebase_config = {
        "firebase_api_key": os.environ.get("FIREBASE_API_KEY"),
        "firebase_auth_domain": os.environ.get("FIREBASE_AUTH_DOMAIN"),
        "firebase_project_id": os.environ.get("FIREBASE_PROJECT_ID"),
        "firebase_storage_bucket": os.environ.get("FIREBASE_STORAGE_BUCKET"),
        "firebase_messaging_sender_id": os.environ.get("FIREBASE_MESSAGING_SENDER_ID"),
        "firebase_app_id": os.environ.get("FIREBASE_APP_ID")
    }
    return templates.TemplateResponse(request=request, name="admin_benchmark.html", context={
        **firebase_config
    })


@router.get("/admin/topics")
def admin_topics_page():
    return RedirectResponse("/admin#topics", status_code=308)

@router.post("/feedback")
@limiter.limit("3/minute")
def submit_feedback(request: Request, payload: FeedbackRequest):
    data = payload.model_dump()
    message = data.get("message")
    email = data.get("email")
    id_token = extract_id_token(request, data)
    
    if not id_token:
        raise HTTPException(status_code=401, detail="Authentication required")

    try:
        uid = verify_user_token(id_token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception as e:
        raise HTTPException(status_code=401, detail="Authentication failed")
    
    now = datetime.now(timezone.utc)

    # Datenminimierung: keine IP-Adresse speichern, Spam-Schutz läuft über
    # Rate-Limit und das 30-Sekunden-Fenster pro UID.
    feedback_data = {
        "message": message,
        "email": email,
        "uid": uid,
        "timestamp": now
    }

    try:
        persistence_guard.create_feedback(
            uid=uid, feedback=feedback_data, db=db_firestore, now=now
        )
    except persistence_guard.PersistenceLimitError as exc:
        # Its own code and wait, like every throttle.
        raise HTTPException(
            status_code=429, detail={"error": exc.message, "code": exc.code},
            headers={"Retry-After": str(exc.retry_after)} if exc.retry_after else None,
        ) from None
    except Exception as e:
        raise HTTPException(status_code=500, detail="Error when saving the feedback.")
    
    return {"status": "success", "message": "Feedback has been successfully submitted."}

def is_valid(key):
    return key is not None and len(key) > 10

@router.post("/check_keys")
@limiter.limit("3/minute")
def check_keys(request: Request, data: dict = Body(...)):
    id_token = extract_id_token(request, data)
    if not id_token:
        raise HTTPException(status_code=401, detail="Please log in to test and use your own API keys.")
    try:
        verify_user_token(id_token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed")

    openrouter_key = str(data.get("openrouter_key") or "").strip()
    if not is_valid(openrouter_key):
        raise HTTPException(status_code=400, detail="Enter an OpenRouter API key to test.")
    try:
        response = requests.get(
            f"{OPENROUTER_BASE_URL}/key",
            headers=openrouter_headers(openrouter_key),
            timeout=provider_http_timeout(PROVIDER_KEY_CHECK_TIMEOUT_SECONDS),
        )
        with managed_provider_resource(response):
            valid = response.status_code == 200
        return {"results": {"OpenRouter": "valid" if valid else "invalid"}}
    except Exception as exc:
        logging.warning("OpenRouter key check failed category=%s", safe_exception(exc))
        return {"results": {"OpenRouter": "invalid"}}
