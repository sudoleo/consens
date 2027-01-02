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
    BUDGET, DESKTOP, MAC, MODELS, PHONE, PHONE_DARK, VIEWS, Computer, _iso, chat_row, device, leaks, open_app, provider, shot, suffix, turn,
)
from test_touch_targets import assert_tappable

from app.services import agent_audit

QUESTION = "Welche Wärmepumpe passt zu einem Altbau von 1965?"
ANSWER = ("Für die meisten Altbauten passt eine **Luft-Wasser-Wärmepumpe**. Sie steht draußen und braucht keine Bohrung.\n\n"
          "Eine Fußbodenheizung ist dafür Pflicht. Lass vor dem Kauf die Heizlast für jeden Raum berechnen.")
WRONG = "Eine Fußbodenheizung ist dafür Pflicht."
NOTE = "Große Heizkörper reichen oft auch. Entscheidend ist, dass das Heizwasser höchstens etwa 55 Grad warm sein muss."
SAID = ("Die Luft-Wasser-Wärmepumpe passt, und die Heizlast solltest du wirklich berechnen lassen. Falsch ist, dass du eine "
        "Fußbodenheizung brauchst: Oft genügen größere Heizkörper. Kläre das, bevor du den Umbau planst.")
MUCH = """Beide Funktionen sind im Code vorhanden. **Die Markierung versagt aber gerade dann, wenn du den Text änderst**, und das wolltest du ja können. Übernimm die Änderung erst, wenn Punkt 1 behoben ist.

1. **Doppelte Läufe werden nur bei gleichem Text erkannt** (`static/js/plan-schedules.js`, `twins()`).
   - **Problem:** Verglichen wird nur der Auftragstext. Nach einer Textänderung fehlt die Markierung, und die Aufgabe wird erneut zum Übernehmen angeboten.
   - **Beleg:** Der Test prüft die Markierung nur mit unverändertem Text.
   - **Richtig wäre:** beim Übernehmen die Herkunft speichern und den Doppellauf daran erkennen.

2. **Nicht jeder fertige Lauf lässt sich öffnen** (`connect/schedules.mjs`, `claudeRuns()` und `openable()`).
   - **Problem:** Es gehen nur Läufe mit vorhandener Aufzeichnung. Die übrigen erscheinen ohne Begründung.
   - **Richtig wäre:** die Einschränkung in der Oberfläche nennen.

3. **Eine Änderung war nicht verlangt** (`static/js/plan-schedules.js`, `chatgptNote()` und `hide()`).
   - **Problem:** Der Hinweis zu chatgpt.com wurde umgebaut, und die Antwort erwähnt es nicht.

**Nicht prüfbar:** Ob alle Tests grün sind, konnte ich nicht bestätigen."""
CLEAR = "Ich habe die Angaben zur Wärmepumpe, zur Fußbodenheizung und zur Heizlast geprüft und habe keinen Einwand."
HINT = "consens erhält den Chat bis hierher und nutzt dein Tageskontingent."
OTHERS, CLAUDE = "Von consens prüfen lassen", "Von Claude prüfen lassen"
CHAT = chat_row(1, "Wärmepumpe im Altbau", provider="chatgpt", timestamp=_iso(minutes=-1))
PAGE = f"pc_{MAC}_{CHAT['id']}"
HAIKU = ("anthropic", "Anthropic", {"model": "anthropic/claude-haiku-5.5", "label": "Claude Haiku 5.5"})
SEEK = ("deepseek", "DeepSeek", {"model": "deepseek/deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash"})
OPUS = ("anthropic", "Anthropic", {"model": "opus", "label": "Claude Opus 5.6"})
SOL = ("openai", "OpenAI", {"model": "gpt-5.6-sol", "label": "GPT-5.6 Sol"})
CHOOSE = "Prüfer wählen"
AIS = "2 unabhängige KIs verschiedener Anbieter"


def audit(who, found=True, status="completed", said=SAID, **failure):
    """What the reviewers found, placed by the server's own code."""
    reviewers = [{"provider": key, "provider_label": label, "model": model, "status": status,
                  **({"summary": said if found and not index else CLEAR} if status == "completed" else {}),
                  **({"failure": failure} if failure else {})} for index, (key, label, model) in enumerate(who)]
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

    def state(self):
        return {**super().state(), "reviewers": {"claude": ["openai", "gemini"], "chatgpt": ["anthropic", "gemini"]}}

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
            who = OPUS if body["model_id"].startswith("plan:claude:") else SOL
            sent = self.keep(turn, self.review("running", "plan", body["client_request_id"], audit((who,), status="running")))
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


def assert_in_view(page, element):
    """Clear of the field below and of the header above."""
    box, field = element.bounding_box(), page.locator("#agentComposer, .question-container, #questionInput").last.bounding_box()
    assert box["y"] > 40 and box["y"] + box["height"] <= field["y"] + 2, (box, field)


@VIEWS
def test_the_check_by_consens_from_the_click_to_the_result(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device(), access=("chatgpt",), turns=2)
    context, page = open_app(browser, phase4_server, computer, view)
    now, hint = page.locator("#agentAnswer .plan-check-now"), page.locator(".plan-check-hint")
    try:
        seen = leaks(page)
        open_chat(page)
        # One button under each answer, the sentence once.
        expect(page.get_by_role("button", name=OTHERS)).to_have_count(2)
        expect(hint).to_have_text(HINT)
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        gap = hint.evaluate("""el => {
          const field = document.querySelector('.input-section'), text = document.createRange();
          text.selectNodeContents(el);
          const fade = field.getBoundingClientRect().top + parseFloat(getComputedStyle(field, '::before').top);
          return fade - text.getBoundingClientRect().bottom;
        }""")
        assert gap >= 2, gap
        shot(page, f"1-knopf-{suffix(view)}")
        assert not computer.asked
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            press(page, OTHERS).click()
        # The one move of the page: whoever pressed sees where the reviewers will speak.
        expect(now).to_have_text("consens prüft…Stoppen")
        expect(hint).to_have_count(0)
        page.wait_for_timeout(900)
        assert_in_view(page, now)
        shot(page, f"2-laeuft-{suffix(view)}")
        during = places(page)
        [asked] = computer.asked
        assert set(asked) <= {"review_id", "written_by", "request", "reviewer_instructions", "timezone"}, "the default lineup is nobody's choice"
        assert (asked["written_by"], asked["request"]["answer"]) == ("chatgpt", ANSWER)

        # Another page finds the running check in the chat, also the phone's.
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        open_chat(page)
        expect(now).to_have_text("consens prüft…Stoppen")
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
        # Each of them in its own words, below the answer.
        voices = page.locator("#agentAnswer .review-message-voice")
        expect(voices).to_have_count(2)
        expect(voices.nth(0)).to_have_text(f"Claude Haiku 5.5{SAID}")
        expect(voices.nth(1)).to_have_text(f"DeepSeek V4.1 Flash{CLEAR}")
        expect(hint).to_have_count(0)
        mark = page.locator("#agentAnswerBody .cx-claim")
        expect(mark).to_have_text(WRONG)
        page.wait_for_timeout(1200)
        after = places(page)
        tops = page.evaluate("() => { cancelAnimationFrame(nextSample); return answerTops; }")
        assert max(tops) - min(tops) <= 1
        assert during["mine"] == pytest.approx(during["copy"], abs=1), "the pressed button keeps its place"
        assert_still(resumed, after)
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
        expect(voices).to_have_count(2)
        # The older answer still offers it; the sentence is known by now.
        expect(page.get_by_role("button", name=OTHERS)).to_have_count(1)
        expect(hint).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("back", [0, 175], ids=["at-end", "reading"])
def test_older_check_finishing_after_reload_preserves_the_end_or_the_readers_place(browser, phase4_server, back):
    computer = Checks(device(), access=("chatgpt",), turns=2)
    context, page = open_app(browser, phase4_server, computer, (390, 844, "light"))
    try:
        open_chat(page)
        older = page.locator(".thread-history-turn").first
        check = older.get_by_role("button", name=OTHERS, exact=True)
        check.click()
        expect(older.locator(".plan-check-hint")).to_have_text(HINT)
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            check.click()
        # A newly opened page has no space set aside for the pending review.
        page.reload()
        open_chat(page)
        expect(older.locator(".plan-check-now")).to_be_visible()
        page.evaluate("d => scrollTo(0, document.scrollingElement.scrollHeight - innerHeight - d)", back)
        measure = "() => [scrollY, document.scrollingElement.scrollHeight - innerHeight - scrollY]"
        before, gap = page.evaluate(measure)
        assert gap == pytest.approx(back, abs=1)
        computer.end()
        expect(older.locator(".review-message-body")).to_contain_text(SAID)
        after, gap = page.evaluate(measure)
        assert after + gap > before + back + 50
        if back:
            assert after == pytest.approx(before, abs=1)
        else:
            assert gap <= 1
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_an_older_answer_says_what_goes_out_before_anything_does(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device(), access=("chatgpt",), turns=2)
    context, page = open_app(browser, phase4_server, computer, view,
                             before="localStorage.setItem('consensio.planCheckExplained.v1','true');")
    try:
        open_chat(page)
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
        said = older.locator(".review-message-body")
        expect(older.locator(".plan-check-now")).to_have_text("consens prüft…Stoppen")
        assert len(computer.asked) == 1
        assert page.evaluate("[App.userSettings.get('plan_check_read'), App.userSettings.get('plan_check_confirmed') ?? null]") == [True, None]
        expect(page.locator(".plan-check-hint")).to_have_count(0)
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(300)
        reading = places(page)
        computer.end()
        expect(said).to_contain_text(SAID)
        expect(said.locator(".review-message-act")).to_have_count(0)
        expect(page.locator(".plan-check-hint")).to_have_count(0)
        assert older.evaluate("""node => node.querySelector(".agent-share-pill").parentElement === node.querySelector(".agent-copy-pill").parentElement
          && !node.querySelector(".agent-watch-pill-row")"""), "the notes, Copy and Share stand in one row"
        page.wait_for_timeout(500)
        assert_still(reading, places(page))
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
        said = page.locator("#agentAnswer .review-message-body")
        expect(page.locator("#agentAnswer .plan-check-now")).to_have_text("Claude prüft…Stoppen")
        expect(said).to_have_count(0)
        computer.end(found=False, who=(OPUS,))
        expect(said.locator(".review-message-voice")).to_have_text(f"Claude{CLEAR}")
        expect(said.get_by_role("button")).to_have_count(3)
        # Counted once, in the head over the answer.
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


def reviewers(page):
    """The open menu's rows: name, what stands at the right, what stands below, and whether it can be pressed."""
    return page.locator(".reviewer-menu .reviewer-row").evaluate_all("""rows => rows.map(row => [...['name', 'value', 'note'].map(part =>
      row.querySelector(`.reviewer-${part}`)?.textContent || ''), !row.hasAttribute('aria-disabled')])""")


def assert_one_edge(page):
    """Marks, names and values stand on one edge each, and nothing is cut."""
    found = page.locator(".reviewer-menu").evaluate("""menu => {
      const edge = (part, side) => [...menu.querySelectorAll(part)].map(node => Math.round(node.getBoundingClientRect()[side]));
      return { marks: edge('.reviewer-mark', 'left'), names: [...edge('.reviewer-name', 'left'), ...edge('.reviewer-note', 'left')],
        values: edge('.reviewer-end:not(:empty)', 'right'), plans: [...menu.querySelectorAll(':scope > .reviewer-row')].map(node => node.offsetHeight),
        cut: [...menu.querySelectorAll('.reviewer-name, .reviewer-note, .reviewer-value')].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent) };
    }""")
    assert all(len(set(found[part])) <= 1 for part in ("marks", "names", "values")) and not found["cut"], found
    return found["plans"]


def assert_one_grid(page):
    """One edge for each column, and the plans' rows equally high."""
    heights = assert_one_edge(page)
    assert len(set(heights)) == 1, heights


@VIEWS
def test_another_reviewer_reads_this_one_answer(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    context, page = open_app(browser, phase4_server, computer, view)
    more, menu = press(page, CHOOSE), page.locator(".reviewer-menu")
    said = page.locator("#agentAnswer .review-message-body")
    try:
        open_chat(page)
        expect(press(page, CLAUDE)).to_be_visible()
        before = places(page)
        shot(page, f"14-pfeil-{suffix(view)}")
        more.click()
        expect(menu).to_be_visible()
        expect(more).to_have_attribute("aria-expanded", "true")
        assert reviewers(page) == [["Claude", "39 % übrig", "", True], ["ChatGPT", "39 % übrig", "", True], ["consens", "", AIS, True]]
        expect(menu.locator(".reviewer-set .model-picker-preset-mark")).to_have_count(2)
        assert_one_grid(page)
        page.wait_for_timeout(500)
        assert_still(before, places(page))
        shot(page, f"15-auswahl-{suffix(view)}")
        page.keyboard.press("Escape")
        expect(menu).to_have_count(0)
        expect(more).to_be_focused()
        page.wait_for_timeout(400)
        page.keyboard.press("Enter")
        expect(menu).to_be_visible()
        page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowDown")
        with page.expect_response(lambda response: response.url.endswith("/review")):
            page.keyboard.press("Enter")
        # The plan that answered reads it once more, and says so under its own name.
        expect(page.locator("#agentAnswer .plan-check-now")).to_have_text("ChatGPT prüft…Stoppen")
        expect(more).to_have_count(0)
        [asked] = computer.asked
        assert asked["model_id"].startswith("plan:chatgpt:")
        assert page.evaluate("() => App.planChecker.source()") == "", "nothing is chosen for the next answers"
        page.wait_for_timeout(900)
        waiting = places(page)
        shot(page, f"16-dasselbe-abo-laeuft-{suffix(view)}")
        computer.end(who=(SOL,))
        expect(said.locator(".review-message-voice")).to_have_text(f"ChatGPT{SAID}")
        page.wait_for_timeout(900)
        assert_still(waiting, places(page))
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        open_chat(page)
        expect(said.locator(".review-message-voice")).to_have_text(f"ChatGPT{SAID}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_consens_is_a_choice_beside_the_plans(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device(), turns=2)
    computer.devices[0]["providers"].update(used_up("chatgpt"))
    context, page = open_app(browser, phase4_server, computer, view)
    more, menu = press(page, CHOOSE), page.locator(".reviewer-menu")
    try:
        open_chat(page)
        more.click()
        expect(menu).to_be_visible()
        rows = reviewers(page)
        assert [(name, able) for name, _, _, able in rows] == [("Claude", True), ("ChatGPT", False), ("consens", True)]
        assert re.match(r"^Aufgebraucht bis ", rows[1][1]), rows
        assert_one_grid(page)
        # A reviewer that cannot now says why, and pressing it does nothing.
        menu.get_by_role("menuitem", name="ChatGPT").dispatch_event("click")
        page.wait_for_timeout(300)
        shot(page, f"17-auswahl-limit-{suffix(view)}")
        assert not computer.asked
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            menu.get_by_role("menuitem", name="consens").click()
        expect(page.locator("#agentAnswer .plan-check-now")).to_have_text("consens prüft…Stoppen")
        computer.end()
        expect(page.locator("#agentAnswer .review-message-voice")).to_have_count(2)
        page.locator(".thread-history-turn").first.get_by_role("button", name=CHOOSE).click()
        expect(menu).to_be_visible()
        assert reviewers(page)[2] == ["consens", "", AIS, True]
    finally:
        context.close()


@VIEWS
def test_who_reads_at_consens_is_chosen_in_the_menu(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    context, page = open_app(browser, phase4_server, computer, view,
                             before="localStorage.setItem('consensio.planCheckExplained.v1','true');")
    menu = page.locator(".reviewer-menu:not(.is-leaving)").last
    chosen = "() => [...document.querySelectorAll('.reviewer-family[aria-checked=true]')].map(node => node.dataset.family)"
    try:
        open_chat(page)
        press(page, CHOOSE).click()
        page.wait_for_timeout(400)
        assert_one_grid(page)
        hint = menu.locator(".reviewer-apart .reviewer-out")
        expect(hint).to_have_text(HINT)
        expect(hint).to_be_in_viewport(ratio=1)
        assert not computer.asked
        shot(page, f"19-kis-{suffix(view)}")
        if view[0] < 700:
            assert_tappable(page, ".reviewer-set")
        menu.get_by_role("menuitem", name="KIs wählen").click()
        rows = page.locator(".reviewer-family")
        expect(rows.first).to_be_visible()
        page.wait_for_timeout(500)
        hint = menu.locator(".reviewer-foot .reviewer-out")
        expect(hint).to_have_text(HINT)
        expect(hint).to_be_in_viewport(ratio=1)
        assert not computer.asked
        shot(page, f"20-kis-wahl-{suffix(view)}")
        before = page.evaluate(chosen)
        assert before and "openai" not in before, "nobody checks an answer of their own"
        expect(page.locator('.reviewer-family[data-family="openai"]')).to_have_attribute("aria-disabled", "true")
        tops = rows.evaluate_all("nodes => nodes.map(node => node.getBoundingClientRect().top)")
        page.locator('.reviewer-family[aria-checked="false"]:not([aria-disabled])').first.click()
        after = page.evaluate(chosen)
        assert len(after) == len(before) + 1
        assert rows.evaluate_all("nodes => nodes.map(node => node.getBoundingClientRect().top)") == pytest.approx(tops, abs=1), "a pick moves no row"
        page.wait_for_timeout(300)
        shot(page, f"21-kis-gewaehlt-{suffix(view)}")
        assert menu.locator(".reviewer-mark img").evaluate_all("nodes => nodes.every(node => getComputedStyle(node).objectFit === 'contain')"), "no mark is stretched"
        foot = menu.locator(".reviewer-go").bounding_box()
        assert foot["y"] + foot["height"] <= view[1], "the button stays in the window"
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            menu.get_by_role("menuitem", name=f"Mit {len(after)} KIs prüfen").click()
        [asked] = computer.asked
        assert set(after) <= set(asked["comparison_models"])
    finally:
        context.close()


def test_a_reason_is_read_whole_on_the_narrowest_phone(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, Checks(device(check=0)), (320, 700, "light"))
    try:
        open_chat(page)
        press(page, CHOOSE).click()
        expect(page.locator(".reviewer-menu")).to_be_visible()
        assert reviewers(page)[1] == ["ChatGPT", "", "Das consens-Programm auf MacBook Pro ist veraltet.", False]
        assert_one_edge(page)
    finally:
        context.close()


@VIEWS
def test_the_button_has_air_and_its_words_keep_their_line(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, Checks(device(), access=("chatgpt",)), view)
    try:
        open_chat(page)
        press(page, OTHERS).hover()
        page.wait_for_timeout(300)
        shot(page, f"18-knopf-unter-der-maus-{suffix(view)}")
        box = page.evaluate("""() => {
          const edges = node => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; };
          const press = document.querySelector('#agentAnswer .plan-check-press'), words = document.createRange();
          words.selectNodeContents(press.lastChild);
          const row = document.querySelector('#agentAnswer .agent-copy-pill').parentElement;
          return { text: edges(document.querySelector('#agentAnswerBody p')), press: edges(press), mark: edges(press.querySelector('.plan-check-mark')), words: edges(words),
            more: edges(document.querySelector('#agentAnswer .plan-check-more')),
            glyphs: [...row.querySelectorAll('.consensus-share-pill')].filter(node => node.offsetWidth).map(edges) };
        }""")
        assert box["mark"]["left"] - box["press"]["left"] == pytest.approx(10, abs=1)
        assert box["press"]["right"] - box["words"]["right"] == pytest.approx(10, abs=1)
        if view[0] > 700:
            assert box["mark"]["left"] == pytest.approx(box["text"]["left"], abs=1)
        spaces = [box["press"], box["more"], *box["glyphs"]]
        for index, one in enumerate(spaces):
            for other in spaces[index + 1:]:
                assert (one["right"] <= other["left"] + 0.5 or other["right"] <= one["left"] + 0.5
                        or one["bottom"] <= other["top"] + 4.5 or other["bottom"] <= one["top"] + 4.5), (one, other)
        assert box["more"]["right"] - box["more"]["left"] >= (44 if view[0] < 700 else 28)
        if view[0] < 700:
            assert_tappable(page, "#agentAnswer .plan-check-more")
    finally:
        context.close()


@pytest.mark.parametrize("view", [(320, 568, "dark"), (390, 844, "light"), (430, 932, "dark")], ids=suffix)
def test_sources_and_more_stay_beside_copy_above_the_reviewer(browser, phase4_server, view):
    computer = Checks({**device(), "chats": 1})
    sources = [{"url": f"https://example.org/weather/{i}", "title": f"Wetterbericht {i}"} for i in range(15)]
    activity = {"version": 1, "id": "search", "step_id": "step", "kind": "tool", "name": "web_search",
                "status": "succeeded", "sources": sources, "count": len(sources)}
    answer = "Morgen, Montag, 28. Dezember 2026, werden in Leipzig **4 bis 9 °C** erwartet. Früh regnet es, ab dem Vormittag bleibt es überwiegend trocken."
    computer.turn.update(question="Wie wird das Wetter morgen in Leipzig?", consensus=answer,
                         assistant_response=answer, agent_activity=[activity])
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.wait_for_function("id => (window.bookmarksData || []).some(item => item.id === id)", arg=PAGE)
        page.evaluate("id => window.openBookmark(id)", PAGE)
        row = page.locator("#agentAnswer .agent-review")
        source = row.locator('[data-section="sources"]')
        expect(source).to_contain_text("15")
        expect(press(page, CLAUDE)).to_be_visible()

        def positions():
            selectors = [".agent-copy-pill", ".agent-share-pill", '[data-section="sources"]', ".agent-more-pill"]
            for selector in selectors:
                expect(row.locator(selector)).to_be_visible()
            # Starting a review scrolls its output into view. Compare every
            # target in one frame, including the one below the glyphs.
            *boxes, reviewer = row.evaluate("""(row, cells) => cells.map(selector =>
                row.querySelector(selector).getBoundingClientRect().toJSON())""", [*selectors, ".plan-check-ask"])
            assert max(b["y"] for b in boxes) - min(b["y"] for b in boxes) <= 1, boxes
            assert all(a["x"] + a["width"] <= b["x"] + 0.5 for a, b in zip(boxes, boxes[1:])), boxes
            assert boxes[-1]["x"] + boxes[-1]["width"] <= view[0]
            assert reviewer["y"] >= boxes[0]["y"] + boxes[0]["height"] - 1
            return [b["x"] for b in boxes]

        before = positions()
        shot(page, f"wetter-aktionen-{view[0]}")
        row.locator(".agent-more-pill").click()
        expect(page.locator(".answer-more-menu")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.locator(".answer-more-menu")).to_be_hidden()
        with page.expect_response(lambda response: response.url.endswith("/review")):
            press(page, CLAUDE).click()
        expect(row.locator(".plan-check-now")).to_be_visible()
        assert positions() == pytest.approx(before, abs=1)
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
        expect(page.locator("#agentAnswer .plan-check-words")).to_have_text(re.compile(r"^Dein Tageskontingent ist aufgebraucht. Versuch es ab \d\d:\d\d Uhr noch einmal\.$"))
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
        expect(page.locator("#agentAnswer .plan-check-now")).to_have_text("Claude is checking…Stop")
        computer.end("failed", who=(OPUS,), code="review_unreadable", error="x")
        reason = "The review from Claude couldn’t be read. The answer is unchanged."
        expect(words).to_have_text(reason)
        expect(page.locator("#answerStatus")).to_have_text(reason)
        expect(press(page, "Retry check with Claude")).to_be_visible()
        shot(page, f"9-fehler-{suffix(view)}")
        page.wait_for_timeout(1500)
        assert len(computer.asked) == 2, "nothing is tried again by itself"
        # The computer goes to sleep: neither way is open, nothing promises one.
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator("#agentAnswer .plan-check-press")).to_have_count(0)
    finally:
        context.close()


def bubble(page):
    """The newest message of the user, its words and what it quotes."""
    ask = page.locator("#threadAsk .thread-ask-text")
    return ask.locator(".thread-ask-paragraph").first, ask.locator(".thread-ask-quote")


def let_go(page):
    """Takes the quote back: with a mouse it stands in a list of passages once its comment is done."""
    comment = page.locator(".passage-field")
    if comment.count():
        comment.press("Escape")
        expect(comment).to_have_count(0)
    page.wait_for_timeout(400)
    page.locator("#composerQuoteRemove, .passage-line-remove").filter(visible=True).first.click()


@pytest.mark.parametrize("view, live, deliveries, receipt", [
    (DESKTOP, "read", ["final"], "Während der Arbeit geprüft. Hinweise erst nach der Antwort gesendet."),
    (PHONE_DARK, "sent", ["live", "final"], "Hinweise während der Arbeit und nach der Antwort gesendet."),
    (DESKTOP, None, ["final"], "Hinweise nach der Antwort gesendet."),
    (PHONE_DARK, "missed", [], "Ein Hinweis erreichte den Agenten nicht mehr vor Abschluss der Arbeit."),
])
def test_live_review_receipt_belongs_to_the_saved_answer(browser, phase4_server, view, live, deliveries, receipt):  # noqa: F811
    computer = Checks(device())
    if live:
        computer.turn["agent_settings"]["live_review"] = live
    found = audit((OPUS,), found=False)
    found["feedback"] = {"status": "done", "findings": [
        {"id": str(i), "on": "work" if when == "live" else "answer", "delivered": when, "state": "corrected", "notes": []}
        for i, when in enumerate(deliveries)
    ]}
    computer.keep(computer.turn, computer.review("succeeded", "plan", "r1", found))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_chat(page)
        expect(page.locator("#agentAnswer .review-message-since").first).to_have_text(receipt, timeout=4000)
    finally:
        context.close()


@VIEWS
def test_what_the_reviewer_says_is_a_message_the_chat_goes_on_from(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    context, page = open_app(browser, phase4_server, computer, view)
    said = page.locator("#agentAnswer .review-message-body")
    try:
        open_chat(page)
        press(page, CLAUDE).click()
        now = page.locator("#agentAnswer .plan-check-now")
        expect(now).to_have_text("Claude prüft…Stoppen")
        page.wait_for_timeout(900)
        assert_in_view(page, now)
        waiting = places(page)
        computer.end(who=(OPUS,))
        expect(said.locator(".review-message-voice")).to_have_text(f"Claude{SAID}")
        page.wait_for_timeout(1200)
        assert_still(waiting, places(page))
        assert_in_view(page, said.locator(".review-message-voice"))
        shot(page, f"11-nachricht-{suffix(view)}")

        # Quoted, it names who said it.
        said.get_by_role("button", name="Dazu fragen").click()
        expect(page.locator("#composerQuoteText")).to_contain_text(f"Claude: {SAID[:40]}")
        let_go(page)
        # As a finger marks it: the press wakes the menu, and no mouseup comes.
        said.locator("p").first.evaluate("""node => {
          node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true }));
          getSelection().selectAllChildren(node);
        }""")
        page.locator("#memorySelectionMenu").get_by_role("button", name="Dazu fragen").click()
        expect(page.locator("#composerQuoteText")).to_have_text(f"Claude: {SAID}")
        let_go(page)

        # It is part of the chat, whatever page opens that.
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        open_chat(page)
        expect(said.locator(".review-message-voice")).to_have_text(f"Claude{SAID}")

        said.get_by_role("button", name="Feedback an ChatGPT geben").click()
        words, quote = bubble(page)
        expect(words).to_contain_text("Claude hat deine letzte Antwort geprüft.")
        expect(quote).to_contain_text(f"Claude: {SAID}")
        expect(quote).to_contain_text(NOTE)
        # Up in the history it still stands, with nothing left to hand over.
        older = page.locator(".thread-history-turn .review-message-body")
        expect(older).to_contain_text(SAID)
        expect(older.locator(".review-message-act")).to_be_hidden()
        shot(page, f"12-weitergegeben-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_a_long_verdict_stands_folded_and_goes_on_whole(browser, phase4_server, view):  # noqa: F811
    computer = Checks(device())
    computer.keep(computer.turn, computer.review("succeeded", "plan", "r" * 32, audit((OPUS,), said=MUCH)))
    context, page = open_app(browser, phase4_server, computer, view)
    said = page.locator("#agentAnswer .review-message-body")
    try:
        open_chat(page)
        words, more = said.locator(".review-message-text"), said.locator(".review-message-more")
        expect(more).to_have_text("Alles zeigen")
        expect(words.locator("ol > li")).to_have_count(3)
        folded = words.bounding_box()["height"]
        assert folded < 330
        # What to do with it is in reach without opening it.
        act = said.get_by_role("button", name="Feedback an ChatGPT geben")
        expect(act).to_be_visible()
        shot(page, f"13-lang-zu-{suffix(view)}")
        more.click()
        expect(more).to_have_text("Weniger anzeigen")
        assert words.bounding_box()["height"] > folded * 1.5
        assert words.evaluate("node => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth")
        shot(page, f"13-lang-offen-{suffix(view)}")
        more.click()
        expect(words).to_have_class("review-message-text is-folded is-cut")
        act.click()
        _, quote = bubble(page)
        for part in ("Doppelte Läufe werden nur bei gleichem Text erkannt", "Richtig wäre", "Nicht prüfbar"):
            expect(quote).to_contain_text(part)
        expect(quote).not_to_contain_text(NOTE)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (390, 844, "light")], ids=suffix)
def test_review_availability_before_and_after_click(browser, phase4_server, view):
    computer = Checks(device(check=0), access=("claude",))
    computer.chats[0].update(provider="claude", title="Was kann ich mit dir machen?")
    computer.turn.update(turn(1, computer.chats[0]["title"],
                              "Ich kann dir zum Beispiel helfen, einen Text zu schreiben, Fragen zu klären oder ein Projekt zu planen.", "claude"))
    status = {"claude": "ready"}
    original = computer.state
    computer.state = lambda: {**original(), "review_status": status}
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_button = press(page, OTHERS)
        page.wait_for_function("id => (window.bookmarksData || []).some(item => item.id === id)", arg=PAGE)
        page.evaluate("id => window.openBookmark(id)", PAGE)
        expect(open_button).to_be_visible()
        hint = page.locator("#agentAnswer .plan-check-hint")
        expect(hint).to_have_text(HINT)
        expect(open_button).to_have_attribute("aria-describedby", hint.get_attribute("id"))
        page.wait_for_timeout(600)
        shot(page, f"pruefzeile-bereit-{suffix(view)}")
        before = places(page)
        computer.refuse = ({"error": "x", "code": "model_unavailable"}, 422)
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            open_button.click()
        expect(page.locator(".plan-check-now")).to_have_count(0)
        page.mouse.move(2, 2)
        shot(page, f"pruefzeile-auswahl-{suffix(view)}")
        expect(page.locator(".plan-check-hint, .review-message, .plan-check-space")).to_have_count(0)
        expect(open_button).to_have_count(0)
        choose = press(page, CHOOSE)
        expect(choose).to_be_visible()
        reason = page.locator("#agentAnswer .plan-check-words")
        expect(reason).to_have_text("Die gewählten Modelle können diese Antwort nicht prüfen.")
        after = places(page)
        assert_still(before, after)
        assert 0 <= reason.evaluate("""node => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return text.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom;
        }""") <= 16
        choose.click()
        expect(page.locator(".reviewer-family").first).to_be_visible()
        expect(page.locator(".reviewer-go")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(page.locator(".reviewer-menu")).to_be_hidden()
        assert "agent_review" not in computer.turn
        page.mouse.move(2, 2)
        status["claude"] = "disabled"
        page.evaluate("App.connect.load({force:true})")
        shot(page, f"pruefzeile-aus-{suffix(view)}")
        expect(page.locator(".plan-check > *, .plan-check-hint, .plan-check-words, .review-message")).to_have_count(0)
        status["claude"] = "busy"
        page.evaluate("App.connect.load({force:true})")
        expect(page.locator(".plan-check-words")).to_contain_text("später")
        shot(page, f"pruefzeile-warte-{suffix(view)}")
        expect(open_button).to_have_count(0)
        assert len(computer.asked) == 1
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (390, 844, "light")], ids=suffix)
def test_one_answer_can_choose_its_own_model_without_automatic_checks(browser, phase4_server, view):
    computer = Checks(device())
    original = computer.state
    computer.state = lambda: {**original(), "review_status": {"chatgpt": "disabled"}}
    consent = """localStorage.setItem('consensio.planChecker.v2','consens');
        localStorage.setItem('consensio.planCheckerKnown.v1','consens');
        localStorage.setItem('consensio.planCheckConfirmed.v1','true');"""
    context, page = open_app(browser, phase4_server, computer, view, before=consent)
    try:
        open_chat(page)
        expect(press(page, CLAUDE)).to_be_visible()
        expect(press(page, OTHERS)).to_have_count(0)
        assert not computer.asked
        shot(page, f"alternative-{suffix(view)}")
        page.evaluate("App.planChecker.turn(false)")
        computer.refuse = ({"error": "x", "code": "model_unavailable"}, 422)
        position = places(page)
        press(page, CLAUDE).click()
        expect(page.locator("#agentAnswer .plan-check-words")).to_be_visible()
        assert_still(position, places(page))
        expect(page.locator(".review-message")).to_have_count(0)
        press(page, CHOOSE).click()
        menu = page.locator(".reviewer-menu")
        expect(menu.locator('[data-model="opus"]')).to_have_attribute("aria-disabled", "true")
        expect(menu.locator('[data-model="sonnet"]')).to_be_visible()
        page.mouse.move(2, 2)
        shot(page, f"modellwahl-{suffix(view)}")
        sonnet = menu.locator('[data-model="sonnet"]')
        sonnet.focus()
        sonnet.press("Enter")
        expect(press(page, CLAUDE)).to_be_focused()
        assert len(computer.asked) == 1
        assert page.evaluate("App.planChecker.source()") == ""
        computer.refuse = None
        with page.expect_response(lambda response: response.url.endswith("/review")):
            press(page, CLAUDE).click()
        assert [request["model_id"] for request in computer.asked] == ["plan:claude:opus", "plan:claude:sonnet"]
        assert not [path for _, path in computer.calls if "/reviews" in path]
    finally:
        context.close()


def planned_answer():
    computer = Checks(device())
    computer.turn["agent_settings"].update(planned={"task": "f" * 32}, check="consens")
    computer.turn["tasks"] = [{"id": "a" * 32, "title": "Daten prüfen", "by": CHAT["id"],
                              "serves": [computer.turn["id"]], "state": "done", "begun": _iso(minutes=-5)}]
    return computer


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_older_scheduled_check_waits_for_the_notice(browser, phase4_server, view):
    computer = planned_answer()
    context, page = open_app(browser, phase4_server, computer, view,
                             before="localStorage.setItem('consensio.planCheckExplained.v1','true');")
    try:
        open_chat(page)
        expect(page.locator("#agentAnswer .tasks-count-words")).to_have_text("1 Sache fertig")
        enable = press(page, "Prüfung dieser Aufgabe einschalten")
        expect(enable).to_be_visible()
        hint = page.locator("#agentAnswer .plan-check-hint")
        expect(hint).to_contain_text(HINT)
        expect(hint).to_contain_text("Künftige Prüfungen dieser Aufgabe starten beim Öffnen des Chats.")
        # A phone's innerWidth grows with content that is too wide: the view itself does not.
        assert page.evaluate("document.documentElement.scrollWidth") <= view[0]
        expect(enable).to_have_attribute("aria-describedby", hint.get_attribute("id"))
        assert not computer.asked
        tasks = page.locator("#agentAnswer .order-tasks")
        for expanded in ("true", "false"):
            tasks.locator(".tasks-count").click()
            expect(tasks.locator(".tasks-count")).to_have_attribute("aria-expanded", expanded)
            tasks.evaluate("node => Promise.allSettled(node.getAnimations({subtree:true}).map(a => a.finished))")
            expect(enable).to_be_visible()
            expect(hint).to_be_visible()
        expect(tasks).to_have_attribute("data-folded", "")
        assert not computer.asked
        shot(page, f"geplant-hinweis-{suffix(view)}")
        with page.expect_request(lambda request: request.method == "PATCH" and request.url.endswith("/review")) as mark:
            with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
                enable.click()
        assert mark.value.post_data_json["findings_to_agent"] is True
        assert len(computer.asked) == 1
        assert page.evaluate("[App.userSettings.get('plan_check_tasks'), App.userSettings.get('plan_check_confirmed') ?? null]") == ["f" * 32, None]
    finally:
        context.close()


@pytest.mark.parametrize("width, height", [DESKTOP[:2], PHONE[:2]], ids=["desktop", "phone"])
@pytest.mark.parametrize("known", [True, False], ids=["before", "at-start"])
def test_scheduled_check_explains_a_busy_reviewer_after_folding(browser, phase4_server, known, width, height):
    computer = planned_answer()
    state = computer.state
    status = {"chatgpt": "busy" if known else "ready"}
    computer.state = lambda: {**state(), "review_status": status}
    if not known:
        computer.refuse = ({"error": "x", "code": "busy"}, 429)
    view = (width, height, "light" if known else "dark")
    context, page = open_app(browser, phase4_server, computer, view,
                             before="localStorage.setItem('consensio.planCheckConfirmed.v1','true');")
    try:
        page.clock.install()
        open_chat(page)
        tasks = page.locator("#agentAnswer .order-tasks")
        reason = page.locator("#agentAnswer .plan-check-words")
        for index, folded in enumerate((True, False, True)):
            if index:
                tasks.locator(".tasks-count").click()
            expect(tasks.locator(".tasks-count")).to_have_attribute("aria-expanded", str(not folded).lower())
            expect(reason).to_be_visible()
            expect(reason).to_contain_text("ausgelastet")
            expect(press(page, CLAUDE)).to_be_visible()
            expect(page.locator(".plan-check-hint, .review-message")).to_have_count(0)
        expect(tasks).to_have_attribute("data-folded", "")
        shot(page, f"{'geplant-wartet' if known else 'geplant-absage'}-{suffix(view)}")
        assert len(computer.asked) == (0 if known else 1)
        computer.refuse = None
        status["chatgpt"] = "ready"
        if known:
            with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
                page.evaluate("App.connect.load({force:true})")
        else:
            retry = press(page, "Erneut von consens prüfen lassen")
            page.clock.fast_forward(31000)
            expect(retry).to_be_visible()
            expect(reason).to_contain_text("waren ausgelastet")
            shot(page, f"geplant-erneut-{suffix(view)}")
            with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
                retry.click()
        page.evaluate("App.connect.load({force:true})")
        expect(page.locator("#agentAnswer .plan-check-now, #agentAnswer .plan-check-stop").first).to_be_visible()
        assert len(computer.asked) == (1 if known else 2)
        assert bool(computer.asked[-1].get("automatic")) == known
    finally:
        context.close()
