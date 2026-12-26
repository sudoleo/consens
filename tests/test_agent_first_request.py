"""From Send to the agent's first model request.

Prod 2026-11-01: a casual question ("wo ist Zach Bryan aufgewachsen?") had
its answer after 9 s, of which the model took 6. Before its request left, the
server had made about 25 Firestore round trips one after another (the turn
read twice, the chat four times, the memory, the bookmark, the history with
every earlier answer's activity, the files, the claim, the allowance for the
browser) and copied OpenRouter's whole model catalog (about 550 models) some
45 times: 2-3 s before a model saw the question, on every message.

These tests count what lies on that path, not the wall clock: a change that
puts a read, a transaction or a catalog copy back between Send and the first
request fails here, with the place that added it.
"""
import collections
import copy
import secrets
import threading
import traceback

import pytest

import test_chat_history as fakes
from app.api.routers import agent as agent_routes
from app.services import agent_budget_config
from app.services.llm import agent_client
from app.services.llm.agent_client import AgentCompletion
from test_agent_runs import AUTH, api, receipt, store  # noqa: F401

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")

# The turn's creation (one batched read, the commit) and the first step's
# claim (one batched read, the commit). Everything else is read beside them
# (run_agent's _turn_reads) or after the request left (the allowance).
ROUND_TRIPS_BEFORE_THE_REQUEST = 4
COMPARISON_MODELS = {"anthropic": "claude-haiku-4-5", "openai": "gpt-6-luna"}


class Trips:
    """Every round trip of the fake database: thread and the app's call site."""

    def __init__(self):
        self.rows, self.nested = [], threading.local()
        self.first_request = None

    def wrap(self, owner, name):
        original = getattr(owner, name)
        trips = self

        def counted(this, *args, **kwargs):
            # A transaction's commit applies its writes through the
            # documents: one round trip, not one per write.
            if getattr(trips.nested, "on", False):
                return original(this, *args, **kwargs)
            trips.nested.on = True
            try:
                if trips.first_request is None:
                    frames = [f for f in traceback.extract_stack()[:-1] if "app" in f.filename.replace("\\", "/").split("/")]
                    site = " < ".join(f"{f.name}:{f.lineno}" for f in reversed(frames[-3:]))
                    trips.rows.append((threading.current_thread().name, f"{name} {site}"))
                return original(this, *args, **kwargs)
            finally:
                trips.nested.on = False
        return counted

    def on_path(self):
        """The request's own threads: the route's and the run's. The reads
        beside them (agent-turn-read) and the reviewers' do not hold it up."""
        return [site for thread, site in self.rows
                if not thread.startswith(("agent-turn-read", "agent-review", "agent-work-log", "agent-allowance"))]


@pytest.fixture
def trips(monkeypatch):
    found = Trips()
    for owner, names in ((fakes.FakeDocumentRef, ("get", "set", "update", "delete")),
                         (fakes.FakeTransaction, ("get", "get_all", "commit")),
                         (fakes.FakeQuery, ("stream",)), (fakes.FakeCollectionRef, ("stream",)),
                         (fakes.FakeChatDatabase, ("get_all",)), (fakes.FakeAggregation, ("get",))):
        for name in names:
            monkeypatch.setattr(owner, name, found.wrap(owner, name))
    # Allowance enough for the first step's full search: an admission that
    # has to shrink its reservation claims again, by design.
    for tier in ("pro", "admin"):
        monkeypatch.setitem(agent_budget_config.DEFAULT_TIER_LIMITS, tier, 50_000_000)
    return found


def send(api, trips, monkeypatch, question, request_id, chat_id=None):  # noqa: F811
    client, _, calls = api
    original = AgentCompletion.stream

    def stream(self, **kwargs):
        if self.step_id == "completion:0" and trips.first_request is None:
            trips.first_request = len(trips.rows)
        yield from original(self, **kwargs)
    monkeypatch.setattr(AgentCompletion, "stream", stream)
    chat_id = chat_id or client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    trips.rows.clear()
    trips.first_request = None
    response = client.post("/agent", json={"chat_id": chat_id, "question": question, "client_request_id": request_id,
                                           "bookmark_id": "agent_test", "comparison_models": COMPARISON_MODELS},
                           headers=AUTH)
    assert response.status_code == 200 and "event: final" in response.text, response.text
    assert trips.first_request is not None
    return chat_id


def test_a_message_reaches_its_model_after_four_round_trips(api, trips, monkeypatch):  # noqa: F811
    chat_id = send(api, trips, monkeypatch, "Hi", "first")
    # The second message of a chat: its history is read beside the turn too.
    send(api, trips, monkeypatch, "Wer hat gestern gewonnen?", "second", chat_id)
    path = trips.on_path()
    assert len(path) <= ROUND_TRIPS_BEFORE_THE_REQUEST, "\n".join(path)
    # The chat's earlier messages came with the reads beside the turn, as
    # the fields the conversation needs (AgentRunStore.history_page).
    beside = [site for thread, site in trips.rows if thread.startswith("agent-turn-read")]
    assert sum("history_page" in site for site in beside) == 1, beside


def test_the_history_read_ahead_is_read_again_when_a_turn_changed_in_between(store):  # noqa: F811
    from test_agent_runs import pending
    chat_id, first = pending(store, request_id="one")
    page = store.history_page("agent-user", chat_id, checked=True)
    # The first turn finished after the page was read and before the next
    # turn was created: the page shows it pending.
    store._turn_ref("agent-user", chat_id, first["id"]).update({"status": "completed", "assistant_response": "Done"})
    store._chat_ref("agent-user", chat_id).update({"agent_lock_until": None})
    _, second = pending(store, chat_id=chat_id, request_id="two", question="Question two")
    assert not store.history_current(page, second)
    messages = store.messages("agent-user", chat_id, second, first_page=page)
    assert [m["role"] for m in messages] == ["system", "user", "assistant", "user"]
    assert messages[2]["content"] == "Done"


def test_a_run_builds_the_model_catalog_once(api, trips, monkeypatch):  # noqa: F811
    built = collections.Counter()
    real = agent_client.agent_models

    def counted(**kwargs):
        if trips.first_request is None:
            built[threading.current_thread().name.split("_")[0]] += 1
        return real(**kwargs)
    monkeypatch.setattr(agent_client, "agent_models", counted)
    send(api, trips, monkeypatch, "Hi", "catalog")
    # The route resolves the chat model and the reviewers' models; the loop
    # builds none (a helper's "fast" model resolves only when one is asked for).
    assert sum(built.values()) <= 1 + len(COMPARISON_MODELS), built


def test_a_chat_that_gained_google_data_after_the_first_read_keeps_its_rules(api, monkeypatch):  # noqa: F811
    """The route reads the chat before the turn exists. A
    turn in another tab may import mail in between and end; the turn's
    creation sees the chat as it is, and its rules hold for this message."""
    from app.services.chat_store import ChatStore
    client, store, calls = api
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    sweep = ChatStore.sweep_abandoned_turns

    def mail_arrives(self, uid, chat):
        sweep(self, uid, chat)
        self._chat_ref(uid, chat).update({"google_data": True})
    monkeypatch.setattr(ChatStore, "sweep_abandoned_turns", mail_arrives)
    response = client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "mail",
                                           "bookmark_id": "agent_test", "comparison_models": COMPARISON_MODELS},
                           headers=AUTH)
    assert response.status_code == 422 and "consent" in response.text
    assert not calls
    turns = store.list_turns("agent-user", chat_id)["turns"]
    assert [turn["status"] for turn in turns] == ["failed"]


def test_a_refused_message_sweeps_nothing(api, monkeypatch):  # noqa: F811
    """The sweep of abandoned turns may fail a turn, so it
    runs only for a message that passed the route's checks."""
    from app.api.routers import agent as route
    from app.services.chat_store import ChatStore
    client, store, calls = api
    monkeypatch.setattr(route, "is_user_pro", lambda uid: False)
    swept = threading.Event()
    monkeypatch.setattr(ChatStore, "sweep_abandoned_turns", lambda self, uid, chat: swept.set())
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    premium = next(iter(sorted(route.cfg.PREMIUM_MODELS)))
    response = client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "premium",
                                           "bookmark_id": "agent_test", "model_id": premium}, headers=AUTH)
    assert response.status_code in {403, 422} and not calls
    # The reads beside the route run on their own threads: give a sweep
    # among them the time to show.
    assert not swept.wait(.5)


def opening(client, request="run_1"):
    assert client.get("/agent/models", headers=AUTH).json()["new_chat"] is True
    return {"chat_id": secrets.token_hex(16), "client_request_id": request, "question": "Hello", "bookmark_id": "first_chat",
            "new_chat": {"title": "My title"}, "comparison_models": COMPARISON_MODELS}


@pytest.mark.parametrize("warm", [False, True])
def test_the_first_message_creates_its_chat_in_the_turn_transaction(api, trips, monkeypatch, warm):  # noqa: F811
    client, db_store, calls = api
    if warm:
        db_store.create_chat("agent-user", execution_mode="agent")
    else:
        # A chat from before counters were introduced must still count.
        db_store._chat_ref("agent-user", "e" * 32).set({"status": "active"})
    body = opening(client)
    original = AgentCompletion.stream

    def stream(self, **kwargs):
        if self.step_id == "completion:0":
            trips.first_request = len(trips.rows)
        yield from original(self, **kwargs)

    monkeypatch.setattr(AgentCompletion, "stream", stream)
    trips.rows.clear()
    response = client.post("/agent", json=body, headers=AUTH)
    assert response.status_code == 200 and "event: final" in response.text, response.text
    assert trips.first_request is not None
    # Without a counter also look for it and count the chats once.
    assert len(trips.on_path()) <= ROUND_TRIPS_BEFORE_THE_REQUEST + (0 if warm else 2), trips.on_path()
    assert not any(any(job in site for job in ("history_page", "purge_abandoned_turns", " list:"))
                   for thread, site in trips.rows if thread.startswith("agent-turn-read")), trips.rows
    assert db_store.get_chat("agent-user", body["chat_id"])["title"] == "My title"
    assert client.post("/agent", json=body, headers=AUTH).status_code == 200
    assert len(calls) == 1
    assert db_store._chat_counter_ref("agent-user").get().to_dict()["active_count"] == 2


def test_recovery_and_a_late_post_cannot_create_a_chat(api):  # noqa: F811
    client, db_store, calls = api
    body = opening(client)
    chat = body["chat_id"]
    assert client.post("/agent", json={**body, "recover_only": True}, headers=AUTH).status_code == 404
    assert not db_store.db.chats("agent-user") and not calls
    assert client.post("/agent", json=body, headers=AUTH).status_code == 200
    db_store.delete_chat("agent-user", chat)
    assert client.post("/agent", json=body, headers=AUTH).status_code == 404
    assert not db_store.db.chats("agent-user") and len(calls) == 1


def test_first_message_respects_the_chat_limit(api, monkeypatch):  # noqa: F811
    from app.services import chat_store
    client, db_store, calls = api
    monkeypatch.setattr(chat_store, "MAX_CHATS_PER_OWNER", 0)
    response = client.post("/agent", json=opening(client), headers=AUTH)
    assert response.status_code == 403 and "chat_limit_reached" in response.text
    assert not db_store.db.chats("agent-user") and not calls


def test_the_counter_keeps_the_ids_of_the_newest_opened_chats(api):  # noqa: F811
    client, db_store, calls = api
    body, counter = opening(client), db_store._chat_counter_ref("agent-user")
    earlier = [body["chat_id"], *(f"{number:032x}" for number in range(63))]
    counter.set({"active_count": 0, "opened_chats": earlier})
    assert client.post("/agent", json=body, headers=AUTH).status_code == 404
    assert not db_store.db.chats("agent-user") and not calls
    assert counter.get().to_dict()["opened_chats"] == earlier
    other = opening(client)
    assert client.post("/agent", json=other, headers=AUTH).status_code == 200
    assert counter.get().to_dict()["opened_chats"] == [*earlier[1:], other["chat_id"]]


@pytest.mark.parametrize("raced", [False, True])
def test_a_first_message_never_joins_a_chat_the_account_has(api, monkeypatch, raced):  # noqa: F811
    client, db_store, calls = api
    body = opening(client)
    assert client.post("/agent", json=body, headers=AUTH).status_code == 200
    before = copy.deepcopy(db_store.db.documents)
    if raced:
        # Its read of the chat came before the other message's commit.
        monkeypatch.setattr(agent_routes.AgentRunStore, "chat_and_turn", lambda *_args: ({}, None))
    second = {**body, "client_request_id": "run_2", "bookmark_id": "second_chat"}
    assert client.post("/agent", json=second, headers=AUTH).status_code == 409
    assert db_store.db.chats("agent-user") == {body["chat_id"]: before[("users", "agent-user", "chats", body["chat_id"])]}
    assert len(db_store.db.turns("agent-user", body["chat_id"])) == 1 and len(calls) == 1


def test_the_id_of_another_accounts_chat_is_like_any_other(api):  # noqa: F811
    client, db_store, calls = api
    body, other = opening(client), {"Authorization": "Bearer other"}
    assert client.post("/agent", json=body, headers=other).status_code == 200
    theirs = {path: copy.deepcopy(data) for path, data in db_store.db.documents.items() if "agent-user" not in path}
    answer = client.post("/agent", json=body, headers=AUTH)
    assert answer.status_code == 200 and "event: final" in answer.text and len(calls) == 2
    assert list(db_store.db.chats("agent-user")) == [body["chat_id"]]
    db_store.delete_chat("agent-user", body["chat_id"])
    assert {path: db_store.db.documents.get(path) for path in theirs} == theirs


def test_the_new_chat_uses_only_the_accounts_mcp_selection(api, monkeypatch):  # noqa: F811
    from app.services import mcp_connections
    monkeypatch.setattr(mcp_connections, "configured", lambda: True)
    monkeypatch.setattr(mcp_connections.Connections, "index", lambda self: {})
    client, db_store, _ = api
    body = opening(client)
    body["new_chat"]["mcp_servers"] = ["a" * 32, "b" * 32]
    counter = db_store._chat_counter_ref("agent-user")
    counter.set({"active_count": 0, "mcp_choices": {"a" * 32: False}})
    assert client.post("/agent", json=body, headers=AUTH).status_code == 200
    assert db_store.db.chats("agent-user")[body["chat_id"]]["mcp_servers"] == ["a" * 32]


def test_a_failed_first_turn_leaves_neither_a_chat_nor_a_used_request(api):  # noqa: F811
    client, db_store, calls = api
    body = opening(client)
    db_store.create_chat("agent-user", execution_mode="agent")
    db_store.db.fail_transaction_after_staged_writes = 2
    response = client.post("/agent", json=body, headers=AUTH)
    assert response.status_code == 500 and not calls
    assert body["chat_id"] not in db_store.db.chats("agent-user")
    assert not db_store.db.turns("agent-user", body["chat_id"])
    db_store.db.fail_transaction_after_staged_writes = None
    assert client.post("/agent", json=body, headers=AUTH).status_code == 200
    assert len(calls) == 1


def test_concurrent_chat_creation_takes_precedence_over_the_initial_count(api, monkeypatch):  # noqa: F811
    from app.services import chat_store
    client, db_store, _ = api
    counter = db_store._chat_counter_ref("agent-user")

    def count(store, uid):
        counter.set({"active_count": 8})
        return 7

    monkeypatch.setattr(chat_store.ChatStore, "_chat_count", count)
    assert client.post("/agent", json=opening(client), headers=AUTH).status_code == 200
    assert counter.get().to_dict()["active_count"] == 9


def test_the_same_first_message_twice_at_once_follows_the_one_that_runs(api, monkeypatch):  # noqa: F811
    # Its line broke before the server's first word, and the browser sent it
    # again while the first one was still being prepared.
    from app.services.chat_store import ChatStore
    client, db_store, calls = api
    body, both = opening(client), threading.Barrier(2, timeout=5)
    create, answers = ChatStore.create_turn, []

    def together(self, *args, **kwargs):
        both.wait()
        return create(self, *args, **kwargs)
    monkeypatch.setattr(ChatStore, "create_turn", together)
    senders = [threading.Thread(target=lambda: answers.append(client.post("/agent", json=body, headers=AUTH)))
               for _ in range(2)]
    for sender in senders:
        sender.start()
    for sender in senders:
        sender.join(30)
    ran, again = sorted(answers, key=lambda answer: answer.status_code)
    assert ran.status_code == 200 and "event: final" in ran.text
    assert again.status_code == 409 and again.json()["recovery_state"] == "running", again.text
    assert len(calls) == 1 and list(db_store.db.chats("agent-user")) == [body["chat_id"]]
    assert db_store._chat_counter_ref("agent-user").get().to_dict()["active_count"] == 1
