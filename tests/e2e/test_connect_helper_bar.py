"""The helpers of the running answer over the message field (docs/connect.md,
"Helpers"): one line that opens on a click, and a chat in which nothing moves
because of it."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, OPUS, PHONE, PHONE_DARK, SAVED, _iso, ask, device, frame, open_app, phase4_server, pick, reading, shot, suffix, turn)
from test_connect_access import PLAIN
from test_connect_helpers_frontend import ONE, Team, helper, opened, team, told
from test_ios_navigation import command, host

QUESTION = "Bau mir aus meinen Kontoauszügen eine kleine App, die zeigt, wofür ich mein Geld ausgebe."
VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
SIZES = pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
TURN = f"{0xd9:032x}"
SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" role="img" aria-label="Logo"><pa…'

# Every line of the chat by itself, frame by frame: where it stood on the page, once it had come in. How far the
# page was scrolled counts apart (`__at`).
# A line's place in the page. Where the page follows its end, a line glides there by
# `transform` (thread-glide.js), which is no move of its place.
WATCH = """() => { const glides = node => { let y = 0; for (; node; node = node.parentElement) {
    const own = getComputedStyle(node).transform; if (own !== 'none') y += new DOMMatrix(own).m42; } return y; }; const seen = window.__lines = new Map(); window.__at = [];
  const look = () => { const now = performance.now();
    for (const node of document.querySelectorAll('#threadAsk, .agent-progress > :not(.agent-current-status), #agentAnswerBody > *')) {
      const box = node.getBoundingClientRect(); if (!box.height) continue;
      const kept = seen.get(node) || { words: '', from: now, tops: new Set() }; seen.set(node, kept);
      kept.words = node.textContent.trim().slice(0, 60); if (now - kept.from > 700) kept.tops.add(Math.round(box.top - glides(node) + scrollY)); }
    if (window.__at.at(-1)?.[1] !== Math.round(scrollY)) window.__at.push([window.__phase, Math.round(scrollY)]); requestAnimationFrame(look); }; look(); }"""
LINES = "() => [...window.__lines.values()].map(line => [line.words, [...line.tops]])"


def bar(page):
    return page.locator("#helperBar")


def words(page):
    return page.locator("#helperBar .helper-bar-words")


def still(page):
    page.locator("#helperBar:not(.is-moving)").wait_for(state="attached")
    page.wait_for_timeout(300)


def press(page, selector):
    """As a person does: a click of Playwright's scrolls first, for the sticky field to the end of the page."""
    box = page.locator(selector).bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)


def begin(browser, server, view, computer=None, helpers=None, **more):
    context, page = open_app(browser, server, computer or Team(device()), view, **more)
    pick(page, OPUS)
    ask(page, QUESTION)
    frame(page, "accepted", chat_id=sent(page)["chat_id"], turn_id=TURN, status="accepted")
    frame(page, "activity", version=1, id="m1/note", kind="progress",
          text="Das lässt sich gut aufteilen. Die Auszüge lesen und die App bauen läuft gleichzeitig.")
    if helpers:
        told(page, helpers)
        expect(bar(page)).to_be_visible()
    return context, page


def sent(page):
    return page.evaluate("() => window.__asked.at(-1).body")


def end(page, computer, helpers):
    done = [{**item, "state": "done", "ended_at": _iso(), "step": None, "gist": item["gist"] or "Fertig."} for item in helpers]
    asked = sent(page)
    saved = turn(0xd9, QUESTION, "Die App ist fertig.", "claude", client_request_id=asked["client_request_id"], agent_activity=[
        {"version": 1, "id": "call-1/tool", "kind": "tool", "name": "delegate", "status": "succeeded", "helpers": done}])
    computer.turns[asked["chat_id"]] = [saved]
    frame(page, "final", status="success", response="Die App ist fertig.", turn=saved, chat_id=asked["chat_id"], turn_id=TURN,
          bookmark_meta=next(row for row in computer.chats if row["id"] == asked["chat_id"]))
    page.evaluate("() => window.__end()")


def fitted(page):
    """It stands in the field's own surface, edge to edge with it, and pushes nothing out at the side."""
    line, field = page.locator(".helper-bar-line").bounding_box(), page.locator(".chat-input-container").bounding_box()
    assert field["x"] <= line["x"] and line["x"] + line["width"] <= field["x"] + field["width"]
    assert line["width"] >= field["width"] - 24
    assert line["y"] >= field["y"]
    assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")


@VIEWS
def test_the_helpers_stand_over_the_field_until_the_run_is_over(browser, phase4_server, view):
    helpers = team()
    helpers[0]["gist"] = SVG
    computer = Team(device())
    context, page = begin(browser, phase4_server, view, computer, helpers=helpers)
    try:
        expect(words(page)).to_have_text("1 von 4 fertig")
        line = page.locator(".helper-overview")
        expect(line).to_have_attribute("aria-expanded", "false")
        expect(page.locator("#helperBarList")).to_be_hidden()
        expect(page.locator(".agent-progress .helper-row")).to_have_count(0)
        still(page)
        fitted(page)
        shot(page, f"leiste-zu-{suffix(view)}")
        low = line.bounding_box()
        rows = opened(page, 4)
        assert line.bounding_box() == low, "the line stays under the finger, the rows come over it"
        expect(line).to_have_attribute("aria-expanded", "true")
        # The source of a picture is nothing to read.
        expect(rows.nth(0).locator(".helper-words")).to_have_text("Bild")
        still(page)
        fitted(page)
        shot(page, f"leiste-auf-{suffix(view)}")
        rows.nth(2).click()
        window = reading(page, "Oberfläche bauen")
        expect(window.locator(".helper-activity")).to_contain_text("auswertung.js")
        page.keyboard.press("Escape")
        expect(window).to_be_hidden()
        expect(rows).to_have_count(4)
        # Escape closes the rows, not the answer.
        rows.nth(2).focus()
        page.keyboard.press("Escape")
        expect(page.locator("#helperBarList")).to_be_hidden()
        expect(line).to_be_focused()
        assert not page.evaluate("() => window.__cancelled")
        done = [{**item, "state": "done", "code": None, "ended_at": _iso(), "gist": "Fertig."} for item in helpers]
        told(page, done, "succeeded")
        expect(words(page)).to_have_text("4 Helfer sind fertig")
        still(page)
        page.mouse.move(2, 2)
        shot(page, f"leiste-fertig-{suffix(view)}")
        end(page, computer, helpers)
        expect(bar(page)).to_be_hidden()
        page.wait_for_timeout(500)
        shot(page, f"leiste-weg-{suffix(view)}")
        page.locator("#agentAnswerActivity > details > summary").first.click()
        expect(page.locator(".agent-activity-content .helper-row")).to_have_count(4)
    finally:
        context.close()


def test_scrolling_while_a_helper_reports_moves_all_lines_together(browser, phase4_server):
    context, page = begin(browser, phase4_server, PHONE, helpers=team())
    try:
        # Keep enough room for the page to scroll during the update. The
        # browser can adjust the scroll position while laying out the new line.
        page.evaluate("document.body.style.minHeight = '175vh'")
        first = page.locator(".agent-progress > :not(.agent-current-status)").first
        expect(first).to_be_visible()
        still(page)
        # The page follows its new height to the end first. That scroll would take the wheel's place.
        page.evaluate("() => { window.__rest = { at: '', frames: 0 }; }")
        page.wait_for_function("""() => { const at = `${scrollY} ${document.documentElement.scrollHeight}`, rest = window.__rest;
            rest.frames = at === rest.at ? rest.frames + 1 : 0; rest.at = at; return rest.frames > 20; }""")
        page.mouse.move(160, 170)
        page.mouse.wheel(0, -1000)
        page.wait_for_function("() => scrollY === 0")
        expect(first).to_be_in_viewport()
        first.evaluate("""first => {
            const preview = first.parentNode;
            const insert = preview.insertBefore;
            const y = () => first.getBoundingClientRect().top + scrollY;
            window.positions = [y()];
            preview.insertBefore = function(...args) {
                delete preview.insertBefore;
                const result = insert.apply(this, args);
                const start = scrollY;
                scrollBy({top: 5, behavior: "instant"});
                window.scrolled = scrollY - start;
                const observe = () => {
                    positions.push(y());
                    if (positions.length < 20) requestAnimationFrame(observe);
                };
                requestAnimationFrame(observe);
                return result;
            };
        }""")
        frame(page, "activity", version=1, id="m2/note", step_id="m2", kind="progress", text="Die Liste ist fertig.")
        expect(page.locator(".agent-progress > *", has_text="Die Liste ist fertig.")).to_be_visible()
        page.wait_for_function("() => positions.length >= 20")
        assert page.evaluate("window.scrolled") == 5
        positions = page.evaluate("window.positions")
        assert max(positions) - min(positions) < 0.5, positions
    finally:
        context.close()


@SIZES
@pytest.mark.parametrize("open", [False, True], ids=["zu", "auf"])
def test_no_line_of_the_chat_moves(browser, phase4_server, view, open):
    computer = Team(device())
    context, page = begin(browser, phase4_server, view, computer)
    try:
        page.wait_for_timeout(1200)
        page.evaluate(WATCH)
        page.wait_for_timeout(900)
        helpers = team()
        told(page, helpers)
        still(page)
        if open:
            press(page, ".helper-overview")
            still(page)
        for number, words_ in enumerate(["Nimm auch das Sparkonto dazu.", "Und bitte alles in Euro."], 2):
            # On phones the field opens a second row. At the end of a
            # running chat the page follows that row, never the keystrokes.
            before, height = page.evaluate("() => [scrollY, document.querySelector('.input-section').offsetHeight]")
            page.evaluate("number => { window.__phase = `focus ${number}`; }", number)
            press(page, "#questionInput")
            expect(page.locator("#questionInput")).to_be_focused()
            page.wait_for_function("""() => {
                const field = document.querySelector('.input-section');
                const room = document.querySelector('.container').style.getPropertyValue('--thread-composer-height');
                return (!room || parseFloat(room) === Math.ceil(field.getBoundingClientRect().height))
                    && document.scrollingElement.scrollHeight - innerHeight - scrollY <= 0
                    && window.__at.at(-1)[1] === Math.round(scrollY);
            }""")
            after, expanded = page.evaluate("() => [scrollY, document.querySelector('.input-section').offsetHeight]")
            assert 0 <= after - before <= expanded - height + 1
            page.evaluate("number => { window.__phase = `write ${number}`; }", number)
            page.keyboard.type(words_, delay=10)
            page.evaluate("number => { window.__phase = `send ${number}`; }", number)
            if view == PHONE:
                page.evaluate("""() => document.getElementById('sendButton').addEventListener('click', () => {
                    window.__compact = new Promise(resolve => requestAnimationFrame(() => resolve(App.composer.isCollapsed())));
                }, {once: true})""")
            press(page, "#sendButton")
            if view == PHONE:
                assert page.evaluate("window.__compact"), "the empty field folds before the jump"
            message = page.locator(".agent-user-message", has_text=words_)
            expect(message).to_be_visible()
            page.wait_for_timeout(500)
            page.evaluate("number => { window.__phase = `read ${number}`; }", number)
            frame(page, "activity", version=1, id=f"m{number}/note-{computer.notes[-1][1]['note_id']}", step_id=f"m{number}", kind="progress", text=words_, from_user=True)
            page.wait_for_timeout(300)
            frame(page, "activity", version=1, id=f"m{number}5/note", step_id=f"m{number}5", kind="progress", text=f"Mache ich, das ist Punkt {number} auf meiner Liste.")
            expect(page.locator(".agent-progress-update", has_text=f"Punkt {number} auf meiner Liste")).to_be_visible()
            helpers[number] = {**helpers[number], "state": "done", "gist": "Erledigt.", "ended_at": _iso()}
            told(page, helpers)
            page.wait_for_timeout(1000)
        page.evaluate("() => { window.__phase = 'to and fro'; }")
        for _ in range(3):
            press(page, ".helper-overview")
            page.wait_for_timeout(350)
        lines = page.evaluate(LINES)
        assert len([line for line in lines if len(line[1])]) >= 5, lines
        at = page.evaluate("() => window.__at")
        # Sent, the page goes to the message; the run's lines grow, and it goes on with their
        # end. A list that opens takes room from the end, and there it goes on with it too.
        assert {phase.split()[0] for phase, _ in at[1:]} <= {"focus", "send", "read", "to"}, f"nothing else moves the page: {at}"
        for during in ("focus 2", "send 2", "read 2", "focus 3", "send 3", "read 3", "to and fro"):
            grown = [y for phase, y in at if phase == during]
            assert grown == sorted(grown), f"and never back: {at}"
        assert [line for line in lines if len(line[1]) > 1] == []
        shot(page, f"leiste-nachrichten-{'auf' if open else 'zu'}-{suffix(view)}")
    finally:
        context.close()


LONG = "\n\n".join(f"Absatz {number}. " + "Hier steht, was die Auszüge zeigen und was daraus für die App folgt. " * 3 for number in range(1, 15))


@SIZES
def test_a_reader_at_the_end_keeps_the_line_when_the_bar_goes(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, helpers=team())
    try:
        opened(page, 4)
        told(page, [{**item, "state": "done", "ended_at": _iso()} for item in team()], "succeeded")
        frame(page, "delta", text=LONG)
        expect(page.locator("#agentAnswerBody")).to_contain_text("Absatz 14.")
        page.wait_for_timeout(1500)
        page.evaluate("() => scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(300)
        last = "() => Math.round([...document.querySelectorAll('#agentAnswerBody p')].at(-1).getBoundingClientRect().bottom)"
        bottom = page.evaluate(last)
        assert bottom <= page.locator(".chat-input-container").bounding_box()["y"], "nothing of the answer is under the rows"
        page.evaluate("""last => { const at = eval(last); window.__tops = {}; window.__phase = 'begins';
          const look = () => { (window.__tops[window.__phase] ||= new Set()).add(at()); requestAnimationFrame(look); }; look(); }""", last)
        for number in range(4):
            page.evaluate("number => { window.__phase = `click ${number}`; }", number)
            press(page, ".helper-overview")
            page.wait_for_timeout(350)
        page.evaluate("() => { window.__phase = 'goes'; App.helperBar.follow(null); }")
        page.wait_for_timeout(500)
        tops = page.evaluate("() => Object.fromEntries(Object.entries(window.__tops).map(([phase, tops]) => [phase, [...tops]]))")
        assert {top for seen in tops.values() for top in seen} == {bottom}, tops
    finally:
        context.close()


@SIZES
def test_the_bar_is_right_whatever_becomes_of_the_run(browser, phase4_server, view):
    computer = Team(device())
    context, page = begin(browser, phase4_server, view, computer, helpers=team())
    try:
        run, asked = page.evaluate("() => App.runRegistry.visible().runId"), sent(page)
        chat = asked["chat_id"]
        opened(page, 4)
        # Another chat has no helpers; back in this one they stand there at once, open as they were.
        page.evaluate("() => App.runRegistry.clearVisible()")
        expect(bar(page)).to_be_hidden()
        page.evaluate("id => App.runRegistry.show(id)", run)
        expect(page.locator("#helperBar .helper-row:visible")).to_have_count(4)
        # Read again by a page that knows nothing of the run.
        computer.goes_on[chat] = {"id": TURN, "question": QUESTION, "client_request_id": asked["client_request_id"], "position": 1, "attachments": [],
                                  "agent_settings": {"selection": {"model_id": OPUS, "reasoning_effort": "default"}, "file_ids": []}}
        page.add_init_script("window.__refuse = { status: 409, error: 'x', code: 'request_running', recoverable: true, recovery_state: 'running' };")
        computer.live[chat] = [("accepted", {"chat_id": chat, "turn_id": TURN}), ("activity", {"version": 1, "id": "call-1/tool", "kind": "tool", "name": "delegate", "status": "running", "helpers": team()})]
        page.reload()
        expect(page.locator("#helperBar .helper-row:visible")).to_have_count(4)
        expect(words(page)).to_have_text("1 von 4 fertig")
        # Its computer goes away and comes back.
        page.evaluate("() => { window.__back = window.__refuse; window.__refuse = { status: 503, error: 'x', code: 'device_offline' }; }")
        computer.devices[0]["online"] = False
        expect(words(page)).to_have_text("4 Helfer · keine Verbindung", timeout=30000)
        expect(page.locator("#helperBar .spinner")).to_have_count(0)
        shot(page, f"leiste-weg-vom-netz-{suffix(view)}")
        page.evaluate("() => { window.__refuse = window.__back; }")
        computer.devices[0]["online"] = True
        expect(words(page)).to_have_text("1 von 4 fertig", timeout=30000)
        # Stopped: the bar goes with the run.
        page.get_by_role("button", name="Antwort stoppen").click()
        expect(bar(page)).to_be_hidden()
    finally:
        context.close()


@SIZES
def test_the_next_message_begins_without_helpers(browser, phase4_server, view):
    computer = Team(device())
    context, page = begin(browser, phase4_server, view, computer, helpers=team())
    try:
        end(page, computer, team())
        expect(bar(page)).to_be_hidden()
        page.evaluate("() => { window.__frame = null; }")
        ask(page, "Und jetzt noch das Sparkonto.")
        frame(page, "accepted", chat_id=sent(page)["chat_id"], turn_id=f"{0xda:032x}", status="accepted")
        frame(page, "activity", version=1, id="m1/note", kind="progress", text="Ich nehme es dazu.")
        expect(page.locator("#threadAskText")).to_contain_text("Und jetzt noch das Sparkonto.")
        page.wait_for_timeout(400)
        expect(bar(page)).to_be_hidden()
        told(page, [helper(ONE, "Sparkonto einlesen", "claude")])
        expect(words(page)).to_have_text("1 Helfer arbeitet")
        expect(page.locator("#helperBarList")).to_be_hidden()
    finally:
        context.close()


@SIZES
def test_the_bar_beside_everything_else_over_the_field(browser, phase4_server, view):
    name = suffix(view)
    computer = Team(device())
    context, page = begin(browser, phase4_server, view, computer, helpers=team())
    try:
        page.locator("#questionInput").fill("Nimm auch das Sparkonto dazu, und rechne alles in Euro um.")
        still(page)
        shot(page, f"leiste-tippen-{name}")
        # A message waits in its row over the field, with the helpers under it.
        page.locator("#sendButton").click()
        expect(page.locator(".agent-user-message")).to_have_count(1)
        opened(page, 4)
        frame(page, "hold", hold={**PLAIN, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_be_visible()
        page.wait_for_timeout(800)
        shot(page, f"leiste-frage-{name}")
        over, under = card.bounding_box(), page.locator(".chat-input-container").bounding_box()
        assert over["y"] >= 0 and over["y"] + over["height"] <= under["y"], "the question stands whole over the field"
        assert page.locator("#helperBarList").bounding_box()["height"] <= 130
        fitted(page)
        card.get_by_role("button", name="Nein", exact=True).click()
        expect(card).to_have_count(0)
        expect(bar(page)).to_be_visible()
    finally:
        context.close()


@VIEWS
def test_many_helpers_scroll_in_the_rows(browser, phase4_server, view):
    many = [helper(f"{0x100 + number:032x}", f"Auszug {number} lesen und prüfen", "chatgpt" if number % 3 == 0 else "claude",
                   "done" if number < 4 else "queued" if number > 9 else "running", gist="Fertig gelesen.",
                   step={"kind": "tool", "name": "vm_read_file", "status": "running", "path": f"auszug-{number}.pdf"}) for number in range(1, 13)]
    context, page = begin(browser, phase4_server, view, helpers=many)
    try:
        opened(page, 12)
        listed = page.locator("#helperBarList")
        still(page)
        before = page.evaluate("() => scrollY")
        shot(page, f"leiste-zwoelf-{suffix(view)}")
        box = listed.bounding_box()
        assert box["height"] <= view[1] * .4
        page.mouse.move(box["x"] + 60, box["y"] + 60)
        page.mouse.wheel(0, 5000)
        expect(listed).to_have_class(re.compile("is-cut-top"))
        page.mouse.wheel(0, 800)
        page.wait_for_timeout(300)
        assert page.evaluate("() => scrollY") == before, "the page under it stays where it is"
        shot(page, f"leiste-zwoelf-ende-{suffix(view)}")
        # The keyboard reaches the last one as well.
        page.locator("#helperBar .helper-row").last.focus()
        expect(page.locator("#helperBar .helper-row").last).to_be_in_viewport()
        fitted(page)
    finally:
        context.close()


@pytest.mark.parametrize("view", [PHONE, PHONE_DARK], ids=suffix)
def test_in_the_app_the_bar_stands_over_the_native_field(browser, phase4_server, view):
    # An installed app that does not draw the helpers itself keeps the bar of the page
    # (test_ios_navigation.py has the one that does).
    before = host(native_chat=True) + "consensNative.capabilities = consensNative.capabilities.filter(name => name !== 'chat-helpers');"
    context, page = open_app(browser, phase4_server, Team(device()), view, handheld=True, before=before)
    try:
        page.wait_for_function("() => document.documentElement.classList.contains('native-chat') && snapshots.at(-1)?.surface === 'start'")
        pick(page, OPUS)
        page.wait_for_function("() => snapshots.at(-1).menus && document.querySelector('#composerModelPicker.own-plan')")
        assert command(page, "edit", text=QUESTION)
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        assert command(page, "send", text=QUESTION)
        page.wait_for_function("() => Boolean(window.__frame)")
        frame(page, "accepted", chat_id=sent(page)["chat_id"], turn_id=TURN, status="accepted")
        page.wait_for_function("() => snapshots.at(-1).surface === 'thread'")
        before = page.evaluate("() => snapshots.at(-1).trayHeight")
        told(page, team())
        expect(words(page)).to_have_text("1 von 4 fertig")
        still(page)
        # The app keeps its own field clear of the bar.
        page.wait_for_function("before => snapshots.at(-1).trayHeight >= before + 44", arg=before)
        shot(page, f"leiste-app-zu-{suffix(view)}")
        opened(page, 4)
        page.wait_for_function("before => snapshots.at(-1).trayHeight >= before + 200", arg=before)
        shot(page, f"leiste-app-auf-{suffix(view)}")
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (940, 780, "light"), PHONE_DARK], ids=suffix)
def test_one_click_shows_progress_and_retries_in_place(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, helpers=team()[:1])
    try:
        still(page)
        line = bar(page).locator(".helper-bar-line")
        expect(bar(page).locator(".helper-overview")).to_be_hidden()
        shot(page, f"direkt-{view[0]}-leiste-{suffix(view)}")
        waiting = []
        pattern = f"**/{ONE}/conversation*"
        page.route(pattern, lambda route: waiting.append(route))
        line.focus()
        line.evaluate("""node => {
          let start;
          node.addEventListener('click', () => { start = performance.now(); }, { capture: true });
          node.addEventListener('click', () => { window.__first = document.querySelector('.helper-window')?.offsetWidth &&
            document.querySelector('#helperDialogTitle')?.textContent && performance.now() - start; });
        }""")
        page.keyboard.press("Enter")
        window = reading(page, "Kontoauszüge einlesen")
        expect(window).to_be_visible()
        assert 0 < page.evaluate("window.__first") < 100
        loading = window.locator(".helper-loading")
        expect(loading).to_be_visible()
        expect(window.locator(".helper-retry")).to_be_hidden()
        expect(window.locator(".helper-state")).to_have_text("Fertig")
        expect(window.locator(".helper-hint")).to_contain_text("Dein Rechner hat den Verlauf noch nicht gesendet.", timeout=6000)
        shot(page, f"direkt-{view[0]}-laden-{suffix(view)}")
        box = window.locator(".helper-window").bounding_box()
        assert len(waiting) == 1
        if view == DESKTOP:
            expect(window.locator(".helper-note").first).to_have_text("Dein Rechner hat nicht rechtzeitig geantwortet.", timeout=18000)
        else:
            waiting[0].fulfill(status=503, json={"code": "device_offline"})
        retry = window.get_by_role("button", name="Erneut versuchen")
        expect(retry).to_be_visible()
        expect(loading).to_be_hidden()
        shot(page, f"direkt-{view[0]}-fehler-{suffix(view)}")
        page.unroute(pattern)
        retry.click()
        expect(window.locator(".helper-answer")).to_contain_text("312 Buchungen")
        expect(loading).to_be_hidden()
        expect(retry).to_be_hidden()
        assert window.locator(".helper-window").bounding_box() == box
        shot(page, f"direkt-{view[0]}-inhalt-{suffix(view)}")
    finally:
        context.close()


def test_code_failure_and_switching_with_a_draft(browser, phase4_server):
    helpers = team()
    context, page = begin(browser, phase4_server, PHONE, helpers=helpers)
    try:
        url = page.evaluate("JSON.parse(document.querySelector('#laterGroups').dataset.groups).find(g => g.name === 'helper-window').scripts[0]")
        page.route("**" + url, lambda route: route.abort())
        bar(page).locator(".helper-bar-line").click()
        window = reading(page, "Oberfläche bauen")
        expect(window.get_by_text("Die Helferansicht konnte nicht geladen werden.", exact=False)).to_be_visible()
        expect(window.locator(".helper-loading")).to_be_hidden()
        page.unroute("**" + url)
        window.get_by_role("button", name="Erneut versuchen").click()
        expect(window.locator(".helper-activity")).to_contain_text("auswertung.js")
        window.locator(".helper-write input").fill("Bitte zuerst die Tabelle.")
        window.locator(".helper-switch").first.click()
        expect(page.locator(".helper-answer")).to_contain_text("312 Buchungen")
        shot(page, "direkt-wechsel")
        page.locator(".helper-switch").nth(2).click()
        expect(window.locator(".helper-write input")).to_have_value("Bitte zuerst die Tabelle.")
    finally:
        context.close()


@pytest.mark.parametrize("kind", ["running", "failed", "question"])
def test_direct_open_single_helper(browser, phase4_server, kind):
    computer = Team(device())
    item = team()[2]
    if kind == "failed":
        item = team()[1]
        computer.turns[item["id"]] = [turn(12, "Sortiere die Tabelle.", "Bis März sortiert.", "chatgpt",
                                           status="failed", client_request_id=item["request"])]
    if kind == "question":
        item["waiting"] = True
        computer.goes_on[item["id"]] = {"id": "r", "client_request_id": item["request"], "question": "Erstelle das Formular.",
                                         "hold": {**PLAIN, "at": _iso()}}
    context, page = begin(browser, phase4_server, PHONE, computer, helpers=[item])
    try:
        line = bar(page).locator(".helper-bar-line")
        line.press("Enter")
        window = reading(page, item["title"])
        expect(window.locator(".helper-switches")).to_be_hidden()
        expect(window.locator(".helper-body")).to_be_focused()
        if kind == "failed":
            expect(window.locator(".helper-answer")).to_have_text("Bis März sortiert.")
        elif kind == "question":
            expect(window.locator(".agent-hold-card")).to_contain_text(PLAIN["request"])
        else:
            expect(window.locator(".helper-activity")).to_contain_text("auswertung.js")
        page.keyboard.press("Escape")
        expect(line).to_be_focused()
        expect(bar(page).locator(".helper-bar-list")).to_be_hidden()
    finally:
        context.close()
