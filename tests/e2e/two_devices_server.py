"""The app of chat_seam_server.py for tests/e2e/test_two_devices_real.py, with three
handles for the test: how many documents were read, a question of the agent's, and
a restart as an open page sees it. Never imported by production; the E2E profile
rejects live projects.
"""
import secrets
from collections import Counter

from google.cloud.firestore_v1.client import Client
from google.cloud.firestore_v1.document import DocumentReference
from google.cloud.firestore_v1.query import Query

from tests.e2e.chat_seam_server import app
from app.services import account_changes, push
from app.services.agent_background import agent_background

reads = Counter()
told = []


# Firestore bills a document per read, and one for a query that finds none.
# Left out: the look whether the account still stands (core/security.py). The
# connected computer takes it ahead for its pages, at its own pace.
def counted_get(self, *args, _get=DocumentReference.get, **kwargs):
    if self.path.split("/")[-2] != "account_deletion_jobs":
        reads[self.path.split("/")[-2]] += 1
    return _get(self, *args, **kwargs)


def counted_stream(self, *args, _stream=Query.stream, **kwargs):
    found = 0
    for snapshot in _stream(self, *args, **kwargs):
        found += 1
        yield snapshot
    reads[self._parent.id] += max(1, found)


def counted_get_all(self, references, *args, _get_all=Client.get_all, **kwargs):
    references = list(references)
    for reference in references:
        reads[reference.path.split("/")[-2]] += 1
    return _get_all(self, references, *args, **kwargs)


DocumentReference.get, Query.stream, Client.get_all = counted_get, counted_stream, counted_get_all


def deliver(_uid, chat, kind):
    """Where the messages would leave for the push services."""
    told.append([chat, kind])
    push._room.release()


push.enabled, push._deliver, push.SHORT_RUN_SECONDS = lambda: True, deliver, 0


@app.post("/_test/reads")
def take_reads():
    counted = dict(reads)
    reads.clear()
    return counted


@app.post("/_test/running")
def running():
    """The runs whose thread still works: the review goes on after the answer."""
    return sum(not run.finished.is_set() for run in agent_background._runs.values())


@app.post("/_test/hold")
def hold():
    # The answer before it may still be under review.
    *_, run = [run for run in agent_background._runs.values() if not run.finished.is_set()]
    return {"held": run.loop.request_hold({"kind": "halt", "reviewer": "GPT", "provider": "OpenAI", "reason": "It reads the wrong file.", "entry": ""})}


@app.post("/_test/restart")
def restart():
    """What a deploy leaves of the open lines: a process that knows nothing."""
    old = account_changes.changes
    with old._lock:
        old.epoch = secrets.token_hex(6)
        lines = [line for account in old._accounts.values() for line in account.lines]
        for account in old._accounts.values():
            account.changes.clear()
            account.bytes = 0
        for line in lines:
            line.closed = True
    for line in lines:
        line.call()
    return {"lines": len(lines)}


@app.post("/_test/told")
def news():
    return told
