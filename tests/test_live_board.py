"""All running answers of an account in one display on the Lock Screen: what
it says when, and that it never goes on claiming what is over
(services/live_board.py)."""
import json
import re
import threading
from types import SimpleNamespace

import httpx
import pytest

from app.api.routers import push as router_module
from app.services import apns, live_activity, live_board, push, web_push
from app.services.push_devices import device_id
from app.services.web_push import GONE, RETRY, SENT
from test_push import CHAT, OTHER, UID, apple, client, db, headers, keys  # noqa: F401 - fixtures

PHONE = {"transport": "apns", "token": "ab" * 32, "environment": "development", "start_token": "EF" * 40}
PHONE_ID = device_id("ab" * 32)
ADDRESS = {"token": "CD" * 80, "environment": "development"}
OWN_KEY = "o" * 43
COMPUTER, HERE, THERE = "c" * 12, "a" * 32, "b" * 32


class Lockscreen:
    """What reaches Apple, and a clock that goes on only when told."""

    def __init__(self, client):
        self.client, self.now, self.sent, self.outcomes = client, 1000.0, [], []

    def post(self, device, message, headers, *, ttl, suffix="", priority="10", client=None):
        self.sent.append((device["token"], message["aps"], priority))
        return self.outcomes.pop(0) if self.outcomes else SENT

    def after(self, seconds=0.0):
        """What is sent from now until then, as (event, content). The content
        without the list of chats, which ``chats`` has."""
        before, ends = len(self.sent), self.now + seconds
        while True:
            live_board.look(self.now)
            if self.now >= ends:
                return [(aps["event"], {name: value for name, value in aps["content-state"].items() if name != "chats"})
                        for _, aps, _ in self.sent[before:]]
            self.now = min(ends, self.now + 1)

    def chats(self):
        """The list the last message carried, as (name, state)."""
        return [(one.get("name"), one["state"]) for one in self.sent[-1][1]["content-state"].get("chats", [])]

    def sign_on(self, who=UID, **more):
        assert self.client.put("/api/my/push/devices", json={**PHONE, **more}, headers=headers(who)).status_code == 200

    def follow(self, who=UID, **more):
        return self.client.put("/api/my/push/live", json={**ADDRESS, "device": PHONE_ID, "key": OWN_KEY, **more}, headers=headers(who)).status_code

    def answer(self, key=None, **more):
        key = key or self.sent[-1][1]["attributes"]["key"]
        return self.client.post("/api/push/live", json={"key": key, **ADDRESS, **more}).status_code


@pytest.fixture
def lock(client, db, apple, monkeypatch):  # noqa: F811
    lock = Lockscreen(client)
    # A worker still asleep on another test's board would wake up on follow()
    # and deliver the update before the simulated clock's next tick.
    with live_board._wake:
        for name, value in {"_boards": {}, "_started": {}, "_endings": [], "_closing": False, "_start_thread": lambda: None}.items():
            monkeypatch.setattr(live_board, name, value)
        live_board._wake.notify_all()
    for worker in threading.enumerate():
        if worker.name == "live-board":
            worker.join(timeout=5)
            assert not worker.is_alive()
    monkeypatch.setattr(apns, "_post", lock.post)
    monkeypatch.setattr(live_activity, "_runs", {})
    monkeypatch.setattr(live_board, "time", SimpleNamespace(
        monotonic=lambda: lock.now, time=lambda: 1_700_000_000 + lock.now, sleep=lambda seconds: None))
    live_board._named.clear()
    return lock


def begin(chat=CHAT, uid=UID, state="working", name=""):
    live_board.running(uid, chat, state, live_board.time.time(), name)


def computer(*runs, device=COMPUTER, uid=UID):
    live_board.computer(uid, device, [{"chat": chat, "state": state, "age": 0, **more} for chat, state, more in ((*run, {})[:3] for run in runs)])


# --- one display for all ----------------------------------------------------------------


def test_a_closed_app_gets_one_display_for_everything_that_runs(lock):
    lock.sign_on()
    begin()
    computer((HERE, "working"), (THERE, "waiting"))
    assert lock.after(live_board.START_AFTER - 1) == []
    [(event, content)] = lock.after(live_board.UNANSWERED_STALE)
    assert (event, content) == ("start", {"working": 2, "waiting": 1, "chat": f"pc_{COMPUTER}_{THERE}"})
    token, aps, priority = lock.sent[-1]
    assert (token, priority) == ("ef" * 40, "10")
    assert (aps["attributes-type"], aps["input-push-token"]) == ("RunsActivity", 1)
    assert re.fullmatch(live_board.KEY_RE, aps["attributes"]["key"])
    assert aps["alert"] == {"title": "consens.io", "body": {"loc-key": "push.waiting"}}
    assert aps["stale-date"] - aps["timestamp"] == live_board.UNANSWERED_STALE

    assert lock.answer() == 204
    assert lock.after() == [("update", content)]
    assert lock.sent[-1][0] == "cd" * 80
    computer((HERE, "working"), (THERE, "done"))
    assert lock.after(live_board.GATHER) == [("update", {"working": 2, "done": 1})]
    assert lock.sent[-1][2] == "10"


def test_a_single_run_brings_its_clock_and_its_chat(lock):
    lock.sign_on()
    began = int(live_board.time.time())
    begin()
    [(_, content)] = lock.after(live_board.START_AFTER)
    assert content == {"working": 1, "chat": CHAT, "since": began}
    assert lock.sent[-1][1]["alert"]["body"] == {"loc-key": "push.running"}


def test_of_a_chat_only_the_beginning_of_its_name_is_sent(lock, caplog):
    lock.sign_on()
    begin(name="Zebras in the savannah and everything else there is to know of them")
    live_board.computer(UID, COMPUTER, [{"chat": HERE, "state": "waiting", "age": 1, "name": "Taxes", "text": "zebra", "title": "zebra"}])
    with caplog.at_level("DEBUG"):
        lock.after(live_board.START_AFTER)
        lock.answer()
        lock.after(live_board.REPEAT_SECONDS)
    assert lock.chats() == [("Taxes", "waiting"), ("Zebras in the savannah and everything e…", "working")]
    assert "zebra" not in json.dumps([aps for _, aps, _ in lock.sent])
    assert "Live display" in caplog.text and not re.search("(?i)zebra|taxes", caplog.text)


def test_who_waits_comes_first_and_what_does_not_fit_is_counted(lock):
    lock.sign_on()
    begin()
    lock.follow()
    states = ("done", "working", "waiting", "failed", "working", "waiting", "done")
    for number, state in enumerate(states):
        chat = f"run_{number}"
        begin(chat, name=str(number))
        begin(chat, state="waiting") if state == "waiting" else None
        live_board.ended(UID, chat, state) if state in ("done", "failed") else None
        lock.now += 1
    [(_, content), *_] = lock.after(live_board.CALM)
    assert lock.chats() == [("2", "waiting"), ("5", "waiting"), ("3", "failed"), ("4", "working"), ("1", "working")]
    assert content == {"working": 3, "waiting": 2, "done": 2, "failed": 1, "chat": "run_2"}
    assert len(lock.chats()) == live_board.MAX_CHATS < sum(content[state] for state in ("working", "waiting", "done", "failed"))


def test_a_name_that_comes_later_or_changes_is_shown(lock):
    lock.sign_on()
    begin()
    computer((HERE, "working", {"name": "Before"}))
    lock.follow()
    lock.after()
    assert sorted(lock.chats(), key=str) == [("Before", "working"), (None, "working")]
    live_board.named(UID, CHAT, "  Named\nnow ")
    computer((HERE, "working", {"name": "After"}))
    live_board.named(OTHER, CHAT, "Somebody else's")
    live_board.named(UID, "unknown", "Nobody's")
    assert lock.after(live_board.CALM) == [("update", {"working": 2})]
    assert sorted(lock.chats()) == [("After", "working"), ("Named now", "working")]
    # It can wait for the next calm moment, and the same again is no news.
    assert lock.sent[-1][2] == "5"
    live_board.named(UID, CHAT, "Named now")
    live_board.ended(UID, CHAT, "done")
    computer((HERE, "done", {"name": "After all"}))
    lock.after(live_board.GATHER)
    assert sorted(lock.chats()) == [("After all", "done"), ("Named now", "done")]


def test_a_run_prepared_before_its_chat_was_named_has_the_new_name(lock):
    lock.sign_on()
    live_board.named(UID, CHAT, "New")
    begin(name="Old")
    begin(uid=OTHER, name="Somebody else's")
    lock.after(live_board.START_AFTER)
    assert lock.chats() == [("New", "working")]
    # Long after, the chat's own entry says it.
    live_board.ended(UID, CHAT)
    lock.after(live_board.NAMED_SECONDS)
    begin(name="Newer")
    assert next(iter(live_board._boards[UID].runs.values())).name == "Newer"


@pytest.mark.parametrize("value, said", [
    (None, ""), (" \n\t ", ""), ("Steuern  2026\n", "Steuern 2026"), ("a" * 40, "a" * 40), ("a" * 41, "a" * 39 + "…"),
    # Half an emoji, which no text may hold, what turns the writing round, and what cannot be seen.
    ("a\ud83d\u202eb\u200b\x00c", "abc"),
    # No cut goes through one sign.
    ("a" * 38 + "👩‍👩‍👧 und mehr", "a" * 38 + "…"), ("a" * 38 + "👍🏽 und mehr", "a" * 38 + "…"),
    ("a" * 38 + "e\u0301 und mehr", "a" * 38 + "…"), ("a" * 38 + "🇩🇪 und mehr", "a" * 38 + "…"),
    ("a" * 37 + "🇩🇪 und mehr", "a" * 37 + "🇩🇪…"), ("👩‍👩‍👧 zu dritt", "👩‍👩‍👧 zu dritt"), ("a" + "\u0301" * 60, "a" + "\u0301" * 38 + "…"),
])
def test_a_name_is_cut_to_a_line(value, said):
    assert live_board.short_name(value) == said


@pytest.mark.parametrize("sign", ["😀", "ü", "漢", '"', "\\", "👩‍👩‍👧"])
def test_the_longest_message_stays_below_apples_limit(lock, monkeypatch, sign):
    sent = []

    class Apple:
        def post(self, url, *, content, headers):
            sent.append(content)
            return httpx.Response(200)

    monkeypatch.undo()
    runs = {"c" * 199 + str(number): live_board.Shown(state, 1_800_000_000, name=live_board.short_name(sign * 200))
            for number, state in enumerate(("waiting", "working", "failed", "done") * 5)}
    said = live_board._content(runs)
    assert len(said["chats"]) == live_board.MAX_CHATS and all(one["name"] for one in said["chats"])
    monkeypatch.setattr(apns, "_settings", lambda: ("k", "t", "p"))
    monkeypatch.setattr(apns, "_provider_token", lambda settings: "token")
    monkeypatch.setattr(apns, "_client", Apple)
    device = {"token": "ab" * 80, "environment": "production"}
    assert apns.start_live(device, key="k" * 43, content=said, stale=60, ttl=60) == SENT
    assert apns.send_live(device, event="update", content=said, stale=60, urgent=True) == SENT
    assert [json.loads(message)["aps"]["content-state"] for message in sent] == [said, said]
    assert max(map(len, sent)) < 3000


def test_a_short_run_starts_nothing(lock):
    lock.sign_on()
    begin()
    lock.after(live_board.START_AFTER - 2)
    live_board.ended(UID, CHAT)
    assert lock.after(60) == []
    assert live_board._boards == {}


def test_a_run_that_began_by_itself_starts_one_only_when_it_needs_the_user(lock):
    lock.sign_on()
    computer((HERE, "working", {"quiet": True}))
    assert lock.after(60) == []
    computer((HERE, "waiting", {"quiet": True}))
    assert [event for event, _ in lock.after(live_board.START_AFTER)] == ["start"]


def test_the_page_can_begin_the_display_itself_and_no_second_one_is_started(lock):
    lock.sign_on()
    assert lock.follow() == 409
    begin()
    assert lock.follow(OTHER) == 409
    assert lock.follow() == 204
    assert [event for event, _ in lock.after(60)] == ["update"]


def test_a_display_that_was_swiped_away_stays_away_until_all_is_over(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    lock.outcomes = [GONE]
    begin("chat_2")
    lock.after(live_board.CALM)
    begin("chat_3")
    assert lock.after(120) == []
    for chat in (CHAT, "chat_2", "chat_3"):
        live_board.ended(UID, chat)
    lock.after(live_board.GATHER)
    begin("chat_4")
    assert [event for event, _ in lock.after(live_board.START_AFTER)] == ["start"]


# --- the end ----------------------------------------------------------------------------


def test_done_stays_readable_and_the_next_run_goes_on_in_the_same_display(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    live_board.ended(UID, CHAT, live_board.DONE)
    assert lock.after(live_board.GATHER) == [("update", {"done": 1, "chat": CHAT})]
    begin("chat_2")
    assert [content for _, content in lock.after(live_board.CALM)] == [{"working": 1, "done": 1}]
    live_board.ended(UID, "chat_2", live_board.DONE)
    lock.after(live_board.GATHER)
    assert lock.after(live_board.STAYS_SECONDS) == [("end", {"done": 2})]
    aps = lock.sent[-1][1]
    assert 0 < aps["dismissal-date"] - aps["timestamp"] <= live_board.KEPT_SECONDS
    assert live_board._boards == {}


def test_what_was_read_or_stopped_is_gone_at_once(lock):
    lock.sign_on()
    begin()
    begin("chat_2")
    lock.follow()
    lock.after()
    live_board.ended(UID, CHAT, live_board.DONE)
    lock.after(live_board.GATHER)
    push.over(UID, CHAT)
    live_board.ended(UID, "chat_2")
    assert lock.after(live_board.GATHER) == [("end", {})]
    aps = lock.sent[-1][1]
    assert aps["dismissal-date"] == aps["timestamp"]


def test_a_run_of_this_server_is_heard_of_from_its_beginning_to_its_end(lock, monkeypatch):
    seen = []
    monkeypatch.setattr(live_board, "running", lambda uid, chat, state, since, name: seen.append((chat, state, name)))
    monkeypatch.setattr(live_board, "ended", lambda uid, chat, how: seen.append((chat, "over", how)))
    monkeypatch.setattr(push, "tell", lambda *_: True)
    news = push.RunNews(UID, CHAT, name="Taxes")
    news.frame("accepted", {"turn_id": "t"})
    news.frame("hold", {"hold": {"id": "h1"}})
    news.frame("hold", {"hold": None, "id": "h1"})
    news.began -= push.SHORT_RUN_SECONDS
    news.frame("final", {})
    news.close()
    assert seen == [(CHAT, "working", "Taxes"), (CHAT, "waiting", "Taxes"), (CHAT, "working", "Taxes"), (CHAT, "over", "done")]


@pytest.mark.parametrize("runs", [[], None, "x", [{"chat": "../" + HERE, "state": "working"}], [{"chat": HERE, "state": "asleep"}], [{"chat": HERE, "state": "working", "age": -1}], [None]])
def test_a_computer_that_no_longer_names_a_run_ends_it(lock, runs):
    lock.sign_on()
    computer((HERE, "working"))
    lock.follow()
    lock.after()
    live_board.computer(UID, COMPUTER, runs)
    assert lock.after(live_board.GATHER) == [("end", {})]


def test_a_computer_without_a_line_works_on_nothing_after_a_while(lock):
    lock.sign_on()
    computer((HERE, "working"), (THERE, "working"))
    lock.follow()
    lock.after()
    computer((HERE, "working"), (THERE, "failed"))
    lock.after(live_board.GATHER)
    live_board.computer_away(UID, COMPUTER)
    assert lock.after(live_board.AWAY_SECONDS - 1) == []
    # How the other one ended is still true.
    assert lock.after(1) == [("update", {"failed": 1, "chat": f"pc_{COMPUTER}_{THERE}"})]


def test_a_computer_that_is_back_in_time_changes_nothing(lock):
    lock.sign_on()
    computer((HERE, "working"))
    lock.follow()
    lock.after()
    live_board.computer_away(UID, COMPUTER)
    lock.after(30)
    computer((HERE, "working"))
    assert lock.after(live_board.AWAY_SECONDS) == []


@pytest.mark.parametrize("which", [COMPUTER, ""])
def test_a_computer_that_was_removed_takes_its_chats_with_it(lock, which):
    lock.sign_on()
    computer((HERE, "working"), (THERE, "working"))
    begin()
    lock.follow()
    lock.after()
    computer((HERE, "working"), (THERE, "done"))
    lock.after(live_board.GATHER)
    live_board.computer_away(UID, which, now=True)
    [(_, content)] = lock.after(live_board.CALM)
    assert content["working"] == 1 and content["chat"] == CHAT and "done" not in content


def test_old_news_of_a_computer_is_none_for_the_display(lock):
    lock.sign_on()
    computer((HERE, "done"))
    assert live_board._boards == {}
    computer((HERE, "done"), (THERE, "working"))
    assert [content for _, content in lock.after(live_board.START_AFTER)][0]["working"] == 1
    assert "done" not in lock.sent[-1][1]["content-state"]


def test_a_run_nobody_ended_is_not_shown_for_ever(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    lock.now += live_board.LONGEST_RUN
    assert [event for event, _ in lock.after()] == ["end"]


# --- time and Apple ----------------------------------------------------------------------


def test_only_what_the_user_has_to_see_goes_out_at_once(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    for number in range(2, 6):
        begin(f"chat_{number}")
        lock.after(1)
    assert lock.after(live_board.CALM) == [("update", {"working": 5})]
    assert lock.sent[-1][2] == "5"
    begin("chat_2", state="waiting")
    assert lock.after(live_board.GATHER) == [("update", {"working": 4, "waiting": 1, "chat": "chat_2"})]
    assert lock.sent[-1][2] == "10"


def test_a_quiet_display_is_told_the_same_again_before_it_grows_old(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    assert live_board.REPEAT_SECONDS < live_board.STALE_SECONDS
    assert len(lock.after(live_board.REPEAT_SECONDS)) == 1
    assert lock.sent[-1][2] == "5"


def test_before_ios_ends_a_display_another_one_takes_over(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    lock.now += live_board.LIFE_SECONDS
    assert [event for event, _ in lock.after(1)] == ["end", "start"]


def test_apple_out_of_reach_is_asked_again_with_the_same_display_and_ever_more_rarely(lock):
    lock.sign_on()
    lock.outcomes = [RETRY] * 4
    begin()
    assert [event for event, _ in lock.after(600)] == ["start"] * 5
    # Apple may have taken the first one after all: the same key makes it the same display.
    assert len({aps["attributes"]["key"] for _, aps, _ in lock.sent}) == 1
    lock.outcomes = [RETRY, RETRY]
    assert lock.answer() == 204
    assert [event for event, _ in lock.after(60)] == ["update"] * 3
    lock.outcomes = [RETRY, RETRY]
    live_board.ended(UID, CHAT)
    assert [event for event, _ in lock.after(60)] == ["end"] * 3
    assert not live_board._endings


def test_apple_out_of_reach_for_good_ends_the_trying(lock):
    begin()
    lock.follow()
    live_board.ended(UID, CHAT)
    lock.outcomes = [RETRY] * 50
    assert len(lock.after(3600)) == live_board.MOST_ENDS + 1
    assert not live_board._endings


@pytest.mark.parametrize(("status", "outcome"), [(429, RETRY), (503, RETRY), (400, web_push.REFUSED), (410, GONE)])
def test_what_apple_answers(apple, monkeypatch, status, outcome):  # noqa: F811
    answers = httpx.MockTransport(lambda request: httpx.Response(status, json={"reason": "TooManyRequests"}))
    with httpx.Client(transport=answers) as calls:
        assert apns._post(PHONE, {}, {}, ttl=1, client=calls) == outcome


def test_an_address_apple_no_longer_knows_is_dropped_until_the_phone_names_another(lock):
    lock.sign_on()
    lock.outcomes = [GONE]
    begin()
    lock.after(60)
    assert len(lock.sent) == 1
    assert push.startable(UID) == {}
    assert list(push.devices.list(UID)) == [PHONE_ID]
    lock.sign_on(start_token="AA" * 40)
    assert [event for event, _ in lock.after(live_board.GATHER)] == ["start"]
    assert lock.sent[-1][0] == "aa" * 40


def test_an_app_that_never_answers_gets_one_more_start_and_no_pile_of_displays(lock):
    lock.sign_on()
    begin()
    assert len(lock.after(live_board.LOST_SECONDS)) == 1
    assert len(lock.after(live_board.REPEAT_SECONDS + live_board.START_AFTER)) == 1
    live_board.ended(UID, CHAT)
    begin("chat_2")
    assert lock.after(3 * 3600) == []
    # It opened after all, and found the second one there.
    assert lock.answer() == 204
    assert [event for event, _ in lock.after()] == ["update"]


def test_a_start_that_was_lost_on_its_way_keeps_no_later_run_from_the_phone(lock):
    lock.sign_on()
    begin()
    lock.after(live_board.START_AFTER)
    live_board.ended(UID, CHAT)
    lock.after(live_board.LOST_SECONDS)
    begin("chat_2")
    assert [event for event, _ in lock.after(live_board.START_AFTER)] == ["start"]


def test_an_answer_after_the_end_takes_the_display_away(lock):
    lock.sign_on()
    begin()
    lock.after(live_board.START_AFTER)
    key = lock.sent[-1][1]["attributes"]["key"]
    live_board.ended(UID, CHAT)
    lock.after(live_board.GATHER)
    assert lock.answer(key) == 404
    assert lock.answer("x" * 43) == 404
    begin("chat_2")
    assert [event for event, _ in lock.after(live_board.START_AFTER)] == ["start"]


def test_the_page_finding_the_display_the_server_started_changes_nothing(lock):
    lock.sign_on()
    begin()
    lock.after(live_board.START_AFTER)
    key = lock.sent[-1][1]["attributes"]["key"]
    assert lock.follow(key=key) == 204
    # The app says so with every launch, whoever was first.
    assert lock.answer(key) == 204
    assert [event for event, _ in lock.after(60)] == ["update"]


def test_two_displays_on_one_phone_become_one(lock):
    lock.sign_on()
    begin()
    lock.after(live_board.START_AFTER)
    key = lock.sent[-1][1]["attributes"]["key"]
    assert lock.follow(token="AA" * 80) == 204
    lock.after()
    assert lock.answer(key) == 204
    lock.after(60)
    assert [(token, aps["event"]) for token, aps, _ in lock.sent[-2:]] == [("cd" * 80, "update"), ("aa" * 80, "end")]


@pytest.mark.parametrize("own", [True, False])
def test_a_new_address_of_the_same_display_ends_nothing(lock, own):
    lock.sign_on()
    begin()
    if own:
        assert lock.follow() == 204
        key = OWN_KEY
    else:
        lock.after(live_board.START_AFTER)
        key = lock.sent[-1][1]["attributes"]["key"]
        assert lock.answer(key) == 204
    lock.after()
    lock.now += 3600
    before = len(lock.sent)
    assert lock.answer(key, token="AA" * 80) == 204
    lock.after(5)
    # Nothing to the old address: Apple may still take it there.
    assert [(token, aps["event"]) for token, aps, _ in lock.sent[before:]] == [("aa" * 80, "update")]
    # Its eight hours began with the display.
    lock.now += live_board.LIFE_SECONDS - 3600
    assert "end" in [event for event, _ in lock.after(1)]


def test_an_opened_app_finds_its_display_followed_again(lock):
    """Nobody reached the phone for a while, or Apple said too early that the display is gone."""
    lock.sign_on()
    begin()
    lock.follow()
    lock.outcomes = [GONE]
    lock.after(60)
    assert lock.answer(OWN_KEY) == 204
    assert [event for event, _ in lock.after()] == ["update"]


def test_a_display_the_server_refused_is_none_it_counts_on(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    live_board.ended(UID, CHAT, live_board.DONE)
    lock.after(live_board.GATHER)
    # The page is told there is nothing to show, and the app takes the display away.
    assert lock.follow() == 409
    begin("chat_2")
    assert [event for event, _ in lock.after(live_board.START_AFTER)] == ["start"]


def test_the_key_of_another_account_opens_nothing_of_it(lock):
    lock.sign_on()
    begin()
    begin("chat_9", uid=OTHER)
    lock.follow()
    assert lock.follow(OTHER, device="e" * 64) == 204
    assert lock.answer(OWN_KEY, token="AA" * 80) == 204
    assert live_board._boards[UID].displays[PHONE_ID].token == "cd" * 80


# --- the account and the process --------------------------------------------------------


def test_a_phone_that_signed_off_or_changed_hands_shows_nothing_of_the_account(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    lock.sign_on(OTHER)
    begin("chat_2", state="waiting")
    assert lock.after(60) == []
    lock.sign_on()
    lock.after(live_board.START_AFTER)
    key = lock.sent[-1][1]["attributes"]["key"]
    assert lock.client.request("DELETE", f"/api/my/push/devices/{PHONE_ID}", headers=headers()).status_code == 204
    assert lock.answer(key) == 404


def test_a_deleted_account_has_no_display(lock):
    lock.sign_on()
    begin()
    lock.follow()
    lock.after()
    push.forget(UID)
    assert lock.after() == [("end", {})]


def test_the_last_message_of_a_process_ends_its_displays(lock):
    lock.sign_on()
    computer((HERE, "working"))
    lock.follow()
    lock.after()
    live_board.begin_shutdown()
    assert lock.after() == [("end", {})]
    assert live_board.drained(0)
    assert live_board.drained(0)
    computer((HERE, "working"))
    assert live_board._boards == {}


def test_a_process_waits_for_its_own_runs_in_peace_and_leaves_none_as_working(lock):
    lock.sign_on()
    begin()
    begin("chat_2")
    lock.follow()
    lock.after(60)
    live_board.begin_shutdown()
    lock.after()
    # Not due all the time while the answers come to their end.
    assert live_board._boards[UID].due > lock.now
    live_board.ended(UID, CHAT, live_board.DONE)
    assert live_board.drained(0) is False
    assert lock.after() == [("end", {"done": 1, "chat": CHAT})]


def test_an_account_without_a_device_costs_one_read_not_one_per_run(lock, monkeypatch):
    reads = []
    monkeypatch.setattr(push.devices, "list", lambda uid: reads.append(uid) or {})
    for number in range(3):
        begin(f"chat_{number}")
        lock.after(live_board.START_AFTER)
        live_board.ended(UID, f"chat_{number}")
        lock.after(live_board.GATHER)
    assert reads == [UID]


def test_without_apples_key_nothing_is_remembered(lock, monkeypatch):
    monkeypatch.delenv("APNS_KEY_ID")
    begin()
    computer((HERE, "working"))
    assert live_board._boards == {}
    assert lock.follow() == 404


def test_what_the_routes_take(lock):
    begin()
    assert lock.follow(chat=CHAT) == 422
    assert lock.follow(device="x") == 422
    assert lock.follow(token="zz") == 422
    assert lock.answer("short") == 422
    assert lock.follow(key="short") == 422
    assert lock.client.put("/api/my/push/live", json={**ADDRESS, "key": OWN_KEY, "device": PHONE_ID}).status_code == 401
    assert router_module.Phone.model_fields["start_token"].default is None


def test_the_thread_tells_and_ends_when_nothing_is_left(lock, monkeypatch):
    import time
    monkeypatch.undo()
    sent = []
    monkeypatch.setattr(apns, "configured", lambda: True)
    monkeypatch.setattr(apns, "_post", lambda device, message, *_, **__: sent.append(message["aps"]["event"]) or SENT)
    monkeypatch.setattr(live_board, "GATHER", 0.01)
    monkeypatch.setattr(live_board, "_boards", {})
    monkeypatch.setattr(live_board, "_started", {})
    monkeypatch.setattr(live_board, "_endings", [])
    monkeypatch.setattr(live_board, "_closing", False)
    monkeypatch.setattr(push, "startable", lambda uid: {})
    begin()
    assert live_board.follow(UID, PHONE_ID, OWN_KEY, "cd" * 80, "development")
    live_board.ended(UID, CHAT)
    ends = time.monotonic() + 5
    while time.monotonic() < ends and any(thread.name == "live-board" for thread in threading.enumerate()):
        time.sleep(0.01)
    assert sent[-1] == "end" and live_board._working is False
