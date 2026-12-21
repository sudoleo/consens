"""The account's workspace (agent_workspace.py): its lease,
its tools in its VM (workspace_vm/workbench, workspace_vm/browser)
and the Sprites calls behind them. The loop's use of it is in test_agent_vm.py
and test_agent_browser.py; nothing here calls Sprites or starts a browser:
the relay runs against a local echo server, browser.py's helpers without
Playwright, agent-run and setup.sh are checked as text (they ran on a test
Sprite, docs/agent-mode.md).
"""
import asyncio
from datetime import datetime, timedelta, timezone
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from app.services import agent_browser, agent_vm, agent_workspace
from app.services.agent_vm import SpritesBackend
from test_agent_runs import UID, pending, store  # noqa: F401  (fixture)
from test_agent_vm import fake_vm  # noqa: F401  (fixture)

VM_FILES = Path(agent_workspace.__file__).with_name("workspace_vm")


def load(name, kind="browser"):
    spec = importlib.util.spec_from_file_location(f"workspace_vm_{kind}_{name}", VM_FILES / kind / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# --- Lease ------------------------------------------------------------------------

def test_one_chats_message_at_a_time_and_a_lease_ends_or_expires(store):
    first, _ = pending(store)
    second, _ = pending(store, request_id="second")
    assert agent_workspace.claim(store, UID, first, "turn-1", provider="fake").restored is False
    workspace = agent_workspace.record(store.db, UID)
    assert workspace["name"] == agent_vm.workspace_name(UID) and workspace["lease"]["chat_id"] == first
    assert agent_workspace.held_by(store.db, UID) == first
    with pytest.raises(agent_workspace.WorkspaceBusy):
        agent_workspace.claim(store, UID, second, "turn-2", provider="fake")
    # The same chat's next message (one at a time per chat) takes it over.
    agent_workspace.claim(store, UID, first, "turn-3", provider="fake")
    assert agent_workspace.renew(store, UID, "turn-1") is False and agent_workspace.renew(store, UID, "turn-3")
    agent_workspace.release(store, UID, "turn-1")  # not this message's: kept
    assert agent_workspace.held_by(store.db, UID) == first
    agent_workspace.release(store, UID, "turn-3")
    assert agent_workspace.held_by(store.db, UID) is None
    agent_workspace.claim(store, UID, second, "turn-4", provider="fake")
    # Expired: blocks nobody.
    agent_workspace.ref(store.db, UID).update({"lease": {"chat_id": second, "turn_id": "turn-4",
                                                         "until": datetime.now(timezone.utc) - timedelta(seconds=1)}})
    assert agent_workspace.held_by(store.db, UID) is None
    agent_workspace.claim(store, UID, first, "turn-5", provider="fake")


def test_a_restore_is_told_once_to_every_chat_that_used_the_workspace_before(store):
    first, _ = pending(store)
    second, _ = pending(store, request_id="second")
    fresh, _ = pending(store, request_id="fresh")
    for chat in (first, second):
        agent_workspace.claim(store, UID, chat, f"turn-{chat}", provider="fake")
        agent_workspace.release(store, UID, f"turn-{chat}")
    agent_workspace.mark_restored(store, UID)
    assert agent_workspace.claim(store, UID, second, "again", provider="fake").restored is True
    agent_workspace.release(store, UID, "again")
    assert agent_workspace.claim(store, UID, second, "once-more", provider="fake").restored is False
    agent_workspace.release(store, UID, "once-more")
    # A chat that never used it has nothing to be told.
    assert agent_workspace.claim(store, UID, fresh, "new", provider="fake").restored is False


def test_a_deleted_chat_takes_no_lease(store):
    chat, _ = pending(store)
    store._chat_ref(UID, chat).update({"status": "deleting"})
    from app.services.chat_store import ChatNotFound
    with pytest.raises(ChatNotFound):
        agent_workspace.claim(store, UID, chat, "turn", provider="fake")
    assert agent_workspace.record(store.db, UID) == {}


def test_the_list_of_sign_ins_keeps_the_first_day_and_the_newest_sites(store, monkeypatch):
    from datetime import date
    noted = agent_workspace.note_sign_in(store.db, UID, "web.whatsapp.com", "WhatsApp", True, today=date(2026, 11, 2))
    assert noted == [{"site": "web.whatsapp.com", "name": "WhatsApp", "since": "2026-11-02"}]
    # Noted again later: the same session's first day, the new name.
    again = agent_workspace.note_sign_in(store.db, UID, "web.whatsapp.com", "WhatsApp Web", True, today=date(2026, 11, 5))
    assert again == [{"site": "web.whatsapp.com", "name": "WhatsApp Web", "since": "2026-11-02"}]
    # A claim keeps the list (it writes the record anew).
    chat, _ = pending(store)
    agent_workspace.claim(store, UID, chat, "turn", provider="fake")
    assert agent_workspace.sign_ins(agent_workspace.record(store.db, UID)) == again
    assert agent_workspace.sign_ins_note(again) == agent_workspace.SIGN_INS_NOTE.format(
        sites="WhatsApp Web (web.whatsapp.com, since 2026-11-02)")
    assert agent_workspace.sign_ins_note([]) == ""
    assert agent_workspace.note_sign_in(store.db, UID, "web.whatsapp.com", "", False) == []
    # The newest stay; what is not an entry is skipped.
    monkeypatch.setattr(agent_workspace, "SIGN_INS_KEPT", 2)
    for site in ("a.example", "b.example", "c.example"):
        agent_workspace.note_sign_in(store.db, UID, site, "", True)
    agent_workspace.ref(store.db, UID).update({"sign_ins": [
        *agent_workspace.record(store.db, UID)["sign_ins"], "x", {"site": ""}, {"site": "d.example", "name": 3}]})
    assert [(entry["site"], entry["name"]) for entry in agent_workspace.sign_ins(agent_workspace.record(store.db, UID))] \
        == [("b.example", "b.example"), ("c.example", "c.example"), ("d.example", "d.example")]
    agent_workspace.clear_sign_ins(store.db, UID)
    assert agent_workspace.sign_ins(agent_workspace.record(store.db, UID)) == []


def test_after_the_accounts_deletion_began_nothing_writes_its_record_again(store, fake_vm):
    """The deletion sweeps users/{uid}/chat_state once: a sign-in noted, a
    key's name, a log-out everywhere or the old browser's end after it
    would leave a record of an account that is gone. Clearing makes no
    record where there is none to clear."""
    vm = fake_vm.backend()
    agent_workspace.clear_sign_ins(store.db, UID)
    agent_workspace.delete_old_browser(store.db, UID, vm)
    assert not agent_workspace.ref(store.db, UID).get().exists
    store.db.documents[("account_deletion_jobs", UID)] = {"status": "pending", "created_at": datetime.now(timezone.utc)}
    assert agent_workspace.note_sign_in(store.db, UID, "web.whatsapp.com", "WhatsApp", True) == []
    agent_workspace.remember_values(store.db, UID, "secret_names", ["OPENAI_API_KEY"], keep=5)
    agent_workspace.clear_sign_ins(store.db, UID)
    agent_workspace.delete_old_browser(store.db, UID, vm)
    assert not agent_workspace.ref(store.db, UID).get().exists


# --- Tools in the VMs -----------------------------------------------------------------

def test_the_vms_tools_are_lf_and_their_version_follows_their_bytes_and_rules(monkeypatch):
    """One VM: the agent's tools and the browser's in one
    folder, one version, which the network rules are part of."""
    tools = agent_workspace.tool_files()
    assert set(tools) == {"agent-run", "nouserns.py", "setup.sh", "app_tunnel.py", "browser.py", "cdp.py",
                          "display.sh", "harden.sh", "install.sh", "openbox-menu.xml", "openbox-rc.xml",
                          "policy.json", "relay.py", "xsocket.py"}
    assert all(b"\r\n" not in data for data in tools.values())
    assert agent_workspace.VERSION == agent_workspace._version() and len(agent_workspace.VERSION) == 16
    monkeypatch.setattr(agent_vm, "RULES", [{"domain": "*", "action": "allow"}])
    assert agent_workspace._version() != agent_workspace.VERSION
    # The browser's installation, its helper and the relay name the same marker.
    marker = "setup-done-2"
    assert all(marker in tools[name].decode() for name in ("install.sh", "browser.py", "relay.py"))
    # Nothing of the two-VM layout's tunnel is left (its tunnel.py; the way
    # to an app in the user's browser is app_tunnel.py, another tool).
    assert not [name for name, data in tools.items()
                if re.search(rb"(?<![A-Za-z_])tunnel\.py", data) and name != "setup.sh"]


def test_the_agent_runs_as_its_own_user_without_the_providers_socket():
    """agent-run: a mount
    namespace of its own hides the management socket, the checkpoints and
    the logs, and gives the agent a /tmp of its own; then
    the agent's user with no way back to root. Checked as text here; on a
    test Sprite it ran (docs/agent-mode.md)."""
    run = agent_workspace.tool_files()["agent-run"].decode()
    assert "unshare --mount --propagation private" in run
    assert "mount --bind /dev/null /.sprite/api.sock || exit 125" in run
    assert "/.sprite/checkpoints /.sprite/logs" in run and "mount -t tmpfs -o ro" in run
    # Its own /tmp, root's folder above it: the screen's sockets and locks in
    # the real /tmp are out of its reach.
    assert "tmp=/var/lib/consens/agent-tmp" in run
    assert '[ -d "$tmp" ] && [ ! -L "$tmp" ] || exit 125' in run and 'mount --bind "$tmp" /tmp || exit 125' in run
    assert run.index('mount --bind "$tmp" /tmp') < run.index("setpriv --reuid")
    assert '--reuid="$user" --regid="$user" --init-groups --no-new-privs' in run
    # No user namespaces (the seccomp filter execs setpriv,
    # so it holds from before the agent's user on), and the user's browser
    # goes first when memory or the processor run short.
    assert 'exec /usr/bin/python3 -I "$here/nouserns.py" \\\n    setpriv --reuid=' in run
    assert run.index("echo 800 >/proc/self/oom_score_adj") < run.index("exec /usr/bin/python3")
    assert "renice -n 10 -p $$" in run
    assert "/usr/bin/env -i HOME=" in run and 'timeout --kill-after=5 "$seconds"' in run
    # Never in the provider's namespace: there it would hide the socket from the provider too.
    assert 'readlink /proc/self/ns/mnt)" = "$(readlink /proc/1/ns/mnt)' in run
    assert "user=agent" in run and f"home={agent_vm.HOME}" in run
    assert agent_vm.agent_argv(["ls"], 30, "/home/agent/x") == ["sudo", "-n", "/bin/bash", agent_vm.AGENT_RUN, "30",
                                                                "/home/agent/x", "ls"]
    # Each of its processes says what started it: what a command left goes
    # with its message, a terminal's and a background process's stay.
    assert 'CONSENS_RUN="$kind" PATH=' in run and "kind=command" in run
    assert run.index("kind=terminal") < run.index("kind=process") < run.index('--inside "$term" "$kind" "$@"')
    assert agent_vm.agent_argv(["ls"], 30, lasting=True)[4:6] == ["--process", "30"]
    setup = agent_workspace.tool_files()["setup.sh"].decode()
    assert f"--uid {agent_vm.AGENT_UID}" in setup.replace('"$uid"', str(agent_vm.AGENT_UID))
    assert 'gpasswd -d "$user" sudo' in setup and 'chmod 750 "$legacy"' in setup and 'chmod 700 "$home"' in setup
    assert 'install -d -o root -g root -m 0755 "$state"' in setup
    assert 'install -d -o "$user" -g "$user" -m 1777 "$tmp"' in setup and "tmp=$state/agent-tmp" in setup
    # Once: the agent's files out of the provider's home.
    for moved in ('move "$legacy/chats" "$home/chats"', 'move "$legacy/NOTES.md" "$home/NOTES.md"',
                  'move "$legacy/repos" "$home/repos"'):
        assert moved in setup


def test_the_move_onto_one_computer_happens_once_and_never_ends_the_browser_again():
    """The browser runs here, as the provider's user: what
    older layouts left (a browser and its screen, the gateway, the tunnel,
    the agent's processes that share the real /tmp) goes once, behind a
    marker on the VM's disk. Ending Chrome and openbox by name with every new
    version would end the user's browser at each deploy."""
    setup = agent_workspace.tool_files()["setup.sh"].decode()
    once = setup[setup.index('if [ ! -e "$merged" ]; then'):setup.index('  touch "$merged"\nfi')]
    assert "merged=$state/one-computer" in setup
    for step in ("pkill -KILL -u sprite -f '/opt/google/chrome/|google-chrome|cdp\\.py'",
                 "pkill -KILL -u sprite -x openbox", 'pkill -KILL -u "$user"',
                 'rm -rf "$legacy/.consens/browser" "$legacy/.local/bin/browser" /usr/local/lib/consens/tunnel.py',
                 "find /tmp -maxdepth 1 -user sprite \\( -name 'playwright*'"):
        assert step in once
    rest = setup.replace(once, "")
    assert "openbox" not in rest.split("tools() {")[0] and "/opt/google/chrome/" not in rest
    assert not [line for line in rest.splitlines() if line.strip().startswith("pkill") and "sprite" in line
                and "processes" not in line]
    # The browser's current tools are never deleted (they lie in the same folder).
    assert "for old in gateway.py ref-count setup-done-2 setup.lock pause.lock tunnel.py; do" in once
    assert not [line for line in setup.splitlines() if line.lstrip().startswith(("rm", "for old"))
                and ("browser.py" in line or "display.sh" in line or "cdp.py" in line)]


def test_pyenv_skips_the_providers_runtimes_where_a_project_names_a_missing_python(tmp_path):
    """A repository's .python-version naming a Python the workspace lacks
    (3.12 beside its 3.13) sent pyenv in a loop through /.sprite/bin/python3
    until the command's limit (measured on a Sprite: every python, pip and
    pytest in that folder timed out). Every login shell gets
    _PYENV_SHIM_PATHS_<NAME> for each runtime there that hands over to pyenv,
    and only for those; with them python3 answered in 0.3 s. In a real bash."""
    setup = agent_workspace.tool_files()["setup.sh"].decode()
    block = setup[setup.index("runtimes=/.sprite/bin\n"):setup.index("chmod 644 /etc/profile.d/consens-pyenv.sh")]
    assert block.rstrip().endswith("done > /etc/profile.d/consens-pyenv.sh")
    found = shutil.which("bash")
    if not found:
        pytest.skip("no bash")
    runtimes = tmp_path / "bin"
    runtimes.mkdir()
    pyenv_shim = '#!/bin/bash\nexec "$PYENV_ROOT/shims/$(basename "$0")" "$@"\n'
    for name in ("python3", "pip", "pipenv"):
        (runtimes / name).write_text(pyenv_shim)
    (runtimes / "node").write_text('#!/bin/bash\nexec "$NVM_DIR/node" "$@"\n')
    profile = tmp_path / "consens-pyenv.sh"
    script = (block.replace("/.sprite/bin", runtimes.as_posix())
              .replace("/etc/profile.d/consens-pyenv.sh", profile.as_posix()))
    subprocess.run([found, "-euc", script], check=True)
    folder = runtimes.as_posix()
    assert sorted(profile.read_text().splitlines()) == [f"export _PYENV_SHIM_PATHS_PIP={folder}",
                                                        f"export _PYENV_SHIM_PATHS_PIPENV={folder}",
                                                        f"export _PYENV_SHIM_PATHS_PYTHON3={folder}"]


def test_every_workspace_gets_ripgrep_and_chrome_and_loses_the_old_screen():
    """setup.sh (ran on a test Sprite 2026-10-28, docs/agent-mode.md):
    ripgrep from the Ubuntu mirrors and Chrome from Google's server, each only
    when missing and without questions; the old layout's screen and VNC
    server purged where installed, Chrome and the window manager kept (the
    browser runs here). A failed install never fails the
    setup (the agent's user does not depend on it)."""
    setup = agent_workspace.tool_files()["setup.sh"].decode()
    assert "export DEBIAN_FRONTEND=noninteractive" in setup and " -y -qq " in setup
    assert "if ! command -v rg " in setup and "apt_get install --no-install-recommends ripgrep poppler-utils" in setup
    # pdftotext for the PDFs the agent reads (DeepSeek's feedback).
    assert "! command -v pdftotext" in setup
    assert "if ! command -v google-chrome " in setup
    # Google's apt source never stays: an apt run for the agent never updates the browser's Chrome.
    assert 'repo_add_once="false"' in setup and "> /etc/default/google-chrome" in setup
    assert "rm -f /etc/apt/sources.list.d/google-chrome.list" in setup
    tools = setup[setup.index("tools() {"):setup.index("\ntools ||")]
    assert tools.count("no_chrome_source") == 2 and tools.index("no_chrome_source") < tools.index("apt_get update")
    assert "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb" in setup
    # Downloaded where only root can open it.
    assert 'download=$(mktemp -d)' in setup and 'apt_get install "$download/chrome.deb"' in setup
    assert "for package in xvfb x11vnc; do" in setup and 'if installed "$package"' in setup
    assert "apt_get purge $old" in setup
    assert not [line for line in setup.splitlines() if "purge" in line and "chrome" in line.lower()]
    assert 'tools || echo "setup: a tool could not be installed' in setup


def test_a_new_version_opens_the_network_writes_the_tools_and_runs_the_setup(fake_vm):
    """prepare: the VM's rules are the open web without
    Fly.io's network, set with each new version before the setup, which
    needs them for Chrome's download; up to date it touches nothing. A
    failed setup leaves the version unwritten, so it runs again."""
    from app.services.llm.provider_runtime import ProviderCancelled
    from test_agent_vm import SETUP
    name = agent_vm.workspace_name(UID)
    fake_vm.vms[name] = {"files": {}, "checkpoints": [], "policy": [{"domain": "pypi.org", "action": "allow"}]}
    backend = fake_vm.backend()
    assert agent_workspace.prepare(backend, name) is True
    assert fake_vm.vms[name]["policy"] == agent_vm.RULES
    assert agent_vm.RULES[:2] == [{"domain": "*.internal", "action": "deny"}, {"domain": "*.flycast", "action": "deny"}]
    operations = [call[0] for call in fake_vm.calls if call[0] in {"policy", "write", "exec"}]
    assert operations[0] == "policy" and operations.index("exec") > operations.index("write")
    assert set(fake_vm.vms[name]["files"]) >= {f"{agent_workspace.WORKSPACE_DIR}/{file}"
                                              for file in agent_workspace.tool_files()}
    # Up to date: the policy is not touched.
    fake_vm.calls.clear()
    assert agent_workspace.prepare(backend, name) is False
    assert not [call for call in fake_vm.calls if call[0] in {"get_policy", "policy", "exec"}]
    del fake_vm.vms[name]["files"][agent_workspace.VERSION_PATH]
    fake_vm.commands[SETUP] = ([("stderr", b"useradd: failed\n")], 1, .5)
    with pytest.raises(agent_vm.VMUnavailable):
        agent_workspace.prepare(backend, name)
    assert agent_workspace.VERSION_PATH not in fake_vm.vms[name]["files"]
    stopped = fake_vm.backend()

    def stop(*args, **kwargs):
        raise ProviderCancelled()
    stopped.exec = stop
    with pytest.raises(ProviderCancelled):
        agent_workspace.prepare(stopped, name)
    assert agent_workspace.VERSION_PATH not in fake_vm.vms[name]["files"]


def test_the_takeover_expires_unless_the_view_refreshes_it(tmp_path, monkeypatch):
    browser = load("browser")
    control = tmp_path / "control.json"
    monkeypatch.setattr(browser, "CONTROL", str(control))
    assert browser.user_control() is False
    control.write_bytes(agent_workspace.control_payload("user", now=1000.0))
    monkeypatch.setattr(browser.time, "time", lambda: 1000.0 + agent_workspace.CONTROL_SECONDS - 1)
    assert browser.user_control() is True
    monkeypatch.setattr(browser.time, "time", lambda: 1000.0 + agent_workspace.CONTROL_SECONDS + 1)
    assert browser.user_control() is False
    control.write_bytes(agent_workspace.control_payload("agent"))
    assert browser.user_control() is False and json.loads(control.read_text())["holder"] == "agent"
    control.write_text("not json")
    assert browser.user_control() is False


def run_helper(browser, monkeypatch, capsys, request, awake=None):
    """One call of browser.py in this process (no resident helper runs)."""
    import io
    monkeypatch.setattr(browser.sys, "stdin", type("In", (), {"buffer": io.BytesIO(json.dumps(request).encode())})())
    monkeypatch.setattr(browser, "stay_awake", lambda: (awake if awake is not None else []).append(True))
    monkeypatch.setattr(browser, "through_server", lambda request: None)
    assert browser.main() == 0
    answer = json.loads(capsys.readouterr().out)
    # For the server's log: the helper's own seconds, and not the resident helper's answer.
    seconds, served = answer.pop("seconds", None), answer.pop("served", None)
    assert (isinstance(seconds, float) and served is False) or answer["status"] == "failed"
    # For the server's safety rules (workspace_guard.py): the VM's network
    # counters (None without /proc, as here) and its Chrome policy's fingerprint.
    assert "net" in answer and isinstance(answer.pop("policy"), str)
    answer.pop("net")
    return answer


def test_every_call_holds_the_browser_vm_awake_for_ten_minutes(monkeypatch, capsys):
    """Measured 2026-10-29: without a command the VM froze 46 of 60 seconds,
    and a game on foony.com went offline between two of the agent's moves.
    Each call, also a refused one, renews an expiring Tasks API hold (like
    agent_vm_processes); with it the test VM stayed awake through 60 idle
    seconds."""
    browser = load("browser")
    awake = []
    assert run_helper(browser, monkeypatch, capsys, {"action": "rm -rf /"}, awake)["status"] == "refused"
    assert awake == [True]
    fresh, ran = load("browser"), []
    monkeypatch.setattr(fresh.subprocess, "run", lambda argv, **kwargs: ran.append(argv))
    fresh.stay_awake()
    [argv] = ran
    assert argv[:5] == ["curl", "-s", "--max-time", "5", "--unix-socket"] and argv[5] == "/.sprite/api.sock"
    assert f"http://sprite/v1/tasks/{fresh.AWAKE_TASK}" in argv and json.loads(argv[-1]) == {"expire": "10m"}

    def unreachable(argv, **kwargs):
        raise OSError("no curl")
    # No hold API reachable (a test machine): the call answers all the same.
    monkeypatch.setattr(fresh.subprocess, "run", unreachable)
    fresh.stay_awake()


def test_the_helper_adds_the_picture_after_an_action_only_when_asked():
    """screenshot_after: the action's answer and then the
    picture of the page, with its size for click and drag."""
    browser = load("browser")

    class Page:
        def screenshot(self, type):
            return b"png-bytes"

        def evaluate(self, script):
            return [1280, 720]
    answer = {"text": "Clicked e4."}
    assert browser.with_picture(Page(), {"action": "click"}, answer) is answer
    pictured = browser.with_picture(Page(), {"action": "click", "screenshot_after": True}, answer)
    assert pictured["text"] == "Clicked e4.\nPicture: 1280x720 pixels, the x,y that click and drag take."
    assert pictured["png"] == "cG5nLWJ5dGVz"


def test_the_helpers_page_picture_is_chromes_scaled_viewport_or_nothing():
    """An opened page's card: Chrome scales the visible
    part of the page to PREVIEW_WIDTH itself; a browser that gives none
    costs the card its picture, never the step."""
    browser = load("browser")
    sent = []

    class Session:
        def send(self, method, params):
            sent.append((method, params))
            return {"data": "/9j/AAA="}

        def detach(self):
            sent.append("detached")

    class Context:
        def new_cdp_session(self, page):
            return Session()

    class Page:
        context = Context()

        def evaluate(self, script):
            return [0, 640, 1280, 800]
    assert browser.preview(Page()) == "/9j/AAA="
    [(method, params), detached] = sent
    assert method == "Page.captureScreenshot" and params["format"] == "jpeg" and detached == "detached"
    assert params["clip"] == {"x": 0, "y": 640, "width": 1280, "height": 800, "scale": browser.PREVIEW_WIDTH / 1280}

    class Broken(Page):
        def evaluate(self, script):
            raise RuntimeError("Target closed")
    assert browser.preview(Broken()) == ""


def test_opening_the_workspace_sets_its_network_rules_with_a_new_version_only(fake_vm, store):
    """Setting the rules at every opening of the browser is a request that
    waits while the VM wakes; in Prod one ran into its limit and the browser
    was off for the message. They only change with a new version, which
    sets them (the rules are part of VERSION)."""
    backend = fake_vm.backend()
    name = agent_workspace.open_workspace(backend, UID, db=store.db)
    assert name == agent_vm.workspace_name(UID)
    assert fake_vm.vms[name]["policy"] == agent_vm.RULES
    assert [call for call in fake_vm.calls if call[0] == "policy"] == [("policy", name)]
    # Current: no policy request, so a failing one costs nothing.
    fake_vm.fail.add("policy")
    agent_workspace.open_workspace(backend, UID, db=store.db)
    assert len([call for call in fake_vm.calls if call[0] == "policy"]) == 1


def test_the_browser_vm_of_before_goes_once_with_its_sign_ins(fake_vm, store, monkeypatch):
    """The sign-ins are made again once: a record that names the old
    browser VM (agent_vm.old_browser_name) has it deleted when the
    workspace opens, then forgets it and the list of sign-ins; a record
    without one costs no deletion."""
    monkeypatch.setattr(agent_workspace, "_retired", set())
    old = agent_vm.old_browser_name(UID)
    fake_vm.vms[old] = {"files": {}, "checkpoints": []}
    agent_workspace.ref(store.db, UID).set({"name": agent_vm.workspace_name(UID), "browser": old,
                                            "sign_ins": [{"site": "web.whatsapp.com", "name": "WhatsApp",
                                                          "since": "2026-11-02"}]})
    backend = fake_vm.backend()
    agent_workspace.open_workspace(backend, UID, db=store.db)
    assert old not in fake_vm.vms and ("delete", old) in fake_vm.calls
    record = agent_workspace.record(store.db, UID)
    assert not record.get("browser") and agent_workspace.sign_ins(record) == []
    # Once per process; and a failing deletion is tried at the next start.
    fake_vm.calls.clear()
    agent_workspace.open_workspace(backend, UID, db=store.db)
    assert not [call for call in fake_vm.calls if call[0] == "delete"]
    monkeypatch.setattr(agent_workspace, "_retired", set())
    agent_workspace.ref(store.db, UID).set({"browser": old}, merge=True)
    fake_vm.fail.add("delete")
    agent_workspace.open_workspace(backend, UID, db=store.db)
    assert agent_workspace.record(store.db, UID)["browser"] == old and UID not in agent_workspace._retired


def test_the_browser_helper_takes_one_typed_action_and_refuses_while_the_user_has_it(tmp_path, monkeypatch, capsys):
    """browser.py in the workspace: JSON in, JSON out, no shell. While the
    user has the browser it acts on nothing; an upload takes only a file the
    server put into its folder for the call."""
    browser = load("browser")
    control = tmp_path / "control.json"
    control.write_bytes(agent_workspace.control_payload("user"))
    monkeypatch.setattr(browser, "CONTROL", str(control))
    started = []
    monkeypatch.setattr(browser, "ensure_browser", lambda: started.append(True))
    assert run_helper(browser, monkeypatch, capsys, {"action": "click", "ref": "e3"})["status"] == "user"
    assert started == []
    assert run_helper(browser, monkeypatch, capsys, {"action": "rm -rf /"}) == {
        "status": "refused", "text": "Unknown action rm -rf /."}
    # "warm" is the server's own start of the browser (agent_browser._warm),
    # "rest" its end of a message: never one of the
    # agent's actions, and neither reads anything of the pages.
    assert browser.ACTIONS == set(agent_browser.ACTIONS) | {"warm", "rest"} and "warm" not in browser.ACTING
    assert browser.SERVER_ACTIONS == {"warm", "rest"} and not browser.SERVER_ACTIONS & browser.ACTING
    assert run_helper(browser, monkeypatch, capsys, {"action": "warm"})["text"] == ""
    assert started == [True]
    assert set(browser.KEYS) == set(agent_browser.KEYS)
    with pytest.raises(browser.Refused, match="missing"):
        browser.act(None, None, "upload", {"ref": "e1", "file": "/etc/passwd"})
    with pytest.raises(browser.Refused, match="no ref"):
        browser.element(None, "e1; drop")


def test_the_workbench_no_longer_freezes_at_a_takeover():
    """A takeover freezes nothing of the workbench: the agent's dev server
    must answer the browser meanwhile. setup.sh ends a pause.py of an older
    layout still running and thaws what it froze; agent-run joins no cgroup."""
    setup = (agent_workspace._FILES / "workbench" / "setup.sh").read_text()
    assert 'pkill -KILL -f "$legacy/.consens/workspace/pause.py"' in setup
    assert 'echo 0 > "$group/cgroup.freeze"' in setup and 'pkill -CONT -u "$user"' in setup
    run = (agent_workspace._FILES / "workbench" / "agent-run").read_text()
    assert "cgroup.procs" not in run
    assert not hasattr(agent_workspace, "PAUSE_COMMAND") and not hasattr(agent_workspace, "CONTROL_PATH")


def test_the_record_says_whether_the_user_has_the_browser(store):
    agent_workspace.record_for_view(store, UID, provider="fake")
    assert agent_workspace.user_has_browser(store.db, UID) is False
    for control, held in (({"holder": "user", "until": 2000.0}, True), ({"holder": "user", "until": 1000.0}, False),
                          ({"holder": "agent", "until": 0}, False), ({"holder": "user", "until": "soon"}, False),
                          ("user", False)):
        agent_workspace.ref(store.db, UID).update({"control": control})
        assert agent_workspace.user_has_browser(store.db, UID, now=1500.0) is held


def test_long_pages_are_read_in_pieces():
    browser = load("browser")
    lines = [f"[e{n}] link \"{'x' * 40}\"" for n in range(1, 401)]
    shown, rest = browser.paged(lines, 0, 1000)
    assert shown == lines[:len(shown)] and sum(len(line) + 1 for line in shown) <= 1000 and rest == 400 - len(shown)
    later, left = browser.paged(lines, len(shown), 1000)
    assert later[0] == lines[len(shown)]
    # A single line over the limit is still shown.
    assert browser.paged(["y" * 5000], 0, 1000) == (["y" * 5000], 0)


class FakePage:
    """A page as browser.py sees it through Playwright: its title and
    address, its context's cookies, and the answers of its two scripts
    (read's SNAPSHOT_JS, find's FIND_JS). The scripts themselves run in
    tests/js/workspace-browser-refs.test.mjs."""

    def __init__(self, browser, url="https://shop.example/cart", cookies=(), lines=(), found=None):
        self.browser, self.url, self.lines, self.found = browser, url, list(lines), found
        self.scripts, self.asked = [], []
        # The page is its own main frame here, without frames of its own.
        self.main_frame, self.child_frames = self, []
        self.frames = [self]
        page = self

        class Context:
            def cookies(self, urls):
                page.asked.append(urls)
                if isinstance(cookies, Exception):
                    raise cookies
                return list(cookies)
        self.context = Context()

    def title(self):
        return "Shop"

    def evaluate(self, script, arg=None):
        if script == self.browser.SNAPSHOT_JS:
            self.scripts.append(("read", arg))
            given = sum(1 for line in self.lines if line.startswith("[e"))
            return {"lines": self.lines, "count": arg + given}
        if script == self.browser.FIND_JS:
            self.scripts.append(("find", arg))
            return self.found
        raise AssertionError(script)


def test_typing_with_enter_presses_it_on_the_keyboard_not_on_the_field():
    """Pressed on the field, Enter waited 30 s while Wikipedia's
    suggestion list covered it; the keyboard presses it at once, the field
    has the focus after fill."""
    browser = load("browser")
    done = []

    class Field:
        first = None

        def count(self):
            return 1

        def evaluate(self, script):
            return False

        def fill(self, text, timeout):
            done.append(("fill", text))

        def press(self, key, **kwargs):
            raise AssertionError("pressed on the field")
    Field.first = Field()

    class Page:
        keyboard = type("Keyboard", (), {"press": staticmethod(lambda key: done.append(("key", key)))})()

        @property
        def main_frame(self):
            return self

        @property
        def frames(self):
            return [self]

        def locator(self, selector):
            return Field()
    said = browser.act(None, Page(), "type", {"ref": "e7", "text": "Paris", "enter": True})
    assert done == [("fill", "Paris"), ("key", "Enter")] and said == "Typed into e7 and pressed Enter."


SESSION_COOKIE = {"name": "sid", "value": "s3cr3t-session-value", "domain": "shop.example", "path": "/"}


def test_the_page_head_says_whether_the_browser_holds_sign_in_data_for_the_site(tmp_path, monkeypatch):
    """Yes or no from the context's cookies for the page's
    address, never a cookie's name, value or their number."""
    browser = load("browser")
    monkeypatch.setattr(browser, "REF_COUNTER", str(tmp_path / "ref-count"))
    signed = FakePage(browser, cookies=[SESSION_COOKIE, {**SESSION_COOKIE, "name": "csrf", "value": "t0k3n"}])
    head = browser.header(signed)
    assert head == ('Page: "Shop"\nURL: https://shop.example/cart\nCookies saved for this site: yes')
    assert signed.asked == [["https://shop.example/cart"]]
    assert not any(secret in head for secret in ("sid", "s3cr3t", "csrf", "t0k3n", "2"))
    assert browser.header(FakePage(browser)).endswith("\nCookies saved for this site: no")
    # No web address, or cookies it cannot read: no line rather than a guess.
    blank = FakePage(browser, url="about:blank", cookies=[SESSION_COOKIE])
    assert browser.header(blank) == 'Page: "Shop"\nURL: about:blank' and blank.asked == []
    assert "sign-in" not in browser.header(FakePage(browser, cookies=RuntimeError("cdp")))
    # Every page head carries it: read, text, find.
    page = FakePage(browser, cookies=[SESSION_COOKIE], lines=['[e1] link "More"'],
                    found={"total": 0, "matches": []})
    assert "Cookies saved for this site: yes" in browser.read_text(page)
    assert "Cookies saved for this site: yes" in browser.find_text(page, "price")


def test_find_lists_the_places_of_a_text_with_reads_refs(tmp_path, monkeypatch):
    """find: read numbers the page first, with the same
    counter, so a ref find names is the one read gives; up to FIND_MATCHES
    places, each with the page around it."""
    browser = load("browser")
    monkeypatch.setattr(browser, "REF_COUNTER", str(tmp_path / "ref-count"))
    (tmp_path / "ref-count").write_text("7")
    lines = ['heading "Prices"', '[e8] link "Sale price list"', '[e9] button "Buy"', "frame https://ads.example"]
    found = {"total": 2, "matches": [{"snippet": "Prices", "ref": ""}, {"snippet": "Sale price list", "ref": "e8"}]}
    page = FakePage(browser, lines=lines, found=found)
    text = browser.find_text(page, "price")
    assert page.scripts == [("read", 7), ("find", {"query": "price", "refs": ["e8", "e9"],
                                                   "limit": browser.FIND_MATCHES, "around": browser.FIND_AROUND})]
    assert (tmp_path / "ref-count").read_text() == "9"
    assert text.split("\n")[3:] == ['2 matches for "price":', '"Prices"', '[e8] "Sale price list"']
    # More places than it lists: it says how many there are.
    many = {"total": 57, "matches": [{"snippet": f"Item {n}", "ref": f"e{n}"} for n in range(1, 21)]}
    text = browser.find_text(FakePage(browser, found=many), "item")
    assert '57 matches for "item", the first 20:' in text and text.count("\n[e") == 20
    one = browser.find_text(FakePage(browser, found={"total": 1, "matches": [{"snippet": "x", "ref": ""}]}), "x")
    assert '1 match for "x":' in one
    # No place: it says so.
    none = browser.find_text(FakePage(browser, found={"total": 0, "matches": []}), "checkout")
    assert none.endswith('"checkout" is neither in the text the page shows nor in the name of an element.')


class FakeFrame:
    """A frame as with_frames sees it: its address, its frame element's mark,
    its own frames, and read's answer for it."""

    def __init__(self, browser, url, mark, lines, children=()):
        self.browser, self.url, self.mark, self.lines = browser, url, mark, list(lines)
        self.child_frames, self.asked = list(children), []
        frame = self

        class Element:
            def get_attribute(self, name):
                assert name == "data-consens-frame"
                return frame.mark
        self.element = Element()

    def frame_element(self):
        return self.element

    def evaluate(self, script, start):
        assert script == self.browser.SNAPSHOT_JS
        self.asked.append(start)
        given = sum(1 for line in self.lines if line.startswith("[e"))
        return {"lines": self.lines, "count": start + given}


def test_read_lists_the_elements_of_a_frame_with_refs_of_their_own(tmp_path, monkeypatch):
    """On bild.de the consent dialog was a frame, read said only
    "open its address" (which leaves the page), and three clicks at x,y
    missed its button. A frame's elements come under its line, numbered on;
    a tracking pixel, a frame of the browser's own computer and frames past
    FRAMES_READ are not read. The action read reads every frame; the read
    after an action only one over the page, as a frame that hangs would hold
    every action (Playwright gives an evaluate no limit)."""
    browser = load("browser")
    monkeypatch.setattr(browser, "REF_COUNTER", str(tmp_path / "ref-count"))
    monkeypatch.setattr(browser, "FRAME_REFS", str(tmp_path / "frame-refs.json"))
    inner = FakeFrame(browser, "https://cmp.example/inner", "f1", ['[e9] link "Details"'])
    consent = FakeFrame(browser, "https://cmp.example/", "f1",
                        ['heading "Datenschutz"', '[e9] button "Alle akzeptieren"', "frame f1 300x200 https://cmp.example/inner"],
                        children=[inner])
    pixel = FakeFrame(browser, "https://ads.example/", "f2", ['[e9] link "ad"'])
    own = FakeFrame(browser, "http://192.168.0.1/", "f3", ['[e9] link "router"'])
    video = FakeFrame(browser, "https://video.example/", "f4", ['[e9] button "Play"'])
    page = FakePage(browser, lines=["(over the page:)", "frame f1 600x400 https://cmp.example/", "(the page under it:)",
                                    '[e1] link "Story"', "frame f2 1x1 https://ads.example/",
                                    "frame f3 300x300 http://192.168.0.1/", "frame f4 640x360 https://video.example/"])
    page.child_frames = [consent, pixel, own, video]
    lines = browser.page_lines(page, "all")
    assert lines == ["(over the page:)", "frame https://cmp.example/, its elements:", '  heading "Datenschutz"',
                     '  [e9] button "Alle akzeptieren"', "  frame https://cmp.example/inner, its elements:",
                     '    [e9] link "Details"', "(the page under it:)", '[e1] link "Story"', "frame https://ads.example/",
                     "frame http://192.168.0.1/ (the workspace's own, which you do not read)",
                     "frame https://video.example/, its elements:", '  [e9] button "Play"']
    # Numbered on: the page's one ref, then the consent frame's, the inner frame's, the video's.
    assert consent.asked == [1] and inner.asked == [2] and video.asked == [3] and pixel.asked == own.asked == []
    assert (tmp_path / "ref-count").read_text() == "4"
    # After an action: only what lies over the page.
    video.asked.clear()
    after = browser.page_lines(page)
    assert "frame https://video.example/ (read lists its elements)" in after and video.asked == []
    assert '  [e9] button "Alle akzeptieren"' in after
    # find reads none of them.
    consent.asked.clear()
    browser.page_lines(page, "none")
    assert consent.asked == []
    # At most FRAMES_READ frames of one page.
    monkeypatch.setattr(browser, "FRAMES_READ", 1)
    assert "frame https://cmp.example/inner (not read)" in "\n".join(browser.page_lines(page, "all"))


def test_a_frames_ref_is_looked_for_in_its_frame_only(tmp_path, monkeypatch):
    """element finds a ref read in a frame in that frame, by its address:
    the page or another frame holding the same mark never gets the text,
    and frames read never listed (an ad that may hang) are not asked; a
    frame of the browser's own computer, or one inside it, never."""
    browser = load("browser")
    monkeypatch.setattr(browser, "FRAME_REFS", str(tmp_path / "frame-refs.json"))
    browser.remember_frames({"e9": "https://cmp.example/", "e7": "about:srcdoc"})
    asked = []

    class Locator:
        def __init__(self, frame):
            self.frame, self.first = frame, f"element in {frame.url}"

        def count(self):
            asked.append(self.frame.url)
            return 1

    class Frame:
        def __init__(self, url, parent=None):
            self.url, self.parent_frame = url, parent

        def locator(self, selector):
            return Locator(self)
    main = Frame("https://www.bild.de/")
    router = Frame("http://192.168.0.1/", main)
    inside = Frame("about:srcdoc", router)
    ad, cmp = Frame("https://ads.example/", main), Frame("https://cmp.example/", main)
    page = type("Page", (), {"main_frame": main, "frames": [main, router, inside, ad, cmp]})()
    assert browser.element(page, "e9") == "element in https://cmp.example/" and asked == ["https://cmp.example/"]
    # A ref of the page itself: the page alone.
    asked.clear()
    assert browser.element(page, "e3") == "element in https://www.bild.de/" and asked == ["https://www.bild.de/"]
    # A frame inside one of the browser's own computer is not looked in.
    with pytest.raises(browser.Refused, match="not on the page any more"):
        browser.element(page, "e7")
    # The map keeps the newest FRAME_REFS_KEPT refs.
    monkeypatch.setattr(browser, "FRAME_REFS_KEPT", 2)
    browser.remember_frames({"e10": "https://cmp.example/"})
    assert list(browser.frame_refs()) == ["e7", "e10"]


def test_find_names_elements_whose_name_holds_the_text(tmp_path, monkeypatch):
    """A search box named only by its label is in no page text: find lists
    it from read's lines, by its name alone."""
    browser = load("browser")
    monkeypatch.setattr(browser, "REF_COUNTER", str(tmp_path / "ref-count"))
    lines = ['[e1] searchbox "Wikipedia durchsuchen" (empty)', '[e2] button "Suchen"', '[e3] link "Spenden"',
             '[e4] list "Sprache" selected="Wikipedia durchsuchen"']
    none = {"total": 0, "matches": []}
    text = browser.find_text(FakePage(browser, lines=lines, found=none), "wikipedia DURCHSUCHEN")
    # By the name, not by an option's value or the role.
    assert text.split("\n")[3:] == ['Elements whose name holds "wikipedia DURCHSUCHEN":',
                                    '[e1] searchbox "Wikipedia durchsuchen" (empty)']
    assert "searchbox" not in browser.find_text(FakePage(browser, lines=lines, found=none), "box")
    # An element the text matches already is not named twice.
    found = {"total": 1, "matches": [{"snippet": "Suchen", "ref": "e2"}]}
    text = browser.find_text(FakePage(browser, lines=lines, found=found), "suchen")
    assert text.split("\n")[3:] == ['1 match for "suchen":', '[e2] "Suchen"', 'Elements whose name holds "suchen":',
                                    '[e1] searchbox "Wikipedia durchsuchen" (empty)']


def test_downloads_are_saved_by_their_name_and_handed_over_once_finished(tmp_path, monkeypatch):
    """The helper's side of downloads: what an action
    started is saved in DOWNLOADS under a safe, free name; Chrome's own
    finished files (the user's in the view) move there too, unfinished ones
    stay; main names them all for the server."""
    browser = load("browser")
    monkeypatch.setattr(browser, "DOWNLOADS", str(tmp_path / "downloads"))
    # Not "Downloads": on Windows that is the same folder as "downloads".
    monkeypatch.setattr(browser, "CHROME_DOWNLOADS", str(tmp_path / "chrome"))
    assert browser.safe_name("../../etc/pass wd") == "pass wd" and browser.safe_name("") == "download"
    assert browser.safe_name("Rechnung März?.pdf") == "Rechnung März_.pdf"

    class Download:
        def __init__(self, name, data=b"%PDF", fails=False):
            self.suggested_filename, self.data, self.fails = name, data, fails

        def save_as(self, path):
            if self.fails:
                raise RuntimeError("canceled")
            with open(path, "wb") as handle:
                handle.write(self.data)
    assert browser.keep_downloads([Download("invoice.pdf"), Download("invoice.pdf"), Download("x", fails=True)]) == [
        "invoice.pdf", "invoice (2).pdf"]
    chrome = tmp_path / "chrome"
    chrome.mkdir()
    (chrome / "export.csv").write_text("a,b")
    (chrome / "half.zip.crdownload").write_text("…")
    files = browser.finished_downloads()
    assert [item["name"] for item in files] == ["export.csv", "invoice (2).pdf", "invoice.pdf"]
    assert files[0]["bytes"] == 3 and files[0]["file"] == str(tmp_path / "downloads" / "export.csv")
    assert sorted(os.listdir(chrome)) == ["half.zip.crdownload"]


def test_download_fetches_with_the_browsers_sign_ins_but_never_its_own_computer(tmp_path, monkeypatch):
    browser = load("browser")
    monkeypatch.setattr(browser, "DOWNLOADS", str(tmp_path / "downloads"))
    asked = []

    class Response:
        def __init__(self, url, status=200, disposition=""):
            self.url, self.status, self.ok = url, status, status < 400
            self.headers = {"content-disposition": disposition} if disposition else {}

        def body(self):
            return b"%PDF-1.7 invoice"

    class Context:
        def __init__(self, response):
            self.request = self
            self.response = response

        def get(self, url, **kwargs):
            asked.append(url)
            return self.response
    page = type("Page", (), {"url": "https://shop.example/viewer/invoice-7.pdf"})()
    said = browser.fetch(Context(Response("https://shop.example/viewer/invoice-7.pdf")), page, "")
    assert said == "Downloaded invoice-7.pdf: 16 bytes, no Content-Type." and asked == [
        "https://shop.example/viewer/invoice-7.pdf"]
    named = Response("https://shop.example/get?id=7", disposition="attachment; filename=\"Rechnung 7.pdf\"")
    assert browser.fetch(Context(named), page, "https://shop.example/get?id=7") == (
        "Downloaded Rechnung 7.pdf: 16 bytes, no Content-Type.")
    assert sorted(os.listdir(tmp_path / "downloads")) == ["Rechnung 7.pdf", "invoice-7.pdf"]
    for url in ("http://localhost:9222/json", "http://127.0.0.1/", "file:///etc/passwd", "http://10.0.0.1/x"):
        with pytest.raises(browser.Refused):
            browser.fetch(Context(Response(url)), page, url)
    # A redirect to the browser's own computer is refused as well, and an error says its status.
    with pytest.raises(browser.Refused, match="private network"):
        browser.fetch(Context(Response("http://127.0.0.1:9222/json")), page, "https://shop.example/r")
    with pytest.raises(browser.Refused, match="HTTP 403"):
        browser.fetch(Context(Response("https://shop.example/x", status=403)), page, "https://shop.example/x")


def test_drag_presses_the_mouse_along_each_stroke_and_click_takes_a_place():
    """A canvas gets lines (small steps between points), each stroke its own
    press; bad points never reach the mouse."""
    browser = load("browser")
    moves = []

    class Mouse:
        def move(self, x, y, steps=1):
            moves.append(("move", x, y, steps))

        def down(self):
            moves.append(("down",))

        def up(self):
            moves.append(("up",))

        def click(self, x, y):
            moves.append(("click", x, y))
    page = type("Page", (), {"mouse": Mouse()})()
    said = browser.drag(page, [[[0, 0], [80, 0], [80, 40]], [[5, 5], [6, 6]]])
    assert said == "Dragged 2 strokes (5 points)."
    assert moves == [("move", 0, 0, 1), ("down",), ("move", 80, 0, 10), ("move", 80, 40, 5), ("up",),
                     ("move", 5, 5, 1), ("down",), ("move", 6, 6, 1), ("up",)]
    moves.clear()
    for strokes in ([], [[[1, 1]]], [[[1, 1], [2]]], [[[1, 1], [2, -1]]], [[[1, 1], [2, "x"]]], "nope"):
        with pytest.raises(browser.Refused):
            browser.drag(page, strokes)
    assert moves == []
    assert browser.act(None, page, "click", {"x": 640, "y": 300}) == "Clicked at 640,300."
    # The mouse there first, as the click would move it (look_at).
    assert moves == [("move", 640, 300, 1), ("click", 640, 300)]
    with pytest.raises(browser.Refused, match="x and y"):
        browser.act(None, page, "click", {"x": 640})


PIECE = {"tag": "div.piece.wn.square-21", "name": "", "ref": "", "box": [300, 585, 375, 660], "drawn": False,
         "in": {"tag": "wc-chess-board#board-single.board", "name": "", "ref": "", "box": [0, 60, 600, 660],
                "drawn": False}}


class BoardPage:
    """A page as look_at and hit_report see it: the mouse, HIT_JS's two
    answers (the script itself runs in tests/js/workspace-browser-refs.test.mjs)
    and the pictures of drawn content around a point."""

    def __init__(self, browser, hits, changes, url="https://www.chess.com/play/computer", pictures=()):
        self.browser, self.hits, self.changes, self.url = browser, hits, changes, url
        self.pictures, self.done = list(pictures), []
        page = self

        class Mouse:
            def move(self, x, y, steps=1):
                page.done.append(("move", x, y))

            def down(self):
                page.done.append(("down",))

            def up(self):
                page.done.append(("up",))

            def click(self, x, y):
                page.done.append(("click", x, y))
        self.mouse = Mouse()

    def evaluate(self, script, arg=None):
        assert script == self.browser.HIT_JS
        self.done.append((arg["mode"], [tuple(point) for point in arg["points"]]))
        if arg["mode"] == "before":
            return {"view": [1280, 720], "at": self.hits}
        return self.changes

    def screenshot(self, type, clip, caret, timeout):
        # The caret as it is: hiding it sets every field's style, a change;
        # and soon, never Playwright's 30 s for a page's fonts.
        assert caret == "initial" and timeout == self.browser.PICTURE_SECONDS * 1000
        self.done.append(("picture", clip["x"], clip["y"], clip["width"], clip["height"]))
        return self.pictures.pop(0)


def test_a_click_or_drag_at_a_place_says_what_lay_there_and_what_changed():
    """On chess.com "Clicked at 337,623." and nothing more made
    DeepSeek V4.1 Flash spend 20 steps on one move, guessing the squares
    from screenshots. The answer says what lay at each point (looked at
    with the mouse there, before the press) with its box and the board's,
    and what changed after it, nearest first."""
    browser = load("browser")
    changes = {"count": 4, "changed": [
        {"tag": "div.piece.wn.square-33", "name": "", "ref": "", "box": [150, 435, 225, 510], "how": "class"},
        {"tag": "div.highlight.square-21", "name": "", "ref": "", "box": [300, 585, 375, 660], "how": "new"},
        {"tag": "span.clock-time", "name": "6:31", "ref": "e40", "box": [700, 60, 760, 80], "how": "text"}],
        "removed": [{"tag": "div.piece.bp.square-33", "name": "", "ref": "", "box": [0, 0, 0, 0]}]}
    page = BoardPage(browser, [PIECE, {**PIECE, "tag": "wc-chess-board#board-single.board", "in": None,
                                       "box": [0, 60, 600, 660]}], changes)
    seen = []
    assert browser.act(None, page, "drag", {"strokes": [[[337, 623], [187, 473]]]}, seen) == \
        "Dragged 1 stroke (2 points)."
    assert page.done[:3] == [("move", 337, 623), ("before", [(337, 623), (187, 473)]), ("down",)]
    assert browser.hit_report(seen[0], page) == (
        "Pressed at 337,623: div.piece.wn.square-21 (box x 300-375, y 585-660), in "
        "wc-chess-board#board-single.board (box x 0-600, y 60-660).\n"
        "Released at 187,473: wc-chess-board#board-single.board (box x 0-600, y 60-660).\n"
        "Changed after it: 4 elements, nearest first: div.piece.wn.square-33 (box x 150-225, y 435-510) class "
        "changed; div.highlight.square-21 (box x 300-375, y 585-660) new; span.clock-time \"6:31\" [e40] "
        "(box x 700-760, y 60-80) text changed; removed: div.piece.bp.square-33.")
    assert page.done[-1] == ("after", [(337, 623), (187, 473)])

    # A click: the same, its point named "At"; nothing changed, or the page went.
    page = BoardPage(browser, [PIECE], {"count": 0, "changed": [], "removed": []})
    seen = []
    assert browser.act(None, page, "click", {"x": 337, "y": 623}, seen) == "Clicked at 337,623."
    assert page.done == [("move", 337, 623), ("before", [(337, 623)]), ("click", 337, 623)]
    assert browser.hit_report(seen[0], page).splitlines()[1:] == ["No element of the page changed after it."]
    page.changes = None
    assert browser.hit_report(seen[0], page).endswith("\nThe page loaded anew after it.")
    # A link that opened another tab: the page in front is another.
    assert browser.hit_report(seen[0], object()).endswith("\nAnother tab is in front now.")

    # Outside the view, and a page that answers nonsense.
    page = BoardPage(browser, [None], {"count": "many", "changed": ["x", {"box": "no", "how": ["?"]}],
                                       "removed": None})
    seen = []
    browser.act(None, page, "click", {"x": 1500, "y": 300}, seen)
    assert browser.hit_report(seen[0], page) == (
        "At 1500,300: nothing, it lies outside the page's view (1280x720).\n"
        "Changed after it: 1 element: element changed.")
    # Infinity and NaN come as floats, lists as anything: never a failed click
    # (the click ran, and the agent would hear "failed").
    endless = {**PIECE, "box": [float("inf"), 0, 10, float("nan")], "in": {"tag": 5, "box": None}}
    page = BoardPage(browser, [endless], {"count": float("inf"), "changed": 5, "removed": True})
    seen = []
    browser.act(None, page, "click", {"x": 1, "y": 1}, seen)
    assert browser.hit_report(seen[0], page) == (
        "At 1,1: div.piece.wn.square-21, in element.\nNo element of the page changed after it.")


def test_on_a_canvas_a_click_compares_the_picture_around_its_point():
    """What a canvas, a frame or a video shows is no element: its picture
    around the point, before the press and after the page settled."""
    browser = load("browser")
    canvas = {"tag": "canvas#game", "name": "", "ref": "", "box": [0, 0, 600, 600], "drawn": True, "in": None}
    page = BoardPage(browser, [canvas], {"count": 0, "changed": [], "removed": []}, pictures=[b"before", b"after"])
    seen = []
    browser.act(None, page, "click", {"x": 20, "y": 300}, seen)
    assert page.done[2] == ("picture", 0, 260, 60, 80)
    assert browser.hit_report(seen[0], page) == (
        "At 20,300: canvas#game (box x 0-600, y 0-600).\n"
        "No element of the page changed after it.\n"
        "The picture around 20,300 changed.")
    page = BoardPage(browser, [canvas], {"count": 0, "changed": [], "removed": []}, pictures=[b"same", b"same"])
    seen = []
    browser.act(None, page, "click", {"x": 300, "y": 300}, seen)
    assert browser.hit_report(seen[0], page).endswith("\nThe picture around 300,300 did not change.")


def test_a_click_on_the_browsers_own_computer_looks_at_nothing():
    """A page the agent does not read (own_computer) is not described either."""
    browser = load("browser")
    page = BoardPage(browser, [PIECE], None, url="file:///etc/passwd")
    seen = []
    assert browser.act(None, page, "click", {"x": 5, "y": 5}, seen) == "Clicked at 5,5."
    assert seen == [None] and browser.hit_report(None, page) == ""
    assert page.done == [("move", 5, 5), ("click", 5, 5)]
    # A click that led there: what lay at its point, nothing of the page after it.
    page = BoardPage(browser, [PIECE], {"count": 9, "changed": [], "removed": []})
    seen = []
    browser.act(None, page, "click", {"x": 337, "y": 623}, seen)
    page.url = "http://192.168.0.1/"
    assert browser.hit_report(seen[0], page) == (
        "At 337,623: div.piece.wn.square-21 (box x 300-375, y 585-660), in "
        "wc-chess-board#board-single.board (box x 0-600, y 60-660).")
    assert page.done[-1] == ("click", 337, 623)
    # Inside the view, yet nothing there (Chrome found no element).
    page = BoardPage(browser, [None], {"count": 0, "changed": [], "removed": []})
    seen = []
    browser.act(None, page, "click", {"x": 10, "y": 10}, seen)
    assert browser.hit_report(seen[0], page).splitlines()[0] == "At 10,10: nothing, no element there."


# --- The resident helper (browser.py --serve) ---------------------------------

def helper_end(browser, said, answer=b"", free=True):
    """A resident helper on the other end of a socket pair: FREE (unless
    ``free`` is False: busy with another call), one request line, then
    ``said``; after TOOK it waits for the call's GO and then sends
    ``answer``. Returns the call's end and what it got."""
    import socket
    import threading
    ours, theirs = socket.socketpair()
    got = []

    def helper():
        with theirs:
            if not free:
                time.sleep(2)
                return
            theirs.sendall(browser.FREE)
            line, _ = browser.read_line(theirs, browser.REQUEST_BYTES)
            got.append(json.loads(line))
            if said:
                theirs.sendall(said)
            if said == browser.TOOK:
                go, _ = browser.read_line(theirs, 16)
                got.append(go)
                if answer:
                    theirs.sendall(answer)
    threading.Thread(target=helper, daemon=True).start()
    return ours, got


def test_a_call_hands_its_request_to_the_resident_helper_and_never_runs_it_twice(monkeypatch):
    """A call started a process and Playwright's driver every time: about
    1 s of a read's 1.5 s in Prod. The resident helper keeps the driver; it
    acts only on the call's GO after its TOOK, so a request runs here only
    when it was not taken, and one that was taken never runs here again."""
    browser = load("browser")
    started, stopped = [], []
    monkeypatch.setattr(browser, "start_server", lambda: started.append(True))
    monkeypatch.setattr(browser, "stop_server", lambda: stopped.append(True))
    click = {"action": "click", "ref": "e3"}
    answer = {"status": "ok", "text": "Clicked e3.", "downloads": []}
    conn, got = helper_end(browser, browser.TOOK, json.dumps(answer).encode())
    with conn:
        assert browser.exchange(conn, click) == answer
    assert got == [{"version": browser.VERSION, "request": click}, b"go"] and started == stopped == []
    # Not taken (it ended first, declined, or is of another version): the
    # call runs here, and a helper starts for the next one.
    for said in (b"", browser.DECLINED, browser.STALE):
        conn, got = helper_end(browser, said)
        with conn:
            assert browser.exchange(conn, click) is None
        assert len(got) == 1
    assert len(started) == 3 and stopped == []
    # Busy with another call (another chat's wait): not waited for, and no
    # second helper; the call runs here at once.
    conn, got = helper_end(browser, b"", free=False)
    begun = time.monotonic()
    with conn:
        assert browser.exchange(conn, click) is None
    assert time.monotonic() - begun < browser.SERVE_FREE_SECONDS + 1 and len(started) == 3 and got == []
    # Taken and never answered: an action fails, never a second click; a read reads here.
    conn, _ = helper_end(browser, browser.TOOK)
    with conn:
        assert browser.exchange(conn, click) == {"status": "failed", "text": browser.NOT_FINISHED}
    conn, _ = helper_end(browser, browser.TOOK, b'{"half": ')
    with conn:
        assert browser.exchange(conn, {"action": "read"}) is None
    assert len(stopped) == 2
    # The folder of the scripts keeps its name (FREE is the signal).
    assert isinstance(browser.HERE, str) and os.path.isfile(os.path.join(browser.HERE, "display.sh"))


def test_the_resident_helper_acts_only_on_the_calls_go(monkeypatch):
    """Of its own version, with the browser ready; a call that gave up
    waiting (no GO) runs itself, and nothing happens here."""
    import socket
    browser = load("browser")
    ran, readied, left = [], [], []
    monkeypatch.setattr(browser, "answer_for", lambda request: ran.append(request) or {"status": "ok", "text": "read"})
    monkeypatch.setattr(browser, "ready", lambda request: readied.append(request) or True)
    monkeypatch.setattr(browser, "disconnect", lambda: left.append(True))
    request = {"action": "read"}
    line = json.dumps({"version": browser.VERSION, "request": request}).encode() + b"\n"

    def ask(message, go=True):
        ours, theirs = socket.socketpair()
        with ours, theirs:
            ours.sendall(message)
            if go:
                ours.sendall(browser.GO)
            else:
                ours.shutdown(socket.SHUT_WR)
            go_on = browser.serve_one(theirs)
            theirs.close()
            data = bytearray()
            while chunk := ours.recv(65536):
                data.extend(chunk)
        return go_on, bytes(data)
    assert ask(line) == (True, browser.FREE + browser.TOOK + b'{"status": "ok", "text": "read"}')
    assert ran == readied == [request] and left == [True] and browser._sink is browser._to_stdout
    assert ask(line, go=False) == (True, browser.FREE + browser.TOOK) and ran == [request] and len(left) == 2
    # Another version of this file: it ends, the call starts the new one.
    assert ask(json.dumps({"version": "old", "request": request}).encode() + b"\n", go=False) == (
        False, browser.FREE + browser.STALE)
    # Anything else is no request.
    assert ask(b"GET / HTTP/1.1\r\n\r\n", go=False) == (True, browser.FREE)
    # The browser not ready (Chrome or the helper's Playwright broke): it
    # declines and ends; the call runs itself and heals the browser.
    monkeypatch.setattr(browser, "ready", lambda request: False)
    assert ask(line, go=False) == (False, browser.FREE + browser.DECLINED)
    assert ran == [request]


def test_a_call_that_ends_before_its_answer_ends_the_action_with_the_helper(monkeypatch):
    """When the server's limit or Stop ends the call, the helper ends with
    it, as the call's own process would, instead of going on with the
    action (a type and Enter still sent)."""
    import socket
    import threading
    browser = load("browser")
    exits, acting, released = [], threading.Event(), threading.Event()

    def answer_for(request):
        acting.set()
        released.wait(5)
        return {"status": "ok", "text": "typed"}

    def exit(code):
        exits.append(code)
        released.set()
    monkeypatch.setattr(browser, "answer_for", answer_for)
    monkeypatch.setattr(browser, "ready", lambda request: True)
    monkeypatch.setattr(browser, "disconnect", lambda: None)
    monkeypatch.setattr(browser.os, "_exit", exit)
    ours, theirs = socket.socketpair()
    with theirs:
        ours.sendall(json.dumps({"version": browser.VERSION, "request": {"action": "type"}}).encode() + b"\n")
        ours.sendall(browser.GO)
        helper = threading.Thread(target=browser.serve_one, args=(theirs,), daemon=True)
        helper.start()
        assert acting.wait(5)
        ours.close()
        helper.join(5)
    assert exits == [1]


def test_the_resident_helper_connects_for_each_call_and_lets_go_after_it(monkeypatch):
    """Connected, Playwright makes Chrome save downloads into its own folder
    and closes every dialog, also the user's in the live view: the helper
    keeps only the driver and holds Chrome for a
    call; what run refuses before a page needs no connection."""
    browser = load("browser")
    made, closed = [], []

    class Chromium:
        def connect_over_cdp(self, endpoint, timeout):
            if fail:
                raise RuntimeError("Connection closed")
            made.append(endpoint)
            return type("Browser", (), {"close": lambda self: closed.append(True)})()
    monkeypatch.setitem(browser.KEPT, "playwright", type("Playwright", (), {"chromium": Chromium()})())
    monkeypatch.setattr(browser, "ensure_browser", lambda: None)
    monkeypatch.setattr(browser, "user_control", lambda: False)
    # A Chrome that takes no connection restarts once, never here.
    monkeypatch.setattr(browser, "restart_browser", lambda: None)
    fail = False
    assert browser.ready({"action": "read"}) is True and made == [browser.CDP] and browser.KEPT["prepared"]
    with browser.chrome() as kept:
        assert kept is browser.KEPT["browser"]
    browser.disconnect()
    assert closed == [True] and "browser" not in browser.KEPT and "prepared" not in browser.KEPT
    # The server's warm-up and an action while the user has the browser look at no page.
    assert browser.ready({"action": "warm"}) is True and len(made) == 1
    browser.disconnect()
    monkeypatch.setattr(browser, "user_control", lambda: True)
    assert browser.ready({"action": "click", "ref": "e1"}) is True and len(made) == 1
    # Handed back between ready and the action: the helper's own driver connects, never a second one.
    with browser.chrome() as late:
        assert late is browser.KEPT["browser"] and len(made) == 2
    browser.disconnect()
    fail = True
    assert browser.ready({"action": "read"}) is False and "browser" not in browser.KEPT and "prepared" not in browser.KEPT


def test_the_resident_helper_answers_over_its_socket(tmp_path, monkeypatch):
    """The whole way on a real unix socket (Linux, as on the VM): it
    starts, answers its own version and ends at another one."""
    import socket
    import threading
    if sys.platform != "linux":
        # macOS caps socket paths at 104 bytes; its temp folder takes half of that.
        pytest.skip("the VM's unix socket (Linux)")
    browser = load("browser")
    monkeypatch.setattr(browser, "STATE", str(tmp_path))
    monkeypatch.setattr(browser, "SERVE_SOCKET", str(tmp_path / "serve.sock"))
    monkeypatch.setattr(browser, "SERVE_LOCK", str(tmp_path / "serve.lock"))
    stopped = []
    playwright = type("Playwright", (), {"stop": lambda self: stopped.append(True)})()
    monkeypatch.setattr(browser, "load_playwright", lambda: lambda: type("Start", (), {"start": lambda self: playwright})())
    monkeypatch.setattr(browser, "ready", lambda request: True)
    monkeypatch.setattr(browser, "answer_for", lambda request: {"status": "ok", "text": request["action"]})
    monkeypatch.setattr(browser, "start_server", lambda: None)
    helper = threading.Thread(target=browser.serve, daemon=True)
    helper.start()
    deadline = time.time() + 5
    while not (tmp_path / "serve.sock").exists() and time.time() < deadline:
        time.sleep(0.02)
    assert oct((tmp_path / "serve.sock").stat().st_mode & 0o777) == "0o600"
    assert (tmp_path / "serve.lock").read_text() == str(os.getpid())
    assert browser.through_server({"action": "read"}) == {"status": "ok", "text": "read"}
    # A call of another version of the file (here the helper shares this
    # process's VERSION, so the call is written by hand): stale, and it ends.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as other:
        other.settimeout(5)
        other.connect(str(tmp_path / "serve.sock"))
        other.sendall(json.dumps({"version": "next", "request": {"action": "read"}}).encode() + b"\n")
        said = bytearray()
        while chunk := other.recv(64):
            said.extend(chunk)
        assert bytes(said) == browser.FREE + browser.STALE
    helper.join(5)
    assert not helper.is_alive() and stopped == [True] and not (tmp_path / "serve.sock").exists()
    # None runs: the call runs itself.
    assert browser.through_server({"action": "read"}) is None


def test_chrome_starts_with_software_webgl_and_an_old_one_restarts_once():
    """No graphics card on the VM, and Chrome no longer falls back to
    software WebGL by itself: maps, design tools and canvas apps failed in
    a test. A Chrome running without it restarts once."""
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    assert "--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader" in display
    restart = display[display.index("# WebGL without a graphics card"):display.index('if [ -z "$(browser_pid)" ]')]
    # By the marker written at Chrome's start, never by its command line:
    # Chrome rewrites it, and a search for the flag restarted Chrome on every
    # call (test Sprite 2026-10-28).
    assert '[ "$(cat "$dir/chrome-flags" 2>/dev/null)" != "$flags" ]' in restart
    assert "swiftshader" not in restart.split("then", 1)[0].split("flags=", 1)[1].split("\n", 1)[1]
    assert '[ -n "$why" ] && stop_chrome' in restart
    start = display[display.index('if [ -z "$(browser_pid)" ]'):display.index("# A Chrome started here is ready once it answers")]
    assert 'echo "$flags" >"$dir/chrome-flags"' in start


def test_chrome_puts_a_page_together_itself_not_on_the_software_card():
    """With software WebGL Chrome also composited every page on that card.
    On a test Sprite (2026-11-24) a click then took 29 ms to reach the
    screen on a still page and 116 ms under a moving picture, at 44
    pictures a second; with --disable-gpu-compositing 16 and 33 ms at 60.
    WebGL stays on the card (a scene drew 60 instead of 52 a second), and a
    Chrome from before restarts once for it."""
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    start = display[display.index('setsid nohup python3 "$here/cdp.py"'):display.index('echo "$flags" >"$dir/chrome-flags"')]
    assert "--disable-gpu-compositing" in start
    assert "--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader" in start
    assert 'flags="webgl-2 ' in display


def test_the_screen_is_tigervnc_on_a_unix_socket_only():
    """Xvfb and x11vnc (polled, one picture per request of the view) showed
    about 13 whole pictures a second of a scrolling page, Xtigervnc 30 (test
    Sprite 2026-11-02). Its VNC server stays on a Unix socket of the
    provider's user; nothing listens on TCP, nothing moves the clipboard."""
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    start = display[display.index('if [ -z "$(x_pid)" ]'):display.index("# The rules that hold")]
    for flag in ('-rfbunixpath "$dir/vnc.sock"', "-rfbunixmode 0600 -rfbport -1", "-nolisten tcp",
                 "-AcceptCutText=0 -SendCutText=0", "-AcceptSetDesktopSize=0", "-FrameRate 30"):
        assert flag in start, flag
    assert "x11vnc -display" not in display.split('if [ -z "$(x_pid)" ]', 1)[1]
    # A VM from before makes way, Chrome first; never under the view's --keep,
    # and no Xtigervnc on the display an old Xvfb still holds.
    move = display[display.index('old="'):display.index('if [ -z "$(x_pid)" ]')]
    assert '[ "$mode" != "--keep" ]' in move and move.index("stop_chrome") < move.index('pkill -TERM -u "$me" -f -- "$old"')
    assert '! runs "^Xvfb :1 "' in start.split("\n", 1)[0]
    # The relay connects where it listens.
    assert '"~/.consens/browser/vnc.sock"' in (VM_FILES / "browser" / "relay.py").read_text(encoding="utf-8")
    # Set up before: Chrome stays, TigerVNC comes once (a new marker).
    install = (VM_FILES / "browser" / "install.sh").read_text(encoding="utf-8")
    assert 'marker="$dir/setup-done-2"' in install
    assert "if ! command -v Xtigervnc >/dev/null; then\n  $apt install -y -qq --no-install-recommends " \
           "tigervnc-standalone-server" in install
    assert "x11vnc" not in install and "xvfb" not in install
    # That VM's browser waits for it: apt waits for another apt, finishes a
    # cut-off install, and one failing source does not end the setup.
    assert 'apt="sudo apt-get -o DPkg::Lock::Timeout=60"' in install
    assert "sudo dpkg --configure -a || true\n  $apt update -qq || true" in install
    # Chrome's package is downloaded where only this user opens it.
    assert 'download="$(mktemp -d)"' in install and "/tmp/consens-chrome.deb" not in install
    # The old screen is gone before Xtigervnc takes its display, also after KILL.
    assert move.index('pkill -KILL -u "$me" -f -- "$old"') < move.rindex('runs "$old" || break')


def test_the_agents_user_reaches_neither_chromes_protocol_nor_its_screen():
    """The browser runs on the workbench, next to the
    agent's user (the computer's own users instead of bridges). Chrome
    has no debugging port, which any user of the computer could have steered
    (cdp.py holds its pipe, display.sh starts Chrome only through it); the X
    server asks for a cookie only the provider's user reads, new with each
    start; Chrome starts only on an X server that holds its own sockets; and
    every process display.sh looks for or ends is the provider's user's."""
    import re
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    assert "9222" not in display and "--remote-debugging-port" not in display
    assert "--remote-debugging-address" not in display
    start = display[display.index('if [ -z "$(browser_pid)" ]'):display.index("# A Chrome started here is ready once it answers")]
    assert 'setsid nohup python3 "$here/cdp.py" "$cdp" google-chrome --user-data-dir="$profile"' in start
    assert 'cdp="$dir/cdp.sock"' in display and 'chmod 700 "$dir"' in display
    # The X server's cookie: written by this user with umask 077, then -auth.
    assert 'auth="$dir/xauthority"' in display and 'export DISPLAY=:1 XAUTHORITY="$auth"' in display
    cookie = display.split("new_cookie() {", 1)[1].split("\n}", 1)[0]
    assert "umask 077" in cookie and "MIT-MAGIC-COOKIE-1" in cookie and "os.urandom(16)" in cookie
    screen = display[display.index('if [ -z "$(x_pid)" ]'):display.index("# The rules that hold")]
    assert screen.index("new_cookie") < screen.index("Xtigervnc :1 -auth \"$auth\"")
    # Chrome only on an X server that holds its sockets; else nothing starts,
    # and the live view's --keep leaves a running Chrome be.
    assert 'if ! x_ours; then\n  [ "$mode" = "--keep" ] || stop_chrome' in display
    ours = display.split("x_ours() {", 1)[1].split("\n}", 1)[0]
    assert '"$(stat -c %u /tmp/.X11-unix/X1)" = "$me"' in ours
    # The kernel says whose the abstract socket is (xsocket.py, sock_diag):
    # Ubuntu 26.04's Xtigervnc keeps its /proc/<pid>/fd from its own user
    # (test Sprite 2026-11-04), so the check never looks there.
    assert 'python3 "$here/xsocket.py" "$me"' in ours and "/proc/" not in ours
    assert display.index("if ! x_ours; then") < display.index('if [ -z "$(browser_pid)" ]')
    # Only the provider's user's processes count: one of the agent named like
    # Chrome or the X server is no Chrome and no screen.
    for line in display.splitlines():
        if re.search(r"\bp(grep|kill)\b", line) and not line.lstrip().startswith("#"):
            assert '-u "$me"' in line, line
    assert 'x_pid() { pgrep -u "$me" -x Xtigervnc' in display
    harden = (VM_FILES / "browser" / "harden.sh").read_text(encoding="utf-8")
    assert 'XAUTHORITY="$dir/xauthority" openbox --reconfigure' in harden
    assert 'pgrep -u "$(id -u)" -x openbox' in harden
    # No port, so Chrome's policy blocks none.
    assert "9222" not in (VM_FILES / "browser" / "policy.json").read_text(encoding="utf-8")


def _diag_answer(*sockets, done=True):
    """A sock_diag answer as the kernel sends it: one message per socket
    (type, state, name, uid), then NLMSG_DONE."""
    import struct
    xsocket = load("xsocket")
    out = b""
    for kind, state, name, uid in sockets:
        attributes = b""
        for which, payload in ((xsocket.UNIX_DIAG_NAME, name), (xsocket.UNIX_DIAG_UID, struct.pack("=I", uid))):
            if payload is None:
                continue
            size = 4 + len(payload)
            attributes += struct.pack("=HH", size, which) + payload + b"\0" * ((-size) % 4)
        body = xsocket.MESSAGE.pack(1, kind, state, 0, 4242, 0, 0) + attributes
        out += xsocket.HEADER.pack(16 + len(body), 20, 2, 1, 0) + body
    if done:
        out += xsocket.HEADER.pack(20, xsocket.NLMSG_DONE, 2, 1, 0) + b"\0" * 4
    return out


def test_only_the_users_own_stream_sockets_on_xs_name_count():
    """x_ours asks the kernel whose the stream sockets bound to
    @/tmp/.X11-unix/X1 are (xsocket.py, sock_diag), not the X server's
    descriptors, which Ubuntu 26.04's Xtigervnc keeps from its own user (a
    look there let no Chrome start on the test Sprite). Connections count for nothing (they carry the connecting user's
    uid, and anyone may connect without the cookie: a loop of the agent's
    connections ended the user's Chrome), nor do datagram or seqpacket
    sockets (Linux keeps abstract names apart by type), nor another display."""
    import socket as sockets
    xsocket = load("xsocket")
    name, me, agent = b"\0/tmp/.X11-unix/X1", 1001, 1500
    stream, dgram, seqpacket = sockets.SOCK_STREAM, sockets.SOCK_DGRAM, sockets.SOCK_SEQPACKET
    listen, bound, connected = xsocket.TCP_LISTEN, xsocket.TCP_CLOSE, 1
    found, done = xsocket.parse(_diag_answer((stream, listen, name, me), (stream, connected, name, agent),
                                             (dgram, bound, name, agent), (seqpacket, bound, name, agent),
                                             (stream, listen, b"\0/tmp/.X11-unix/X2", agent),
                                             (stream, listen, b"/tmp/.X11-unix/X1", me), (stream, listen, None, agent)))
    assert done is True and len(found) == 7
    assert xsocket.ours(found, me) and not xsocket.ours(found, agent)
    # The agent's listener (or one it bound and has yet to listen on) is never ours.
    for state in (listen, bound):
        taken, _ = xsocket.parse(_diag_answer((stream, listen, name, me), (stream, state, name, agent)))
        assert not xsocket.ours(taken, me)
    # No stream socket on the name at all: X does not hold it, nothing starts.
    empty, _ = xsocket.parse(_diag_answer((dgram, bound, name, me)))
    assert not xsocket.ours(empty, me)
    # An answer cut short ends nothing; an error says so.
    part, done = xsocket.parse(_diag_answer((stream, listen, name, me), done=False))
    assert done is False and xsocket.ours(part, me)
    error = xsocket.HEADER.pack(36, xsocket.NLMSG_ERROR, 0, 1, 0) + b"\0" * 20
    assert xsocket.parse(error) == ([], None)
    # The request: every Unix socket with its name and its user.
    request = xsocket.request()
    assert len(request) == 16 + 24 and request[4:6] == (20).to_bytes(2, "little")
    assert xsocket.main(["xsocket.py"]) == 2 and xsocket.main(["xsocket.py", "x"]) == 2


def test_display_sh_waits_a_bounded_time_and_asks_only_a_chrome_that_starts():
    """The last wait asks Chrome for a bounded time: 150 times with 5 s each,
    a hung Chrome under the live view's --keep would hold the lock for
    almost 13 minutes, and browser.py's own restart would wait in vain. 15 s
    for a Chrome that ran and for --restart (browser.py waits RESTART_SECONDS
    for that); 40 s for one that starts, since after the VM's cold start it
    did not answer within 15 s (prod 2026-11-15), within the 60 s browser.py
    gives this script."""
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    wait = display[display.index("# A Chrome started here is ready once it answers"):]
    assert 'limit=15\n[ -n "$started" ] && [ "$mode" != "--restart" ] && limit=40\n' in wait
    assert "until=$((SECONDS + limit))" in wait
    assert 'while [ "$SECONDS" -lt "$until" ]' in wait
    assert '{ [ -z "$started" ] || answers 2; }' in wait and "seq 150" not in display
    # A Chrome that ended meanwhile is not waited for to the limit: every
    # other caller waits for this script's lock (38 s on a test Sprite).
    assert '[ -n "$started" ] && [ "$SECONDS" -ge $((began + 3)) ] && [ -z "$(browser_pid)" ] && break' in wait
    start = display[display.index('started=""'):display.index("# A Chrome started here is ready once it answers")]
    assert start.index('if [ -z "$(browser_pid)" ]; then\n  started=1') < start.index('"$here/cdp.py"')
    browser = (VM_FILES / "browser" / "browser.py").read_text(encoding="utf-8")
    assert "RESTART_SECONDS = 30" in browser
    assert 'os.path.join(HERE, "display.sh")], capture_output=True, text=True, timeout=60)' in browser


def test_a_chrome_that_is_still_starting_is_waited_for_never_ended():
    """Prod 2026-11-15: after the VM's cold start Chrome did not answer within
    display.sh's wait, the live view said "not reachable", and the next call
    would have ended it for its silence and started the same wait again. A
    Chrome under a minute old that does not answer yet is waited for like
    one started here (the relay's second try of a start that gave up:
    test_a_relay_without_its_browser_says_so). On a test Sprite 2026-11-20
    a stopped Chrome 0 s old kept its process through display.sh's 51 s,
    and one 62 s old was restarted in 16 s."""
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    decide = display[display.index('pid="$(browser_pid)"'):display.index('[ -n "$why" ] && stop_chrome')]
    assert 'age="$(ps -o etimes= -p "$1" 2>/dev/null | tr -d \' \')"\n  [ -n "$age" ] && [ "$age" -lt 60 ]' in decide
    assert ('elif ! answers && ! answers; then\n    if starting "$pid"; then started=1; '
            'else why="no answer on its debugging pipe"; fi') in decide
    # Before the choice, so the wait at the end knows of it.
    assert decide.index('started=""') < decide.index('if starting "$pid"')


def test_a_chrome_that_no_longer_answers_starts_anew():
    """On a browser VM a page load and the next connection ran
    into their limits, Chrome died two minutes later, and the open view stayed
    black. display.sh tells Chrome's browser process from its children and
    from cdp.py, restarts one whose debugging pipe does not answer (or that is
    gone while children or cdp.py remain), and only after every process of
    the profile ended."""
    import re
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    # The browser process runs under its starter's name, its children as
    # /opt/google/chrome/chrome (test Sprite 2026-10-28: the old pattern found
    # only the children). Both belong to the profile, nothing else does, also
    # not cdp.py, whose command line names Chrome's.
    profile = "/home/sprite/.consens/browser/profile"
    sock = "/home/sprite/.consens/browser/cdp.sock"
    pattern = re.search(r'^chrome="(.*)"$', display, re.M).group(1).replace("$profile", profile)
    hub = re.search(r'^hub="(.*)"$', display, re.M).group(1).replace("$cdp", sock).replace("\\.", "\\.")
    for line in (f"/usr/bin/google-chrome --user-data-dir={profile} --remote-debugging-pipe",
                 f"/opt/google/chrome/chrome --type=renderer --user-data-dir={profile} --lang=en-US"):
        assert re.search(pattern, line), line
    for line in (f"/opt/google/chrome/chrome_crashpad_handler --database={profile}/Crash Reports",
                 f"/usr/bin/google-chrome --user-data-dir={profile}2", "bash display.sh --keep",
                 f"python3 /home/sprite/.consens/workspace/cdp.py {sock} google-chrome --user-data-dir={profile}"):
        assert not re.search(pattern, line), line
    for line in (f"python3 /home/sprite/.consens/workspace/cdp.py {sock} google-chrome --user-data-dir={profile}",
                 f"/usr/bin/python3.13 /home/sprite/.consens/workspace/cdp.py {sock} google-chrome"):
        assert re.search(hub, line), line
    assert not re.search(hub, f"/usr/bin/google-chrome --user-data-dir={profile}")
    # The children carry the profile's --user-data-dir too: they are not Chrome.
    assert 'grep -q -- " --type="' in display.split("browser_pid() {", 1)[1].split("}", 1)[0]
    # Alive means its main thread answers: the target list, not the version, through cdp.py's socket.
    assert 'curl -s -m "${1:-5}" -o /dev/null --unix-socket "$cdp" "http://localhost/json/list"' in display
    decide = display[display.index('pid="$(browser_pid)"'):display.index('[ -n "$why" ] && stop_chrome')]
    assert '[ "$mode" != "--keep" ]' in decide and '[ "$mode" = "--restart" ]' in decide
    assert 'elif [ ! -S "$cdp" ] || ! runs "$hub"; then why="no answer on its debugging pipe"' in decide
    assert 'elif ! answers && ! answers; then' in decide
    assert 'elif [ -z "$pid" ] && { runs "$chrome" || runs "$hub"; }; then' in decide
    # Never two Chromes on one profile: cdp.py and Chrome get TERM, then KILL,
    # then the script waits until all are gone.
    stop = display.split("stop_chrome() {", 1)[1].split("\n}", 1)[0]
    assert stop.index('pkill -TERM -u "$me" -f -- "$hub"') < stop.index("pkill -KILL") \
        < stop.rindex('runs "$chrome" || runs "$hub" || return 0')
    # Earlier starts stay in the log, each with its reason, up to about 1 MB.
    start = display[display.index('if [ -z "$(browser_pid)" ]'):display.index("# A Chrome started here is ready once it answers")]
    assert 'Chrome starts${why:+, restarted: $why}" >>"$log"' in start and '>>"$log" 2>&1' in start
    assert '-gt 1000000 ] && mv -f "$log" "$log.1"' in start


def test_the_browser_helper_restarts_chrome_once_when_it_takes_no_connection(monkeypatch):
    browser = load("browser")
    restarts, tries = [], []
    monkeypatch.setattr(browser, "restart_browser", lambda: restarts.append(True))

    class Chromium:
        def connect_over_cdp(self, url, timeout):
            tries.append(timeout)
            if len(tries) == 1:
                raise TimeoutError("BrowserType.connect_over_cdp: Timeout 15000ms exceeded.")
            return "browser"
    playwright = type("Playwright", (), {"chromium": Chromium()})()
    assert browser.connect(playwright) == "browser"
    assert restarts == [True] and tries == [browser.CONNECT_SECONDS * 1000] * 2


def test_open_returns_a_page_that_answered_but_is_still_loading():
    browser = load("browser")

    class Page:
        url = "https://linktr.ee/XQN_TheSad"

        def __init__(self, answers=True):
            self.answers, self.waits = answers, []

        def bring_to_front(self):
            pass

        def goto(self, url, wait_until, timeout):
            assert wait_until == "commit" and timeout == browser.OPEN_SECONDS * 1000
            if not self.answers:
                raise TimeoutError("Page.goto: Timeout 30000ms exceeded.")

        def wait_for_load_state(self, state, timeout):
            self.waits.append((state, timeout))
            raise TimeoutError("Timeout 10000ms exceeded.")
    page = Page()
    assert browser.act(None, page, "open", {"url": Page.url}) == \
        f"Opened {Page.url} (still loading: this is what it shows so far)"
    assert page.waits == [("domcontentloaded", browser.LOADED_SECONDS * 1000)]
    with pytest.raises(RuntimeError, match="did not answer within 30 s"):
        browser.act(None, Page(answers=False), "open", {"url": Page.url})


def test_a_call_the_browser_does_not_finish_ends_with_one_answer_and_a_restart(monkeypatch, capsys):
    """The watchdog: the call answers "failed" after its limit, restarts
    Chrome for the next call and ends the process; main then writes nothing."""
    import threading
    browser = load("browser")
    restarted, ended = [], threading.Event()
    monkeypatch.setattr(browser, "restart_browser", lambda: restarted.append(True))
    monkeypatch.setattr(browser.os, "_exit", lambda code: ended.set())
    with browser._ANSWER_LOCK:
        browser._answered = False
    browser.watchdog(0.01)
    assert ended.wait(5) and restarted == [True]
    answer = json.loads(capsys.readouterr().out)
    assert answer["status"] == "failed" and "restarted with its tabs and sign-ins" in answer["text"]
    assert browser.answer_once({"status": "ok", "text": "late"}) is False
    assert capsys.readouterr().out == ""


def test_text_brings_the_main_content_first():
    browser = load("browser")

    class Page:
        url = "https://de.wikipedia.org/wiki/Ironman_Hawaii"
        context = type("Context", (), {"cookies": lambda self, urls: []})()

        def __init__(self, main):
            self.main = main

        def title(self):
            return "Ironman Hawaii"

        def evaluate(self, script, arg=None):
            assert script == browser.TEXT_JS
            return {"main": self.main, "all": "Hauptmenü\nSuchen\n" + (self.main or "Ironman Hawaii\nKona") + "\nImpressum"}
    text = browser.page_text(Page("Ironman Hawaii\nKona"), 0)
    assert text.split("\n")[3:] == ["Ironman Hawaii", "Kona", "(outside the main content: header, navigation, footer)",
                                    "Hauptmenü", "Suchen", "Impressum"]
    # Without a main region the page's own order.
    assert browser.page_text(Page(""), 0).split("\n")[3:] == ["Hauptmenü", "Suchen", "Ironman Hawaii", "Kona",
                                                              "Impressum"]


def test_find_takes_one_to_200_characters_and_reads_while_the_user_has_the_browser(tmp_path, monkeypatch, capsys):
    browser = load("browser")
    assert browser.find_query({"text": "  total \n price "}) == "total price"
    for text in ("", "   ", "x" * 201, None, "\ufeff", " \ufeff\ufeff "):
        with pytest.raises(browser.Refused, match="1 to 200"):
            browser.find_query({"text": text})
    # A byte order mark is space to the page's search (JavaScript's \s), not
    # to Python's split: alone it searched for nothing, and the page hung.
    assert browser.find_query({"text": "\ufefftotal\ufeffprice"}) == "total price"
    started = []

    def ensure_browser():
        started.append(True)
        raise browser.SettingUp("The browser is being set up.")
    monkeypatch.setattr(browser, "ensure_browser", ensure_browser)
    assert run_helper(browser, monkeypatch, capsys, {"action": "find", "text": ""})["status"] == "refused"
    assert started == []
    # Like read and text it only reads: the user's takeover does not stop it.
    control = tmp_path / "control.json"
    control.write_bytes(agent_workspace.control_payload("user"))
    monkeypatch.setattr(browser, "CONTROL", str(control))
    assert "find" not in browser.ACTING and {"read", "text"}.isdisjoint(browser.ACTING)
    assert run_helper(browser, monkeypatch, capsys, {"action": "find", "text": "price"})["status"] == "setup"
    assert started == [True]


def test_the_relay_reports_its_states_then_carries_vnc_both_ways(monkeypatch, capfd):
    """The live view's way in, over the provider's exec API:
    states as JSON lines on stderr while the browser is set up and started,
    then the VNC bytes between stdin and stdout."""
    import io
    import socket
    import threading
    relay = load("relay")
    scripts = []
    monkeypatch.setattr(relay, "run", lambda script, *args: scripts.append(script) or True)
    monkeypatch.setattr(relay.os.path, "exists", lambda path: False)
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    # The VNC server's Unix socket on the VM; a local TCP one here (Windows too).
    monkeypatch.setattr(relay, "connect_vnc", lambda: socket.create_connection(server.getsockname(), timeout=10))
    received = []

    def vnc():
        connection, _ = server.accept()
        try:
            connection.sendall(b"RFB 003.008\n")
            while data := connection.recv(65536):
                received.append(data)
        except OSError:
            pass  # the relay closed it: its stdin ended
        connection.close()
    server_thread = threading.Thread(target=vnc, daemon=True)
    server_thread.start()
    stdin, stdout = io.BytesIO(b"\x01" * 70_000), io.BytesIO()

    class Stream:
        def __init__(self, raw):
            self.buffer = type("Buffer", (), {"raw": raw})()
    monkeypatch.setattr(relay.sys, "stdin", Stream(stdin))
    monkeypatch.setattr(relay.sys, "stdout", Stream(stdout))
    # The safety rules' watch (test_workspace_guard.py) has its own test.
    monkeypatch.setattr(relay, "watch", lambda done: None)
    assert relay.main() == 0
    # The relay returns once it has sent everything; the VNC side may still be
    # reading it (CI read 65536 of 70000 bytes before this join).
    server_thread.join(10)
    server.close()
    lines = [json.loads(line) for line in capfd.readouterr().err.splitlines()]
    states = [line["state"] for line in lines if "state" in line]
    assert states == ["setup", "starting", "ready"] and scripts == ["install.sh", "display.sh"]
    # Besides the states only the network counters at the end (None here without /proc).
    assert all("state" in line or "net" in line for line in lines)
    assert stdout.getvalue().startswith(b"RFB 003.008\n") or stdout.getvalue() == b""
    assert sum(len(chunk) for chunk in received) == 70_000


def test_the_open_view_starts_a_chrome_that_ended_again(monkeypatch):
    """A Chrome that died while the user watched left the screen black
    until the agent's next call. While the view is open the relay asks
    display.sh every KEEP_SECONDS to start a Chrome that is gone, never to
    end one (--keep)."""
    import threading
    relay = load("relay")
    calls, done = [], threading.Event()

    def run(script, *args):
        calls.append((script, *args))
        if len(calls) == 2:
            done.set()
        return True
    monkeypatch.setattr(relay, "run", run)
    monkeypatch.setattr(relay, "KEEP_SECONDS", 0.01)
    relay.keep_chrome(done)
    assert calls == [("display.sh", "--keep")] * 2
    display = (VM_FILES / "browser" / "display.sh").read_text(encoding="utf-8")
    assert '[ -n "$pid" ] && [ "$mode" != "--keep" ]' in display


def test_a_relay_without_its_browser_says_so(monkeypatch, capfd):
    relay = load("relay")
    tried = []
    monkeypatch.setattr(relay, "run", lambda script, *args: tried.append((script, *args)) or script == "install.sh")
    monkeypatch.setattr(relay.os.path, "exists", lambda path: True)
    monkeypatch.setattr(relay, "running", lambda: None)
    assert relay.main() == 1
    assert [json.loads(line)["state"] for line in capfd.readouterr().err.splitlines()] == ["starting", "error"]
    # A start that gave up is tried once more, in the way that ends nothing.
    assert tried == [("install.sh",), ("display.sh",), ("display.sh", "--keep")]


def test_the_relay_shows_a_running_browser_at_once_and_looks_at_it_after(monkeypatch, capfd):
    """On a VM whose browser runs, install.sh's and display.sh's checks took
    0.3 of the relay's 0.8 s before the picture (test Sprite 2026-11-20).
    With the VNC server and cdp.py answering, "ready" is the first state,
    and display.sh's look at Chrome (rules, a Chrome that no longer answers)
    follows it once."""
    import io
    import socket
    import threading
    relay = load("relay")
    scripts, started = [], []
    monkeypatch.setattr(relay, "run", lambda script, *args: scripts.append((script, *args)) or True)
    monkeypatch.setattr(relay.subprocess, "Popen", lambda argv, **options: started.append((argv, options)))
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    monkeypatch.setattr(relay, "running", lambda: socket.create_connection(server.getsockname(), timeout=10))

    def vnc():
        connection, _ = server.accept()
        try:
            connection.sendall(b"RFB 003.008\n")
            while connection.recv(65536):
                pass
        except OSError:
            pass
        connection.close()
    server_thread = threading.Thread(target=vnc, daemon=True)
    server_thread.start()

    class Stream:
        def __init__(self, raw):
            self.buffer = type("Buffer", (), {"raw": raw})()
    monkeypatch.setattr(relay.sys, "stdin", Stream(io.BytesIO(b"")))
    monkeypatch.setattr(relay.sys, "stdout", Stream(io.BytesIO()))
    monkeypatch.setattr(relay, "watch", lambda done: None)
    assert relay.main() == 0
    server_thread.join(10)
    server.close()
    states = [json.loads(line)["state"] for line in capfd.readouterr().err.splitlines() if "state" in line]
    assert states == ["ready"] and scripts == []
    # In a session of its own: the view may close before display.sh is
    # through, and one cut off between ending Chrome and starting it leaves
    # none (two relays in a row started two Chromes on a test Sprite).
    [(argv, options)] = started
    assert argv[0] == "bash" and argv[1].endswith("display.sh") and len(argv) == 2
    assert options["start_new_session"] is True and options["stdin"] == relay.subprocess.DEVNULL


def test_a_browser_runs_only_while_chrome_answers_and_its_screen_takes_a_connection(monkeypatch, tmp_path):
    """The short way needs both: Chrome answering with its tabs (cdp.py
    alone outlived a killed Chrome on a test Sprite, and the view would show
    an empty screen as ready) and the VNC server taking the connection.
    Sockets a VM's sleep left behind are files nobody listens on. Anything
    else is the long way, which says what it starts."""
    relay = load("relay")
    marker = tmp_path / "setup-done"
    monkeypatch.setattr(relay, "MARKER", str(marker))
    asked, chrome, screen = [], [OSError("refused")], [OSError("refused")]

    def cdp_get(path, timeout=3):
        asked.append((path, timeout))
        if isinstance(chrome[0], Exception):
            raise chrome[0]
        return chrome[0]

    def connect_vnc():
        if isinstance(screen[0], Exception):
            raise screen[0]
        return screen[0]
    monkeypatch.setattr(relay, "cdp_get", cdp_get)
    monkeypatch.setattr(relay, "connect_vnc", connect_vnc)
    # Not set up yet: install.sh comes first, and nothing is asked.
    assert relay.running() is None and asked == []
    marker.write_text("")
    assert relay.running() is None and asked == [(relay.TARGETS, relay.RUNNING_SECONDS)]
    # Chrome answers, the screen's socket is a file from before the VM slept.
    chrome[0] = b"[]"
    assert relay.running() is None
    screen[0] = object()
    assert relay.running() is screen[0]
    # A Chrome that is busy or half an answer (http.client's errors are no OSError).
    import http.client
    chrome[0] = http.client.IncompleteRead(b"")
    assert relay.running() is None


# --- Sprites calls ---------------------------------------------------------------------

def sprites(handler):
    return SpritesBackend("secret-token", transport=httpx.MockTransport(handler))


def test_the_old_gateway_service_and_the_servers_paths_go_through_the_api():
    seen = []

    def handler(request):
        seen.append((request.method, request.url.path, json.loads(request.content or b"null")))
        if request.method == "DELETE" and request.url.path.endswith("/services/view"):
            return httpx.Response(404)  # gone already: fine
        return httpx.Response(200, json={})
    backend = sprites(handler)
    backend.delete_service("consens-w-a", "view")
    backend.delete_path("consens-w-a", "/home/sprite/chats/c1", agent=False)
    backend.set_policy("consens-w-a", [{"domain": "pypi.org", "action": "allow"}])
    assert [(method, path) for method, path, _ in seen] == [
        ("DELETE", "/v1/sprites/consens-w-a/services/view"), ("DELETE", "/v1/sprites/consens-w-a/fs/delete"),
        ("POST", "/v1/sprites/consens-w-a/policy/network")]
    assert seen[1][2] == {"path": "/home/sprite/chats/c1", "workingDir": "/home/sprite", "recursive": True,
                          "asRoot": False}
    assert seen[2][2] == {"rules": [{"domain": "pypi.org", "action": "allow"}]}


def test_a_chat_folder_moves_as_the_agent_and_never_over_another(monkeypatch, tmp_path):
    """move_path (a chat's folder after a new title): as
    the agent's user through agent-run, "missing" and "taken" by exit code;
    the script itself, in a real bash, never moves over what exists."""
    backend = sprites(lambda request: httpx.Response(200, json={}))
    ran = []

    def collect(name, argv, *, limit, input=None):
        ran.append(argv)
        return {"a": 0, "b": 44, "c": 47}[argv[-2][-1]], b""
    monkeypatch.setattr(backend, "_collect", collect)
    assert [backend.move_path("consens-w-a", f"/home/agent/chats/{x}", "/home/agent/chats/new") for x in "abc"] == [
        "moved", "missing", "taken"]
    assert ran[0][:3] == ["sudo", "-n", "/bin/bash"] and "move" in ran[0]
    monkeypatch.setattr(backend, "_collect", lambda name, argv, *, limit, input=None: (1, b""))
    with pytest.raises(agent_vm.VMUnavailable):
        backend.move_path("consens-w-a", "/home/agent/chats/a", "/home/agent/chats/new")
    found = shutil.which("bash")
    if not found or sys.platform == "darwin":  # the VM's GNU mv -T; macOS has BSD mv
        return
    (tmp_path / "old").mkdir()
    (tmp_path / "old" / "f.txt").write_text("f")
    (tmp_path / "other").mkdir()

    def move(source, target):
        return subprocess.run([found, "-c", agent_vm.MOVE_SCRIPT, "move", source, target], cwd=tmp_path).returncode
    assert move("other", "old") == 47 and (tmp_path / "other").is_dir()
    assert move("nothing", "new") == 44
    assert move("old", "new") == 0 and (tmp_path / "new" / "f.txt").read_text() == "f"
    assert not (tmp_path / "old").exists()


def test_a_messages_start_reads_every_key_file_the_records_first(monkeypatch, tmp_path):
    """CHAT_SCRIPT reads every key file in ~/.secrets, the record's names
    first, at most agent_secrets.READ_KEYS: by the record's names alone (the
    newest agent_secrets.KEEP_NAMES), an older key still there would go to
    the model unmasked after a day or a restart. A
    half-written key, another name and a folder are no key. In a real bash."""
    from app.services import agent_secrets
    found = shutil.which("bash")
    if not found:
        pytest.skip("no bash")
    home = tmp_path.as_posix()
    keys = tmp_path / ".secrets"
    (keys / "NESTED_KEY").mkdir(parents=True)
    for name in ("AAA_KEY", "NEWER_KEY", "OLDEST_KEY"):
        (keys / name).write_bytes(f"sk-{name.lower()}-12345678\n".encode())
    (keys / ".DRAFT_KEY.part").write_bytes(b"sk-half-written-1234")
    (keys / "lower_key").write_bytes(b"sk-not-a-key-name-1234")
    (tmp_path / "NOTES.md").write_bytes(b"# notes\n")
    # The VM reads Linux procfs even when the test host is a Mac.
    (tmp_path / "meminfo").write_text("MemTotal: 8388608 kB\nMemFree: 524288 kB\nMemAvailable: 3145728 kB\n")

    class Bash:
        def run(self, name, argv, *, cwd, timeout, on_output, cancellation, input=None):
            assert argv[:4] == ["sudo", "-n", "/bin/bash", agent_vm.AGENT_RUN] and argv[6:8] == ["bash", "-c"]
            args = [arg.replace(agent_vm.HOME, home).replace("/proc/meminfo", '"$HOME/meminfo"') for arg in argv[7:]]
            done = subprocess.run([found, *args], input=input,
                                  capture_output=True, env={**os.environ, "HOME": home})
            on_output("stdout", done.stdout)
            return agent_vm.ExecOutcome(exit_code=done.returncode, timed_out=False, seconds=0.0)
    opened = agent_workspace.open_chat(Bash(), "consens-w-a", "chat1", keys=["NEWER_KEY", "GONE_KEY"])
    assert opened.keys == (("NEWER_KEY", "sk-newer_key-12345678"), ("AAA_KEY", "sk-aaa_key-12345678"),
                           ("OLDEST_KEY", "sk-oldest_key-12345678"))
    assert opened.notes["text"] == "# notes\n"
    assert opened.environment.startswith("system: ") and "8.0 GB memory (3.0 GB available)" in opened.environment
    assert "versions: " in opened.environment and (tmp_path / ".cache" / "consens" / "versions").is_file()
    monkeypatch.setattr(agent_secrets, "READ_KEYS", 2)
    opened = agent_workspace.open_chat(Bash(), "consens-w-a", "chat1", keys=["OLDEST_KEY"])
    assert [name for name, _ in opened.keys] == ["OLDEST_KEY", "AAA_KEY"]
    # The keys alone (the browser without the workbench) read the same files.
    monkeypatch.setattr(agent_secrets, "READ_KEYS", 64)
    assert agent_workspace.read_keys(Bash(), "consens-w-a", ["NEWER_KEY", "GONE_KEY"]) == (
        ("NEWER_KEY", "sk-newer_key-12345678"), ("AAA_KEY", "sk-aaa_key-12345678"),
        ("OLDEST_KEY", "sk-oldest_key-12345678"))
    shutil.rmtree(keys)
    assert agent_workspace.read_keys(Bash(), "consens-w-a", ["NEWER_KEY"]) == ()


def test_a_folder_the_agent_made_read_only_is_deleted_too(tmp_path):
    """DELETE_SCRIPT runs as the agent's user: a folder it made read-only
    (chmod -R a-w, Go's module cache) would fail rm -rf, and a chat's
    deletion would retry for ever with the chat left on "deleting"."""
    found = shutil.which("bash")
    locked = tmp_path / "chat" / "cache"
    locked.mkdir(parents=True)
    (locked / "mod.go").write_text("package m")
    locked.chmod(0o555)
    try:
        (locked / "probe").write_text("x")
        enforced = False
    except PermissionError:
        enforced = True
    if not found or not enforced:
        locked.chmod(0o755)
        pytest.skip("no bash, or folders' write bits hold nobody back here (Windows, root)")
    done = subprocess.run([found, "-c", agent_vm.DELETE_SCRIPT, "delete", str(tmp_path / "chat")])
    assert done.returncode == 0 and not (tmp_path / "chat").exists()


@pytest.mark.parametrize("mode", [0o644, 0o000])
def test_a_folder_the_agent_closed_to_itself_is_deleted_too(tmp_path, mode):
    """A folder without its search bit (chmod -R 644 to "fix" a site's
    rights, chmod -R 000): u+w alone would leave rm and chmod outside it,
    and a chat's deletion would retry for ever."""
    found = shutil.which("bash")
    locked = tmp_path / "chat" / "site"
    (locked / "assets").mkdir(parents=True)
    (locked / "assets" / "app.css").write_text("body{}")
    (locked / "assets").chmod(mode)
    locked.chmod(mode)
    try:
        (locked / "probe").write_text("x")
        enforced = False
    except PermissionError:
        enforced = True
    if not found or not enforced:
        locked.chmod(0o755)
        (locked / "assets").chmod(0o755)
        pytest.skip("no bash, or folders' bits hold nobody back here (Windows, root)")
    done = subprocess.run([found, "-c", agent_vm.DELETE_SCRIPT, "delete", str(tmp_path / "chat")])
    assert done.returncode == 0 and not (tmp_path / "chat").exists()


def test_the_policy_is_read_as_its_rules_or_not_at_all():
    """get_policy (agent_workspace.prepare restores what it read): the rules
    as set_policy takes them; anything else is the provider failing."""
    seen = []

    def handler(request):
        seen.append((request.method, request.url.path))
        return httpx.Response(200, json={"rules": [{"domain": "pypi.org", "action": "allow"}]})
    assert sprites(handler).get_policy("consens-w-a") == [{"domain": "pypi.org", "action": "allow"}]
    assert seen == [("GET", "/v1/sprites/consens-w-a/policy/network")]
    assert sprites(lambda request: httpx.Response(200, json={"rules": []})).get_policy("consens-w-a") == []
    for answer in (httpx.Response(200, json={}), httpx.Response(200, json={"rules": "all"}),
                   httpx.Response(200, json={"rules": ["pypi.org"]}), httpx.Response(200, text="<html>"),
                   httpx.Response(502)):
        with pytest.raises(agent_vm.VMUnavailable):
            sprites(lambda request, answer=answer: answer).get_policy("consens-w-a")


def test_a_chat_folder_is_only_ever_a_folder_of_its_own():
    assert agent_vm.chat_dir("abc123") == "/home/agent/chats/abc123"
    for bad in ("", "../x", "a/b", "a b", None):
        with pytest.raises(ValueError):
            agent_vm.chat_dir(bad)


# --- Deletion ------------------------------------------------------------------------------

def test_the_accounts_deletion_deletes_its_vm_and_the_browser_vm_of_before_by_their_names(store, fake_vm):
    """Also without a record: the names follow from the account, the old
    browser VM's too (agent_vm.old_browser_name)."""
    fake_vm.vms[agent_vm.workspace_name(UID)] = {"files": {}, "checkpoints": []}
    fake_vm.vms[agent_vm.old_browser_name(UID)] = {"files": {}, "checkpoints": []}
    agent_workspace.delete_for_account(store.db, UID, factory=fake_vm.backend)
    assert ("delete", agent_vm.workspace_name(UID)) in fake_vm.calls
    assert ("delete", agent_vm.old_browser_name(UID)) in fake_vm.calls and fake_vm.vms == {}
    assert agent_workspace.record(store.db, UID) == {}


def test_a_start_that_waited_through_the_accounts_deletion_makes_no_vm(store, fake_vm):
    """It passed its own check before the deletion began, then waited for
    the setup lock: a VM made now would belong to no account."""
    from app.services import persistence_guard
    persistence_guard.deletion_ref(store.db, UID).set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        agent_workspace.open_workspace(fake_vm.backend(), UID, db=store.db)
    assert fake_vm.vms == {}


def test_the_accounts_deletion_waits_for_a_setup_and_else_comes_again(store, fake_vm, monkeypatch):
    monkeypatch.setattr(agent_workspace, "DELETE_LOCK_SECONDS", .05)
    name = agent_vm.workspace_name(UID)
    fake_vm.vms[name] = {"files": {}, "checkpoints": []}
    with agent_workspace.setup_lock(name):
        with pytest.raises(agent_vm.VMUnavailable):
            agent_workspace.delete_for_account(store.db, UID, factory=fake_vm.backend)
        assert name in fake_vm.vms
    agent_workspace.delete_for_account(store.db, UID, factory=fake_vm.backend)
    assert fake_vm.vms == {}


def test_a_chats_folder_goes_as_the_agent_and_from_where_it_lay_before(store, fake_vm):
    name = agent_vm.workspace_name(UID)
    fake_vm.vms[name] = {"files": {"/home/agent/chats/c1/a.txt": b"a", "/home/sprite/chats/c1/old.txt": b"o"},
                         "checkpoints": []}
    agent_vm.delete_chat_vm(UID, "c1", {"name": name, "workspace": True}, factory=fake_vm.backend)
    assert fake_vm.vms[name]["files"] == {**{path: data for path, data in fake_vm.vms[name]["files"].items()
                                             if path.startswith("/home/sprite/.consens/")}}
    # The legacy folder through the server, the agent's through its user.
    assert ("delete", "/home/sprite/chats/c1") in fake_vm.server_files
    assert ("delete", "/home/agent/chats/c1") not in fake_vm.server_files
    # A workbench that is gone is not made again for it.
    fake_vm.calls.clear()
    agent_vm.delete_chat_vm(UID, "c2", {"name": agent_vm.workspace_name("someone"), "workspace": True},
                            factory=fake_vm.backend)
    agent_vm.delete_chat_vm("other", "c3", {"name": agent_vm.workspace_name("other"), "workspace": True},
                            factory=fake_vm.backend)
    assert not [call for call in fake_vm.calls if call[0] in {"ensure", "exec", "write"}]


def test_a_chats_deletion_brings_the_tools_up_to_date_only_under_the_setup_lock(store, fake_vm):
    """The deletion runs prepare under the setup lock: else after a new
    VERSION its setup.sh could run beside a message's start, the browser's
    warm-up or the live view on the same computer. It waits for a setup
    running and then finds the version there."""
    import threading
    from test_agent_vm import SETUP
    name = agent_vm.workspace_name(UID)
    fake_vm.vms[name] = {"files": {"/home/agent/chats/c1/a.txt": b"a"}, "checkpoints": []}
    lock = agent_workspace.setup_lock(name)
    lock.acquire()
    done = threading.Event()
    try:
        threading.Thread(target=lambda: (agent_vm.delete_chat_vm(UID, "c1", {"name": name, "workspace": True},
                                                                  factory=fake_vm.backend), done.set()),
                         daemon=True).start()
        assert not done.wait(.6)
        assert SETUP not in fake_vm.server
        # The setup that held the lock ends: the VM is at this version.
        agent_workspace.prepare(fake_vm.backend(), name)
    finally:
        lock.release()
    assert done.wait(5)
    assert fake_vm.server.count(SETUP) == 1
    assert "/home/agent/chats/c1/a.txt" not in fake_vm.vms[name]["files"]


# --- A new account's workspace before it is needed ---------------------------------

@pytest.fixture
def provisioning(monkeypatch):
    """On, as in Prod (the suite's default is off, conftest.py)."""
    monkeypatch.setenv("AGENT_WORKSPACE_PROVISION", "on")
    monkeypatch.setattr(agent_workspace, "_provisioned", set())


def test_a_new_accounts_first_message_makes_its_vm_in_the_background(store, fake_vm, provisioning):
    """In Prod a new account talked to the agent, then waited for the setup
    (57 s for the workbench alone). The account's first message makes the
    VM in the background, under its
    rules, with its Chrome started once and told to rest; the record names
    it first, so the account's deletion finds it."""
    thread = agent_workspace.provision(store, UID)
    thread.join(10)
    name = agent_vm.workspace_name(UID)
    record = agent_workspace.record(store.db, UID)
    assert record["name"] == name and "browser" not in record and record["provider"] == "fake"
    assert fake_vm.warmed == [name] and fake_vm.rested == [name] and fake_vm.requests == []
    assert fake_vm.vms[name]["policy"] == agent_vm.RULES
    assert fake_vm.vms[name]["files"][agent_workspace.VERSION_PATH] == agent_workspace.VERSION.encode()
    # Its estimates (what the chat counts down meanwhile) ended with it.
    assert agent_workspace.start_until(UID) is None
    # Once per process and account: no second look at the record.
    calls = len(fake_vm.calls)
    assert agent_workspace.provision(store, UID) is None and len(fake_vm.calls) == calls


def test_an_account_that_had_its_workspace_is_left_as_it_is(store, fake_vm, provisioning, monkeypatch):
    """A record that names the VM, and it is there: a message opened it
    before. Nothing is made, nothing woken. And off is off."""
    name = agent_vm.workspace_name(UID)
    agent_workspace.ref(store.db, UID).set({"name": name})
    fake_vm.backend().ensure(name)
    agent_workspace.provision(store, UID).join(10)
    assert [call[0] for call in fake_vm.calls if call[0] not in {"exists", "close"}] == ["ensure"]
    assert fake_vm.warmed == [] and fake_vm.vms[name]["files"] == {}
    monkeypatch.setenv("AGENT_WORKSPACE_PROVISION", "off")
    assert agent_workspace.provision(store, "another-account") is None


def test_a_view_opened_before_the_first_message_leaves_the_provisioning_nothing(store, fake_vm, provisioning):
    """The live view (or the terminal) names the VM on the record and makes
    it: the first message then makes nothing more. A record whose VM is gone
    gets it made again."""
    name = agent_vm.workspace_name(UID)
    agent_workspace.record_for_view(store, UID, provider="fake")
    fake_vm.backend().ensure(name)
    agent_workspace.provision(store, UID).join(10)
    assert fake_vm.warmed == [] and fake_vm.vms[name]["files"] == {}
    del fake_vm.vms[name]
    agent_workspace._provisioned.discard(UID)
    agent_workspace.provision(store, UID).join(10)
    assert fake_vm.warmed == [name]
    assert fake_vm.vms[name]["files"][agent_workspace.VERSION_PATH] == agent_workspace.VERSION.encode()


def test_the_provisioning_leaves_a_running_message_its_hold(store, fake_vm, provisioning):
    """The provisioning runs beside the account's first message, and a rest
    after its warm-up would shorten the hold of that message's browser calls
    to two minutes: a longer pause of the agent would let the VM sleep under
    it. While a message uses the workspace (in_use) the provisioning leaves
    the rest to that message's end."""
    from test_agent_vm import Agent, vm_loop
    name = agent_vm.workspace_name(UID)
    loop = vm_loop(store, Agent())
    agent_workspace.claim(store, UID, loop.chat_id, loop.turn_id, provider="fake")
    agent_workspace.provision(store, UID).join(10)
    assert fake_vm.warmed == [name] and fake_vm.rested == []
    # Without a message on it: warm, then rest.
    agent_workspace.release(store, UID, loop.turn_id)
    del fake_vm.vms[name]
    agent_workspace._provisioned.discard(UID)
    agent_workspace.provision(store, UID).join(10)
    assert fake_vm.warmed == [name, name] and fake_vm.rested == [name]


def test_a_messages_start_waits_for_the_setup_running_and_runs_none_of_its_own(store, fake_vm):
    """The account's provisioning holds the VM's setup (setup_lock): the
    message's start waits for it, then finds the version there, so setup.sh
    never runs twice side by side."""
    import threading
    from test_agent_vm import SETUP, Agent, vm_loop
    from app.services.agent_vm_tools import VmExecArgs
    from app.services.llm.provider_runtime import ProviderCancellation
    lock = agent_workspace.setup_lock(agent_vm.workspace_name(UID))
    lock.acquire()
    stop = ProviderCancellation()
    done = threading.Event()
    try:
        loop = vm_loop(store, Agent())

        def run():
            loop.vm_tools.exec(VmExecArgs(command="ls"), cancellation=stop)
            done.set()
        threading.Thread(target=run, daemon=True).start()
        assert not done.wait(.6)
        # The provisioning's setup ends: the workbench is there at this version.
        backend, name = fake_vm.backend(), agent_vm.workspace_name(UID)
        backend.ensure(name, agent_vm.RULES)
        agent_workspace.prepare(backend, name)
    finally:
        lock.release()
    try:
        assert done.wait(5)
        assert fake_vm.server.count(SETUP) == 1
    finally:
        stop.cancel()


def test_a_first_workbench_call_counts_down_the_setup_it_waits_for(store, fake_vm):
    """Every start of the account's one VM waits for the same setup
    (setup_lock), so a waiting call counts down any start of the account,
    not only those of its own kind: else a new account's first vm_exec would
    wait for the provisioning (a start of the browser's) without a bar, and
    the browser and the live view during a workbench's start alike."""
    import threading
    from test_agent_vm import Agent, vm_loop
    from app.api.routers import agent_workspace as workspace_router
    from app.services.agent_vm_tools import VmExecArgs
    from app.services.llm.provider_runtime import ProviderCancellation
    lock = agent_workspace.setup_lock(agent_vm.workspace_name(UID))
    lock.acquire()
    provisioning = agent_workspace.Start(UID, "browser").phase("setup")
    stop, reports, done = ProviderCancellation(), [], threading.Event()
    try:
        loop = vm_loop(store, Agent())
        tool = next(tool for tool in loop.vm_tools.tools() if tool.name == "vm_exec")

        def run():
            try:
                tool.execute(VmExecArgs(command="ls"), cancellation=stop, report=reports.append)
            finally:
                done.set()
        threading.Thread(target=run, daemon=True).start()
        end = time.monotonic() + 5
        while time.monotonic() < end and not any(fields.get("starting_until") for fields in reports):
            time.sleep(.05)
        assert any(fields.get("starting_until") for fields in reports)
    finally:
        provisioning.end()
        lock.release()
    try:
        assert done.wait(5)
        assert reports[-1].get("exit_code") == 0 and {"starting_until": None} in reports
    finally:
        stop.cancel()
    # The live view, while a message's workbench wakes the VM.
    bench = agent_workspace.Start(UID, "workbench").phase("cold")
    try:
        assert workspace_router._until(UID).get("until")
    finally:
        bench.end()
    assert workspace_router._until(UID) == {}


def test_starts_say_about_when_they_end_and_the_latest_counts():
    """What the chat and the live view count down (START_SECONDS, measured
    in Prod): the latest of the account's starts of a VM; a start never says
    an earlier end than it said before, and its end takes it out."""
    uid = "starts-account"
    now = datetime.now(timezone.utc)
    waking = agent_workspace.Start(uid, "browser").phase("cold")
    setting_up = agent_workspace.Start(uid, "browser").phase("setup")

    def left(**kwargs):
        until = agent_workspace.start_until(uid, ("browser",), **kwargs)
        return None if until is None else (until - now).total_seconds()
    assert 64 <= left() <= 66
    assert 14 <= left(besides=setting_up) <= 16
    assert agent_workspace.start_until(uid, ("workbench",)) is None
    setting_up.end()
    waking.phase("warm")
    assert 14 <= left() <= 16
    waking.end()
    assert left() is None


def test_a_new_vms_start_counts_the_browsers_installation_for_the_browser_alone():
    """A new account's VM took 95-109 s until its browser ran (Prod
    2026-11-07 to 11-09): the setup, then the browser's own installation.
    The estimate said the setup's 65 s for all of it, so the bar stood at
    "Almost done…" for the rest. Whoever waits for the browser is told both
    from the beginning; a call that waits for the workbench is told the
    setup, and nothing of the installation after it."""
    uid = "new-vm-account"
    now = datetime.now(timezone.utc)
    setup, install = agent_workspace.START_SECONDS["setup"], agent_workspace.START_SECONDS["install"]
    start = agent_workspace.Start(uid, "browser").phase("setup", then="install")

    def left(**kwargs):
        until = agent_workspace.start_until(uid, **kwargs)
        return None if until is None else (until - now).total_seconds()
    assert setup + install - 1 <= left() <= setup + install + 1
    assert setup - 1 <= left(bench=True) <= setup + 1
    # The setup is done: the browser installs, and the workbench waits for nothing.
    start.next()
    assert setup + install - 1 <= left() <= setup + install + 1
    assert left(bench=True) is None
    # A start that named nothing to follow goes on as it is.
    waking = agent_workspace.Start(uid, "workbench").phase("cold").next()
    assert 14 <= left(bench=True) <= 16
    waking.end()
    start.end()
    assert left() is None


def test_a_vm_made_just_now_names_the_installation_that_follows_its_setup(fake_vm):
    """open_workspace knows the VM is new: its start says the setup and
    what the browser needs after it; one that was there says how it wakes."""
    said = []

    class Start:
        def phase(self, phase, then=None):
            said.append((phase, then))
    agent_workspace.open_workspace(fake_vm.backend(), UID, start=Start())
    assert set(said) == {("setup", "install")}
    del said[:]
    agent_workspace.open_workspace(fake_vm.backend(), UID, start=Start())
    assert ("setup", "install") not in said


# --- The kit: what every workspace has before the agent asks ------------------------

@pytest.fixture
def kit(monkeypatch):
    """On, as in Prod (the suite's default is off, conftest.py)."""
    monkeypatch.setenv("AGENT_WORKSPACE_KIT", "on")


def kit_answers(fake_vm, *lines, exit_code=0):
    fake_vm.commands[agent_workspace.KIT_CHECK] = ([("stdout", "".join(line + "\n" for line in lines).encode())],
                                                   exit_code, .1)


def test_the_kit_installs_what_is_missing_apt_as_root_and_python_as_the_agent(fake_vm):
    """14 of 46 messages with the workspace began with an installation, and
    `apt install ffmpeg` took 39 s of one. The kit's packages are installed
    where they are missing: ffmpeg with the command vm_install_packages uses
    (it never removes a package), the Python packages by the agent's own
    pip into its own folders, never as root."""
    from app.services.agent_vm_tools import INSTALL_COMMAND
    name = agent_vm.workspace_name(UID)
    backend = fake_vm.backend()
    backend.ensure(name)
    kit_answers(fake_vm, "apt ffmpeg", "python pillow", "python playwright", "python not-in-the-kit")
    assert agent_workspace.install_kit(backend, name) == (("ffmpeg",), ("pillow", "playwright"))
    apt = INSTALL_COMMAND.format(packages="ffmpeg")
    pip = agent_workspace.KIT_PIP.format(packages="pillow playwright")
    assert [call[2] for call in fake_vm.calls if call[0] == "exec"] == [agent_workspace.KIT_CHECK, apt, pip]
    # Only apt ran with the provider's rights.
    assert fake_vm.server == [apt]
    assert "--user" in pip and "--no-cache-dir" in pip and "sudo" not in pip
    # A complete kit costs one look.
    kit_answers(fake_vm)
    calls = len(fake_vm.calls)
    assert agent_workspace.install_kit(backend, name) == ((), ())
    assert len(fake_vm.calls) == calls + 1


def test_the_kits_check_asks_dpkg_and_the_packages_metadata():
    """What is there, as the agent's user sees it: an apt package by dpkg's
    status, a Python package by its metadata, which a wheel unpacks last, so
    one half written (a checkpoint taken during the installation) is
    installed again. The names are the kit's, and the prompt says them."""
    from app.services import prompt_defaults
    check = agent_workspace.KIT_CHECK
    assert check.startswith("for name in ffmpeg; do ") and "dpkg-query -W -f='${Status}'" in check
    assert "metadata.version(name)" in check and check.endswith(
        " " + " ".join(agent_workspace.KIT_PYTHON) + " && { " + agent_workspace.KIT_WARM + "; }")
    for name in (*agent_workspace.KIT_APT, *agent_workspace.KIT_PYTHON):
        assert name in prompt_defaults.AGENT_VM_PROMPT
    assert "pip install playwright" not in prompt_defaults.AGENT_VM_PROMPT


def test_the_kit_builds_matplotlibs_font_cache_once_and_never_fails_for_it(tmp_path):
    """The first chart of a workspace waited for matplotlib's font cache
    inside the agent's command: the kit builds it after its installation and
    where a look finds it missing. A check that fails still fails (exit
    code), and a warm-up that fails never does. In a real bash."""
    found = shutil.which("bash")
    if not found:
        pytest.skip("no bash")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    calls = tmp_path / "calls"
    # A python3 that answers the check (nothing missing) and builds the cache on its import.
    fake = bin_dir / "python3"
    fake.write_text('#!/bin/bash\necho "$*" >> "%s"\ncase "$*" in *matplotlib.pyplot*) mkdir -p '
                    '"$HOME/.cache/matplotlib" && touch "$HOME/.cache/matplotlib/fontlist-v1.json";; esac\n'
                    % calls.as_posix())
    fake.chmod(0o755)
    home = tmp_path / "home"
    home.mkdir()
    env = {"HOME": home.as_posix(), "PATH": f"{bin_dir.as_posix()}:/usr/bin:/bin"}
    for _ in range(2):
        done = subprocess.run([found, "-c", agent_workspace.KIT_CHECK], capture_output=True, env=env)
        assert done.returncode == 0
    assert (home / ".cache" / "matplotlib" / "fontlist-v1.json").exists()
    assert calls.read_text().count("import matplotlib.pyplot") == 1
    fake.write_text("#!/bin/bash\nexit 1\n")
    done = subprocess.run([found, "-c", agent_workspace.KIT_CHECK], capture_output=True, env=env)
    assert done.returncode == 1
    fake.write_text('#!/bin/bash\ncase "$*" in *matplotlib.pyplot*) exit 1;; esac\n')
    shutil.rmtree(home / ".cache")
    done = subprocess.run([found, "-c", agent_workspace.KIT_CHECK], capture_output=True, env=env)
    assert done.returncode == 0


def test_a_failed_step_of_the_kit_leaves_the_other_its_try(fake_vm):
    from app.services.agent_vm_tools import INSTALL_COMMAND
    name = agent_vm.workspace_name(UID)
    backend = fake_vm.backend()
    backend.ensure(name)
    kit_answers(fake_vm, "apt ffmpeg", "python numpy")
    fake_vm.commands[INSTALL_COMMAND.format(packages="ffmpeg")] = ([("stderr", b"E: no network\n")], 100, 1.0)
    with pytest.raises(agent_vm.VMUnavailable) as failed:
        agent_workspace.install_kit(backend, name)
    assert str(failed.value) == "kit: apt exit 100"
    assert agent_workspace.KIT_PIP.format(packages="numpy") in [call[2] for call in fake_vm.calls if call[0] == "exec"]
    # A VM whose check does not run (its python3 gone) is a failure, not a complete kit.
    kit_answers(fake_vm, exit_code=127)
    with pytest.raises(agent_vm.VMUnavailable):
        agent_workspace.install_kit(backend, name)


def test_the_kit_is_looked_at_once_per_process_and_again_after_a_restore(store, fake_vm, kit, monkeypatch):
    """kit_later: one look per process and account once it was complete; a
    restore may have taken it away (a checkpoint from before, or from the
    middle of its installation), so the next message's end looks again. One
    that failed is tried with later messages, KIT_TRIES times at most."""
    name = agent_vm.workspace_name(UID)
    fake_vm.backend().ensure(name)
    agent_workspace.ref(store.db, UID).set({"name": name})
    kit_answers(fake_vm, "python pandas")
    agent_workspace.kit_later(UID).join(5)
    pip = agent_workspace.KIT_PIP.format(packages="pandas")
    assert [call[2] for call in fake_vm.calls if call[0] == "exec"] == [agent_workspace.KIT_CHECK, pip]
    assert agent_workspace.kit_later(UID) is None
    agent_workspace.mark_restored(store, UID)
    kit_answers(fake_vm)
    agent_workspace.kit_later(UID).join(5)
    assert [call[2] for call in fake_vm.calls if call[0] == "exec"].count(agent_workspace.KIT_CHECK) == 2
    # It never makes a VM: one that is gone is only a failed look.
    assert not [call for call in fake_vm.calls if call[0] == "ensure"][1:]
    agent_workspace.forget_kit(UID)
    kit_answers(fake_vm, exit_code=1)
    for _ in range(agent_workspace.KIT_TRIES):
        agent_workspace.kit_later(UID).join(5)
    assert agent_workspace.kit_later(UID) is None
    # Off is off.
    agent_workspace.forget_kit(UID)
    monkeypatch.setenv("AGENT_WORKSPACE_KIT", "off")
    assert agent_workspace.kit_later(UID) is None


def test_a_restore_during_the_kits_installation_asks_for_another_look(fake_vm, kit):
    """The look that ran while the VM went back to a checkpoint says nothing
    about the VM as it is now: it counts neither as done nor as failed, and
    no second installation starts beside it."""
    import threading
    name = agent_vm.workspace_name(UID)
    backend = fake_vm.backend()
    backend.ensure(name)
    entered, release = threading.Event(), threading.Event()

    class Slow(type(backend)):
        def exec(self, *args, **kwargs):
            entered.set()
            release.wait(5)
            return super().exec(*args, **kwargs)
    thread = agent_workspace.kit_later(UID, factory=lambda: Slow(fake_vm))
    assert entered.wait(5)
    assert agent_workspace.kit_later(UID) is None
    agent_workspace.forget_kit(UID)
    assert agent_workspace.kit_later(UID) is None
    release.set()
    thread.join(5)
    assert UID not in agent_workspace._kits
    agent_workspace.kit_later(UID).join(5)
    assert agent_workspace._kits[UID] == "done"


def test_the_kit_comes_after_the_provisioning_unless_a_message_uses_the_workspace(store, fake_vm, provisioning, kit,
                                                                                    monkeypatch):
    """A new account's VM gets its kit once its browser ran, in the
    background. While a message uses the workspace the kit waits for that
    message's end (VMSession._finish): the agent's own pip writes into the
    same folder."""
    from test_agent_vm import Agent, vm_loop
    asked = []
    monkeypatch.setattr(agent_workspace, "kit_later", lambda uid, factory=None: asked.append(uid))
    agent_workspace.provision(store, UID).join(10)
    assert asked == [UID]
    name = agent_vm.workspace_name(UID)
    loop = vm_loop(store, Agent())
    agent_workspace.claim(store, UID, loop.chat_id, loop.turn_id, provider="fake")
    del fake_vm.vms[name]
    agent_workspace._provisioned.discard(UID)
    agent_workspace.provision(store, UID).join(10)
    assert asked == [UID]


def test_a_message_that_used_the_workbench_brings_the_kit_at_its_end(store, fake_vm, monkeypatch):
    """Workspaces from before the kit get it this way, and one restored or
    made anew gets it back. After the message, on a thread of its own: no
    start and no command of the agent's waits for it. A message that never
    reached the workbench asks for nothing."""
    from test_agent_vm import Agent, vm_loop
    asked = []
    monkeypatch.setattr(agent_workspace, "kit_later", lambda uid, factory=None: asked.append((uid, factory)))
    loop = vm_loop(store, Agent([[("vm_exec", {"command": "ls"})]]))
    list(loop.run())
    loop.vm_tools.session.closer.join(5)
    assert asked == [(UID, loop.vm_tools.session._factory)]
    del asked[:]
    quiet = vm_loop(store, Agent(), request_id="two")
    list(quiet.run())
    if quiet.vm_tools.session.closer is not None:
        quiet.vm_tools.session.closer.join(5)
    assert asked == []


def test_pip_ends_with_its_own_exit_code_where_pyenv_cannot_rehash(tmp_path):
    """pyenv's exec hook pip-rehash swaps a wrapper in for pip that runs
    `pyenv rehash` after an installation and stops where the shims folder
    is not writable: for the agent's user every `pip install` that worked
    ended with exit 1 (test Sprite 2026-11-10). setup.sh's hook in
    /etc/pyenv.d runs after pyenv's own and gives the command back to pip
    itself there; where the shims can be written nothing changes. In a real
    bash."""
    setup = agent_workspace.tool_files()["setup.sh"].decode()
    begin = setup.index("cat > /etc/pyenv.d/exec/consens-rehash.bash <<'HOOK'\n")
    hook = setup[begin:setup.index("\nHOOK\n", begin)].split("\n", 1)[1]
    assert "install -d -m 0755 /etc/pyenv.d/exec" in setup[:begin]
    assert "chmod 644 /etc/pyenv.d/exec/consens-rehash.bash" in setup[begin:]
    found = shutil.which("bash")
    if not found:
        pytest.skip("no bash")
    (tmp_path / "writable" / "shims").mkdir(parents=True)

    def after(root, wrapped):
        # pyenv-exec's state once pip-rehash.bash ran, then this hook sourced, as pyenv does.
        script = ('pyenv-which() { echo "/versions/3.13/bin/$1"; }\n'
                  f'PYENV_ROOT="{root}"\nPYENV_COMMAND=pip\nPYENV_COMMAND_PATH=/hooks/pip-rehash/pip\n'
                  'PYENV_BIN_PATH=/hooks/pip-rehash\n'
                  + ('PYENV_REHASH_REAL_COMMAND=pip\n' if wrapped else '')
                  + hook + '\necho "$PYENV_COMMAND_PATH|$PYENV_BIN_PATH|${PYENV_REHASH_REAL_COMMAND:-}"\n')
        return subprocess.run([found, "-euc", script], check=True, capture_output=True, text=True).stdout.strip()
    # The agent's user: the shims are not its to write.
    assert after((tmp_path / "missing").as_posix(), True) == "/versions/3.13/bin/pip|/versions/3.13/bin|"
    # The provider's user: pyenv rehashes as before.
    assert after((tmp_path / "writable").as_posix(), True) == "/hooks/pip-rehash/pip|/hooks/pip-rehash|pip"
    # A command that is no installation was never wrapped.
    assert after((tmp_path / "missing").as_posix(), False) == "/hooks/pip-rehash/pip|/hooks/pip-rehash|"
