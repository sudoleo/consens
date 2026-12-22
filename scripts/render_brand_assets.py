"""Write every icon form of the consens.io mark from its one drawing.

``static/brand/mark.svg`` is the mark: a circle and a wedge, traced from the
279 x 200 PNG the project started with. Everything a browser, a phone or a
search engine asks for is drawn from it here, so no file carries its own copy
of the shape or an older colour:

    static/favicon.svg                 tab icon, ink or chalk by system theme
    static/favicon.png                 chalk mark on nothing (icon rows; CSS inverts it on light)
    static/favicon-dark.png            ink mark on nothing (alpha mask of og_image)
    static/brand/icon-192.png          solid tile: tabs without SVG support, search results, app icon
    static/brand/apple-touch-icon.png  solid tile, 180 px (iOS paints transparency black)
    static/brand/logo-512.png          solid tile, Organization logo in JSON-LD, app icon
    static/brand/icon-maskable-512.png solid tile with a smaller mark, for launchers that cut a shape
    ios/Consens/Assets.xcassets/...    the iPhone app's icon (1024 px tile), the mark for its own views,
                                       the launch screen's mark (56 pt, ink and chalk) and its colours
    ios/ConsensWidget/Assets.xcassets  the widget's mark and colours, ground, ink and the agreement
                                       traffic light, each light and dark
    desktop/icons/                     the computer app's symbol (Mac with the system's margin, Windows
                                       from edge to edge) and the mark for menu bar and notification area

    venv/Scripts/python.exe scripts/render_brand_assets.py          # write
    venv/Scripts/python.exe scripts/render_brand_assets.py --check  # exit 1 if a file is stale

The iPhone's colours are read from ``static/css/variables.css``, light from
``:root`` and dark from ``.dark-mode``, so a tone changes in one place.
``templates/partials/brand.html`` holds the same path for inline use;
``tests/test_brand_assets.py`` keeps the three in step. Rules for using the
mark are in ``docs/brand.md``.
"""
from __future__ import annotations

import argparse
import io
import json
import math
import re
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
MASTER = STATIC / "brand" / "mark.svg"
VARIABLES = STATIC / "css" / "variables.css"
IOS_ASSETS = ROOT / "ios" / "Consens" / "Assets.xcassets"
WIDGET_ASSETS = ROOT / "ios" / "ConsensWidget" / "Assets.xcassets"

WIDTH, HEIGHT = 279, 200
INK = (10, 10, 10)
CHALK = (245, 245, 245)
# In a tile the mark is two thirds as wide as the tile. Its weight sits in
# the upper half, so the point that goes to the tile's middle lies above the
# middle of its box (y = 100).
TILE_MARK_WIDTH = 0.66
OPTICAL_CENTRE = (139.4, 85.0)
TILES = {"icon-192.png": 192, "apple-touch-icon.png": 180, "logo-512.png": 512}
# Android cuts an installed app's icon to its own shape (circle, squircle);
# only a circle of 40 % radius around the middle is sure to stay (the
# manifest's "maskable" safe zone). At 0.66 the mark reaches 35 % and fills
# that circle almost to its edge; at 0.55 it keeps the air a launcher's own
# icons have.
MASKABLE_MARK_WIDTH = 0.55
MASKABLE_SAFE_RADIUS = 0.4
MASKABLE_TILES = {"icon-maskable-512.png": 512}
# The iPhone app's icon (docs/ios-app.md): the same tile at the one size
# Xcode asks for. iOS rounds the corners itself and refuses transparency.
IOS_ICON = (IOS_ASSETS / "AppIcon.appiconset" / "AppIcon.png", 1024)
# The iPhone app's launch screen (ios/Config/Info.plist) shows its image at
# the size the file states and cannot tint it: the mark at the width of the
# app's cover (Cover.markWidth, ios/Consens/OfflineView.swift), which stands
# over the page until it has painted, in ink for the light ground and in
# chalk for the dark one.
IOS_LAUNCH_MARK_WIDTH = 56
IOS_LAUNCH_MARKS = {
    IOS_ASSETS / "LaunchMark.imageset" / "launch-mark.svg": INK,
    IOS_ASSETS / "LaunchMark.imageset" / "launch-mark-dark.svg": CHALK,
}
# Colour sets by catalog: the name SwiftUI knows them by and the variable
# of static/css/variables.css they take. The accent is the ink, so nothing
# the system tints (a chart's axis, a control) turns blue; the widget adds
# the agreement traffic light for what needs a look.
IOS_COLOURS = {"Ink": "--ink", "Ground": "--ground", "AccentColor": "--ink"}
WIDGET_COLOURS = {
    "Ink": "--ink", "Ground": "--ground", "AccentColor": "--ink",
    "Agree": "--agree", "Partial": "--partial", "Dispute": "--dispute",
}
# The computer app (docs/connect.md): the tile of its connect window, which
# is not quite flat so that it holds on a dark desktop. macOS keeps a margin
# around a symbol (824 of 1024 px) and does not cut its corners itself.
DESKTOP_ICONS = ROOT / "desktop" / "icons"
DESKTOP_GROUND = ((29, 29, 29), (7, 7, 7))
DESKTOP_MARK_WIDTH = 47 / 80
DESKTOP_RADIUS = 0.25
MAC_TILE = 824 / 1024
# What a package for the Microsoft Store has to bring (desktop/windows/AppxManifest.xml).
STORE_TILES = {"store-44.png": (44, 1.0), "store-50.png": (50, 1.0), "store-150.png": (150, 0.5)}
ICO_SIZES = (16, 20, 24, 32, 48, 64, 256)
# Twice the 18 points of a menu bar symbol, and the square of Windows'
# notification area: width, height, width of the mark. The program tints them.
DESKTOP_MARKS = {"mark-mac.png": (44, 36, 38), "mark-windows.png": (32, 32, 30)}
XCODE_INFO = '  "info" : {\n    "author" : "xcode",\n    "version" : 1\n  }'
SUPERSAMPLE = 8
# A rendering may differ by rounding between Pillow versions.
PIXEL_TOLERANCE = 3


def mark_path() -> str:
    """The ``d`` attribute of the master drawing."""
    match = re.search(r'<path[^>]*\sd="([^"]+)"', MASTER.read_text(encoding="utf-8"))
    if not match:
        raise SystemExit(f"{MASTER}: no path")
    return match.group(1)


def _arc(start, radius: float, large: bool, sweep: bool, end, steps: int = 240):
    """Points of an SVG circular arc (endpoint form), without its start."""
    (x0, y0), (x1, y1) = start, end
    hx, hy = (x0 - x1) / 2, (y0 - y1) / 2
    span = hx * hx + hy * hy
    scale = math.sqrt(max(radius * radius - span, 0.0) / span)
    if large == sweep:
        scale = -scale
    cx, cy = scale * hy + (x0 + x1) / 2, -scale * hx + (y0 + y1) / 2
    a0, a1 = math.atan2(y0 - cy, x0 - cx), math.atan2(y1 - cy, x1 - cx)
    delta = a1 - a0
    if sweep and delta < 0:
        delta += 2 * math.pi
    elif not sweep and delta > 0:
        delta -= 2 * math.pi
    return [(cx + radius * math.cos(a0 + delta * i / steps), cy + radius * math.sin(a0 + delta * i / steps))
            for i in range(1, steps + 1)]


def _cubic(p0, p1, p2, p3, steps: int = 96):
    points = []
    for i in range(1, steps + 1):
        t = i / steps
        u = 1 - t
        points.append(tuple(u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d
                            for a, b, c, d in zip(p0, p1, p2, p3)))
    return points


def polygons(d: str) -> list[list[tuple[float, float]]]:
    """Flatten the path. It uses absolute M, C, A (circular) and Z only."""
    tokens = re.findall(r"[MCAZ]|-?\d*\.?\d+", d)
    result, current, i = [], [], 0

    def numbers(count: int) -> list[float]:
        nonlocal i
        values = [float(token) for token in tokens[i:i + count]]
        i += count
        return values

    while i < len(tokens):
        command = tokens[i]
        i += 1
        if command == "M":
            current = [tuple(numbers(2))]
        elif command == "C":
            x1, y1, x2, y2, x, y = numbers(6)
            current += _cubic(current[-1], (x1, y1), (x2, y2), (x, y))
        elif command == "A":
            rx, ry, rotation, large, sweep, x, y = numbers(7)
            if rx != ry or rotation:
                raise SystemExit("only circular arcs are supported")
            current += _arc(current[-1], rx, bool(large), bool(sweep), (x, y))
        elif command == "Z":
            result.append(current)
            current = []
        else:
            raise SystemExit(f"unexpected path token {command!r}")
    return result


def mask(shapes, size: tuple[int, int], scale: float, offset: tuple[float, float]) -> Image.Image:
    """The mark as an alpha mask: drawn large, then reduced, for clean edges."""
    big = Image.new("L", (size[0] * SUPERSAMPLE, size[1] * SUPERSAMPLE), 0)
    draw = ImageDraw.Draw(big)
    for shape in shapes:
        draw.polygon([((x * scale + offset[0]) * SUPERSAMPLE, (y * scale + offset[1]) * SUPERSAMPLE)
                      for x, y in shape], fill=255)
    return big.resize(size, Image.LANCZOS)


def glyph(shapes, colour) -> Image.Image:
    image = Image.new("RGBA", (WIDTH, HEIGHT), colour + (0,))
    image.putalpha(mask(shapes, (WIDTH, HEIGHT), 1.0, (0.0, 0.0)))
    return image


def tile(shapes, side: int, mark_width: float = TILE_MARK_WIDTH) -> Image.Image:
    scale = mark_width * side / WIDTH
    offset = (side / 2 - OPTICAL_CENTRE[0] * scale, side / 2 - OPTICAL_CENTRE[1] * scale)
    image = Image.new("RGB", (side, side), INK)
    image.paste(Image.new("RGB", (side, side), CHALK), (0, 0), mask(shapes, (side, side), scale, offset))
    return image


def desktop_tile(shapes, side: int, share: float = 1.0) -> Image.Image:
    """The computer app's symbol, `share` of the picture wide."""
    inner = round(side * share)
    top, bottom = DESKTOP_GROUND
    ground = Image.new("RGB", (inner, inner))
    draw = ImageDraw.Draw(ground)
    for y in range(inner):
        part = y / max(1, inner - 1)
        draw.line([(0, y), (inner, y)], fill=tuple(round(a + (b - a) * part) for a, b in zip(top, bottom)))
    scale = DESKTOP_MARK_WIDTH * inner / WIDTH
    offset = ((inner - WIDTH * scale) / 2, (inner - HEIGHT * scale) / 2)
    ground.paste(Image.new("RGB", (inner, inner), (255, 255, 255)), (0, 0), mask(shapes, (inner, inner), scale, offset))
    corners = Image.new("L", (inner * SUPERSAMPLE, inner * SUPERSAMPLE), 0)
    ImageDraw.Draw(corners).rounded_rectangle(
        (0, 0, inner * SUPERSAMPLE - 1, inner * SUPERSAMPLE - 1), DESKTOP_RADIUS * inner * SUPERSAMPLE, fill=255)
    ground.putalpha(corners.resize((inner, inner), Image.LANCZOS))
    image = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    image.paste(ground, ((side - inner) // 2, (side - inner) // 2))
    return image


def desktop_ico(shapes) -> bytes:
    tiles = [desktop_tile(shapes, size) for size in ICO_SIZES]
    buffer = io.BytesIO()
    tiles[-1].save(buffer, "ICO", sizes=[(size, size) for size in ICO_SIZES], append_images=tiles[:-1])
    return buffer.getvalue()


def desktop_mark(shapes, width: int, height: int, mark_width: int) -> Image.Image:
    scale = mark_width / WIDTH
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    image.putalpha(mask(shapes, (width, height), scale, ((width - mark_width) / 2, (height - HEIGHT * scale) / 2)))
    return image


def favicon_svg(d: str) -> str:
    # A square box with the mark in its middle; the colours are --ink of
    # static/css/variables.css in its light and its dark value.
    top = (HEIGHT - WIDTH) / 2
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {top:g} {WIDTH} {WIDTH}">'
        "<style>path{fill:#0a0a0a}@media (prefers-color-scheme:dark){path{fill:#f5f5f5}}</style>"
        f'<path d="{d}"/></svg>\n'
    )


def template_svg(d: str) -> str:
    # The app's views tint the mark themselves (a template image): no colour.
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {HEIGHT}"><path d="{d}"/></svg>\n'


def launch_svg(d: str, colour: tuple[int, int, int]) -> str:
    height = IOS_LAUNCH_MARK_WIDTH * HEIGHT / WIDTH
    fill = "#%02x%02x%02x" % colour
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{IOS_LAUNCH_MARK_WIDTH}" height="{height:.4f}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}"><path fill="{fill}" d="{d}"/></svg>\n'
    )


def css_colours() -> dict[str, tuple[str, str]]:
    """Each ``#rrggbb`` variable of variables.css: its light and dark value."""
    css = re.sub(r"/\*.*?\*/", "", VARIABLES.read_text(encoding="utf-8"), flags=re.S)
    blocks = {}
    for selector in (":root", ".dark-mode"):
        match = re.search(rf"^{re.escape(selector)} \{{(.*?)^\}}", css, re.S | re.M)
        if not match:
            raise SystemExit(f"{VARIABLES}: no {selector} block")
        blocks[selector] = dict(re.findall(r"(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;", match.group(1)))
    light, dark = blocks[":root"], blocks[".dark-mode"]
    return {name: (light[name].lower(), dark.get(name, light[name]).lower()) for name in light}


def colourset(light: str, dark: str) -> str:
    """A colour set as Xcode writes it, the dark value for the dark appearance."""
    def colour(value: str) -> str:
        red, green, blue = (value[i:i + 2].upper() for i in (1, 3, 5))
        return (
            '"color" : {\n        "color-space" : "srgb",\n'
            f'        "components" : {{ "alpha" : "1.000", "red" : "0x{red}", "green" : "0x{green}", '
            f'"blue" : "0x{blue}" }}\n      }}'
        )
    return (
        '{\n  "colors" : [\n    {\n      ' + colour(light) + ',\n      "idiom" : "universal"\n    },\n'
        '    {\n      "appearances" : [ { "appearance" : "luminosity", "value" : "dark" } ],\n      '
        + colour(dark) + ',\n      "idiom" : "universal"\n    }\n  ],\n' + XCODE_INFO + "\n}\n"
    )


def mark_imageset() -> str:
    contents = {
        "images": [{"filename": "mark.svg", "idiom": "universal"}],
        "info": {"author": "xcode", "version": 1},
        "properties": {"preserves-vector-representation": True, "template-rendering-intent": "template"},
    }
    return json.dumps(contents, indent=2, separators=(",", " : ")) + "\n"


def _png(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, "PNG", optimize=True)
    return buffer.getvalue()


def rendered() -> dict[Path, bytes | str]:
    d = mark_path()
    shapes = polygons(d)
    files: dict[Path, bytes | str] = {
        STATIC / "favicon.svg": favicon_svg(d),
        STATIC / "favicon.png": _png(glyph(shapes, CHALK)),
        STATIC / "favicon-dark.png": _png(glyph(shapes, INK)),
    }
    for name, side in TILES.items():
        files[STATIC / "brand" / name] = _png(tile(shapes, side))
    for name, side in MASKABLE_TILES.items():
        files[STATIC / "brand" / name] = _png(tile(shapes, side, MASKABLE_MARK_WIDTH))
    path, side = IOS_ICON
    files[path] = _png(tile(shapes, side))
    files[DESKTOP_ICONS / "mac.png"] = _png(desktop_tile(shapes, 1024, MAC_TILE))
    files[DESKTOP_ICONS / "windows.ico"] = desktop_ico(shapes)
    for name, (side, share) in STORE_TILES.items():
        files[DESKTOP_ICONS / name] = _png(desktop_tile(shapes, side, share))
    for name, sizes in DESKTOP_MARKS.items():
        files[DESKTOP_ICONS / name] = _png(desktop_mark(shapes, *sizes))
    files[IOS_ASSETS / "Mark.imageset" / "mark.svg"] = template_svg(d)
    for path, colour in IOS_LAUNCH_MARKS.items():
        files[path] = launch_svg(d, colour)
    tones = css_colours()
    for catalog, colours in ((IOS_ASSETS, IOS_COLOURS), (WIDGET_ASSETS, WIDGET_COLOURS)):
        for name, variable in colours.items():
            files[catalog / f"{name}.colorset" / "Contents.json"] = colourset(*tones[variable])
    files[WIDGET_ASSETS / "Contents.json"] = "{\n" + XCODE_INFO + "\n}\n"
    files[WIDGET_ASSETS / "Mark.imageset" / "Contents.json"] = mark_imageset()
    files[WIDGET_ASSETS / "Mark.imageset" / "mark.svg"] = template_svg(d)
    return files


def is_current(path: Path, content: bytes | str) -> bool:
    if not path.is_file():
        return False
    if isinstance(content, str):
        return path.read_text(encoding="utf-8") == content
    with Image.open(path) as stored, Image.open(io.BytesIO(content)) as fresh:
        if stored.size != fresh.size or stored.mode != fresh.mode:
            return False
        difference = ImageChops.difference(stored, fresh)
        return max(high for _low, high in difference.getextrema()) <= PIXEL_TOLERANCE


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="report stale files, write nothing")
    args = parser.parse_args()

    stale = 0
    for path, content in rendered().items():
        if is_current(path, content):
            continue
        stale += 1
        name = path.relative_to(ROOT).as_posix()
        if args.check:
            print(f"stale: {name}")
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, str):
            path.write_text(content, encoding="utf-8", newline="\n")
        else:
            path.write_bytes(content)
        print(f"wrote {name}")
    if args.check and stale:
        print("run scripts/render_brand_assets.py", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
