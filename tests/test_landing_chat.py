"""The home page: its film, its real pictures of the app and the standalone ride."""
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
PICTURES = ROOT / "static" / "landing" / "app"


@pytest.fixture
def home(monkeypatch):
    app = FastAPI()
    app.include_router(pages.router)
    app.add_middleware(I18nMiddleware)
    monkeypatch.setattr(pages, "landing_live_watch", lambda: "/s/example")
    return TestClient(app)


def test_three_steps_share_the_only_player_before_the_examples():
    assert LANDING.count("<h1") == 1
    assert LANDING.index('id="product"') < LANDING.index('id="demo-video"') < LANDING.index('id="websites"') < LANDING.index('id="models"')
    assert LANDING.count('id="demo-video"') == LANDING.count('class="lc-device"') == LANDING.count("<video ") == 1
    # The steps are the places in the film where each one begins.
    assert re.findall(r'data-chapter="(\w+)" data-at="([\d.]+)" aria-controls="demo-video" disabled', LANDING) == [
        ("harness", "0"), ("notes", "6.7"), ("refinement", "11.7")]
    assert '<details class="lc-credits">' in LANDING
    assert "sample account. Questions and answers are re-enacted" in LANDING


def test_every_address_of_an_older_home_page_still_leads_somewhere(home):
    page = home.get("/").text
    for name in ("product", "harness", "notes", "refinement", "picture", "pictures", "follow-up", "websites", "workspace", "watch", "more", "models"):
        assert page.count(f'id="{name}"') == 1, name


def test_each_picture_of_the_app_exists_in_both_languages_and_colours(home, switches):
    """A picture is the real app, so it has the page's language and colours, and it is sharp."""
    switches("all", "all")
    for prefix, lang in (("", "en"), ("/de", "de")):
        page = home.get(prefix + "/").text
        shown = set(re.findall(rf"/static/landing/app/{lang}/([\w-]+\.webp)", page))
        assert shown == {file.name for file in (PICTURES / lang).iterdir()}
        assert f"/landing/app/{'de' if lang == 'en' else 'en'}/" not in page
        assert sum(name.endswith("-dark.webp") for name in shown) == sum(name.endswith("-light.webp") for name in shown)
        for block in re.findall(r'<picture class="lc-shot" data-shot>(.*?)</picture>', page, re.S):
            source, width, height = re.search(r'<img src="/([^"?]+)[^"]*" width="(\d+)" height="(\d+)"', block).groups()
            with Image.open(ROOT / source) as image:
                assert image.width >= 2 * int(width) and abs(image.width / image.height - int(width) / int(height)) < .01, source
            assert (ROOT / source).stat().st_size < 150_000


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_the_phone_around_the_film_is_open_exactly_where_the_film_plays(theme):
    css = (ROOT / "static/css/landing-chat.css").read_text(encoding="utf-8")
    left, top, width, height = (float(value) / 100 for value in re.search(
        r"left: ([\d.]+)%; top: ([\d.]+)%; width: ([\d.]+)%; height: ([\d.]+)%", css).groups())
    with Image.open(ROOT / f"static/landing/devices/phone-{theme}.webp") as phone:
        assert f"aspect-ratio: {phone.width} / {phone.height}" in css
        open_part = phone.getchannel("A").point(lambda value: 255 if value < 128 else 0)
        # The film has the shape of its own pictures there.
        assert abs(phone.width * width / (phone.height * height) - 1080 / 2140) < .005
        x, y = phone.width * left, phone.height * top
        inside = open_part.crop((round(x) + 2, round(y) + 8, round(x + phone.width * width) - 2, round(y + phone.height * height * .8)))
        assert inside.getextrema() == (255, 255)
        for spot in ((x - 4, phone.height / 2), (x + phone.width * width + 4, phone.height / 2),
                     (phone.width / 2, y), (phone.width / 2, y + phone.height * height + 4)):
            assert open_part.getpixel(tuple(map(round, spot))) == 0


def test_the_words_of_a_picture_are_translated(home):
    """The img sits inside a picture element, which the translation once passed over."""
    assert 'alt="In consens ist die Antwort' in home.get("/de/").text


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_each_localized_film_has_a_matching_poster_and_can_stream(theme):
    for kind, size, budget in [("demo", (2400, 1500), 7_000_000), ("demo-tall", (1080, 2140), 2_500_000)]:
        name = f"{kind}-{theme}"
        for lang in ("de", "en"):
            poster = FILMS / lang / f"{name}.webp"
            video = FILMS / lang / f"{name}.mp4"
            assert poster.stat().st_size < 60_000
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
    assert LANDING.index("<picture data-shot>") < LANDING.index("<video ") and 'loading="lazy"' in LANDING
    assert 'class="lp-link lc-fallback" href="{{ asset_url(base' in LANDING
    assert 'playsinline muted loop preload="none"' in LANDING


def test_the_footer_sends_nobody_from_a_german_page_to_english_content(home):
    for prefix, offered in (("", True), ("/de", False)):
        footer = home.get(prefix + "/").text.split('class="site-footer"', 1)[1]
        for path in ("/topics", "/questions"):
            assert (f'href="{path}"' in footer) is offered, (prefix, path)
        assert f'href="{prefix}/ai-model-comparison"' in footer


def test_the_hero_proves_its_claim_and_opens_the_real_composer(home):
    page = home.get("/").text
    intro = page.split('id="product"', 1)[1].split("</header>", 1)[0]
    # The first picture waits for nothing; every other one waits until it is near.
    assert 'fetchpriority="high"' in intro and "loading=" not in intro
    assert page.count('fetchpriority="high"') == 1
    assert "Free, with a daily allowance." in intro and "re-enacted" in intro
    assert 'href="/app?focus=1"' in intro and 'href="#harness"' in intro
    assert 'href="/app?demo=1"' in page and 'href="/s/example"' in page


def test_all_model_families_are_visible_without_a_preset_or_a_sales_offer(home):
    page = home.get("/").text
    section = page.split('id="models"', 1)[1].split("</section>", 1)[0]
    assert "<details" not in section and "<input" not in section
    assert section.count("<li>") == len(cfg.PROVIDERS)
    for provider in cfg.PROVIDERS.values():
        assert provider.icon_url in section and provider.title in section
    assert "The strongest models need Pro" in section and "selected accounts" in section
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
    for text in ("Frage stellen", "Film ansehen", "Der Einwand", "Die Korrektur", "Video abspielen",
                 "Video pausieren", "Alles durchgerechnet.", "Beispielseite öffnen", "Modellübersicht",
                 "Die stärksten Modelle brauchen Pro", "Demo ausprobieren", "Eine laufende Watch ansehen"):
        assert text in page
    assert 'href="/de/#websites"' in page and 'href="/de/ai-model-comparison"' in page
    assert 'data-dark="/static/landing/films/de/demo-dark.mp4' in page
    assert 'data-tall-dark="/static/landing/films/de/demo-tall-dark.mp4' in page


@pytest.mark.parametrize("prefix,route", [("", "Pass loop"), ("/de", "Passrunde")])
def test_localized_examples_and_sample_site(home, prefix, route):
    html = home.get(prefix + "/").text
    assert f'href="{prefix}/demo/sunday-ride"' in html
    assert "bormio.eu/" in html and "Stilfser_Joch_7886.jpg" in html and "licenses/by/3.0/" in html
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


@pytest.mark.parametrize("prefix,app,line", [
    ("", "On a Mac you download the app. On Windows and Linux you paste one line once. You keep working in your browser.", "you copy and paste one line"),
    ("/de", "Auf dem Mac lädst du die App. Unter Windows und Linux fügst du einmal eine Zeile ein. Du arbeitest weiter im Browser.", "Dafür kopierst du eine Zeile und fügst sie ein")])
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
    assert 'id="own-plan"' not in page and "#connect" not in page


@pytest.mark.parametrize("prefix,on_click", [("", "With one click, other AIs check an answer."),
                                             ("/de", "Auf Klick prüfen andere KIs eine Antwort.")])
@pytest.mark.parametrize("chatgpt,claude,plans", [("all", "all", {"Claude", "ChatGPT"}), ("all", "off", {"ChatGPT"}), ("off", "all", {"Claude"})])
def test_the_own_plan_names_the_open_ones_and_promises_a_check_on_a_click(home, switches, prefix, on_click, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    page = home.get(prefix + "/").text
    section = page.split('id="own-plan"', 1)[1].split("</section>", 1)[0]
    assert page.index('id="demo-video"') < page.index('id="own-plan"') < page.index('id="websites"')
    target = "/app?lang=de#connect" if prefix else "/app#connect"
    assert on_click in section and f'href="{target}"' in section
    words = re.sub(r'<div class="pl-stage">.*?</picture></div>\s*</div>\s*</div>', "", section, flags=re.S)
    assert {name for name in ("Claude", "ChatGPT") if name in words} == plans
    # Where Claude runs and who sees the sign-in stands beside the offer itself.
    assert ("Claude Code" in words and "Anthropic" in words) is ("Claude" in plans)
    # The pictures show a ChatGPT plan: without one there are none, and nowhere Anthropic's logo.
    assert ("/plan-" in section) is ("ChatGPT" in plans)
    assert cfg.PROVIDERS["anthropic"].icon_url not in section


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
