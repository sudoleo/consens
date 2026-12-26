"""What is free on the user's own computer, as the built page shows it
(docs/connect.md, "Auslastung"): the block in the window Limits and the line
pinned in the sidebar. The numbers are played; no computer is measured."""
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, LIMITS, PHONE, PHONE_DARK, Computer, _json, chat_row, device, open_app, open_limits, phase4_server, shot, suffix, turn)

GB = 1024 ** 3
NORMAL = {"cpu": 0.82, "memory": {"free": 16.2 * GB, "total": 32 * GB, "state": "good"}, "disk": {"free": 412e9, "total": 994e9, "low": False}}
TIGHT = {"cpu": 0.07, "memory": {"free": 5.1 * GB, "total": 32 * GB, "state": "tight"}, "disk": {"free": 6.4e9, "total": 994e9, "low": True}}
PINNED = "localStorage.setItem('consensio.computerLoad.v1', 'account-a');"
NARROW = "localStorage.setItem('sidebar_width', '240');"
BLOCK = f"{LIMITS} .computer-load-part"
LINE = "#computerLoadLine"
AMBER = "node => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--partial)'; const amber = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(node).color === amber; }"


class Gauged(Computer):
    def __init__(self, *devices, **more):
        super().__init__(*devices, **more)
        self.load, self.asked = NORMAL, 0

    def reach(self, route):
        if route.request.method == "GET" and urlsplit(route.request.url).path.endswith("/load"):
            self.asked += 1
            return _json(route, self.load)
        return super().reach(route)


def words(place):
    return [re.sub(r"\s+", " ", text) for text in place.all_inner_texts()]


def amber(page, place):
    return [part.evaluate(AMBER) for part in page.locator(place).all()]


def height(page):
    return page.locator(LIMITS).bounding_box()["height"]


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK])
def test_limits_says_what_is_free_and_pins_it(browser, phase4_server, view):
    computer = Gauged({**device(), "load": 1})
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        page.wait_for_timeout(300)
        assert computer.asked == 0, "nothing is measured before somebody looks"
        expect(page.locator(LINE)).to_be_hidden()
        open_limits(page)
        expect(page.locator(BLOCK).first).to_contain_text("82")
        assert words(page.locator(BLOCK)) == ["Prozessor 82 %", "Speicher 16 GB", "Festplatte 412 GB"]
        page.wait_for_timeout(500)  # the window has opened
        before = height(page)
        edges = page.evaluate("""() => { const at = (selector, side, all = document.querySelectorAll(`#sidebarQuota ${selector}`)) => [...all].map(part => Math.round(part.getBoundingClientRect()[side]));
          return { left: [...at('.limits-names', 'left'), ...at('.computer-load-head > b', 'left'), at('.computer-load-parts', 'left')[0]],
            right: [...at('.limit-left', 'right'), ...at('.sidebar-quota-caption', 'right'), at('.computer-load-parts', 'right')[0]],
            wide: at('.computer-load-part', 'width'), high: at('.limit-bar', 'height') }; }""")
        assert all(len(set(edge)) == 1 for edge in edges.values()), edges
        assert not any(page.locator(f"{LIMITS} :is(.computer-load-name, .computer-load-left, .computer-load-head > b)").evaluate_all("parts => parts.map(part => part.scrollWidth > part.clientWidth)"))
        shot(page, f"fenster-{suffix(view)}")

        computer.load = TIGHT
        expect(page.locator(BLOCK).nth(1)).to_contain_text("knapp", timeout=5000)
        assert words(page.locator(BLOCK)) == ["Prozessor 7 %", "Speicher knapp", "Festplatte 6,4 GB"]
        page.wait_for_timeout(500)
        assert amber(page, f"{BLOCK} .computer-load-left") == [False, True, True]
        assert height(page) == before
        shot(page, f"fenster-knapp-{suffix(view)}")
        computer.load = NORMAL

        pin = page.get_by_role("button", name="Im Blick behalten")
        if view[0] > 700:
            page.mouse.move(view[0] - 5, 5)
            expect(pin).to_have_css("opacity", "0")
            name = page.locator(f"{LIMITS} .computer-load-head").bounding_box()
            page.locator(f"{LIMITS} .computer-load-head").hover()
            assert page.locator(f"{LIMITS} .computer-load-head").bounding_box() == name
        expect(pin).to_have_css("opacity", "1")
        pin.click()
        expect(page.get_by_role("button", name="Nicht mehr anheften")).to_be_visible()
        if view[0] > 700:
            line, window = page.locator(LINE).bounding_box(), page.locator(LIMITS).bounding_box()
            assert window["y"] + window["height"] <= line["y"], "the window makes room for the line"
            assert line["y"] + line["height"] <= page.locator(".sidebar-footer-row").bounding_box()["y"] + 1
            page.keyboard.press("Escape")
        else:
            expect(page.locator(LINE)).not_to_be_in_viewport()
            page.evaluate("App.sidebarQuota.setOpen(false)")
            page.wait_for_timeout(400)
            page.locator("#toggleSidebarButton").click()
        expect(page.locator(LINE)).to_be_in_viewport()
        expect(page.locator(f"{LINE} .computer-value > span")).to_have_text([re.compile(r"82\s%"), re.compile(r"16\sGB"), re.compile(r"412\sGB")], timeout=7000)
        page.mouse.move(view[0] - 5, 5)
        shot(page, f"angeheftet-{suffix(view)}")
        page.locator(LINE).click()
        expect(page.locator(LIMITS)).to_be_visible()
        expect(page.locator(BLOCK)).to_have_count(3)
        if view[0] < 700:
            shot(page, f"angeheftet-offen-{suffix(view)}")
    finally:
        context.close()


@pytest.mark.parametrize("language", ["de", "en"])
def test_the_pinned_line_fits_the_least_sidebar_and_its_folded_corner(browser, phase4_server, language):
    chat = chat_row(1, "Mietvertrag")
    answer = "\n\n".join(f"{number}. Paragraf {number} hält, was üblich ist, und bindet dich nicht länger als drei Monate." for number in range(1, 13))
    computer = Gauged({**device(name="MacBook Pro 16 Zoll im Arbeitszimmer"), "load": 1}, chats=[chat], turns={chat["id"]: [turn(0xa1, "Prüfe den Mietvertrag", answer, "claude")]})
    computer.load = TIGHT
    context, page = open_app(browser, phase4_server, computer, DESKTOP, language=language, before=PINNED + NARROW)
    try:
        values = page.locator(f"{LINE} .computer-value > span")
        expect(values.nth(1)).to_have_text({"de": "knapp", "en": "low"}[language])
        assert page.locator("#appSidebar").bounding_box()["width"] == 240
        assert not any(page.locator(f"{LINE} .computer-value").evaluate_all("parts => parts.map(part => part.scrollWidth > part.clientWidth)"))
        page.wait_for_timeout(400)
        assert amber(page, f"{LINE} .computer-value") == [False, True, True]
        shot(page, f"angeheftet-schmal-knapp-{language}")
        place = page.locator(LINE).bounding_box()

        # The computer goes away: dashes in the same place.
        computer.devices[0]["online"] = False
        page.evaluate("App.connect.load({ force: true })")
        expect(values).to_have_text(["–", "–", "–"])
        assert page.locator(LINE).bounding_box() == place
        shot(page, f"angeheftet-weg-{language}")
        computer.devices[0]["online"], computer.load = True, NORMAL
        page.evaluate("App.connect.load({ force: true })")
        expect(values.nth(1)).to_have_text(re.compile(r"16\sGB"))

        page.locator("#sidebarToggleInner").click()
        glyph = page.locator("#computerLoadGlyph")
        expect(glyph).to_be_visible()
        page.wait_for_timeout(500)
        shot(page, f"eingeklappt-start-{language}")
        page.locator("#toggleSidebarButton").click()
        page.locator("#bookmarksContainer .bookmark", has_text="Mietvertrag").click()
        page.get_by_text("Paragraf 12 hält").wait_for()
        page.locator("#sidebarToggleInner").click()
        page.wait_for_timeout(500)
        # Nothing of the page lies under it, neither the thread nor the field.
        box = glyph.bounding_box()
        for other in ["#questionInput", ".chat-input-container", ".app-footer:visible"]:
            for part in page.locator(other).all():
                area = part.bounding_box()
                assert not area or area["x"] >= box["x"] + box["width"] or area["y"] >= box["y"] + box["height"] or area["y"] + area["height"] <= box["y"], other
        assert "MacBook" in glyph.get_attribute("title") and "16" in glyph.get_attribute("title")
        page.mouse.move(640, 5)
        shot(page, f"eingeklappt-chat-{language}")
        glyph.click()
        expect(page.locator(BLOCK)).to_have_count(3)
        name = page.locator(f"{LIMITS} .computer-load-head > b")
        assert name.evaluate("name => name.scrollWidth > name.clientWidth") and name.bounding_box()["height"] < 30
        shot(page, f"eingeklappt-offen-{language}")
    finally:
        context.close()
