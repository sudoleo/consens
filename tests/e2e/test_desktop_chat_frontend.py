"""Daily work at a computer in the built page: a chat's address, the keys that
reach the message field, and what stays where it was (docs/codebase-map.md,
chat-address.js, composer-keys.js)."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DESKTOP, SAVED, Computer, ask, device, frame, open_app, phase4_server, pick, OPUS, turn)

FIRST, SECOND = CHATS[0]["id"], CHATS[2]["id"]
LONG = "\n\n".join(f"## Abschnitt {n}\n\n" + "Die Kündigungsfrist steht im Vertrag und gilt für beide Seiten gleich lang. " * 6 for n in range(1, 16))
FIELD = "#questionInput"
HERO = re.compile("is-hero")

# Which screen each painted frame shows, from the very first one of a load.
FRAMES = """window.__frames = []; (function look() {
  if (document.body) window.__frames.push([document.body.classList.contains('is-hero'),
    Math.round(document.querySelector('.chat-input-container')?.getBoundingClientRect().bottom || 0)]);
  requestAnimationFrame(look); })();"""


@pytest.fixture()
def desk(browser, phase4_server):
    computer = Computer(device(), chats=[dict(row) for row in CHATS], turns={
        FIRST: [turn(1, "Prüf den Mietvertrag.", LONG, "claude"), turn(2, "Und die Kaution?", LONG, "claude")],
        SECOND: [turn(3, "Kürze die Bewerbung.", "Hier ist die kurze Fassung.", "claude")]})
    context, page = open_app(browser, phase4_server, computer, DESKTOP, before=FRAMES)
    page.computer = computer
    yield page
    context.close()


def row(page, title):
    return page.locator("#bookmarksContainer .bookmark", has_text=title).locator("> p")


def opened(page, title, question):
    row(page, title).click()
    expect(page.locator("#threadAskText")).to_have_text(question)


def path(page):
    return page.evaluate("() => location.pathname + location.hash")


def test_a_reload_opens_the_chat_without_the_start_screen(desk):
    page = desk
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    address = path(page)
    assert address.startswith("/app#chat=")
    page.reload()
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    page.wait_for_timeout(700)
    assert path(page) == address
    frames = page.evaluate("() => window.__frames")
    assert not any(hero for hero, _ in frames), "the start screen was painted before the chat"
    bottoms = {bottom for _, bottom in frames if bottom}
    assert max(bottoms) - min(bottoms) <= 2, bottoms


def test_back_and_forward_go_from_chat_to_chat(desk):
    page = desk
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    page.go_back()
    expect(page.locator("#threadAskText")).to_have_text("Und die Kaution?")
    page.go_forward()
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    page.keyboard.press("ControlOrMeta+k")
    expect(page.locator("#commandPalette")).to_be_visible()
    page.go_back()
    expect(page.locator("#commandPalette")).to_be_hidden()
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    page.go_back()
    page.go_back()
    expect(page.locator("body")).to_have_class(HERO)
    assert path(page) == "/app"


def test_a_chat_opens_again_where_it_was_being_read(desk):
    page = desk
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    heading = "() => Math.round([...document.querySelectorAll('.container h2')].find(node => node.textContent === 'Abschnitt 9').getBoundingClientRect().top)"
    page.mouse.move(700, 450)
    page.evaluate(f"() => window.scrollBy(0, ({heading})() - 200)")
    stood = page.evaluate(heading)
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    assert abs(page.evaluate(heading) - stood) <= 2
    page.reload()
    expect(page.locator("#threadAskText")).to_have_text("Und die Kaution?")
    page.wait_for_timeout(700)
    assert abs(page.evaluate(heading) - stood) <= 2


def test_a_chat_that_is_gone_leads_to_the_start_screen(desk):
    page = desk
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    page.computer.chats = [chat for chat in page.computer.chats if chat["id"] != SECOND]
    page.route(f"**/connect/d/*/bookmarks/{SECOND}**", lambda route: route.fulfill(status=404, json={"error": "x", "code": "not_found"}))
    page.reload()
    page.wait_for_function("() => App.connect?.fresh() === true && !App.runRegistry.opening()")
    expect(page.locator("body")).to_have_class(HERO)
    expect(page.locator("#appToasts")).not_to_contain_text("Chat")
    assert path(page) == "/app"


def test_a_middle_click_opens_a_tab(desk):
    with desk.context.expect_page() as tab:
        row(desk, "Bewerbung kürzen").click(button="middle")
    assert "#chat=" in tab.value.url
    tab.value.close()


def test_typing_and_escape_need_no_click_into_the_field(desk):
    page = desk
    expect(page.locator(FIELD)).to_be_focused()
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    expect(page.locator(FIELD)).to_be_focused()
    page.locator("#agentAnswerBody p").first.click()
    page.keyboard.type("Hallo zusammen")
    expect(page.locator(FIELD)).to_have_value("Hallo zusammen")
    # Marked words can be copied, and stay marked.
    page.locator("#agentAnswerBody p").first.dblclick()
    page.keyboard.press("ControlOrMeta+c")
    assert page.evaluate("() => String(getSelection()).trim()")
    # The space bar scrolls.
    page.evaluate("() => { getSelection().removeAllRanges(); document.activeElement.blur(); }")
    page.keyboard.press("Space")
    expect(page.locator(FIELD)).to_have_value("Hallo zusammen")
    page.locator(FIELD).fill("")
    pick(page, OPUS)
    ask(page, "Noch eine Frage")
    page.wait_for_function("() => window.isRunActive()")
    page.keyboard.type("ein Entwurf")
    page.keyboard.press("Escape")
    assert page.evaluate("() => window.isRunActive()")
    page.locator(FIELD).fill("")
    page.keyboard.press("Escape")
    page.wait_for_function("() => !window.isRunActive()")
