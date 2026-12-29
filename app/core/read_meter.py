"""How many documents this process reads from Firestore, for whom and of what.

Firestore bills documents, not calls, and its console names neither the route
nor the loop behind them. Every read passes ``storage_patience.bound``, which
hands its results through ``counted``; ``snapshot`` tells the admin's overview
and ``report`` the log.

Counted as billed: each document a query or a get returns, a get of a document
that does not exist, and one for a query that finds nothing. An aggregation
counts one (it bills one per 1,000 index entries, which its answer does not
say). Kept in memory, for this process alone: it is a guide to who reads, not
the bill. Only names from our code are kept, never a document's id or a path
with a user's id in it.
"""
from __future__ import annotations

from collections import Counter, OrderedDict
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
import logging
import re
import threading

KEPT_HOURS = 48
# Routes and loops times collections: far below this. A mistake in naming
# must not grow without an end.
MOST_KEYS = 2_000
TOLD = 12
OTHER = ("other", "other")

# A name, or the scope of a request, whose route is known only once it is found.
_source: ContextVar = ContextVar("read_source", default=None)
_lock = threading.Lock()
_hours: OrderedDict[datetime, Counter] = OrderedDict()
_since = datetime.now(timezone.utc)


@contextmanager
def source(value):
    """Whose reads they are that happen in here."""
    token = _source.set(value)
    try:
        yield
    finally:
        _source.reset(token)


def current():
    return _source.get()


def _name() -> str:
    value = _source.get()
    if isinstance(value, str):
        return value
    if value is not None:
        path = getattr(value.get("route"), "path", "")
        return f"{value.get('method') or 'WS'} {path or 'unknown'}"
    # A pool's thread carries no context, but its pool has a name.
    return re.sub(r"[-_ (]*\d.*$", "", threading.current_thread().name)[:60] or "unknown"


def _collection(path) -> str:
    """The collection a document's full name ends in."""
    parts = str(path or "").split("/documents/", 1)[-1].split("/")
    return parts[-2] if len(parts) > 1 else "unknown"


def _asked(request) -> str:
    if not isinstance(request, dict):
        return "unknown"
    query = request.get("structured_query")
    if query is None:
        query = getattr(request.get("structured_aggregation_query"), "structured_query", None)
    try:
        return str(query.from_[0].collection_id) or "unknown"
    except (AttributeError, IndexError, TypeError):
        return "unknown"


def add(name: str, collection: str, count: int = 1, *, now: datetime | None = None) -> None:
    hour = (now or datetime.now(timezone.utc)).replace(minute=0, second=0, microsecond=0)
    ended = None
    with _lock:
        reads = _hours.get(hour)
        if reads is None:
            ended = next(reversed(_hours.items()), None)
            reads = _hours[hour] = Counter()
            while len(_hours) > KEPT_HOURS:
                _hours.popitem(last=False)
        key = (name, collection)
        reads[key if key in reads or len(reads) < MOST_KEYS else OTHER] += count
    if ended:
        _log(*ended)


def counted(method: str, request, results):
    """``results`` of a read call, each counted as it is taken."""
    if results is None:
        return None
    # Named here and not with the first result: that can be in another thread.
    return _counting(_name(), method, request, results)


def _counting(name, method, request, results):
    if method == "batch_get_documents":
        for response in results:
            add(name, _collection(response.found.name or response.missing))
            yield response
        return
    collection, found = _asked(request), False
    try:
        for response in results:
            if method == "run_query" and response.document.name:
                found = True
                add(name, collection)
            yield response
    finally:
        if not found:
            add(name, collection)


def snapshot(*, now: datetime | None = None, most: int = 40) -> dict:
    """The last 24 hours of this process, the largest first."""
    now = now or datetime.now(timezone.utc)
    reads: Counter = Counter()
    hours = []
    with _lock:
        for hour, counts in _hours.items():
            if (now - hour).total_seconds() < 24 * 3600:
                hours.append({"start": hour.isoformat(), "reads": sum(counts.values())})
                reads.update(counts)
    return {"since": _since.isoformat(), "total": sum(reads.values()), "hours": hours,
            "rows": [{"source": name, "collection": collection, "reads": count}
                     for (name, collection), count in reads.most_common(most)]}


def _log(hour, reads) -> None:
    logging.info("Firestore reads hour=%s total=%d top=%s", hour.strftime("%Y-%m-%dT%HZ"), sum(reads.values()),
                 "; ".join(f"{name} {collection}={count}" for (name, collection), count in reads.most_common(TOLD)))


def report() -> None:
    """The hour under way, which ends with the process."""
    with _lock:
        last = next(reversed(_hours.items()), None)
        last = (last[0], Counter(last[1])) if last else None
    if last:
        _log(*last)


def reset() -> None:
    """Test helper."""
    with _lock:
        _hours.clear()
