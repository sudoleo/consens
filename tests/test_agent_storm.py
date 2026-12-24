"""A few seeds of agent_storm.py, and the single cases it led to."""
import os

from google.api_core.exceptions import ServiceUnavailable
import pytest

from agent_storm import ANSWER, Storm
from app.services import agent_delegation
from app.services.llm.agent_client import AgentCompletion, measured_usage
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)

pytestmark = [pytest.mark.usefixtures("deepseek_default_agent"),
              # A process that dies takes its threads along; here they end with an exception.
              pytest.mark.filterwarnings("ignore::pytest.PytestUnhandledThreadExceptionWarning")]


def seeds():
    first, _, last = os.environ.get("AGENT_STORM", "1-3").partition("-")
    return range(int(first), int(last or first) + 1)


@pytest.mark.parametrize("seed", seeds())
def test_weather(api, monkeypatch, seed):  # noqa: F811
    storm = Storm(seed, api, monkeypatch, steps=int(os.environ.get("AGENT_STORM_STEPS", "15")))
    try:
        storm.run()
    except BaseException:
        print(" ".join(storm.row))
        raise
    finally:
        storm.weather.dead = True
        storm.background.interrupt_all()


def test_a_short_database_outage_at_the_end_costs_no_finished_answer(api, monkeypatch):  # noqa: F811
    """The last step's receipt is written before the run's end, so it has to
    be as patient as that: once it gave up, the whole answer was gone."""
    monkeypatch.setattr(agent_delegation, "RECEIPT_RETRY_SECONDS", .001, raising=False)
    client, store_, _ = api
    commit, left = store_.db.run_transaction, [0]

    def run(operation):
        if left[0]:
            left[0] -= 1
            raise ServiceUnavailable("away")
        return commit(operation)
    monkeypatch.setattr(store_.db, "run_transaction", run)

    def stream(self, *, model, **kwargs):
        self.usage = measured_usage({"prompt_tokens": 40, "completion_tokens": 20}, model)
        if self.step_id.startswith("completion:"):
            self.text, self.finish_reason = ANSWER, "stop"
            yield {"type": "delta", "text": ANSWER}
            left[0] = 5
        else:
            self.text, self.finish_reason = '{"marks": []}', "stop"
    monkeypatch.setattr(AgentCompletion, "stream", stream)
    chat = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    answer = client.post("/agent", headers=AUTH, json={"chat_id": chat, "question": "Q", "client_request_id": "one",
                                                       "bookmark_id": "b_outage"})
    [turn] = store_.db.turns(UID, chat).values()
    assert left == [0] and "event: final" in answer.text
    assert (turn["status"], turn["assistant_response"].strip()) == ("completed", ANSWER.strip())
