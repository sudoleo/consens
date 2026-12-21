"""The consens.io mark has one drawing; icons, templates and cards follow it.

``static/brand/mark.svg`` is that drawing. ``scripts/render_brand_assets.py``
draws every icon file from it, ``templates/partials/brand.html`` repeats its
path for inline use. These tests keep a copy from drifting, a colour from
creeping back in (the first favicon was navy) and a page from linking icons
of its own. The rules behind them are in ``docs/brand.md``.
"""
import json
import re
from pathlib import Path

from PIL import Image, ImageDraw

from app.core import seo_entity
from app.core.site import SITE_URL
from app.services import og_image
from scripts import render_brand_assets as brand

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "templates"
HEAD_ICONS = '{% include "partials/head_icons.html" %}'


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_every_icon_file_is_drawn_from_the_master():
    stale = [
        path.relative_to(ROOT).as_posix()
        for path, content in brand.rendered().items()
        if not brand.is_current(path, content)
    ]

    assert stale == [], "run scripts/render_brand_assets.py"


def test_the_inline_mark_is_the_master_drawing():
    inline = re.findall(r'<path d="([^"]+)"', read("templates/partials/brand.html"))

    assert inline == [brand.mark_path()]
    assert 'fill="currentColor"' in read("templates/partials/brand.html")


def test_no_icon_carries_a_colour():
    tinted = []
    for path, content in brand.rendered().items():
        if isinstance(content, str):
            assert set(re.findall(r"#[0-9a-f]{6}", content)) <= {"#0a0a0a", "#f5f5f5"}
            continue
        with Image.open(path) as image:
            red, green, blue = image.convert("RGB").split()
        if red.tobytes() != green.tobytes() or green.tobytes() != blue.tobytes():
            tinted.append(path.name)

    assert tinted == []


def test_the_launch_mark_is_the_cover_mark():
    # The launch screen hands over to the app's cover without a jump only if
    # both draw the mark at one size (docs/ios-app.md, "Der Start").
    cover = re.search(r"static let markWidth: CGFloat = (\d+)", read("ios/Consens/OfflineView.swift"))

    assert cover and int(cover.group(1)) == brand.IOS_LAUNCH_MARK_WIDTH
    for path in brand.IOS_LAUNCH_MARKS:
        assert f'width="{brand.IOS_LAUNCH_MARK_WIDTH}"' in path.read_text(encoding="utf-8")


def test_the_iphone_takes_its_colours_from_the_site():
    # Read here without the generator's parser, so a wrong parse in it
    # cannot agree with itself.
    css = read("static/css/variables.css")
    light = css[css.index(":root {"):css.index("\n}", css.index(":root {"))]
    dark = css[css.index(".dark-mode {"):css.index("\n}", css.index(".dark-mode {"))]

    def value(block, variable):
        return re.search(rf"^\s*{variable}: (#[0-9a-f]{{6}});", block, re.M).group(1)

    def components(colour):
        parts = colour["color"]["components"]
        return "#" + "".join(parts[channel][2:] for channel in ("red", "green", "blue")).lower()

    catalogs = {brand.IOS_ASSETS: brand.IOS_COLOURS, brand.WIDGET_ASSETS: brand.WIDGET_COLOURS}
    for catalog, colours in catalogs.items():
        found = {path.parent.stem for path in catalog.glob("*.colorset/Contents.json")}
        assert found == set(colours), catalog
        for name, variable in colours.items():
            plain, darkened = json.loads((catalog / f"{name}.colorset" / "Contents.json").read_text())["colors"]
            assert "appearances" not in plain and darkened["appearances"][0]["value"] == "dark", name
            assert (components(plain), components(darkened)) == (value(light, variable), value(dark, variable)), name
    assert brand.WIDGET_COLOURS["Ground"] == "--ground" and brand.WIDGET_COLOURS["Ink"] == "--ink"


def test_the_widget_uses_the_marks_and_colours_of_its_catalog():
    widget = ROOT / "ios" / "ConsensWidget"
    code = "\n".join(path.read_text(encoding="utf-8") for path in widget.rglob("*.swift"))
    # A colour literal would bypass the catalog and its dark value.
    assert not re.search(r"Color\((?:red|white|hue|\.sRGB|#)", code)
    assert not re.search(r"\.(?:blue|cyan|indigo|teal)\b", code)
    assert (brand.WIDGET_ASSETS / "Mark.imageset" / "mark.svg").read_text() == brand.template_svg(brand.mark_path())


def test_tiles_are_solid_squares():
    # iOS paints transparency black and a search result crops to a circle:
    # the tile carries its own ground and keeps the mark inside that circle.
    tiles = {ROOT / "static" / "brand" / name: side for name, side in brand.TILES.items()}
    tiles[brand.IOS_ICON[0]] = brand.IOS_ICON[1]
    for path, side in tiles.items():
        name = path.name
        with Image.open(path) as image:
            assert image.size == (side, side) and image.mode == "RGB", name
            corners = {image.getpixel(xy) for xy in ((0, 0), (side - 1, 0), (0, side - 1), (side - 1, side - 1))}
            assert corners == {brand.INK}, name
            light = image.convert("L").point(lambda value: 255 if value > 128 else 0)
            left, top, right, bottom = light.getbbox()
        radius = side / 2
        for x, y in ((left, top), (right, top), (left, bottom), (right, bottom)):
            assert ((x - radius) ** 2 + (y - radius) ** 2) ** 0.5 < radius, name


def test_the_maskable_tile_keeps_the_mark_inside_every_launcher_shape():
    # A launcher may cut the icon to any shape that holds the circle of 40 %
    # radius around its middle (the manifest's "maskable" safe zone).
    for name, side in brand.MASKABLE_TILES.items():
        with Image.open(ROOT / "static" / "brand" / name) as image:
            assert image.size == (side, side) and image.mode == "RGB", name
            light = image.convert("L").point(lambda value: 255 if value > 128 else 0)
            pixels = light.load()
            farthest = max(
                ((x - side / 2) ** 2 + (y - side / 2) ** 2) ** 0.5
                for y in range(side) for x in range(side) if pixels[x, y]
            )
        assert farthest < brand.MASKABLE_SAFE_RADIUS * side * 0.9, name


def test_every_page_takes_its_icons_from_one_partial():
    partial = read("templates/partials/head_icons.html")
    linked = re.findall(r"asset_url\('(/static/[^']+)'\)", partial)
    assert len(linked) == 3 and all((ROOT / path.lstrip("/")).is_file() for path in linked)

    offenders = []
    for path in sorted(TEMPLATES.rglob("*.html")):
        text = path.read_text(encoding="utf-8")
        name = path.relative_to(TEMPLATES).as_posix()
        own_links = re.search(r'<link rel="(?:icon|apple-touch-icon)"', text)
        if name == "partials/head_icons.html":
            continue
        if own_links or ("</head>" in text and "public_nav.html" in text and HEAD_ICONS not in text):
            offenders.append(name)

    assert offenders == []
    assert HEAD_ICONS in read("templates/index.html")


def test_the_mark_beside_the_wordmark_is_inline():
    # An <img> cannot take the colour of the word next to it; these places
    # used a white PNG that CSS inverted on light ground.
    for template in ("templates/partials/public_nav.html", "templates/index.html",
                     "templates/partials/product_result_mockup.html"):
        text = read(template)
        assert "brand_mark(" in text, template
        assert "favicon.png" not in text, template
    for sheet in ("static/css/public-nav.css", "static/css/auth-modal.css"):
        css = re.sub(r"/\*.*?\*/", "", read(sheet), flags=re.S)
        rules = re.findall(r"([^{}]*(?:app-favicon|auth-mark|brand-mark)[^{}]*)\{([^}]*)\}", css)
        assert rules, sheet
        assert not [selector.strip() for selector, body in rules if "filter" in body], sheet


def test_the_organization_logo_shows_on_a_white_page():
    url = seo_entity.ORGANIZATION["logo"]["url"]
    assert url.startswith(SITE_URL + "/static/")
    with Image.open(ROOT / url[len(SITE_URL) + 1:]) as logo:
        assert logo.mode == "RGB" and logo.width == logo.height >= 112
        assert logo.getpixel((0, 0)) == brand.INK


def test_link_cards_use_the_lockup_of_the_site():
    css = read("static/css/public-nav.css")
    brand_rule = re.search(r"\.brand \{([^}]*)\}", css).group(1)
    mark_rule = re.search(r"\.brand \.brand-mark \{([^}]*)\}", css).group(1)
    assert "gap: 9px" in brand_rule and "--font-weight-semibold" in brand_rule and "--tracking-tight" in brand_rule
    assert "width: 24px" in mark_rule

    draw = ImageDraw.Draw(Image.new("RGB", (og_image.WIDTH, og_image.HEIGHT)))
    _font, _mark_height, mark_width, gap, _total = og_image._lockup(draw, 32)

    # 24 px mark and 9 px gap at the bar's 16 px.
    assert (mark_width, gap) == (32 * 24 // 16, 32 * 9 // 16)
    assert og_image.WORD_WEIGHT == 600
