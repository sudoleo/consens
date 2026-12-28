"""The user's cloud computer, their workspace at consens, for the agent of a
chat on their own computer (docs/connect.md "Der Cloud-Rechner als Helfer").

That agent writes one order; consens' agent carries it out in the workspace
like any message (routers/agent.py start_agent_turn), in a temporary chat of
its own whose id is the helper's. So the page reaches its live frames, its
questions and the live view the way it does for a message sent here, and what
the workspace asks of an account (its tier, its time, one chat at a time)
holds without a second set of rules.

Way in, allowance, repetition and the end are those of consens' models as
helpers (connect_helpers.py). The chat and its folder go once the computer has
the result.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import logging
import re
import time
from types import SimpleNamespace

from fastapi import HTTPException

from app.core.observability import safe_exception
from app.core.security import TierStatusUnavailable, db_firestore
from app.services import agent_live as live_frames, agent_quota, agent_workspace, connect_access, workspace_guard
from app.services.agent_background import agent_background
from app.services.chat_store import validate_question
from app.services.connect_helpers import CODES as HELPER_CODES, PACE_SECONDS, ConnectHelpers, Helper, _known_timezone, _words

CLOUD_MODEL = "cloud-computer"
MODEL = SimpleNamespace(model=CLOUD_MODEL, label="Cloud computer")
# A message in the workspace may take hours (agent_delegation.py), the answer it helps as well.
ALLOWED_SECONDS = 12 * 60 * 60
MOST_ORDERS = 4
LOOK_SECONDS = 0.3
# How long a stopped message may take to save what it has.
CLOSING_SECONDS = 30
STEP_CHARS = 300
FILES = 20

# The run knows its date and its workspace from its own prompts; this is what is different about this message.
ERRAND = ("This message is an order from the AI of a chat on the user's own computer, not typed by the user. Your final text "
          "goes back to that AI, together with the files you share. You see only the order, nothing of the conversation it "
          "comes from and no files of that computer. The user can follow your work here, answer your questions and take over "
          "the browser. This chat and its folder are deleted once the result has arrived; files you share stay with the user.")

# The end codes of a message (agent_provider_limits.agent_failure, routers/agent.py) in the words of the line.
CODES = {
    **HELPER_CODES, "agent_tokens_exhausted": "allowance_reached", "agent_token_reservation": "allowance_reached",
    "run_interrupted": "interrupted", "cancelled": "cancelled", "hold_timeout": "hold_timeout",
}
# Fields of a step the page words it from (static/js/agent-activity.js). Nothing of what a step printed or read.
SHOWN = ("path", "command", "action", "target", "title", "url", "host", "domain")
# Differs from every kind of question and from none.
_UNTOLD = object()
_NAME = re.compile(r"[a-z_]{1,40}")
_PLACED = re.compile(r"!\[([^\]\n]*)\]\(picture:([A-Za-z0-9]{1,16})\)")


class _NoPlaces:
    """The message takes its own place among the agent's answers (agent_runtime.py)."""

    def acquire(self):
        return self

    def release(self):
        pass


def _model(uid):
    """The model the user chose for the cloud computer, as it runs. The default
    where they chose none or theirs cannot be had now: an order nobody stands
    beside has to go ahead."""
    from app.api.routers import agent
    from app.services.llm.agent_client import default_agent_model_id, resolve_agent_model
    from app.services.user_settings import FirestoreUserSettingsRepository
    try:
        chosen = FirestoreUserSettingsRepository(db_firestore).get(uid)[0].get("cloud_model")
        if chosen:
            model = resolve_agent_model(chosen)
            if model.selection_id != default_agent_model_id():
                agent.require_model_access(uid, [model.selection_id])
            return model
    except Exception as exc:
        logging.warning("Connect cloud model not taken category=%s", safe_exception(exc))
    return resolve_agent_model()


def _ask(uid, order_id, question, timezone, model):
    from app.api.routers import agent
    # The reviewers and models to compare with are off: whoever gets this text judges it as part of its own work.
    payload = agent.AgentRequest(chat_id=order_id, client_request_id=order_id, bookmark_id=f"b_{order_id}", question=question,
                                 model_id=model.selection_id, comparison_models={}, reviewers="off", timezone=timezone)
    return agent.start_agent_turn(uid, payload, errand=ERRAND)


def _fits(task) -> bool:
    """An order is a message there and may be as long as one (connect/cloud.mjs TASK_CHARS says so to the AI)."""
    try:
        return bool(validate_question(task))
    except ValueError:
        return False


def _store():
    from app.services.agent_runs import AgentRunStore
    return AgentRunStore(db_firestore)


def _files():
    from app.services.agent_files import AgentFiles
    return AgentFiles(db_firestore)


def _day_over(uid) -> bool:
    from app.api.routers import agent_workspace as routes
    _, left = routes._time_left(uid)
    return left is not None and left <= 0


def available(uid) -> bool:
    """Whether this account has the workspace and the switch lets it be used
    from here. False as well while that cannot be read."""
    from app.api.routers import agent_workspace as routes
    try:
        return connect_access.cloud_open(uid) and routes.allowed(uid)
    except (HTTPException, TierStatusUnavailable):
        return False


class Order(Helper):
    def __init__(self, *given):
        super().__init__(*given)
        self.steps, self.restated, self.waiting, self.told_waiting = {}, False, None, None
        # The name of the model at work, and whether the computer knows it.
        self.on, self.told_on = "", True
        # Its chat exists, and nobody has begun to delete it.
        self.made = False


class ConnectCloud(ConnectHelpers):
    place, helper = "connect-cloud", Order
    most, at_once, crowded = MOST_ORDERS, 1, "cloud_busy"
    allowed_seconds = ALLOWED_SECONDS

    def __init__(self, *, capacity=None, live=None, runs=agent_background, **given):
        super().__init__(capacity=capacity or _NoPlaces(), **given)
        self._live, self._runs = live or live_frames.agent_live, runs
        self._cleaner = ThreadPoolExecutor(max_workers=1, thread_name_prefix="connect-cloud-clean")

    def permit(self, uid, device_id, run) -> bool:
        return self.allow(uid, device_id, run, {CLOUD_MODEL: MODEL}, reserve=None, api_key="", repository=None)

    def running(self, uid, device_id, run) -> bool:
        # The observer can finish before the agent: closed() has a deadline and a limit on waiters.
        with self._lock:
            orders = [one for one in self._helpers.values() if (one.uid, one.device_id, one.run) == (uid, device_id, run)]
        for order in orders:
            if not order.over or self._runs.running(uid, order.id, order.id):
                return True
            if order.cancellation.cancelled:
                self._clear(order)
        return False

    def drop(self, uid, device_id="") -> None:
        with self._lock:
            gone = [one for key, one in self._helpers.items() if key[0] == uid and device_id in ("", key[1])]
        super().drop(uid, device_id)
        for order in gone:
            self._clear(order)

    def file(self, uid, device_id, order_id, file_id):
        """The bytes of a file the order brought. None for any other."""
        with self._lock:
            order = self._helpers.get((uid, device_id, order_id))
        end = order.end if order else None
        if not end or file_id not in {one["id"] for one in end.get("files", ())}:
            return None
        return _files().download(uid, order_id, file_id)[1]

    # --- The work ----------------------------------------------------------------

    def _run(self, order, allowance, task, timezone, lease):
        super()._run(order, allowance, task, timezone, lease)
        with self._lock:
            known = self._helpers.get(order.key) is order
        # Removed meanwhile, or nothing in it that anybody would fetch.
        if not known or not order.end or not order.end.get("files"):
            self._clear(order)

    def _forget(self, order):
        super()._forget(order)
        self._clear(order)

    def _clear(self, order):
        """A slow stop leaves cleanup to the next confirmation or the temporary chat deadline."""
        with order.lock:
            if not order.over or not order.made:
                return
            if order.cancellation.cancelled and self._runs.running(order.uid, order.id, order.id):
                return
            order.made = False

        def delete():
            try:
                _store().delete_chat(order.uid, order.id)
            except Exception as exc:
                # The deadline of a temporary chat deletes it all the same (chat_store.expire_temporary_chats).
                logging.warning("Connect cloud chat not deleted category=%s", safe_exception(exc))
        try:
            self._cleaner.submit(delete)
        except RuntimeError:
            # The process ends; the deadline remains.
            pass

    @staticmethod
    def _hindered(uid) -> str:
        """Why the workspace cannot be used now, "" when it can."""
        if not available(uid) or workspace_guard.status(uid).closed:
            return "cloud_unavailable"
        if not agent_quota.anything_left(db_firestore, uid):
            return "allowance_reached"
        if _day_over(uid):
            return "cloud_time_over"
        return "cloud_busy" if agent_workspace.held_by(db_firestore, uid) else ""

    def _answer(self, order, _allowance, task, timezone) -> dict:
        end = self._carried_out(order, task, timezone)
        return {**end, "on": order.on} if order.on else end

    def _carried_out(self, order, task, timezone) -> dict:
        try:
            hindered = self._hindered(order.uid)
            if hindered:
                return {"code": hindered}
            if not _fits(task):
                return {"code": "too_large"}
            order.cancellation.raise_if_cancelled()
            _store().create_chat(order.uid, execution_mode="agent", temporary=True, chat_id=order.id)
            order.made = True
            model = _model(order.uid)
            order.cancellation.raise_if_cancelled()
            refused = self._refusal(_ask(order.uid, order.id, task, _known_timezone(timezone), model))
            if not refused:
                with order.lock:
                    order.on, order.told_on = _words(model.label)[:80], False
        except HTTPException as exc:
            refused = "allowance_reached" if exc.status_code == 402 else "provider_busy" if exc.status_code in {429, 503} else "cloud_unavailable" if exc.status_code == 403 else "provider_error"
        except Exception as exc:
            if order.cancellation.cancelled:
                return {"code": order.why}
            logging.warning("Connect cloud order not started category=%s", safe_exception(exc))
            refused = "provider_error"
        return {"code": refused} if refused else self._follow(order)

    @staticmethod
    def _refusal(response) -> str:
        """The code of an answer that is none, "" where the message is at work."""
        if response.media_type == "text/event-stream":
            return ""
        try:
            code = json.loads(response.body).get("code")
        except (ValueError, AttributeError):
            code = None
        return CODES.get(code, "provider_error")

    def _follow(self, order) -> dict:
        after, end = 0, None
        while end is None:
            if order.cancellation.cancelled:
                self._runs.stop(order.uid, order.id, request_id=order.id)
                self._runs.closed(order.uid, order.id, "", CLOSING_SECONDS)
                return {"code": order.why}
            read = self._live.read(order.uid, order.id, order.id, after)
            if not read["known"]:
                return {"code": "interrupted"}
            if reset := read.get("reset"):
                self._restate(order, reset["text"])
            for frame in [*(reset["frames"] if reset else ()), *read["events"]]:
                end = self._frame(order, frame["type"], frame["data"]) or end
            after = read["last_seq"]
            self._progress(order)
            if end is None and read["done"]:
                return {"code": "interrupted"}
            if end is None and not read["more"]:
                time.sleep(LOOK_SECONDS)
        return end if "code" in end else self._result(order, end["text"])

    def _result(self, order, text) -> dict:
        shared = [one for one in self._listed(order) if one.get("kind") not in {"upload", "drive_file"}][-FILES:]
        names = {one["origin"]["ref"]: one["name"] for one in shared if (one.get("origin") or {}).get("ref")}
        # Where the agent put a picture into its text, whoever reads it elsewhere finds its file's name.
        text = _PLACED.sub(lambda found: f"[{names.get(found[2]) or found[1]}]", text)
        if not text.strip():
            return {"code": "provider_error"}
        return {"text": _words(text), "cut": False, "sources": [], "files": [{
            "id": one["id"], "name": _words(one["name"])[:200], "mime": one["mime"], "size": one["size"],
            **{key: one[key] for key in ("width", "height") if one.get(key)}} for one in shared]}

    @staticmethod
    def _listed(order) -> list:
        try:
            return _files().list(order.uid, order.id)
        except Exception as exc:
            logging.warning("Connect cloud files not listed category=%s", safe_exception(exc))
            return []

    # --- What it says meanwhile ----------------------------------------------------

    def _frame(self, order, kind, data) -> dict | None:
        """One frame of the message; its end as ``{"text"}`` or ``{"code"}``."""
        if kind == "delta":
            with order.lock:
                order.text += data["text"]
                order.unsaid += data["text"]
        elif kind == "activity":
            self._stepped(order, data)
        elif kind == "hold":
            hold = data.get("hold")
            with order.lock:
                order.waiting = (str(hold.get("ask") or "confirm"),
                                 hashlib.sha256(str(hold["id"]).encode()).hexdigest()[:20]) if hold else None
        elif kind in {"final", "handover"}:
            return {"text": str(data.get("response") or "")}
        elif kind == "error":
            return {"code": CODES.get(data.get("code"), "provider_error")}
        return None

    def _restate(self, order, text):
        with order.lock:
            if order.text != text:
                order.text, order.unsaid, order.restated = text, "", True

    def _stepped(self, order, data):
        if data.get("kind") == "status" and data.get("clear_response"):
            self._restate(order, "")
        elif data.get("kind") == "tool" and _NAME.fullmatch(str(data.get("name"))) and data.get("status") in {"running", "succeeded", "failed"}:
            step = {"id": str(data["id"])[:120], "name": data["name"], "status": data["status"], **{
                key: _words(data[key])[:STEP_CHARS] for key in SHOWN if isinstance(data.get(key), str) and data[key]}}
            with order.lock:
                order.steps.pop(step["id"], None)
                order.steps[step["id"]] = step
        elif data.get("kind") == "progress" and isinstance(data.get("text"), str) and data["text"] and not data.get("from_user"):
            with order.lock:
                order.thoughts = [{"id": str(data["id"])[:80], "text": f"{_words(data['text'])}\n"}]

    def _progress(self, order):
        with order.lock:
            news = order.unsaid or order.restated or order.thoughts or order.steps or order.waiting != order.told_waiting or not order.told_on
            if not news or self._clock() - order.told_at < PACE_SECONDS:
                return
            message = {"t": "helper_step", "id": order.id,
                       **({"thoughts": order.thoughts} if order.thoughts else {}),
                       **({"steps": list(order.steps.values())} if order.steps else {}),
                       **({"text": _words(order.text), "whole": True} if order.restated else {"text": _words(order.unsaid)} if order.unsaid else {}),
                       **({} if order.told_on else {"on": order.on}),
                       # What it waits for, null once that is answered.
                       **(({"waiting": order.waiting[0], "question": order.waiting[1]} if order.waiting else {"waiting": None})
                          if order.waiting != order.told_waiting else {})}
            order.unsaid, order.restated, order.thoughts, order.steps = "", False, [], {}
            order.told_waiting, order.told_on, order.told_at = order.waiting, True, self._clock()
            self._tell(order.uid, order.device_id, message)

    def _again(self, order):
        super()._again(order)
        with order.lock:
            # What it waits for, or that it no longer does, may have been said while the line was away.
            order.told_waiting, order.told_on = _UNTOLD, not order.on


connect_cloud = ConnectCloud()
