"""What the page Usage (static/js/usage-page.js) needs from the server.

The use of the user's own Claude and ChatGPT plans never passes here: their
computer counts it and answers the page itself (connect/spent.mjs). This
module has the two things only the server knows: the list prices the page
estimates with, and how much the account used the models of consens. The
latter is requests and tokens only; what they cost is the operator's business
and never leaves here (agent_quota books it in euros).
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cachetools import TTLCache
from google.cloud.firestore_v1.field_path import FieldPath

DAYS = 90
_PRICES = json.loads(Path(__file__).with_name("api_prices.json").read_text(encoding="utf-8"))
_LEDGER = "agent_tokens_"
# Late settlements can update an earlier day. Cache only within the
# current UTC day so midnight immediately opens the new query window.
_days = TTLCache(maxsize=2048, ttl=300)


def prices() -> dict:
    return {name: _PRICES[name] for name in ("as_of", "sources", "models")}


def _count(value) -> int:
    return int(value) if type(value) in (int, float) and value > 0 else 0


def consens_days(db, uid: str, *, now: datetime | None = None) -> list[dict]:
    """Per UTC day, the oldest first: how many model calls the account's Agent
    chats made (answers, reviewers, helpers) and their tokens."""
    today = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).date()
    known = _days.get((uid, today))
    if known is not None:
        return known
    first = today - timedelta(days=DAYS - 1)
    query = (db.collection("users").document(uid).collection("chat_state").select(["agent_usage"])
             .order_by(FieldPath.document_id())
             .start_at({FieldPath.document_id(): f"{_LEDGER}{first.isoformat()}"})
             .end_at({FieldPath.document_id(): f"{_LEDGER}{today.isoformat()}~"}))
    days: dict[str, dict] = {}
    for snapshot in query.stream():
        used = (snapshot.to_dict() or {}).get("agent_usage") or {}
        requests, given = _count(used.get("calls")), _count(used.get("input_tokens"))
        if not requests:
            continue
        cached = min(given, _count(used.get("cached_input_tokens")))
        written = min(given - cached, _count(used.get("cache_write_tokens")))
        # A day has a second ledger after the operator reset the allowance.
        name = snapshot.id[len(_LEDGER):][:10]
        day = days.setdefault(name, {"day": name, "requests": 0, "tokens": None})
        day["requests"] += requests
        if any(_count(used.get(key)) for key in ("unmetered_calls", "unsettled_calls", "incomplete_calls")):
            day["incomplete"] = True
        if used.get("input_tokens") is None and used.get("output_tokens") is None:
            day["incomplete"] = True
            continue
        if day["tokens"] is None:
            day["tokens"] = [0, 0, 0, 0]
        for index, value in enumerate((given - cached - written, cached, written, _count(used.get("output_tokens")))):
            day["tokens"][index] += value
    _days[uid, today] = found = [days[name] for name in sorted(days)]
    return found
