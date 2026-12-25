"""A failing database is named as ours, never as a failure of the model."""

import json

import pytest
from google.api_core import exceptions as google_errors
from google.auth.exceptions import TransportError

from app.services import agent_audit
from app.services.agent_delegation import _passing_failure
from app.services.agent_provider_limits import agent_failure
from app.services.chat_store import ChatStoreError
from app.services.llm.agent_client import AgentCompletion
from tests.test_agent_runs import AUTH, UID, api, receipt, store  # noqa: F401

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")
SENTENCE = "Our database isn’t responding right now. Try again in a moment."
OUTAGES = [google_errors.ServiceUnavailable("x"), google_errors.DeadlineExceeded("x"), google_errors.Aborted("x"),
           google_errors.RetryError("x", cause=None), TransportError("x"), ChatStoreError("Turn was not persisted")]


@pytest.mark.parametrize("error", OUTAGES, ids=lambda error: type(error).__name__)
def test_a_database_that_fails_is_not_the_models_fault(error):
    assert agent_failure(error) == {"code": "storage_unavailable", "error": SENTENCE}
    # A step, or a reviewer's last round, still gets its one more attempt.
    assert _passing_failure(error)
    assert agent_audit.review_failure(error)["code"] in agent_audit.PASSING_FAILURES


def test_the_run_and_its_saved_turn_say_so(api, monkeypatch):  # noqa: F811
    client, chats, _calls = api

    def failed(self, **kwargs):
        self.__dict__.update(receipt().__dict__)
        yield {"type": "delta", "text": "Partial"}
        raise google_errors.ServiceUnavailable("firestore.googleapis.com")

    monkeypatch.setattr(AgentCompletion, "stream", failed)
    chat_id = chats.create_chat(UID, execution_mode="agent")["id"]
    response = client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "outage",
                                           "bookmark_id": "bm1"}, headers=AUTH)
    error = json.loads(response.text.split("event: error\ndata: ")[1].split("\n\n")[0])
    assert (error["code"], error["error"]) == ("storage_unavailable", SENTENCE)
    turn = chats.list_turn_details(UID, chat_id)["turns"][0]
    assert turn["agent_failure"]["code"] == "storage_unavailable"
