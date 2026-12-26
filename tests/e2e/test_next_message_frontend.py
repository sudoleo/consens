"""The next message the field suggests (static/js/composer-next.js) can be read in
full: too long for the row, it gets the field's whole width, and Tab moves nothing."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, PHONE, Computer, device, open_app, phase4_server, shot, suffix, turn)

CHAT = "a" * 32
LONG = "Kannst du mir den Pelikan noch als kleine Animation zeigen, bei der er über eine Rampe springt und am Ende mit dem Skateboard sicher wieder landet?"
SHORT = "Ja, mach."
BOX = "() => document.querySelector('.chat-input-container').getBoundingClientRect().toJSON()"


def opened(browser, server, view, words):
    computer = Computer(device(), turns={CHAT: []})
    context, page = open_app(browser, server, computer, view)
    computer.turns[CHAT] = [turn(1, "Zeig mir den Pelikan.", "Er steht auf dem Skateboard.\n\n" * 12, "claude", suggested_next=words)]
    page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHAT}")
    expect(page.locator(".next-message-text")).to_have_text(words)
    page.wait_for_timeout(600)
    return context, page


@pytest.mark.parametrize("view", [DESKTOP, DARK, (1120, 820, "light"), PHONE], ids=lambda one: f"{one[0]}-{one[2]}")
def test_a_long_suggestion_is_there_to_be_read(browser, phase4_server, view):
    context, page = opened(browser, phase4_server, view, LONG)
    try:
        shot(page, f"vorschlag-lang-{view[0]}-{suffix(view)}")
        words = page.locator(".next-message-text")
        if view[0] < 700:
            page.locator("#questionInput").click()
            page.wait_for_timeout(500)
            shot(page, f"vorschlag-lang-offen-{suffix(view)}")
        assert words.evaluate("one => one.scrollWidth <= one.clientWidth + 1"), "nothing of it is cut off"
        field = page.locator("#questionInput").bounding_box()
        box = words.bounding_box()
        assert box["y"] >= field["y"] - 1 and box["y"] + box["height"] <= field["y"] + field["height"] + 1
        if view[0] < 700:
            return
        controls = page.locator(".composer-models").bounding_box()
        assert controls["y"] >= box["y"] + box["height"] - 1, "the models stand under it"
        before = page.evaluate(BOX)
        page.locator("#questionInput").press("Tab")
        expect(page.locator("#questionInput")).to_have_value(LONG)
        page.wait_for_timeout(400)
        assert page.evaluate(BOX) == pytest.approx(before, abs=1), "Tab moves nothing"
        shot(page, f"vorschlag-lang-tab-{suffix(view)}")
    finally:
        context.close()


def test_other_words_stay_where_they_are_begun(browser, phase4_server):
    context, page = opened(browser, phase4_server, DESKTOP, LONG)
    try:
        before = page.evaluate(BOX)
        page.locator("#questionInput").press_sequentially("Nein")
        page.wait_for_timeout(400)
        assert page.evaluate(BOX)["y"] == pytest.approx(before["y"], abs=30)
        assert page.evaluate("document.querySelector('.chat-input-container').classList.contains('is-multiline')")
    finally:
        context.close()


def test_a_short_one_keeps_the_row(browser, phase4_server):
    context, page = opened(browser, phase4_server, DESKTOP, SHORT)
    try:
        assert not page.evaluate("document.querySelector('.chat-input-container').classList.contains('is-multiline')")
        shot(page, "vorschlag-kurz")
    finally:
        context.close()
