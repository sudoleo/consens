"""A public page from a chat on the user's own computer (docs/connect.md
"Teilen").

consens has no copy of such a chat, so here the browser hands in what the page
is to show, and only what the person has seen and confirmed there. Nothing of
it is taken for true: every field is named, bounded and cleaned here, and the
public page says that the answer comes from the person's own computer. From the
pending result on, it is a share like every other.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone

from app.services import share_snapshots as snapshots

# Whose sign stands beside the model.
PLANS = {"claude": "Anthropic", "chatgpt": "OpenAI"}
MAX_ANSWER_CHARS = snapshots.MAX_CONSENSUS_CHARS
MAX_QUESTION_CHARS = snapshots.MAX_QUESTION_CHARS
MAX_SOURCES = snapshots.MAX_SOURCES


def _text(value: str) -> str:
    """Without the control characters no text needs (a tab and a line end stay)."""
    kept = "".join(char for char in value.replace("\r\n", "\n").replace("\r", "\n") if char in "\n\t" or ord(char) >= 32 and ord(char) != 127)
    return kept.encode("utf-8", "ignore").decode("utf-8").strip()


def _answered_at(value: str) -> str:
    """When the computer says it was answered, never later than now."""
    now = datetime.now(timezone.utc)
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
        at = (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return now.isoformat()
    return at.isoformat() if now - timedelta(days=3650) < at < now else now.isoformat()


def build(uid: str, *, question: str, answer: str, sources: list[dict], plan: str = "", label: str = "", answered_at: str = "", pictures: int = 0) -> dict | None:
    """The pending result, or None without a question or an answer."""
    public = [{"id": source.get("id", ""), "title": _text(source.get("title", "")), "url": url}
              for source in sources[:MAX_SOURCES] if (url := snapshots.public_link(source.get("url")))]
    payload = snapshots.build_pending_result(uid, _text(question), _text(answer), None, "", public, [], {}, PLANS.get(plan, ""))
    if payload is None:
        return None
    payload.update(answer_mode=snapshots.AGENT_ANSWER_MODE, answer_origin=snapshots.ORIGIN_PLAN, answered_at=_answered_at(answered_at))
    if model := snapshots.clean_model_label(label):
        payload["answer_model_label"] = model
    if snapshots.made_images({"made_images": pictures}):
        payload["made_images"] = pictures
    return payload


def result_id(payload: dict) -> str:
    """The same words of the same account get the same link again; the chat
    they are from is not known here and need not be."""
    words = json.dumps([payload["question"], payload["consensus_md"], payload["sources"]], ensure_ascii=False)
    digest = hashlib.sha256(words.encode("utf-8")).hexdigest()
    return snapshots.stable_id(f"plan-share:{payload['owner_uid']}:{digest}")
