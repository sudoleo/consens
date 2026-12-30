from pathlib import Path

import pytest
from jinja2 import Environment, FileSystemLoader


ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "templates"
PARTIAL = "partials/analytics.html"

# Seiten mit Tracking. Alles andere unter templates/ darf das Script nicht
# selbst einbinden — sonst wandert die Website-ID wieder in die Kopien zurueck.
TRACKED = (
    "index.html",
    "landing.html",
    "about.html",
    "help_connect.html",
    "ai-model-comparison.html",
    "consensus-engine.html",
    "benchmark.html",
    "model-pulse.html",
    "privacy.html",
    "terms.html",
    "imprint.html",
    "support.html",
    "questions.html",
    "share.html",
    "topics.html",
    "topic.html",
)


def test_tracked_pages_include_the_shared_partial():
    for name in TRACKED:
        template = (TEMPLATES / name).read_text(encoding="utf-8")
        assert '{%% include "%s" %%}' % PARTIAL in template, name


def test_website_id_lives_only_in_the_partial():
    for path in TEMPLATES.rglob("*.html"):
        if path == TEMPLATES / PARTIAL:
            continue
        assert "cloud.umami.is" not in path.read_text(encoding="utf-8"), path.name


def test_admin_pages_are_not_tracked():
    # Admin-Traffic ist zu 100 % Eigen-Traffic und verzerrt die Zahlen.
    for name in ("admin.html", "admin_benchmark.html"):
        template = (TEMPLATES / name).read_text(encoding="utf-8")
        assert PARTIAL not in template, name


def test_partial_restricts_tracking_to_the_live_domain():
    # Ohne data-domains zaehlt jeder lokale Klick (uvicorn auf localhost,
    # Preview-Ports, Playwright ohne Route-Block) in die echten Zahlen.
    partial = (TEMPLATES / PARTIAL).read_text(encoding="utf-8")
    script_tag = next(
        line for line in partial.splitlines() if "cloud.umami.is/script.js" in line
    )

    assert 'data-domains="consens.io,www.consens.io"' in script_tag


def test_partial_ships_the_self_exclusion_switch():
    partial = (TEMPLATES / PARTIAL).read_text(encoding="utf-8")
    opt_out = (ROOT / "static" / "js" / "analytics-opt-out.js").read_text(
        encoding="utf-8"
    )

    # Umami prueft localStorage['umami.disabled'] vor jedem Send; ?notrack=1
    # setzt den Schluessel auch auf Geraeten ohne Konsole, ?notrack=0 loescht ihn.
    assert 'localStorage.setItem("umami.disabled", "1")' in opt_out
    assert 'localStorage.removeItem("umami.disabled")' in opt_out
    assert partial.index("analytics-opt-out.js") < partial.index("cloud.umami.is"), (
        "Das Opt-out muss vor dem Tracker laufen, sonst geht der erste Pageview raus."
    )


@pytest.mark.parametrize("in_app", [True, False])
def test_only_the_app_starts_without_waiting_for_the_tracker(in_app):
    """/app starts on DOMContentLoaded, which waits for every deferred
    script: a slow cloud.umami.is held the whole app back. The opt-out runs
    first either way: while the page is parsed, or deferred in order."""
    environment = Environment(loader=FileSystemLoader(TEMPLATES), autoescape=True)
    html = environment.get_template(PARTIAL).render(
        asset_url=lambda path: path, content_hashed_app_assets=in_app
    )
    opt_out, tracker = [line for line in html.splitlines() if line.startswith("<script")]

    assert 'src="/static/js/analytics-opt-out.js"' in opt_out
    assert opt_out.startswith("<script src=" if in_app else "<script defer src=")
    assert tracker.startswith(
        ("<script async src=" if in_app else "<script defer src=") + '"https://cloud.umami.is/script.js"'
    )


def test_partial_routes_every_send_through_the_before_send_guard():
    # Bot filter and campaign tags live in consensioBeforeSend (docs/analytics.md).
    partial = (TEMPLATES / PARTIAL).read_text(encoding="utf-8")
    script_tag = next(
        line for line in partial.splitlines() if "cloud.umami.is/script.js" in line
    )
    opt_out = (ROOT / "static" / "js" / "analytics-opt-out.js").read_text(
        encoding="utf-8"
    )

    assert 'data-before-send="consensioBeforeSend"' in script_tag
    assert 'data-exclude-search="true"' in script_tag
    assert "window.consensioBeforeSend" in opt_out
