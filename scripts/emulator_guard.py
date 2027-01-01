"""End a browser or rules run that nobody can end any more (dev.ps1 starts this).

Only one such run fits on a computer, so one that is left over holds up all
the others. Two things count as left over:

* dev.ps1 is gone. Killed hard, it takes its lock along but not always the
  emulator, which has a process group of its own and keeps the port.
* No test began or ended for ``patience`` minutes, as in a measuring setup that
  waits for a chat that is over. How long a run takes in total does not matter.

The parent of dev.ps1 is no sign of either: a run started with ``&`` loses it
at once while its chat goes on.

dev.ps1 holds the other end of stdin. It writes ``done`` when the run is over;
the pipe ending without that means that dev.ps1 was killed. What is printed
here is the reason dev.ps1 shows for a run that was ended.

Usage: emulator_guard.py <pid of dev.ps1> <patience in minutes> <file that grows with the tests>
"""
from __future__ import annotations

import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time

WINDOWS = os.name == "nt"
LOOK = 2.0
# For Firebase to stop its emulator by itself.
GRACE = 10.0

Table = dict[int, tuple[int, str]]  # pid: (parent, when it began)


def processes() -> Table:
    if WINDOWS:
        command = ["powershell", "-NoProfile", "-Command",
                   "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.Ticks }"]
    else:
        command = ["ps", "-axo", "pid=,ppid=,lstart="]
    listed = subprocess.run(command, capture_output=True, text=True, errors="replace", env={**os.environ, "LC_ALL": "C"}).stdout
    table = {}
    for line in listed.splitlines():
        fields = line.split(None, 2)
        if len(fields) == 3:
            table[int(fields[0])] = (int(fields[1]), fields[2].strip())
    return table


def family(root: int, known: dict[int, str], table: Table) -> dict[int, str]:
    """The processes below ``root`` that are still there. ``known`` are those
    seen before: once its parent is gone, nothing else leads to a child."""
    found = {pid: began for pid, began in known.items() if table.get(pid, (0, ""))[1] == began}
    parents = {root, *found}
    while True:
        more = {pid: began for pid, (parent, began) in table.items()
                if parent in parents and pid not in found and pid not in (root, os.getpid())}
        # Windows keeps the number of a parent that is gone, and gives it out again.
        if WINDOWS and os.getpid() in table:
            own = int(table[os.getpid()][1] or 0)
            more = {pid: began for pid, began in more.items() if int(began or 0) >= own}
        if not more:
            return found
        found.update(more)
        parents = set(more)


def end(root: int, known: dict[int, str]) -> None:
    left = family(root, known, processes())
    for force in (False, True):
        for pid in left:
            try:
                # On Windows both are the hard end.
                os.kill(pid, signal.SIGKILL if force and not WINDOWS else signal.SIGTERM)
            except OSError:
                pass  # It ended by itself.
        until = time.monotonic() + GRACE
        while left and time.monotonic() < until:
            time.sleep(0.2)
            left = family(root, left, processes())
        if not left:
            return


def size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return -1


def unfinished(path: Path) -> list[str]:
    """The tests that began and did not end (tests/e2e/conftest.py writes the file)."""
    running: dict[str, None] = {}
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    for line in lines:
        fields = line.split(" ", 2)
        if len(fields) == 3 and fields[1] == "start":
            running[fields[2]] = None
        elif len(fields) == 3 and fields[1] == "end":
            running.pop(fields[2], None)
    return list(running)


def watch(root: int, patience: float, progress: Path) -> None:
    told: list[str] = []
    over = threading.Event()

    def listen() -> None:
        told.append(sys.stdin.read())
        over.set()

    threading.Thread(target=listen, daemon=True).start()
    known: dict[int, str] = {}
    seen, idle, before = size(progress), 0.0, time.monotonic()
    while not over.wait(min(LOOK, patience * 15)):
        if not WINDOWS:
            known = family(root, known, processes())
        now = time.monotonic()
        # A computer that slept through the night did not wait for a test.
        idle += min(now - before, 2 * LOOK)
        before = now
        if size(progress) != seen:
            seen, idle = size(progress), 0.0
        elif idle >= patience * 60:
            running = unfinished(progress)
            print(f"Ended, so that the runs waiting for this place can start: no test began or ended for {patience:g} minutes."
                  + (f" Still running: {', '.join(running)}." if running else "")
                  + " Split a longer measurement into several tests.", flush=True)
            end(root, known)
            over.wait()
            return
    if "done" not in told[0]:
        end(root, known)


if __name__ == "__main__":
    if not WINDOWS:
        # Whoever ends the whole group of dev.ps1 must not end this as well.
        os.setsid()
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    watch(int(sys.argv[1]), float(sys.argv[2]), Path(sys.argv[3]))
