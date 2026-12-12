"""A single localized landing movie with chapter cues for both device formats."""
import re
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
LANDING = (ROOT / "templates" / "landing.html").read_text(encoding="utf-8")
STYLES = (ROOT / "static" / "css" / "landing-chat.css").read_text(encoding="utf-8")
SCRIPT = (ROOT / "static" / "js" / "landing-chat.js").read_text(encoding="utf-8")
FILMS = ROOT / "static" / "landing" / "films"

def test_three_chapters_share_one_player_between_intro_and_models():
    assert LANDING.count("<h1") == 1
    assert LANDING.index('id="product"') < LANDING.index('id="demo-video"') < LANDING.index('id="models"')
    assert LANDING.count("<video ") == LANDING.count('class="lc-device"') == 1
    assert re.findall(r'data-desktop="(\d+)" data-phone="(\d+)" aria-controls="demo-video"', LANDING) == [
        ("0", "0"), ("46", "44"), ("65", "59")]
    assert LANDING.count('class="lc-caption"') == 3
    assert "data-reveal" not in LANDING
    assert LANDING.count("https://commons.wikimedia.org/wiki/File:") == 3
    assert "https://creativecommons.org/licenses/by-sa/4.0/" in LANDING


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


def test_the_docked_field_is_the_one_way_into_the_app():
    # The bar's own button comes from the shared partial.
    assert LANDING.count('href="/app') == 1
    assert '<a id="landingField" class="lp-composer lc-composer" href="/app?focus=1"' in LANDING
    assert LANDING.index('class="lc-dock"') > LANDING.index("lc-beat--end")
    assert ".lc-dock {\n  position: sticky;\n  bottom: 0;" in STYLES
    # With the mark set the app does not send the visitor back here.
    assert '["landingField", "navCtaButton"]' in SCRIPT and '"skipLandingRedirect", "1"' in SCRIPT


def test_the_docked_field_is_one_row_until_it_rests():
    # One row is what the style sheet draws by itself; the two rows stand
    # under the class the script sets once the dock rests.
    assert ".lc-composer .lp-composer-row { display: contents; }" in STYLES
    assert ".lc-dock.is-end .lc-composer { flex-wrap: wrap;" in STYLES
    # The mark that says the dock rests stands right under it.
    assert '</a>\n    </div>\n    <span class="lc-dock-rest" aria-hidden="true"></span>' in LANDING
    # The room the two rows take is kept above the one-row field and lets
    # clicks through to the thread.
    assert "padding: calc(10px + var(--lc-rise, 0px)) 0 max(16px, env(safe-area-inset-bottom));" in STYLES
    assert "pointer-events: none;" in STYLES.split(".lc-dock {", 1)[1].split("}", 1)[0]
