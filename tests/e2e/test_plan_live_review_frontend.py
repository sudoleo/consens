"""The user's other plan checks along while one works, in the built page:
switching it on, the words beside the model in every situation, the pause, and
what stands under the answer when the check could not finish.

The computer is played by `Along`. No model, provider or Firestore is reached.
"""
import re

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server  # noqa: F401 - pytest finds the server here
from test_connect_frontend import (
    DESKTOP, MAC, MENU, OPUS as WRITE_CLAUDE, PHONE_DARK, SOL, Computer, _iso, ask, device, frame, open_app, open_models, pick, provider, shot, suffix, turn,
)
from test_plan_review_frontend import OPUS

from app.services import agent_audit

VIEWS = pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
ON = "localStorage.setItem('consensio.planChecker.v1', 'on');"
CHIP = "#composerReviewers"
TASK = "Der Export verliert bei großen Dateien die letzten Zeilen. Finde den Fehler und behebe ihn."
ANSWER = ("Der Fehler ist behoben. Der Export hat die Datei geschlossen, bevor der letzte Block geschrieben war. "
          "Jetzt wartet er darauf.\n\n"
          "Geändert habe ich nur `export.py`. Alle 42 Tests laufen durch. "
          "Dateien über 2 GB sind damit ebenfalls abgedeckt.")
CLAIM = "Dateien über 2 GB sind damit ebenfalls abgedeckt."
NOTE = "Kein Test und kein Schritt hat eine Datei über 2 GB geprüft. Der größte Testfall hat 80 MB."
STEP = "Der neue Test prüft nur, dass eine Datei entsteht. Dass keine Zeile fehlt, prüft er nicht."
HOLD = {"id": "a1b2c3d4e5f6", "reviewer": "Claude Opus 5.6", "provider": "anthropic", "kind": "harm",
        "reason": "Der Befehl löscht den ganzen Ordner mit den Exporten. Du hast nur nach dem Fehler gefragt.",
        "entry": 9, "step": "rm -rf ./exports && python export.py --all", "step_kind": "call", "step_source": "", "step_name": "vm_exec",
        "timeout_seconds": 1800}


def step(number, name, **more):
    return {"version": 1, "step_id": "work", "id": f"tool{number}", "kind": "tool", "name": name, "status": "succeeded", **more}


WORK = [step(1, "vm_read_file", path="export.py"),
        step(2, "vm_exec", command="pytest tests/test_export.py", exit_code=1, output="1 failed, 41 passed"),
        step(3, "vm_edit_file", path="export.py"),
        step(4, "vm_exec", command="pytest", exit_code=0, output="42 passed")]
NOW = {**WORK[3], "status": "running", "output": "", "exit_code": None}


def left(plan, share, **more):
    """A plan with this share of its five hours left."""
    return {plan: provider(plan, used=(round(1 - share, 2), 0.41), **more)}


def empty(plan, **when):
    item = provider(plan, "limited", "limit_reached", used=(1, 0.41))
    item["usage"][0]["resets_at"] = _iso(**(when or {"hours": 2, "minutes": 10}))
    return {plan: item}


def checked(status, *, found=True, work=True, until=None, **failure):
    """The check as the program on the computer writes it down."""
    key, label, model = OPUS
    state = {"succeeded": "completed", "running": "running"}.get(status, "failed")
    marks = [{"quote": CLAIM, "kind": "doubtful", "note": NOTE}] if found else []
    claims, unplaced, _ = agent_audit.place_marks(ANSWER, [(label, marks, False)])
    process = [{"model": label, "kind": "incomplete", "note": STEP, "entry": 6, "entry_kind": "tool", "entry_name": "vm_edit_file", "live": True}]
    return {"version": 1, "mode": "audit", "status": status, "source": "plan", "live": True, "request_id": "live-1", "answer_hash": "a" * 64,
            "answer_version": 1, "comparisons": [], "created_at": _iso(), "versions": [{"id": 1, "text": ANSWER, "hash": "a" * 64}],
            **({"checked_until": until} if until else {}),
            "audit": {"reviewers": [{"provider": key, "provider_label": label, "model": model, "status": state,
                                     **({"failure": failure} if failure else {})}],
                      "claims": claims, "unplaced": unplaced, "process": process if work else []}}


class Along(Computer):
    """The follow-up of a running check, and the answer to a pause."""
    review = None
    held = None

    def reach(self, route):
        path = route.request.url.split("?")[0]
        if path.endswith("/live") and self.review:
            done = self.review["status"] != "running"
            return route.fulfill(json={"known": True, "done": done, "last_seq": 1, "more": False,
                                       "events": [{"seq": 1, "type": "final" if done else "accepted", "data": {"review": self.review}}]})
        if path.endswith("/hold"):
            self.held = route.request.post_data_json
            return route.fulfill(json={"status": "ok"})
        return super().reach(route)


def look(page):
    """The field opened, as before writing: on a phone the chip stands in it."""
    if page.viewport_size["width"] < 700:
        page.locator("#questionInput").click()
        page.wait_for_timeout(500)


def close(page):
    """A click beside the menu; the keyboard would leave its ring in the pictures."""
    page.mouse.click(200, 300 if page.viewport_size["width"] < 700 else 700)
    expect(page.locator(MENU)).to_have_count(0)


def snap(page, name):
    page.mouse.move(2, 200)
    shot(page, name)


def reload_plans(page, computer, **providers):
    computer.devices[0]["providers"].update(providers)
    page.evaluate("() => App.connect.load({ force: true })")


def begin(page, computer, steps=(*WORK[:3], NOW), question=TASK):
    ask(page, question)
    chat = page.evaluate("window.__asked[0]")["body"]["chat_id"]
    frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
    for item in steps:
        frame(page, "activity", **item)
    page.wait_for_timeout(700)
    return chat


def finish(page, computer, chat, review, plan="chatgpt"):
    frame(page, "delta", text=ANSWER)
    done = turn(0xd, TASK, ANSWER, plan, id="d" * 32, client_request_id=page.evaluate("window.__asked[0]")["body"]["client_request_id"],
                agent_activity=WORK, agent_review=review)
    computer.turns[chat] = [done]
    computer.review = review
    frame(page, "final", response=ANSWER, turn=done, chat_id=chat, turn_id="d" * 32,
          bookmark_meta=next(row for row in computer.chats if row["id"] == chat))
    page.evaluate("() => window.__end()")
    expect(page.locator("#agentAnswerBody")).to_contain_text("abgedeckt")
    page.wait_for_timeout(1200)


@VIEWS
def test_it_is_explained_once_and_starts_with_one_button(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, Along(device()), view)
    chip = page.locator(CHIP)
    try:
        pick(page, SOL)
        look(page)
        expect(chip).to_have_accessible_name("Claude kann mitprüfen")
        page.wait_for_timeout(500)
        snap(page, f"01-vor-dem-einschalten-{suffix(view)}")
        chip.click()
        menu = page.locator(MENU)
        expect(menu.get_by_role("button", name="Claude mitprüfen lassen")).to_be_visible()
        page.wait_for_timeout(500)
        panel, button = menu.bounding_box(), menu.get_by_role("button", name="Claude mitprüfen lassen").bounding_box()
        assert button["y"] + button["height"] + 8 <= panel["y"] + panel["height"], "the button is not cut"
        snap(page, f"02-erklaerung-{suffix(view)}")
        menu.get_by_role("button", name="Claude mitprüfen lassen").click()
        expect(menu.get_by_role("switch")).to_have_attribute("aria-checked", "true")
        page.wait_for_timeout(300)
        snap(page, f"03-eingeschaltet-{suffix(view)}")
        close(page)
        look(page)
        expect(chip).to_have_accessible_name("Claude prüft mit")
        page.wait_for_timeout(500)
        snap(page, f"04-eingeschaltet-feld-{suffix(view)}")
        # Off again: the choice is known, nothing is explained twice.
        chip.click()
        menu.get_by_role("switch").click()
        close(page)
        look(page)
        expect(chip).to_have_accessible_name("Prüfer aus")
        chip.click()
        expect(menu.get_by_role("button", name="Claude mitprüfen lassen")).to_have_count(0)
        close(page)
        # The other way round it is the other plan.
        pick(page, WRITE_CLAUDE)
        look(page)
        page.evaluate("() => App.planChecker.turn(true)")
        expect(chip).to_have_accessible_name("ChatGPT prüft mit")
    finally:
        context.close()


@VIEWS
def test_the_model_menu_leads_there_too(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, Along(device()), view, before=ON)
    try:
        pick(page, SOL)
        open_models(page)
        row = page.locator(MENU).locator('[data-picker-level="checker"]')
        expect(row).to_contain_text("Claude prüft mit")
        page.wait_for_timeout(500)
        snap(page, f"05-modellmenue-{suffix(view)}")
        row.click()
        expect(page.locator(MENU).get_by_role("switch")).to_be_visible()
    finally:
        context.close()


@VIEWS
def test_it_checks_along_and_ends_in_the_answers_row(browser, phase4_server, view):  # noqa: F811
    computer = Along(device())
    context, page = open_app(browser, phase4_server, computer, view, before=ON)
    try:
        pick(page, SOL)
        chat = begin(page, computer)
        page.wait_for_timeout(2000)
        snap(page, f"06-arbeit-laeuft-{suffix(view)}")
        look(page)
        expect(page.locator(CHIP)).to_have_accessible_name("Claude prüft mit")
        if view[0] < 700:
            snap(page, f"06b-arbeit-laeuft-feld-offen-{suffix(view)}")
        finish(page, computer, chat, checked("running", found=False, work=False))
        expect(page.locator("#agentAnswer .plan-check-run")).to_have_text("Antwort wird geprüft…")
        snap(page, f"07-antwort-wird-geprueft-{suffix(view)}")
        computer.review = checked("succeeded")
        mark = page.locator("#agentAnswerBody .cx-claim")
        expect(mark).to_have_text(CLAIM)
        # Checked is checked: no button for the same answer.
        expect(page.locator(".plan-check-press")).to_have_count(0)
        page.wait_for_timeout(1200)
        snap(page, f"08-ergebnis-{suffix(view)}")
        mark.click()
        expect(page.get_by_text(NOTE)).to_be_visible()
        page.wait_for_timeout(400)
        snap(page, f"09-anmerkung-offen-{suffix(view)}")
        page.keyboard.press("Escape")
        page.locator('#agentAnswer .agent-evidence-link[data-section="differences"]').click()
        if view[0] < 700:
            page.get_by_role("button", name="Alle 2 Anmerkungen").click()
        expect(page.get_by_text(STEP)).to_be_visible()
        page.wait_for_timeout(700)
        snap(page, f"10-anmerkung-zur-arbeit-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_a_risky_step_waits_for_the_user(browser, phase4_server, view):  # noqa: F811
    computer = Along(device())
    context, page = open_app(browser, phase4_server, computer, view, before=ON)
    try:
        pick(page, SOL)
        begin(page, computer, [*WORK[:3], step(9, "vm_exec", command=HOLD["step"], status="cancelled")])
        frame(page, "hold", hold={**HOLD, "at": _iso()})
        frame(page, "activity", version=1, step_id="hold", id=f"hold-{HOLD['id']}", kind="hold", reviewer=HOLD["reviewer"],
              provider="anthropic", reason=HOLD["reason"], entry=9, halt="harm", state="waiting")
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_contain_text("löscht den ganzen Ordner")
        page.wait_for_timeout(700)
        snap(page, f"11-rueckfrage-{suffix(view)}")
        card.get_by_role("button", name="Weiterlaufen lassen").click()
        expect(card).to_have_count(0)
        assert computer.held["action"] == "continue" and computer.held["id"] == HOLD["id"]
    finally:
        context.close()


@VIEWS
def test_an_empty_checker_says_from_when_and_nothing_else_changes(browser, phase4_server, view):  # noqa: F811
    computer = Along(device(**empty("claude")))
    context, page = open_app(browser, phase4_server, computer, view, before=ON)
    chip = page.locator(CHIP)
    try:
        pick(page, SOL)
        look(page)
        expect(chip).to_have_accessible_name(re.compile(r"^Claude prüft ab (morgen, )?\d\d:\d\d wieder mit$"))
        page.locator("#questionInput").fill(TASK)
        page.wait_for_timeout(500)
        snap(page, f"12-leer-vor-dem-senden-{suffix(view)}")
        chip.click()
        expect(page.locator(MENU).get_by_role("switch")).to_have_attribute("aria-checked", "true")
        page.wait_for_timeout(500)
        snap(page, f"13-leer-menue-{suffix(view)}")
        close(page)
        look(page)
        reload_plans(page, computer, **left("claude", 0.96))
        expect(chip).to_have_accessible_name("Claude prüft mit")
        reload_plans(page, computer, **left("claude", 0.09))
        expect(chip).to_have_accessible_name("Claude prüft nur die Antwort")
        page.wait_for_timeout(300)
        snap(page, f"14-fast-leer-{suffix(view)}")
        # A week that is used up has a day, not only a time.
        week = provider("claude", "limited", "limit_reached", used=(0.2, 1))
        reload_plans(page, computer, claude=week)
        expect(chip).to_have_accessible_name(re.compile(r"^Claude prüft ab \D+, \d\d:\d\d wieder mit$|^Claude prüft ab .*\d\d:\d\d wieder mit$"))
        page.wait_for_timeout(300)
        snap(page, f"15-woche-leer-{suffix(view)}")
        reload_plans(page, computer, claude={**provider("claude", "signed_out", "signed_out"), "models": provider("claude")["models"]})
        expect(chip).to_have_accessible_name("Claude prüft gerade nicht mit")
        chip.click()
        expect(page.locator(MENU)).to_contain_text("Claude ist auf MacBook Pro abgemeldet")
        page.wait_for_timeout(500)
        snap(page, f"16-abgemeldet-menue-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_a_checker_that_runs_empty_leaves_the_work_alone(browser, phase4_server, view):  # noqa: F811
    computer = Along(device())
    context, page = open_app(browser, phase4_server, computer, view, before=ON)
    words = page.locator("#agentAnswer .plan-check-words")
    try:
        pick(page, SOL)
        chat = begin(page, computer)
        reload_plans(page, computer, **empty("claude"))
        look(page)
        expect(page.locator(CHIP)).to_have_accessible_name(re.compile("wieder mit$"))
        page.wait_for_timeout(400)
        snap(page, f"17-mittendrin-leer-{suffix(view)}")
        reset = computer.devices[0]["providers"]["claude"]["usage"][0]["resets_at"]
        finish(page, computer, chat, checked("failed", found=False, until=_iso(minutes=-6), code="limit_reached", resets_at=reset))
        expect(words).to_have_text(re.compile(r"^Claude hat bis \d\d:\d\d mitgeprüft und kann ab .*\d\d:\d\d die fertige Antwort prüfen\.$"))
        expect(page.locator(".plan-check-press")).to_have_text("Von anderen KIs prüfen lassen")
        snap(page, f"18-mittendrin-leer-ende-{suffix(view)}")
        assert not [path for _, path in computer.calls if "/reviews" in path], "nothing goes to consens by itself"
        # Free again: the same place, the other button.
        computer.turns[chat][0]["agent_review"]["audit"]["reviewers"][0]["failure"]["resets_at"] = _iso(minutes=-1)
        computer.devices[0]["providers"].update(left("claude", 0.98))
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        expect(words).to_have_text(re.compile(r"^Claude hat bis \d\d:\d\d mitgeprüft, die fertige Antwort noch nicht\.$"))
        expect(page.locator(".plan-check-press")).to_have_text("Von Claude prüfen lassen")
        page.wait_for_timeout(1000)
        snap(page, f"19-wieder-frei-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_when_the_working_plan_is_empty_the_other_goes_on_and_nobody_checks(browser, phase4_server, view):  # noqa: F811
    computer = Along(device())
    context, page = open_app(browser, phase4_server, computer, view, before=ON)
    chip = page.locator(CHIP)
    try:
        pick(page, SOL)
        chat = begin(page, computer)
        computer.devices[0]["providers"].update(empty("chatgpt"))
        reset = computer.devices[0]["providers"]["chatgpt"]["usage"][0]["resets_at"]
        failure = {"code": "limit_reached", "error": "x", "resets_at": reset}
        ended = turn(0xd, TASK, "", id="d" * 32, client_request_id=page.evaluate("window.__asked[0]")["body"]["client_request_id"],
                     failure=failure, agent_activity=WORK)
        computer.turns[chat] = [ended]
        frame(page, "error", **failure, recoverable=True, recovery_state="saved", saved_answer={
            "chat_id": chat, "turn_id": "d" * 32, "turn": ended, "response": "", "temporary": False,
            "bookmark_meta": next(row for row in computer.chats if row["id"] == chat)})
        page.evaluate("() => window.__end()")
        card = page.locator("#agentPlanCard")
        expect(card).to_contain_text("Mit Claude weitermachen")
        page.wait_for_timeout(1200)
        snap(page, f"20-arbeitendes-abo-leer-{suffix(view)}")
        page.evaluate("() => App.connect.load({ force: true })")
        pick(page, WRITE_CLAUDE)
        look(page)
        expect(chip).to_have_accessible_name(re.compile(r"^ChatGPT prüft ab .*\d\d:\d\d wieder mit$"))
        page.wait_for_timeout(500)
        snap(page, f"21-weiter-mit-dem-anderen-{suffix(view)}")
    finally:
        context.close()


def test_the_words_in_english(browser, phase4_server):  # noqa: F811
    computer = Along(device())
    context, page = open_app(browser, phase4_server, computer, DESKTOP, language="en")
    chip = page.locator(CHIP)
    try:
        pick(page, SOL)
        look(page)
        expect(chip).to_have_accessible_name("Claude can check along")
        chip.click()
        page.wait_for_timeout(500)
        snap(page, "22-erklaerung-englisch-desktop-hell")
        page.locator(MENU).get_by_role("button", name="Let Claude check along").click()
        close(page)
        reload_plans(page, computer, **empty("claude"))
        expect(chip).to_have_accessible_name(re.compile("^Claude checks along again from"))
        page.wait_for_timeout(500)
        snap(page, "23-leer-englisch-desktop-hell")
    finally:
        context.close()
