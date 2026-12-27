"""What stands on the page while a model works on the user's computer: its own
words stay, the thought stands over the step it led to, the steps fold."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, OPUS, PHONE, PHONE_DARK, SAVED, Computer, ask, device, frame, open_app, phase4_server, pick, shot, suffix)

THOUGHT = "I'm checking whether a proxy is still set outside the sandbox, since git returns a 407 there but works without the proxy."
SAID = "Die Sandbox blendet `gh` und Java aus, obwohl sie installiert sind, und auch `git fetch` scheitert mit einem Proxy-Fehler. Ich gehe dem nach, weil Push und PR davon abhängen."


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
