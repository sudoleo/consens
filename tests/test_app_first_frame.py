"""What /app's HTML carries for its first frame.

The browser behaviour is measured in tests/e2e/test_first_frame.py and
tests/js/first-frame.test.mjs; this checks the markup contract they rely on.
"""
import os
import re
from pathlib import Path

os.environ.setdefault("UNIT_TEST_MODE", "1")

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def test_no_form_of_the_app_puts_its_fields_into_the_address():
    """The login form once had no method; sent before its script took
    it over, it went out as a GET and put an address and a password into the
    address bar, the history and Render's access log. Every form of the app
    shell posts to /app, which only loads the app again."""
    import main
    from fastapi.testclient import TestClient
    html = read("templates/index.html")
    forms = re.findall(r"<form\b[^>]*>", html)
    assert forms and all('method="post"' in form and 'action="/app"' in form for form in forms), forms
    response = TestClient(main.app).post("/app", data={"email": "a@example.com", "password": "secret"},
                                         follow_redirects=False)
    assert response.status_code == 303 and response.headers["location"] == "/app"
    assert "secret" not in response.text


def test_no_form_of_any_page_puts_a_named_field_into_the_address():
    """The same on the public pages: a form a script takes over (Topic and
    Watch follow forms) names none of its fields, so a submit before the
    deferred script runs sends an empty GET instead of ?email=... into the
    address bar and the access logs. Only the Model Pulse filters are a GET
    form by design: they carry no personal data."""
    for path in sorted((ROOT / "templates").rglob("*.html")):
        html = path.read_text(encoding="utf-8")
        for form in re.finditer(r"(<form\b[^>]*>)(.*?)</form>", html, re.S):
            tag, body = form.groups()
            if 'method="post"' in tag or 'id="modelPulseFilters"' in tag:
                continue
            named = re.findall(r'<(?:input|textarea|select)\b[^>]*\bname="([^"]+)"', body)
            assert not named, (path.name, tag, named)


def test_the_composer_decides_demo_and_send_in_the_template():
    html = read("templates/index.html")
    actions = html[html.index('<div class="input-actions-container">'):html.index('id="composerModeBar"')]
    # The demo offer is part of the page (hidden until app-bootstrap.js shows
    # it), before Send; an empty field's Send starts disabled.
    assert actions.index('class="demo-chip demo-action send-glow"') < actions.index('id="sendButton"')
    send = re.search(r'<button id="sendButton"[^>]*>', actions).group(0)
    assert " disabled" in send and 'aria-disabled="true"' in send
    # The words the app keeps: one name for the thing.
    assert "<span>New chat</span>" in html and "New comparison" not in html.split("<body", 1)[1].split("</nav>", 1)[0]
    assert 'data-agent-default-label="{{ agent_default_label | e }}"' in html


def test_the_app_names_the_default_chat_model_without_the_catalog(monkeypatch):
    from app.api.routers import pages
    from app.services.llm import agent_client
    monkeypatch.setattr(agent_client, "agent_model_label", lambda: "Claude Sonnet 5.5")
    source = read("app/api/routers/pages.py")
    route = source[source.index('@router.get("/app"'):source.index("response.headers", source.index('@router.get("/app"'))]
    assert '"agent_default_label": agent_default_label' in route
    assert "agent_model_label()" in route
    assert pages is not None


def test_a_guest_gets_the_google_entries_every_account_has(monkeypatch):
    """A guest's composer is Agent's; the page says which
    Google entries every account has (app-bootstrap.js GOOGLE_FOR_EVERYONE)."""
    from fastapi.testclient import TestClient
    import main
    from app.services import google_connections
    monkeypatch.setattr(google_connections, "entries_for_everyone", lambda: {"gmail": True, "drive": False})
    html = TestClient(main.app).get("/app").text
    assert 'data-google-for-everyone="{&#34;drive&#34;: false, &#34;gmail&#34;: true}"' in html
    monkeypatch.setattr(google_connections, "entries_for_everyone", lambda: (_ for _ in ()).throw(RuntimeError("no config")))
    assert 'data-google-for-everyone="{&#34;drive&#34;: false, &#34;gmail&#34;: false}"' in TestClient(main.app).get("/app").text


def test_pro_starts_a_family_on_the_default_the_admin_set(monkeypatch):
    """The code's base model can be one the admin lists no longer offer
    (Claude Haiku 4.5 after the lists moved on); Pro then started on an
    option that was not there."""
    import html as html_lib
    import json
    from fastapi.testclient import TestClient
    import main
    from app.core import config as cfg
    monkeypatch.setitem(cfg.FREE_DEFAULT_MODEL_BY_PROVIDER, "anthropic", "claude-haiku-5.5")
    page = TestClient(main.app).get("/app").text

    def models(attribute):
        return json.loads(html_lib.unescape(re.search(rf'{attribute}="([^"]*)"', page).group(1)))

    assert models("data-pro-models") == models("data-free-models")
    assert models("data-pro-models")["anthropic"] == "claude-haiku-5.5"


def test_the_mail_strip_follows_the_composer():
    html = read("templates/index.html")
    # After the composer in the DOM: on the start screen it stands under the
    # field and never pushes it; in the thread order: 0 brings it up.
    assert html.index('class="input-section"') < html.index('id="verifyBanner"') < html.index('class="consensus-section"')
    css = read("static/css/shell.css")
    assert "body:not(.is-hero) #verifyBanner {\n  order: 0;" in css
    assert "body.is-hero #verifyBanner {\n  transform: translateY(var(--hero-shift, 0px));" in css


def test_firebase_is_warmed_and_katex_waits_for_a_formula():
    html = read("templates/index.html")
    head = html[:html.index("</head>")]
    firebase = read("static/firebase.js")
    imported = set(re.findall(r'from "(https://www\.gstatic\.com/firebasejs/[^"]+)"', firebase))
    assert imported
    assert '<link rel="preconnect" href="https://www.gstatic.com" crossorigin>' in head
    for url in imported:
        assert re.search(rf'<link rel="modulepreload"[^>]+href="{re.escape(url)}">', head)
    # No KaTeX on every start: math-render.js loads it for the first formula.
    assert "katex.min.js') }}\"></script>" not in head
    assert 'rel="stylesheet" href="{{ asset_url(\'/static/vendor/katex' not in head
    assert '<meta name="katex-assets"' in head
    for name in ("katex.min.css", "katex.min.js", "contrib/auto-render.min.js"):
        assert f"/static/vendor/katex/0.19.0/dist/{name}') }}}}\"" in head


def test_warming_compiles_the_shell_without_rendering_a_visitors_page(monkeypatch):
    from app.api.routers import pages

    names = []
    monkeypatch.setattr(pages.templates.env, "get_template", names.append)
    pages.warm_templates()
    assert names == ["index.html", "landing.html"]


def test_the_first_frame_has_priority_over_the_deferred_scripts(monkeypatch):
    from fastapi.testclient import TestClient
    import main

    monkeypatch.delenv("FRONTEND_DEV", raising=False)
    html = TestClient(main.app).get("/app", headers={"Accept-Language": "de"}).text
    head = html.split("</head>")[0]
    scripts = re.findall(r'<script\b[^>]+\bsrc="[^"]+"[^>]*>', head)
    assert len(scripts) <= 10
    deferred = [tag for tag in scripts if " defer" in tag or 'type="module"' in tag]
    assert len(deferred) == 6
    assert all('fetchpriority="low"' in tag for tag in deferred)
    assert 'fetchpriority="high"' in next(tag for tag in re.findall(r"<link\b[^>]+>", head)
                                          if 'rel="stylesheet"' in tag)


def test_private_watch_link_prioritizes_sign_in_without_promoting_the_app(monkeypatch):
    from fastapi.testclient import TestClient
    import main

    monkeypatch.delenv("FRONTEND_DEV", raising=False)
    client = TestClient(main.app)
    for url, priority in (("/app?next=/s/private", "high"), ("/app?next=/other", "low")):
        head = client.get(url).text.split("</head>")[0]
        preloads = re.findall(r'<link rel="modulepreload"[^>]+>', head)
        assert len(preloads) == 2
        scripts = re.findall(r'<script\b[^>]+src="[^"]+"[^>]*>', head)
        sign_in = [tag for tag in scripts if any(part in tag for part in (
            "/dist/auth.", "/dist/firebase.", "/vendor/marked/", "/vendor/dompurify/"))]
        assert len(sign_in) == 4
        assert all(f'fetchpriority="{priority}"' in tag for tag in preloads + sign_in)
        assert 'fetchpriority="low"' in next(tag for tag in scripts if "/dist/app." in tag)
