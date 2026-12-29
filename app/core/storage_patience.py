"""How long a call to Firestore keeps trying.

By itself the client repeats a failing call for one to five minutes. That suits
work nobody watches: a run in the background rides out a short outage with it.
Whoever waits for a page or a click would only see silence, and forty of them
hold every worker thread of the server. Inside a request a call therefore gives
up soon and the route says so.
"""
from contextlib import contextmanager
from contextvars import ContextVar

from google.api_core import exceptions
from google.api_core.gapic_v1.method import DEFAULT
from google.api_core.retry import Retry, if_exception_type
from google.cloud.firestore import Transaction

from app.core import read_meter

SENTENCE = "Our database isn’t responding right now. Try again in a moment."
REQUEST_RETRY_SECONDS = 8.0
# One attempt. Long enough for a large list, which counts as one call.
REQUEST_CALL_SECONDS = 20.0
_READS = ("batch_get_documents", "run_query", "run_aggregation_query", "get_document", "list_documents", "list_collection_ids",
          "begin_transaction", "rollback")
_WRITES = ("commit", "batch_write")
# What Firestore bills as documents read.
_BILLED = frozenset({"batch_get_documents", "run_query", "run_aggregation_query"})
_READ_FAULTS = (exceptions.DeadlineExceeded, exceptions.InternalServerError, exceptions.ServiceUnavailable)
# A commit that timed out may have landed, so it is not sent twice.
_WRITE_FAULTS = (exceptions.ResourceExhausted, exceptions.ServiceUnavailable)

_awaited = ContextVar("storage_awaited", default=False)


@contextmanager
def awaited(value=True):
    """Whether somebody waits for what happens in here."""
    token = _awaited.set(value)
    try:
        yield
    finally:
        _awaited.reset(token)


def carried(job):
    """``job`` for a thread pool, as awaited there as it is here, and its
    reads counted for whoever asked."""
    value, reader = _awaited.get(), read_meter.current()

    def run(*args, **kwargs):
        with awaited(value), read_meter.source(reader):
            return job(*args, **kwargs)
    return run


class _Transaction(Transaction):
    """The client's own ends one that never began with a ValueError about its
    rollback, which hides that the database is away."""

    def _rollback(self):
        if self.in_progress:
            super()._rollback()


def bound(client):
    """``client``, impatient inside a request. A call with a limit of its own
    keeps it."""
    api = client._firestore_api
    for names, faults in ((_READS, _READ_FAULTS), (_WRITES, _WRITE_FAULTS)):
        retry_soon = Retry(initial=0.1, maximum=2.0, multiplier=1.6, predicate=if_exception_type(*faults), timeout=REQUEST_RETRY_SECONDS)
        for name in names:
            call = _impatient(getattr(api, name), retry_soon)
            setattr(api, name, _metered(name, call) if name in _BILLED else call)
    client.transaction = lambda **options: _Transaction(client, **options)
    return client


def _impatient(call, retry_soon):
    def limited(*args, retry=DEFAULT, timeout=DEFAULT, **kwargs):
        if _awaited.get():
            retry = retry_soon if retry is DEFAULT else retry
            timeout = REQUEST_CALL_SECONDS if timeout is DEFAULT else timeout
        return call(*args, retry=retry, timeout=timeout, **kwargs)
    return limited


def _metered(name, call):
    def metered(request=None, **kwargs):
        return read_meter.counted(name, request, call(request=request, **kwargs))
    return metered


def fault_of(error):
    """What broke at the database, or None. A transaction that lost every
    attempt raises a ValueError with the last fault as its cause."""
    for candidate in (error, error.__cause__ if isinstance(error, ValueError) else None):
        if isinstance(candidate, exceptions.GoogleAPIError):
            return candidate
    return None


def sentence_for(error, detail):
    """``detail`` of a 5xx, or our sentence where a failed call to the database
    stands behind it and the route only gave a label for the log."""
    if isinstance(detail, str) and detail.rstrip().endswith((".", "!", "?")):
        return detail
    seen = set()
    while error is not None and id(error) not in seen:
        if fault_of(error) is not None:
            return SENTENCE
        seen.add(id(error))
        error = error.__cause__ or error.__context__
    return detail


class StoragePatienceMiddleware:
    """The admin's reports read long and may take their time."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        waits = scope["type"] == "http" and not str(scope.get("path") or "").startswith(("/admin", "/api/admin"))
        with awaited(waits), read_meter.source(scope):
            await self.app(scope, receive, send)
