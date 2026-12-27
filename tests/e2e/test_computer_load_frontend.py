"""How busy the user's own computer is, as the built page shows it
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
SWITCH, WHY = f"{LIMITS} .computer-easy-switch", f"{LIMITS} .computer-easy-why"
AMBER = "node => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--partial)'; const amber = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(node).color === amber; }"


class Gauged(Computer):
    def __init__(self, *devices, **more):
        super().__init__(*devices, **more)
        self.load, self.asked = NORMAL, 0
        self.easy, self.refuses = {"on": False, "times": 0, "ms": 0}, None

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if route.request.method == "GET" and path.endswith("/load"):
            self.asked += 1
            return _json(route, {**self.load, "easy": self.easy})
        if path.endswith("/load/easy"):
            if self.refuses:
                return _json(route, {"error": "x", "code": self.refuses}, 403)
            self.easy = {**self.easy, "on": route.request.post_data_json["on"]}
            return _json(route, {"easy": self.easy})
        return super().reach(route)


def unfold(page):
    """Limits is about the plans: of the computer only its name stands there."""
    fold = page.locator(f"{LIMITS} .computer-load-fold")
    expect(fold).to_have_attribute("aria-expanded", "false")
    expect(page.locator(BLOCK).first).to_be_hidden()
    page.wait_for_timeout(500)
    fold.click()
    expect(fold).to_have_attribute("aria-expanded", "true")


def words(place):
    return [re.sub(r"\s+", " ", text) for text in place.all_inner_texts()]


def rows(page):
    """The lines of the card, each with whether it is cut off."""
    return page.locator(f"{WHY} > span").evaluate_all("lines => lines.map(line => line.innerText.replace(/\\s+/g, ' '))")


def amber(page, place):
    return [part.evaluate(AMBER) for part in page.locator(place).all()]


def height(page):
    return page.locator(LIMITS).bounding_box()["height"]


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK])
def test_limits_says_what_is_in_use_and_pins_it(browser, phase4_server, view):
    computer = Gauged({**device(), "load": 1})
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        page.wait_for_timeout(300)
        assert computer.asked == 0, "nothing is measured before somebody looks"
        expect(page.locator(LINE)).to_be_hidden()
        open_limits(page)
        page.wait_for_timeout(500)
        assert computer.asked == 0, "nor for a name alone"
        shot(page, f"fenster-zu-{suffix(view)}")
        unfold(page)
        expect(page.locator(BLOCK).first).to_contain_text("18")
        assert words(page.locator(BLOCK)) == ["Prozessor 18 %", "Speicher 49 %", "Festplatte 59 %"]
        page.wait_for_timeout(500)  # the window has opened
        before = height(page)
        edges = page.evaluate("""() => { const at = (selector, side, all = document.querySelectorAll(`#sidebarQuota ${selector}`)) => [...all].map(part => Math.round(part.getBoundingClientRect()[side]));
          return { names: [...at('.limits-names', 'left'), ...at('.computer-load-fold > b', 'left')],
            left: at(':is(.computer-load-head, .computer-load-parts, .computer-easy-name, .computer-easy-note)', 'left'),
            right: [...at('.limit-left', 'right'), ...at('.sidebar-quota-caption', 'right'), at('.computer-load-parts', 'right')[0]],
            wide: at('.computer-load-part', 'width'), high: at('.limit-bar', 'height') }; }""")
        assert all(len(set(edge)) == 1 for edge in edges.values()), edges
        assert not any(page.locator(f"{LIMITS} :is(.computer-load-name, .computer-load-share, .computer-load-fold > b)").evaluate_all("parts => parts.map(part => part.scrollWidth > part.clientWidth)"))
        shot(page, f"fenster-{suffix(view)}")

        computer.load = TIGHT
        expect(page.locator(BLOCK).nth(1)).to_contain_text("knapp", timeout=5000)
        assert words(page.locator(BLOCK)) == ["Prozessor 93 %", "Speicher knapp", "Festplatte 99 %"]
        page.wait_for_timeout(500)
        assert amber(page, f"{BLOCK} .computer-load-share") == [False, True, True]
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
        expect(page.locator(f"{LINE} .computer-value > span")).to_have_text([re.compile(r"18\s%"), re.compile(r"49\s%"), re.compile(r"59\s%")], timeout=7000)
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
        expect(values.nth(1)).to_have_text(re.compile(r"49\s?%"))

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
        for other in ["#questionInput", ".chat-input-container"]:
            for part in page.locator(other).all():
                area = part.bounding_box()
                assert not area or area["x"] >= box["x"] + box["width"] or area["y"] >= box["y"] + box["height"] or area["y"] + area["height"] <= box["y"], other
        assert "MacBook" in glyph.get_attribute("title") and "16" in glyph.get_attribute("title")
        page.mouse.move(640, 5)
        shot(page, f"eingeklappt-chat-{language}")
        glyph.click()
        expect(page.locator(BLOCK)).to_have_count(3)
        name = page.locator(f"{LIMITS} .computer-load-fold > b")
        assert name.evaluate("name => name.scrollWidth > name.clientWidth") and name.bounding_box()["height"] < 30
        shot(page, f"eingeklappt-offen-{language}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK])
def test_the_switch_that_spares_the_computer_and_what_it_costs(browser, phase4_server, view):
    computer = Gauged({**device(), "load": 2})
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700)
    try:
        open_limits(page)
        unfold(page)
        switch, card, mark = page.locator(SWITCH), page.locator(WHY), page.get_by_role("button", name="Was das Schonen kostet")
        expect(page.get_by_role("switch", name="Rechner schonen")).to_have_attribute("aria-checked", "false")
        expect(page.locator(f"{LIMITS} .computer-easy-note")).to_have_text("Mehr Luft für deine Programme. Viel auf einmal läuft nacheinander und dauert länger.")
        page.wait_for_timeout(500)
        before = height(page)
        assert switch.bounding_box()["x"] + switch.bounding_box()["width"] == pytest.approx(page.locator(f"{LIMITS} .computer-load-parts").evaluate("part => part.getBoundingClientRect().right"), abs=1)
        shot(page, f"schalter-aus-{suffix(view)}")
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "true")
        page.wait_for_timeout(400)
        assert computer.easy["on"] is True and height(page) == before
        shot(page, f"schalter-an-{suffix(view)}")

        computer.easy = {"on": True, "times": 3, "ms": 40_000}
        expect(card).to_be_hidden()
        page.wait_for_timeout(2300)
        if view[0] > 700:
            mark.hover()
        else:
            mark.tap()
        expect(card).to_be_visible()
        assert len(rows(page)) == 3 and rows(page)[2] == "Heute hier: 3-mal gewartet, zusammen 40 Sek."
        box = card.bounding_box()
        assert box["x"] >= 8 and box["x"] + box["width"] <= view[0] - 8 and box["y"] >= 8
        assert height(page) == before
        page.wait_for_timeout(200)
        shot(page, f"schalter-faktencheck-{suffix(view)}")
        if view[0] > 700:
            page.mouse.move(view[0] - 5, 5)
            expect(card).to_be_hidden()
            switch.focus()
            page.keyboard.press("Shift+Tab")
            expect(mark).to_be_focused()
            expect(card).to_be_visible()
            page.keyboard.press("Escape")
        else:
            mark.tap()
        expect(card).to_be_hidden()
        expect(page.locator(LIMITS)).to_be_visible()

        computer.refuses = "disk_full"
        switch.click()
        expect(page.locator(f"{LIMITS} .computer-easy-note")).to_contain_text("konnte das nicht speichern")
        expect(switch).to_have_attribute("aria-checked", "true")
        page.wait_for_timeout(300)
        assert height(page) == before
        shot(page, f"schalter-fehler-{suffix(view)}")
    finally:
        context.close()
