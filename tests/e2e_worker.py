"""What each process of a parallel browser run has for itself.

`pytest -n` starts the browser suite in several processes on one machine and
one Firestore emulator. Each gets its own ports for the servers it starts and
its own demo project in the emulator, because some files empty the whole
database. Without `-n` it is the plain project on the documented ports.
"""
import os

from app.core.e2e_profile import E2E_PROJECT_ID

# xdist names its processes gw0, gw1, ...; 0 is a run without them.
WORKER = int(os.environ.get("PYTEST_XDIST_WORKER", "gw-1").removeprefix("gw")) + 1
PROJECT_ID = f"{E2E_PROJECT_ID}-w{WORKER}" if WORKER else E2E_PROJECT_ID
PROJECT_ENV = dict.fromkeys(("GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "FIREBASE_PROJECT_ID"), PROJECT_ID)


def port(number: int) -> int:
    # The hundreds right behind stay free: other browser runs beside this one
    # have their ports there (E2E_PORT, E2E_PHASE4_PORT).
    return number + 1000 + 100 * WORKER if WORKER else number
