"""consens' own end of the line in a process of its own, for storm.mjs and endurance by hand.

    venv/bin/python tests/connect/real_server.py <port> <state file> [lines]

The state file keeps the connected computers over a restart, as the database
does. Nothing of it talks to a real service. Prints one line of JSON when it is
ready: the tokens and ids of the computers, and its own process number.
"""
import json
import os
from pathlib import Path
import pickle
import sys
from types import SimpleNamespace

os.environ["UNIT_TEST_MODE"] = "1"
ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

import conftest  # noqa: E402,F401  (the environment of the tests, before the app)
import pytest  # noqa: E402
import uvicorn  # noqa: E402
from fastapi import FastAPI  # noqa: E402

from app.api.routers import connect  # noqa: E402
from app.core.rate_limit import api_uid_limiter, limiter  # noqa: E402
from app.services import connect_access  # noqa: E402
from app.services.agent_memory import FirestoreAgentMemoryRepository  # noqa: E402
from app.services.connect_devices import FirestoreConnectDevices  # noqa: E402
from test_chat_history import FakeChatDatabase  # noqa: E402

for name in ("CONNECT_ACCESS", "CONNECT_CLAUDE", "CONNECT_CHATGPT"):
    os.environ[name] = "all"
port, state, lines = int(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 1
patch = pytest.MonkeyPatch()
database = FakeChatDatabase()
if state.exists():
    computers, database.documents = pickle.loads(state.read_bytes())
devices = FirestoreConnectDevices(database)
if not state.exists():
    computers = []
    for index in range(lines):
        uid = f"person-{index}"
        _, code = devices.create_pairing(uid)
        _, device, token = devices.pair(code, name="Test", platform="mac", arch="arm64", version="1.0.0")
        computers.append({"uid": uid, "id": device["id"], "token": token})
    state.write_bytes(pickle.dumps((computers, database.documents)))
limiter.enabled = False
patch.setattr(api_uid_limiter, "check", lambda *args, **kwargs: None)
patch.setattr(connect, "devices", devices)
patch.setattr(connect, "db_firestore", database)
patch.setattr(connect, "memory_repository", FirestoreAgentMemoryRepository(database))
patch.setattr(connect, "get_user_tier", lambda uid: "free")
patch.setattr(connect, "refresh_account_status", lambda uid: None)
patch.setattr(connect, "verify_user_token", lambda token: token)
patch.setattr(connect, "account_status", SimpleNamespace(ensure_active=lambda uid: None))
patch.setattr(connect_access, "is_user_admin", lambda uid: False)
patch.setattr(connect_access, "is_connect_tester", lambda uid: False)
app = FastAPI()
app.include_router(connect.router)


class Server(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets)
        print(json.dumps({"pid": os.getpid(), "computers": computers}), flush=True)

    def handle_exit(self, sig, frame):
        connect.hub.begin_shutdown()
        super().handle_exit(sig, frame)


Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", lifespan="off", timeout_graceful_shutdown=2)).run()
