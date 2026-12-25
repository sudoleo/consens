"""A source's icon stands without a ring or plate, light and dark, wherever it
is shown (source-pill.css, site-icons.js)."""
import io

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import expect

from test_connect_frontend import shot
from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401
from test_touch_targets import _agent_answer_with_sources, _pro_account


def _png(ground, mark):
    image = Image.new("RGBA", (128, 128), ground)
    ImageDraw.Draw(image).ellipse((40, 40, 88, 88), fill=mark)
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


# A dark tile filled to its edge as consens.io's, a black mark on nothing, a white tile.
ICONS = {"uci.org": _png((10, 10, 10, 255), (245, 245, 245, 255)), "example.org": _png((0, 0, 0, 0), (0, 0, 0, 255)),
         "news.example.com": _png((255, 255, 255, 255), (200, 30, 30, 255))}


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_no_icon_has_a_ring_and_none_vanishes(browser, phase4_server, theme):
    context, page = _real_firebase_page(
        browser, phase4_server, init_script=f"localStorage.setItem('theme', '{theme}');",
        before_goto=lambda p: p.route("**/api/topics/favicon?*", lambda route: route.fulfill(
            body=ICONS[route.request.url.split("d=")[1]], content_type="image/png")))
    try:
        _pro_account(page)
        _agent_answer_with_sources(page)
        icons = page.locator("#agentAnswer .answer-source-sites img")
        expect(icons).to_have_count(3)
        page.wait_for_function("() => [...document.querySelectorAll('#agentAnswer .answer-source-sites img')].every(img => img.complete && img.naturalWidth)")
        # The row fades in with the end of the answer.
        page.wait_for_function("() => !document.getAnimations().some(one => one.playState === 'running' && one.effect.getTiming().iterations !== Infinity)")
        looks = page.locator("#agentAnswer .src-ref-favicon").evaluate_all("""all => all.flatMap(img => [img, img.parentElement.closest('.answer-source-sites > span')].filter(Boolean)
            .map(node => { const look = getComputedStyle(node); return [look.padding, look.borderTopWidth, look.boxShadow, look.backgroundColor, look.outlineStyle].join(' '); }))""")
        assert set(looks) == {"0px 0px none rgba(0, 0, 0, 0) none"}
        boxes = [icon.bounding_box() for icon in icons.all()]
        assert all(second["x"] >= first["x"] + first["width"] for first, second in zip(boxes, boxes[1:]))
        assert [icon.get_attribute("data-mark") for icon in icons.all()] == [None, "dark", None]
        # What is seen of the black mark is the page's ink in both.
        seen = Image.open(io.BytesIO(icons.nth(1).screenshot())).convert("L")
        middle = seen.getpixel((seen.width // 2, seen.height // 2))
        assert middle > 200 if theme == "dark" else middle < 40
        # The edge of the tile is the tile's own colour, not a plate behind it.
        tile = Image.open(io.BytesIO(icons.first.screenshot())).convert("L")
        assert tile.getpixel((tile.width // 2, 1)) < 40
        shot(page, f"quellen-{theme}")
    finally:
        context.close()
