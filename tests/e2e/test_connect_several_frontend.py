"""One question to several models of the user's own plans in the built page
(docs/connect.md, "Several models at once"): the choice in the model menu, the
answers side by side, and going on with one of them."""
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, MENU, OPUS, PHONE, PHONE_DARK, SAVED, Computer, _iso, _json, ask, device, frame, open_app, open_models, phase4_server, pick, reading, shot, side, suffix, turn, unfold)

ONE, TWO = (f"{number:032x}" for number in (0xf1, 0xf2))
ASKED = 0xfa
CLAUDE, GPT = "plan:claude:opus", "plan:chatgpt:gpt-5.6-sol"
QUESTION = "Soll ich das Rad reparieren lassen oder ein neues kaufen?"
TEXTS = {ONE: "**Reparieren.** Rahmen und Bremsen sind laut deiner Beschreibung in Ordnung.\n\n| Teil | Preis |\n|---|---|\n| Kette | 35 € |\n| Kassette | 45 € |\n| Arbeit | 60 € |\n\n"
         "Für **140 €** fährt es wieder wie neu. Ein vergleichbares Rad kostet ab 900 €.\n\n- Frag nach einem festen Preis\n- Lass die Schaltung gleich mit einstellen",
         TWO: "**Neu kaufen** lohnt sich erst, wenn der Rahmen einen Riss hat.\n\nBei dir sind nur Verschleißteile fällig. Ich würde:\n\n1. den Rahmen am Tretlager ansehen lassen\n2. Kette und Kassette tauschen\n3. in zwei Jahren neu überlegen"}


def answering(id, state="running", **more):
    ended = state in ("done", "failed")
    plan, label = ("claude", "Opus 5.6") if id == ONE else ("chatgpt", "GPT-5.6 Sol")
    return {"id": id, "request": f"ask-{id[-2:]}" if state != "queued" else "", "title": label, "label": label, **({"answered_model": "claude-opus-5-6"} if ended and id == ONE else {}), "provider": plan, "state": state,
            "since": _iso(seconds=-14), "ended_at": _iso(seconds=-2) if ended else None, "step": None, "gist": "", "code": None, **more}


class Answers(Computer):
    """A computer that asks two models, each in a chat of its own, and lets the page take one of the answers."""

    def __init__(self, *devices, **more):
        super().__init__(*devices, chats=CHATS, saved=SAVED, **more)
        self.hold, self.waiting = False, []
        self.live, self.picked, self.refuse, self.running = {ONE: [], TWO: []}, [], False, None
        self.unread = []

    def child(self, id):
        return turn(int(id, 16), QUESTION, TEXTS[id], "claude" if id == ONE else "chatgpt", client_request_id=f"ask-{id[-2:]}")

    def end(self, id):
        self.live[id].append(("final", {"status": "success", "response": TEXTS[id], "turn": self.child(id)}))

    def reach(self, route):
        parts = urlsplit(route.request.url).path.split("/")
        id = next((item for item in parts if item in self.live), None)
        done = id and any(kind == "final" for kind, _ in self.live[id])
        if self.running and parts[-2:] == [self.running["chat"], "conversation"]:
            return _json(route, {"status": "success", "chat_id": self.running["chat"], "turns": [], "has_more": False, "next_cursor": None, "running": self.running["turn"]})
        if id and parts[-1] == "conversation":
            return _json(route, {"status": "success", "turns": [self.child(id)] if done else [], "has_more": False, "next_cursor": None,
                                 "running": None if done else {"id": "r", "question": QUESTION, "client_request_id": f"ask-{id[-2:]}"}})
        if id and parts[-1] == "live":
            frames = [{"type": kind, "seq": number, "data": data} for number, (kind, data) in enumerate(self.live[id], 1)]
            after = int(re.search(r"after=(\d+)", route.request.url)[1])
            return _json(route, {"known": True, "done": done, "more": False, "last_seq": len(frames), "events": frames[after:]})
        if id and parts[-2] == "files":  # /connect/d/<device>/files/<chat>
            return _json(route, {"files": [{"id": "a1" * 16, "name": "kosten.csv", "title": "", "mime": "text/csv", "size": 420, "status": "ready", "created_at": _iso(),
                                            "kind": "vm_file", "turn_id": id, "origin": {"source": "vm", "path": "kosten.csv"}}] if id == ONE else []})
        if parts[-1] == "stop":
            return _json(route, {"status": "stopping"})
        if parts[-1] == "pick":
            self.picked.append((parts[-4], parts[-2], route.request.post_data_json))
            if self.hold:
                self.waiting.append(route)
                return None
            if self.refuse:
                return _json(route, {"error": "x", "code": "answer_unavailable"}, 409)
            return self.take(route)
        return super().reach(route)

    def take(self, route):
        parts = urlsplit(route.request.url).path.split("/")
        answer = route.request.post_data_json["answer"]
        return _json(route, {"status": "success", "chat_id": parts[-4], "turn_id": parts[-2], "response": TEXTS[answer],
                             "turn": {**both(answer), **({"unread_notes": self.unread} if self.unread else {})}})


def both(picked=None, helpers=None):
    """The saved turn: every answer under its model's name, or the one that was taken."""
    helpers = helpers or [answering(ONE, "done"), answering(TWO, "done")]
    text, several = "", []
    for id, model, label in ((ONE, CLAUDE, "Opus 5.6"), (TWO, GPT, "GPT-5.6 Sol")):
        text += ("\n\n" if text else "") + f"## {label}\n\n"
        several.append({"model_id": model, "label": label, **({"answered_model": "claude-opus-5-6"} if id == ONE else {}), "reasoning_effort": "default", **({} if picked else {"at": [len(text), len(text) + len(TEXTS[id])]})})
        text += TEXTS[id]
    saved = turn(ASKED, QUESTION, TEXTS[picked] if picked else text, "chatgpt" if picked == TWO else "claude", agent_activity=[
        {"version": 1, "id": "several/tool", "kind": "tool", "name": "ask_several", "status": "succeeded", "helpers": helpers}])
    saved["agent_settings"] |= {"several": several, **({"picked": picked} if picked else {})}
    return saved


def told(page, *helpers, status="running"):
    frame(page, "activity", version=1, id="several/tool", kind="tool", name="ask_several", status=status, helpers=list(helpers))


def models(page):
    """The models of the plan that answers stand behind "Model"."""
    page.locator(MENU).locator('[data-focus-key="level:models"]').click()


def choose_both(page):
    """The way through the menu, from one model to two."""
    menu = page.locator(MENU)
    open_models(page)
    models(page)
    menu.get_by_role("switch", name="Mehrere gleichzeitig fragen").click()
    side(page, "ChatGPT, über dein Abo").click()
    menu.get_by_role("option", name="GPT-5.6 Sol").click()
    return menu


def begin(browser, server, view, computer):
    context, page = open_app(browser, server, computer, view)
    pick(page, OPUS)
    choose_both(page)
    page.keyboard.press("Escape")
    ask(page, QUESTION)
    return context, page


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_menu_takes_several_models(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Answers(device()), view)
    try:
        pick(page, OPUS)
        menu = choose_both(page)
        chip = page.locator(".agent-model-picker .model-picker-display")
        expect(menu.get_by_role("option", name="GPT-5.6 Sol")).to_have_attribute("aria-selected", "true")
        expect(chip).to_contain_text("2 Modelle")
        expect(chip.locator(".model-picker-display-mark > *")).to_have_count(2)
        shot(page, f"mehrere-menue-{suffix(view)}")
        # The other one again: one model is left, and the chip says which.
        menu.get_by_role("option", name="GPT-5.6 Sol").click()
        expect(chip).to_contain_text("Opus 5.6")
        menu.get_by_role("option", name="GPT-5.6 Sol").click()
        side(page, "Claude, über dein Abo").click()
        models(page)
        menu.get_by_role("option", name="Opus 5.6").click()
        expect(chip).to_contain_text("GPT-5.6 Sol")
        menu.get_by_role("switch", name="Mehrere gleichzeitig fragen").click()
        expect(menu.get_by_role("switch", name="Mehrere gleichzeitig fragen")).to_have_attribute("aria-checked", "false")
        expect(chip).to_contain_text("GPT-5.6 Sol")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_answers_stand_side_by_side_until_one_is_taken(browser, phase4_server, view):
    computer = Answers(device())
    context, page = begin(browser, phase4_server, view, computer)
    phone = view[0] < 700
    try:
        [sent] = page.evaluate("() => window.__asked.map(item => item.body)")
        assert [one["model_id"] for one in sent["models"]] == [CLAUDE, GPT]
        columns = page.locator(".several-answer")
        expect(columns).to_have_count(2)
        frame(page, "accepted", status="accepted", chat_id=sent["chat_id"], turn_id=f"{ASKED:032x}")
        told(page, answering(ONE), answering(TWO, "queued"))
        computer.live[ONE].append(("delta", {"text": TEXTS[ONE][:90]}))
        expect(columns.nth(0).locator(".several-body")).to_contain_text("Rahmen und Bremsen")
        if not phone:
            expect(columns.nth(1).locator(".several-line")).to_contain_text("Startet, sobald ein Platz frei ist")
        told(page, answering(ONE, label="Claude Opus 5.7", answered_model="claude-opus-5-7"), answering(TWO, step={"kind": "tool", "name": "web_search", "status": "running", "queries": ["Fahrrad Reparatur Preise"]}))
        expect(columns.first.locator(".several-name")).to_have_text("Claude Opus 5.7")
        expect(page.locator(".several-tab").first).to_contain_text("Claude Opus 5.7")
        expect(columns.first.locator(".several-take")).to_have_attribute("aria-label", "Damit weiter: Claude Opus 5.7")
        shot(page, f"mehrere-laufen-{suffix(view)}")
        # Words that come in move neither the other answer nor the heads.
        parts = ".several-body" if phone else ".several-head, .several-body"
        places = f"() => [...document.querySelectorAll('{parts}')].map(node => node.getBoundingClientRect().top)"
        before = page.evaluate(places)
        computer.live[ONE].append(("delta", {"text": TEXTS[ONE][90:]}))
        expect(columns.nth(0).locator("table")).to_be_visible()
        assert page.evaluate(places) == before
        # One is done and could be taken already, the other cannot.
        computer.end(ONE)
        told(page, answering(ONE, "done"), answering(TWO))
        take = page.get_by_role("button", name="Damit weiter: Opus 5.6")
        expect(take).to_be_visible()
        expect(page.get_by_role("button", name="Damit weiter: GPT-5.6 Sol")).to_have_count(0)
        expect(columns.nth(0).locator(".agent-file-row")).to_contain_text("kosten.csv")
        computer.live[TWO].append(("delta", {"text": TEXTS[TWO]}))
        computer.end(TWO)
        told(page, answering(ONE, "done"), answering(TWO, "done"), status="succeeded")
        saved = both()
        expect(page.locator(".several-body").nth(1).locator("li")).to_have_count(3)
        stood = page.evaluate(places)
        frame(page, "final", status="success", chat_id=sent["chat_id"], turn_id=saved["id"], response=saved["consensus"], turn=saved)
        page.evaluate("() => window.__end()")
        if phone:
            page.get_by_role("tab", name="GPT-5.6 Sol").click()
        other = page.get_by_role("button", name="Damit weiter: GPT-5.6 Sol")
        expect(other).to_be_visible()
        expect(page.locator("#agentAnswerBody")).to_be_hidden()
        assert phone or page.evaluate(places) == stood, "the end of the run moves nothing"
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
        shot(page, f"mehrere-fertig-{suffix(view)}")
        # Only the other one has read what was written meanwhile.
        computer.unread = [{"id": "0123456789ab", "text": "Bitte kürzer"}]
        other.click()
        expect(page.locator("#questionInput")).to_have_value("Bitte kürzer")
        expect(page.locator(".several")).to_have_count(0)
        expect(page.locator("#agentAnswerBody li")).to_have_count(3)
        expect(page.locator("#agentAnswerBody")).not_to_contain_text("Reparieren.")
        expect(page.locator(".agent-model-picker .model-picker-display")).to_contain_text("GPT-5.6 Sol")
        assert [(id, body) for _, id, body in computer.picked] == [(saved["id"], {"answer": TWO, "sign_in": "."})]
        shot(page, f"mehrere-genommen-{suffix(view)}")
        # The others stay readable behind the head of the answer.
        page.locator("#agentAnswerActivity > details > summary").first.click()
        page.locator(".agent-activity-content .helper-row").first.click()
        expect(reading(page, "Opus 5.6").locator("table")).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_each_answer_shows_what_it_changed_in_the_project(browser, phase4_server, view):
    done = [answering(id, "done", copy=True) for id in (ONE, TWO)]
    computer = Answers(device(), turns={CHATS[0]["id"]: [both(helpers=done)]})
    reach, asked = computer.reach, []

    def answer(route):
        address = urlsplit(route.request.url).path
        if "/changes" not in address:
            return reach(route)
        asked.append(address)
        if address.endswith("/look"):
            return _json(route, {"path": "src/preis.js", "kind": "changed", "from": 3, "cut": False, "lines": [["-", "const preis = 900;"], ["+", "const preis = 140;"]]})
        return _json(route, {"left": 0, "files": [{"path": "src/preis.js", "kind": "changed", "added": 1, "removed": 1, "lines": True}, *([
            {"path": "tests/preis.test.js", "kind": "added", "added": 24, "removed": 0, "lines": True}] if ONE in address else [])]})

    computer.reach = answer
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        if view[0] < 700:
            page.get_by_role("button", name="Seitenleiste").first.click()
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        columns = page.locator(".several-answer")
        expect(columns.nth(0).locator(".agent-changes-title")).to_have_text("2 Dateien geändert")
        expect(columns.nth(1).locator(".agent-changes-title")).to_have_text("1 Datei geändert")
        unfold(columns.nth(0))
        columns.nth(0).locator(".agent-changes-file").first.click()
        expect(columns.nth(0).locator(".file-diff-line.is-added")).to_contain_text("const preis = 140;")
        expect(columns.get_by_role("button", name="übernehmen")).to_have_count(0)
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
        page.wait_for_timeout(400)
        shot(page, f"mehrere-dateien-{suffix(view)}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_what_the_taken_answer_changed_waits_for_the_agent(browser, phase4_server, view):
    done = [answering(id, "done", copy=True) for id in (ONE, TWO)]
    computer = Answers(device(), turns={CHATS[0]["id"]: [both(helpers=done)]})
    reach, take, asked = computer.reach, computer.take, []
    left = [{"path": "src/preis.js", "kind": "changed", "added": 1, "removed": 1, "lines": True, "open": "clash"},
            {"path": "tests/preis.test.js", "kind": "added", "added": 24, "removed": 0, "lines": True}]

    def answer(route):
        address = urlsplit(route.request.url).path
        if "/changes" not in address:
            return reach(route)
        asked.append((route.request.method, address))
        if address.endswith("/look"):
            return _json(route, {"path": "src/preis.js", "kind": "changed", "from": 3, "cut": False, "lines": [["-", "const preis = 900;"], ["+", "const preis = 140;"]]})
        return _json(route, {"left": 0, "files": left if ONE in address else left[:1]})

    def taken(route):
        parts = urlsplit(route.request.url).path.split("/")
        saved = both(ONE, done)
        computer.turns = {CHATS[0]["id"]: [saved]}
        return _json(route, {"status": "success", "chat_id": parts[-4], "turn_id": parts[-2], "response": TEXTS[ONE], "turn": saved})

    computer.reach, computer.take = answer, taken
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        if view[0] < 700:
            page.get_by_role("button", name="Seitenleiste").first.click()
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        page.get_by_role("button", name="Damit weiter: Opus 5.6").click()
        expect(page.locator(".several-missing")).to_be_hidden()
        expect(page.get_by_role("button", name="Ins Projekt übernehmen")).to_have_count(0)
        page.locator("#connectPanelButton.is-asking").click()
        panel = page.locator("#connectPanel")
        panel.get_by_role("button", name="2 Dateien noch nicht im Projekt").click()
        panel.locator(".agent-changes-file").first.click()
        expect(panel.locator(".file-diff-line.is-added")).to_contain_text("const preis = 140;")
        expect(panel.get_by_role("button", name="Ins Projekt übernehmen")).to_be_visible()
        page.wait_for_timeout(400)
        shot(page, f"leiste-fehlt-{suffix(view)}")
        page.keyboard.press("Escape")
        expect(panel.get_by_role("button", name="2 Dateien noch nicht im Projekt")).to_be_focused()
        page.keyboard.press("Escape")
        expect(panel).to_be_hidden()
        # One click is the chat's next message: only its AI writes in the project.
        if view == DESKTOP:
            choose_both(page)
            page.keyboard.press("Escape")
        page.locator("#connectPanelButton").click()
        panel.get_by_role("button", name="2 Dateien noch nicht im Projekt").click()
        panel.get_by_role("button", name="Ins Projekt übernehmen").click()
        page.wait_for_function("() => window.__asked.length")
        [sent] = page.evaluate("() => window.__asked.map(item => item.body)")
        assert sent["question"] == "Übernimm die Änderungen aus der Antwort von Opus 5.6 ins Projekt."
        assert "models" not in sent, "one model, whatever is chosen beside the field"
        assert not [one for one in asked if one[0] == "POST" and not one[1].endswith("/look")]
        # Once it has, nothing waits any more.
        left.clear()
        frame(page, "accepted", status="accepted", chat_id=sent["chat_id"], turn_id="f" * 32)
        answered = turn(0xfe, sent["question"], "Beide Dateien sind im Projekt.", "claude", client_request_id=sent["client_request_id"], position=2, created_at=_iso(seconds=5))
        frame(page, "final", status="success", chat_id=sent["chat_id"], turn_id=answered["id"], response="Beide Dateien sind im Projekt.", turn=answered)
        page.evaluate("() => window.__end()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Beide Dateien sind im Projekt.")
        expect(page.locator(".several-missing .agent-changes")).to_have_count(0)
    finally:
        context.close()


def test_a_refused_choice_comes_back(browser, phase4_server):
    computer = Answers(device(), turns={CHATS[0]["id"]: [both()]})
    computer.refuse = True
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator(".several-answer")).to_have_count(2)
        page.get_by_role("button", name="Damit weiter: Opus 5.6").click()
        expect(page.get_by_text("Das hat auf deinem Computer nicht geklappt")).to_be_visible()
        expect(page.locator(".several-answer")).to_have_count(2)
        # The next question goes to one of them: the chat goes on with its answer.
        computer.refuse = False
        pick(page, OPUS)
        ask(page, "Und was kostet eine neue Schaltung?")
        above = page.locator(".thread-history-turn").last
        expect(above.locator("table")).to_be_visible()
        expect(page.locator(".several")).to_have_count(0)
    finally:
        context.close()


def test_a_page_that_comes_later_shows_them_too(browser, phase4_server):
    computer, chat = Answers(device()), CHATS[0]["id"]
    asked = both(helpers=[answering(ONE), answering(TWO)])
    asked |= {"status": "pending", "consensus": "", "assistant_response": ""}
    # While it runs the computer keeps only the choice here. Which version answers is said by the helper.
    chosen = [{name: one[name] for name in ("model_id", "label", "reasoning_effort")} for one in asked["agent_settings"]["several"]]
    settings = {"selection": {"model_id": CLAUDE, "reasoning_effort": "default"}, "file_ids": [], "several": chosen}
    computer.running = {"chat": chat, "turn": {**{name: asked[name] for name in ("id", "question", "client_request_id", "position")}, "attachments": [], "agent_settings": settings}}
    computer.live[chat] = [("accepted", {"chat_id": chat, "turn_id": asked["id"]}), ("activity", {**asked["agent_activity"][0], "status": "running"})]
    computer.live[TWO].append(("delta", {"text": "**Neu kaufen** lohnt sich"}))
    running = "window.__refuse = { status: 409, error: 'x', code: 'request_running', recoverable: true, recovery_state: 'running' };"
    context, page = open_app(browser, phase4_server, computer, before=running)
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator(".several-body").nth(1)).to_contain_text("Neu kaufen lohnt sich")
        expect(page.locator(".several-name")).to_have_text(["Claude Opus", "GPT-5.6 Sol"])
        named = answering(ONE, label="Claude Opus 5.6", title="Claude Opus 5.6", answered_model="claude-opus-5-6")
        computer.live[chat].append(("activity", {**asked["agent_activity"][0], "status": "running", "helpers": [named, answering(TWO)]}))
        expect(page.locator(".several-name")).to_have_text(["Claude Opus 5.6", "GPT-5.6 Sol"])
        page.get_by_role("button", name="GPT-5.6 Sol").first.click()
        expect(reading(page, "GPT-5.6 Sol").locator(".helper-answer")).to_contain_text("Neu kaufen")
    finally:
        context.close()


REFUSE = "window.__refuse = { status: %d, error: 'x', code: '%s', recoverable: %s, recovery_state: '%s' };"
WAY = "Damit weiter: %s"


def test_a_stop_leaves_what_was_finished(browser, phase4_server):
    computer = Answers(device())
    context, page = begin(browser, phase4_server, DESKTOP, computer)
    try:
        [sent] = page.evaluate("() => window.__asked.map(item => item.body)")
        frame(page, "accepted", status="accepted", chat_id=sent["chat_id"], turn_id=f"{ASKED:032x}")
        computer.end(ONE)
        computer.live[TWO].append(("delta", {"text": "**Neu kaufen** lohnt"}))
        told(page, answering(ONE, "done"), answering(TWO))
        expect(page.locator(".several-body").nth(1)).to_contain_text("Neu kaufen")
        page.wait_for_timeout(500)  # a click right after Send counts as a double click
        # The computer needs a moment to end the other one.
        page.evaluate(REFUSE % (409, "request_running", "true", "running"))
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__asked.some(item => item.body.recover_only)")
        cut = both(helpers=[answering(ONE, "done"), answering(TWO, "failed", code="cancelled")])
        page.evaluate("data => { window.__refuse = { status: 200, ...data }; }",
                      {"chat_id": sent["chat_id"], "turn_id": cut["id"], "response": cut["consensus"], "turn": cut})
        expect(page.get_by_role("button", name=WAY % "GPT-5.6 Sol")).to_have_count(0)
        page.get_by_role("button", name=WAY % "Opus 5.6").click()
        expect(page.locator("#agentAnswerBody table")).to_be_visible()
        expect(page.locator(".several")).to_have_count(0)
    finally:
        context.close()


def test_a_choice_stands_whatever_arrives_after_it(browser, phase4_server):
    """The run ends on the computer because of the choice, so its last word is older than the choice."""
    computer = Answers(device())
    context, page = begin(browser, phase4_server, DESKTOP, computer)
    try:
        [sent] = page.evaluate("() => window.__asked.map(item => item.body)")
        frame(page, "accepted", status="accepted", chat_id=sent["chat_id"], turn_id=f"{ASKED:032x}")
        computer.end(TWO)
        told(page, answering(ONE), answering(TWO, "done"))
        with page.expect_response(re.compile("/pick$")):
            page.get_by_role("button", name=WAY % "GPT-5.6 Sol").click()
        saved = both(helpers=[answering(ONE, "failed", code="cancelled"), answering(TWO, "done")])
        frame(page, "final", status="success", chat_id=sent["chat_id"], turn_id=saved["id"], response=saved["consensus"], turn=saved)
        page.evaluate("() => window.__end()")
        expect(page.locator("#agentAnswerBody li")).to_have_count(3)
        expect(page.locator(".several")).to_have_count(0)
        expect(page.locator(".agent-model-picker .model-picker-display")).to_contain_text("GPT-5.6 Sol")
    finally:
        context.close()


def test_what_the_taken_answer_has_not_read_comes_back_also_when_the_run_ends_first(browser, phase4_server):
    computer = Answers(device())
    computer.hold, computer.unread = True, [{"id": "0123456789ab", "text": "Bitte kürzer"}]
    context, page = begin(browser, phase4_server, DESKTOP, computer)
    try:
        [sent] = page.evaluate("() => window.__asked.map(item => item.body)")
        frame(page, "accepted", status="accepted", chat_id=sent["chat_id"], turn_id=f"{ASKED:032x}")
        computer.end(TWO)
        told(page, answering(ONE), answering(TWO, "done"))
        with page.expect_request(re.compile("/pick$")):
            page.get_by_role("button", name=WAY % "GPT-5.6 Sol").click()
        saved = both(helpers=[answering(ONE, "failed", code="cancelled"), answering(TWO, "done")])
        frame(page, "final", status="success", chat_id=sent["chat_id"], turn_id=saved["id"], response=saved["consensus"], turn=saved)
        page.evaluate("() => window.__end()")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        computer.take(computer.waiting[0])
        expect(page.locator("#questionInput")).to_have_value("Bitte kürzer")
        expect(page.locator("#agentAnswerBody li")).to_have_count(3)
    finally:
        context.close()


def test_a_message_waits_for_the_choice_before_it(browser, phase4_server):
    computer = Answers(device(), turns={CHATS[0]["id"]: [both()]})
    computer.hold = True
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        pick(page, OPUS)
        page.get_by_role("button", name=WAY % "GPT-5.6 Sol").click()
        expect(page.locator("#agentAnswerBody li")).to_have_count(3)
        page.locator("#questionInput").fill("Und jetzt?")
        page.locator("#sendButton").click()
        page.wait_for_timeout(300)
        assert not page.evaluate("window.__asked")
        # Refused: the answers and the model are back, and the words are still there.
        [route] = computer.waiting
        _json(route, {"error": "x", "code": "answer_unavailable"}, 409)
        expect(page.locator(".several-answer")).to_have_count(2)
        expect(page.locator("#questionInput")).to_have_value("Und jetzt?")
        expect(page.locator(".agent-model-picker .model-picker-display")).to_contain_text("Opus 5.6")
        assert not page.evaluate("window.__asked")
        page.get_by_role("button", name=WAY % "GPT-5.6 Sol").click()
        page.wait_for_timeout(500)  # a click right after Send counts as a double click
        page.locator("#sendButton").click()
        page.wait_for_timeout(100)
        computer.take(computer.waiting[1])
        page.wait_for_function("() => window.__asked?.length === 1")
        assert page.evaluate("window.__asked[0].body.model_id") == GPT
    finally:
        context.close()


def test_a_message_that_waits_goes_out_only_where_it_was_written(browser, phase4_server):
    computer = Answers(device(), turns={CHATS[0]["id"]: [both()]})
    computer.hold = True
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        page.get_by_role("button", name=WAY % "GPT-5.6 Sol").click()
        page.locator("#questionInput").fill("Und jetzt?")
        page.locator("#sendButton").click()
        page.locator("#bookmarksContainer").get_by_text(CHATS[1]["title"]).click()
        expect(page.locator("#questionInput")).to_have_value("")
        page.locator("#questionInput").fill("Nur ein Entwurf")
        computer.take(computer.waiting[0])
        page.wait_for_timeout(500)
        assert not page.evaluate("window.__asked")
        expect(page.locator("#questionInput")).to_have_value("Nur ein Entwurf")
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator("#questionInput")).to_have_value("Und jetzt?")
    finally:
        context.close()


def test_a_message_that_waits_for_the_folder_goes_out_only_where_it_was_written(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Answers(device(), turns={chat["id"]: [turn(ASKED + number, QUESTION, "Ja.")] for number, chat in enumerate(CHATS[:2])}))
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        # Until it stands there, what is typed is still the draft of the chat before.
        expect(page.get_by_text("Ja.", exact=True).first).to_be_visible()
        pick(page, OPUS)
        page.evaluate("() => { App.connectAccess = { ...App.connectAccess, forMessage: () => new Promise(resolve => { window.__go = resolve; }) }; }")
        page.locator("#questionInput").fill("Und jetzt?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__go")
        page.locator("#bookmarksContainer").get_by_text(CHATS[1]["title"]).click()
        expect(page.locator("#questionInput")).to_have_value("")
        page.evaluate("() => window.__go(undefined)")
        page.wait_for_timeout(500)
        assert not page.evaluate("window.__asked")
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator("#questionInput")).to_have_value("Und jetzt?")
        page.evaluate("() => { App.connectAccess = { ...App.connectAccess, forMessage: async () => undefined }; }")
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__asked?.length === 1")
    finally:
        context.close()


def test_a_message_that_was_refused_chose_nothing(browser, phase4_server):
    computer = Answers(device(), turns={CHATS[0]["id"]: [both()]})
    context, page = open_app(browser, phase4_server, computer, before=REFUSE % (409, "busy", "false", ""))
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator(".several-answer")).to_have_count(2)
        pick(page, OPUS)
        page.locator("#questionInput").fill("Und jetzt?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__asked?.length === 1")
        expect(page.locator(".thread-history-turn .several-answer")).to_have_count(2)
    finally:
        context.close()


def test_a_failed_message_goes_out_again_to_whom_the_picker_names(browser, phase4_server):
    computer = Answers(device())
    context, page = begin(browser, phase4_server, DESKTOP, computer)
    chip = page.locator(".agent-model-picker .model-picker-display")
    again = page.locator(".plan-card .connect-btn, #agentAnswer .agent-retry").first
    fail = {"error": "x", "code": "provider_error", "recoverable": False}
    try:
        page.wait_for_function("() => window.__asked?.length === 1")
        frame(page, "error", **fail)
        page.evaluate("() => window.__end()")
        expect(chip).to_contain_text("2 Modelle")
        again.click()
        page.wait_for_function("() => window.__asked.length === 2")
        assert [one["model_id"] for one in page.evaluate("window.__asked[1].body.models")] == [CLAUDE, GPT]
        frame(page, "error", **fail)
        page.evaluate("() => window.__end()")
        expect(chip).to_contain_text("2 Modelle")
        open_models(page)
        models(page)
        page.locator(MENU).get_by_role("switch", name="Mehrere gleichzeitig fragen").click()
        page.keyboard.press("Escape")
        again.click()
        page.wait_for_function("() => window.__asked.length === 3")
        assert "models" not in page.evaluate("window.__asked[2].body")
    finally:
        context.close()


def test_one_that_broke_off_can_be_read_and_the_demo_shows_none_of_it(browser, phase4_server):
    helpers = [answering(ONE, "failed", code="provider_error"), answering(TWO, "done")]
    context, page = open_app(browser, phase4_server, Answers(device(), turns={CHATS[0]["id"]: [both(helpers=helpers)]}))
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        first = page.locator(".several-answer").first
        expect(first.locator("table")).to_be_visible()
        expect(first.locator(".agent-file-row")).to_contain_text("kosten.csv")
        expect(page.get_by_role("button", name=WAY % "Opus 5.6")).to_have_count(0)
        shot(page, "mehrere-abgebrochen-hell")
        page.evaluate("() => { App.runRegistry.selectConversationBasis(null); App.agentChat.demoView(true); }")
        expect(page.locator(".several")).to_have_count(0)
        assert not page.locator("#agentAnswer.is-several").count()
    finally:
        context.close()


# From the click to the first frame that shows the new state, in ms.
PAINTED = """(selector) => new Promise(done => { const button = [...document.querySelectorAll('.several-take')].find(node => node.offsetParent);
  const start = performance.now(); button.click();
  const look = () => (document.querySelector(selector)?.offsetParent ? done(performance.now() - start) : requestAnimationFrame(look)); requestAnimationFrame(look); })"""


def test_an_answer_is_taken_at_the_click(browser, phase4_server):
    """The page never waits for the computer to show what was clicked, long answers included."""
    long = {ONE: TEXTS[ONE] * 12, TWO: TEXTS[TWO] * 12}
    kept = dict(TEXTS)
    TEXTS.update(long)
    computer = Answers(device(), turns={CHATS[0]["id"]: [both()]})
    try:
        context, page = open_app(browser, phase4_server, computer)
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator(".several-answer")).to_have_count(2)
        assert page.evaluate(PAINTED, "#agentAnswerBody") < 250
        context.close()
    finally:
        TEXTS.update(kept)


def test_pick_keeps_the_account_from_the_click_while_authorizing(browser, phase4_server):
    mac = device()
    mac["providers"]["chatgpt"]["sign_in"] = "a" * 24
    computer = Answers(mac, turns={CHATS[0]["id"]: [both()]})
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.locator("#bookmarksContainer").get_by_text(CHATS[0]["title"]).click()
        expect(page.locator(".several-answer")).to_have_count(2)
        page.evaluate("""() => {
            const user = window.auth.currentUser, original = user.getIdToken.bind(user);
            user.getIdToken = (...args) => {
                user.getIdToken = original;
                return new Promise(resolve => { window.finishAuthorization = () => resolve(original(...args)); });
            };
        }""")
        page.get_by_role("button", name="Damit weiter: Opus 5.6").click()
        page.wait_for_function("() => !!window.finishAuthorization")
        computer.devices[0]["providers"]["chatgpt"]["sign_in"] = "b" * 24
        page.evaluate("() => App.connect.load({force:true, afterPairing:true})")
        assert page.evaluate("() => App.connect.devices()[0].providers.chatgpt.signIn") == "b" * 24
        with page.expect_response(re.compile(r"/pick$")):
            page.evaluate("() => window.finishAuthorization()")
        assert computer.picked[0][2]["sign_in"] == "a" * 24 + "."
    finally:
        context.close()
