"""Several places of the answers in one message, each with a comment of its own:
at the passage with a mouse, in a sheet with a finger (static/js/passage-notes.js, native-passages.js)."""

import json
import os
from pathlib import Path

import pytest
from playwright.sync_api import expect

from app.services.agent_memory import user_words
from test_agent_chat_frontend import CATALOG
from test_connect_frontend import DESKTOP, ask, frame
from test_connect_panel_frontend import Desk, begin
from test_desktop_chat_frontend import remember_account
from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401

CHAT = "a" * 32
FIRST = ("The night train to Vienna leaves Hamburg at 20:27 and arrives at 07:55.\n\nA bed in a shared compartment costs about 99 euros, "
         "a seat about 39 euros. Bicycles need a ticket of their own.")
SECOND = ("Three things speak for the train:\n\n- You save one night in a hotel.\n- You arrive in the middle of the city.\n"
          "- Luggage costs nothing extra.\n\nThe flight is only cheaper if you book very early and travel with hand luggage.")
QUESTIONS = ["How do I get to Vienna overnight?", "Is it better than flying?"]

VIEWS = {"desktop-hell": (1280, 860, "light"), "desktop-dunkel": (1280, 860, "dark"), "handy-hell": (390, 844, "light"), "handy-dunkel": (390, 844, "dark")}


def turn(number, question, answer):
    return {"id": f"{number:032x}", "turn_id": f"{number:032x}", "question": question, "status": "completed", "position": number, "mode": "Agent",
            "execution_mode": "agent", "consensus": answer, "differences": "", "differences_data": None, "model_answers": {}, "sources": [],
            "agent_activity": [], "agent_settings": {"model_id": CATALOG["models"][0]["id"], "label": "DeepSeek V4.1 Flash", "reasoning_effort": "default"}}


def open_chat(browser, server, view=(1280, 860, "light"), lang="en"):
    """A saved chat with two answers. What is sent lands in the returned list."""
    turns = [turn(1, QUESTIONS[0], FIRST), turn(2, QUESTIONS[1], SECOND)]
    row = {"id": "trip", "chat_id": CHAT, "turn_id": turns[-1]["id"], "title": "Night train to Vienna", "query": QUESTIONS[1], "mode": "Agent",
           "execution_mode": "agent", "has_consensus": True, "responses": {"consensus": SECOND, "differences": ""}, "sources": []}
    sent = []

    def answer(route):
        sent.append(route.request.post_data_json["question"])
        done = turn(len(turns) + 1, sent[-1], "Gladly. The compartment has room for four.")
        turns.append(done)
        final = {"chat_id": CHAT, "turn_id": done["id"], "response": done["consensus"], "turn": done, "bookmark_meta": {**row, "query": sent[-1]}}
        route.fulfill(content_type="text/event-stream", body="event: final\ndata: " + json.dumps(final) + "\n\n")

    def routes(page):
        page.context.add_cookies([{"name": "consens_lang", "value": lang, "url": server}])
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/agent/budget", lambda r: _json(r, {"token_budget": {"limit": 250000, "used": 1000, "remaining": 249000}}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": [row], "next_cursor": None}))
        page.route("**/bookmarks/*/conversation*", lambda r: _json(r, {"chat_id": CHAT, "turns": turns, "next_cursor": None, "has_more": False}))
        page.route("**/bookmarks/*", lambda r: _json(r, {"bookmark": row}))
        page.route("**/agent", answer)

    context, page = _real_firebase_page(browser, server, has_touch=view[0] < 700, before_goto=routes,
                                        init_script=f"localStorage.setItem('theme', '{view[2]}')")
    page.set_viewport_size({"width": view[0], "height": view[1]})
    show(page)
    return context, page, sent


def show(page):
    page.wait_for_function("() => typeof window.openBookmark === 'function' && Boolean(window.auth?.currentUser)")
    page.evaluate("() => window.openBookmark('trip')")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Three things")
    expect(page.locator("#threadHistory")).to_contain_text("The night train")
    # It opens at its last question; from there on nothing may move it.
    still(page)


def still(page):
    """The page has come to rest: the menu at a selection closes while it scrolls."""
    page.evaluate("() => { window.__still = 0; }")
    page.wait_for_function("""() => { const at = `${scrollY} ${document.documentElement.scrollHeight}`; window.__still = at === window.__at ? (window.__still || 0) + 1 : 0;
      window.__at = at; return window.__still > 20; }""")


MARK = """([words, type]) => {
  const answers = [...document.querySelectorAll('.thread-history .consensus-answer-body, .agent-progress-update, #agentAnswerBody, #consensusAnswerBody')];
  const walk = answers.flatMap(answer => { const nodes = [], walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT); while (walker.nextNode()) nodes.push(walker.currentNode); return nodes; });
  const node = walk.find(one => one.data.includes(words)), from = node.data.indexOf(words), range = document.createRange();
  range.setStart(node, from); range.setEnd(node, from + words.length);
  const pointer = { bubbles: true, pointerType: type, isPrimary: true };
  node.parentElement.dispatchEvent(new PointerEvent('pointerdown', pointer));
  const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  if (type === 'mouse') node.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}"""


def mark(page, words, touch=False, waits=True):
    """Selects these words of an answer and asks about them."""
    page.evaluate(MARK, [words, "touch" if touch else "mouse"])
    ask = page.locator("#memorySelectionMenu [data-selection-action=ask]")
    expect(ask).to_be_visible()
    page.wait_for_function("() => getComputedStyle(document.getElementById('memorySelectionMenu')).visibility === 'visible'")
    ask.tap() if touch else ask.click()
    if waits and not touch:
        expect(page.locator(".passage-bubble .passage-field")).to_be_focused()


def shot(page, name):
    folder = os.environ.get("AGENT_SCREENSHOTS")
    if folder:
        page.wait_for_timeout(450)
        page.screenshot(path=str(Path(folder) / f"stellen-{name}.png"))


def places(page):
    """Where the page and its last answer lie."""
    return page.evaluate("() => [scrollY, Math.round(document.querySelector('#agentAnswerBody').getBoundingClientRect().top)]")


@pytest.mark.parametrize("name", list(VIEWS))
def test_three_places_with_a_comment_each_go_out_as_one_message(browser, phase4_server, name):
    phone = VIEWS[name][0] < 700
    context, page, sent = open_chat(browser, phase4_server, VIEWS[name])
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    notes = [("about 99 euros", "Per person?"), ("one night in a hotel", ""), ("if you book very early", "How early exactly?")]
    pins, box = page.locator(".passage-pin:visible"), page.locator("#composerQuote")
    try:
        before = places(page)
        for number, (words, comment) in enumerate(notes, 1):
            mark(page, words, phone)
            expect(pins).to_have_count(number)
            if phone:
                continue
            field = page.locator(".passage-bubble .passage-field")
            expect(field).to_be_focused()
            expect(field).to_have_attribute("aria-label", f"Comment on passage {number}")
            # Round corners would cut the caret before the first letter.
            expect(field).to_have_css("border-radius", "0px")
            if comment:
                page.keyboard.type(comment)
                if number == 3:
                    shot(page, f"{name}-1-schreiben")
                page.keyboard.press("Enter")
            else:
                page.keyboard.press("Escape")
            expect(field).to_have_count(0)
            expect(page.locator("#questionInput")).to_be_focused()
        assert places(page) == before
        if phone:
            shot(page, f"{name}-1-gesammelt")
            expect(page.locator(".passage-count")).to_have_text("+2")
            page.locator(".passage-count").tap()
            fields = page.locator(".passage-sheet textarea")
            expect(fields).to_have_count(3)
            for at, (_, comment) in enumerate(notes):
                fields.nth(at).fill(comment)
            shot(page, f"{name}-2-blatt")
            page.locator(".passage-done").tap()
            expect(page.locator(".passage-note")).to_have_text("How early exactly?")
        else:
            expect(box.locator(".passage-line-source")).to_have_text([words for words, _ in notes])
            expect(box.locator(".passage-line-note")).to_have_text([comment for _, comment in notes])
        expect(page.locator(".passage-pin.has-comment")).to_have_text(["1", "3"])
        page.locator("#questionInput").fill("Please look at these.")
        shot(page, f"{name}-3-gesammelt")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("room for four")
        [message] = sent
        own = user_words(message)
        assert own.startswith("Please look at these.") and "Per person?" in own and "How early exactly?" in own and "euros" not in own
        asked = page.locator("#threadAskText")
        expect(asked.locator(".thread-ask-quote")).to_have_text([words for words, _ in notes])
        expect(asked.locator(".thread-ask-paragraph")).to_have_text(["Please look at these.", "Per person?", "How early exactly?"])
        expect(box).to_be_hidden()
        expect(page.locator(".passage-pin, .passage-line")).to_have_count(0)
        shot(page, f"{name}-4-gesendet")
        assert not errors
    finally:
        context.close()


def test_a_comment_is_changed_at_its_number_and_in_the_list_and_a_place_removed(browser, phase4_server):
    context, page, _ = open_chat(browser, phase4_server)
    try:
        for words, comment in (("arrives at 07:55", "Too late"), ("a seat about 39 euros", "Fine"), ("middle of the city", "Which station?")):
            mark(page, words)
            page.keyboard.type(comment)
            page.keyboard.press("Enter")
        lines, field = page.locator(".passage-line"), page.locator(".passage-field")
        # Its number opens it again; Escape leaves it as it was.
        page.locator(".passage-pin").first.click()
        expect(field).to_have_value("Too late")
        page.keyboard.type(" for me")
        expect(lines.first).to_contain_text("Too late for me")
        page.keyboard.press("Escape")
        expect(lines.first.locator(".passage-line-note")).to_have_text("Too late")
        expect(page.locator(".passage-pin").first).to_be_focused()
        # The same place a second time is the same comment.
        mark(page, "middle of the city")
        expect(field).to_have_value("Which station?")
        # A click elsewhere takes the words as they stand, also one into the list.
        page.keyboard.type(" Main?")
        lines.first.locator(".passage-line-words").click()
        expect(page.locator(".passage-bubble")).to_have_count(0)
        expect(lines.last.locator(".passage-line-note")).to_have_text("Which station? Main?")
        expect(field).to_be_focused()
        field.fill("Is there an earlier one?")
        page.keyboard.press("Enter")
        expect(lines.first.locator(".passage-line-note")).to_have_text("Is there an earlier one?")
        lines.nth(1).get_by_role("button", name="Remove passage 2").click()
        expect(page.locator(".passage-line-source")).to_have_text(["arrives at 07:55", "middle of the city"])
        expect(page.locator(".passage-pin:visible")).to_have_text(["1", "2"])
        expect(lines.nth(1).get_by_role("button", name="Remove passage 2")).to_be_focused()
        assert page.evaluate("() => CSS.highlights.get('draft-notes').size") == 2
        page.keyboard.press("Enter")
        page.keyboard.press("Enter")
        expect(page.locator("#composerQuote")).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_focused()
        assert page.evaluate("() => CSS.highlights.has('draft-notes')") is False
    finally:
        context.close()


@pytest.mark.parametrize("width", [1280, 390])
def test_places_and_comments_are_there_after_a_reload_and_another_chat(browser, phase4_server, width):
    context, page, _ = open_chat(browser, phase4_server, (width, 844, "light"))
    touch = width < 700
    try:
        for words in ("Bicycles need a ticket", "one night in a hotel", "travel with hand luggage"):
            mark(page, words, touch)
            if not touch:
                # Never taken over: a reload finds the words all the same.
                page.keyboard.type(f"About {words[:3]}")
        kept = page.evaluate("() => App.quote.snapshot()")
        assert len(kept) == 3
        remember_account(page)
        page.reload(wait_until="domcontentloaded")
        show(page)
        expect(page.locator(".passage-pin:visible")).to_have_count(3)
        assert page.evaluate("() => App.quote.snapshot()") == kept
        marked = "draft-passages" if touch else "draft-notes"
        assert page.evaluate("name => [...CSS.highlights.get(name)].map(String)", marked) == [item["text"] for item in kept]
        page.evaluate("() => App.runRegistry.clearVisible()")
        expect(page.locator(".passage-pin:visible")).to_have_count(0)
        expect(page.locator("#composerQuote")).to_be_hidden()
        show(page)
        expect(page.locator(".passage-pin:visible")).to_have_count(3)
        assert page.evaluate("() => App.quote.snapshot()") == kept
    finally:
        context.close()


def test_places_go_into_an_answer_that_is_still_being_written(browser, phase4_server):
    """In a chat on the user's computer, to the program that writes it."""
    desk = Desk()
    context, page = begin(browser, phase4_server, DESKTOP, desk)
    try:
        ask(page, "Und jetzt die Startseite.")
        frame(page, "accepted", chat_id=page.evaluate("() => window.__asked.at(-1).body.chat_id"), turn_id="t9", status="accepted")
        frame(page, "activity", version=1, step_id="completion:0", kind="status", id="completion:0/status", status="working", text="Working")
        still(page)
        for words, comment in (("hat jetzt ein Formular", "Mit Pflichtfeldern?"), ("Impressum ist aktualisiert", "")):
            mark(page, words)
            page.keyboard.type(comment)
            page.keyboard.press("Enter")
        # The comments are words enough: Send sends, it does not stop the answer.
        page.locator("#sendButton").click()
        message = page.locator("#agentAnswerActivity .agent-user-message")
        expect(message.locator(".thread-ask-quote")).to_have_text(["hat jetzt ein Formular", "Impressum ist aktualisiert"])
        expect(message.locator(".thread-ask-paragraph")).to_have_text("Mit Pflichtfeldern?")
        assert user_words(desk.notes[-1][1]["text"]) == "↳ [1] Mit Pflichtfeldern?"
        expect(page.locator("#composerQuote")).to_be_hidden()
        shot(page, "laufende-antwort")
    finally:
        context.close()


def test_the_first_click_waits_for_the_part_that_is_still_loading(browser, phase4_server):
    context, page, _ = open_chat(browser, phase4_server)
    try:
        page.evaluate("""() => { const load = App.later.load; window.__go = null;
          const held = new Promise(done => { window.__go = done; });
          App.later = { ...App.later, load: (name, how) => name === 'native-passages' ? held.then(() => load(name, how)) : load(name, how) }; }""")
        mark(page, "about 99 euros", waits=False)
        assert page.evaluate("() => App.later.ready('native-passages')") is False
        page.evaluate("() => window.__go()")
        expect(page.locator(".passage-bubble .passage-field")).to_be_focused()
        page.keyboard.type("Per person?")
        page.keyboard.press("Enter")
        expect(page.locator(".passage-line-note")).to_have_text("Per person?")
    finally:
        context.close()


@pytest.mark.parametrize("name", list(VIEWS))
def test_pictures_belong_to_their_passages(browser, phase4_server, name):
    from test_agent_image_previews import _png

    phone = VIEWS[name][0] < 700
    context, page, sent = open_chat(browser, phase4_server, VIEWS[name])
    uploads = []
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def files(route):
        if route.request.method != "POST":
            return _json(route, {"files": []})
        uploads.append(route.request.post_data_json)
        _json(route, {"file": {"id": f"{len(uploads):032x}", "name": "photo.png", "mime": "image/png",
                               "size": len(photo), "status": "ready", "warnings": []}})

    photo = _png((35, 155, 110))
    pic = {"name": "photo.png", "mimeType": "image/png", "buffer": photo}
    page.route(f"**/agent/chats/{CHAT}/files", files)
    chips = page.locator("#attachmentBar .attachment-chip:not(.is-loading)")
    try:
        mark(page, "one night in a hotel", phone)
        first = page.locator("#questionInput" if phone else ".passage-bubble textarea")
        first.fill("Really?")
        transfer = """(el, [type, bytes]) => {
          const files = new DataTransfer();
          files.items.add(new File([new Uint8Array(bytes)], "photo.png", {type:"image/png"}));
          const event = type === "paste" ? new ClipboardEvent(type, {clipboardData: files, bubbles:true, cancelable:true})
            : new DragEvent(type, {dataTransfer: files, bubbles:true, cancelable:true});
          return !el.dispatchEvent(event);
        }"""
        assert first.evaluate(transfer, ["paste", list(photo)])
        expect(chips).to_have_count(1)
        height = page.locator("#attachmentBar").bounding_box()["height"]
        if not phone:
            first.press("Enter")
        mark(page, "if you book very early", phone)
        if phone:
            page.locator(".passage-count").tap()
            editor = page.locator(".passage-sheet .passage-row").last
            assert editor.locator("textarea").evaluate(transfer, ["paste", list(photo)])
            expect(editor.locator("img")).to_have_count(1)
            page.locator(".passage-cancel").tap()
            expect(chips).to_have_count(1)
            page.locator(".passage-count").tap()
        else:
            editor = page.locator(".passage-bubble")
        assert editor.locator("textarea").evaluate(transfer, ["drop", list(photo)])
        with page.expect_file_chooser() as picker:
            editor.locator(".passage-attach").click()
        picker.value.set_files([pic] * 4)
        expect(chips).to_have_count(5)
        if phone:
            expect(editor.locator("img")).to_have_count(4)
            expect(page.locator(".passage-sheet [role=status]")).to_contain_text("5")
            pictures = editor.locator(".passage-image")
            pictures.first.press("Enter")
            expect(pictures.first).to_be_focused()
            assert editor.locator("textarea").evaluate(transfer, ["paste", list(photo)])
            expect(editor.locator("img")).to_have_count(4)
            expect(pictures.first).to_be_focused()
            expect(page.locator("#attachmentLimitNotice")).to_have_count(0)
            expect(page.locator(".passage-sheet [role=status]")).to_be_empty()
        shot(page, f"{name}-bilder")
        if phone:
            page.locator(".passage-done").tap()
        else:
            # The bubble follows the growing field a frame later.
            page.wait_for_function("""el => el.getBoundingClientRect().bottom <=
              document.querySelector(".input-section").getBoundingClientRect().top""", arg=editor.element_handle(), timeout=5000)
            page.locator(".passage-bubble-done").click()
        expect(page.locator("#attachmentBar .attachment-passage")).to_have_text(["1", "2", "2", "2", "2"])
        bar = page.locator("#attachmentBar")
        assert bar.bounding_box()["height"] == height
        assert bar.evaluate("el => el.scrollHeight <= el.clientHeight + 1")
        if phone:
            assert bar.evaluate("el => el.scrollWidth > el.clientWidth")
        shot(page, f"{name}-bilder-fertig")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("room for four")
        [message] = sent
        assert "one night in a hotel\n📎 Image 1" in message
        assert "if you book very early\n📎 Image 2, Image 3, Image 4, Image 5" in message
        assert user_words(message) == "↳ [1] Really?"
        assert len(uploads) == 5
        assert not errors
    finally:
        context.close()
