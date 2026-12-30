"""The chats at consens, read by a chat on the user's computer
(docs/connect.md "Chats schreiben sich"): only where the message of the account
allowed it and only that account's, and nothing of it in a log."""
import logging
from types import SimpleNamespace

import pytest

from test_account_chats import FORECAST, chat, fresh, saved  # noqa: F401 - the fixture clears what searches hold
from test_connect_line import OTHER, UID, headers, message, server, until  # noqa: F401 - pytest finds the server here
from app.api.routers import connect as router_module, connect_chats as chats_router
from app.services import connect_allowance, connect_chats as service

PLAN = "plan:claude:opus"


@pytest.fixture
def consens(server, monkeypatch):  # noqa: F811
    clock = SimpleNamespace(now=1000.0)
    chats = service.ConnectChats(clock=lambda: clock.now)
    server.hub.on_drop = chats.drop
    monkeypatch.setattr(router_module, "connect_chats", chats)
    monkeypatch.setattr(chats_router, "connect_chats", chats)
    server.app.include_router(chats_router.router)

    def computer(**options):
        return server.connected(hello={"consens_chats": True}, **options)

    def sent(computer, run="r-1", *, status=200, saved=False, who=UID, **fields):
        waiting = server.ask(computer, "POST", "agent", who=who, json=message(client_request_id=run, **{"consens_chats": True, **fields}))
        request, _ = computer.request()
        computer.answer(request, {"ok": 1}, status=status, type="application/json" if saved or status != 200 else "text/event-stream")
        return waiting.result(5)

    def ask(computer, run="r-1", token=None, **asked):
        return server.client.post("/connect/chats", headers={"Authorization": f"Bearer {token or computer.token}"}, json={"run": run, **asked})

    def code(computer, **asked):
        said = ask(computer, **asked).json()
        return said.get("code") or said["status"]

    store = SimpleNamespace(db=server.db)
    old = chat(store, 1, ("Hello", "Hi."), ("What will the ECB do?", FORECAST), ("Thanks", "Fine."), uid=UID, days=370, title="Rates")
    server.db.documents[("users", UID, "chats", old, "turns", f"{2:032x}")]["agent_settings"] = {"label": "GPT Test"}
    return SimpleNamespace(chats=chats, clock=clock, computer=computer, sent=sent, ask=ask, code=code, store=store, old=old)


def test_an_old_chat_is_found_and_read(server, consens):  # noqa: F811
    computer = consens.computer()
    assert computer.welcome["consens_chats"] is True
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert device["consens_chats"] is True
    consens.sent(computer)
    response = consens.ask(computer, words="ecb percent", until="2025-12-31")
    said = response.json()
    [found] = said["chats"]
    assert (said["status"], said["total"], said["missing"], found["chat_id"], found["title"], found["messages"]) == (
        "found", 1, "", consens.old, "Rates", 3)
    assert found["started"].startswith("2025-05-27T") and found["found"]["message"] == 2 and "ECB rate" in found["found"]["text"]
    assert response.headers["cache-control"] == "private, no-store"
    read = consens.ask(computer, chat_id=consens.old, message=2).json()
    [turn] = read["messages"]
    assert (turn["position"], turn["question"], turn["answer"], turn["model"], turn["cut"]) == (
        2, "What will the ECB do?", FORECAST, "GPT Test", False)
    assert turn["review"] == "No reviewer read this answer." and read["chat"]["title"] == "Rates"
    assert [turn["position"] for turn in consens.ask(computer, chat_id=consens.old).json()["messages"]] == [1, 2, 3]
    assert consens.ask(computer, chat_id=consens.old, message=9).json()["messages"] == []


def test_an_entry_without_a_chat_is_read_as_one_message(server, consens):  # noqa: F811
    key = saved(consens.store, "x1", "Where will gold stand?", uid=UID, days=400, consensus="Around 3,000.")
    computer = consens.computer()
    consens.sent(computer)
    assert [one["chat_id"] for one in consens.ask(computer, words="gold").json()["chats"]] == [key]
    [turn] = consens.ask(computer, chat_id=key).json()["messages"]
    assert turn["question"] == "Where will gold stand?" and "Around 3,000." in turn["answer"]


def test_only_a_message_of_the_account_opens_it_and_only_its_own_chats(server, consens):  # noqa: F811
    computer, other, stranger = consens.computer(), consens.computer(), consens.computer(uid=OTHER)
    assert consens.code(computer, words="ecb") == "not_allowed" == consens.code(computer, chat_id=consens.old)
    consens.sent(computer)
    for one, run in ((other, "r-1"), (stranger, "r-1"), (computer, "r-2")):
        assert consens.code(one, run=run, words="ecb") == "not_allowed"
    consens.sent(computer, run="r-3", status=409)
    consens.sent(computer, run="r-4", saved=True)
    consens.sent(computer, run="r-5", recover_only=True)
    for run in ("r-3", "r-4", "r-5"):
        assert consens.code(computer, run=run, words="ecb") == "not_allowed"
    assert consens.ask(computer, token="cns_dev_nobody", words="ecb").status_code in {401, 503}
    assert consens.ask(computer, words="ecb", uid=UID).status_code == 422
    # Whose chats they are follows from the token.
    consens.sent(stranger, who=OTHER)
    assert consens.ask(stranger, words="ecb").json()["chats"] == []
    assert consens.code(stranger, chat_id=consens.old) == "not_found"


@pytest.mark.parametrize(("fields", "outcome"), [
    ({"project": {"access": "own"}}, "found"),
    ({"project": {"access": "folder", "id": "a" * 12}}, "found"),
    ({"project": {"access": "all"}}, "found"),
    # As the page sends it in a temporary chat, a side question and to a program that does not know how.
    ({"consens_chats": False}, "not_allowed"),
    ({"consens_chats": "true"}, "not_allowed"),
    ({"models": [{"model_id": PLAN}, {"model_id": "plan:chatgpt:gpt"}]}, "not_allowed"),
])
def test_what_the_message_says_decides(server, consens, fields, outcome):  # noqa: F811
    computer = consens.computer()
    assert consens.sent(computer, **fields).status_code == 200
    assert consens.code(computer, words="ecb") == outcome


def test_a_program_that_does_not_know_it_is_not_said_to(server, consens):  # noqa: F811
    computer = server.connected()
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert "consens_chats" not in device
    consens.sent(computer)
    assert consens.code(computer, words="ecb") == "not_allowed"


@pytest.mark.parametrize(("fields", "outcome"), [({"temporary": True}, "not_found"), ({"google_data": True}, "google_data"),
                                                 ({"status": "deleting"}, "not_found")])
def test_what_keeps_to_itself_stays_there(server, consens, fields, outcome):  # noqa: F811
    hidden = chat(consens.store, 700, ("Secret plan", "zebra"), uid=UID, **fields)
    computer = consens.computer()
    consens.sent(computer)
    assert consens.ask(computer, words="zebra").json()["chats"] == []
    assert consens.code(computer, chat_id=hidden) == outcome
    assert consens.code(computer, chat_id="../x") == "not_found"


def test_the_end_of_the_answer_ends_it_and_time_does(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    computer.send(t="helper_over", run="r-1")
    until(lambda: consens.code(computer, words="ecb") == "not_allowed")
    consens.sent(computer)
    assert consens.code(computer, words="ecb") == "not_allowed"
    consens.sent(computer, run="r-2")
    consens.clock.now += connect_allowance.ALLOWED_SECONDS + 1
    assert consens.code(computer, run="r-2", words="ecb") == "not_allowed"
    consens.sent(computer, run="r-3")
    server.hub.on_drop(UID, computer.id)
    assert consens.code(computer, run="r-3", words="ecb") == "not_allowed"
    # One that ends while the chats are read gets nothing any more.
    consens.sent(computer, run="r-4")
    read = service.account_chats.read

    def ends_meanwhile(*args, **options):
        consens.chats.withdraw(UID, computer.id, "r-4", over=True)
        return read(*args, **options)
    monkeypatch.setattr(service.account_chats, "read", ends_meanwhile)
    assert consens.ask(computer, run="r-4", chat_id=consens.old).json() == {"status": "refused", "code": "not_allowed"}


def test_one_answer_asks_only_so_often(server, consens, monkeypatch):  # noqa: F811
    monkeypatch.setattr(service, "MOST_CALLS", 2)
    computer = consens.computer()
    consens.sent(computer)
    assert [consens.code(computer, chat_id=consens.old) for _ in range(3)] == ["read", "read", "limit"]


def test_what_goes_wrong_is_said_by_its_code_and_no_word_of_it_is_logged(server, consens, monkeypatch, caplog):  # noqa: F811
    caplog.set_level(logging.INFO)
    computer = consens.computer()
    consens.sent(computer)
    assert consens.code(computer, words="ecb percent") == "found" and consens.code(computer, chat_id=consens.old) == "read"
    assert consens.code(computer, since="last May") == "invalid_day"

    def broken(*_, **__):
        raise RuntimeError("ecb percent " + FORECAST)
    monkeypatch.setattr(service.account_chats, "find", broken)
    assert consens.code(computer, words="ecb percent") == "unavailable"
    # The number of the computer is random hex and can spell "ecb".
    said = "\n".join(record.getMessage() for record in caplog.records).replace(computer.id, "")
    assert "search=found" in said and "read=read" in said and "search=unavailable" in said
    for secret in ("ecb", "percent", "Rates", consens.old, UID):
        assert secret not in said.replace("percent-", "")
