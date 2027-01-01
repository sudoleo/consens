"""The plan of the running answer (docs/connect.md): over the message field, or
beside the chat after a click; and a page loaded again while an answer is
being written."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, OPUS, PHONE, device, frame, open_app, phase4_server, shot, suffix, turn)
from test_connect_helper_bar import TURN, begin
from test_connect_helpers_frontend import Team
from test_connect_panel_frontend import choose

STEPS = ["Grundlagen: Dateien, Shell, Werkzeuge im PATH", "Projektarbeit: Git, GitHub, Build, Tests", "Web, Browser, lokale Server, Simulator",
         "Mail-Schalter für alle Watches und Aufgaben bauen", "Mail-Schalter testen und auf main bringen"]
AT_END = "() => document.body.classList.contains('chat-scroll-attached') && document.scrollingElement.scrollHeight - innerHeight - scrollY < 2"


def plan(done):
    return {"version": 1, "id": f"p{done}/tool", "step_id": f"p{done}", "kind": "tool", "name": "update_plan", "status": "succeeded",
            "items": [{"content": text, "status": "completed" if index < done else "in_progress" if index == done else "pending"} for index, text in enumerate(STEPS)]}


def notes(first, count):
    return [("activity", {"version": 1, "id": f"n{number}/note", "step_id": f"n{number}", "kind": "progress",
                          "text": f"Schritt {number}: Ich prüfe die nächste Datei und trage die Beträge ein. " * 3}) for number in range(first, first + count)]


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
def test_the_plan_goes_beside_the_chat_and_back(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, Team(device()))
    try:
        frame(page, "activity", **plan(4))
        bar, side = page.locator("#planBar"), page.locator("#connectPanel .plan-side")
        page.locator("#planBar .helper-bar-line").click()
        steps = bar.locator("li")
        expect(steps).to_have_count(5)
        page.wait_for_timeout(350)
        shot(page, f"plan-feld-{suffix(view)}")
        # Each step begins right beside its mark.
        assert steps.last.evaluate("""node => { const range = document.createRange(); range.selectNodeContents(node);
            return Math.round(range.getBoundingClientRect().left - node.getBoundingClientRect().left); }""") == 28
        bar.get_by_role("button", name="Plan neben dem Chat zeigen").click()
        expect(side.locator("li")).to_have_count(5)
        expect(side.locator("li:visible")).to_have_count(1)
        expect(side.locator("li:visible")).to_have_attribute("aria-current", "step")
        side.locator(".side-fold").click()
        expect(side.locator("li:visible")).to_have_count(5)
        expect(bar).to_be_hidden()
        frame(page, "activity", **plan(5))
        expect(side).to_contain_text("5 / 5")
        expect(side.locator("li:visible")).to_have_count(5)
        side.locator(".side-fold").click()
        expect(side.locator("li:visible")).to_have_count(0)
        page.wait_for_timeout(450)
        shot(page, f"plan-leiste-{suffix(view)}")
        # Closed, the panel takes nothing away; opened again, the plan is there.
        page.locator("#connectPanel .connect-panel-level:not(.is-below) [data-close]").click()
        expect(bar).to_be_visible()
        page.locator("#connectPanelButton").click()
        expect(side).to_be_visible()
        expect(bar).to_be_hidden()
        side.get_by_role("button", name="Plan über dem Eingabefeld zeigen").click()
        expect(bar).to_be_visible()
        expect(side).to_have_count(0)
        expect(page.locator("#connectPanel")).to_be_visible()
    finally:
        context.close()


def test_on_a_phone_it_stays_over_the_field(browser, phase4_server):
    context, page = begin(browser, phase4_server, PHONE, Team(device()))
    try:
        frame(page, "activity", **plan(2))
        page.locator("#planBar .helper-bar-line").click()
        expect(page.locator("#planBar li")).to_have_count(5)
        expect(page.locator("#planBar .bar-move")).to_be_hidden()
        page.wait_for_timeout(350)
        shot(page, "plan-feld-handy")
    finally:
        context.close()


def answer(name):
    return "\n\n".join(f"{name}, Absatz {number}. Ein Satz, der etwas Platz braucht, damit der Chat länger ist als das Fenster." for number in range(25))


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_reload_during_an_answer_stands_at_its_end(browser, phase4_server, view):
    computer = Team(device())
    chat = CHATS[0]["id"]
    computer.turns[chat] = [turn(0xa1, "Was steht im Vertrag?", answer("Erste"), "claude"), turn(0xa2, "Und die Kündigung?", answer("Zweite"), "claude", position=2)]
    computer.goes_on[chat] = {"id": TURN, "question": "Und die Kaution?", "client_request_id": "ask-third", "position": 3, "attachments": [],
                              "agent_settings": {"selection": {"model_id": OPUS, "reasoning_effort": "default"}, "file_ids": []}}
    computer.live[chat] = [("accepted", {"chat_id": chat, "turn_id": TURN}), *notes(0, 3)]
    refuse = "window.__refuse = { status: 409, error: 'x', code: 'request_running', recoverable: true, recovery_state: 'running' };"
    context, page = open_app(browser, phase4_server, computer, view, before=refuse)
    here = page.locator("#agentAnswer")
    try:
        # Opened while its third answer is being written, and loaded again then.
        choose(page, "Mietvertrag")
        expect(here).to_contain_text("Schritt 2:", timeout=20000)
        page.wait_for_function(AT_END)
        page.reload()
        expect(here).to_contain_text("Schritt 2:", timeout=20000)
        page.wait_for_function(AT_END)
        assert page.evaluate("() => scrollY") > 1000
        # And it goes along with what comes.
        computer.live[chat] = [*computer.live[chat], *notes(3, 3)]
        expect(here).to_contain_text("Schritt 5:", timeout=20000)
        page.wait_for_function(AT_END)
        # Whoever reads further up finds the same words again, and is left there.
        page.mouse.move(view[0] / 2, 200)
        page.mouse.wheel(0, -1400)
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-attached')")
        page.wait_for_timeout(500)
        there = "() => Math.round([...document.querySelectorAll('p')].find(node => node.textContent.startsWith('Zweite, Absatz 12.')).getBoundingClientRect().top)"
        stood = page.evaluate(there)
        page.reload()
        expect(here).to_contain_text("Schritt 5:", timeout=20000)
        page.wait_for_timeout(1200)
        assert abs(page.evaluate(there) - stood) < 3
        computer.live[chat] = [*computer.live[chat], *notes(6, 2)]
        expect(here).to_contain_text("Schritt 7:", timeout=20000)
        page.wait_for_timeout(400)
        assert abs(page.evaluate(there) - stood) < 3
        assert not page.evaluate("() => document.body.classList.contains('chat-scroll-attached')")
    finally:
        context.close()
