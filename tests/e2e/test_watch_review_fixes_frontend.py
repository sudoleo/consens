"""The Watches page and the Watch pill in the built /app.

A Watch runs the Agent on a schedule in its chat (agent_watches.py). Writer-
free like the other Phase-4 browser tests: every API answer comes from the
route handlers below. The page puts what wants the reader first (cards that
open their chat) and the running ones under it; a row opens its panel, which
pauses and ends it; the field above the list starts one; the page opened
directly loads once; the newest answer's pill opens the sheet with the same
field that starts a Watch in its chat; on a phone that sheet turns to how
often and when it is done in place.
"""
import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import CATALOG, _choose_mode
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401 (fixture)

LATER = (datetime.now(timezone.utc) + timedelta(hours=20)).isoformat()
EARLIER = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()


def _watch(watch_id, task, **extra):
    watch = {"id": watch_id, "chat_id": "c" * 32, "turn_id": "", "bookmark_id": f"agent_{watch_id}", "task": task,
             "goal": "", "status": "active", "interval": "daily", "run_time": "08:00", "run_weekday": "",
             "timezone": "", "next_run_at": LATER, "created_at": EARLIER, "runs": 2,
             "last_run": {"at": EARLIER, "outcome": "quiet", "summary": ""}, "ended": "", "unread": False,
             "email_enabled": True, "telegram_enabled": True, "image": None}
    watch.update(extra)
    return watch


def _watch_routes(page, state):
    def agent_watches(route):
        request = route.request
        path = request.url.split("?")[0]
        if path.endswith("/agent/watches"):
            if request.method == "POST":
                body = request.post_data_json
                created = _watch("new1", body["task"], chat_id=body.get("chat_id") or "n" * 32, last_run=None, runs=0)
                state["watches"].insert(0, created)
                state["calls"].append(("POST", "create", body))
                if body.get("interval") == "event":
                    created.update(interval="event", event_type=body["event_type"], next_run_at=None)
                    return _json(route, {"watch": created, "webhook_token": "fixture-only"}, status=201)
                return _json(route, {"watch": created}, status=201)
            return _json(route, {"watches": state["watches"], "intervals": ["daily", "weekly"],
                                 "active_count": sum(1 for w in state["watches"] if w["status"] == "active"),
                                 "active_limit": 5})
        rest = path.rsplit("/agent/watches/", 1)[1].split("/")
        watch_id, action = rest[0], rest[1] if len(rest) > 1 else ""
        target = next(item for item in state["watches"] if item["id"] == watch_id)
        state["calls"].append((request.method, action or "patch", watch_id))
        if action == "pause":
            target.update(status="paused", next_run_at=None)
        elif action == "resume":
            target.update(status="active", next_run_at=LATER)
        elif action == "stop":
            target.update(status="done", ended="user", next_run_at=None)
        elif action == "seen":
            target.update(unread=False)
        return _json(route, {"watch": target})

    page.route("**/agent/watches", agent_watches)
    page.route("**/agent/watches?*", agent_watches)
    page.route("**/agent/watches/**", agent_watches)
    page.route("**/api/my/watches", lambda route: _json(route, {"status": "success", "watches": state.get("archive", []),
                                                                "limits": {"plan": "pro"}, "archived": True}))
    page.route("**/api/my/telegram", lambda route: _json(route, {"telegram": {"configured": False}}))


def test_the_page_lists_watches_by_what_they_need_and_opens_a_chat(browser, phase4_server):
    state = {"calls": [], "watches": [
        _watch("run", "Check the Garmin 965 price on bike-discount.de."),
        _watch("found", "Tell me when IRONMAN Hamburg 2027 registration opens.", unread=True,
               last_run={"at": EARLIER, "outcome": "finding", "summary": "Registration opened this morning."}),
        _watch("ask", "Renew the parking permit when the portal opens.", unread=True,
               last_run={"at": EARLIER, "outcome": "needs_you", "summary": "The portal asks for a new login."}),
    ], "archive": [{"id": "old", "question": "When does GPT-6 ship?", "share_path": "/s/old",
                    "last_run_at": "2026-10-30T08:00:00+00:00"}]}
    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches",
                                        before_goto=lambda page: _watch_routes(page, state))
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        expect(page.locator(".aw-row.is-new")).to_have_count(2)
        expect(page.locator(".aw-row")).to_have_count(3)
        titles = page.locator(".aw-section-title").all_text_contents()
        assert titles[0] == "What’s new" and titles[1:] in (["Today"], ["Upcoming"]), titles
        expect(page.locator(".aw-row:has(.aw-sign.is-needs) .aw-line")).to_have_text("The portal asks for a new login.")
        page.locator('.aw-foot-link[data-key="archive"]').click()
        expect(page.locator(".aw-archive-link")).to_have_text("When does GPT-6 ship?")
        page.evaluate("() => { window.__opened = []; window.openBookmark = async id => window.__opened.push(id) === 2; }")
        finding = page.locator('.aw-row.is-new[data-watch-id="found"] .aw-open')
        finding.click()
        expect(finding).to_be_visible()
        assert ("POST", "seen", "found") not in state["calls"]
        with page.expect_response("**/agent/watches/found/seen"):
            finding.click()
        expect(finding).to_have_count(0)
        assert page.evaluate("() => window.__opened") == ["agent_found", "agent_found"]
        assert ("POST", "seen", "found") in state["calls"]
        assert not errors, errors
    finally:
        context.close()


def test_a_watch_is_paused_and_ended_from_its_panel(browser, phase4_server):
    state = {"calls": [], "watches": [_watch("w1", "Check the Garmin 965 price on bike-discount.de.")]}
    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches",
                                        before_goto=lambda page: _watch_routes(page, state))
    try:
        row = page.locator('.aw-row[data-watch-id="w1"]')
        expect(row).to_be_visible()
        row.locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail")
        expect(panel).to_be_visible()
        expect(panel.locator(".wd-sheet-title")).to_have_text("Check the Garmin 965 price on bike-discount.de.")
        panel.get_by_role("button", name="Pause").click()
        expect(page.locator('.aw-row[data-watch-id="w1"]')).to_have_class(re.compile(r"\bis-paused\b"))
        expect(panel.get_by_role("button", name="Resume")).to_be_visible()
        panel.get_by_role("button", name="End Watch").click()
        page.locator("#appConfirmDialog .confirm-accept").click()
        expect(page.locator('.aw-foot-link[data-key="ended"] .aw-count')).to_have_text("1")
        assert [call[:2] for call in state["calls"]] == [("POST", "pause"), ("POST", "stop")]
        panel.get_by_role("button", name="Close").click()
        expect(panel).to_be_hidden()
    finally:
        context.close()


def test_new_watch_above_the_list_starts_one_in_a_chat_of_its_own(browser, phase4_server):
    state = {"calls": [], "watches": [_watch("w1", "Check the Garmin 965 price on bike-discount.de.")]}
    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches",
                                        before_goto=lambda page: _watch_routes(page, state))
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        sheet.locator(".wc-task").fill("Tell me when registration for IRONMAN Hamburg 2027 opens.")
        sheet.locator(".wc-row-goal").click()
        page.keyboard.type("registration is open")
        sheet.locator(".wc-done").click()
        sheet.locator(".wc-row-when").click()
        sheet.locator('.wc-segment[data-interval="weekly"]').click()
        sheet.locator(".wc-done").click()
        expect(sheet.locator(".wc-row-when")).to_contain_text("Weekly on")
        sheet.locator(".wc-start").click()
        expect(page.locator('.aw-row[data-watch-id="new1"]')).to_be_visible()
        created = next(call[2] for call in state["calls"] if call[1] == "create")
        assert created["task"] == "Tell me when registration for IRONMAN Hamburg 2027 opens."
        assert created["goal"] == "registration is open" and created["interval"] == "weekly"
        assert "chat_id" not in created
        expect(sheet).to_have_count(0)
        assert not errors, errors
    finally:
        context.close()


@pytest.mark.parametrize("width, height", [(320, 568), (390, 844)])
def test_tabbing_through_a_watch_stays_above_the_actions(browser, phase4_server, width, height):
    state = {"calls": [], "watches": [_watch("weather", "Prüfe morgens die Regenwahrscheinlichkeit in Berlin.")]}

    def setup(page):
        page.set_viewport_size({"width": width, "height": height})
        _watch_routes(page, state)

    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches", before_goto=setup)
    try:
        page.locator('.aw-row[data-watch-id="weather"] .aw-open').click()
        detail = page.locator("dialog.wd-detail[open]")
        detail.locator(".wd-detail-actions button:visible").first.click(trial=True)
        detail.locator(".wd-sheet-close").focus()
        reached = []
        for _ in range(16):
            page.keyboard.press("Tab")
            focus = detail.locator(":focus")
            if focus.evaluate("el => !!el.closest('.wd-detail-actions')"):
                break
            if not focus.evaluate("el => el.matches('.wd-setting > .wd-pill')"):
                continue
            key = focus.get_attribute("data-focus-key")
            reached.append(key)
            if folder := os.environ.get("AGENT_SCREENSHOTS"):
                page.screenshot(path=Path(folder) / f"watch-tab-{key}-{width}.png")
            expect(focus).to_be_focused()
            assert focus.evaluate("""el => {
                const row = el.closest('.wd-setting').getBoundingClientRect();
                const actions = el.closest('dialog').querySelector('.wd-detail-actions').getBoundingClientRect();
                return row.bottom <= actions.top + 1 && el.contains(document.elementFromPoint(
                    row.left + row.width / 2, row.top + row.height / 2));
            }"""), key
        assert reached[:3] == ["task", "goal", "schedule"]
    finally:
        context.close()


def test_opening_another_watch_keeps_the_actions_clear_of_the_previous_confirmation(browser, phase4_server):
    state = {"calls": [], "watches": [_watch("weather", "Check the chance of rain in Berlin each morning.")]}

    def setup(page):
        page.set_viewport_size({"width": 390, "height": 844})
        _watch_routes(page, state)

    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches", before_goto=setup)
    try:
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        sheet.locator(".wc-task").fill("Tell me when registration for Hamburg opens.")
        sheet.locator(".wc-start").click()
        expect(page.locator("#appToasts .toast.is-shown")).to_be_visible()
        page.locator('.aw-row[data-watch-id="weather"] .aw-open').click()
        actions = page.locator("dialog.wd-detail[open] .wd-detail-actions")
        expect(actions).to_be_visible()
        expect(page.locator("#appToasts .toast")).to_have_count(0)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            actions.locator("button:visible").first.click(trial=True)
            page.screenshot(path=Path(folder) / "watch-details.png")
        page.evaluate("() => { App.toast({message:'Offline', tone:'error'}); }")
        notice = page.locator("#appToasts .toast.is-shown")
        expect(notice).to_have_css("opacity", "1")
        box = notice.bounding_box()
        assert box["y"] + box["height"] <= actions.bounding_box()["y"]
        for button in actions.locator("button:visible").all():
            button.click(trial=True, timeout=2500)
    finally:
        context.close()


def test_the_watch_page_opened_directly_loads_once(browser, phase4_server):
    # The route's wait and the auth state once both rendered the page.
    state = {"calls": [], "watches": [_watch("w1", "Check the Garmin 965 price on bike-discount.de.")]}
    counts = {}

    def count(request):
        path = request.url.split("?")[0]
        for name in ("/agent/watches", "/api/my/watches", "/api/my/telegram"):
            if path.endswith(name):
                counts[name] = counts.get(name, 0) + 1

    def before_goto(page):
        page.on("request", count)
        _watch_routes(page, state)

    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches", before_goto=before_goto)
    try:
        expect(page.locator('.aw-row[data-watch-id="w1"]')).to_be_visible()
        page.wait_for_timeout(1500)
        assert counts == {"/agent/watches": 1, "/api/my/watches": 1, "/api/my/telegram": 1}, counts
    finally:
        context.close()


@pytest.mark.parametrize("scheduled", [False, True], ids=["create", "toggle"])
def test_the_newest_answer_has_the_pill_and_it_starts_a_watch_in_this_chat(browser, phase4_server, scheduled):
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    chat_id = "a" * 32
    turns = []
    state = {"calls": [], "watches": []}
    questions = ["When will OpenAI release GPT-6 to the public?", "And what will it cost per month?"]
    try:
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True,
            "agent_access": True, "limit": 500, "deep_limit": 50}))
        page.route("**/usage", lambda route: _json(route, {"tier": "pro", "is_pro": True,
            "remaining": 10, "deep_remaining": 1, "total_limit": 500, "deep_total_limit": 50}))
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": chat_id, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda route: _json(route, CATALOG))
        _watch_routes(page, state)

        def answer(route):
            body = route.request.post_data_json
            turn_id = f"{len(turns) + 1:032x}"
            text = f"Here is what is known: {body['question']}"
            turn = {"id": turn_id, "turn_id": turn_id, "question": body["question"], "status": "completed",
                    "position": len(turns) + 1, "mode": "Agent", "execution_mode": "agent", "consensus": text,
                    "differences": "", "differences_data": None, "model_answers": {}, "sources": [],
                    "agent_settings": {"model_id": CATALOG["default_model_id"], "label": "DeepSeek V4.1 Flash"}}
            if scheduled:
                turn["agent_settings"]["watch_run"] = {"watch_id": "d" * 32}
            turns.append(turn)
            meta = {"id": body["bookmark_id"], "title": questions[0], "query": body["question"],
                    "mode": "Agent", "has_consensus": True}
            stream = "event: delta\ndata: " + json.dumps({"text": text}) + "\n\n"
            stream += "event: final\ndata: " + json.dumps({"chat_id": chat_id, "turn_id": turn_id, "response": text,
                                                           "turn": turn, "bookmark_meta": meta}) + "\n\n"
            route.fulfill(content_type="text/event-stream", body=stream)

        if scheduled:
            state["watches"].append(_watch("d" * 32, questions[0], chat_id=chat_id))
            page.set_viewport_size({"width": 390, "height": 844})
        page.route("**/agent", answer)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.wait_for_function("() => document.getElementById('runModeControl').hidden === false")
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill(questions[0])
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        if scheduled:
            toggle = page.locator("#threadAsk .thread-schedule-toggle")
            expect(toggle).to_have_text("Pause schedule")
            if folder := os.environ.get("AGENT_SCREENSHOTS"):
                page.screenshot(path=str(Path(folder) / "report-schedule.png"))
            toggle.click()
            expect(toggle).to_have_text("Resume schedule")
            toggle.click()
            expect(toggle).to_have_text("Pause schedule")
            assert [call for call in state["calls"] if call[1] in ("pause", "resume")] == [
                ("POST", "pause", "d" * 32), ("POST", "resume", "d" * 32)]
            assert not errors, errors
            return
        expect(page.locator("#agentAnswer #agentAnswerWatchButton")).to_be_visible()
        page.locator("#questionInput").fill(questions[1])
        page.wait_for_function("() => !document.body.classList.contains('composer-gliding')")
        page.wait_for_timeout(500)
        page.locator("#sendButton").click()
        page.wait_for_function("q => App.runRegistry.visible()?.status === 'succeeded'"
                               " && App.runRegistry.visible().question === q", arg=questions[1])
        # A Watch belongs to the chat: one pill, under the newest answer.
        expect(page.locator("#threadHistory .agent-watch-pill")).to_have_count(0)
        live = page.locator("#agentAnswer #agentAnswerWatchButton")
        expect(live).to_be_visible()
        live.click()
        sheet = page.locator(".watch-sheet")
        expect(sheet).to_be_visible()
        expect(sheet.locator(".wc-task")).to_have_value(questions[1])
        expect(sheet.locator(".watch-sheet-title")).to_be_focused()
        expect(sheet.locator(".wc-bar, .wc-preview")).to_have_count(0)
        sheet.locator(".wc-row-when").click()
        sheet.locator('.wc-segment[data-interval="weekly"]').click()
        sheet.locator(".wc-time").select_option("11:30")
        sheet.locator(".wc-done").click()
        expect(sheet.locator(".wc-row-when")).to_contain_text("11:30")
        sheet.locator(".wc-row-goal").click()
        sheet.locator(".wc-goal-input").fill("The price drops")
        page.keyboard.press("Escape")
        expect(sheet.locator(".wc-row-goal")).to_be_focused()
        assert not [call for call in state["calls"] if call[1] == "create"]
        sheet.locator(".wc-start").click()
        expect(sheet).to_be_hidden()
        created = next(call[2] for call in state["calls"] if call[1] == "create")
        assert created["chat_id"] == chat_id and created["task"] == questions[1]
        assert (created["interval"], created["run_time"], created["goal"]) == ("weekly", "11:30", "The price drops")
        expect(live).to_have_text("Watching")
        assert not errors, errors
    finally:
        context.close()


def test_a_long_watch_leaves_the_settings_and_retry_in_reach_on_a_small_phone(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    try:
        page.set_viewport_size({"width": 320, "height": 568})
        page.emulate_media(reduced_motion="reduce")
        page.route("**/agent/watches?*", lambda r: _json(r, {
            "watches": [], "intervals": ["hourly", "every_6_hours", "daily", "weekly"],
            "active_count": 0, "active_limit": 3}))
        page.route("**/agent/watches", lambda r: _json(r, {"detail": "Unavailable"}, status=503))
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True,
            "agent_access": True, "ai_consent": True, "limit": 500, "deep_limit": 50}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("t => App.watchSheet.open({ chatId: 'a'.repeat(32), task: t })",
                      "When will the museum open on Mondays? " * 28)
        surface = page.locator(".watch-sheet-content:not([data-sheet])")
        expect(surface.locator(".wc-start")).to_be_in_viewport(ratio=1)
        surface.locator(".wc-row-goal").tap()
        goal = surface.locator(".wc-goal-input")
        goal.fill("x" * 200)
        surface.locator(".wc-done").tap()
        expect(surface.locator(".wc-start")).to_be_in_viewport(ratio=1)
        surface.locator(".wc-start").tap()
        expect(surface.locator(".wc-error")).to_be_visible()
        expect(surface.locator(".wc-start")).to_be_enabled()
        expect(surface.locator(".wc-start")).to_be_in_viewport(ratio=1)
        expect(surface.locator(".watch-sheet-close")).to_be_in_viewport(ratio=1)
        assert surface.evaluate("e => e.scrollWidth <= e.clientWidth")
        surface.locator(".wc-row-goal").tap()
        expect(goal).to_have_value("x" * 200)
    finally:
        context.close()


def test_on_a_phone_the_sheet_turns_to_how_often_and_done_when_in_place(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    state = {"calls": [], "watches": []}
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True,
            "agent_access": True, "limit": 500, "deep_limit": 50}))
        _watch_routes(page, state)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("t => App.watchSheet.open({ chatId: 'a'.repeat(32), task: t })",
                      "Tell me when the museum opens on Mondays")
        sheet = page.locator("dialog.watch-sheet")
        expect(sheet).to_be_visible()
        # While it turns, the level it leaves lies over it as a still copy
        # ([data-sheet="ghost"]); only the sheet itself is asked here.
        surface = page.locator('dialog.watch-sheet > .modal-content:not([data-sheet])')
        # Reading the prefilled question must leave the soft keyboard closed.
        expect(surface.locator(".watch-sheet-title")).to_be_focused()
        expect(surface.locator(".wc-bar")).to_have_count(0)
        when = surface.locator(".wc-row-when")
        expect(when).to_contain_text("Daily at 08:00")
        expect(surface.locator(".wc-row-goal")).to_contain_text("you end it")
        when.tap()
        back = surface.locator(".wc-level-back")
        expect(back).to_contain_text("Schedule")
        expect(surface.locator(".watch-sheet-title")).to_be_hidden()
        surface.locator('.wc-segment[data-interval="weekly"]').tap()
        surface.locator('.wc-day[data-weekday="friday"]').tap()
        back.tap()
        expect(when).to_contain_text("Weekly on")
        expect(when).to_be_focused()
        surface.locator(".wc-row-goal").tap()
        goal = surface.locator(".wc-level .wc-goal-input")
        expect(goal).to_be_focused()
        goal.fill("the museum is open")
        # Return leads back to the field; it starts nothing.
        goal.press("Enter")
        expect(surface.locator(".wc-row-goal")).to_contain_text("the museum is open")
        assert not [call for call in state["calls"] if call[1] == "create"]
        # The same sheet throughout, no second one over it, and no copy left
        # once the turn is over.
        expect(page.locator("[data-sheet]")).to_have_count(0)
        start = surface.locator(".wc-start")
        expect(start).to_have_text("Start Watch")
        box = start.bounding_box()
        # Across the sheet between its 20px edges (a desktop browser's
        # scrollbar may take some of the window's width).
        inner = page.evaluate("""() => {
          const surface = document.querySelector('dialog.watch-sheet > .modal-content:not([data-sheet])');
          return surface.clientWidth - 40;
        }""")
        assert box["height"] >= 50 and abs(box["width"] - inner) <= 1, (box, inner)
        start.tap()
        expect(sheet).to_be_hidden()
        created = next(call[2] for call in state["calls"] if call[1] == "create")
        assert (created["interval"], created["run_weekday"], created["goal"]) == ("weekly", "friday", "the museum is open")
        assert not errors, errors
    finally:
        context.close()


def test_webhook_setup_reveals_the_key_once_and_keeps_permissions_fixed(browser, phase4_server):
    state = {"calls": [], "watches": []}
    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches",
                                        before_goto=lambda page: _watch_routes(page, state))
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.get_by_role("button", name="Set up a webhook").click()
        dialog = page.locator("dialog.wd-webhook")
        task = "Summarize the public release notes."
        dialog.get_by_label("Task", exact=True).fill(task)
        dialog.get_by_label("Exact event type").fill("release.published")
        dialog.get_by_role("button", name="Enable automatic runs").click()
        expect(dialog.get_by_label("Webhook header")).to_have_value("X-Consens-Webhook: fixture-only")
        expect(dialog).to_contain_text("/api/watch-events")
        assert state["calls"] == [("POST", "create", {"interval": "event", "task": task, "event_type": "release.published"})]
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        row = page.locator('.aw-row[data-watch-id="new1"]')
        expect(row).to_contain_text("Waiting for a webhook")
        row.locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail")
        expect(panel).to_contain_text("release.published")
        expect(panel.get_by_role("button", name="Run now")).to_have_count(0)
        expect(panel.get_by_role("button", name="Change")).to_have_count(0)
        expect(panel.get_by_role("switch")).to_have_count(0)
        panel.get_by_role("button", name="Pause").click()
        expect(panel.get_by_role("button", name="Resume")).to_be_visible()
    finally:
        context.close()


def test_a_watch_on_a_phone_turns_to_its_editors_and_follows_the_finger_back(browser, phase4_server):
    """In the app an editor comes from the right and leaves nothing behind; a finger from the left edge closes the panel."""
    state = {"calls": [], "watches": [_watch("one", "Tell me when the museum opens.")]}
    context, page = _real_firebase_page(browser, phase4_server, path="/app/watches",
                                        before_goto=lambda page: _watch_routes(page, state))
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.evaluate("document.documentElement.classList.add('native-tabs', 'native-tabs-ready')")
        page.locator('.aw-row[data-watch-id="one"] .aw-open').click()
        panel = page.locator("dialog.wd-detail[open]")
        content = panel.locator(".modal-content:not(.wd-ghost)")
        still = "node => node.getAnimations().length === 0 && !node.getAttribute('style')?.includes('translate') && node.getBoundingClientRect().x === 0"
        page.wait_for_function(f"() => ({still})(document.querySelector('dialog.wd-detail[open] .modal-content'))")

        # Watched from the page itself: the old level is there while the new one comes, and gone after it.
        page.evaluate("""() => { window.ghosts = 0; new MutationObserver(all => all.forEach(one => one.addedNodes.forEach(node => {
            if (node.classList?.contains('wd-ghost')) window.ghosts += 1; }))).observe(document.querySelector('dialog.wd-detail'), { childList: true }); }""")
        for step, name in enumerate(("schedule", "Cancel"), 1):
            if name == "Cancel":
                panel.get_by_role("button", name="Cancel", exact=True).click()
            else:
                panel.locator('[data-focus-key="schedule"]').click()
            page.wait_for_function(f"() => window.ghosts === {step} && !document.querySelector('.wd-ghost')")
            assert content.evaluate(still), content.get_attribute("style")

        # A short way comes back, a long one takes the panel away.
        swipe = """async (end) => { const node = document.querySelector('dialog.wd-detail .modal-content');
            const send = (type, x) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 7, pointerType: 'touch', clientX: x, clientY: 400 }));
            node.setPointerCapture = () => {};
            send('pointerdown', 4);
            for (let x = 4; x <= end; x += 20) { send('pointermove', x); await new Promise(requestAnimationFrame); }
            await new Promise(done => setTimeout(done, 200));
            const at = node.getBoundingClientRect().x;
            send('pointerup', end); return at; }"""
        assert 40 < page.evaluate(swipe, 90) < 90
        page.wait_for_function(f"() => ({still})(document.querySelector('dialog.wd-detail[open] .modal-content'))")
        assert page.evaluate(swipe, 300) > 200
        expect(page.locator("dialog.wd-detail")).to_be_hidden()
    finally:
        context.close()
