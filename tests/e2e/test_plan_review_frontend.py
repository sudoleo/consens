"""An answer of the user's own plan is read over by another AI
(docs/connect.md "Gegenprüfung"), in the built page: the click, the way to the
computer and to consens, the result in the answer's row.

`Checks` plays the computer and consens' reviews as the contract describes
them. No model, no provider and no Firestore is reached.
"""
import hashlib
import json
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server, _json  # noqa: F401 - pytest finds the server here
from test_connect_frontend import (
    BUDGET, DESKTOP, MAC, MODELS, PHONE_DARK, VIEWS, Computer, _iso, chat_row, device, leaks, open_app, provider, shot, suffix, turn,
)
from test_touch_targets import assert_tappable

from app.services import agent_audit

QUESTION = "Welche Wärmepumpe passt zu einem Altbau von 1965?"
ANSWER = ("Für die meisten Altbauten passt eine **Luft-Wasser-Wärmepumpe**. Sie steht draußen und braucht keine Bohrung.\n\n"
          "Eine Fußbodenheizung ist dafür Pflicht. Lass vor dem Kauf die Heizlast für jeden Raum berechnen.")
WRONG = "Eine Fußbodenheizung ist dafür Pflicht."
NOTE = "Große Heizkörper reichen oft auch. Entscheidend ist, dass das Heizwasser höchstens etwa 55 Grad warm sein muss."
HINT = "Der Chat bis zu dieser Antwort geht dafür an consens. Die Prüfung nutzt dein Tageskontingent."
OTHERS, CLAUDE = "Von anderen KIs prüfen lassen", "Von Claude prüfen lassen"
CHAT = chat_row(1, "Wärmepumpe im Altbau", provider="chatgpt", timestamp=_iso(minutes=-1))
PAGE = f"pc_{MAC}_{CHAT['id']}"
HAIKU = ("anthropic", "Anthropic", {"model": "anthropic/claude-haiku-5.5", "label": "Claude Haiku 5.5"})
SEEK = ("deepseek", "DeepSeek", {"model": "deepseek/deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash"})
OPUS = ("anthropic", "Anthropic", {"model": "opus", "label": "Claude Opus 5.6"})


def audit(who, found=True, status="completed", **failure):
    """What the reviewers found, placed by the server's own code."""
    reviewers = [{"provider": key, "provider_label": label, "model": model, "status": status,
                  **({"failure": failure} if failure else {})} for key, label, model in who]
    if status != "completed":
        return {"reviewers": reviewers}
    marks = [[{"quote": WRONG, "kind": "wrong", "note": NOTE, "source": "https://example.org/heizung"}] if found and not index else []
             for index in range(len(who))]
    claims, unplaced, _ = agent_audit.place_marks(ANSWER, [(label, marks[index], False) for index, (_, label, _) in enumerate(who)])
    return {"reviewers": reviewers, "claims": claims, "unplaced": unplaced, "process": []}


class Checks(Computer):
    def __init__(self, *devices, turns=1, **more):
        saved = [turn(number, QUESTION, ANSWER) for number in range(1, turns + 1)]
        super().__init__(*devices, chats=[dict(CHAT)], turns={CHAT["id"]: saved}, **more)
        self.asked, self.refuse, self.running, self.deleted = [], None, {}, []

    @property
    def turn(self):
        return self.turns[CHAT["id"]][-1]

    def review(self, status, source, request, found):
        digest = hashlib.sha256(ANSWER.encode()).hexdigest()
        return {"version": 1, "mode": "audit", "status": status, "source": source, "request_id": request, "answer_hash": digest,
                "answer_version": 1, "comparisons": [], "created_at": _iso(), "audit": found}

    def keep(self, turn, review):
        turn["agent_review"] = {**review, "versions": [{"id": 1, "text": ANSWER, "hash": review["answer_hash"]}]}
        return {"chat_id": CHAT["id"], "turn_id": turn["id"], "review": turn["agent_review"]}

    def end(self, status="succeeded", found=True, who=(HAIKU, SEEK), **failure):
        """The reviewers are through: at consens, or in the plan's own program."""
        turn = next(item for item in self.turns[CHAT["id"]] if item.get("agent_review", {}).get("status") == "running")
        source, request = turn["agent_review"]["source"], turn["agent_review"]["request_id"]
        result = self.review(status, source, request, audit(who, found, "failed" if failure else "stopped" if status == "cancelled" else "completed", **failure))
        if source == "consens":
            self.running[request] = result
        else:
            self.keep(turn, result)

    def manage(self, route):
        parts = urlsplit(route.request.url).path.split("/")
        if parts[3] != "reviews":
            return super().manage(route)
        method = route.request.method
        self.calls.append((method, "/".join(parts)))
        if method == "POST" and len(parts) == 4:
            body = json.loads(route.request.post_data)
            self.asked.append(body)
            if self.refuse:
                return _json(route, *self.refuse)
            self.running[body["review_id"]] = self.review("running", "consens", body["review_id"], audit((HAIKU, SEEK), status="running"))
            return _json(route, {"review": self.running[body["review_id"]]}, 202)
        if parts[-1] == "stop":
            self.end("cancelled")
            return _json(route, {"status": "success"})
        if parts[4] not in self.running:
            return _json(route, {"error": "x", "code": "interrupted"}, 404)
        if method == "DELETE":
            self.deleted.append(self.running.pop(parts[4]))
            return route.fulfill(status=204)
        return _json(route, {"review": self.running[parts[4]]})

    def reach(self, route):
        request, path = route.request, urlsplit(route.request.url).path
        online = self.devices and self.devices[0]["online"]
        if online and path.endswith("/live") and "agent_review" in self.turn:
            found = self.turn["agent_review"]
            done = found["status"] != "running"
            return _json(route, {"known": True, "done": done, "last_seq": 1, "more": False,
                                 "events": [{"seq": 1, "type": "final" if done else "accepted", "data": {"review": found}}]})
        if online and path.endswith("/stop"):
            self.end("cancelled", who=(OPUS,))
            return _json(route, {"status": "success"}, 202)
        if not online or not path.endswith("/review"):
            return super().reach(route)
        self.calls.append((request.method, path))
        body = json.loads(request.post_data)
        turn = next(item for item in self.turns[CHAT["id"]] if item["id"] == path.split("/")[-2])
        if request.method == "POST":
            self.asked.append(body)
            if self.refuse:
                return _json(route, *self.refuse)
            sent = self.keep(turn, self.review("running", "plan", body["client_request_id"], audit((OPUS,), status="running")))
            return route.fulfill(status=200, content_type="text/event-stream",
                                 body=f"id: 1\nevent: accepted\ndata: {json.dumps({'type': 'accepted', **sent})}\n\n")
        if "code" in body and body["code"] == "not_started":
            turn.pop("agent_review")
            return _json(route, {"chat_id": CHAT["id"], "turn_id": turn["id"], "review": None})
        if "review" in body:
            assert "versions" not in body["review"], "the text is not sent back"
            return _json(route, self.keep(turn, body["review"]))
        if "agent_review" in turn:
            return _json(route, {"chat_id": CHAT["id"], "turn_id": turn["id"], "review": turn["agent_review"]})
        sent = self.keep(turn, self.review("running", "consens", body["request_id"], {"reviewers": []}))
        return _json(route, {**sent, "request": {"earlier": [], "question": QUESTION, "answer": ANSWER, "web_pages": [], "files": []}})


def used_up(plan="claude"):
    item = provider(plan, "limited", "limit_reached", used=(1, 0.61))
    return {plan: item}


def open_chat(page):
    page.wait_for_function("id => (window.bookmarksData || []).some(item => item.id === id)", arg=PAGE)
    page.evaluate("id => window.openBookmark(id)", PAGE)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Heizlast")
    page.wait_for_timeout(600)


def press(page, name):
    return page.locator("#agentAnswer").get_by_role("button", name=name, exact=True)


def places(page):
    """Where the answer, its Copy and the first thing in the check's place stand."""
    return page.evaluate("""() => {
      const box = node => { const { left, top, height } = node.getBoundingClientRect(); return [left, top + height / 2].map(Math.round); };
      const copy = document.querySelector('#agentAnswer .agent-copy-pill');
      const mine = [...copy.parentElement.querySelectorAll('.plan-check > *, .agent-evidence-link:not([hidden])')].find(node => node.offsetWidth);
      return { answer: box(document.querySelector('#agentAnswerBody p')), copy: box(copy)[1], mine: box(mine)[1] };
    }""")


def assert_still(before, now):
    assert now["answer"] == pytest.approx(before["answer"], abs=1)
    assert now["copy"] == pytest.approx(before["copy"], abs=1)
    assert now["mine"] == pytest.approx(before["mine"], abs=1)


@VIEWS
def test_the_check_by_consens_from_the_click_to_the_result(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device(), access=("chatgpt",), turns=2)
    context, page = open_app(browser, phase4_server, computer, view)
    line, hint = page.locator("#agentAnswer .plan-check-run"), page.locator(".plan-check-hint")
    try:
        seen = leaks(page)
        open_chat(page)
        # One button under each answer, the sentence once.
        expect(page.get_by_role("button", name=OTHERS)).to_have_count(2)
        expect(hint).to_have_text(HINT)
        shot(page, f"1-knopf-{suffix(view)}")
        assert not computer.asked
        before = places(page)
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            press(page, OTHERS).click()
        expect(line).to_have_text("Antwort wird geprüft…")
        expect(hint).to_have_text(HINT)
        expect(press(page, "Stoppen")).to_be_visible()
        shot(page, f"2-laeuft-{suffix(view)}")
        during = places(page)
        [asked] = computer.asked
        assert set(asked) <= {"review_id", "written_by", "request", "reviewer_instructions", "timezone"}, "the default lineup is nobody's choice"
        assert (asked["written_by"], asked["request"]["answer"]) == ("chatgpt", ANSWER)

        # Another page finds the running check in the chat, also the phone's.
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        open_chat(page)
        expect(line).to_have_text("Antwort wird geprüft…")
        resumed = places(page)
        page.evaluate("""() => {
          window.answerTops = [];
          function sample() {
            const text = document.querySelector('#agentAnswerBody p');
            answerTops.push(text?.getBoundingClientRect().top ?? -1);
            window.nextSample = requestAnimationFrame(sample);
          }
          sample();
        }""")
        computer.end()
        notes = page.locator('#agentAnswer .agent-evidence-link[data-section="differences"]')
        expect(notes).to_have_accessible_name(re.compile("Anmerkung"))
        expect(line).to_have_count(0)
        expect(hint).to_have_count(0)
        mark = page.locator("#agentAnswerBody .cx-claim")
        expect(mark).to_have_text(WRONG)
        page.wait_for_timeout(1200)
        after = places(page)
        tops = page.evaluate("() => { cancelAnimationFrame(nextSample); return answerTops; }")
        assert max(tops) - min(tops) <= 1
        for now in (during, resumed, after):
            assert_still(before, now)
        shot(page, f"3-ergebnis-{suffix(view)}")
        mark.click()
        expect(page.get_by_text(NOTE)).to_be_visible()
        shot(page, f"4-anmerkung-offen-{suffix(view)}")
        # It lies in the chat, consens has forgotten it, and nothing was asked twice.
        # Both are said to the computer and to consens after the page shows it.
        for _ in range(50):
            if computer.turn["agent_review"]["status"] == "succeeded" and computer.deleted:
                break
            page.wait_for_timeout(100)
        assert computer.turn["agent_review"]["status"] == "succeeded" and len(computer.deleted) == 1 and not computer.running
        assert len(computer.asked) == 1
        # The content went to the check and nowhere else.
        for method, path, body in seen:
            if "Wärmepumpe" in body or "Heizung" in body:
                assert path == "/agent/connect/reviews" or path.startswith("/connect/d/"), (method, path)

        page.keyboard.press("Escape")
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        open_chat(page)
        expect(mark).to_have_text(WRONG)
        assert_still(before, places(page))
        # The older answer still offers it; the sentence is known by now.
        expect(page.get_by_role("button", name=OTHERS)).to_have_count(1)
        expect(hint).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_an_older_answer_says_what_goes_out_before_anything_does(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device(), access=("chatgpt",), turns=2)
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_chat(page)
        before = places(page)
        older = page.locator(".thread-history-turn").first
        press_old = older.get_by_role("button", name=OTHERS, exact=True)
        expect(older.locator(".plan-check-hint")).to_have_count(0)
        press_old.click()
        expect(older.locator(".plan-check-hint")).to_have_text(HINT)
        expect(press_old).to_be_visible()
        page.wait_for_timeout(500)
        assert not computer.asked and not [path for method, path in computer.calls if method == "PATCH"]
        shot(page, f"10-aeltere-antwort-{suffix(view)}")
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            press_old.click()
        expect(older.locator(".plan-check-run")).to_have_text("Antwort wird geprüft…")
        expect(older.locator(".plan-check-hint")).to_have_text(HINT)
        assert len(computer.asked) == 1
        # The same notice also disappears from the latest answer when the
        # first check finishes elsewhere in the chat.
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        computer.end()
        expect(older.locator(".plan-check-run")).to_have_count(0)
        expect(page.locator(".plan-check-hint")).to_have_count(0)
        assert older.evaluate("""node => node.querySelector(".agent-share-pill").parentElement === node.querySelector(".agent-copy-pill").parentElement
          && !node.querySelector(".agent-watch-pill-row")"""), "the notes, Copy and Share stand in one row"
        assert_still(before, places(page))
    finally:
        context.close()


@VIEWS
def test_the_other_plan_checks_and_finds_nothing(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_chat(page)
        expect(press(page, OTHERS)).to_have_count(0)
        expect(page.locator(".plan-check-hint")).to_have_count(0)
        shot(page, f"5-zweites-abo-{suffix(view)}")
        with page.expect_response(lambda response: response.url.endswith("/review")):
            press(page, CLAUDE).click()
        expect(page.locator(".plan-check-run")).to_have_text("Antwort wird geprüft…")
        computer.end(found=False, who=(OPUS,))
        # Said once, in the head over the answer.
        words = page.locator("#agentAnswer").get_by_text(re.compile("^keine Einwände$", re.I))
        expect(words).to_have_count(1)
        expect(words).to_be_visible()
        page.wait_for_timeout(300)
        shot(page, f"6-keine-einwaende-{suffix(view)}")
        [asked] = computer.asked
        assert asked["model_id"] == f"plan:claude:{MODELS['claude'][0]['id']}"
        assert not [path for _, path in computer.calls if "/reviews" in path], "consens has no part in it"
    finally:
        context.close()


def test_the_check_leaves_copy_and_branch_their_place_on_the_narrowest_phone(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, Checks({**device(), "chats": 1}), (320, 568, "light"))
    try:
        open_chat(page)
        check = press(page, CLAUDE)
        expect(check).to_be_visible()
        copy = page.locator("#agentAnswer .agent-copy-pill")
        assert check.bounding_box()["y"] > copy.bounding_box()["y"] + 20, "it takes a line of its own"
        for control in (".agent-copy-pill", ".agent-branch-pill"):
            assert_tappable(page, f"#agentAnswer {control}")
    finally:
        context.close()


@VIEWS
def test_a_used_up_plan_says_when_and_offers_the_other_way_by_name(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    context, page = open_app(browser, phase4_server, computer, view)
    words = page.locator("#agentAnswer .plan-check-words")
    try:
        open_chat(page)
        computer.devices[0]["providers"].update(used_up())
        computer.refuse = ({"error": "x", "code": "limit_reached"}, 409)
        press(page, CLAUDE).click()
        expect(words).to_have_text(re.compile(r"^Claude kann ab (morgen, )?\d\d:\d\d wieder prüfen\.$"))
        expect(press(page, OTHERS)).to_be_visible()
        expect(press(page, CLAUDE)).to_have_count(0)
        shot(page, f"7-limit-{suffix(view)}")
        page.wait_for_timeout(1500)
        assert len(computer.asked) == 1, "the other way is a click of its own"
        assert "agent_review" not in computer.turn
    finally:
        context.close()


@VIEWS
def test_an_empty_allowance_says_when_instead_of_a_button(browser, phase4_server, view):  # noqa: F811
    empty = {**BUDGET, "used": BUDGET["limit"], "remaining": 0}
    computer = Checks(device(), access=("chatgpt",))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_chat(page)
        # The last of it went on something else meanwhile.
        computer.refuse = ({"error": "x", "error_code": "token_budget_exhausted", "token_budget": empty}, 403)
        press(page, OTHERS).click()
        expect(page.locator("#agentAnswer .plan-check-words")).to_have_text(re.compile(r"^Ab \d\d:\d\d kannst du diese Antwort von anderen KIs prüfen lassen\.$"))
        expect(press(page, OTHERS)).to_have_count(0)
        expect(page.locator(".plan-check-hint")).to_have_count(0)
        assert "agent_review" not in computer.turn, "nothing stays written down for a check that never ran"
        shot(page, f"8-kontingent-leer-{suffix(view)}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_stop_and_failure_leave_the_answer_and_a_new_click(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    context, page = open_app(browser, phase4_server, computer, view, language="en")
    words = page.locator("#agentAnswer .plan-check-words")
    try:
        open_chat(page)
        # By keyboard: it stays in the row while the buttons come and go.
        press(page, "Have Claude check this").focus()
        page.keyboard.press("Enter")
        expect(press(page, "Stop")).to_be_focused()
        expect(page.locator("#answerStatus")).to_have_text("Reviewing the answer…")
        page.keyboard.press("Enter")
        expect(press(page, "Have Claude check this")).to_be_focused()
        expect(words).to_have_count(0)

        with page.expect_response(lambda response: response.url.endswith("/review")):
            press(page, "Have Claude check this").click()
        expect(page.locator(".plan-check-run")).to_be_visible()
        computer.end("failed", who=(OPUS,), code="review_unreadable", error="x")
        expect(words).to_have_text("The check didn’t work.")
        expect(page.locator("#answerStatus")).to_have_text("The check didn’t work.")
        shot(page, f"9-fehler-{suffix(view)}")
        page.wait_for_timeout(1500)
        assert len(computer.asked) == 2, "nothing is tried again by itself"
        # The computer goes to sleep: neither way is open, nothing promises one.
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator("#agentAnswer .plan-check-press")).to_have_count(0)
    finally:
        context.close()
