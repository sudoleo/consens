"""The user's cloud computer as a helper of an agent on their own computer
(docs/connect.md "Der Cloud-Rechner als Helfer"): who may start it, what the
computer hears while it works, how it ends, and that nothing of it stays. No
workspace and no model is touched: the agent's run is a script, or the scripted
run of test_agent_runs.py."""
import json
import logging
from pathlib import Path
import re
import threading
from types import SimpleNamespace

from fastapi.exceptions import HTTPException
from fastapi.responses import JSONResponse, StreamingResponse
import pytest

from test_agent_runs import UID as AGENT_UID, api, store  # noqa: F401 - fixtures
from test_connect_line import CHAT, MARKER, OTHER, UID, Computer, headers, message, server, until  # noqa: F401 - fixtures
from app.api.routers import agent, connect as router_module, connect_cloud as files_module
from app.core import security
from app.services import connect_cloud as service
from app.services.agent_background import AgentBackgroundRuns
from app.services.agent_live import AgentLiveBuffers

ORDER, OTHER_ORDER, FILE = f"{1:032x}", f"{2:032x}", f"{9:032x}"
RESULT = "The flight is booked."
HOLD = f"agent/chats/{CHAT}/requests/r-1/hold"


@pytest.fixture
def cloud(server, monkeypatch):  # noqa: F811
    """``frame`` puts a frame of the scripted run into its buffer, ``over`` ends it."""
    live, consent, there, deleted, asked, stopped = AgentLiveBuffers(), {UID, OTHER}, {UID}, [], [], []
    state = SimpleNamespace(hindered="", files=[], answer=None)
    clock = SimpleNamespace(now=1000.0)
    runs = SimpleNamespace(stop=lambda uid, chat, request_id: stopped.append(chat), closed=lambda *_: True, running=lambda *_: False)
    orders = service.ConnectCloud(tell=server.hub.tell, background=AgentBackgroundRuns(), clock=lambda: clock.now, live=live, runs=runs)
    buffers = {}

    def ask(uid, order, question, timezone, model):
        asked.append(SimpleNamespace(uid=uid, order=order, question=question, timezone=timezone, model=model.selection_id))
        if state.answer is not None:
            if isinstance(state.answer, Exception):
                raise state.answer
            return state.answer
        buffers[order] = live.open(uid, order, order)
        return StreamingResponse(iter(()), media_type="text/event-stream")

    def require_consent(uid):
        if uid not in consent:
            raise HTTPException(403, {"error": "x", "error_code": security.AI_CONSENT_REQUIRED})

    def drop(uid, device=""):
        orders.drop(uid, device)

    server.hub.on_drop = drop
    server.app.include_router(files_module.router)
    for name, value in {"connect_cloud": orders, "require_ai_consent": require_consent, "cloud_available": lambda uid: uid in there}.items():
        monkeypatch.setattr(router_module, name, value)
    monkeypatch.setattr(files_module, "connect_cloud", orders)
    monkeypatch.setattr(service, "_ask", ask)
    monkeypatch.setattr(service, "_model", lambda uid: SimpleNamespace(selection_id="muse-ember-1.1", label="Muse Ember 1.1"))
    monkeypatch.setattr(service, "_store", lambda: SimpleNamespace(
        create_chat=lambda uid, **given: given, delete_chat=lambda uid, chat: deleted.append(chat)))
    monkeypatch.setattr(service, "_files", lambda: SimpleNamespace(
        list=lambda uid, chat: state.files, download=lambda uid, chat, file: ({}, f"bytes of {file}".encode())))
    monkeypatch.setattr(service.ConnectCloud, "_hindered", staticmethod(lambda uid: state.hindered))
    monkeypatch.setattr(service, "LOOK_SECONDS", 0.005)
    monkeypatch.setattr(service, "PACE_SECONDS", 0)

    def frame(event, order=ORDER, /, **data):
        live.record(until(lambda: buffers.get(order)), event, {"type": event, **data})

    def over(order=ORDER, text=RESULT):
        frame("final", order, response=text)
        live.finish(buffers[order])

    def computer(**options):
        return server.connected(hello={"consens_cloud": True}, **options)

    def named(computer, run="r-1", status=200, **fields):
        waiting = server.ask(computer, "POST", "agent", json=message(client_request_id=run, **{"consens_cloud": "named", **fields}))
        request, body = computer.request()
        computer.answer(request, {"ok": 1}, status=status, type="text/event-stream" if status == 200 else "application/json")
        waiting.result(5)
        return json.loads(body)

    return SimpleNamespace(orders=orders, live=live, consent=consent, there=there, deleted=deleted, asked=asked, stopped=stopped,
                           state=state, clock=clock, frame=frame, over=over, computer=computer, named=named, buffers=buffers)


def start(computer, order=ORDER, *, run="r-1", task="Book the flight.", **more):
    computer.send(t="helper_start", id=order, run=run, model=service.CLOUD_MODEL, task=task, **more)


def end(computer, order=ORDER):
    steps = []
    while (heard := computer.next())["t"] != "helper_end" or heard["id"] != order:
        steps.append(heard)
    return heard, [one for one in steps if one["t"] == "helper_step" and one["id"] == order]


def step(computer, name):
    """The next thing the computer hears of ``name``."""
    while name not in (heard := computer.next("helper_step")):
        pass
    return heard[name]


def test_an_order_is_carried_out_and_followed_and_its_chat_goes_once_the_result_arrived(server, cloud):  # noqa: F811
    computer = cloud.computer()
    assert computer.welcome["consens_cloud"] is True
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert device["consens_cloud"] is True
    assert cloud.named(computer)["consens_cloud"] == "named", "the message passes as it is"
    start(computer, timezone="Europe/Berlin")
    assert step(computer, "on") == "Muse Ember 1.1", "which model is at work there"
    cloud.frame("activity", kind="progress", id="completion:0/note", text="I open the airline’s page.")
    assert step(computer, "thoughts")[0]["text"] == "I open the airline’s page.\n"
    cloud.frame("activity", kind="tool", id="completion:0:a/tool", name="browser", status="running", action="open",
                url="https://example.org", page="what stood there", output="secret")
    assert step(computer, "steps") == [
        {"id": "completion:0:a/tool", "name": "browser", "status": "running", "action": "open", "url": "https://example.org"}]
    cloud.frame("activity", kind="tool", id="completion:0:b/tool", name="vm_exec", status="succeeded", command="ls", output="secret")
    assert step(computer, "steps") == [
        {"id": "completion:0:b/tool", "name": "vm_exec", "status": "succeeded", "command": "ls"}], "never what a step printed"
    cloud.frame("delta", text="The flight")
    assert step(computer, "text") == "The flight"
    cloud.frame("activity", kind="status", id="completion:1/started", status="working", clear_response=True)
    heard = computer.next("helper_step")
    assert (heard["text"], heard["whole"]) == ("", True)
    cloud.state.files = [
        {"id": FILE, "name": "ticket.png", "mime": "image/png", "size": 7, "width": 4, "height": 3, "kind": "vm_file", "origin": {"source": "vm", "ref": "f1"}},
        {"id": f"{8:032x}", "name": "x.pdf", "mime": "application/pdf", "size": 1, "kind": "upload"}]
    cloud.over(text=f"{RESULT}\n\n![The ticket](picture:f1)")
    done, _ = end(computer)
    assert done == {"t": "helper_end", "id": ORDER, "text": f"{RESULT}\n\n[ticket.png]", "cut": False, "sources": [], "files": [
        {"id": FILE, "name": "ticket.png", "mime": "image/png", "size": 7, "width": 4, "height": 3}], "on": "Muse Ember 1.1"}
    [asked] = cloud.asked
    assert (asked.uid, asked.order, asked.question, asked.timezone, asked.model) == (UID, ORDER, "Book the flight.", "Europe/Berlin", "muse-ember-1.1")

    def fetch(file=FILE, order=ORDER, token=computer.token):
        return server.client.get(f"/connect/cloud/{order}/files/{file}", headers={"Authorization": f"Bearer {token}"})
    assert cloud.deleted == [], "its files are still to be fetched"
    assert fetch().content == f"bytes of {FILE}".encode()
    assert [fetch(file=f"{8:032x}").status_code, fetch(order=OTHER_ORDER).status_code, fetch(token="x" * 43).status_code] == [404, 404, 401]
    computer.send(t="helper_got", id=ORDER)
    until(lambda: cloud.deleted == [ORDER])
    assert fetch().status_code == 404
    computer.send(t="helper_got", id=ORDER)
    start(computer, again=True)
    assert end(computer)[0]["code"] == "interrupted"
    assert len(cloud.asked) == 1 and cloud.deleted == [ORDER]


def test_nothing_starts_without_the_users_word_for_this_answer(server, cloud):  # noqa: F811
    computer = cloud.computer()
    start(computer)
    assert end(computer)[0]["code"] == "not_allowed"
    cloud.named(computer, consens_cloud=False)
    start(computer)
    assert end(computer)[0]["code"] == "not_allowed"
    cloud.named(computer, run="r-2")
    computer.send(t="helper_over", run="r-2")
    start(computer, OTHER_ORDER, run="r-2")
    assert end(computer, OTHER_ORDER)[0]["code"] == "not_allowed"
    assert cloud.asked == [] and cloud.deleted == []


def test_a_yes_on_the_card_counts_before_the_computer_hears_it(server, cloud):  # noqa: F811
    computer = cloud.computer()

    def decide(status=200, **body):
        waiting = server.ask(computer, "POST", HOLD, json={"id": "h", **body})
        request, _ = computer.request()
        # The order can come before the page has its answer.
        start(computer, f"{len(cloud.asked) + 5:032x}")
        heard = None if status == 200 and body.get("consens_cloud") and body["action"] == "continue" else computer.next("helper_end")
        computer.answer(request, {"status": "decided"}, status=status, type="application/json")
        assert waiting.result(5).status_code == status
        return heard

    assert decide(action="deny", consens_cloud=True)["code"] == "not_allowed"
    assert decide(action="continue")["code"] == "not_allowed"
    assert decide(action="continue", consens_cloud=True) is None
    until(lambda: cloud.asked)
    order = cloud.asked[0].order
    cloud.over(order)
    assert end(computer, order)[0]["text"] == RESULT


def test_a_card_that_was_over_already_leaves_no_permission(server, cloud):  # noqa: F811
    computer = cloud.computer()
    waiting = server.ask(computer, "POST", HOLD, json={"id": "h", "action": "continue", "consens_cloud": True})
    request, _ = computer.request()
    computer.answer(request, {"code": "hold_over"}, status=409, type="application/json")
    assert waiting.result(5).status_code == 409
    start(computer)
    assert end(computer)[0]["code"] == "not_allowed"


def test_whoever_asks_for_it_now_hears_why_not_and_an_older_yes_never_holds_a_message_up(server, cloud):  # noqa: F811
    computer = cloud.computer()
    cloud.there.clear()
    refused = server.ask(computer, "POST", "agent", json=message(consens_cloud="named")).result(5)
    assert (refused.status_code, refused.json()["code"]) == (422, "cloud_unavailable")
    refused = server.ask(computer, "POST", HOLD, json={"id": "h", "action": "continue", "consens_cloud": True}).result(5)
    assert refused.json()["code"] == "cloud_unavailable"
    assert cloud.named(computer, consens_cloud=True)["question"] == "Hi"
    cloud.there.add(UID)
    cloud.consent.clear()
    assert server.ask(computer, "POST", "agent", json=message(client_request_id="r-3", consens_cloud="named")).result(5).status_code == 403
    cloud.named(computer, run="r-4", consens_cloud=True)
    start(computer, run="r-4")
    assert end(computer)[0]["code"] == "not_allowed"


def test_an_account_without_a_workspace_and_a_program_from_before_are_not_offered_it(server, cloud):  # noqa: F811
    before = server.connected()
    assert "consens_cloud" not in before.welcome
    cloud.named(before)
    start(before)
    assert end(before)[0]["code"] == "not_allowed"
    cloud.there.clear()
    computer = cloud.computer()
    assert "consens_cloud" not in computer.welcome
    assert not any("consens_cloud" in one for one in server.client.get("/agent/connect", headers=headers()).json()["devices"])


def test_nothing_comes_ahead_of_the_welcome_while_the_account_is_read(server, cloud, monkeypatch):  # noqa: F811
    """The program ends a line on which something else comes first (link.mjs receive)."""
    computer = cloud.computer()
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    reading, read = threading.Event(), threading.Event()
    monkeypatch.setattr(router_module, "cloud_available", lambda uid: reading.set() or read.wait(5))
    back = Computer(server, computer.token, hello={"consens_cloud": True})
    try:
        assert reading.wait(5)
        server.hub.tell(UID, computer.id, {"t": "memory"})
        assert server.ask(computer, "GET", "bookmarks").result(5).json()["code"] == "device_offline"
    finally:
        read.set()
    assert back.next()["t"] == "welcome"
    back.close()


@pytest.mark.parametrize("why", ["allowance_reached", "cloud_busy", "cloud_time_over", "cloud_unavailable"])
def test_what_stands_in_the_way_is_said_at_once_and_makes_no_chat(server, cloud, why):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    cloud.state.hindered = why
    start(computer)
    assert end(computer)[0] == {"t": "helper_end", "id": ORDER, "code": why}
    assert cloud.asked == [] and cloud.deleted == []


@pytest.mark.parametrize("there, closed, left, seconds, held, why", [
    (True, False, True, 60, False, ""),
    (True, False, True, None, False, ""),  # an account without a daily limit
    (False, False, True, 60, False, "cloud_unavailable"),
    (True, True, True, 60, False, "cloud_unavailable"),
    (True, False, False, 60, False, "allowance_reached"),
    (True, False, True, 0, False, "cloud_time_over"),
    (True, False, True, 60, True, "cloud_busy"),
])
def test_what_stands_in_the_way_of_an_order(monkeypatch, there, closed, left, seconds, held, why):
    from app.api.routers import agent_workspace as routes
    monkeypatch.setattr(service, "available", lambda uid: there)
    monkeypatch.setattr(service.workspace_guard, "status", lambda uid: SimpleNamespace(closed=closed))
    monkeypatch.setattr(service.agent_quota, "anything_left", lambda db, uid: left)
    monkeypatch.setattr(routes, "_time_left", lambda uid: ("day", seconds))
    monkeypatch.setattr(service.agent_workspace, "held_by", lambda db, uid: "another chat" if held else None)
    assert service.ConnectCloud._hindered(UID) == why


@pytest.mark.parametrize("switch, admin, tester, there", [
    (None, True, False, True), (None, False, True, False),
    ("admin", False, True, False),
    ("testers", False, True, True), ("testers", True, False, True), ("testers", False, False, False),
    ("all", False, False, True),
    ("off", True, True, False), ("evryone", True, True, False),
])
def test_the_switch_says_whose_agent_may_use_the_cloud_computer(monkeypatch, switch, admin, tester, there):
    from app.api.routers import agent_workspace as routes
    if switch is None:
        monkeypatch.delenv("CONNECT_CLOUD", raising=False)
    else:
        monkeypatch.setenv("CONNECT_CLOUD", switch)
    monkeypatch.setattr(service.connect_access, "is_user_admin", lambda uid: admin)
    monkeypatch.setattr(service.connect_access, "is_connect_tester", lambda uid: tester)
    monkeypatch.setattr(routes, "allowed", lambda uid: True)
    assert service.available(UID) is there
    monkeypatch.setattr(routes, "allowed", lambda uid: False)
    assert service.available(UID) is False


def test_no_cloud_computer_while_the_role_cannot_be_read(monkeypatch):
    from app.api.routers import agent_workspace as routes

    def unread(uid):
        raise security.TierStatusUnavailable()

    monkeypatch.delenv("CONNECT_CLOUD", raising=False)
    monkeypatch.setattr(service.connect_access, "is_user_admin", unread)
    monkeypatch.setattr(routes, "allowed", lambda uid: True)
    assert service.available(UID) is False


def test_one_order_at_a_time_for_the_whole_account(server, cloud):  # noqa: F811
    computer, other = cloud.computer(), cloud.computer()
    for one in (computer, other):
        cloud.named(one)
    start(computer)
    until(lambda: cloud.buffers)
    start(other, OTHER_ORDER)
    assert end(other, OTHER_ORDER)[0]["code"] == "cloud_busy"
    cloud.over()
    end(computer)
    start(other, f"{3:032x}")
    until(lambda: len(cloud.asked) == 2)


@pytest.mark.parametrize("longer", [0, 1])
def test_an_order_is_as_long_as_a_message_may_be_and_a_longer_one_is_said_to_be_too_long(api, monkeypatch, longer):  # noqa: F811
    _, store, calls = api  # noqa: F811
    told = []
    monkeypatch.setattr(service, "db_firestore", store.db)
    monkeypatch.setattr(agent, "require_ai_consent", lambda uid: None)
    monkeypatch.setattr(service.ConnectCloud, "_hindered", staticmethod(lambda uid: ""))
    monkeypatch.setattr(service, "LOOK_SECONDS", 0.005)
    [most] = re.findall(r"const TASK_CHARS = (\d+);", (Path(__file__).parents[1] / "connect" / "cloud.mjs").read_text(encoding="utf-8"))
    orders = service.ConnectCloud(tell=lambda uid, device, said: told.append(said), background=AgentBackgroundRuns())
    orders.permit(AGENT_UID, "d", "r-1")
    orders.receive(AGENT_UID, "d", {"t": "helper_start", "id": ORDER, "run": "r-1", "model": service.CLOUD_MODEL, "task": "x" * (int(most) + longer)})
    until(lambda: any(one["t"] == "helper_end" for one in told), 10)
    assert (told[-1].get("code"), len(calls)) == (("too_large", 0) if longer else (None, 1))


@pytest.mark.parametrize("answer, code", [
    (JSONResponse({"error": "x", "code": "closing"}, status_code=409), "provider_error"),
    (HTTPException(503, "full"), "provider_busy"), (HTTPException(429, "slow"), "provider_busy"),
    (HTTPException(403, "x"), "cloud_unavailable"), (RuntimeError(MARKER), "provider_error")])
def test_a_run_that_does_not_begin_ends_the_order_and_leaves_nothing(server, cloud, caplog, answer, code):  # noqa: F811
    caplog.set_level(logging.INFO)
    computer = cloud.computer()
    cloud.named(computer)
    cloud.state.answer = answer
    start(computer, task=MARKER)
    assert end(computer)[0]["code"] == code
    until(lambda: cloud.deleted == [ORDER])
    assert MARKER not in caplog.text


@pytest.mark.parametrize("said, code", [
    ("agent_tokens_exhausted", "allowance_reached"), ("agent_token_reservation", "allowance_reached"), ("provider_timeout", "provider_busy"),
    ("hold_timeout", "hold_timeout"), ("run_interrupted", "interrupted"), ("something_new", "provider_error")])
def test_how_the_run_failed_is_said_in_the_words_of_the_line(server, cloud, said, code):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    cloud.frame("error", error=MARKER, code=said)
    assert end(computer)[0] == {"t": "helper_end", "id": ORDER, "code": code, "on": "Muse Ember 1.1"}
    until(lambda: cloud.deleted == [ORDER])


def test_the_computer_hears_that_the_user_is_needed_and_no_longer(server, cloud):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    step(computer, "on")
    cloud.frame("hold", hold={"id": "h1", "ask": "secret", "request": MARKER})
    heard = computer.next("helper_step")
    key = heard.pop("question")
    assert heard == {"t": "helper_step", "id": ORDER, "waiting": "secret"}, "what is asked goes only to the user's page"
    # On a new line it is said again.
    computer.close()
    back = Computer(server, computer.token, hello={"consens_cloud": True})
    back.next("welcome")
    back.send(t="helpers", ids=[ORDER])
    start(back, again=True)
    heard = back.next("helper_step") | back.next("helper_step")
    assert (heard["waiting"], heard["on"]) == ("secret", "Muse Ember 1.1")
    assert heard["question"] == key
    cloud.frame("hold", hold={"id": "h2", "ask": "secret", "request": MARKER})
    assert step(back, "question") != key
    cloud.frame("hold", hold=None, id="h2", decision="continue")
    assert step(back, "waiting") is None
    cloud.over()
    assert end(back)[0]["text"] == RESULT
    assert len(cloud.asked) == 1
    back.close()


def test_a_question_answered_while_the_computer_was_away_no_longer_waits_there(server, cloud):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    cloud.frame("hold", hold={"id": "h1", "ask": "secret", "request": MARKER})
    assert step(computer, "waiting") == "secret"
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    cloud.frame("hold", hold=None, id="h1", decision="continue")
    [order] = cloud.orders._helpers.values()
    until(lambda: order.told_waiting is None)
    back = Computer(server, computer.token, hello={"consens_cloud": True})
    back.next("welcome")
    back.send(t="helpers", ids=[ORDER])
    start(back, again=True)
    assert step(back, "waiting") is None
    back.close()


def test_stop_confirmation_waits_for_the_cloud_agent_after_its_observer_left(server, cloud):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    until(lambda: cloud.buffers)
    working = {(UID, ORDER, ORDER)}
    cloud.orders._runs.closed = lambda *_: False
    cloud.orders._runs.running = lambda *key: key in working
    computer.send(t="helper_over", run="r-1", confirm=True)
    assert end(computer)[0]["code"] == "cancelled"
    assert cloud.stopped == [ORDER]
    computer.send(t="helper_got", id=ORDER)
    computer.send(t="pong", n=1)
    # A reply for another request proves the preceding heartbeat was processed.
    computer.send(t="helper_over", run="other", confirm=True)
    assert computer.next() == {"t": "helper_closed", "run": "other"}
    assert cloud.deleted == []
    working.clear()
    computer.send(t="pong", n=2)
    assert computer.next() == {"t": "helper_closed", "run": "r-1"}
    until(lambda: cloud.deleted == [ORDER])
    computer.send(t="pong", n=3)
    computer.send(t="helper_over", run="last", confirm=True)
    assert computer.next() == {"t": "helper_closed", "run": "last"}


def test_a_stop_during_model_selection_prevents_the_cloud_run(server, cloud, monkeypatch):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    selecting, release = threading.Event(), threading.Event()
    model = service._model

    def wait(uid):
        selecting.set()
        assert release.wait(5)
        return model(uid)

    monkeypatch.setattr(service, "_model", wait)
    start(computer)
    assert selecting.wait(5)
    [order] = cloud.orders._helpers.values()
    computer.send(t="helper_over", run="r-1", confirm=True)
    until(lambda: order.cancellation.cancelled)
    computer.send(t="helper_over", run="other", confirm=True)
    assert computer.next() == {"t": "helper_closed", "run": "other"}
    release.set()
    heard = [computer.next()]
    while heard[-1]["t"] != "helper_end":
        heard.append(computer.next())
    closed = {"t": "helper_closed", "run": "r-1"}
    assert heard[-1]["code"] == "cancelled"
    computer.send(t="pong", n=1)
    # The pass that confirmed "other" goes on to this request and may already find its run gone.
    if closed not in heard:
        assert computer.next() == closed
    until(lambda: cloud.deleted == [ORDER])
    assert cloud.asked == []


@pytest.mark.parametrize("how", ["stop", "over", "removed", "lost"])
def test_a_stop_ends_the_run_and_its_chat(server, cloud, how):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    until(lambda: cloud.buffers)
    if how == "stop":
        computer.send(t="helper_stop", id=ORDER)
        assert end(computer)[0]["code"] == "cancelled"
    elif how == "over":
        computer.send(t="helper_over", run="r-1")
        assert end(computer)[0]["code"] == "cancelled"
    elif how == "lost":
        computer.send(t="helpers", ids=[])
    else:
        assert server.client.delete(f"/agent/connect/devices/{computer.id}", headers=headers()).status_code == 200
    until(lambda: cloud.deleted == [ORDER])
    assert cloud.stopped == [ORDER]


def test_a_result_nobody_fetches_is_deleted_with_its_hour(server, cloud):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    until(lambda: cloud.buffers)
    cloud.state.files = [{"id": FILE, "name": "a.txt", "mime": "text/plain", "size": 1, "kind": "vm_file"}]
    cloud.over()
    end(computer)
    [order] = cloud.orders._helpers.values()
    order.timer.cancel()
    assert cloud.deleted == []
    cloud.orders._expire(order)
    until(lambda: cloud.deleted == [ORDER])
    assert cloud.orders._helpers == {}


def test_a_restart_while_it_works_is_an_interruption(server, cloud):  # noqa: F811
    computer = cloud.computer()
    cloud.named(computer)
    start(computer)
    until(lambda: cloud.buffers)
    cloud.live.finish(cloud.buffers[ORDER])
    assert end(computer)[0]["code"] == "interrupted"


# --- With the agent's own run ----------------------------------------------------


@pytest.mark.parametrize("chosen, pro, runs", [
    (None, False, "muse-ember-1.1"),
    ("gemini-3.5-flash-lite", False, "gemini-3.5-flash-lite"),
    ("claude-sonnet-5.5", True, "claude-sonnet-5.5"),
    # What the account can no longer have never stops an order.
    ("claude-sonnet-5.5", False, "muse-ember-1.1"),
    ("gone-from-the-catalog", True, "muse-ember-1.1"),
    (RuntimeError("away"), True, "muse-ember-1.1"),
], ids=["none chosen", "open to all", "with Pro", "Pro is over", "gone", "settings unread"])
def test_it_runs_on_the_chosen_model_or_on_the_default(monkeypatch, chosen, pro, runs):
    from app.core import config as cfg
    from app.services import user_settings
    from app.services.llm import agent_model_metadata as metadata

    def get(self, uid):
        if isinstance(chosen, Exception):
            raise chosen
        return user_settings.AccountSettings({"cloud_model": chosen} if chosen else {}, 1, {})
    monkeypatch.setattr(user_settings.FirestoreUserSettingsRepository, "get", get)
    monkeypatch.setattr(metadata, "snapshot", lambda: {key: {**value, "_version": metadata.BASELINE["version"]} for key, value in metadata.BASELINE["models"].items()})
    monkeypatch.setenv("AGENT_MODEL", "openai/gpt-6.1-terra")
    monkeypatch.setattr(cfg, "PREMIUM_MODELS", [*cfg.PREMIUM_MODELS, "claude-sonnet-5.5"])
    monkeypatch.setattr(agent, "_premium_allowed", lambda uid: pro)
    assert service._model(UID).selection_id == runs


def test_it_is_an_ordinary_message_in_a_temporary_chat(api, monkeypatch):  # noqa: F811
    _, store, calls = api  # noqa: F811
    told, seen = [], {}
    monkeypatch.setattr(service, "db_firestore", store.db)
    monkeypatch.setattr(agent, "require_ai_consent", lambda uid: None)
    monkeypatch.setattr(service.ConnectCloud, "_hindered", staticmethod(lambda uid: ""))
    monkeypatch.setattr(service, "LOOK_SECONDS", 0.005)
    delete = type(store).delete_chat

    def look_first(self, uid, chat, **given):
        seen["chat"] = self.get_chat(uid, chat)
        [seen["turn"]] = [one for one in store.db.turns(uid, chat).values()]
        return delete(self, uid, chat, **given)
    monkeypatch.setattr(type(store), "delete_chat", look_first)
    orders = service.ConnectCloud(tell=lambda uid, device, said: told.append(said), background=AgentBackgroundRuns())
    assert orders.permit(AGENT_UID, "d", "r-1")
    assert not orders.permit(AGENT_UID, "d", "r-1")
    assert orders.receive(AGENT_UID, "d", {"t": "helper_start", "id": ORDER, "run": "r-1", "model": service.CLOUD_MODEL, "task": "Look it up."})
    until(lambda: any(one["t"] == "helper_end" for one in told), 10)
    assert told[-1]["text"] == "A helpful answer" and told[-1]["files"] == []
    until(lambda: "turn" in seen)
    assert seen["chat"]["temporary"] is True and seen["turn"]["question"] == "Look it up."
    assert (seen["turn"]["agent_settings"]["reviewers"], seen["turn"]["agent_settings"]["comparison_models"]) == ("off", {})
    assert calls.reviews == [] and len(calls) == 1
    assert service.ERRAND in json.dumps(calls[0]["messages"], ensure_ascii=False)
    until(lambda: not store.db.turns(AGENT_UID, ORDER))
