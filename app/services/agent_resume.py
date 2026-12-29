"""Going on after a response that ended before its work was done.

A run writes everything it does into its work log while it works
(agent_work_log.py). When it breaks off (a server restart, a provider that
failed, the user's Stop) or ends at a limit of its message, the chat's next
message gets more of that work than its short record: the newest results as
the agent saw them, its last summary and what helpers had found
(``work_state``), so the steps that were paid for are not run again. Every
later message reads the short record alone.

After a hard death nobody was left to write the record itself: the reaper
rebuilds it from the log (``Work``, agent_sessions.reap_delegation).

Nothing here starts a run: the user's next message does.
"""
from __future__ import annotations

import json
import logging

from app.core.observability import safe_exception
from app.services import agent_compaction

# What the state of one unfinished response adds to the next message's
# prompt at most, and what one result keeps of it.
STATE_CHARS = 60_000
STATE_MIN_CHARS = 20_000
RESULT_CHARS = 12_000
TEXT_CHARS = 2_000
# "Continue" that broke off itself goes on from the responses before it too.
CHAIN_TURNS = 3
# The log is read from its end, a page of chunks at a time, at most this far.
TAIL_PAGE_CHUNKS = 20
TAIL_PAGES = 6
# Ends "Continue" would only run into again, and the user's own Stop.
NOT_RESUMABLE = frozenset({"cancelled", "conversation_too_long", "file_unavailable", "google_error"})
# Calls whose line in the record says all there is: the rest lies in the
# workspace, or the picture is no text.
LINE_ONLY = frozenset({"update_plan", "vm_write_file", "vm_edit_file", "vm_stop_process", "vm_share_file",
                       "vm_view_image", "vm_save_picture", "open_workspace"})
STATE_RESULTS = "[The newest results of that work, oldest first; a long one is shortened in its middle:]"
CUT = "\n[… {chars} characters left out …]\n"


def resumable(failure, record):
    """Whether "Continue" goes on from a failed response's work."""
    return bool(record) and (failure or {}).get("code") not in NOT_RESUMABLE


def unfinished(turn):
    """Whether the response broke off or ended at a limit of its message."""
    return turn.get("status") == "failed" or isinstance(turn.get("agent_wrap_up"), dict)


def _content(entry, objects=None):
    from app.services.agent_work_log import entry_content
    try:
        return entry_content(entry, objects)
    except Exception as exc:
        logging.warning("Agent work log content unavailable category=%s", safe_exception(exc))
        return entry.get("content") or ""


def _parsed(text):
    try:
        value = json.loads(text)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _shortened(text, limit):
    if len(text) <= limit:
        return text
    head, tail = limit * 2 // 3, limit // 3
    return text[:head] + CUT.format(chars=len(text) - head - tail) + text[-tail:]


class Work:
    """What a work log says an actor did, in the log's order.

    ``items``: ("call", {step, id, name, arguments, entry}) with the entry of
    its result or None, ("text", step, words, seq) the agent wrote beside its
    calls, ("note", text, optional receipt id) of the user, and ("summary", text)."""

    def __init__(self, entries, *, objects=None):
        self.objects = objects
        self.items = {}
        self.reported = set()
        open_calls = {}
        for entry in sorted(entries, key=lambda entry: entry.get("seq", 0)):
            actor, kind, step = entry.get("actor"), entry.get("kind"), entry.get("step") or ""
            if actor != "agent" and not str(actor).startswith("worker:"):
                continue
            items = self.items.setdefault(actor, [])
            waiting = open_calls.setdefault((actor, step), [])
            if kind == "step":
                body = _parsed(_content(entry, objects))
                calls = [call for call in body.get("tool_calls") or [] if isinstance(call, dict)]
                if calls and body.get("text"):
                    items.append(("text", step, str(body["text"]), entry.get("seq", 0)))
                for call in calls:
                    row = {"step": step, "id": call.get("id"), "name": call.get("name") or "",
                           "arguments": call.get("arguments"), "entry": None}
                    waiting.append(row)
                    items.append(("call", row))
            elif kind == "tool":
                row = next((row for row in waiting if entry.get("call") and row["id"] == entry["call"]), None) \
                    or next((row for row in waiting if not entry.get("call") and row["name"] == entry.get("name")), None)
                if row is None:
                    # Its step is not among these entries, or cannot be read.
                    row = {"step": step, "id": entry.get("call"), "name": entry.get("name") or "", "arguments": None}
                    items.append(("call", row))
                else:
                    waiting.remove(row)
                row["entry"] = entry
                if actor == "agent" and row["name"] == "delegate":
                    self.reported.add(str(_parsed(entry.get("content")).get("helper_id") or ""))
            elif kind == "context" and actor == "agent":
                self._context(items, entry)

    def _context(self, items, entry):
        from app.services.agent_delegation import USER_NOTE_OPEN
        text = entry.get("content") or ""
        if text.startswith(agent_compaction.RUN_SUMMARY_OPEN):
            items.append(("summary", _content(entry, self.objects)))
        elif text.startswith(USER_NOTE_OPEN):
            items.append(("note", text[len(USER_NOTE_OPEN):].strip()))
        elif entry.get("data") == "user":
            # A question: the notes before it belong to the chat's history.
            items[:] = [item for item in items if item[0] != "note"]

    @property
    def agent(self):
        return self.items.get("agent", [])

    def calls(self):
        return [item[1] for item in self.agent if item[0] == "call"]

    def notes(self):
        return [item[1] for item in self.agent if item[0] == "note"]

    def restore_notes(self, receipts):
        """A claim is durable before the next log batch. The log knows the
        order among calls but not the ids. Match each occurrence only once,
        since the person can send the same message twice."""
        from app.services.agent_runs import note_words
        claimed = [("note", note_words(note["text"], note.get("dictated")), note["id"])
                   for note in receipts if note.get("read") and not note.get("withdrawn")]
        if not claimed:
            return
        items = self.items.setdefault("agent", [])
        for i, item in enumerate(items):
            if item[0] == "note":
                match = next((note for note in claimed if note[1].strip() == item[1]), None)
                if match:
                    items[i] = match
                    claimed.remove(match)
        items.extend(claimed)

    def result(self, call):
        return _content(call["entry"], self.objects) if call["entry"] else None

    def messages(self):
        """The agent's calls and results as a conversation holds them."""
        found = []
        for number, call in enumerate(self.calls()):
            key = f"{number}"
            found.append({"role": "assistant", "tool_calls": [{"id": key, "function": {
                "name": call["name"], "arguments": call["arguments"] or "{}"}}]})
            if call["entry"]:
                found.append({"role": "tool", "tool_call_id": key, "content": self.result(call)})
        return found

    def plan(self):
        """The plan as the agent last wrote it, or []."""
        for call in reversed(self.calls()):
            if call["name"] == "update_plan" and call["entry"] and "error" not in _parsed(call["entry"].get("content")):
                return [item for item in _parsed(call["arguments"]).get("items") or [] if isinstance(item, dict)]
        return []

    def processes(self):
        started = {}
        for call in self.calls():
            result = _parsed(call["entry"].get("content")) if call["entry"] else {}
            if call["name"] == "vm_start_process" and result.get("id"):
                started[result["id"]] = True
            elif call["name"] == "vm_stop_process" and "error" not in result:
                started.pop(_parsed(call["arguments"]).get("id"), None)
        return list(started)

    def record(self):
        """The work record the run could not write any more."""
        return agent_compaction.work_record(self.messages(), 0,
                                            state=agent_compaction.run_state(self.plan(), self.processes()))

    def activity(self, completion):
        """The timeline of the calls, for a page that shows what was done."""
        from app.services.agent_runs import own_words
        for item in self.agent:
            if item[0] == "note":
                note_id = item[2] if len(item) > 2 else len(completion.activity)
                completion.event("progress", f"run/note-{note_id}", text=own_words(item[1]), from_user=True)
            elif item[0] == "text":
                from app.services.agent_answer_mode import NOTE_CHARS
                completion.event("progress", f"{item[1]}/note", text=" ".join(item[2].split())[:NOTE_CHARS])
            elif item[0] == "call":
                call, args = item[1], _parsed(item[1]["arguments"])
                result = _parsed(call["entry"].get("content")) if call["entry"] else {}
                fields = {key: args[key][:2_000] for key in ("command", "path", "query", "url", "task")
                          if isinstance(args.get(key), str)}
                if call["name"] == "update_plan" and "error" not in result:
                    fields["items"] = [entry for entry in args.get("items") or [] if isinstance(entry, dict)]
                completion.step_id = f"{call['step']}:{call['id'] or len(completion.activity)}"
                completion.event("tool", completion.step_id + "/tool",
                                 name=call["name"], status="succeeded" if call["entry"] else "cancelled", **fields)


def _blocks(work, room):
    """The newest results and words of the agent, and of helpers that never
    reported, within ``room`` characters, in the order they came."""
    rows = []
    for actor, items in work.items.items():
        helper = "" if actor == "agent" else actor.split(":", 1)[1]
        if helper and helper in work.reported:
            continue
        for item in items:
            if item[0] == "call" and item[1]["entry"] and item[1]["name"] not in LINE_ONLY:
                rows.append((item[1]["entry"].get("seq", 0), helper, item))
            elif item[0] == "text":
                rows.append((item[3], helper, item))
    rows.sort(key=lambda row: row[0])
    blocks, seen, browser = [], set(), False
    for _, helper, item in reversed(rows):
        if room < 200:
            break
        prefix = "A helper that had not reported yet: " if helper else ""
        if item[0] == "text":
            block = f"--- {prefix or 'You wrote: '}{_shortened(item[2].strip(), TEXT_CHARS)}"
        else:
            call = item[1]
            head = agent_compaction.describe(call["name"], call["arguments"], None)
            # A shortened label can describe different calls. Even identical
            # assignments can yield independent helper reports.
            if call["name"] == "browser":
                if browser:
                    continue
                browser = True
            elif call["name"] != "delegate" and call["arguments"]:
                key = (helper, call["name"], str(call["arguments"]))
                if key in seen:
                    continue
                seen.add(key)
            # With room for its first line and the mark of the cut: a long
            # result is cut to what is left, never left out for an older one.
            body = _shortened(work.result(call) or "", max(0, min(RESULT_CHARS, room - len(prefix) - len(head) - 100)))
            block = f"--- {prefix}{head}\n{body}"
        # A result never ends the record it stands in.
        block = block.replace(agent_compaction.WORK_RECORD_CLOSE, "[…]")
        if len(block) > room:
            continue
        blocks.append(block)
        room -= len(block) + 1
    return blocks[::-1]


def work_state(entries, record, room, *, objects=None):
    """``record`` with the newest of the work behind it, at most about
    ``room`` characters more; the record itself where the log holds nothing."""
    work = Work(entries, objects=objects)
    parts = []
    summaries = [number for number, item in enumerate(work.agent) if item[0] == "summary"]
    if summaries:
        # What came before it is in the summary.
        text = work.agent[summaries[-1]][1]
        work.items["agent"] = work.agent[summaries[-1] + 1:]
        parts.append(_shortened(text, min(agent_compaction.SUMMARY_MAX_CHARS, room // 2)))
        room -= len(parts[0])
    blocks = _blocks(work, room)
    if blocks:
        parts += [STATE_RESULTS, *blocks]
    if not parts:
        return record
    body = record.removesuffix(agent_compaction.WORK_RECORD_CLOSE).rstrip("\n")
    return "\n".join([body, *parts, agent_compaction.WORK_RECORD_CLOSE])


def summarized(entries):
    """Whether the run's last summary is among these newest entries of its
    log. It holds the goal and the decisions of all that came before, so it
    is looked for (TAIL_PAGES) even where newer results fill the room."""
    return any((entry.get("content") or "").startswith(agent_compaction.RUN_SUMMARY_OPEN)
               for entry in entries if entry.get("kind") == "context")
