"""What this process knows of the agent runs it works on.

A run's helper sessions, its root receipt and the day's allowance are written
by the run itself (agent_sessions.py), so the process that runs it can answer
for them without asking Firestore: an open page looks at the helper entries
every few seconds while a run works and until its reviewers are done, and the
run itself would read back what it wrote a moment ago.

Only what a committed transaction held gets in here. The database stays the
truth: another process, or this one after a restart, finds nothing here and
reads it there (AgentSessionStore.delegation_view). What guards a run (the
account not being deleted, the chat still there, the run's token and lease) is
read in each of its transactions as ever; nothing here stands in for it.
"""
from __future__ import annotations

import threading
import time

# A page asks how a run ended for some seconds after its end
# (agent-delegation.js, ``settling``), a second device a little later.
ENDED_SECONDS = 120
FINAL = frozenset({"succeeded", "failed", "cancelled"})


class RunMemory:
    """One run, from the start of its loop to a little after its end."""

    def __init__(self, uid, chat_id, turn_id, run_token):
        self.key, self.run_token = (str(uid), str(chat_id), str(turn_id)), run_token
        self._lock = threading.Lock()
        self._root = {}
        self._usage = None
        # When a transaction last found the chat active and the root as in _root.
        self._checked_at = None
        self._sessions = {}
        # Sessions whose stored document is the one in _sessions: after a
        # write of unknown outcome none is, and the next one reads them.
        self._sure = set()
        self._claims = {}
        self._seq = 0
        self._hidden = False

    def saw(self, root, *, checked=False):
        """The root as a committed transaction left it."""
        with self._lock:
            self._root = dict(root)
            self._seq = max(self._seq, self._root.get("event_seq") or 0)
            if checked:
                self._checked_at = time.monotonic()

    def root(self, within=None):
        """The root as last seen, or None. ``within``: only if a transaction
        checked it and the chat in the last so many seconds."""
        with self._lock:
            if within is not None and (self._checked_at is None or time.monotonic() - self._checked_at >= within):
                return None
            return self._root or None

    def session(self, agent_id):
        """The session's stored document, or None where it must be read."""
        with self._lock:
            return self._sessions[agent_id] if agent_id in self._sure else None

    def saved(self, sessions):
        with self._lock:
            self._sessions.update(sessions)
            self._sure.update(sessions)

    def unsure(self):
        """A write of sessions failed, perhaps after it was committed."""
        with self._lock:
            self._sure.clear()

    @property
    def seq(self):
        with self._lock:
            return self._seq

    def line(self, agent_id, patch):
        """A live line of a session, for whoever looks now: the session with
        it and the run's next sequence number, None for one not saved yet.
        Not stored: the line's last state goes with the session's next status."""
        with self._lock:
            session = self._sessions.get(agent_id)
            if session is None:
                return None
            self._seq += 1
            session = self._sessions[agent_id] = {**session, **patch, "seq": self._seq}
            return session

    def claimed(self, step, receipt):
        """The ledger day and amount this process reserved for a step."""
        with self._lock:
            self._claims[step] = receipt

    def claim(self, step):
        with self._lock:
            return self._claims.get(step)

    def settled(self, step):
        with self._lock:
            self._claims.pop(step, None)

    def finished(self, status, usage):
        with self._lock:
            self._root = {**self._root, "run_status": status}
            self._usage = usage

    def hide(self):
        with self._lock:
            self._hidden = True

    def view(self):
        """(sessions by id, root, the turn's own usage), or None once hidden."""
        with self._lock:
            if self._hidden:
                return None
            return [self._sessions[key] for key in sorted(self._sessions)], self._root, self._usage


class RunMemories:
    def __init__(self, *, clock=time.monotonic):
        self._clock, self._lock, self._runs = clock, threading.Lock(), {}
        # The day's ledger of each account with a run, by its path: (uid, document, ms).
        self._ledgers = {}

    def open(self, uid, chat_id, turn_id, run_token):
        memory = RunMemory(uid, chat_id, turn_id, run_token)
        with self._lock:
            self._drop_ended()
            self._runs[memory.key] = (memory, None)
        return memory

    def close(self, memory):
        """The loop is over. One whose end was not saved is forgotten: its
        reaper ends it in the database, and only there it is told."""
        with self._lock:
            if self._runs.get(memory.key, (None,))[0] is not memory:
                return
            if (memory.root() or {}).get("run_status") in FINAL:
                self._runs[memory.key] = (memory, self._clock() + ENDED_SECONDS)
            else:
                del self._runs[memory.key]
            if not any(key[0] == memory.key[0] and until is None for key, (_, until) in self._runs.items()):
                self._ledgers = {path: kept for path, kept in self._ledgers.items() if kept[0] != memory.key[0]}

    def booked(self, uid, path, ledger):
        """The account's ledger as a run's transaction just wrote it; called
        before anyone else of this process can write it (agent_quota.account_lock)."""
        with self._lock:
            if any(key[0] == str(uid) and until is None for key, (_, until) in self._runs.items()):
                self._ledgers[path] = (str(uid), ledger, time.time_ns() // 1_000_000)

    def unbook(self, path):
        """Someone writes the ledger: from here on it must be read, unless the writer says what it holds."""
        with self._lock:
            self._ledgers.pop(path, None)

    def ledger(self, path):
        """(document, when in ms) of a running account's ledger, or None."""
        with self._lock:
            kept = self._ledgers.get(path)
        return kept[1:] if kept else None

    def of(self, uid, chat_id, turn_id, run_token=None):
        """The memory of this turn's run, of ``run_token``'s if given."""
        with self._lock:
            self._drop_ended()
            memory = self._runs.get((str(uid), str(chat_id), str(turn_id)), (None,))[0]
        return memory if memory is not None and run_token in (None, memory.run_token) else None

    def forget(self, uid, chat_id=None):
        """The chat, or the whole account, is being deleted: from here on only the database answers."""
        with self._lock:
            for key, (memory, _) in list(self._runs.items()):
                if key[0] == str(uid) and chat_id in (None, key[1]):
                    memory.hide()

    def _drop_ended(self):
        now = self._clock()
        for key in [key for key, (_, until) in self._runs.items() if until is not None and until <= now]:
            del self._runs[key]


agent_run_memory = RunMemories()
