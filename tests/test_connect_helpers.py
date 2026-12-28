"""consens' models as helpers of an agent on the user's computer
(docs/connect.md): only what the user named in this message, paid by the day's
allowance, over a line that may break, and without a trace of its content. No
model is called here: AgentCompletion.stream is a stand-in."""
import json
import logging
import threading
import time
from types import SimpleNamespace

from fastapi.exceptions import HTTPException
import pytest

from test_connect_line import CHAT, MARKER, OTHER, UID, Computer, headers, message, server, until  # noqa: F401 - pytest finds the server here
from usage_test_support import make_usage_repository
from app.api.routers import chat, connect as router_module
from app.core import config as cfg, security
from app.services import connect_access, connect_helpers as service, connect_review
from app.services.agent_background import AgentBackgroundRuns
from app.services.agent_runtime import AgentCapacity
from app.services.llm.agent_client import AgentCompletion

GEMINI, QWEN = cfg.PROVIDERS["gemini"].base_model, cfg.PROVIDERS["qwen"].base_model
ANSWER = "Beide Quellen stimmen."
COST = 5_000_000


class Models:
    """What the models say: a text, an error, or first a wait for ``gate``."""

    def __init__(self):
        self.says, self.asked, self.gate, self.finish = ANSWER, [], threading.Event(), "stop"
        self.gate.set()

    def stream(self, completion, *, model, messages, api_key, tools, native_searches):
        self.asked.append(SimpleNamespace(model=model, messages=messages, tools=tools, searches=native_searches, key=api_key))
        completion.usage = {"input_tokens": 10, "output_tokens": 10, "estimated_cost_nano_usd": COST, "complete": True, "cost_complete": True}
        yield {"type": "activity", "kind": "reasoning", "id": "a:reasoning", "text": "Ich lese beide Quellen."}
        while not self.gate.wait(0.01):
            yield {"type": "activity", "kind": "status"}
        if isinstance(self.says, Exception):
            raise self.says
        for word in self.says.split(" "):
            completion.text += ("" if not completion.text else " ") + word
            yield {"type": "delta", "text": word if completion.text == word else f" {word}"}
        completion.sources = [{"url": "https://example.org/a", "title": "A"}]
        completion.finish_reason = self.finish


@pytest.fixture
def consens(server, monkeypatch):  # noqa: F811
    (repository, db), models = make_usage_repository(), Models()
    clock, consent = SimpleNamespace(now=1000.0), {UID, OTHER}
    helpers = service.ConnectHelpers(tell=server.hub.tell, background=AgentBackgroundRuns(), capacity=AgentCapacity(2), clock=lambda: clock.now)

    def require_consent(uid):
        if uid not in consent:
            raise HTTPException(403, {"error": "x", "error_code": security.AI_CONSENT_REQUIRED})

    server.hub.on_drop = helpers.drop
    for name, value in {"connect_helpers": helpers, "require_ai_consent": require_consent, "resolve_developer_api_keys": lambda: {},
                        "openrouter_api_key": lambda keys: "key"}.items():
        monkeypatch.setattr(router_module, name, value)
    monkeypatch.setattr("app.api.routers.agent._premium_allowed", lambda uid: False)
    monkeypatch.setattr(chat, "run_usage_repository", repository)
    monkeypatch.setattr(chat, "ledger_tier", lambda uid, tier: tier)
    monkeypatch.setattr(service, "mock_llm_enabled", lambda: False)
    monkeypatch.setattr(service, "PACE_SECONDS", 0)
    monkeypatch.setattr(AgentCompletion, "stream", lambda self, **given: models.stream(self, **given))

    def computer(**options):
        return server.connected(hello={"consens_helpers": True}, **options)

    def named(computer, *ids, run="r-1", status=200, saved=False, **fields):
        """The user's message with these models, as far as the computer has it: it
        begins an answer, refuses the message or has a ``saved`` answer to it."""
        waiting = server.ask(computer, "POST", "agent", json=message(
            client_request_id=run, consens_models=[{"model_id": f"consens:{one}", "label": one} for one in ids], **fields))
        request, body = computer.request()
        computer.answer(request, {"ok": 1}, status=status, type="application/json" if saved or status != 200 else "text/event-stream")
        waiting.result(5)
        return json.loads(body)

    yield SimpleNamespace(models=models, helpers=helpers, consent=consent, clock=clock, db=db, computer=computer, named=named,
                          book=lambda: next((data for path, data in db.documents.items() if path[-1].startswith("agent_tokens_")), {}))
    models.gate.set()


def start(computer, number=1, *, run="r-1", model=GEMINI, task="Prüfe die Quellen.", **more):
    computer.send(t="helper_start", id=f"{number:032x}", run=run, model=model, task=task, **more)


def end(computer, number=1):
    """What the computer hears of one helper up to its end."""
    steps = []
    while (heard := computer.next())["t"] != "helper_end" or heard["id"] != f"{number:032x}":
        steps.append(heard)
    return heard, [one for one in steps if one["t"] == "helper_step" and one["id"] == f"{number:032x}"]


def again(server, computer):  # noqa: F811
    """The same computer on a new line."""
    back = Computer(server, computer.token, hello={"consens_helpers": True})
    back.id, back.token = computer.id, computer.token
    back.next("welcome")
    return back


def test_a_named_model_works_for_this_answer_and_the_day_pays_it_once(server, consens):  # noqa: F811
    computer = consens.computer()
    assert computer.welcome["consens_helpers"] is True
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert device["consens_helpers"] is True
    body = consens.named(computer, GEMINI)
    assert body["consens_models"] == [{"model_id": f"consens:{GEMINI}", "label": GEMINI}], "the message passes as it is"
    start(computer, timezone="Europe/Berlin")
    done, steps = end(computer)
    assert done == {"t": "helper_end", "id": f"{1:032x}", "text": ANSWER, "cut": False, "sources": [{"url": "https://example.org/a", "title": "A"}]}
    assert [one["text"] for step in steps for one in step.get("thoughts", [])] == ["Ich lese beide Quellen."]
    assert ANSWER.startswith("".join(step.get("text", "") for step in steps))
    [asked] = consens.models.asked
    system, user = asked.messages
    assert user == {"role": "user", "content": "Prüfe die Quellen."} and "Europe/Berlin" in system["content"]
    assert (asked.searches, [tool["type"] for tool in asked.tools], asked.key) == (3, ["openrouter:web_search"], "key")
    book, cost = consens.book(), connect_review.micro_eur(COST)
    assert (book["used"], book["pipeline_holds"]) == (cost, {})
    # Asked for again it is told again, not run again, until the computer says that it has it.
    start(computer, again=True)
    assert end(computer)[0] == done
    computer.send(t="helper_got", id=f"{1:032x}")
    start(computer, again=True)
    assert end(computer)[0]["code"] == "interrupted"
    assert len(consens.models.asked) == 1 and consens.book()["used"] == cost


def test_nothing_runs_that_the_user_did_not_name_in_this_message(server, consens):  # noqa: F811
    computer, other = consens.computer(), consens.computer()
    start(computer)
    assert end(computer)[0] == {"t": "helper_end", "id": f"{1:032x}", "code": "not_allowed"}
    consens.named(computer, GEMINI)
    start(computer, 2, model=QWEN)
    start(computer, 3, run="r-2")
    start(other, 4)
    assert [end(one, number)[0]["code"] for one, number in ((computer, 2), (computer, 3), (other, 4))] == ["not_allowed"] * 3
    for number in range(5, 10):
        start(computer, number)
        assert ("text" in end(computer, number)[0]) is (number < 9), "four of them, not one more"
    # The page sending its message again allows nothing more.
    consens.named(computer, GEMINI)
    start(computer, 10)
    assert end(computer, 10)[0]["code"] == "not_allowed"
    consens.named(computer, GEMINI, run="r-3")
    consens.clock.now += service.ALLOWED_SECONDS
    start(computer, 11, run="r-3")
    assert end(computer, 11)[0]["code"] == "not_allowed"
    consens.named(computer, GEMINI, run="r-4", status=409)
    start(computer, 12, run="r-4")
    assert end(computer, 12)[0]["code"] == "not_allowed", "this message began no answer"
    assert len(consens.models.asked) == 4


def test_what_has_to_be_true_before_the_message_goes_out(server, consens):  # noqa: F811
    computer = consens.computer()
    premium = next(model for model in cfg.PREMIUM_MODELS if model in cfg.PROVIDERS["gemini"].models)

    def refused(models, who=UID, **fields):
        return server.ask(computer, "POST", "agent", json=message(consens_models=models, **fields)).result(5)

    for wrong in ([{"model_id": "consens:gone"}], [{"model_id": 5}], [{}], ["x"], "x", {"a": 1}, [{"model_id": f"consens:{GEMINI}"}] * 5,
                  [{"model_id": "consens:../../x y"}], [{"model_id": "plan:claude:opus"}]):
        answer = refused(wrong)
        assert (answer.status_code, answer.json()["code"]) == (422, "helper_unavailable"), wrong
    assert refused([{"model_id": f"consens:{premium}"}]).status_code == 403
    assert refused([{"model_id": f"consens:{GEMINI}"}], client_request_id="../x").status_code == 422
    consens.consent.clear()
    assert refused([{"model_id": f"consens:{GEMINI}"}]).json()["error_code"] == security.AI_CONSENT_REQUIRED
    assert not consens.helpers._allowed and computer.messages.empty()


def test_a_program_without_the_ability_gets_the_message_and_no_allowance(server, consens):  # noqa: F811
    computer = server.connected()
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert "consens_helpers" not in device
    computer.next("refresh")
    consens.named(computer, GEMINI)
    assert not consens.helpers._allowed


def test_an_answer_that_is_over_allows_nothing_more(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    computer.send(t="helper_over", run="r-1")
    until(lambda: not any(one.models for one in consens.helpers._allowed.values()))
    for number, more in enumerate(({}, {"recover_only": True}), 1):
        consens.named(computer, GEMINI, **more)
        start(computer, number)
        assert end(computer, number)[0]["code"] == "not_allowed"
    # Nor does it after a new start of the server, which remembers nothing.
    consens.helpers._allowed.clear()
    consens.named(computer, GEMINI, recover_only=True)
    start(computer, 3)
    assert end(computer, 3)[0]["code"] == "not_allowed"
    assert not consens.models.asked


def test_a_message_that_had_its_answer_already_allows_nothing(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI, saved=True)
    start(computer)
    assert end(computer)[0]["code"] == "not_allowed"
    consens.named(computer, GEMINI)
    start(computer, 2)
    assert end(computer, 2)[0]["code"] == "not_allowed", "nor does the page sending it again"
    assert not consens.models.asked


def test_one_account_leaves_places_to_the_others(server, consens, monkeypatch):  # noqa: F811
    monkeypatch.setattr(consens.helpers, "_capacity", AgentCapacity(16))
    one, other = consens.computer(), consens.computer()
    consens.models.gate.clear()
    for computer, run in ((one, "r-1"), (other, "r-2")):
        consens.named(computer, GEMINI, run=run)
    for number in range(1, service.MOST_AT_ONCE + 1):
        start(*((one, number) if number <= 4 else (other, number)), run="r-1" if number <= 4 else "r-2")
    until(lambda: len(consens.models.asked) == service.MOST_AT_ONCE)
    start(other, 7, run="r-2")
    assert end(other, 7)[0]["code"] == "provider_busy", "over all computers of the account"
    consens.models.gate.set()
    until(lambda: all(helper.over for helper in consens.helpers._helpers.values()))
    start(other, 8, run="r-2")
    assert end(other, 8)[0]["text"] == ANSWER, "the refused one used nothing up"


def test_an_empty_allowance_and_a_full_house_ask_no_model(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    start(computer)
    end(computer)
    path = next(path for path in consens.db.documents if path[-1].startswith("agent_tokens_"))
    consens.db.documents[path] = {**consens.db.documents[path], "used": 10 ** 12}
    start(computer, 2)
    assert end(computer, 2)[0]["code"] == "allowance_reached"
    consens.db.documents[path] = {**consens.db.documents[path], "used": 0}
    consens.models.gate.clear()
    consens.named(computer, GEMINI, run="r-2")
    for number in (3, 4, 5):
        start(computer, number, run="r-2")
    assert end(computer, 5)[0]["code"] == "provider_busy", "two places, both taken"
    until(lambda: len(consens.models.asked) == 3)


def test_a_helper_that_cannot_begin_gives_its_place_on_the_day_back(server, consens, monkeypatch):  # noqa: F811
    held = []

    def broken(uid, key):
        held.append(consens.book()["pipeline_holds"])
        raise RuntimeError("store")
    monkeypatch.setattr(chat.run_usage_repository, "consume", broken)
    computer = consens.computer()
    consens.named(computer, GEMINI)
    start(computer)
    assert end(computer)[0]["code"] == "provider_busy"
    assert len(held) == 1 and held[0] and not consens.models.asked
    assert (consens.book().get("used", 0), consens.book()["pipeline_holds"]) == (0, {})


def test_a_lost_line_costs_neither_the_work_nor_a_second_call(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.gate.clear()
    start(computer)
    until(lambda: consens.models.asked)
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    consens.models.gate.set()
    until(lambda: next(iter(consens.helpers._helpers.values())).over)
    back = again(server, computer)
    back.send(t="helpers", ids=[f"{1:032x}"])
    start(back, again=True)
    assert end(back)[0]["text"] == ANSWER and len(consens.models.asked) == 1
    # A start that got lost with the line begins now.
    start(back, 2, again=True)
    assert end(back, 2)[0]["text"] == ANSWER and len(consens.models.asked) == 2


def test_whoever_comes_back_in_the_middle_gets_the_whole_text_so_far(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.gate.clear()
    start(computer)
    helper = until(lambda: next(iter(consens.helpers._helpers.values()), None))
    computer.next("helper_step")
    helper.text = "Schon da "
    start(computer, again=True)
    assert computer.next("helper_step") == {"t": "helper_step", "id": f"{1:032x}", "text": "Schon da ", "whole": True}


def test_after_a_restart_nothing_is_asked_a_second_time(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    start(computer)
    end(computer)
    paid = consens.book()["used"]
    monkeypatch.setattr(router_module, "connect_helpers", service.ConnectHelpers(
        tell=server.hub.tell, background=AgentBackgroundRuns(), capacity=AgentCapacity(2)))
    start(computer, again=True)
    assert end(computer)[0]["code"] == "interrupted"
    # Also where the page has sent its message again: the booking knows this helper.
    consens.named(computer, GEMINI)
    start(computer, again=True)
    assert end(computer)[0]["code"] == "interrupted"
    assert len(consens.models.asked) == 1 and consens.book()["used"] == paid


def test_stop_during_preparation_never_reaches_the_provider(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    preparing, release = threading.Event(), threading.Event()
    fitted = service.fitted

    def wait(*args):
        preparing.set()
        assert release.wait(5)
        return fitted(*args)

    monkeypatch.setattr(service, "fitted", wait)
    start(computer)
    assert preparing.wait(5)
    [helper] = consens.helpers._helpers.values()
    computer.send(t="helper_over", run="r-1", confirm=True)
    until(lambda: helper.cancellation.cancelled)
    # The line remains responsive, but this request cannot be confirmed until the helper leaves.
    computer.send(t="helper_over", run="other", confirm=True)
    assert computer.next() == {"t": "helper_closed", "run": "other"}
    release.set()
    heard = [computer.next()]
    while heard[-1]["t"] != "helper_end":
        heard.append(computer.next())
    closed = {"t": "helper_closed", "run": "r-1"}
    assert heard[-1]["code"] == "cancelled" and heard[:-1] in ([], [closed])
    computer.send(t="helper_got", id=helper.id)
    # The pass that confirmed "other" goes on to this request and may already find its helper gone.
    if closed not in heard:
        assert computer.next() == closed
    assert not consens.models.asked
    assert not consens.book().get("used") and not consens.book()["pipeline_holds"]


def test_repeated_cleanup_after_disconnect_is_scoped_to_the_old_request(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.gate.clear()
    start(computer)
    until(lambda: consens.models.asked)
    [old] = consens.helpers._helpers.values()
    computer.close()
    until(lambda: server.hub.get(UID, computer.id) is None)
    back = again(server, computer)
    back.send(t="helpers", ids=[])
    until(lambda: old.over)
    paid = consens.book()["used"]
    consens.named(back, GEMINI, run="r-2")
    start(back, 2, run="r-2")
    until(lambda: len(consens.models.asked) == 2)
    for _ in range(2):
        back.send(t="helper_over", run="r-1", confirm=True)
        assert back.next("helper_closed")["run"] == "r-1"
    start(back, 3, again=True)
    assert end(back, 3)[0]["code"] == "interrupted"
    assert len(consens.models.asked) == 2 and consens.book()["used"] == paid
    consens.models.gate.set()
    assert end(back, 2)[0]["text"] == ANSWER


def test_a_server_that_goes_away_says_interrupted(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.gate.clear()
    start(computer)
    until(lambda: consens.models.asked)
    consens.helpers._background.interrupt_all()
    assert end(computer)[0]["code"] == "interrupted"


@pytest.mark.parametrize("ending", ["stop", "over", "gone", "removed", "disabled"])
def test_what_ends_a_helper(server, consens, monkeypatch, ending):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.gate.clear()
    start(computer)
    helper = until(lambda: next(iter(consens.helpers._helpers.values()), None))
    until(lambda: consens.models.asked)
    if ending == "stop":
        computer.send(t="helper_stop", id=f"{1:032x}")
        assert end(computer)[0]["code"] == "cancelled"
    elif ending == "over":
        computer.send(t="helper_over", run="r-1")
        assert end(computer)[0]["code"] == "cancelled"
    elif ending == "gone":
        # The program began anew and knows nothing of it.
        computer.send(t="helpers", ids=[])
    elif ending == "removed":
        server.client.delete(f"/agent/connect/devices/{computer.id}", headers=headers())
    else:
        monkeypatch.setattr(connect_access, "open_providers", lambda uid: ())
    until(lambda: helper.over)
    assert helper.cancellation.cancelled and helper.why == "cancelled"
    if ending != "gone" and ending != "stop":
        assert not any(one.models for one in consens.helpers._allowed.values())
    assert consens.book()["pipeline_holds"] == {}, "what it cost up to here is booked"


@pytest.mark.parametrize(("error", "code"), [
    (RuntimeError(MARKER), "provider_error"), (TimeoutError(), "provider_busy"), (connect_review.agent_audit.ReviewTooLong(), "too_large")])
def test_a_failure_is_told_by_its_code_alone(server, consens, caplog, error, code):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.says = error
    start(computer)
    assert end(computer)[0] == {"t": "helper_end", "id": f"{1:032x}", "code": code}
    assert MARKER not in caplog.text


def test_a_text_the_output_limit_cut_is_still_handed_over(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.finish = "length"
    start(computer)
    assert {name: value for name, value in end(computer)[0].items() if name in ("text", "cut")} == {"text": ANSWER, "cut": True}


def test_nothing_of_the_content_is_stored_or_logged(server, consens, caplog):  # noqa: F811
    caplog.set_level(logging.DEBUG)
    computer = consens.computer()
    consens.named(computer, GEMINI)
    consens.models.says = f"Antwort {MARKER}"
    start(computer, task=f"Aufgabe {MARKER}")
    assert MARKER in end(computer)[0]["text"]
    # At this level the libraries of both ends write down every frame; the app runs them at INFO.
    ours = [record.getMessage() for record in caplog.records if record.name == "root" or record.levelno >= logging.INFO]
    assert any("Connect helper ended" in line for line in ours)
    assert MARKER not in "".join(ours) + repr(consens.db.documents) + repr(server.db.documents)


def test_a_result_nobody_fetches_goes_after_its_hour(server, consens, monkeypatch):  # noqa: F811
    # The clock stands still, so only the result's own timer can clear it.
    monkeypatch.setattr(service, "KEEP_SECONDS", 0.05)
    computer = consens.computer()
    consens.named(computer, GEMINI)
    start(computer)
    end(computer)
    until(lambda: not consens.helpers._helpers)


def test_a_fetched_result_keeps_no_thread(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer, GEMINI)
    start(computer)
    end(computer)
    [helper] = consens.helpers._helpers.values()
    assert helper.timer.is_alive()
    computer.send(t="helper_got", id=helper.id)
    until(lambda: not helper.timer.is_alive())
    assert helper.end is None and consens.helpers._helpers, "the id stays known"
    consens.clock.now += service.KEEP_SECONDS
    consens.named(computer, GEMINI, run="r-2")
    assert not consens.helpers._helpers


@pytest.mark.parametrize("broken", [
    {"t": "helper_start", "id": "x"}, {"t": "helper_start", "id": "1" * 32, "run": "r-1", "model": GEMINI, "task": " "},
    {"t": "helper_start", "id": "1" * 32, "run": "r-1", "model": GEMINI, "task": "x" * 200_001},
    {"t": "helper_stop"}, {"t": "helper_over", "run": 1}, {"t": "helpers", "ids": "x"}])
def test_a_message_out_of_form_ends_the_line(consens, broken):
    computer = consens.computer()
    computer.send(**broken)
    assert computer.bye() == "protocol"


def test_the_mock_answers_without_a_model_or_a_cost(server, consens, monkeypatch):  # noqa: F811
    monkeypatch.setattr(service, "mock_llm_enabled", lambda: True)
    computer = consens.computer()
    consens.named(computer, GEMINI)
    start(computer)
    assert end(computer)[0]["text"] and consens.models.asked == [] and consens.book().get("used", 0) == 0
