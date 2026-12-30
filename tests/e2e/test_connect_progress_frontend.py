"""What stands on the page while a model works on the user's computer: its own
words stay, the thought stands over the step it led to, the steps fold."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, SAVED, Computer, _iso, ask, chat_row, device, frame, open_app, phase4_server, pick, shot, suffix, turn)
from test_passages_frontend import MARK

THOUGHT = "I'm checking whether a proxy is still set outside the sandbox, since git returns a 407 there but works without the proxy."
SAID = "Die Sandbox blendet `gh` und Java aus, obwohl sie installiert sind, und auch `git fetch` scheitert mit einem Proxy-Fehler. Ich gehe dem nach, weil Push und PR davon abhängen."
ASKED = "Soll ich den Proxy umgehen?"


def step(page, number, purpose, status):
    frame(page, "activity", version=1, id=f"s:{number}/tool", step_id=f"s:{number}", kind="tool", name="vm_exec", status=status, command="git ls-remote", purpose=purpose)


def test_live_steps_catch_up_after_a_dialog_without_another_message(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()), DESKTOP)
    try:
        pick(page, OPUS)
        ask(page, "Vergleiche die Wohnungen nach Lage und Preis.")
        frame(page, "accepted", status="accepted")
        page.wait_for_function("() => document.body.classList.contains('chat-scroll-attached')")
        page.evaluate("""() => {
            const dialog = document.createElement('dialog');
            dialog.textContent = 'Vorschau';
            document.body.append(dialog);
            dialog.showModal();
        }""")
        for i in range(16):
            frame(page, "activity", version=1, id=f"p:{i}/note", step_id=f"p:{i}", kind="progress",
                  text=f"Abschnitt {i + 1}. Ich prüfe die Beschreibungen und vergleiche die Adressen mit den Unterlagen.")
            step(page, i, "Adressen vergleichen", "succeeded")
        page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY > 400")
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY < 3")
        expect(page.locator(".chat-scroll-latest")).to_be_hidden()
        shot(page, "dialog-geschlossen")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DARK, DESKTOP, PHONE_DARK, PHONE], ids=suffix)
def test_words_stay_and_a_thought_stands_over_its_step(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, saved=SAVED), view)
    try:
        pick(page, OPUS)
        ask(page, "Prüf bitte, ob du hier alles kannst, was du brauchst.")
        frame(page, "accepted", status="accepted")
        for number, purpose in enumerate(["Werkzeuge prüfen", "Zugriffsgrenzen ansehen", "GitHub-Verbindung testen"]):
            step(page, number, purpose, "succeeded")
        frame(page, "activity", version=1, id="a/note", step_id="a", kind="progress", text=SAID)
        step(page, 4, "Proxy-Einstellungen lesen", "succeeded")
        frame(page, "activity", version=1, id="b/thinking", step_id="b", kind="progress", text=THOUGHT, summary_source="provider_summary")
        live = page.locator(".agent-progress:visible")
        thought = live.locator(".agent-progress-thought")
        expect(thought).to_have_text(THOUGHT)
        step(page, 5, "Ursache des Proxy-Fehlers und Umweg prüfen", "running")
        now = live.locator(".agent-current-status")
        expect(now).to_contain_text("Ursache des Proxy-Fehlers und Umweg prüfen…")
        expect(thought).to_have_text(THOUGHT)
        expect(live).to_contain_text("Ich gehe dem nach, weil Push und PR davon abhängen.")
        assert thought.bounding_box()["y"] < now.bounding_box()["y"]
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        shot(page, f"fortschritt-{suffix(view)}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_live_question_keeps_the_spoken_update_in_the_saved_chat(browser, phase4_server, view):
    question = "Wie viele Punkte sind es gerade?"
    update = "Der Zwischenstand liegt bei **128 Punkten**."
    events = [
        {"version": 1, "id": "a/note-1", "step_id": "a", "kind": "progress", "from_user": True, "text": question},
        {"version": 1, "id": "b/retract", "step_id": "b", "kind": "status", "clear_response": True, "status": "working"},
        {"version": 1, "id": "b/note", "step_id": "b", "kind": "progress", "text": update},
        {"version": 1, "id": "b/read", "step_id": "b", "kind": "tool", "name": "vm_read_file", "status": "succeeded"},
        {"version": 1, "id": "b/note-2", "step_id": "b", "kind": "progress", "from_user": True, "text": "Lass Route C weg."},
        {"version": 1, "id": "c/retract", "step_id": "c", "kind": "status", "clear_response": True, "status": "working"},
        {"version": 1, "id": "c/note", "step_id": "c", "kind": "progress", "text": "Route C lasse ich weg."},
        {"version": 1, "id": "c/read", "step_id": "c", "kind": "tool", "name": "vm_read_file", "status": "succeeded"},
        {"version": 1, "id": "d/retract", "step_id": "d", "kind": "status", "clear_response": True, "status": "working"},
        {"version": 1, "id": "d/note", "step_id": "d", "kind": "progress", "ended": True, "text": "Ergebnis: Route A hat 96 Punkte."},
    ]
    saved = turn(1, "Vergleiche die Routen.", "Route B gewinnt mit 114 Punkten.", "claude", agent_activity=events)
    row = chat_row(1, "Testrouten vergleichen", provider="claude")
    chat = row["id"]
    computer = Computer(device(), chats=[row], turns={chat: [saved]})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        answer = page.locator("#agentAnswer")
        expect(answer).to_contain_text("Route B gewinnt")
        kept = answer.locator(".agent-user-messages > .agent-progress-update")
        expect(kept).to_have_text(["Der Zwischenstand liegt bei 128 Punkten.", "Route C lasse ich weg.", "Ergebnis: Route A hat 96 Punkte."])
        reply = kept.first
        expect(reply.locator("strong")).to_have_text("128 Punkten")
        expect(reply).to_be_visible()
        expect(answer.locator(".agent-user-message-text")).to_have_text([question, "Lass Route C weg."])
        shot(page, f"zwischenfrage-{suffix(view)}")
        head = answer.locator("details.agent-activity > summary")
        head.click()
        expect(reply).to_be_hidden()
        expect(answer.locator("details.agent-activity")).to_contain_text("128 Punkten")
        head.click()
        expect(reply).to_be_visible()
        assert answer.inner_text().count("128 Punkten") == 1
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_words_said_during_the_work_can_be_quoted(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, saved=SAVED), view)
    try:
        pick(page, OPUS)
        ask(page, "Prüf bitte, ob du hier alles kannst, was du brauchst.")
        frame(page, "accepted", status="accepted")
        step(page, 1, "Werkzeuge prüfen", "succeeded")
        frame(page, "activity", version=1, id="a/note", step_id="a", kind="progress", text=SAID)
        step(page, 2, "Proxy-Einstellungen lesen", "running")
        words = page.locator("#agentAnswerActivity .agent-progress-update")
        expect(words).to_contain_text("und Java aus")
        phone = view[0] < 700
        if phone:
            # A finger that holds the words gets the reactions with Copy. They
            # can be selected as soon as the chat takes none, as with an open question.
            expect(words).to_have_css("user-select", "none")
            frame(page, "activity", version=1, kind="hold", id="hold/hold-b1", state="waiting", halt="ask", ask="choice", request=ASKED, choices=["Ja", "Nein"])
            frame(page, "hold", hold={"id": "b1", "timeout_seconds": 43200, "kind": "ask", "ask": "choice", "proof": True, "multiple": False,
                                      "request": ASKED, "choices": ["Ja", "Nein"], "at": _iso()})
            expect(page.locator("#agentHold .agent-hold-card")).to_be_visible()
            expect(words).to_have_css("user-select", "text")
        page.evaluate(MARK, ["Java", "touch" if phone else "mouse"])
        action = page.locator("#memorySelectionMenu [data-selection-action=ask]")
        expect(action).to_be_visible()
        # The work is drawn anew while the person still reads the menu.
        step(page, 2, "Proxy-Einstellungen lesen", "succeeded")
        if not phone:
            step(page, 3, "Ursache prüfen", "running")
            expect(page.locator("#agentAnswerActivity")).to_contain_text("Ursache prüfen")
        expect(action).to_be_visible()
        shot(page, f"zwischentext-markiert-{suffix(view)}")
        action.tap() if phone else action.click()
        if phone:
            expect(page.locator("#composerQuoteText")).to_contain_text("Java")
        else:
            expect(page.locator(".passage-bubble .passage-field")).to_be_focused()
        shot(page, f"zwischentext-zitiert-{suffix(view)}")
    finally:
        context.close()
