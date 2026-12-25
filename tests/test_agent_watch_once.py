"""One-time tasks (agent_watches.ONCE): "remind me tomorrow at 9" and "look
again on January 3". They run once at their time, always tell the user how it
went, and clear themselves away."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.services import agent_watch, agent_watches, mailer, notification_outbox as outbox, push, telegram_watch
from test_agent_runs import UID, api, store  # noqa: F401  (fixtures)
from test_agent_watch import PROPOSAL, WATCH, WatchScript, outlook, tool_results, watch_loop
from test_agent_watches import (BOOKMARK, NOW, Router, outbox_items, proposed_chat, record, router,  # noqa: F401
                                start, text_of, watch_api)

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")

ONCE = {"task": "Remind me to call the dentist.", "goal": "", "interval": "once", "run_date": "2026-11-04",
        "run_time": "09:00", "run_weekday": "", "run_day": 0}
# 09:00 in Berlin.
AT = datetime(2026, 11, 4, 8, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def told(monkeypatch):
    """What reached the account's devices."""
    said = []
    monkeypatch.setattr(push, "tell", lambda uid, chat, kind: said.append((uid, chat, kind)) or True)
    return said


def planned(store, **proposal):
    chat_id, turn_id = proposed_chat(store, proposal={**ONCE, **proposal})
    return start(store, chat_id, turn_id), chat_id


def slots(store):
    data = store.db.collection("users").document(UID).collection(agent_watches.STATE_COLLECTION).document("slots").get()
    return data.to_dict() or {}


def ran(store, watch, *, now=AT, **turn):
    """The task's run was taken at its time and its turn ended as ``turn``."""
    run, reason = agent_watches.claim(watch["id"], now=now, db=store.db, tier="free")
    assert reason == "", reason
    turns = store.db.turns(UID, watch["chat_id"])
    turn_id = next(iter(turns))
    turns[turn_id].update({"status": "completed", **turn})
    return agent_watches.turn_ended(UID, watch["chat_id"], turn_id, {"watch_id": watch["id"], "request_id": run["request_id"],
                                                                     "scheduled_at": run["scheduled_at"].isoformat(), "once": True}, db=store.db, now=now)


# --- its time --------------------------------------------------------------------

def test_it_runs_at_its_local_time_also_on_the_night_the_clocks_change():
    def at(date, time):
        schedule = agent_watches.validate_schedule("once", time, "monday", "Europe/Berlin", 12, date, now=NOW)
        assert (schedule["run_weekday"], schedule["run_day"], schedule["run_date"]) == ("", 0, date)
        return agent_watches.next_run(schedule, now=NOW)
    assert at("2026-11-04", "09:00") == AT
    assert at("2026-11-04", "") == datetime(2026, 11, 4, 7, 0, tzinfo=timezone.utc)
    # 02:30 does not exist on March 28, 2027 in Berlin.
    assert at("2027-03-28", "02:30") == datetime(2027, 3, 28, 1, 30, tzinfo=timezone.utc)
    # 02:30 comes twice on October 31, 2027: the first one.
    assert at("2027-10-31", "02:30") == datetime(2027, 10, 31, 0, 30, tzinfo=timezone.utc)


@pytest.mark.parametrize("date,time,code", [
    ("2026-11-03", "12:30", "time_passed"), ("2026-11-02", "09:00", "time_passed"), ("", "09:00", "invalid_run_date"),
    ("2026-02-30", "09:00", "invalid_run_date"), ("2099-01-01", "09:00", "invalid_run_date"),
    ("2026-11-04", "9 am", "invalid_run_time")])
def test_a_time_that_cannot_come_is_refused(date, time, code):
    with pytest.raises(agent_watches.AgentWatchError) as error:
        agent_watches.validate_schedule("once", time, "", "Europe/Berlin", date=date, now=NOW)
    assert error.value.code == code


# --- starting one ------------------------------------------------------------------

def test_every_plan_may_plan_one_beside_the_chats_watch_with_a_limit_of_its_own(store):
    watch, chat_id = planned(store)
    assert (watch["interval"], watch["run_date"], watch["next_run_at"]) == ("once", "2026-11-04", AT.isoformat())
    assert slots(store)["once"] == {watch["id"]: chat_id} and slots(store)["active"] == {}
    # The same chat takes a recurring Watch and another one-time task too.
    create = lambda **fields: agent_watches.create(UID, tier="free", chat_id=chat_id, timezone_name="Europe/Berlin",
                                                   db=store.db, now=NOW, **fields)
    recurring = create(task="Look for new articles every day.", interval="daily")
    for number in range(4):
        create(task=f"Remind me of appointment {number}.", interval="once", date="2026-11-05")
    assert slots(store)["active"] == {recurring["id"]: chat_id} and len(slots(store)["once"]) == 5
    with pytest.raises(agent_watches.AgentWatchError) as error:
        create(task="Remind me of one more thing.", interval="once", date="2026-11-05")
    assert error.value.code == "limit_reached" and "one-time" in str(error.value)
    # Ending one frees its slot and leaves the other kind's alone.
    agent_watches.stop(UID, watch["id"], db=store.db, now=NOW)
    assert watch["id"] not in slots(store)["once"] and recurring["id"] in slots(store)["active"]


def test_an_open_page_from_before_makes_no_rhythm_of_it(store):
    """It takes the proposal for a daily one and sends no day."""
    chat_id, turn_id = proposed_chat(store, proposal=ONCE)
    with pytest.raises(agent_watches.AgentWatchError) as error:
        start(store, chat_id, turn_id, interval="daily", run_time="09:00", weekday="", day=0)
    assert (error.value.code, error.value.status) == ("page_outdated", 409) and "Reload" in str(error.value)
    assert slots(store) == {} and agent_watches.list_for(UID, db=store.db) == []
    # A page that knows such tasks says that the user chose the rhythm.
    watch = start(store, chat_id, turn_id, interval="daily", run_time="09:00", weekday="", day=0, date="")
    assert (watch["interval"], watch["run_date"], watch["next_run_at"]) == ("daily", "", AT.isoformat())


def test_a_changed_plan_from_an_older_page_leaves_it_what_it_is(store):
    watch, _chat = planned(store)
    with pytest.raises(agent_watches.AgentWatchError):
        agent_watches.update(UID, watch["id"], tier="pro", interval="daily", run_time="09:00", weekday="", day=0,
                             timezone_name="Europe/Berlin", db=store.db, now=NOW)
    data = record(store, watch["id"])
    assert (data["interval"], data["next_run_at"]) == ("once", AT)


def test_from_the_page_its_chat_waits_for_its_time_and_goes_when_it_is_ended_before(store, monkeypatch):
    from app.services import watch_scheduler
    monkeypatch.setattr(watch_scheduler, "wake_watch_scheduler", lambda: None)
    watch = agent_watches.create(UID, tier="free", task="Remind me to call the dentist.", interval="once",
                                 date="2026-11-04", run_time="09:00", timezone_name="Europe/Berlin", db=store.db, now=NOW)
    assert watch["next_run_at"] == AT.isoformat() and watch["own_chat"] is True
    agent_watches.stop(UID, watch["id"], db=store.db, now=NOW)
    assert record(store, watch["id"]) is None


def test_it_gets_another_time_but_never_a_rhythm_or_a_pause(store):
    watch, _chat = planned(store)
    moved = agent_watches.update(UID, watch["id"], date="2026-11-10", run_time="10:15", db=store.db, now=NOW)
    assert moved["next_run_at"] == datetime(2026, 11, 10, 9, 15, tzinfo=timezone.utc).isoformat()
    for refused in (lambda: agent_watches.update(UID, watch["id"], interval="daily", tier="pro", db=store.db, now=NOW),
                    lambda: agent_watches.pause(UID, watch["id"], db=store.db, now=NOW),
                    lambda: agent_watches.update(UID, watch["id"], date="2026-11-01", db=store.db, now=NOW)):
        with pytest.raises(agent_watches.AgentWatchError):
            refused()
    assert record(store, watch["id"])["status"] == "active"


# --- its one run --------------------------------------------------------------------

def test_a_run_that_reports_nothing_still_reaches_the_user_with_its_answer(store, told):
    watch, _chat = planned(store)
    assert ran(store, watch, consensus="**Call the dentist** today: [practice](https://example.com), until noon.") == "quiet"
    data = record(store, watch["id"])
    assert (data["status"], data["ended"], data["unread"], data["next_run_at"]) == ("done", "ran", True, None)
    assert data["last_run"]["outcome"] == "finding"
    assert data["last_run"]["summary"].startswith("Call the dentist today: practice")
    assert slots(store)["once"] == {}
    items = outbox_items(store)
    assert {item["channel"] for item in items} == {"email", "telegram"}
    assert all(item["payload"]["once"] and item["payload"]["summary"].startswith("Call the dentist") for item in items)
    assert told == [(UID, BOOKMARK, push.DONE)]
    # Over is over.
    assert agent_watches.claim(watch["id"], now=AT + timedelta(days=1), db=store.db)[1] == "not_due"


def test_run_now_is_its_one_run(store, told, monkeypatch):
    from app.services import watch_scheduler
    monkeypatch.setattr(watch_scheduler, "wake_watch_scheduler", lambda: None)
    watch, _chat = planned(store)
    agent_watches.run_now(UID, watch["id"], db=store.db, now=NOW)
    ran(store, watch, now=NOW, consensus="Call the dentist today.")
    data = record(store, watch["id"])
    assert (data["status"], data["ended"], data["next_run_at"]) == ("done", "ran", None)
    assert agent_watches.claim(watch["id"], now=AT, db=store.db)[1] == "not_due"


def test_a_long_answer_is_cut_at_a_word(store):
    watch, _chat = planned(store)
    ran(store, watch, consensus="wordy " * 400)
    summary = record(store, watch["id"])["last_run"]["summary"]
    assert len(summary) <= agent_watches.FINDING_MAX_CHARS and summary.endswith("wordy …")


def test_what_it_reports_itself_goes_first(store, told):
    watch, _chat = planned(store)
    ran(store, watch, consensus="A long answer.", agent_watch_run={"finding": {
        "summary": "Decide on the date.", "evidence_url": "", "evidence_title": "", "needs_user": True}})
    data = record(store, watch["id"])
    assert (data["last_run"]["outcome"], data["last_run"]["summary"]) == ("needs_you", "Decide on the date.")
    assert (data["status"], data["ended"]) == ("done", "ran") and told[-1][2] == push.WAITING


def test_a_failed_run_says_so_with_the_task_itself(store, told):
    watch, _chat = planned(store)
    assert ran(store, watch, status="failed", agent_failure={"code": "provider_error"}) == "failed"
    data = record(store, watch["id"])
    assert (data["status"], data["ended"], data["unread"]) == ("done", "failed", True)
    payload = outbox_items(store)[0]["payload"]
    assert (payload["outcome"], payload["reason"], payload["task"]) == ("failed", "failed", ONCE["task"])
    assert told[-1][2] == push.FAILED


def test_an_empty_allowance_is_named_as_the_reason(store, told):
    watch, _chat = planned(store)
    assert ran(store, watch, status="failed", agent_failure={"code": sorted(agent_watches._ALLOWANCE_EMPTY)[0]}) == "failed"
    data = record(store, watch["id"])
    assert (data["status"], data["ended"]) == ("done", "allowance")
    assert {item["payload"]["reason"] for item in outbox_items(store)} == {"allowance"}
    assert "allowance was used up" in text_of(message(outcome="failed", reason="allowance", summary=""))


@pytest.mark.parametrize("code", ["provider_unavailable", "storage_unavailable"])
def test_a_busy_provider_puts_it_off_and_it_tells_once_when_the_two_hours_are_over(store, told, code):
    """The run began, so it is no start that was refused; still nothing was
    done and the reminder can come."""
    watch, _chat = planned(store)
    busy = {"status": "failed", "consensus": "", "agent_failure": {"code": code}}
    now, tries = AT, 1
    while ran(store, watch, now=now, **busy) == "again":
        data = record(store, watch["id"])
        assert (data["status"], data["running"], data["next_run_at"]) == ("active", None, now + agent_watches.BUSY_RETRY)
        assert not outbox_items(store) and not told
        now, tries = data["next_run_at"], tries + 1
        assert tries < 20
    data = record(store, watch["id"])
    assert (data["status"], data["ended"], tries) == ("done", "failed", 13)
    assert len(outbox_items(store)) == 2 and len(told) == 1


def test_ended_by_the_user_while_it_ran_it_sends_nothing(store, told):
    watch, _chat = planned(store)
    run, _reason = agent_watches.claim(watch["id"], now=AT, db=store.db)
    agent_watches.stop(UID, watch["id"], db=store.db, now=AT)
    turns = store.db.turns(UID, watch["chat_id"])
    agent_watches.turn_ended(UID, watch["chat_id"], next(iter(turns)),
                             {"watch_id": watch["id"], "request_id": run["request_id"], "once": True}, db=store.db, now=AT)
    assert outbox_items(store) == [] and told == [] and record(store, watch["id"])["unread"] is False


# --- a run that never was -----------------------------------------------------------------

def test_more_than_two_hours_late_it_is_missed_not_made_up(store, told):
    watch, _chat = planned(store)
    run, reason = agent_watches.claim(watch["id"], now=AT + timedelta(hours=2, minutes=1), db=store.db)
    assert run is None and reason == "missed"
    data = record(store, watch["id"])
    assert (data["status"], data["ended"], data["unread"], data["last_run"]["outcome"]) == ("done", "missed", True, "missed")
    assert slots(store)["once"] == {}
    assert {item["payload"]["reason"] for item in outbox_items(store)} == {"missed"}
    assert told == [(UID, BOOKMARK, push.FAILED)]


def test_without_mail_and_telegram_the_devices_still_hear_of_a_missed_one(store, told):
    """One from the page: its own chat is empty and nowhere to be opened."""
    watch = agent_watches.create(UID, tier="free", task=ONCE["task"], interval="once", date=ONCE["run_date"],
                                 run_time=ONCE["run_time"], timezone_name="Europe/Berlin", db=store.db, now=NOW)
    agent_watches.set_channels(UID, watch["id"], email=False, telegram=False, db=store.db, now=NOW)
    assert agent_watches.claim(watch["id"], now=AT + timedelta(hours=3), db=store.db)[1] == "missed"
    assert told == [(UID, "", "missed")] and outbox_items(store) == [] and "missed" in push.TASK_KINDS


def test_within_two_hours_it_still_runs(store):
    watch, _chat = planned(store)
    run, reason = agent_watches.claim(watch["id"], now=AT + timedelta(hours=1, minutes=59), db=store.db)
    assert reason == "" and run["interval"] == "once" and record(store, watch["id"])["next_run_at"] is None


def test_a_busy_chat_puts_it_off_until_its_two_hours_are_over(store, told):
    watch, _chat = planned(store)
    now, tries = AT, 0
    while record(store, watch["id"])["status"] == "active":
        run, reason = agent_watches.claim(watch["id"], now=now, db=store.db)
        assert reason == ""
        agent_watches._refused(watch["id"], run, 409, db=store.db, now=now)
        now, tries = now + agent_watches.BUSY_RETRY, tries + 1
        assert tries < 20
    data = record(store, watch["id"])
    assert (data["ended"], data["runs"], tries) == ("missed", 0, 13)
    assert {item["payload"]["reason"] for item in outbox_items(store)} == {"missed"}
    assert told == [(UID, BOOKMARK, push.FAILED)]


@pytest.mark.parametrize("status,ended", [(500, "not_started"), (422, "cannot_run"), (404, "chat_gone")])
def test_a_start_that_is_refused_ends_it_and_tells(store, told, status, ended):
    watch, _chat = planned(store)
    run, _reason = agent_watches.claim(watch["id"], now=AT, db=store.db)
    agent_watches._refused(watch["id"], run, status, db=store.db, now=AT)
    items = outbox_items(store)
    assert record(store, watch["id"])["ended"] == ended and len(items) == 2
    # A chat that is gone is no place to send anybody.
    chat, kind = (BOOKMARK, push.FAILED) if status != 404 else ("", "missed")
    assert told == [(UID, chat, kind)] and {item["payload"]["bookmark_id"] for item in items} == {chat}


def test_a_process_that_died_before_its_turn_comes_again_soon(store):
    watch, _chat = planned(store)
    agent_watches.claim(watch["id"], now=AT, db=store.db)
    later = AT + timedelta(minutes=6)
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    data = record(store, watch["id"])
    assert data["status"] == "active" and data["next_run_at"] == later + agent_watches.BUSY_RETRY


def test_a_run_that_was_there_already_is_settled_by_its_turn(store):
    watch, _chat = planned(store)
    agent_watches.claim(watch["id"], now=AT, db=store.db)
    agent_watches._not_started(watch["id"], "already_ran", db=store.db, now=AT)
    data = record(store, watch["id"])
    assert data["status"] == "active" and data["running"]


# --- clearing itself away -------------------------------------------------------------------

def test_a_week_after_it_is_over_it_leaves_the_page(store):
    watch, _chat = planned(store)
    ran(store, watch, consensus="Call the dentist.")
    # Never opened, it stays longer.
    assert agent_watches.purge_once(db=store.db, now=AT + timedelta(days=8)) == 0
    agent_watches.seen(UID, watch["id"], db=store.db, now=AT)
    assert agent_watches.purge_once(db=store.db, now=AT + timedelta(days=6)) == 0
    assert agent_watches.purge_once(db=store.db, now=AT + timedelta(days=7)) == 1
    assert record(store, watch["id"]) is None
    assert store.get_chat(UID, watch["chat_id"])


def test_one_that_is_still_ahead_and_a_recurring_watch_are_never_cleared(store):
    planned(store)
    assert agent_watches.purge_once(db=store.db, now=NOW + timedelta(days=400)) == 0


# --- the run's tools and the proposal -----------------------------------------------------------

def test_its_run_can_report_without_a_page_but_names_one_it_saw(store):
    loop = watch_loop(store, WatchScript(), watch_run={"watch_id": "w", "goal": "", "once": True})
    tools = agent_watch.WatchRunTools(loop)
    assert [tool.name for tool in tools.tools()] == ["report_finding"]
    assert "one run of a task" in loop.messages[0]["content"] and "pause_watch" not in agent_watch.RUN_ONCE_PROMPT
    assert tools.report(agent_watch.ReportFinding(summary="Call the dentist."))["status"] == "reported"
    loop.search_sources.append({"url": "https://example.com/a", "title": "A"})
    with pytest.raises(ValueError, match="with a page"):
        tools.report(agent_watch.ReportFinding(summary="It is open."))
    tools.report(agent_watch.ReportFinding(summary="It is open.", evidence_url="https://example.com/a"))


def prepare(store, args, *, zone="Europe/Berlin", watch_outlook=None):
    loop = watch_loop(store, WatchScript(), watch_outlook=watch_outlook)
    loop.timezone = zone
    return loop, loop.watch_tools.prepare(agent_watch.PrepareWatch(**args))


def test_the_agent_prepares_one_beside_a_watch_the_chat_has(store):
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
    loop, result = prepare(store, {"task": ONCE["task"], "goal": "It is done", "interval": "once", "run_date": tomorrow,
                                   "run_time": "09:00"}, watch_outlook=outlook(already_watched=True, once_limit_reached=False))
    assert (result["status"], result["run_date"], result["goal"]) == ("prepared", tomorrow, "")
    assert "planned" in result["instruction"]
    _loop, full = prepare(store, {"task": ONCE["task"], "interval": "once", "run_date": tomorrow},
                          watch_outlook=outlook(once_limit_reached=True))
    assert full["status"] == "limit_reached"


def test_the_agent_hears_that_a_day_is_missing_or_over(store):
    for args, words in (({}, "run_date"), ({"run_date": "2020-01-01"}, "already passed")):
        with pytest.raises(ValueError, match=words):
            prepare(store, {"task": ONCE["task"], "interval": "once", **args}, watch_outlook=outlook(once_limit_reached=False))


# --- the messages ------------------------------------------------------------------------------

def message(language="en", **overrides):
    return mailer.build_agent_watch_message(**{**dict(
        recipient="reader@example.com", language=language, outcome="finding", task=ONCE["task"], goal="",
        summary="Call the dentist until noon.", evidence_url="", evidence_title="", halted=False, goal_met=False,
        goal_reason="", review={}, app_url="https://www.consens.io/app?chat=x", once=True,
        unsubscribe_url="https://www.consens.io/agent-watch/unsubscribe?token=t"), **overrides})


def test_the_mail_of_a_task_that_ran_leads_with_its_result():
    mail = message()
    text = text_of(mail)
    assert mail["Subject"] == "Planned: Call the dentist until noon."
    assert "Call the dentist until noon." in text and ONCE["task"] in text
    # Nothing repeats, so there is nothing to stop, and no page to open.
    assert "Stop emails" not in text and mail["List-Unsubscribe"] is None and "Seen on" not in text


def test_the_mail_of_a_task_that_did_not_run_carries_the_reminder_itself():
    mail = message(outcome="failed", reason="missed", summary="", language="de")
    text = text_of(mail)
    assert mail["Subject"].startswith("Für jetzt geplant: Remind me to call the dentist")
    assert "Deine geplante Aufgabe ist nicht gelaufen" in str(mail.get_body(("html",)).get_content())
    assert ONCE["task"] in text and "konnte zu ihrer Zeit nicht starten" in text


def test_telegram_says_the_same():
    ran_ = telegram_watch.agent_watch_message({"outcome": "finding", "once": True, "summary": "Call now.", "task": ONCE["task"]},
                                              chat_url="https://www.consens.io/app", language="de")
    assert "Das hattest du für jetzt geplant" in ran_.plain and "Call now." in ran_.plain
    failed = telegram_watch.agent_watch_message({"outcome": "failed", "once": True, "reason": "failed", "task": ONCE["task"]},
                                                chat_url="https://www.consens.io/app")
    assert ONCE["task"] in failed.plain and "did not finish" in failed.plain


# --- the routes -----------------------------------------------------------------------------------

def test_the_routes_plan_list_and_move_one(watch_api):
    from test_agent_runs import AUTH
    client, store = watch_api[0], watch_api[1]
    soon = (datetime.now(timezone.utc) + timedelta(days=2)).date().isoformat()
    chat_id, turn_id = proposed_chat(store, proposal={**ONCE, "run_date": soon})
    made = client.post("/agent/watches", headers=AUTH, json={"chat_id": chat_id, "turn_id": turn_id, "timezone": "Europe/Berlin"})
    assert made.status_code == 201, made.text
    listed = client.get("/agent/watches", headers=AUTH).json()
    assert listed["once"]["active_count"] == 1 and listed["active_count"] == 0 and "once" not in listed["intervals"]
    later = (datetime.now(timezone.utc) + timedelta(days=3)).date().isoformat()
    moved = client.patch(f"/agent/watches/{made.json()['watch']['id']}", headers=AUTH, json={"run_date": later})
    assert moved.status_code == 200 and moved.json()["watch"]["run_date"] == later
    over = client.patch(f"/agent/watches/{made.json()['watch']['id']}", headers=AUTH, json={"run_date": "2020-01-01"})
    assert over.status_code == 422 and over.json()["code"] == "time_passed"
