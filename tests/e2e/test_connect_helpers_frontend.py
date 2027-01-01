"""Helpers of a chat on the user's computer in the built page (docs/connect.md):
their rows while they work, and the window a row opens."""
import hashlib
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, OPUS, PHONE, PHONE_DARK, SAVED, Computer, _iso, _json, ask, at_rest, device, frame, open_app, phase4_server, pick, reading, shot, suffix, turn)

from app.services import agent_audit

ONE, TWO, THREE, FOUR = (f"{number:032x}" for number in (0xe1, 0xe2, 0xe3, 0xe4))
STATEMENTS = "Lies die sechs Kontoauszüge und gib mir alle Buchungen als Tabelle."


def test_helper_panel_waits_for_a_replacement_animation(browser):
    page = browser.new_page()
    try:
        page.set_content('<aside id="connectPanel"></aside>')
        panel = page.locator("#connectPanel")
        panel.evaluate("""node => {
            const original = node.getAnimations.bind(node);
            const first = node.animate({ opacity: [0, 1] }, 10000);
            node.getAnimations = options => {
                node.getAnimations = original;
                queueMicrotask(() => {
                    first.cancel();
                    window.replacement = node.animate({ opacity: [0, 1] }, 100);
                });
                return original(options);
            };
        }""")
        at_rest(panel)
        assert page.evaluate("replacement.playState") == "finished"
    finally:
        page.close()


def helper(id, title, provider, state="running", **more):
    done = state in ("done", "failed")
    return {"id": id, "request": f"ask-{id[-2:]}", "title": title, "provider": provider, "state": state,
            "label": {"claude": "Claude Opus 5.6", "chatgpt": "GPT-5.6 Sol", "consens": "Gemini 3 Pro"}[provider], "since": _iso(minutes=-3, seconds=-12),
            "ended_at": _iso(minutes=-1, seconds=-24) if done else None, "step": None, "gist": "", "code": None, **more}


# Made when a test begins, so that the clocks in it say what they should.
def team():
    return [helper(ONE, "Kontoauszüge einlesen", "claude", "done", gist="312 Buchungen aus 6 PDF-Dateien erkannt"),
            helper(TWO, "Buchungen in Gruppen einteilen", "chatgpt", "failed", code="limit_reached", resets_at=_iso(hours=1)),
            helper(THREE, "Oberfläche bauen", "claude", step={"kind": "tool", "name": "vm_write_file", "status": "running", "path": "src/auswertung.js"}),
            helper(FOUR, "Abos und Fixkosten finden", "chatgpt", step={"kind": "tool", "name": "web_search", "status": "running", "queries": ["Abo erkennen"]})]


class Team(Computer):
    """A computer whose helpers can be read, followed and stopped."""

    def __init__(self, *devices, **more):
        super().__init__(*devices, chats=CHATS, saved=SAVED, turns={
            ONE: [turn(0xd1, STATEMENTS, "312 Buchungen aus **6 PDF-Dateien** erkannt.\n\n- Januar bis Juni\n- 9 Zeilen sind unklar", "claude", client_request_id="ask-e1")]}, **more)
        self.live = {THREE: [("activity", {"version": 1, "id": "n/note", "kind": "progress", "text": "Ich baue zuerst die Übersicht."}),
                             ("activity", {"version": 1, "id": "w/tool", "kind": "tool", "name": "vm_write_file", "status": "running", "path": "src/auswertung.js"})]}
        self.stopped, self.notes, self.told, self.goes_on = [], [], [], {}

    def reach(self, route):
        parts = urlsplit(route.request.url).path.split("/")
        # A test can take the computer away while the page still asks.
        online = any(device["online"] for device in self.devices[:1])
        id = next((item for item in parts if item in self.live), None) if online else None
        if id and parts[-1] == "conversation":
            self.calls.append((route.request.method, "/".join(parts)))
            return _json(route, {"status": "success", "chat_id": id, "turns": self.turns.get(id, []), "has_more": False, "next_cursor": None, "running": self.goes_on.get(id) or {
                "id": "r", "question": "Baue die Oberfläche.", "client_request_id": f"ask-{id[-2:]}"}})
        if id and parts[-1] == "live":
            frames = [{"type": kind, "seq": number, "data": data} for number, (kind, data) in enumerate(self.live[id], 1)]
            after = int(re.search(r"after=(\d+)", route.request.url)[1])
            return _json(route, {"known": True, "done": id in self.stopped, "more": False, "last_seq": len(frames), "events": frames[after:]})
        if parts[-1] == "notes" and online:
            self.told.append(("/".join(parts[:-1]), route.request.post_data_json))
            self.notes.append((id, route.request.post_data_json))
            return _json(route, {"status": "added", "id": route.request.post_data_json["note_id"], "now": False})
        if id and parts[-1] == "stop":
            self.stopped.append(id)
            ended = turn(0xd3, "Baue die Oberfläche.", "Die Übersicht steht.", "claude", client_request_id=f"ask-{id[-2:]}", status="failed", error_code="cancelled")
            self.live[id].append(("error", {"error": "x", "code": "cancelled", "recoverable": True, "saved_answer": {"turn": ended}}))
        return super().reach(route)


def told(page, helpers, status="running"):
    frame(page, "activity", version=1, id="call-1/tool", kind="tool", name="delegate", status=status, helpers=helpers)


def opened(page, count):
    """The helpers' rows over the field, on the click that shows them."""
    page.locator("#helperBar .helper-overview").click()
    rows = page.locator("#helperBar .helper-row")
    expect(rows).to_have_count(count)
    page.locator("#helperBar:not(.is-moving)").wait_for()
    return rows


def begin(browser, server, view, computer, helpers=None):
    helpers = team() if helpers is None else helpers
    context, page = open_app(browser, server, computer, view)
    pick(page, OPUS)
    ask(page, "Bau mir aus meinen Kontoauszügen eine kleine App, die zeigt, wofür ich mein Geld ausgebe.")
    frame(page, "accepted", status="accepted")
    frame(page, "activity", version=1, id="m1/note", kind="progress",
          text="Das lässt sich gut aufteilen. Die Auszüge lesen und die App bauen läuft gleichzeitig.")
    told(page, helpers)
    return context, page, opened(page, len(helpers)) if len(helpers) > 1 else page.locator("#helperBar .helper-bar-line")


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_every_helper_has_a_row_and_opens(browser, phase4_server, view):
    computer, helpers = Team(device()), team()
    helpers[0]["read_only"] = True
    context, page, rows = begin(browser, phase4_server, view, computer, helpers)
    try:
        if view[0] > 700:
            # The running chat gets its permanent id before the helpers start.
            row = page.locator("#bookmarksContainer .run-entry")
            expect(row).to_have_attribute("data-task", "running")
            expect(row.locator(".chat-sign.spinner")).to_be_visible()
        expect(rows.nth(0)).to_contain_text("Nur Lesezugriff")
        expect(rows.nth(2)).not_to_contain_text("Nur Lesezugriff")
        expect(rows.nth(0)).to_contain_text("312 Buchungen aus 6 PDF-Dateien erkannt")
        expect(rows.nth(0).locator(".helper-time")).to_have_text("1:48")
        expect(rows.nth(0).get_by_role("img", name="Fertig")).to_be_visible()
        expect(rows.nth(1)).to_contain_text("aufgebraucht")
        expect(rows.nth(2)).to_contain_text("auswertung.js")
        expect(rows.nth(2).locator(".helper-time")).to_have_text(re.compile(r"^3:\d\d$"))
        expect(page.locator(".agent-progress .agent-current-status")).to_have_text("Wartet auf 2 Helfer…")
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
        if view[2] == "light":  # the agent's own words come in after six seconds, once is enough a size
            expect(page.locator(".agent-progress-update")).to_be_visible(timeout=9000)
        page.evaluate("() => Promise.all(document.querySelector('.agent-progress').getAnimations({ subtree: true }).filter(motion => motion.effect.getTiming().iterations === 1).map(motion => motion.finished))")
        shot(page, f"helfer-{suffix(view)}")
        # What one of them does changes its row and nothing around it.
        places = "() => [...document.querySelectorAll('.agent-progress > *, #helperBar .helper-row')].map(node => node.getBoundingClientRect().top)"
        before = page.evaluate(places)
        told(page, [*helpers[:2], {**helpers[2], "step": {"kind": "tool", "name": "vm_exec", "status": "running", "command": "npm test"}},
                    helper(FOUR, "Abos und Fixkosten finden", "chatgpt", "done", gist="11 Abos, 214 € im Monat")])
        expect(rows.nth(3)).to_contain_text("11 Abos")
        expect(page.locator(".agent-progress .agent-current-status")).to_have_text("Wartet auf einen Helfer…")
        assert page.evaluate(places) == before
        assert not page.evaluate("App.later.ready('helper-window')")
        assert not any(ONE in path and path.endswith("/conversation") for _, path in computer.calls)
        # One that is done: what it was asked and what it found.
        rows.nth(0).click()
        window = reading(page, "Kontoauszüge einlesen")
        expect(window.locator(".helper-label")).to_contain_text("Nur Lesezugriff")
        expect(window.locator(".helper-answer li")).to_have_count(2)
        expect(window.get_by_role("button", name="Helfer stoppen")).to_be_hidden()
        window.get_by_text("Aufgabe", exact=True).click()
        expect(window.get_by_text(STATEMENTS)).to_be_visible()
        shot(page, f"helfer-fertig-{suffix(view)}")
        # Tab leaves nothing out, and goes round inside a window. Beside the chat it leads on to the page.
        beside = view[0] >= 1200
        window.get_by_role("button", name="Leiste schließen" if beside else "Dialog schließen").focus()
        reached = []
        for _ in range(7 if beside else 12):
            page.keyboard.press("Tab")
            reached.append(page.evaluate("() => document.activeElement.closest('.helper-window, #connectPanel') ? document.activeElement.textContent.trim() : null"))
        assert None not in reached and "Aufgabe" in reached
        page.keyboard.press("Escape")
        expect(window).to_be_hidden()
        # One at work: what it does, its words as they come, and Stop.
        rows.nth(2).click()
        window = reading(page, "Oberfläche bauen")
        expect(window.locator(".helper-activity")).to_contain_text("auswertung.js")
        surface = window.locator(".helper-window")
        at_rest(window)
        size = surface.bounding_box()
        computer.live[THREE].append(("delta", {"text": "Die Übersicht steht. "}))
        expect(window.locator(".helper-answer")).to_contain_text("Die Übersicht steht.")
        assert surface.bounding_box() == size, "words that come in never move its edges"
        # A message to it, as into any run.
        field = window.get_by_role("textbox", name="Dem Helfer schreiben")
        field.fill("Lass den Dezember weg.")
        shot(page, f"helfer-schreiben-{suffix(view)}")
        field.press("Enter")
        message = window.locator(".agent-user-message")
        expect(message.locator(".agent-user-message-text")).to_have_text("Lass den Dezember weg.")
        expect(message.locator(".agent-user-message-state")).to_contain_text("Wird vor dem nächsten Schritt gelesen")
        [(told_to, note)] = computer.notes
        assert (told_to, note["text"]) == (THREE, "Lass den Dezember weg.")
        assert surface.bounding_box() == size
        shot(page, f"helfer-nachricht-{suffix(view)}")
        computer.live[THREE] += [
            ("activity", {"version": 1, "id": f"m2/note-{note['note_id']}", "kind": "progress", "text": "Lass den Dezember weg.", "from_user": True}),
            ("activity", {"version": 1, "id": "m4/note-00000000000a", "kind": "progress", "text": "Bitte in Euro.", "from_agent": True})]
        expect(message).to_have_count(2)
        expect(message.locator(".agent-user-message-state")).to_have_count(0)
        expect(message.nth(1).locator(".agent-user-message-by")).to_have_text("Agent")
        shot(page, f"helfer-arbeitet-{suffix(view)}")
        # One sent while it writes its answer stands under the words, over the field, however far they go on.
        computer.live[THREE].append(("delta", {"text": "Die Übersicht steht. " * 80}))
        expect(window.locator(".helper-answer")).to_contain_text("steht. Die Übersicht steht.")
        field.fill("Und größere Zahlen.")
        field.press("Enter")
        late = window.locator(".helper-waiting .agent-user-message")
        expect(late.locator(".agent-user-message-state")).to_contain_text("Wird vor dem nächsten Schritt gelesen")
        late.evaluate("node => Promise.all(node.getAnimations().map(motion => motion.finished))")
        stands, foot = late.bounding_box(), window.locator(".helper-foot").bounding_box()
        assert 20 <= foot["y"] - stands["y"] - stands["height"] <= 44, "right over the field"
        end = window.locator(".helper-answer").evaluate("node => node.getBoundingClientRect().bottom")
        assert end <= stands["y"], "and over none of the words"
        shot(page, f"helfer-spaete-nachricht-{suffix(view)}")
        computer.live[THREE].append(("delta", {"text": "Es kommt noch mehr. " * 80}))
        expect(window.locator(".helper-answer")).to_contain_text("noch mehr. Es kommt noch mehr.")
        assert late.bounding_box() == stands
        computer.live[THREE] += [("activity", {"version": 1, "id": "m5/retract", "kind": "status", "status": "working", "clear_response": True}),
            ("activity", {"version": 1, "id": f"m5/note-{computer.notes[-1][1]['note_id']}", "kind": "progress", "text": "Und größere Zahlen.", "from_user": True})]
        expect(late).to_have_count(0)
        expect(window.locator(".helper-activity .agent-user-message")).to_have_count(3)
        window.get_by_role("button", name="Helfer stoppen").click()
        expect(window.get_by_role("button", name="Helfer stoppen")).to_be_hidden()
        assert computer.stopped == [THREE]
    finally:
        context.close()


MANY = ["Kontoauszüge einlesen", "Buchungen in Gruppen einteilen", "Oberfläche bauen", "Abos und Fixkosten finden", "Diagramme zeichnen", "Beträge nachrechnen",
        "Texte schreiben", "Fehler suchen", "Export als Tabelle bauen"]


@pytest.mark.parametrize("view", [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark"), (320, 640, "light"), (320, 640, "dark")],
                         ids=lambda view: f"{view[0]}-{view[2]}")
def test_many_helpers_and_one_that_goes_on(browser, phase4_server, view):
    name = f"{view[0]}-{'dunkel' if view[2] == 'dark' else 'hell'}"
    fits = "() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"
    computer = Team(device())
    first = helper(ONE, MANY[0], "claude", "done", gist="312 Buchungen aus 6 PDF-Dateien erkannt", wakes=True)
    helpers = [first, *(helper(f"{0xe1 + index:032x}", title, "chatgpt" if index % 2 else "claude", "queued" if index > 6 else "running", waiting=index == 6)
                        for index, title in enumerate(MANY) if index)]
    context, page, rows = begin(browser, phase4_server, view, computer, helpers)
    try:
        # All of them are there to scroll, and the line under them says that one waits.
        listed = page.locator("#helperBarList")
        expect(page.locator("#helperBar .helper-bar-words")).to_have_text("Ein Helfer wartet auf dich")
        assert listed.evaluate("node => node.scrollHeight > node.clientHeight + 40")
        expect(listed).to_have_class(re.compile("is-cut-bottom"))
        assert page.evaluate(fits)
        shot(page, f"viele-{name}")
        # The page still glides to the end of the answer it follows.
        page.wait_for_function("() => Math.abs(document.scrollingElement.scrollHeight - innerHeight - scrollY) < 1")
        page_at = page.evaluate("() => scrollY")
        rows.nth(8).scroll_into_view_if_needed()
        expect(listed).to_have_class(re.compile("is-cut-top"))
        assert page.evaluate("() => scrollY") == page_at
        shot(page, f"viele-unten-{name}")
        # One that is done goes on with a message.
        rows.nth(0).click()
        window = reading(page, MANY[0])
        expect(window.locator(".helper-answer li")).to_have_count(2)
        expect(window.get_by_role("button", name="Helfer stoppen")).to_have_count(0)
        field = window.get_by_role("textbox", name="Dem Helfer schreiben")
        field.fill("Klär auch die 9 unklaren Zeilen.")
        shot(page, f"fertig-schreiben-{name}")
        field.press("Enter")
        expect(window.locator(".helper-waiting .agent-user-message-text")).to_have_text("Klär auch die 9 unklaren Zeilen.")
        assert [note["text"] for _, note in computer.notes] == ["Klär auch die 9 unklaren Zeilen."]
        assert ONE in computer.told[0][0] and "ask-e1" in computer.told[0][0]
        again = {**first, "request": "ask-e1-again", "state": "running", "since": _iso(), "ended_at": None, "gist": "", "wakes": False}
        computer.goes_on[ONE] = {"id": "r2", "question": "Klär auch die 9 unklaren Zeilen.", "client_request_id": "ask-e1-again", "asked_by": "user"}
        computer.live[ONE] = [("activity", {"version": 1, "id": "n1/note", "kind": "progress", "text": "Ich sehe mir die Zeilen einzeln an."}),
                              ("delta", {"text": "Sieben davon sind Rückbuchungen."})]
        frame(page, "activity", version=1, id="helper-2/tool", kind="tool", name="delegate", status="running", helpers=[again])
        expect(window.locator(".helper-round")).to_have_count(2)
        expect(window.locator(".helper-earlier .helper-answer li")).to_have_count(2)
        expect(window.locator(".helper-earlier .agent-user-message-text")).to_have_text("Klär auch die 9 unklaren Zeilen.")
        expect(window.locator(".agent-user-message")).to_have_count(1)
        expect(window.locator(".agent-user-message-by")).to_have_count(0)
        expect(window.locator(".helper-body > .helper-answer")).to_contain_text("Rückbuchungen")
        expect(window.get_by_role("button", name="Helfer stoppen")).to_be_visible()
        assert page.evaluate(fits)
        shot(page, f"weiter-{name}")
        page.keyboard.press("Escape")
        expect(window).to_be_hidden()
        expect(rows).to_have_count(9)  # still one row for it
        # What helpers wrote to each other stands in the history, folded.
        letters = [{"from": 1, "from_title": MANY[0], "to": 3, "to_title": MANY[2], "text": "Die Spalte mit dem Betrag heißt jetzt amount_cents.", "at": _iso()},
                   {"from": 3, "from_title": MANY[2], "to": 1, "to_title": MANY[0], "text": "Danke, ich rechne sie in der Anzeige um.", "at": _iso()}]
        done = [{**item, "state": "done", "ended_at": _iso(), "waiting": False, "wakes": False} for item in [again, *helpers[1:]]]
        saved = turn(0xd9, "Bau mir eine App", "Fertig.", "claude", agent_activity=[
            {"version": 1, "id": "call-1/tool", "kind": "tool", "name": "delegate", "status": "succeeded", "helpers": [{**first, "wakes": False}, *done[1:]]},
            {"version": 1, "id": "letters-1/tool", "kind": "tool", "name": "helper_messages", "status": "succeeded", "messages": letters},
            {"version": 1, "id": "helper-2/tool", "kind": "tool", "name": "delegate", "status": "succeeded", "helpers": done[:1]}])
        # While it goes on one line says how the newest begins, and its place never moves.
        letter = {"version": 1, "id": "letters-1/tool", "kind": "tool", "name": "helper_messages", "status": "succeeded"}
        frame(page, "activity", **letter, messages=letters[:1])
        talk = page.locator(".agent-progress > .agent-letters")
        expect(talk.locator(".agent-letters-words")).to_have_text(letters[0]["text"])
        # A follow animation can still be moving the viewport after the text arrives.
        page.wait_for_function("""() => {
            const now = document.querySelector('.agent-progress > .agent-letters').getBoundingClientRect().top;
            if (window.lettersTop !== now) {
                window.lettersTop = now;
                window.lettersAt = performance.now();
            }
            return performance.now() - window.lettersAt >= 150;
        }""")
        place = talk.bounding_box()
        frame(page, "activity", **letter, messages=letters)
        expect(talk.locator(".agent-letters-words")).to_have_text(letters[1]["text"])
        expect(talk.locator(".agent-letters-more")).to_have_text("2 Nachrichten")
        now = talk.bounding_box()
        assert (now["y"], now["height"]) == (place["y"], place["height"])
        assert page.evaluate(fits)
        shot(page, f"nachrichten-live-{name}")
        talk.locator("summary").click()
        expect(talk.locator(".agent-user-note")).to_have_count(2)
        expect(talk.get_by_text("amount_cents")).to_be_visible()
        page.wait_for_timeout(300)
        shot(page, f"nachrichten-live-offen-{name}")
        frame(page, "activity", version=1, id="helper-2/tool", kind="tool", name="delegate", status="succeeded", helpers=[{**done[0], "gist": "Sieben der neun Zeilen sind Rückbuchungen, zwei bleiben offen und stehen in der Liste."}])
        report = page.locator(".agent-progress > .agent-letters", has_text="hat berichtet")
        expect(report.locator(".agent-letters-words")).to_contain_text("Sieben der neun")
        assert page.evaluate(fits)
        shot(page, f"bericht-live-{name}")
        report.locator("summary").click()
        report.locator(".helper-row").click()
        expect(window).to_be_visible()
        page.keyboard.press("Escape")
        expect(window).to_be_hidden()
        frame(page, "delta", text="Fertig.")
        frame(page, "final", status="success", response="Fertig.", turn=saved)
        page.evaluate("() => window.__end()")
        page.locator("#agentAnswerActivity > details > summary").first.click()
        history = page.locator(".agent-activity-content")
        line = history.locator(".agent-letters")
        expect(line.locator(".agent-letters-more")).to_have_text("2 Nachrichten")
        expect(history.get_by_text("amount_cents")).to_have_count(0)
        shot(page, f"verlauf-{name}")
        line.locator("summary").click()  # on a phone it is larger than its words
        expect(history.get_by_text("amount_cents")).to_be_visible()
        expect(history.get_by_text(f"{MANY[2]} → {MANY[0]}")).to_be_visible()
        assert page.evaluate(fits)
        shot(page, f"nachrichten-{name}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_finished_helpers_can_be_hidden_without_losing_their_history(browser, phase4_server, view):
    done = team()[:1]
    context, page, rows = begin(browser, phase4_server, view, Team(device()), done)
    try:
        told(page, done, "succeeded")
        frame(page, "delta", text="Fertig.")
        expect(page.locator("#helperBar .helper-bar-words")).to_have_text("1 Helfer ist fertig")
        expect(page.locator("#helperBar .helper-overview")).to_be_hidden()
        page.locator("#helperBar:not(.is-moving)").wait_for()
        shot(page, f"helfer-ausblenden-{suffix(view)}")
        page.get_by_role("button", name="Fertige Helfer ausblenden").click()
        expect(page.locator("#helperBar")).to_be_hidden()
        frame(page, "delta", text=" Noch eine Zeile.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Noch eine Zeile.")
        expect(page.locator("#helperBar")).to_be_hidden()
        saved = turn(0xd9, "Bau mir eine App", "Fertig.", "claude", agent_activity=[
            {"version": 1, "id": "call-1/tool", "kind": "tool", "name": "delegate", "status": "succeeded", "helpers": done}])
        frame(page, "final", status="success", response="Fertig.", turn=saved)
        page.evaluate("() => window.__end()")
        expect(page.locator("#helperBar")).to_be_hidden()
        page.locator("#agentAnswerActivity > details > summary").first.click()
        kept = page.locator(".agent-activity-content .helper-row")
        expect(kept).to_have_count(1)
        kept.click()
        expect(reading(page, "Kontoauszüge einlesen").locator(".helper-answer")).to_contain_text("312 Buchungen")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_helper_whose_work_was_checked_says_so(browser, phase4_server, view):
    """The agent had another model read it (connect/helper_review.mjs): a step of the answer, and the review with the helper."""
    done = team()[:1]
    computer = Team(device())
    answer = computer.turns[ONE][0]["assistant_response"]
    claims, unplaced, _ = agent_audit.place_marks(answer, [("OpenAI", [{"quote": "9 Zeilen sind unklar", "kind": "doubtful", "note": "Es sind elf."}], False)])
    digest = hashlib.sha256(answer.encode()).hexdigest()
    computer.turns[ONE][0]["agent_review"] = {
        "version": 1, "mode": "audit", "status": "succeeded", "source": "plan", "request_id": "r1", "answer_hash": digest, "answer_version": 1, "comparisons": [],
        "created_at": _iso(), "for_agent": True, "versions": [{"id": 1, "text": answer, "hash": digest}],
        "audit": {"reviewers": [{"provider": "openai", "provider_label": "OpenAI", "model": {"model": "gpt-5.6-sol", "label": "GPT-5.6 Sol"}, "status": "completed",
                                 "summary": "Die Zahl der unklaren Zeilen stimmt nicht."}], "claims": claims, "unplaced": unplaced, "process": []}}
    context, page, rows = begin(browser, phase4_server, view, computer, done)
    try:
        told(page, done, "succeeded")
        step = {"version": 1, "id": "review-1/tool", "kind": "tool", "name": "review_helper", "title": done[0]["title"], "label": "GPT-5.6 Sol"}
        frame(page, "activity", **step, status="running")
        expect(page.locator(".agent-progress .agent-current-status")).to_have_text("GPT-5.6 Sol prüft „Kontoauszüge einlesen“…")
        shot(page, f"helfer-wird-geprueft-{suffix(view)}")
        rows.first.click()
        window = reading(page, "Kontoauszüge einlesen")
        expect(window.locator(".helper-activity")).to_contain_text("geprüft von ChatGPT")
        expect(window.locator(".helper-activity")).to_contain_text("1 Anmerkung offen")
        shot(page, f"helfer-geprueft-{suffix(view)}")
    finally:
        context.close()


def test_a_helper_on_a_computer_that_sleeps_says_so(browser, phase4_server):
    computer = Team(device())
    context, page, rows = begin(browser, phase4_server, DESKTOP, computer)
    try:
        computer.devices[0]["online"] = False
        rows.nth(0).click()
        expect(page.locator(".helper-window .helper-note:not(.helper-unread)")).to_have_text("Dein Rechner ist nicht erreichbar. Prüfe, ob er eingeschaltet und online ist.")
    finally:
        context.close()


# Where everything stands, frame by frame: [the first row, the message, the answer, the line above the field].
FRAMES = """() => { const seen = window.__frames = []; let last = '';
  const top = selector => { const box = document.querySelector(selector)?.getBoundingClientRect(); return box?.height ? Math.round(box.top) : null; };
  const look = () => { const now = ['#helperBar .helper-row', '.agent-user-message', '#agentAnswerBody', '#agentQueue .agent-queue-item'].map(top);
    if (String(now) !== last) { last = String(now); seen.push(now); } requestAnimationFrame(look); }; look(); }"""


# A motion that gives way to the next one is cancelled, not finished.
RESTED = """() => Promise.allSettled(document.querySelector('.agent-progress').getAnimations({ subtree: true })
  .filter(motion => motion.effect.getTiming().iterations === 1).map(motion => motion.finished))"""


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_message_while_helpers_work_moves_nothing(browser, phase4_server, view):
    computer = Team(device())
    context, page, rows = begin(browser, phase4_server, view, computer)
    words = "Nimm auch das Sparkonto dazu."
    try:
        page.evaluate("() => Promise.all(document.querySelector('.agent-progress').getAnimations({ subtree: true }).filter(motion => motion.effect.getTiming().iterations === 1).map(motion => motion.finished))")
        page.locator("#questionInput").click()
        page.locator("#questionInput").fill(words)
        page.evaluate(FRAMES)
        field_top = page.locator(".chat-input-container").bounding_box()["y"]
        page.locator("#sendButton").click()
        message = page.locator(".agent-user-message")
        expect(message.locator(".agent-user-message-text")).to_have_text(words)
        expect(message.locator(".agent-user-message-state")).to_contain_text("Wird vor dem nächsten Schritt gelesen")
        page.wait_for_timeout(500)
        shot(page, f"helfer-nachsteuern-{suffix(view)}")
        frame(page, "activity", version=1, id=f"m2/note-{computer.notes[-1][1]['note_id']}", step_id="m2", kind="progress", text=words, from_user=True)
        frame(page, "activity", version=1, id="m3/note", step_id="m3", kind="progress", text="Mache ich. Es kommt als eigene Zeile dazu.")
        reply = page.locator(".agent-user-message + .agent-progress-update")
        expect(reply).to_have_text("Mache ich. Es kommt als eigene Zeile dazu.")
        expect(message.locator(".agent-user-message-state")).to_have_count(0)
        frames = page.evaluate("() => window.__frames")
        tops = [row for row, *_ in frames]
        # A phone's field becomes one line again: the rows go down with its edge, at once and only then.
        folds = view is PHONE
        assert len({*tops}) <= 1 + folds and tops == sorted(tops), f"the helpers' rows never move: {frames}"
        shown = [message for _, message, *_ in frames if message is not None]
        assert None not in [message for _, message, *_ in frames[1:]], "from the click on the message is there"
        assert all(later <= earlier + 5 * folds for earlier, later in zip(shown, shown[1:])), f"it rises to its place and never turns back: {frames}"
        assert shown[0] - shown[-1] <= (100 if folds else 25), "the last bit, not across the window"
        assert shown[-1] < field_top - 60, "and up to under the lines"
        assert not any(line for *_, line in frames), "nothing flashes up over the field"
        # What was said stays; the line of the helpers and then the answer come under it, and nothing over them moves.
        told(page, [{**item, "state": "done"} if item["state"] == "running" else item for item in team()], "succeeded")
        expect(page.locator(".agent-progress > .agent-letters", has_text="4 Helfer sind fertig")).to_be_visible()
        tops = "() => [...document.querySelectorAll('.agent-progress > :is(.agent-progress-update, .agent-user-message)')].map(node => Math.round(node.getBoundingClientRect().top + scrollY))"
        # The new line makes its room by gliding (thread-glide.js): a place counts once they have come to it.
        page.evaluate(RESTED)
        stood = page.evaluate(tops)
        assert len(stood) == 3
        frame(page, "delta", text="Das Sparkonto bringt am meisten. Hier steht der Vergleich der drei Angebote.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("drei Angebote.")
        page.wait_for_timeout(400)
        page.evaluate(RESTED)
        assert page.evaluate(tops) == pytest.approx(stood, abs=1)
        order = page.evaluate("() => [...document.querySelectorAll('.agent-progress > *')].map(node => node.textContent.trim())")
        assert order[-2:] == ["Mache ich. Es kommt als eigene Zeile dazu.", "4 Helfer sind fertig"], order
        assert page.locator("#agentAnswerBody").bounding_box()["y"] > page.locator(".agent-progress > .agent-letters", has_text="4 Helfer sind fertig").bounding_box()["y"]
    finally:
        context.close()


@pytest.mark.parametrize("earlier", [False, True])
def test_wide_helper_table_pans_without_moving_the_chat(browser, phase4_server, earlier):
    from test_touch_layers import lift, swipe

    computer = Team(device())
    first = helper(ONE, "Wischgesten prüfen", "claude", "done", wakes=True)
    # Even outside the viewport a single identifier can widen the whole transcript.
    words = ("| Test | Datei | Ergebnis |\n| --- | --- | --- |\n"
             "| Text schreiben und absenden | `settings-phone.js:1084` | Im Simulator geprüft |\n\n"
             "Der Text bleibt am Rand.\n\n" + "Die Eingabe bleibt sichtbar.\n\n" * 24
             + "`testTheLastHelperStaysTappableAboveTheKeyboardAfterScrollingThroughList`")
    computer.turns[ONE] = [turn(1, "Prüfe den Chat.", words, "claude", client_request_id="ask-e1")]
    if earlier:
        first["request"] = "wake-2"
        computer.turns[ONE].append(turn(2, "Und die Liste?", "Auch geprüft.", "claude",
                                        client_request_id="wake-2", asked_by="user", asked_note_id="444455556666"))
    context, page, rows = begin(browser, phase4_server, PHONE, computer, [first, team()[2]])
    try:
        rows.first.click()
        window = reading(page, first["title"])
        body = window.locator(".helper-body")
        table = body.locator(".markdown-table-wrap")
        expect(table).to_be_visible()
        at_rest(window)
        body.evaluate("node => node.scrollTop = 0")
        assert body.evaluate("node => node.scrollWidth === node.clientWidth")
        text = body.get_by_text("Der Text bleibt am Rand.", exact=True)
        left = text.bounding_box()["x"]
        cdp = context.new_cdp_session(page)
        for target in [text, table]:
            rect = target.bounding_box()
            y = rect["y"] + rect["height"] / 2
            swipe(cdp, page, (300, y), (65, y))
            lift(cdp)
            assert text.bounding_box()["x"] == left
        expect(table).to_have_class(re.compile("is-cut-start"))
        assert body.evaluate("node => node.scrollLeft === 0")
    finally:
        context.close()


def test_whoever_scrolls_down_goes_along_with_the_lines(browser, phase4_server):
    context, page, _ = begin(browser, phase4_server, DESKTOP, Team(device()))
    gap = "() => document.scrollingElement.scrollHeight - innerHeight - scrollY"
    goes_along = "() => document.body.classList.contains('chat-scroll-attached') && Math.abs(document.scrollingElement.scrollHeight - innerHeight - scrollY) < 1"
    count = 0

    def more():
        nonlocal count
        for _ in range(3):
            count += 1
            frame(page, "activity", version=1, id=f"x{count}/note", step_id=f"x{count}", kind="progress", text=f"Schritt {count}: Ich prüfe die nächste Datei und trage die Beträge ein.")
            page.wait_for_timeout(60)

    def above_the_field():
        last = page.locator(".agent-progress > :visible").last.bounding_box()
        return last["y"] + last["height"] <= page.locator(".chat-input-container").bounding_box()["y"]

    def away():
        page.mouse.wheel(0, -500)
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-attached')")
        page.wait_for_timeout(300)

    try:
        for _ in range(4):
            more()
        page.wait_for_function(goes_along)
        page.mouse.move(700, 200)
        # Not quite down, where no button says that there is more.
        away()
        page.mouse.wheel(0, page.evaluate(gap) - 110)
        page.wait_for_function(goes_along)
        more()
        page.wait_for_function(goes_along)
        assert above_the_field()
        # Words that are still selected hold nothing up for whoever scrolls on.
        page.evaluate("() => getSelection().selectAllChildren(document.querySelector('#threadAsk'))")
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-attached')")
        more()
        page.wait_for_function("() => document.scrollingElement.scrollHeight - innerHeight - scrollY > 100")
        page.mouse.wheel(0, 2000)
        page.wait_for_function(goes_along)
        more()
        page.wait_for_function(goes_along)
        assert above_the_field()
        # Reading further up stays where it is.
        away()
        stood = page.evaluate("() => scrollY")
        more()
        page.wait_for_timeout(300)
        assert page.evaluate("() => scrollY") == stood
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_an_at_sign_names_a_model_of_the_own_plans(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Team(device()), view)
    try:
        field, menu = page.locator("#questionInput"), page.get_by_role("listbox", name="An ein anderes Modell geben")
        field.click()
        page.keyboard.type("Frag @")
        expect(menu).to_be_hidden()  # a model of consens answers here
        field.fill("")
        pick(page, OPUS)
        field.click()
        page.keyboard.type("Vergleiche die Angebote und lass @")
        options = menu.get_by_role("option")
        expect(options).to_have_count(3)
        expect(options.first).to_have_text("GPT-5.6 SolChatGPT-Abo")
        expect(field).to_be_focused()
        box = page.locator("#mentionMenu").bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= view[0] and box["y"] >= 0 and box["y"] + box["height"] <= view[1]
        shot(page, f"modell-nennen-{suffix(view)}")
        page.keyboard.press("ArrowDown")
        expect(options.nth(1)).to_have_attribute("aria-selected", "true")
        page.keyboard.type("son")
        expect(options).to_have_count(1)
        page.keyboard.press("Enter")
        expect(menu).to_be_hidden()
        expect(field).to_have_value("Vergleiche die Angebote und lass @Sonnet 5.2 ")
        page.keyboard.type("rechnen, max@web.de")
        expect(menu).to_be_hidden()
        page.keyboard.type(" @")
        expect(menu).to_be_visible()
        page.keyboard.press("Escape")
        page.keyboard.type("g")
        expect(menu).to_be_hidden()
        page.keyboard.type(" @")
        options.first.click()
        expect(field).to_have_value("Vergleiche die Angebote und lass @Sonnet 5.2 rechnen, max@web.de @g @GPT-5.6 Sol ")
        expect(field).to_be_focused()
        assert not page.evaluate("() => window.__asked"), "nothing was sent"
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_an_at_sign_names_a_model_of_consens(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Team({**device(), "consens_helpers": True}), view)
    try:
        field, menu = page.locator("#questionInput"), page.locator("#mentionMenu")
        pick(page, OPUS)
        field.click()
        page.keyboard.type("Lass @")
        group = menu.get_by_role("group", name="Modelle von consens")
        expect(menu).to_contain_text("geht an consens und nutzt dein Tageskontingent.")
        expect(menu.get_by_role("option").first).to_have_text("GPT-5.6 SolChatGPT-Abo")
        box = menu.bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= view[0] and box["y"] >= 0 and box["y"] + box["height"] <= view[1]
        assert menu.evaluate("node => node.scrollWidth <= node.clientWidth"), "nothing is cut off at the side"
        shot(page, f"consens-modell-nennen-{suffix(view)}")
        page.keyboard.type("gemini")
        option = group.get_by_role("option").first
        label = option.locator(".mention-name").inner_text()
        option.click()
        expect(field).to_have_value(f"Lass @{label} ")
        page.keyboard.type("die Quellen prüfen")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        named = page.evaluate("() => window.__asked.at(-1).body.consens_models")
        assert [(one["label"], one["family"], one["model_id"].split(":")[0]) for one in named] == [(label, "gemini", "consens")]
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_helper_at_consens_can_be_stopped_but_not_written_to(browser, phase4_server, view):
    computer = Team(device())
    helpers = [helper(THREE, "Quellen gegenprüfen", "consens", family="gemini", step={"kind": "tool", "name": "web_search", "status": "running", "queries": ["Zinsen"]}),
               helper(FOUR, "Zahlen nachrechnen", "consens", "failed", family="gemini", code="allowance_reached")]
    context, page, rows = begin(browser, phase4_server, view, computer, helpers)
    try:
        expect(rows.nth(0).locator(".helper-mark img")).to_have_count(1)
        expect(rows.nth(1)).to_contain_text("Dein Tageskontingent ist aufgebraucht")
        shot(page, f"helfer-consens-{suffix(view)}")
        rows.nth(0).click()
        window = reading(page, "Quellen gegenprüfen")
        expect(window.locator(".helper-label")).to_have_text("Gemini 3 Pro · consens")
        expect(window.get_by_role("textbox")).to_have_count(0)
        page.wait_for_timeout(300)
        shot(page, f"helfer-consens-fenster-{suffix(view)}")
        window.get_by_role("button", name="Helfer stoppen").click()
        expect(window.locator(".helper-foot")).to_be_hidden()
        assert computer.stopped == [THREE]
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_helper_waiting_after_reconnect_can_be_declined_and_retried(browser, phase4_server, view):
    class Waiting(Team):
        catching_up = False

        def reach(self, route):
            parts = urlsplit(route.request.url).path.split("/")
            if THREE in parts and parts[-1] == "live" and not self.catching_up:
                # No stream remains after a restart. The question is only in the saved state.
                self.goes_on.setdefault(THREE, {"client_request_id": "ask-e3", "question": "Baue die Oberfläche.",
                                                "hold": {"id": "c00000000001", "kind": "access", "proof": True,
                                                         "access": {"kind": "network", "host": "charts.example.org"}}})
                return _json(route, {"known": False, "done": False, "events": [], "last_seq": 0, "more": False})
            if parts[-1] == "hold":
                self.told.append((parts[-4:], route.request.post_data_json))
                if len(self.told) == 1:
                    return _json(route, {"code": "device_offline"}, 503)
                return _json(route, {"status": "decided"})
            return super().reach(route)

    computer = Waiting(device())
    context, page, rows = begin(browser, phase4_server, view, computer)
    try:
        rows.nth(2).click()
        window = reading(page, "Oberfläche bauen")
        card = window.locator(".agent-hold-card")
        expect(card).to_contain_text("charts.example.org")
        deny = card.locator(".agent-hold-deny")
        expect(deny).not_to_have_attribute("aria-disabled", "true")
        deny.click()
        expect(card.locator('.agent-hold-clock[data-state="error"]')).to_be_visible()
        deny.click()
        expect(card).to_have_count(0)
        assert [(path, body["id"], body["action"]) for path, body in computer.told] == [
            ([THREE, "requests", "ask-e3", "hold"], "c00000000001", "deny")] * 2
        expect(window.locator(".helper-write input")).to_be_editable()

        first = computer.goes_on[THREE]["hold"]
        computer.goes_on[THREE]["hold"] = {**first, "id": "c00000000002", "access": {"kind": "network", "host": "fonts.example.org"}}
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(card).to_contain_text("fonts.example.org", timeout=15000)
        # A visible delta confirms the browser has processed both delayed frames.
        computer.live[THREE] = [("hold", {"hold": first}), ("hold", {"id": first["id"], "hold": None}),
                                ("delta", {"text": "Die Übersicht steht."})]
        computer.catching_up = True
        page.evaluate("window.dispatchEvent(new Event('online'))")
        expect(window.locator(".helper-answer")).to_contain_text("Die Übersicht steht.", timeout=15000)
        expect(card).to_contain_text("fonts.example.org")
        expect(deny).not_to_have_attribute("aria-disabled", "true")
        deny.click()
        expect(card).to_have_count(0)
        assert computer.told[-1][1]["id"] == "c00000000002"
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (320, 568, "dark")], ids=suffix)
def test_finished_helper_keeps_the_draft_and_shows_unread_messages(browser, phase4_server, view):
    computer = Team(device())
    computer.turns[ONE][0]["unread_notes"] = [{"id": "0123456789ab", "text": "Was ist mit Dezember?"}]
    first = helper(ONE, "Kontoauszüge einlesen", "claude", "done", wakes=True)
    context, page, rows = begin(browser, phase4_server, view, computer, [first, team()[2]])
    try:
        rows.first.click()
        window = reading(page, first["title"])
        expect(window.locator(".helper-unread")).to_contain_text("Was ist mit Dezember?")
        field = window.get_by_role("textbox", name="Dem Helfer schreiben")
        page.evaluate("""() => {
          window.copies = [];
          Object.defineProperty(navigator, "clipboard", {value: {writeText: async text => window.copies.push(text)}});
        }""")
        draft = "Bitte die neun Zeilen einzeln zeigen."
        field.fill(draft)
        finished = [{**first, "wakes": False}, team()[2]]
        told(page, finished)
        preview = window.get_by_role("region", name="Ungesendeter Entwurf")
        copy = window.get_by_role("button", name="Entwurf kopieren")
        expect(preview).to_be_focused()
        expect(preview).to_have_text(draft)
        expect(window.locator(".helper-send")).to_be_hidden()
        expect(field).to_be_hidden()
        expect(window.locator("#helperDraftHint")).to_contain_text("Entwurf nicht gesendet")
        page.keyboard.press("Enter")
        assert page.evaluate("window.copies") == []
        at_rest(window)
        expect(window.locator(".helper-draft")).to_be_in_viewport(ratio=1)
        assert preview.evaluate("n => n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight")
        shot(page, f"helfer-entwurf-{suffix(view)}")
        page.keyboard.press("Tab")
        expect(copy).to_be_focused()
        page.keyboard.press("Enter")
        assert page.evaluate("window.copies") == [draft]
        page.keyboard.press("Escape")
        expect(window).to_be_hidden()
        rows.first.click()
        expect(preview).to_have_text(draft)
        expect(copy).to_be_visible()

        # With another round the words are editable again. A single word at
        # the character limit wraps, scrolls vertically and copies in full.
        told(page, [first, team()[2]])
        expect(field).to_have_value(draft)
        long_draft = "Anfang" + "x" * 3990 + "Ende"
        field.fill(long_draft)
        told(page, finished)
        expect(preview).to_be_focused()
        expect(copy).to_be_in_viewport(ratio=1)
        assert preview.evaluate("n => n.scrollWidth <= n.clientWidth && n.scrollHeight > n.clientHeight && !n.scrollTop")
        shot(page, f"helfer-entwurf-lang-{suffix(view)}")
        assert preview.evaluate("n => { n.scrollTop = n.scrollHeight; return n.scrollTop > 0; }")
        copy.dblclick()
        assert page.evaluate("window.copies") == [draft, long_draft]
        assert not computer.notes and not computer.stopped
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (390, 844, "dark")], ids=suffix)
def test_a_repeated_instruction_only_accounts_for_its_own_message_after_reload(browser, phase4_server, view):
    from test_connect_frontend import MAC

    computer = Team(device())
    parent = CHATS[0]["id"]
    same = "Bitte auch Dezember prüfen."
    # The first copy arrived too late. A second copy woke the helper.
    computer.turns[ONE][0]["unread_notes"] = [{"id": "011122223333", "text": same}]
    computer.turns[ONE].append(turn(0xd2, same, "Dezember ist geprüft.", "claude",
        client_request_id="wake-2", asked_by="user", asked_note_id="444455556666"))
    done = helper(ONE, "Kontoauszüge einlesen", "claude", "done", request="wake-2")
    computer.turns[parent] = [turn(1, "Prüfe die Abrechnung.", "Die Auswertung ist fertig.", "claude", agent_activity=[
        {"version": 1, "id": "call-1/tool", "kind": "tool", "name": "delegate", "status": "succeeded", "helpers": [done]}])]
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{parent}")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Die Auswertung ist fertig.")
        page.reload()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Die Auswertung ist fertig.")
        page.locator("#agentAnswerActivity > details > summary").first.click()
        page.locator(".agent-activity-content .helper-row").click()
        window = reading(page, done["title"])
        expect(window.locator(".helper-body > .helper-answer")).to_contain_text("Dezember ist geprüft.")
        at_rest(window)
        shot(page, f"wiederaufnahme-{suffix(view)}")
        expect(window.locator(".helper-unread")).to_contain_text(same)
        expect(window.locator(".helper-unread")).to_contain_text("Eine frühere Nachricht")
        assert window.locator(".helper-unread").text_content().count(same) == 1
        assert not computer.notes
    finally:
        context.close()


def test_a_late_receipt_does_not_make_a_message_unread_while_the_helper_wakes(browser, phase4_server):
    computer = Team(device())
    helpers = team()
    context, page, rows = begin(browser, phase4_server, PHONE, computer, helpers)
    try:
        pending = []
        page.route("**/requests/*/notes", lambda route: pending.append(route))
        rows.nth(2).click()
        window = reading(page, helpers[2]["title"])
        expect(window.locator(".helper-activity")).to_contain_text("auswertung.js")
        text = "Bitte die Summen in Euro angeben."
        field = window.get_by_role("textbox", name="Dem Helfer schreiben")
        field.fill(text)
        with page.expect_request("**/requests/*/notes"):
            field.press("Enter")
        expect(window.locator(".agent-user-message-text")).to_have_text(text)
        [route] = pending
        note = route.request.post_data_json
        first = turn(1, "Baue die Oberfläche.", "Die Übersicht steht.", "claude", client_request_id="ask-e3")
        helpers[2] = helper(THREE, helpers[2]["title"], "claude", "done", wakes=True)
        told(page, helpers)
        computer.live[THREE].append(("final", {"turn": first, "response": first["consensus"], "status": "success"}))
        expect(window.locator(".helper-body > .helper-answer")).to_contain_text("Die Übersicht steht.")
        at_rest(window)
        shot(page, "eingang-offen")
        expect(window.locator(".helper-unread")).to_be_hidden()
        expect(window.locator(".agent-user-message-text")).to_have_text(text)
        computer.turns[THREE] = [first]
        computer.goes_on[THREE] = {"client_request_id": "wake-3", "question": text, "asked_by": "user", "asked_note_id": note["note_id"]}
        computer.live[THREE] = [("delta", {"text": "Alle Summen sind in Euro."})]
        helpers[2] = helper(THREE, helpers[2]["title"], "claude", request="wake-3", since=_iso())
        told(page, helpers)
        expect(window.locator(".helper-body > .helper-answer")).to_contain_text("Alle Summen sind in Euro.")
        with page.expect_response("**/requests/*/notes"):
            _json(route, {"status": "added", "id": note["note_id"]})
        expect(window.locator(".helper-unread")).to_be_hidden()
        expect(window.locator(".agent-user-message-text")).to_have_text(text)
        assert len(pending) == 1
        shot(page, "eingang-bestaetigt")
    finally:
        context.close()


def test_a_full_helper_queue_can_retry_the_same_message_while_the_helper_is_working(browser, phase4_server):
    computer = Team(device())
    context, page, rows = begin(browser, phase4_server, (320, 568, "dark"), computer)
    try:
        replies = []

        def accept_after_one_slot_opens(route):
            replies.append(route.request.post_data_json)
            if len(replies) == 1:
                return _json(route, {"code": "too_many_notes", "error": "Too many unread messages."}, 409)
            return _json(route, {"status": "added", "id": replies[-1]["note_id"]})

        page.route("**/requests/*/notes", accept_after_one_slot_opens)
        rows.nth(2).click()
        window = reading(page, "Oberfläche bauen")
        expect(window.locator(".helper-activity")).to_contain_text("auswertung.js")
        text = "Bitte die Summen in Euro angeben."
        field = window.get_by_role("textbox", name="Dem Helfer schreiben")
        field.fill(text)
        field.press("Enter")
        state = window.locator(".agent-user-message-state")
        expect(state).to_contain_text("Warteschlange voll.")
        assert state.locator(".agent-user-message-label").evaluate("label => label.scrollWidth <= label.clientWidth")
        expect(window.locator(".helper-unread")).to_be_hidden()
        retry = state.locator(".agent-queue-now")
        expect(retry).to_have_text("Erneut senden")
        expect(retry).to_be_in_viewport(ratio=1)
        shot(page, "helfer-warteschlange")
        retry.click()
        expect(state).to_contain_text("Wird vor dem nächsten Schritt gelesen")
        assert len(replies) == 2 and replies[0] == replies[1]
        expect(retry).to_have_text("Jetzt senden")
        # A button that was pressed says nothing until the pointer has left it (tooltip.js).
        page.mouse.move(2, 2)
        retry.hover()
        tip = page.locator(".global-tooltip.visible")
        expect(tip).to_contain_text("Den laufenden Schritt abbrechen")
        computer.live[THREE].append(("activity", {"version": 1, "id": "m2/note-" + replies[0]["note_id"],
            "kind": "progress", "text": text, "from_user": True}))
        expect(state).to_have_count(0)
        expect(window.locator(".agent-user-message-text")).to_have_text(text)
        expect(window.locator(".helper-unread")).to_be_hidden()
        expect(tip).to_have_count(0)
        shot(page, "helfer-warteschlange-gelesen")
    finally:
        context.close()
