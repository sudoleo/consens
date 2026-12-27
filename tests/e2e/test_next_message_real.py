"""What the person may write next, in grey in the empty field after an answer
(docs/connect.md, "Was als Nächstes kommt"): the built page, the app with its
Firestore emulator and the program with its fake plan. No provider is reached;
what is suggested stands behind "suggest: " in the question.
"""
import re

import pytest
from playwright.sync_api import expect
from test_chat_seam_real import FIELD, settled, shown_id
from test_connect_checks_real import DESKTOP, Computer, ask, empty_account, open_page
from test_connect_frontend import shot
from test_connect_real import serving
from tests.e2e_worker import port

PORT = port(8064)
WORDS = "ja, bau beides und zeig mir danach die Bilder"
# What fits between the buttons of a wide window, where the field is one row.
SHORT = "ja, bau beides"
LONG = "sag bescheid, wenn alles fertig ist, dann schauen wir uns die Bilder an und bringen es heute Abend noch zusammen online"
PICK = """start => {
  const select = document.querySelector('#agentModelDropdown');
  select.value = [...select.options].find(option => !option.disabled && (start ? option.value.startsWith(start) : !option.value.startsWith('plan:'))).value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}"""
GHOST = ".next-message-text"


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("next")
    empty_account()
    try:
        with serving(folder, port=PORT, app="chat_seam_server", CONNECT_CHATGPT="all", AGENT_FILES_LOCAL_DIR=str(folder / "files")) as (base, log):
            computer = Computer(base, "", CONSENS_TEST_NEXT="1")
            try:
                yield base
            finally:
                shown = (computer.home / "log.txt").read_text(encoding="utf-8")
                computer.close()
                print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    finally:
        empty_account()


def opened(browser, world, view=DESKTOP):
    page = open_page(browser, world, view)
    page.set_default_timeout(15000)
    return page


def over(page):
    assert page.failures == []
    page.context.close()


def value(page):
    return page.evaluate(FIELD)[0]


@pytest.mark.parametrize("plan", ["", "plan:claude", "plan:chatgpt"])
def test_tab_takes_the_words_and_only_send_sends_them(browser, world, plan):
    page, other = opened(browser, world), None
    page.evaluate(PICK, plan)
    ask(page, f"Was meinst du? suggest: {WORDS}")
    settled(page)
    field, ghost = page.locator("#questionInput"), page.locator(GHOST)
    expect(ghost).to_have_text(WORDS)
    before = field.bounding_box()["height"]
    assert value(page) == ""
    field.focus()
    # Gone with the first letter, back with the empty field.
    page.keyboard.type("n")
    expect(ghost).to_have_count(0)
    page.keyboard.press("Backspace")
    expect(ghost).to_have_text(WORDS)
    page.keyboard.press("Tab")
    assert value(page) == WORDS
    expect(ghost).to_have_count(0)
    assert field.bounding_box()["height"] == before
    assert field.evaluate("field => field === document.activeElement && field.selectionStart === field.value.length")
    # Undo takes it back, and nothing has been sent by it.
    page.keyboard.press("ControlOrMeta+z")
    expect(ghost).to_have_text(WORDS)
    expect(page.locator(".thread-history-turn")).to_have_count(0)
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    assert not field.evaluate("field => field === document.activeElement"), "nobody is held in the field"
    # Another tab, and the same one loaded again, have it from the chat itself.
    chat = shown_id(page)
    other = opened(browser, world)
    other.evaluate("id => window.openBookmark(id)", chat)
    expect(other.locator(GHOST)).to_have_text(WORDS)
    # Put away there, it stays away there and nowhere else.
    other.locator("#questionInput").focus()
    other.keyboard.press("Escape")
    expect(other.locator(GHOST)).to_have_count(0)
    field.fill("")
    expect(ghost).to_have_text(WORDS)
    # The second answer of the chat: Claude Code says it by itself there.
    # The Tab button deliberately covers part of the empty field, sometimes its center.
    field.fill("Und jetzt? suggest: dann weiter")
    page.locator("#sendButton").click()
    expect(ghost).to_have_count(0)
    settled(page)
    expect(ghost).to_have_text("dann weiter")
    field.fill("Ohne alles")
    page.locator("#sendButton").click()
    settled(page)
    page.wait_for_timeout(1500)
    expect(ghost).to_have_count(0)
    expect(field).to_have_attribute("placeholder", re.compile("."))
    for one in (page, other):
        over(one)


def test_shift_tab_leaves_the_field_and_the_setting_ends_it(browser, world):
    page = opened(browser, world)
    page.evaluate(PICK, "")
    ask(page, f"Und? suggest: {WORDS}")
    settled(page)
    expect(page.locator(GHOST)).to_have_text(WORDS)
    page.locator("#questionInput").focus()
    page.keyboard.press("Shift+Tab")
    assert value(page) == ""
    assert not page.locator("#questionInput").evaluate("field => field === document.activeElement")
    asked = []
    page.on("request", lambda request: asked.append(request.post_data_json) if request.url.endswith("/agent") else None)
    page.evaluate("() => App.userSettings.set('suggest_next', false)")
    expect(page.locator(GHOST)).to_have_count(0)
    ask(page, f"Und nun? suggest: {WORDS}")
    settled(page)
    page.wait_for_timeout(1000)
    expect(page.locator(GHOST)).to_have_count(0)
    assert asked and "suggest_next" not in asked[0]
    page.evaluate("() => App.userSettings.set('suggest_next', null)")
    page.wait_for_timeout(800)
    over(page)


VIEWS = {"rechner-hell": DESKTOP, "rechner-dunkel": (1280, 860, "dark"), "fenster-schmal": (720, 800, "light"),
         "handy-hell": (390, 844, "light"), "handy-dunkel": (390, 844, "dark"), "handy-klein": (320, 640, "light")}


@pytest.mark.parametrize("name", VIEWS)
def test_it_stands_where_the_hint_would_stand(browser, world, name):
    view = VIEWS[name]
    page, phone = opened(browser, world, view), view[0] < 700
    page.evaluate(PICK, "")
    ask(page, "Wie weit sind wir?")
    settled(page)
    page.wait_for_timeout(600)
    field, ghost, box = page.locator("#questionInput"), page.locator(GHOST), page.locator(".chat-input-container")
    shot(page, f"{name}-0-ohne")
    before = box.bounding_box()
    for words, kind in ((SHORT, "1-kurz"), (WORDS, "1-mittel"), (LONG, "2-lang")):
        page.evaluate("text => App.nextMessage.heard('', App.agentChat.shownTurn().turn_id, text)", words)
        expect(ghost).to_have_text(words)
        # The available width depends on the selected model and the UI font.
        # A suggestion between the two extremes may need the full row too.
        if view[0] >= 1100 and words == LONG:
            expect(box).to_have_class(re.compile(r"\bis-multiline\b"))
        # Wait for the field to finish opening before measuring either layout.
        page.wait_for_timeout(400)
        if view[0] >= 1100 and words != SHORT:
            if box.evaluate("node => node.classList.contains('is-multiline')"):
                assert ghost.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
                text_box = ghost.bounding_box()
                controls = page.locator(".composer-models").bounding_box()
                assert controls["y"] >= text_box["y"] + text_box["height"] - 1
                shot(page, f"{name}-{kind}")
                continue
        assert box.bounding_box() == before, "the field neither grows nor moves"
        line, inside = page.locator(".next-message").bounding_box(), field.bounding_box()
        assert inside["x"] <= line["x"] and line["x"] + line["width"] <= inside["x"] + inside["width"] + 1
        assert abs(line["y"] + line["height"] / 2 - inside["y"] - inside["height"] / 2) <= 1
        assert ghost.evaluate("node => node.getClientRects().length === 1")
        shot(page, f"{name}-{kind}")
    if phone:
        # A tap on the words is a tap into the field; the arrow takes them.
        spot = ghost.bounding_box()
        page.touchscreen.tap(spot["x"] + 20, spot["y"] + spot["height"] / 2)
        expect(field).to_be_focused()
        assert value(page) == ""
        page.wait_for_timeout(500)
        shot(page, f"{name}-3-offen")
        arrow = page.locator(".next-message-take").bounding_box()
        page.touchscreen.tap(arrow["x"] + arrow["width"] / 2, arrow["y"] + arrow["height"] / 2)
    else:
        field.focus()
        page.keyboard.press("Tab")
    assert value(page) == LONG, "whole, however little of it was shown"
    expect(field).to_be_focused()
    page.wait_for_timeout(400)
    shot(page, f"{name}-4-uebernommen")
    over(page)
