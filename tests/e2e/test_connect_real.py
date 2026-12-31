"""The whole way of an own plan once, for real: the built page, the app with
its Firestore emulator, the program as connect/ makes it now and the Claude Code of this
computer. Only started by hand (docs/testing.md), because it uses up a little of
the plan of whoever is signed in here:

    CONNECT_REAL=claude   the real Claude Code, at most CONNECT_REAL_MOST questions (12)
    CONNECT_REAL=dry      a stand-in that costs nothing, to try the way itself
    CONNECT_REAL_OUT      where result.json, the logs and the pictures go
    CONNECT_REAL_PROGRAM  another built program, such as the signed one in static/connect

The program works in folders of its own and installs nothing.
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path

import pytest
from playwright.sync_api import expect

from app.core.e2e_profile import assert_safe_e2e_environment
from tests.e2e_worker import PROJECT_ENV, port
from test_phase4_frontend import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB

KIND = os.environ.get("CONNECT_REAL", "")
pytestmark = [
    pytest.mark.skipif(KIND not in ("claude", "dry"), reason="uses the plan of whoever is signed in here: only with CONNECT_REAL"),
    pytest.mark.skipif(bool(os.environ.get("CI")), reason="never in the CI"),
]

ROOT = Path(__file__).resolve().parents[2]
UID = "connect-real"
PORT, LINE_PORT = port(8046), port(8047)
MOST = int(os.environ.get("CONNECT_REAL_MOST", "12"))
MOST_USED = 0.8
MODEL = "haiku" if KIND == "claude" else "opus"
COUNT = "Zähle von 1 bis 400. Nur die Zahlen, alle, mit Leerzeichen getrennt."
DESKTOP = {"viewport": {"width": 1280, "height": 860}}
PHONE = {"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True, "device_scale_factor": 2}

# When a question was sent, and when each new state of the answer was painted.
WATCH = r"""
window.__watch = () => {
  const run = window.__run = { asked: 0, seen: [] };
  const body = () => document.querySelector('#agentAnswerBody');
  let last = body()?.textContent.trim() || '';
  document.addEventListener('click', event => { if (event.target.closest('#sendButton') && !run.asked) run.asked = Date.now(); }, { capture: true });
  const look = () => {
    if (window.__run !== run) return;
    const text = body()?.offsetParent ? body().textContent.trim() : '';
    if (text !== last) {
      const seen = { text: last = text };
      run.seen.push(seen);
      requestAnimationFrame(() => setTimeout(() => { seen.at = Date.now(); }));
    }
    requestAnimationFrame(look);
  };
  look();
};
"""


class Line:
    """The way from the program to the server, which can be cut."""

    def __init__(self, port, target):
        self.target, self.open, self.pairs = target, True, set()
        self.door = socket.create_server(("127.0.0.1", port))
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                near, _ = self.door.accept()
            except OSError:
                return
            if not self.open:
                near.close()
                continue
            far = socket.create_connection(("127.0.0.1", self.target))
            for end in (near, far):
                end.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            self.pairs.add((near, far))
            for source, sink in ((near, far), (far, near)):
                threading.Thread(target=self.pump, args=(source, sink), daemon=True).start()

    @staticmethod
    def pump(source, sink):
        try:
            while data := source.recv(65536):
                sink.sendall(data)
        except OSError:
            pass
        for end in (source, sink):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    def cut(self):
        self.open = False
        for pair in list(self.pairs):
            for end in pair:
                try:
                    end.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.pairs.clear()

    def mend(self):
        self.open = True
        return time.time() * 1000

    def close(self):
        self.cut()
        self.door.close()


def until(check, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if value := check():
            return value
        time.sleep(0.05)
    pytest.fail("waited in vain")


def lines(file):
    return [json.loads(line) for line in file.read_text(encoding="utf-8").splitlines()] if file.exists() else []


class Program:
    """The program in a home of its own, with the timed Claude Code."""

    def __init__(self, folder, out, base):
        self.home, self.files, self.out, self.base, self.process = folder / "home", folder / "files", out, base, None
        self.home.mkdir(mode=0o700)
        # Between two releases the one in static/connect is older than what is to be tried.
        self.entry = Path(os.environ.get("CONNECT_REAL_PROGRAM") or folder / "consens-connect.mjs").resolve()
        if not os.environ.get("CONNECT_REAL_PROGRAM"):
            subprocess.run([shutil.which("node"), str(ROOT / "scripts/build_connect.mjs"), "--out", str(self.entry)], cwd=ROOT, check=True, timeout=60)
        between = folder / "claude"
        between.mkdir()
        self.timed = between / "timed.jsonl"
        if KIND == "claude":
            command = shutil.which("claude") or str(Path.home() / ".local/bin/claude")
        else:
            shutil.copy(ROOT / "tests/connect/fake_claude.mjs", folder / "claude.mjs")
            # A malformed title is retried after every answer, exhausting the same budget as the questions.
            (folder / "fake.json").write_text(json.dumps({"chatTitle": "Ein Wort merken", "usage": {"subtype": "success", "response": {
                "rate_limits_available": True, "rate_limits": {"five_hour": {"utilization": 12.5, "resets_at": None}}}}}), encoding="utf-8")
            command = str(self.script(folder / "stand-in", f'"{folder / "claude.mjs"}"'))
        (between / "timed.json").write_text(json.dumps({"command": command, "most": MOST}), encoding="utf-8")
        claude = self.script(between / "claude", f'"{ROOT / "tests/connect/timed_claude.mjs"}" "{between}"')
        (self.home / "settings.json").write_text(json.dumps({"claude": str(claude)}), encoding="utf-8")
        self.env = {**{name: value for name, value in os.environ.items() if not name.startswith(("CLAUDE", "ANTHROPIC"))},
                    "CONSENS_HOME": str(self.home), "CONSENS_FILES": str(self.files), "CONSENS_SERVICE": "off", "CONSENS_BASE": base}

    @staticmethod
    def script(file, words):
        file.write_text(f'#!/bin/sh\nexec "{shutil.which("node")}" {words} "$@"\n', encoding="utf-8")
        file.chmod(0o755)
        return file

    def pair(self, code):
        """As a person does it: in a terminal, which asks for the account, this browser and the level."""
        done = subprocess.run(
            [sys.executable, str(ROOT / "tests/connect/terminal.py"), shutil.which("node"), str(self.entry), "pair", code],
            input=b"j\nn\n3\n", capture_output=True, env=self.env, timeout=60, check=False)
        assert (self.home / "device.json").exists(), done.stdout.decode(errors="replace")[-600:]

    def start(self):
        with (self.out / "program.txt").open("w", encoding="utf-8") as log:
            self.process = subprocess.Popen([shutil.which("node"), str(self.entry), "run"], env=self.env, stdout=log, stderr=log)

    def log(self, event):
        return [line for line in lines(self.home / "connect.log") if line["event"] == event]

    def last_turn(self):
        turns = [json.loads(file.read_text(encoding="utf-8")) for file in self.home.glob("accounts/*/chats/*/turns/*.json")]
        return max(turns, key=lambda turn: turn["created_at"])

    def connected_after(self, moment):
        found = [at for line in self.log("connected") if (at := stamp(line["at"])) >= moment]
        return found[0] if found else 0

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.process.kill()
        # Claude Code keeps its own record of a folder; what a failed run left of ours goes too.
        ours = re.sub(r"[^A-Za-z0-9]", "-", str(self.files.resolve()))
        records = Path.home() / ".claude" / "projects"
        for record in records.glob(f"{ours}-*") if records.is_dir() else ():
            shutil.rmtree(record)


def stamp(text):
    from datetime import datetime
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000


@contextmanager
def serving(tmp_path, port=PORT, app="connect_real_server", **switches):
    env = {**os.environ, "E2E_TEST_MODE": "1", "FIRESTORE_EMULATOR_HOST": os.environ.get("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8085"),
           **PROJECT_ENV,
           "MOCK_LLM": "1", "MOCK_AUTH": "0", "MOCK_LLM_DELAY_MS": "0", "OPENROUTER_API_KEY": "e2e-dummy-key", "CONNECT_ACCESS": "all", "CONNECT_CLAUDE": "all",
           # Codex would be fetched for the first look at a plan nobody asks here.
           "CONNECT_CHATGPT": "off", **switches}
    env.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
    assert_safe_e2e_environment(env)
    base, log = f"http://127.0.0.1:{port}", tmp_path / "server.txt"
    with log.open("w", encoding="utf-8") as out:
        process = subprocess.Popen([sys.executable, "-m", "uvicorn", f"tests.e2e.{app}:app", "--port", str(port), "--log-level", "warning"],
                                   cwd=ROOT, env=env, stdout=out, stderr=out)
        try:
            for _ in range(600):
                assert process.poll() is None, log.read_text(encoding="utf-8")[-3000:]
                try:
                    with urllib.request.urlopen(f"{base}/app", timeout=5):
                        break
                except (urllib.error.URLError, OSError):
                    time.sleep(0.1)
            yield base, log
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()


@pytest.fixture()
def server(tmp_path):
    with serving(tmp_path) as served:
        yield served


class Device:
    """One browser of the account: the desk or the phone."""

    def __init__(self, browser, base, options, out, name):
        self.out, self.name, self.phone, self.errors = out, name, options is PHONE, []
        self.context = browser.new_context(**options, color_scheme="light")
        self.context.add_cookies([{"name": "consens_lang", "value": "de", "url": base}])
        self.context.add_init_script(f"window.__E2E_INITIAL_UID = {json.dumps(UID)};{WATCH}")
        for part, source in (("app", FIREBASE_APP_STUB), ("auth", FIREBASE_AUTH_STUB)):
            self.context.route(f"https://www.gstatic.com/firebasejs/9.22.0/firebase-{part}.js",
                               lambda route, _request, source=source: route.fulfill(content_type="application/javascript", body=source))
        self.context.route("https://cloud.umami.is/**", lambda route: route.fulfill(content_type="application/javascript", body=""))
        self.page = self.context.new_page()
        self.page.on("pageerror", lambda error: self.errors.append(str(error)[:300]))
        self.page.goto(f"{base}/app", wait_until="domcontentloaded")
        self.ready()

    def ready(self):
        self.page.wait_for_function("() => window.__consensioAuthState?.known === true && window.App?.connect?.fresh?.() === true", timeout=30000)

    def shot(self, name):
        self.page.wait_for_timeout(300)
        self.page.screenshot(path=str(self.out / f"{self.name}-{name}.png"))

    def ask(self, question):
        page = self.page
        page.locator("#questionInput").click()
        page.locator("#questionInput").fill(question)
        page.evaluate("() => window.__watch()")
        page.locator("#sendButton").click()

    def begun(self):
        self.page.wait_for_function("() => window.__run.seen.some(item => item.text && item.at)", timeout=90000)

    def settled(self):
        self.page.wait_for_function("() => !App.runRegistry.isExecuting(App.runRegistry.visible()?.runId)", timeout=90000)
        # The words of the last piece still come in one by one.
        self.page.wait_for_function("""() => {
          const text = document.querySelector('#agentAnswerBody').innerText, now = performance.now();
          if (text !== window.__still?.text) window.__still = { text, since: now };
          return now - window.__still.since > 400;
        }""")
        return self.page.locator("#agentAnswerBody").inner_text().strip()

    def run(self):
        """(sent, first text painted)"""
        run = self.page.evaluate("() => window.__run")
        return run["asked"], next(item["at"] for item in run["seen"] if item["text"])

    def rows(self):
        # A closed drawer can still have laid-out rows outside the viewport.
        if self.phone and not self.page.locator("#appSidebar.active").count():
            self.page.locator("#toggleSidebarButton").click()
            expect(self.page.locator("#appSidebar.active")).to_be_visible()
        return self.page.locator(".sidebar .bookmark:visible")


def counted(text):
    """Every number once and in order: nothing lost, nothing twice."""
    numbers = [int(number) for number in re.findall(r"\d+", text)]
    assert numbers == list(range(1, len(numbers) + 1)), text[-200:]
    return len(numbers)


def measured(program, device, before):
    """What one question took, split at the pipe to Claude Code."""
    sent, seen = device.run()
    events = lines(program.timed)[before:]
    asked = next(item for item in events if item["event"] == "asked")
    text = next(item for item in events if item["event"] == "text" and item["at"] >= asked["at"])
    opened = next((item for item in events if item["event"] == "opened" and item["pid"] == asked["pid"]), None)
    ready = next((item for item in events if item["event"] == "ready" and item["pid"] == asked["pid"]), None)
    # Its own start is Claude's time as well, and the script between is nobody's.
    start = ready["at"] - opened["at"] if opened and ready else 0
    between = opened["at"] - opened["began"] if opened else 0
    total, answer = seen - sent, text["at"] - asked["at"]
    return {"cold": bool(opened), "total": total, "claude": answer, "claude_start": start,
            "consens": total - answer - start - between, "way_there": asked["at"] - sent - start - between, "way_back": seen - text["at"]}


def test_an_own_plan_from_the_pairing_to_the_goodbye(browser, server, tmp_path):
    base, server_log = server
    out = Path(os.environ.get("CONNECT_REAL_OUT") or tmp_path / "out")
    out.mkdir(parents=True, exist_ok=True)
    # Short, because the program's socket lies in it.
    folder = Path(tempfile.mkdtemp(prefix="cr-")).resolve()
    line = Line(LINE_PORT, PORT)
    program = Program(folder, out, f"http://127.0.0.1:{LINE_PORT}")
    result = {"kind": KIND, "model": MODEL, "questions": [], "open_on_second": [], "reconnect": [], "done": []}
    devices = []

    def went(step):
        result["done"].append(step)

    def question(device, words, *, whole=True):
        before = len(lines(program.timed))
        device.ask(words)
        device.begun()
        text = device.settled() if whole else ""
        result["questions"].append({"device": device.name, **measured(program, device, before)})
        return text

    def whole(device):
        """The page has all of the answer, as the computer keeps it."""
        until(lambda: program.last_turn()["status"] != "pending", 90)
        kept = program.last_turn()
        assert kept["status"] == "completed"
        last = re.findall(r"\d+", kept["assistant_response"])[-1]
        expect(device.page.locator("#agentAnswerBody")).to_contain_text(re.compile(rf"\b{last}\s*$"), timeout=30000)
        assert counted(device.settled()) == int(last) > 100
        return int(last)

    try:
        desk = Device(browser, base, DESKTOP, out, "desk")
        devices.append(desk)
        page = desk.page

        # Pairing, with the line from the page.
        page.evaluate("() => { App.connectSetup.open({ terminal: true, plan: 'claude' }); }")
        dialog = page.locator("#connectDialog")
        command = dialog.locator("code")
        expect(command).to_contain_text(re.compile(r"[0-9A-Z]{5}-[0-9A-Z]{5}"))
        clicked = time.time() * 1000
        program.pair(re.search(r"\b[0-9A-Z]{5}-[0-9A-Z]{5}\b", command.inner_text())[0])
        program.start()
        page.wait_for_function("() => App.connect.devices?.()[0]?.providers?.claude?.state === 'ready'", timeout=60000)
        expect(dialog.get_by_role("button", name="Loslegen")).to_be_visible(timeout=15000)
        result["pairing"] = round(time.time() * 1000 - clicked)
        dialog.get_by_role("button", name="Loslegen").click()
        expect(dialog).to_be_hidden()
        device_id = page.evaluate("() => App.connect.devices()[0].id")
        went("pair")

        # The limits, before anything is asked and without a question of our own.
        page.locator("#quotaTrigger").click()
        limits = page.locator("#sidebarQuota.is-open")
        expect(limits).to_contain_text(re.compile(r"\d+\s*%"), timeout=20000)
        page.wait_for_function("() => App.connect.devices()[0].providers.claude.usage.length", timeout=20000)
        desk.shot("limits")
        used = page.evaluate("() => App.connect.devices()[0].providers.claude.usage.map(item => [item.window, 1 - item.left])")
        result["used_before"] = {name: round(share, 2) for name, share in used}
        assert not [item for item in lines(program.timed) if item["event"] == "asked"]
        if max(share for _, share in used) > MOST_USED:
            pytest.fail(f"Less than a fifth of the plan is left, nothing was asked: {used}")
        page.keyboard.press("Escape")
        went("limits")

        page.evaluate("id => App.agentChat.choosePlan(App.connect.entry(id))", f"plan:claude:{MODEL}#{device_id}")
        first = question(desk, "Merk dir das Wort Apfel. Antworte nur mit: Gemerkt")
        desk.shot("first")
        assert first
        went("first question")
        second = question(desk, "Welches Wort? Antworte nur mit dem Wort.")
        if KIND == "claude":
            assert "Apfel" in second
        went("follow-up")

        # Checked by consens' models, which are played here.
        check = page.locator("#agentAnswer").get_by_role("button", name="Von consens prüfen lassen", exact=True)
        check.click()
        expect(page.locator("#agentAnswer .plan-check-now")).to_contain_text("consens prüft…")
        page.wait_for_function("() => ['succeeded', 'partial'].includes(App.runRegistry.visible()?.consensus.completedTurn?.agent_review?.status)"
                               " || Boolean([...document.querySelectorAll('#agentAnswer .agent-evidence-link:not([hidden])')].find(item => item.offsetWidth))", timeout=60000)
        desk.shot("checked")
        went("check by consens")

        # The same chat on the phone.
        phone = Device(browser, base, PHONE, out, "phone")
        devices.append(phone)
        for _ in range(3):
            row = phone.rows().first.locator("p")
            expect(row).to_be_visible(timeout=15000)
            phone.page.evaluate("""() => {
                window.__watch();
                document.addEventListener("click", () => { window.__run.opened = Date.now(); },
                                          {once: true, capture: true});
            }""")
            row.click()
            phone.begun()
            result["open_on_second"].append(phone.page.evaluate("() => __run.seen.find(item => item.text).at - __run.opened"))
            expect(phone.page.locator("#agentAnswerBody")).to_contain_text(second)
            if len(result["open_on_second"]) < 3:
                # A reload restores the address asynchronously. Measuring another
                # open on the same visible chat would wait for text that never changes.
                phone.page.reload()
                phone.ready()
                answer = phone.page.locator("#agentAnswerBody")
                expect(answer).to_contain_text(second, timeout=15000)
                phone.page.locator("#mobileNewRunButton").click()
                expect(answer).to_be_hidden()
        phone.shot("opened")
        went("open on the phone")
        third = question(phone, "Wie viele Buchstaben hat es? Antworte nur mit der Zahl.")
        if KIND == "claude":
            assert "5" in third
        phone.shot("answered")
        went("go on from the phone")

        # Stop in the middle. The desk comes back to the chat first, which moved on meanwhile.
        page.reload()
        desk.ready()
        desk.rows().first.locator("p").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text(third)
        question(desk, COUNT, whole=False)
        # A click right after the one that sent counts as the same gesture (query-send.js).
        page.wait_for_timeout(600)
        stopped = time.time() * 1000
        page.locator("#sendButton").click()
        page.wait_for_function("() => !App.runRegistry.isExecuting(App.runRegistry.visible()?.runId)")
        result["stop"] = round(time.time() * 1000 - stopped)
        desk.settled()
        until(lambda: [item for item in program.log("run_ended") if item["code"] == "cancelled"])
        kept = page.locator("#agentAnswerBody").inner_text()
        assert 0 < counted(kept) < 400
        desk.shot("stopped")
        went("stop")

        # The line breaks in the middle of an answer and comes back.
        question(desk, COUNT, whole=False)
        line.cut()
        time.sleep(1.5)
        desk.shot("cut")
        mended = line.mend()
        back = until(lambda: program.connected_after(mended), 30)
        result["reconnect"].append(round(back - mended))
        result["after_a_cut"] = whole(desk)
        went("cut line")

        # The page is loaded again in the middle of an answer.
        question(desk, COUNT, whole=False)
        page.reload()
        desk.ready()
        if not page.evaluate("() => Boolean(App.runRegistry.visible())"):
            result["reload_needs_a_click"] = True
            desk.rows().first.locator("p").click()
        result["after_a_reload"] = whole(desk)
        desk.shot("reloaded")
        went("reload")

        # Two more times without a question, and one new chat for a third cold start.
        for _ in range(2):
            line.cut()
            time.sleep(1.5)
            mended = line.mend()
            result["reconnect"].append(round(until(lambda: program.connected_after(mended), 30) - mended))
        page.wait_for_function("async () => { await App.connect.load({ force: true }); return App.connect.devices()[0].online; }", timeout=20000)
        page.locator("#newRunButton").click()
        question(desk, "Antworte nur mit: Hallo")
        went("second chat")

        # Deleting takes the chat, and what Claude Code wrote down of it.
        accounts = program.home / "accounts"
        # The shared helper-ends.json lives beside the chat directories.
        def chats():
            return [folder for folder in accounts.glob("*/chats/*") if folder.is_dir()]

        records = Path.home() / ".claude" / "projects"
        ours = re.sub(r"[^A-Za-z0-9]", "-", str(program.files.resolve()))
        result["chats_before"] = len(chats())
        if KIND == "claude":
            assert list(records.glob(f"{ours}-*")), "Claude Code keeps its record elsewhere now"
        while count := desk.rows().count():
            row = desk.rows().first
            row.hover()
            row.locator(".bookmark-menu-button").click()
            page.get_by_role("menuitem", name="Löschen").click()
            page.get_by_role("button", name="Chat löschen", exact=True).click()
            expect(desk.rows()).to_have_count(count - 1)
        until(lambda: not chats(), 30)
        if KIND == "claude":
            until(lambda: not list(records.glob(f"{ours}-*")), 10)
        went("delete")

        # The computer goes: it is off the list, and the program ends by itself.
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        page.locator(f'[data-focus="more-{device_id}"]').click()
        page.get_by_role("menuitem", name="Trennen").click()
        page.locator("dialog[open]").last.get_by_role("button", name="Trennen").click()
        program.process.wait(timeout=20)
        page.wait_for_function("() => !App.connect.devices().length", timeout=15000)
        assert "token" not in json.loads((program.home / "device.json").read_text(encoding="utf-8"))
        went("disconnect")
        result["page_errors"] = [error for device in devices for error in device.errors]
        assert not result["page_errors"]
    finally:
        if devices and "disconnect" not in result["done"]:
            for device in devices:
                device.shot("failed")
        result["asked"] = len([item for item in lines(program.timed) if item["event"] == "asked"])
        (out / "result.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
        for device in devices:
            device.context.close()
        program.close()
        line.close()
        for file in (program.home / "connect.log", program.timed, server_log):
            if file.exists():
                shutil.copy(file, out / file.name)
        shutil.rmtree(folder, ignore_errors=True)
