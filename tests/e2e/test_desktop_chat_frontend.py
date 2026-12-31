"""Daily work at a computer in the built page: a chat's address, the keys that
reach the message field, and what stays where it was (docs/codebase-map.md,
chat-address.js, composer-keys.js)."""
import re
from pathlib import Path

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


def remember_account(page):
    # Firebase itself keeps this; its stand-in here does not, and files are
    # handed only to the account the page knows.
    page.evaluate("""uid => localStorage.setItem(`firebase:authUser:${document.querySelector('[data-firebase-api-key]').dataset.firebaseApiKey}:[DEFAULT]`,
      JSON.stringify({ uid, emailVerified: true }))""", page.evaluate("() => App.authState.uid"))


def attach(page, name):
    page.locator("#attachFileInput").set_input_files({"name": name, "mimeType": "text/plain", "buffer": b"Drei Monate"})
    expect(page.locator("#attachmentBar")).to_contain_text(name.split(".")[0])


KEPT = """async () => {
  const db = await new Promise(resolve => { const asked = indexedDB.open('consens-device'); asked.onsuccess = () => resolve(asked.result); });
  const all = db.transaction('records').objectStore('records').getAllKeys();
  const keys = await new Promise(resolve => { all.onsuccess = () => resolve(all.result); });
  db.close();
  return { records: keys.map(key => key.slice(0, 2).join('/')), session: { ...sessionStorage }, local: { ...localStorage } };
}"""


def until_kept(page, chat):
    for _ in range(100):
        if page.evaluate("""async chat => {
          const db = await new Promise(resolve => { const asked = indexedDB.open('consens-device'); asked.onsuccess = () => resolve(asked.result); });
          const all = db.transaction('records').objectStore('records').getAllKeys();
          const keys = await new Promise(resolve => { all.onsuccess = () => resolve(all.result); });
          db.close();
          return keys.some(key => key[1] === 'planChats' && key.join('/').includes(chat));
        }""", chat):
            return
        page.wait_for_timeout(50)
    raise AssertionError("the browser never kept the chat")


def slow(page, chat):
    """The chat's answers wait until they are let go."""
    held = []
    page.route(f"**/connect/d/*/bookmarks/{chat}**", lambda route: held.append(route))

    def let_go():
        page.unroute(f"**/connect/d/*/bookmarks/{chat}**")
        for route in held:
            route.fallback()
        held.clear()
    return let_go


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
    page.keyboard.press("Meta+k")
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
    page.mouse.wheel(0, -2000)
    page.wait_for_timeout(500)
    stood = page.evaluate(heading)
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    assert abs(page.evaluate(heading) - stood) <= 2
    page.reload()
    expect(page.locator("#threadAskText")).to_have_text("Und die Kaution?")
    page.wait_for_timeout(700)
    assert abs(page.evaluate(heading) - stood) <= 2
    # The newest question stands elsewhere: this was not simply its place.
    assert page.locator("#threadAsk").evaluate("node => node.getBoundingClientRect().top > innerHeight")


def test_text_and_files_added_while_a_missing_chat_opens_survive_in_a_new_chat(desk):
    page = desk
    field = page.locator(FIELD)
    field.fill("Schon im neuen Chat")
    attach(page, "Vorhanden.txt")
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    field.fill("Nur zum Mietvertrag")
    attach(page, "Mietvertrag.txt")
    held = []
    deleted = False

    def missing(route):
        if deleted:
            route.fulfill(status=404, json={"error": "x", "code": "chat_not_found"})
        else:
            held.append(route)

    page.route(f"**/connect/d/*/bookmarks/{SECOND}**", missing)
    row(page, "Bewerbung kürzen").click()
    page.wait_for_function("() => Boolean(App.runRegistry.opening())")
    expect(field).to_have_value("")
    field.fill("Beim Öffnen geschrieben")
    attach(page, "Frisch.txt")
    assert held
    page.computer.chats = [chat for chat in page.computer.chats if chat["id"] != SECOND]
    deleted = True
    for route in held:
        missing(route)
    page.wait_for_function("() => !App.runRegistry.opening()")
    expect(field).to_have_value("Nur zum Mietvertrag")
    chips = page.locator("#attachmentBar")
    expect(chips).to_contain_text("Mietvertrag")
    expect(chips).not_to_contain_text("Frisch")
    page.locator("#newRunButton").click()
    expect(field).to_have_value("Beim Öffnen geschrieben\n\nSchon im neuen Chat")
    expect(chips).to_contain_text("Vorhanden")
    expect(chips).to_contain_text("Frisch")
    expect(chips).not_to_contain_text("Mietvertrag")
    assert page.evaluate("() => (window.__asked || []).length") == 0


def test_a_chat_that_is_gone_leads_to_the_start_screen(desk):
    page = desk
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    # The computer answers once this browser shows what it kept of the chat. Before that there is nothing to explain.
    held, there = [], []
    gone = lambda route: route.fulfill(status=404, json={"error": "x", "code": "chat_not_found"})
    page.route(f"**/connect/d/*/bookmarks/{SECOND}**", lambda route: gone(route) if there else held.append(route))
    # It is written after the chat stands on the page.
    until_kept(page, SECOND)
    page.reload()
    expect(page.locator("#threadAsk")).to_contain_text("Kürze die Bewerbung.")
    page.computer.chats = [chat for chat in page.computer.chats if chat["id"] != SECOND]
    there.append(True)
    for route in held:
        gone(route)
    page.wait_for_function("() => App.connect?.fresh() === true && !App.runRegistry.opening()")
    expect(page.locator("body")).to_have_class(HERO)
    # This browser still had it and showed it, so its leaving is explained.
    expect(page.locator("#appToasts")).to_contain_text("Dieser Chat liegt nicht mehr auf deinem Computer.")
    assert path(page) == "/app"


def test_a_chat_of_the_computer_is_saved_as_a_file(desk):
    page = desk
    def save():
        entry = page.locator("#bookmarksContainer .bookmark", has_text="Bewerbung kürzen")
        entry.hover()
        entry.locator(".bookmark-menu-button").click()
        page.locator('.bookmark-menu-item[data-action="download"]').click()
    # What writes it comes with the click.
    page.route("**/later-chat-export*", lambda route: route.abort())
    save()
    expect(page.locator("#appToasts")).to_contain_text("Dieser Teil konnte nicht geladen werden.")
    expect(page.locator(".bookmark.is-loading")).to_have_count(0)
    page.unroute("**/later-chat-export*")
    with page.expect_download() as download:
        save()
    text = Path(download.value.path()).read_text(encoding="utf-8")
    assert "Kürze die Bewerbung." in text and "Hier ist die kurze Fassung." in text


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


def test_the_list_is_walked_with_the_keyboard_and_never_marked(desk):
    page = desk
    row(page, "Bewerbung kürzen").dblclick()
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    assert not page.evaluate("() => String(getSelection()).trim()")
    # The first double click only opens it; one on the open chat names it.
    expect(page.locator(".bookmark-rename-input")).to_have_count(0)
    row(page, "Bewerbung kürzen").dblclick()
    expect(page.locator(".bookmark-rename-input")).to_be_focused()
    page.keyboard.press("Escape")
    titles = page.locator("#bookmarksContainer .bookmark > p").all_text_contents()
    page.locator("#bookmarksContainer .bookmark > p").first.focus()
    page.keyboard.press("ArrowDown")
    assert page.evaluate("() => document.activeElement.textContent") == titles[1]
    before = path(page)
    page.keyboard.press("Alt+ArrowUp" if titles.index("Bewerbung kürzen") else "Alt+ArrowDown")
    page.wait_for_function("before => location.pathname + location.hash !== before", arg=before)


def test_a_file_dropped_beside_the_field_is_attached(desk):
    page = desk
    drop = """type => { const data = new DataTransfer(); data.items.add(new File(['Notizen'], 'Notizen.txt', { type: 'text/plain' }));
      return document.querySelector('#appMain').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data })); }"""
    page.evaluate(drop, "dragenter")
    expect(page.locator(".chat-input-container")).to_have_class(re.compile("is-image-dragover"))
    assert page.evaluate(drop, "drop") is False
    expect(page.locator("#attachmentBar")).to_contain_text("Notizen")


def test_a_draft_keeps_its_file_over_a_reload(desk):
    page = desk
    page.locator("#attachFileInput").set_input_files({"name": "Mietvertrag.txt", "mimeType": "text/plain", "buffer": b"Drei Monate"})
    expect(page.locator("#attachmentBar")).to_contain_text("Mietvertrag")
    page.locator(FIELD).fill("Was steht darin?")
    page.wait_for_timeout(700)
    remember_account(page)
    page.reload()
    expect(page.locator("#attachmentBar")).to_contain_text("Mietvertrag")
    expect(page.locator(FIELD)).to_have_value("Was steht darin?")
    page.locator("#attachmentBar .attachment-chip-remove").click()
    page.wait_for_timeout(300)
    page.reload()
    expect(page.locator(FIELD)).to_have_value("Was steht darin?")
    page.wait_for_timeout(500)
    expect(page.locator("#attachmentBar")).to_be_hidden()


def test_a_question_of_the_ai_is_answered_with_its_digit(desk):
    page = desk
    pick(page, OPUS)
    ask(page, "Welche Farbe?")
    page.wait_for_function("() => window.isRunActive()")
    frame(page, "hold", hold={"id": "b00000000003", "timeout_seconds": 43200, "kind": "ask", "ask": "choice", "multiple": False,
                              "request": "Welche Farbe?", "choices": ["Rot", "Blau"], "options": []})
    answers = page.locator("#agentHold .agent-ask-choice")
    expect(answers).to_have_count(2)
    expect(answers.first).not_to_have_attribute("aria-disabled", "true")
    with page.expect_request(lambda request: request.url.endswith("/hold")) as sent:
        page.keyboard.press("2")
    body = sent.value.post_data_json
    assert (body["action"], body["choice"]) == ("choose", 1)
    expect(page.locator(FIELD)).to_have_value("")


def test_a_digit_answers_only_the_question_on_screen(desk):
    page = desk
    pick(page, OPUS)
    ask(page, "Welche Farbe?")
    page.wait_for_function("() => window.isRunActive()")
    frame(page, "hold", hold={"id": "b00000000003", "timeout_seconds": 43200, "kind": "ask", "ask": "choice", "multiple": False,
                              "request": "Welche Farbe?", "choices": ["Rot", "Blau"], "options": []})
    first = page.locator("#agentHold .agent-ask-choice").first
    expect(first).to_be_visible()
    expect(first).not_to_have_attribute("aria-disabled", "true")
    answered = []
    page.on("request", lambda request: request.url.endswith("/hold") and answered.append(request.url))
    page.keyboard.press("Meta+k")
    expect(page.locator("#commandPalette")).to_be_visible()
    page.keyboard.press("1")
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    expect(page.locator("#commandPalette")).to_be_hidden()
    # Something lies over the answers, of no kind the page knows by name.
    page.evaluate("() => { const over = document.createElement('div'); over.id = 'over'; over.style.cssText = 'position:fixed;inset:0;z-index:99999'; document.body.append(over); }")
    page.keyboard.press("1")
    page.evaluate("() => { document.getElementById('over').remove(); document.getElementById('questionInput').value = ''; }")
    let_go = slow(page, SECOND)
    row(page, "Bewerbung kürzen").click()
    page.wait_for_function("() => App.runRegistry.opening()")
    page.keyboard.press("1")
    let_go()
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    page.wait_for_timeout(300)
    assert answered == []


def test_back_while_a_chat_loads_and_three_chats_in_a_row(desk):
    page = desk
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    heading = "() => Math.round([...document.querySelectorAll('.container h2')].find(node => node.textContent === 'Abschnitt 9').getBoundingClientRect().top)"
    page.mouse.move(700, 450)
    page.mouse.wheel(0, -2000)
    page.wait_for_timeout(500)
    stood = page.evaluate(heading)
    page.locator(FIELD).fill("Entwurf zum Mietvertrag")
    first = path(page)

    let_go = slow(page, SECOND)
    row(page, "Bewerbung kürzen").click()
    page.wait_for_function("() => App.runRegistry.opening()")
    page.go_back()
    expect(page.locator("#threadAskText")).to_have_text("Und die Kaution?")
    let_go()
    page.wait_for_timeout(600)
    expect(page.locator("#threadAskText")).to_have_text("Und die Kaution?")
    expect(page.locator(FIELD)).to_have_value("Entwurf zum Mietvertrag")
    assert path(page) == first
    assert abs(page.evaluate(heading) - stood) <= 2

    # Each click before the chat of the one before is there.
    page.evaluate("""ids => ids.map(id => document.querySelector(`#bookmarksContainer .bookmark[data-id$="${id}"]`).dataset.id)
      .forEach(id => window.openBookmark(id))""", [CHATS[1]["id"], FIRST, SECOND])
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    page.wait_for_timeout(600)
    expect(page.locator("#threadAskText")).to_have_text("Kürze die Bewerbung.")
    expect(page.locator(FIELD)).to_have_value("")
    assert path(page).endswith(SECOND)
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    expect(page.locator(FIELD)).to_have_value("Entwurf zum Mietvertrag")
    assert abs(page.evaluate(heading) - stood) <= 2


def second_tab(page, server):
    """A duplicate: it starts with a copy of sessionStorage, the first tab stays open."""
    copy = page.evaluate("() => JSON.stringify({ ...sessionStorage })")
    tab = page.context.new_page()
    for pattern, handler in page.computer.routes().items():
        tab.route(pattern, handler)
    tab.add_init_script("if (!sessionStorage.copied) { Object.assign(sessionStorage, %s); sessionStorage.copied = '1'; }" % copy)
    tab.goto(server + path(page), wait_until="domcontentloaded")
    return tab


def test_a_duplicated_tab_has_files_of_its_own(desk, phase4_server):
    page = desk
    remember_account(page)
    attach(page, "Mietvertrag.txt")
    page.wait_for_function("() => sessionStorage.getItem('consensio.draftFiles.v1')")
    tab = second_tab(page, phase4_server)
    expect(tab.locator("#attachmentBar")).to_contain_text("Mietvertrag")
    tab.wait_for_timeout(1000)
    tab.locator("#attachmentBar .attachment-chip-remove").click()
    tab.wait_for_timeout(400)
    page.reload()
    expect(page.locator("#attachmentBar")).to_contain_text("Mietvertrag")
    tab.reload()
    tab.wait_for_timeout(1000)
    expect(tab.locator("#attachmentBar")).to_be_hidden()
    # A reload goes on with its own record and leaves none behind.
    page.wait_for_timeout(600)
    assert page.evaluate(KEPT)["records"] == ["account-a/drafts"]


def test_nothing_of_the_account_is_left_after_signing_out(desk, phase4_server):
    page = desk
    remember_account(page)
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    opened(page, "Bewerbung kürzen", "Kürze die Bewerbung.")
    attach(page, "Geheim.txt")
    page.locator(FIELD).fill("Geheimer Entwurf")
    page.wait_for_function("() => sessionStorage.getItem('consensio.draftFiles.v1')")
    tab = second_tab(page, phase4_server)
    expect(tab.locator("#attachmentBar")).to_contain_text("Geheim")
    address = page.evaluate("() => window.auth.currentUser.email")
    assert address in page.locator("#accountIdentity").get_attribute("title")
    leave = """() => { localStorage.removeItem(Object.keys(localStorage).find(key => key.startsWith('firebase:authUser')) || '');
      return window.__switchE2EUser(null); }"""
    page.evaluate(leave)
    page.wait_for_function("() => App.authState.known && !App.authState.uid")
    # The other tab does not know yet and still writes.
    attach(tab, "Zuletzt.txt")
    tab.wait_for_timeout(500)
    tab.evaluate(leave)
    tab.wait_for_timeout(500)
    for one in (page, tab):
        one.evaluate("() => window.dispatchEvent(new Event('pagehide'))")
        one.wait_for_timeout(400)
        kept = one.evaluate(KEPT)
        assert kept["records"] == []
        # Only whether Google is set up at all (agent-google.js).
        kept["session"].pop("consens.googleHint.account-a", None)
        rest = repr({**kept["session"], **kept["local"]})
        for word in ("Geheim", "Zuletzt", "account-a", FIRST, SECOND):
            assert word not in rest, (word, kept)
        # Also not where only a pointer or a screen reader finds it.
        shown = one.evaluate("() => document.body.outerHTML")
        for word in (address, "Mietvertrag prüfen", "Geheim"):
            assert word not in shown, word
        assert path(one) == "/app"
    page.go_back()
    page.wait_for_timeout(500)
    assert path(page) == "/app"
    expect(page.locator("body")).to_have_class(HERO)


def test_a_temporary_chat_leaves_nothing_in_the_browser(desk):
    page = desk
    remember_account(page)
    pick(page, OPUS)
    page.evaluate("() => App.temporaryChat.arm(true)")
    assert page.evaluate("() => App.temporaryChat.armed()")
    attach(page, "Geheim.txt")
    page.locator(FIELD).fill("Geheimer Entwurf")
    page.wait_for_timeout(700)
    kept = page.evaluate(KEPT)
    assert kept["records"] == [] and "Geheim" not in repr(kept)
    page.locator("#attachmentBar .attachment-chip-remove").click()
    ask(page, "Geheime Frage")
    page.wait_for_function("() => window.isRunActive()")
    page.wait_for_timeout(500)
    page.evaluate("() => window.dispatchEvent(new Event('pagehide'))")
    kept = page.evaluate(KEPT)
    assert kept["records"] == [] and "Geheim" not in repr(kept), kept
    assert path(page) == "/app"


@pytest.mark.parametrize("width", [1120, 1280, 1440])
def test_a_long_name_never_lies_over_the_text(desk, width):
    page = desk
    page.set_viewport_size({"width": 1440, "height": 800})
    opened(page, "Mietvertrag prüfen", "Und die Kaution?")
    # Opened, a chat still settles on its newest answer.
    page.wait_for_timeout(900)
    page.locator("#sidebarToggleInner").click()
    row(page, "Mietvertrag prüfen").evaluate("name => name.textContent = 'Ein sehr langer Name, der weit in die Spalte des Textes reichen würde und dort läge'")
    page.set_viewport_size({"width": width, "height": 800})
    page.evaluate("scrollTo(0, 400)")
    page.wait_for_timeout(700)
    name = page.locator("#chatTitle")
    if width == 1120:
        expect(name).to_be_hidden()  # no margin that a name could be read in
        return
    box, text = name.bounding_box(), page.evaluate("(({ left }, look) => left + parseFloat(look.paddingLeft))(appMain.getBoundingClientRect(), getComputedStyle(appMain))")
    assert box["width"] >= 100 and box["x"] + box["width"] <= text
