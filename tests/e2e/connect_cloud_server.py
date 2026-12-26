"""The app of connect_real_server.py for tests/e2e/test_connect_cloud_real.py, with a real
cloud computer and consens' real agent, or (CONNECT_CLOUD_REAL=dry) an agent that only
says its lines. Started by hand alone. The accounts, the database (emulator) and the
files (a folder of the test) are never the live ones, and of all computers at the
provider it reaches the one named in CONNECT_CLOUD_NAME and no other.
"""
import os
from pathlib import Path
import re
import threading
import time

NAME, REAL = os.environ["CONNECT_CLOUD_NAME"], os.environ["CONNECT_CLOUD_REAL"] == "real"
assert re.fullmatch(r"consens-test-[0-9a-f]{12}", NAME)
assert os.environ["E2E_TEST_MODE"] == "1" and Path(os.environ["AGENT_FILES_LOCAL_DIR"]).is_dir()
assert not [name for name in os.environ if name in ("AGENT_FILES_BUCKET", "GOOGLE_APPLICATION_CREDENTIALS", "RENDER_SERVICE_NAME") or name.startswith(("TELEGRAM_", "SMTP_"))]

import dotenv

if REAL:
    # Only these two ever get here, and nothing prints them.
    from tests.e2e.cloud_keys import key
    for name in ("SPRITES_TOKEN", "OPENROUTER_API_KEY"):
        os.environ[name] = key(name)
else:
    os.environ["SPRITES_TOKEN"] = "nobody"
dotenv.load_dotenv = lambda *_args, **_kwargs: False

from tests.e2e.connect_real_server import UID, app, db_firestore  # noqa: F401 - uvicorn serves it
from app.api.routers import agent
from app.services import agent_budget_config, agent_files, agent_quota, agent_vm, agent_vm_time, agent_workspace, connect_cloud

assert db_firestore.project.startswith("demo-") and os.environ["FIRESTORE_EMULATOR_HOST"].startswith("127.0.0.1:")
assert agent_files.PrivateObjects().local == os.environ["AGENT_FILES_LOCAL_DIR"]
# A base account's allowance of a day is the most the models can cost here.
db_firestore.collection("users").document(UID).update({"tier": "free"})

agent_vm.workspace_name = lambda _uid: NAME
Backend = agent_vm.SpritesBackend
sprite, request, delete = Backend._sprite, Backend._request, Backend.delete


def only_ours(self, name):
    assert name == NAME, "another computer"
    return sprite(self, name)


def only_ours_asked(self, operation, method, path, **given):
    ours = path.startswith(f"/v1/sprites/{NAME}") and path[len(f"/v1/sprites/{NAME}"):][:1] in ("", "/")
    assert ours or (method, path, given.get("json")) == ("POST", "/v1/sprites", {"name": NAME}), "another computer"
    return request(self, operation, method, path, **given)


Backend._sprite, Backend._request = only_ours, only_ours_asked
# A chat of long ago had a computer of its own, which goes with it. None had one here.
Backend.delete = lambda self, name: delete(self, name) if name == NAME else None
agent.mock_llm_enabled = lambda: False


def state():
    day = agent_quota.quota_ref(db_firestore, UID, agent_quota.period_key(agent_budget_config.get_config(db_firestore))).get().to_dict() or {}
    chats = [chat.id for chat in db_firestore.collection("users").document(UID).collection("chats").stream()]
    return {"name": agent_vm.workspace_name(UID), "project": db_firestore.project, "held": agent_workspace.held_by(db_firestore, UID),
            "hindered": connect_cloud.ConnectCloud._hindered(UID), "chats": chats,
            "micro_eur": agent_quota.spent_amount(day), "vm_seconds": agent_vm_time.used(db_firestore, UID),
            "files": len([file for file in Path(os.environ["AGENT_FILES_LOCAL_DIR"]).rglob("*") if file.is_file()])}


def folders():
    vm = agent_vm.backend()
    try:
        code, out = vm._collect(NAME, agent_vm.agent_argv(["bash", "-c", f"ls -A {agent_vm.CHATS_DIR} 2>/dev/null; true"], 20), limit=4000)
        return {"code": code, "folders": out.decode().split()}
    finally:
        vm.close()


for path, look in (("/cloud-test/state", state), ("/cloud-test/folders", folders)):
    app.add_api_route(path, look)
    app.router.routes.insert(0, app.router.routes.pop())

if not REAL:
    from fastapi.responses import StreamingResponse
    from app.services.agent_live import agent_live

    PICTURE = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201a2f0a1d50000000049454e44ae426082")

    def says(uid, order, question, _timezone, _model):
        buffer = agent_live.open(uid, order, order)

        def frame(kind, /, **data):
            agent_live.record(buffer, kind, {"type": kind, **data})

        def play():
            time.sleep(2)
            frame("activity", version=1, id="b/tool", kind="tool", name="browser", action="open", status="running", url="https://example.com/")
            time.sleep(3)
            if "sleep" in question:
                time.sleep(20)
            frame("final", response="Example Domain, https://example.org/")
            agent_live.finish(buffer)
        threading.Thread(target=play, daemon=True).start()
        return StreamingResponse(iter(()), media_type="text/event-stream")

    connect_cloud._ask = says
    connect_cloud._files = lambda: type("Files", (), {
        "list": lambda self, *_: [{"id": "9" * 32, "name": "bild.png", "mime": "image/png", "size": len(PICTURE), "width": 1, "height": 1, "kind": "vm_file"}],
        "download": lambda self, *_: ({}, PICTURE)})()
