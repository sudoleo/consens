"""Inside a request a failing database is given up on soon, a run outlasts it."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from google.api_core import exceptions
from google.api_core.gapic_v1.method import DEFAULT
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore

from app.core import storage_patience as patience
from app.services.agent_background import AgentBackgroundRuns


class Api:
    def __init__(self):
        self.seen = {}

    def __getattr__(self, name):
        def call(request=None, retry=DEFAULT, timeout=DEFAULT, metadata=()):
            self.seen[name] = (retry, timeout)
            if name == "begin_transaction":
                raise exceptions.ServiceUnavailable("away")
        return call


@pytest.fixture
def client():
    made = firestore.Client(project="demo-patience", credentials=AnonymousCredentials())
    made._firestore_api_internal = Api()
    return patience.bound(made)


def test_a_call_keeps_the_clients_patience_unless_somebody_waits(client):
    api = client._firestore_api
    api.run_query()
    assert api.seen["run_query"] == (DEFAULT, DEFAULT)
    with patience.awaited():
        for name in ("batch_get_documents", "run_query", "commit"):
            getattr(api, name)()
            retry, timeout = api.seen[name]
            assert retry._timeout == patience.REQUEST_RETRY_SECONDS and timeout == patience.REQUEST_CALL_SECONDS
        # A limit of the caller's own stands.
        api.run_query(retry=None, timeout=3)
        assert api.seen["run_query"] == (None, 3)
        # A commit whose answer got lost may have landed.
        api.commit()
        assert not api.seen["commit"][0]._predicate(exceptions.DeadlineExceeded("x"))


def test_a_thread_pool_waits_as_its_caller_does(client):
    with ThreadPoolExecutor(1) as pool:
        with patience.awaited():
            assert pool.submit(patience.carried(patience._awaited.get)).result() is True
            assert pool.submit(patience._awaited.get).result() is False


def test_a_run_started_by_a_request_is_patient_again():
    seen = []
    with patience.awaited():
        run = AgentBackgroundRuns().start(uid="u", chat_id="c", request_id="r", turn_id="t", cancel=None, interrupt=None,
                                          target=lambda: seen.append(patience._awaited.get()))
    run.finished.wait(5)
    assert seen == [False]


def test_a_transaction_that_cannot_begin_says_that_the_database_is_away(client):
    with pytest.raises(exceptions.ServiceUnavailable):
        firestore.transactional(lambda transaction: None)(client.transaction())


def test_a_label_becomes_the_sentence_only_when_the_database_stands_behind_it():
    def raised(cause, detail):
        try:
            try:
                raise cause
            except Exception:
                raise RuntimeError(detail) from None
        except RuntimeError as error:
            return patience.sentence_for(error, detail)

    away = exceptions.RetryError("x", cause=None)
    assert raised(away, "Error loading bookmarks") == patience.SENTENCE
    assert raised(away, "The chat could not be pinned.") == "The chat could not be pinned."
    assert raised(KeyError("x"), "Error loading bookmarks") == "Error loading bookmarks"
