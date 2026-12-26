"""The files an answer changed in the workspace and taking them back
(agent_changes.py), with the program that runs in the VM working on real files
(tests/connect/workspace_changes.test.mjs has what it finds, case by case)."""
import base64
import json
from pathlib import Path
import shutil
import subprocess
import threading
import time

import pytest

from app.services import agent_changes, agent_vm, agent_vm_tools, agent_workspace, chat_branches
from app.services.agent_files import AgentFiles, FileContext
from app.services.agent_vm import ExecOutcome, VMFileMissing
from app.services.llm.provider_runtime import ProviderCancelled
from test_agent_runs import AUTH, UID, api, pending, store  # noqa: F401  (fixtures)
from test_agent_vm import NAME, Agent, FakeVM, _FakeBackend, vm_loop

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")


class DiskVM(FakeVM):
    """The agent's home on a real disk. ``commands`` may map a command to a
    function, which gets the chat's folder there. ``trip``: seconds every
    request to the provider takes."""

    def __init__(self, root):
        super().__init__()
        self.root, self.trip, self.took = Path(root), 0.0, []

    def backend(self):
        self.backends += 1
        return _DiskBackend(self)

    def at(self, path):
        return self.root / path.lstrip("/")


class _DiskBackend(_FakeBackend):
    def _agents(self, path):
        return path.startswith(agent_vm.HOME + "/")

    def write_file(self, name, path, data, *, agent=True, append=False):
        if not self._agents(path):
            return super().write_file(name, path, data, agent=agent, append=append)
        time.sleep(self.vm.trip)
        self._call("write", name, path)
        file = self.vm.at(path)
        file.parent.mkdir(parents=True, exist_ok=True)
        with open(file, "ab" if append else "wb") as handle:
            handle.write(data)
        return file.stat().st_size

    def read_file(self, name, path, *, limit, agent=True):
        if not self._agents(path):
            return super().read_file(name, path, limit=limit, agent=agent)
        self._call("read", name, path)
        if not self.vm.at(path).is_file():
            raise VMFileMissing(path)
        data = self.vm.at(path).read_bytes()
        return data[:limit], len(data) <= limit

    def move_path(self, name, source, target):
        source, target = self.vm.at(source), self.vm.at(target)
        if not source.exists():
            return "missing"
        source.rename(target)
        return "moved"

    def delete_path(self, name, path, *, agent=True):
        self._call("delete_path", name, path)
        if self._agents(path):
            shutil.rmtree(self.vm.at(path), ignore_errors=True)

    def checkpoint(self, name, comment):
        time.sleep(self.vm.trip * 4)
        return super().checkpoint(name, comment)

    def exec(self, name, command, *, cwd, timeout, on_output, cancellation, agent=True):
        time.sleep(self.vm.trip)
        work = self.vm.commands.get(command)
        if not callable(work):
            return super().exec(name, command, cwd=cwd, timeout=timeout, on_output=on_output, cancellation=cancellation,
                                agent=agent)
        self._call("exec", name, command, cwd, timeout)
        work(self.vm.at(cwd))
        on_output("stdout", b"done\n")
        return ExecOutcome(exit_code=0, timed_out=False, seconds=.1)

    def _changes(self, request, on_output):
        self.vm.looks.append(request)
        if self.vm.changes == "gone":
            raise agent_vm.VMUnavailable("run", 502)
        since = time.monotonic()
        time.sleep(self.vm.trip)
        home = str(self.vm.at(agent_vm.HOME))
        moved = json.loads(json.dumps(request).replace(agent_vm.HOME, home))
        process = subprocess.Popen(["node", "--input-type=module", "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        process.stdin.write(agent_changes._input(moved))
        process.stdin.close()
        for line in process.stdout:
            on_output("stdout", line)
        code = process.wait()
        self.vm.took.append((request["do"], time.monotonic() - since))
        return ExecOutcome(exit_code=code, timed_out=False, seconds=.1)


@pytest.fixture
def disk(monkeypatch, tmp_path):
    vm = DiskVM(tmp_path / "vm")
    monkeypatch.setattr(agent_vm, "backend", vm.backend)
    monkeypatch.setattr(agent_vm, "configured", lambda: True)
    monkeypatch.setattr(agent_vm_tools.VMTools, "prewarm", lambda self, **kwargs: None)
    # A real Node looks at the folder, and on a busy computer its start alone takes seconds.
    monkeypatch.setattr(agent_changes, "WAIT_SECONDS", 60)
    monkeypatch.setenv("AGENT_FILES_LOCAL_DIR", str(tmp_path / "objects"))
    return vm


@pytest.fixture
def client(api, store, monkeypatch):
    from app.api.routers import agent_changes as routes
    monkeypatch.setattr(routes, "db_firestore", store.db)
    monkeypatch.setattr(routes, "vm_allowed", lambda uid: True)
    api[0].app.include_router(routes.router)
    return api[0]


def folder(disk, store, chat_id):
    used = store._chat_ref(UID, chat_id).get().to_dict()["agent_vm"]
    return disk.at(agent_vm.chat_dir(chat_id, used["folder"]))


def answer(store, *steps, **kwargs):
    loop = vm_loop(store, Agent([list(step) for step in steps]), **kwargs)
    list(loop.run())
    loop.vm_tools.session.closer.join(10)
    return loop, store.get_turn(UID, loop.chat_id, loop.turn_id)


def brief(turn):
    return [(file["kind"], file["path"], file["added"], file["removed"]) for file in turn["changes"]["files"]]


WRITE = ("vm_write_file", {"path": "a.txt", "content": "one\ntwo\n"})


def test_an_answer_lists_what_its_tools_and_commands_changed_and_its_lines_need_no_vm(store, disk, client):
    disk.commands["build"] = lambda here: ((here / "out.csv").write_text("1\n"), (here / "a.txt").write_text("one\n2\n"))
    loop, turn = answer(store, [WRITE], [("vm_exec", {"command": "build"})])
    assert brief(turn) == [("added", "a.txt", 2, 0), ("added", "out.csv", 1, 0)]
    assert all(file["undo"] and file["lines"] for file in turn["changes"]["files"])
    _, second = answer(store, [("vm_edit_file", {"path": "a.txt", "old_string": "2", "new_string": "two"})],
                       chat_id=loop.chat_id, request_id="two")
    assert brief(second) == [("changed", "a.txt", 1, 1)]
    calls = len(disk.calls)
    base = f"/agent/chats/{loop.chat_id}/turns/{second['id']}"
    lines = client.get(f"{base}/changes/0", headers=AUTH)
    assert lines.status_code == 200
    assert lines.json() == {"path": "a.txt", "kind": "changed", "from": "1 1", "cut": False,
                            "lines": [[" ", "one"], ["-", "2"], ["+", "two"]]}
    assert client.get(f"{base}/changes/1", headers=AUTH).json()["code"] == "changes_gone"
    assert len(disk.calls) == calls, "the VM may sleep"


def test_a_branch_shows_what_an_answer_changed_and_leaves_taking_back_to_the_original(store, disk, client):
    loop, turn = answer(store, [WRITE])
    made, _ = chat_branches.branch(store, UID, loop.chat_id)
    base = f"/agent/chats/{made['id']}/turns/{turn['id']}"
    copied = store.get_turn(UID, made["id"], turn["id"])
    assert brief(copied) == brief(turn) == [("added", "a.txt", 2, 0)]
    assert not any("undo" in file for file in copied["changes"]["files"])
    assert client.get(f"{base}/changes/0", headers=AUTH).json()["lines"] == [["+", "one"], ["+", "two"]]
    assert client.post(f"{base}/undo", headers=AUTH, json={"back": True}).json()["code"] == "undo_gone"
    store.delete_chat(UID, loop.chat_id)
    assert client.get(f"{base}/changes/0", headers=AUTH).json()["code"] == "changes_gone"


def test_a_message_that_only_reads_compares_nothing(store, disk):
    loop, turn = answer(store, [WRITE])
    disk.looks.clear()
    _, turn = answer(store, [("vm_read_file", {"path": "a.txt"})], chat_id=loop.chat_id, request_id="two")
    assert "changes" not in turn
    assert [(look["do"], look.get("drop")) for look in disk.looks] == [("begin", None), ("end", True)]


def test_a_look_that_fails_or_takes_too_long_costs_the_list_and_not_the_answer(store, disk, monkeypatch):
    disk.changes = "gone"
    _, turn = answer(store, [WRITE])
    assert turn["status"] == "completed" and "changes" not in turn
    disk.changes = None
    monkeypatch.setattr(agent_changes, "WAIT_SECONDS", .1)
    held = agent_changes.lock(NAME)
    held.acquire()
    threading.Timer(.8, held.release).start()
    _, turn = answer(store, [WRITE], request_id="two")
    assert turn["status"] == "completed" and "changes" not in turn


def test_taking_back_is_the_users_and_the_next_message_is_told(store, disk, client):
    loop, _ = answer(store, [WRITE])
    _, turn = answer(store, [("vm_write_file", {"path": "a.txt", "content": "new\n"}), ("vm_write_file", {"path": "b.txt", "content": "b\n"})],
                     chat_id=loop.chat_id, request_id="two")
    here = folder(disk, store, loop.chat_id)
    url = f"/agent/chats/{loop.chat_id}/turns/{turn['id']}/undo"
    done = client.post(url, json={"back": True}, headers=AUTH)
    assert done.status_code == 200, done.text
    assert done.json()["files"] == [{"path": "a.txt", "back": True}, {"path": "b.txt", "back": True}]
    assert (here / "a.txt").read_text() == "one\ntwo\n" and not (here / "b.txt").exists()
    saved = store.get_turn(UID, loop.chat_id, turn["id"])["changes"]["files"]
    assert [file.get("back") for file in saved] == [True, True]
    chat = store._chat_ref(UID, loop.chat_id)
    note = agent_changes.news(chat.get().to_dict()["agent_undone"])
    assert 'were taken back. The files no longer have them:\n- "a.txt"\n- "b.txt"' in note
    # One comes again before the agent heard of it: that one is no news.
    client.post(url, json={"back": False, "paths": ["b.txt"]}, headers=AUTH)
    assert (here / "b.txt").read_text() == "b\n"
    undone = chat.get().to_dict()["agent_undone"]
    assert "b.txt" not in agent_changes.news(undone)
    agent_changes.told(store, UID, loop.chat_id, undone)
    assert agent_changes.news(chat.get().to_dict()["agent_undone"]) == ""
    client.post(url, json={"back": False}, headers=AUTH)
    assert "are there again now" in agent_changes.news(chat.get().to_dict()["agent_undone"])
    assert client.post(url, json={"back": True, "paths": ["other.txt"]}, headers=AUTH).json()["code"] == "undo_gone"


def test_the_next_message_hears_of_it_once(store, disk, client, monkeypatch):
    from app.api.routers import agent as agent_router
    monkeypatch.setattr(agent_router, "vm_allowed", lambda uid: True)
    loop, turn = answer(store, [WRITE])
    chat = loop.chat_id
    client.post(f"/agent/chats/{chat}/turns/{turn['id']}/undo", json={"back": True}, headers=AUTH)
    contexts = []
    for request_id in ("after-1", "after-2"):
        payload = {"chat_id": chat, "question": "Go on.", "client_request_id": request_id, "bookmark_id": "agent_test"}
        assert client.post("/agent", json=payload, headers=AUTH).status_code == 200
        sent = store._turn_ref(UID, chat, agent_router._idempotent_turn_id(chat, request_id)).get().to_dict()
        contexts.append(sent["app_context"])
    assert ['- "a.txt"' in context for context in contexts] == [True, False]


def test_a_message_after_many_files_were_taken_back_goes_out(store, disk, client, monkeypatch):
    """The list is a part of the message's app context, which has an end: past
    it every further message of the chat was refused."""
    from app.api.routers import agent as agent_router
    monkeypatch.setattr(agent_router, "vm_allowed", lambda uid: True)

    def build(here):
        (here / "src" / "components").mkdir(parents=True)
        for number in range(150):
            (here / "src" / "components" / f"generated_component_{number:03}.tsx").write_text("x\n")
    disk.commands["build"] = build
    loop, turn = answer(store, [("vm_exec", {"command": "build"})])
    chat = loop.chat_id
    assert client.post(f"/agent/chats/{chat}/turns/{turn['id']}/undo", json={"back": True}, headers=AUTH).status_code == 200
    payload = {"chat_id": chat, "question": "Go on.", "client_request_id": "after", "bookmark_id": "agent_test"}
    sent = client.post("/agent", json=payload, headers=AUTH)
    assert sent.status_code == 200, sent.text
    context = store._turn_ref(UID, chat, agent_router._idempotent_turn_id(chat, "after")).get().to_dict()["app_context"]
    named = context.count("generated_component_")
    assert 50 < named < 150 and f"- and {150 - named} more" in context


def test_the_note_of_what_was_taken_back_keeps_to_its_room_and_names_the_newest():
    undone = {f"t{turn}": {"question": "q" * 200, "at": f"2026-12-{turn:02}", "files": [
        {"path": f"m{turn}/" + "ä" * 900, "back": turn % 2 == 0}, {"path": f"m{turn}/short.txt", "back": True}]}
        for turn in range(1, 31)}
    note = agent_changes.news(undone)
    assert len(note) <= agent_changes.NEWS_CHARS
    assert "m30/" in note and "m1/" not in note
    assert "Further files of earlier messages were taken back or brought back as well: " in note
    few = agent_changes.news({"a": {"question": "One", "at": "1", "files": [{"path": "a.txt", "back": True}]},
                              "b": {"question": "Two", "at": "2", "files": [{"path": "b.txt", "back": False}]}})
    assert few.index('"One"') < few.index("a.txt") < few.index('"Two"') < few.index("b.txt") and "more" not in few


def test_nothing_is_taken_back_under_a_working_message(store, disk, client):
    loop, turn = answer(store, [WRITE])
    url = f"/agent/chats/{loop.chat_id}/turns/{turn['id']}/undo"
    agent_workspace.claim(store, UID, loop.chat_id, "f" * 32, provider="fake")
    busy = client.post(url, json={"back": True}, headers=AUTH)
    assert busy.status_code == 409 and busy.json()["code"] == "folder_busy" and busy.json()["title"] == "Question one"
    agent_workspace.release(store, UID, "f" * 32)
    # Another chat has the workspace: its folder is not this one's.
    other, _ = pending(store, request_id="other")
    agent_workspace.claim(store, UID, other, "e" * 32, provider="fake")
    assert client.post(url, json={"back": True}, headers=AUTH).status_code == 200
    agent_workspace.release(store, UID, "e" * 32)
    disk.changes = "gone"
    assert client.post(url, json={"back": False}, headers=AUTH).json()["code"] == "workspace_unavailable"


def test_the_attachments_are_the_users_and_a_stopped_answer_has_its_list(store, disk):
    chat, _ = pending(store, request_id="first")
    store._transaction(lambda tx: tx.update(store._chat_ref(UID, chat), {"agent_lock_until": None}))
    files = AgentFiles(store.db)
    given = files.upload(UID, chat, {"name": "data.csv", "mime": "text/csv", "data": base64.b64encode(b"a,b\n1,2\n").decode()})
    context = FileContext(files, UID, chat, [given["id"]])
    loop = vm_loop(store, Agent([[WRITE], [("vm_exec", {"command": "stop"})]]), chat_id=chat, file_context=context)
    session = loop.vm_tools.session
    disk.commands["stop"] = lambda here: ((here / "half.txt").write_text("h\n"), loop.cancellation.cancel())
    with pytest.raises(ProviderCancelled):
        list(loop.run())
    session.closer.join(10)
    turn = store.get_turn(UID, loop.chat_id, loop.turn_id)
    assert turn["status"] == "failed"
    assert session.inputs and [file[1] for file in brief(turn)] == ["a.txt", "half.txt"]


def test_a_message_the_server_lost_gets_its_list_with_the_next_one(store, disk):
    loop, first = answer(store, [WRITE])
    # The server went away in the middle of a second one: nobody compared.
    chat, turn = pending(store, chat_id=loop.chat_id, request_id="two")
    here = agent_vm.chat_dir(chat, store._chat_ref(UID, chat).get().to_dict()["agent_vm"]["folder"])
    backend = disk.backend()
    agent_changes._run(backend, NAME, agent_changes._request("begin", chat, turn["id"], here), 30, None)
    disk.at(here + "/lost.txt").write_text("l\n")
    store._turn_ref(UID, chat, turn["id"]).update({"status": "failed"})
    store._chat_ref(UID, chat).update({"agent_lock_until": None})
    loop, third = answer(store, [("vm_write_file", {"path": "c.txt", "content": "c\n"})], chat_id=chat, request_id="three")
    assert brief(store.get_turn(UID, chat, turn["id"])) == [("added", "lost.txt", 1, 0)]
    assert brief(third) == [("added", "c.txt", 1, 0)]


def test_keys_are_masked_and_everything_goes_with_the_chat(store, disk, tmp_path, monkeypatch):
    from app.services import agent_secrets
    agent_secrets.remember(UID, "sk-very-secret-value", "SHOP_KEY")
    loop, turn = answer(store, [("vm_write_file", {"path": ".env", "content": "KEY=sk-very-secret-value\n"})])
    kept = [path for path in (tmp_path / "objects").rglob("*") if path.is_file()]
    stored = b"".join(path.read_bytes() for path in kept)
    assert b"KEY=" in stored and b"sk-very-secret-value" not in stored
    versions = disk.at(agent_changes.versions_dir(loop.chat_id))
    assert versions.is_dir()
    store.delete_chat(UID, loop.chat_id)
    assert not versions.exists()
    assert not [path for path in (tmp_path / "objects").rglob("*") if path.is_file()]


def test_what_the_vm_says_is_held_to_its_kinds():
    assert agent_changes.cleaned({"files": "x"}) is None
    found = agent_changes.cleaned({"files": [{"path": "a", "kind": "changed", "added": -1, "removed": True, "rights": ["644", "x"], "undo": "yes"},
                                             {"path": 3, "kind": "added"}, {"path": "b" * 2000, "kind": "added"}, {"path": "c", "kind": "odd"}],
                                   "more": "9", "project": "no", "lines": [{"lines": [["+", "x"], ["?", "y"], "z"], "from": "<b>"}]})
    assert found == {"files": [{"path": "a", "kind": "changed", "added": 0, "removed": 0, "lines": True}], "more": 1,
                     "lines": [{"lines": [["+", "x"]], "from": "", "cut": True}]}
    for project in (True, False):
        assert agent_changes.cleaned({"files": [{"path": "a", "kind": "added"}], "project": project})["project"] is project
    many = agent_changes.cleaned({"files": [{"path": f"{n}/" + "x" * 900, "kind": "added", "added": 1, "removed": 0} for n in range(200)], "more": 0})
    assert len(json.dumps(many["files"])) < 64_000 and many["more"] == 200 - len(many["files"])

