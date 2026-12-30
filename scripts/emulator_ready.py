"""Let the tests of a browser or rules run begin only on their own emulator.

Firebase starts the test command as soon as anything answers on the Firestore
port. When another launcher took the port in that moment, the run's own
emulator dies of it and the tests would talk to the other one. dev.ps1 puts
this in front of the test command: it reads the log Firebase writes for the
emulator it started, and dev.ps1 joins the queue again on ``TAKEN``.

Exit code: 0 the tests may begin, 75 the port went to someone else.
"""
from __future__ import annotations

from pathlib import Path
import sys
import time

LOG = Path("firestore-debug.log")
# dev.ps1 looks for this line.
TAKEN = "[emulator] The Firestore port went to another process before the tests started."
PATIENCE = 15.0


def state(text: str) -> str:
    if "BindException" in text or "Address already in use" in text:
        return "taken"
    return "ready" if "API endpoint:" in text else ""


def wait(log: Path = LOG, patience: float = PATIENCE) -> int:
    until = time.monotonic() + patience
    while True:
        try:
            found = state(log.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            found = ""
        if found == "taken":
            print(TAKEN, flush=True)
            return 75
        if found:
            return 0
        if time.monotonic() >= until:
            # Another version of the emulator may word its start differently. That is no reason to refuse the tests.
            print(f"[emulator] {log} names neither a start nor a taken port; the tests begin.", flush=True)
            return 0
        time.sleep(0.1)


if __name__ == "__main__":
    sys.exit(wait())
