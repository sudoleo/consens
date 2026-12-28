"""The memory, changed from a chat on the user's computer (docs/connect.md
"Gedächtnis"): only where the message of the account allowed it, by the rules
of the agent's own update_memory, and never twice."""
import logging
import threading
from types import SimpleNamespace

import pytest

from test_connect_line import MARKER, OTHER, UID, headers, message, server, until  # noqa: F401 - pytest finds the server here
from app.api.routers import connect as router_module, connect_memory as memory_router
from app.services import agent_memory, connect_allowance, connect_memory as service, user_memory
from app.services.agent_memory import FirestoreAgentMemoryRepository

PLAN = "plan:claude:opus"


def add(text="Rides a tram.", group="role"):
    return {"op": "add", "text": text, "group": group}


@pytest.fixture
def consens(server, monkeypatch):  # noqa: F811
    clock = SimpleNamespace(now=1000.0)
    memory = service.ConnectMemory(clock=lambda: clock.now)
    server.hub.on_drop = memory.drop
    monkeypatch.setattr(router_module, "connect_memory", memory)
    monkeypatch.setattr(memory_router, "connect_memory", memory)
    server.app.include_router(memory_router.router)
    repository = FirestoreAgentMemoryRepository(server.db)

    def switches(uid=UID, **fields):
        server.db.collection("users").document(uid).collection("memory").document("profile").set(
            {**user_memory.empty_profile(), "auto_memory": True, "revision": 3, **fields})

    def computer(**options):
        return server.connected(hello={"consens_memory": True}, **options)

    def sent(computer, run="r-1", *, status=200, saved=False, who=UID, **fields):
        waiting = server.ask(computer, "POST", "agent", who=who, json=message(client_request_id=run, **{"consens_memory": True, **fields}))
        request, _ = computer.request()
        computer.answer(request, {"ok": 1}, status=status, type="application/json" if saved or status != 200 else "text/event-stream")
        return waiting.result(5)

    def change(computer, *changes, number=1, run="r-1", token=None, **more):
        return server.client.post("/connect/memory", headers={"Authorization": f"Bearer {token or computer.token}"},
                                  json={"id": f"{number:032x}", "run": run, "changes": list(changes), **more})

    def code(computer, *changes, **options):
        said = change(computer, *changes, **options).json()
        return said.get("code") or said["status"]

    switches()
    switches(OTHER)
    return SimpleNamespace(memory=memory, clock=clock, repository=repository, switches=switches, computer=computer, sent=sent, change=change, code=code,
                           texts=lambda uid=UID: [item["text"] for item in repository.get(uid)[0]])


def test_a_change_is_saved_like_the_agents_own_and_can_be_undone(server, consens):  # noqa: F811
    computer = consens.computer()
    assert computer.welcome["consens_memory"] is True
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert device["consens_memory"] is True
    assert consens.sent(computer).status_code == 200
    response = consens.change(computer, add())
    said = response.json()
    [change] = said["changes"]
    assert (said["status"], said["revision"], change["op"], change["text"], change["group"]) == ("applied", 1, "add", "Rides a tram.", "role")
    assert said["result"] == {"status": "applied", "memory_count": 1, "changes": [{"op": "add", "id": change["item_id"], "text": "Rides a tram.", "group": "role"}]}
    assert response.headers["cache-control"] == "private, no-store"
    [logged] = consens.repository.list_changes(UID)
    assert (logged["id"], logged["source"], logged["undoable"]) == (change["change_id"], "agent", True)
    consens.change(computer, {"op": "update", "id": change["item_id"], "text": "Rides a bike."}, number=2)
    assert consens.texts() == ["Rides a bike."]
    consens.change(computer, {"op": "delete", "id": change["item_id"]}, number=3)
    assert consens.texts() == []
    consens.repository.undo(UID, consens.repository.list_changes(UID)[0]["id"])
    assert consens.texts() == ["Rides a bike."]


def test_the_same_call_changes_nothing_a_second_time(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    first = consens.change(computer, add()).json()
    assert consens.change(computer, add()).json() == first
    # Taken back meanwhile it stays taken back.
    consens.repository.undo(UID, first["change_id"])
    assert consens.change(computer, add()).json()["change_id"] == first["change_id"]
    assert consens.texts() == []
    # A server that began anew knows no message any more, but still the change.
    again = consens.change(computer, add("Eats no meat."), number=2).json()
    consens.memory.drop(UID)
    assert consens.change(computer, add("Eats no meat."), number=2).json() == again
    assert consens.code(computer, add("Something new."), number=3) == "not_allowed"
    assert consens.texts() == ["Eats no meat."]


def test_two_at_the_same_moment_are_one(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    said = []
    threads = [threading.Thread(target=lambda: said.append(consens.change(computer, add()).json())) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len({one["change_id"] for one in said}) == 1 and consens.texts() == ["Rides a tram."]
    assert len(consens.repository.list_changes(UID)) == 1


@pytest.mark.parametrize("switches", [{"auto_memory": False}, {"enabled": False}])
def test_nothing_is_saved_while_it_is_switched_off(server, consens, switches):  # noqa: F811
    computer = consens.computer()
    consens.switches(**switches)
    consens.sent(computer)
    assert consens.code(computer, add()) == "auto_memory_off"
    assert consens.texts() == []


def test_only_a_message_of_the_account_lets_its_computer_change_something(server, consens):  # noqa: F811
    computer, other, stranger = consens.computer(), consens.computer(), consens.computer(uid=OTHER)
    assert consens.code(computer, add()) == "not_allowed"
    consens.sent(computer)
    for one, run in ((other, "r-1"), (stranger, "r-1"), (computer, "r-2")):
        assert consens.code(one, add(), run=run) == "not_allowed"
    # One the computer refused, one it had answered before, and one that only asks for a lost answer.
    consens.sent(computer, run="r-3", status=409)
    consens.sent(computer, run="r-4", saved=True)
    consens.sent(computer, run="r-5", recover_only=True)
    for run in ("r-3", "r-4", "r-5"):
        assert consens.code(computer, add(), run=run) == "not_allowed"
    assert consens.change(computer, add(), token="cns_dev_nobody").status_code in {401, 503}
    assert consens.change(computer, add(), uid=OTHER).status_code == 422
    assert consens.texts() == consens.texts(OTHER) == []
    # Whose memory it is follows from the token.
    consens.sent(stranger, who=OTHER)
    assert consens.code(stranger, add()) == "applied"
    assert (consens.texts(), consens.texts(OTHER)) == ([], ["Rides a tram."])


@pytest.mark.parametrize(("fields", "outcome"), [
    ({"project": {"access": "own"}}, "applied"),
    ({"project": {"access": "folder", "id": "a" * 12}}, "not_allowed"),
    ({"project": {"access": "all"}}, "not_allowed"),
    ({"project": "own"}, "not_allowed"),
    # As the page sends it in a temporary chat, a side question and to a program that does not know how.
    ({"consens_memory": False}, "not_allowed"),
    ({"consens_memory": "true"}, "not_allowed"),
    ({"models": [{"model_id": PLAN}, {"model_id": "plan:chatgpt:gpt"}]}, "not_allowed"),
])
def test_what_the_message_says_decides(server, consens, fields, outcome):  # noqa: F811
    computer = consens.computer()
    assert consens.sent(computer, **fields).status_code == 200
    assert consens.code(computer, add()) == outcome


def test_the_end_of_the_answer_ends_it_and_time_does(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    computer.send(t="helper_over", run="r-1")
    until(lambda: consens.code(computer, {"op": "add", "text": ""}) == "not_allowed")
    # The same message once more allows nothing either.
    consens.sent(computer)
    assert consens.code(computer, add()) == "not_allowed"
    consens.sent(computer, run="r-2")
    consens.clock.now += connect_allowance.ALLOWED_SECONDS + 1
    assert consens.code(computer, add(), run="r-2") == "not_allowed"
    consens.sent(computer, run="r-3")
    server.hub.on_drop(UID, computer.id)
    assert consens.code(computer, add(), run="r-3") == "not_allowed"
    assert consens.texts() == []


def test_an_answer_that_ends_while_it_is_written_changes_nothing(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    normalize = agent_memory.normalize_change

    def ends_meanwhile(change, *, origin):
        consens.memory.withdraw(UID, computer.id, "r-1", over=True)
        return normalize(change, origin=origin)

    monkeypatch.setattr(agent_memory, "normalize_change", ends_meanwhile)
    assert consens.code(computer, add()) == "turn_finished"
    assert consens.texts() == []


def test_secrets_a_full_memory_and_wrong_forms_are_refused_as_for_the_agent(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    assert consens.code(computer, add("My password: hunter22")) == "sensitive_secret"
    assert consens.code(computer, add("x" * 301)) == "text_too_long"
    assert consens.code(computer, {"op": "delete", "id": "m123456"}) == "not_found"
    assert consens.code(computer, {"op": "remember", "text": "a"}) == "invalid_op"
    assert consens.code(computer) == consens.code(computer, "add this") == "invalid_arguments"
    assert consens.code(computer, *[add(f"Fact {n}") for n in range(6)]) == "too_many_changes"
    # All or nothing, and the model reads which one it was.
    said = consens.change(computer, add("Good."), add("PIN: 12345")).json()
    assert said["message"].startswith("Change 2: ") and said["message"].endswith("Nothing was saved.")
    assert consens.texts() == []
    consens.repository.apply(UID, [{"op": "add", "id": "", "text": f"Fact {n}", "group": None} for n in range(100)], origin="user")
    assert consens.code(computer, add("One more.")) == "memory_full"


def test_one_message_changes_at_most_twelve(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.sent(computer)
    for number in range(3):
        # A repetition does not count.
        for _ in range(2):
            assert consens.code(computer, *[add(f"Fact {number}{n}") for n in range(4)], number=number + 1) == "applied"
    assert consens.code(computer, add("One more."), number=9) == "turn_limit"
    assert len(consens.texts()) == agent_memory.MAX_CHANGES_PER_TURN
    consens.sent(computer, run="r-2")
    assert consens.code(computer, add("One more."), number=9, run="r-2") == "applied"


def test_many_messages_never_fill_the_server(consens):
    for number in range(connect_allowance.MOST_ALLOWANCES + 5):
        consens.memory.allow(UID, "one", f"r-{number}")
        if number == 7:
            consens.memory.withdraw(UID, "one", "r-7", over=True)
    kept = {run for _, _, run in consens.memory._allowed}
    # The one that was over went first, then the oldest.
    assert len(kept) == connect_allowance.MOST_ALLOWANCES and not kept & {"r-7", "r-0", "r-3"} and "r-4" in kept


def test_the_profile_says_how_only_to_a_program_that_can_and_only_when_it_is_on(server, consens):  # noqa: F811
    computer, old = consens.computer(), server.connected()
    consens.repository.apply(UID, [{"op": "add", "id": "", "text": "Rides a tram.", "group": "role"}], origin="user")
    [item] = consens.repository.get(UID)[0]

    def profile(one):
        return server.client.get("/connect/profile", headers={"Authorization": f"Bearer {one.token}"}).json()

    said = profile(computer)
    assert item["id"] in said["memory"] and said["memory_version"] == [1, 3]
    assert "update_memory" in said["memory_update"]["prompt"] and "beside a call" not in said["memory_update"]["prompt"]
    assert said["memory_update"]["schema"]["properties"]["changes"]["maxItems"] == 5
    assert set(profile(old)) == {"language", "memory"} and item["id"] not in profile(old)["memory"]
    consens.switches(auto_memory=False, revision=4)
    said = profile(computer)
    assert "memory_update" not in said and said["memory_version"] == [1, 4] and "Rides a tram." in said["memory"]
    consens.switches(enabled=False)
    assert "memory_update" not in profile(computer) and profile(computer)["memory"] == ""


def test_a_memory_that_cannot_be_read_is_not_an_empty_one(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    monkeypatch.setattr(router_module, "memory_repository", SimpleNamespace(snapshot=lambda uid, **_: agent_memory.MemorySnapshot()))
    assert server.client.get("/connect/profile", headers={"Authorization": f"Bearer {computer.token}"}).status_code == 503


def test_every_change_of_the_memory_is_news_to_the_accounts_computers(server, consens):  # noqa: F811
    computer, old, stranger = consens.computer(), server.connected(), consens.computer(uid=OTHER)
    consens.sent(computer)

    def told():
        assert computer.next("memory") == {"t": "memory"}

    change = consens.change(computer, add()).json()["change_id"]
    told()
    consens.repository.undo(UID, change)
    told()
    consens.repository.clear(UID)
    told()
    user_memory.FirestoreUserMemoryRepository(server.db).save(UID, {**user_memory.empty_profile(), "enabled": False})
    told()
    server.hub.tell(UID, old.id, {"t": "refresh"})
    assert old.next()["t"] == "refresh"
    server.hub.tell(OTHER, stranger.id, {"t": "refresh"})
    assert stranger.next()["t"] == "refresh"


def test_logs_say_what_became_of_it_and_nothing_of_a_memory(server, consens, caplog):  # noqa: F811
    caplog.set_level(logging.DEBUG)
    computer = consens.computer()
    consens.sent(computer)
    consens.change(computer, add(MARKER))
    consens.change(computer, add(f"password: {MARKER}"), number=2)
    assert f"device={computer.id} outcome=applied" in caplog.text and "outcome=sensitive_secret" in caplog.text
    assert MARKER not in caplog.text


def test_a_program_that_does_not_know_how_gets_nothing(server, consens):  # noqa: F811
    old = server.connected()
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert "consens_memory" not in device
    consens.sent(old)
    assert consens.code(old, add()) == "not_allowed"
