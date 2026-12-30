"""Localized film, interactive examples and the standalone ride."""
import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api.routers import pages
from app.core import config as cfg
from app.core import i18n
from app.core.i18n_middleware import I18nMiddleware

ROOT = Path(__file__).resolve().parents[1]
LANDING = (ROOT / "templates" / "landing.html").read_text(encoding="utf-8")
STYLES = (ROOT / "static" / "css" / "landing-chat.css").read_text(encoding="utf-8")
FILMS = ROOT / "static" / "landing" / "films"


@pytest.fixture
def home(monkeypatch):
    app = FastAPI()
    app.include_router(pages.router)
    app.add_middleware(I18nMiddleware)
    monkeypatch.setattr(pages, "landing_live_watch", lambda: "/s/example")
    return TestClient(app)


def test_five_chapters_share_the_only_player_before_the_examples():
    assert LANDING.count("<h1") == 1
    assert LANDING.index('id="product"') < LANDING.index('id="demo-video"') < LANDING.index('id="models"')
    assert LANDING.count('id="demo-video"') == LANDING.count('class="lc-device"') == 1
    assert re.findall(r'data-at="([\d.]+)" aria-controls="demo-video"', LANDING) == [
        "0", "11", "19", "26", "35.6"]
    assert LANDING.count('class="lc-caption"') == 5
    assert re.findall(r'class="ct-choice" data-example="(.*?)"', LANDING) == ["websites", "pictures", "workspace", "watch"]
    assert LANDING.count("<video ") == 1
    assert "Venus" not in LANDING
    assert '<details class="lc-credits">' in LANDING
    assert "sample account and simulated replies" in LANDING


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_each_localized_film_has_a_matching_poster_and_can_stream(theme):
    for kind, size, budget in [("demo", (1920, 1200), 15_000_000), ("demo-tall", (1080, 2348), 12_000_000)]:
        name = f"{kind}-{theme}"
        for lang in ("de", "en"):
            poster = FILMS / lang / f"{name}.webp"
            video = FILMS / lang / f"{name}.mp4"
            assert poster.stat().st_size < 200_000
            with Image.open(poster) as image:
                assert image.size == size
            assert video.stat().st_size < budget
            with video.open("rb") as stream:
                header = stream.read(256 * 1024)
            assert header[4:8] == b"ftyp"
            assert 0 < header.find(b"moov") < header.find(b"mdat")
        for ext in (".webp", ".mp4"):
            assert (FILMS / "de" / (name + ext)).read_bytes() != (FILMS / "en" / (name + ext)).read_bytes()


def test_no_script_keeps_the_poster_and_a_direct_link():
    assert '<picture>' in LANDING and 'loading="lazy"' in LANDING
    assert 'class="lp-link lc-fallback" href="{{ asset_url(base' in LANDING
    assert 'playsinline muted loop preload="none"' in LANDING


def test_the_hero_shows_the_model_group_and_opens_the_real_composer(home):
    page = home.get("/").text
    intro = page.split('id="product"', 1)[1].split("</header>", 1)[0]
    assert re.findall(r'<img src="([^"]+)"', intro) == [
        cfg.PROVIDERS[key].icon_url for key in ("openai", "anthropic", "deepseek")]
    assert "One chat, multiple AIs" in intro
    assert "brand/stardust.webp" not in page and "brand/horizon.webp" not in page
    assert "consens-silver" not in page
    assert 'href="/app?focus=1"' in intro and 'href="#harness"' in intro
    assert 'href="/app?demo=1"' in page and 'href="/s/example"' in page
    assert 'class="lc-dock"' not in page
    assert "watch-card.css" not in STYLES and "send-glow.css" not in STYLES


def test_all_model_families_are_visible_without_a_preset_or_a_sales_offer(home):
    page = home.get("/").text
    section = page.split('id="models"', 1)[1].split("</section>", 1)[0]
    assert "<details" not in section and "<input" not in section
    assert section.count("<li>") == len(cfg.PROVIDERS)
    for provider in cfg.PROVIDERS.values():
        assert provider.icon_url in section and provider.title in section
    assert "Some models require Pro" in section and "no consens subscription to buy yet" in section
    assert re.findall(r'href="([^"]+)"', section) == ["/ai-model-comparison"]


@pytest.mark.parametrize("path", ["/about", "/ai-model-comparison", "/de/about", "/de/ai-model-comparison"])
def test_guides_share_the_home_page_model_registry(home, path):
    page = home.get(path).text
    families = re.findall(r'<article class="model-card">(.*?)</article>', page, re.S)
    assert len(families) == len(cfg.PROVIDERS)
    for card, provider in zip(families, cfg.PROVIDERS.values(), strict=True):
        assert provider.icon_url in card and provider.title in card
        # The provider and family name carry no blanket capability or cost claims.
        assert card.count("<p") == 1 and 'class="provider"' in card
    assert "/i18n/" not in page
    if path == "/de/ai-model-comparison":
        assert "Ein Abo von consens gibt es noch nicht." in page
        assert 'href="/de/#harness"' in page


@pytest.mark.parametrize("prefix", ["", "/de"])
def test_only_the_imprint_publishes_the_operator_name(home, prefix):
    imprint = home.get(f"{prefix}/imprint").text
    provider = imprint.split('id="provider"', 1)[1].split("</section>", 1)[0]
    name = provider.split("<strong>", 1)[1].split("</strong>", 1)[0].strip()
    assert name
    assert name.encode() not in i18n.client_bundle("de").body
    for path in ("/", "/about", "/privacy", "/support", "/terms", "/ai-model-comparison", "/benchmark", "/consensus-engine"):
        response = home.get(prefix + path)
        assert response.status_code == 200
        assert name not in response.text, path
        if path in ("/about", "/privacy"):
            assert f'href="{prefix}/imprint#provider"' in response.text
            assert 'href="mailto:contact@consens.io"' in response.text


def test_german_home_is_complete_without_the_client_dictionary(home):
    response = home.get("/de/")
    assert response.status_code == 200 and response.headers["content-language"] == "de"
    page = response.text
    assert "/i18n/" not in page
    for text in ("Frage stellen", "Demo ansehen", "Prüfung", "Korrektur", "Video abspielen",
                 "Video pausieren", "Prüf den Preis", "Beispielseite öffnen", "Modellübersicht",
                 "Ein Abo von consens gibt es noch nicht.", "Beispielchat starten", "Eine laufende Watch ansehen"):
        assert text in page
    assert 'href="/de/#watch"' in page and 'href="/de/ai-model-comparison"' in page
    assert 'data-dark="/static/landing/films/de/demo-dark.mp4' in page
    assert 'data-tall-dark="/static/landing/films/de/demo-tall-dark.mp4' in page


@pytest.mark.parametrize("prefix,route", [("", "Pass loop"), ("/de", "Passrunde")])
def test_localized_examples_and_sample_site(home, prefix, route):
    html = home.get(prefix + "/").text
    assert html.count("<video ") == 1
    assert route in html
    assert html.count("data-photo=") == 3
    assert 'src="https://www.specialized.com/' not in html
    for colour in ("black", "grey", "teal"):
        assert f'data-photo="/static/landing/allez-{colour}.avif' in html
    assert f'href="{prefix}/demo/sunday-ride"' in html
    assert "bormio.eu/" in html and "Stilfser_Joch_7886.jpg" in html and "licenses/by/3.0/" in html
    for mood in ("evening", "day", "night"):
        assert f"/static/landing/south-tyrol-{'de' if prefix else 'en'}-{mood}.webp" in html
    assert ("specialized.com/de/de/" if prefix else "specialized.com/ie/en/") in html
    sample = home.get(prefix + "/demo/sunday-ride")
    assert sample.status_code == 200 and route in sample.text
    assert "/i18n/" not in sample.text
    assert 'name="robots" content="noindex"' in sample.text


@pytest.fixture
def switches(monkeypatch):
    def turn(main, chatgpt, claude="all"):
        for name, value in (("CONNECT_ACCESS", main), ("CONNECT_CHATGPT", chatgpt), ("CONNECT_CLAUDE", claude)):
            monkeypatch.setenv(name, value)
    for system in ("MAC", "MAC_INTEL", "WINDOWS"):
        monkeypatch.setenv(f"CONNECT_APP_{system}_URL", "https://downloads.example/consens" if system == "MAC" else "")
    return turn


@pytest.mark.parametrize("prefix,app,line", [("", "You install a small app", "you paste one line into the terminal"),
                                             ("/de", "installierst du einmal ein kleines Programm", "fügst du einmal eine Zeile ins Terminal")])
@pytest.mark.parametrize("claude,chatgpt", [("all", "all"), ("all", "off"), ("off", "all")])
@pytest.mark.parametrize("address,download", [("", False), ("http://downloads.example/consens", False), ("https://downloads.example/consens", True)])
def test_the_own_plan_says_how_a_computer_really_connects(home, switches, monkeypatch, prefix, app, line, claude, chatgpt, address, download):
    switches("all", chatgpt, claude)
    monkeypatch.setenv("CONNECT_APP_MAC_URL", address)
    section = home.get(prefix + "/").text.split('id="own-plan"', 1)[1].split("</section>", 1)[0]
    assert (app in section, line in section) == (download, not download)


@pytest.mark.parametrize("main,provider", [("", ""), ("admin", "all"), ("all", "admin"), ("all", "off"), ("off", "all"),
                                           ("testers", "all"), ("all", "testers")])
def test_the_own_plan_is_absent_until_it_is_open_to_everyone(home, switches, main, provider):
    switches(main, provider, provider)
    page = home.get("/").text
    assert 'id="own-plan"' not in page and "landing-plan.js" not in page and "#connect" not in page


@pytest.mark.parametrize("prefix,on_click,button", [
    ("", "With one click, other AIs check an answer.", "Have consens check this"),
    ("/de", "Auf Klick prüfen andere KIs eine Antwort.", "Von consens prüfen lassen")])
@pytest.mark.parametrize("chatgpt,claude,plans", [("all", "all", {"Claude", "ChatGPT"}), ("all", "off", {"ChatGPT"}), ("off", "all", {"Claude"})])
def test_the_own_plan_names_the_open_ones_and_promises_a_check_on_a_click(home, switches, prefix, on_click, button, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    page = home.get(prefix + "/").text
    section = page.split('id="own-plan"', 1)[1].split("</section>", 1)[0]
    assert page.index('id="demo-video"') < page.index('id="own-plan"') < page.index('id="websites"')
    target = "/app?lang=de#connect" if prefix else "/app#connect"
    assert on_click in section and button in section and f'href="{target}"' in section
    words, picture = section.split('class="pl-stage"', 1)
    assert {name for name in ("Claude", "ChatGPT") if name in words} == plans
    # Where Claude runs and who sees the sign-in stands beside the offer itself.
    assert ("Claude Code" in words and "Anthropic" in words) is ("Claude" in plans)
    # In the picture one answers and the other checks; Anthropic's logo is in neither place.
    assert "Claude" in picture and "ChatGPT" in picture
    assert cfg.PROVIDERS["anthropic"].icon_url not in section and cfg.PROVIDERS["openai"].icon_url in section


@pytest.mark.parametrize("intent", ["focus", "demo"])
def test_german_landing_keeps_the_language_for_the_question_and_sample_chat(home, intent):
    home.headers["accept-language"] = "en-US,en,de;q=0.5"
    page = home.get("/de/")
    assert "consens_lang" not in home.cookies
    assert f'href="/app?{intent}=1&amp;lang=de"' in page.text
    target = home.get(f"/app?{intent}=1&lang=de", follow_redirects=False)
    assert target.headers["location"] == f"/app?{intent}=1"
    assert home.cookies["consens_lang"] == "de"


@pytest.mark.parametrize("path", ["/about", "/privacy", "/terms", "/imprint", "/support", "/ai-model-comparison", "/benchmark", "/model-pulse", "/consensus-engine"])
def test_german_public_pages_keep_the_language_when_opening_the_app(home, path, monkeypatch):
    monkeypatch.setattr(pages, "_pulse_view", lambda params: pages.model_pulse.build_view([]))
    home.headers["accept-language"] = "en-US"
    page = home.get("/de" + path)
    assert page.status_code == 200 and "consens_lang" not in home.cookies
    links = re.findall(r'href="(/app[^"]*)"', page.text)
    assert links and all("?lang=de" in link for link in links)
