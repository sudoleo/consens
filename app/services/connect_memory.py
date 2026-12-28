"""The user's memory, changed by the AI of a chat on their own computer
(docs/connect.md "Gedächtnis"; agent_memory.py).

The computer's token alone changes nothing: ``allow`` notes that the browser of
the account sent a message there that may, and only until the answer to it is
over does a change count, at most MAX_CHANGES_PER_TURN of them. Whether the
account lets its AI update memory at all is asked in the transaction that
writes, as for every change of the agent's.

A change has a name made of the computer, the message and the id the computer
gave the call. Asked for again, because an answer got lost on the way or this
server started anew, it is the one in the change log and never a second one.

Logs get the outcome by its code, never a word of a memory.
"""
from __future__ import annotations

import hashlib
import logging

from pydantic import ValidationError

from app.core.observability import safe_exception
from app.services import agent_memory
from app.services.agent_memory import AgentMemoryError, AuditUpdateMemoryArgs, MemoryRefused
from app.services.connect_allowance import Allowances


class ConnectMemory(Allowances):
    def update(self, uid, device_id, call_id, run, changes, *, repository) -> dict:
        """One call of ``update_memory``: what was applied, or why nothing was."""
        change_id = hashlib.sha256(f"{device_id}\n{run}\n{call_id}".encode()).hexdigest()[:16]
        try:
            said = self._update(uid, (uid, device_id, run), call_id, changes, change_id, repository)
            code = said["status"]
        except MemoryRefused as exc:
            code, said = exc.code, {"status": "refused", "code": exc.code, "message": str(exc)}
        logging.info("Connect memory device=%s outcome=%s", device_id, code)
        return said

    def _update(self, uid, key, call_id, changes, change_id, repository) -> dict:
        allowance = self._open(key)
        if allowance is None:
            try:
                result = repository.recorded(uid, change_id)
            except Exception as exc:
                logging.warning("Connect memory log unavailable category=%s", safe_exception(exc))
                raise MemoryRefused("unavailable", "Memory could not be saved right now. Nothing was saved.") from None
            if result is None:
                raise MemoryRefused("not_allowed", "Memory cannot be changed in this answer. Nothing was saved.")
            return self._said(result)

        def count():
            with self._lock:
                if call_id in allowance.counted:
                    return
                if sum(allowance.counted.values()) + len(changes) > agent_memory.MAX_CHANGES_PER_TURN:
                    raise agent_memory.turn_limit()
                allowance.counted[call_id] = len(changes)

        def fence(_tx):
            if self._open(key) is not allowance:
                raise AgentMemoryError("turn_finished", "This answer has already finished. Nothing was saved.")

        changes = agent_memory.few_changes(changes if isinstance(changes, list) else [])
        try:
            changes = AuditUpdateMemoryArgs.model_validate({"changes": changes}).changes
        except ValidationError:
            raise MemoryRefused("invalid_arguments", "`changes` is a list of changes. Each change is "
                                f"{agent_memory.change_shape()}. Nothing was saved.") from None
        return self._said(agent_memory.write_agent_changes(
            changes, lambda normalized: repository.apply(uid, normalized, origin="agent", fence=fence, change_id=change_id),
            counted=count))

    @staticmethod
    def _said(result) -> dict:
        return {"status": result["status"], "revision": result["revision"], "change_id": result["change_id"],
                "changes": [entry for entry in result["changes"] if entry["op"] != "noop"],
                # What the model reads.
                "result": agent_memory.tool_result(result)}


connect_memory = ConnectMemory()
