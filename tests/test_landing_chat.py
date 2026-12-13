"""A single localized landing movie with chapter cues for both device formats."""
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


def test_four_chapters_share_one_player_between_intro_and_models():
    assert LANDING.count("<h1") == 1
    assert LANDING.index('id="product"') < LANDING.index('id="demo-video"') < LANDING.index('id="models"')
    assert LANDING.count("<video ") == LANDING.count('class="lc-device"') == 1
    assert re.findall(r'data-desktop="([\d.]+)" data-phone="([\d.]+)" aria-controls="demo-video"', LANDING) == [
        ("0", "0"), ("33.5", "31.5"), ("46", "44"), ("65", "59")]
    assert LANDING.count('class="lc-caption"') == 4
    assert "data-reveal" not in LANDING
    assert '<details class="lc-credits">' in LANDING
    assert "simulated replies and sample data" in LANDING


def test_each_localized_film_has_a_matching_poster_and_can_stream():
    for name, size, budget in [("demo", (1952, 1220), 15_000_000), ("demo-phone", (780, 1504), 7_000_000)]:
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


def test_the_hero_prioritizes_the_galaxy_and_opens_the_real_composer(home):
    page = home.get("/").text
    intro = page.split('id="product"', 1)[1].split("</header>", 1)[0]
    assert 'src="/static/brand/stardust.webp' in intro and 'fetchpriority="high"' in intro
    assert 'href="/app?focus=1"' in intro and 'href="#harness"' in intro
    assert 'href="/app?demo=1"' in page and 'href="/s/example"' in page
    assert 'class="lc-dock"' not in page
    assert "watch-card.css" not in STYLES and "send-glow.css" not in STYLES
    for image in ("brand/stardust.webp", "brand/horizon.webp"):
        asset = ROOT / "static" / image
        assert asset.stat().st_size < 250_000
        with Image.open(asset) as picture:
            assert f'width="{picture.width}" height="{picture.height}"' in page


def test_all_model_families_are_visible_without_a_preset_or_a_sales_offer(home):
    page = home.get("/").text
    section = page.split('id="models"', 1)[1].split("</section>", 1)[0]
    assert "<details" not in section and "<input" not in section
    assert section.count("<li>") == len(cfg.PROVIDERS)
    for provider in cfg.PROVIDERS.values():
        assert provider.icon_url in section and provider.title in section
    assert "Some models require Pro" in section and "no subscription to buy yet" in section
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
        assert "Ein Abo gibt es noch nicht." in page
        assert 'href="/de/#harness"' in page


@pytest.mark.parametrize("prefix", ["", "/de"])
def test_only_the_imprint_publishes_the_operator_name(home, prefix):
    imprint = home.get(f"{prefix}/imprint").text
    provider = imprint.split('id="provider"', 1)[1].split("</section>", 1)[0]
    name = provider.split("<strong>", 1)[1].split("</strong>", 1)[0].strip()
    assert name
    assert name.encode() not in i18n.client_bundle("de").body
    for path in ("/", "/about", "/privacy", "/terms", "/ai-model-comparison", "/benchmark", "/consensus-engine"):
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
    for text in ("Frage stellen", "Demo ansehen", "Prüfen", "Quellen", "Daten", "Video abspielen",
                 "Video pausieren", "Eine Watch prüft", "Korrektur im Film ansehen", "Modellübersicht",
                 "Ein Abo gibt es noch nicht.", "Beispielchat starten", "Eine laufende Watch ansehen"):
        assert text in page, text
    assert 'href="/de/#watch"' in page and 'href="/de/ai-model-comparison"' in page
    assert 'data-phone="/static/landing/films/de/demo-phone.mp4' in page


def test_the_correction_names_both_original_sources_and_links_back_to_the_film():
    example = LANDING.split('id="example-title"', 1)[1].split("</section>", 1)[0]
    assert "<details" not in example and 'href="#sources"' in example
    assert example.count('class="lc-review"') == 2
    assert 'href="https://blogs.esa.int/' in example and 'href="https://science.nasa.gov/' in example
    assert "243 Earth days" in example and "117 Earth days" in example
