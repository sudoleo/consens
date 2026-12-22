"""Work on real folders once through everything that is ours: the built page
with its own key, the app with its Firestore emulator, the line and the program.
Only the provider programs are stand-ins (tests/connect/fake_driver.mjs), and the
person at the computer is played by tests/connect/person.mjs. No account, no
model, no money.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from queue import Empty, Queue

import pytest
from playwright.sync_api import expect
from test_connect_frontend import MENU, open_models, settled
from test_connect_real import DESKTOP, PHONE, Device

from app.core.e2e_profile import E2E_PROJECT_ID, assert_safe_e2e_environment

ROOT = Path(__file__).resolve().parents[2]
PORT = 8046


@pytest.fixture()
def server(tmp_path):
    env = {**os.environ, "E2E_TEST_MODE": "1", "FIRESTORE_EMULATOR_HOST": os.environ.get("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8085"),
           "GOOGLE_CLOUD_PROJECT": E2E_PROJECT_ID, "GCLOUD_PROJECT": E2E_PROJECT_ID, "FIREBASE_PROJECT_ID": E2E_PROJECT_ID,
           "MOCK_LLM": "1", "MOCK_AUTH": "0", "MOCK_LLM_DELAY_MS": "0", "OPENROUTER_API_KEY": "e2e-dummy-key",
           "CONNECT_ACCESS": "all", "CONNECT_CLAUDE": "all", "CONNECT_CHATGPT": "all"}
    env.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
    assert_safe_e2e_environment(env)
    base, log = f"http://127.0.0.1:{PORT}", tmp_path / "server.txt"
    with log.open("w", encoding="utf-8") as out:
        process = subprocess.Popen([sys.executable, "-m", "uvicorn", "tests.e2e.connect_real_server:app", "--port", str(PORT), "--log-level", "warning"],
                                   cwd=ROOT, env=env, stdout=out, stderr=out)
        try:
            for _ in range(600):
                assert process.poll() is None, log.read_text(encoding="utf-8")[-3000:]
                try:
                    with urllib.request.urlopen(f"{base}/app", timeout=5):
                        break
                except (urllib.error.URLError, OSError):
                    time.sleep(0.1)
            yield base
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()


class Person:
    """Somebody at the computer: every method is a click there."""

    def __init__(self, base, home, code):
        env = {name: value for name, value in os.environ.items() if not name.startswith(("CLAUDE", "ANTHROPIC", "CODEX", "OPENAI"))}
        self.said, self.log = Queue(), []
        self.process = subprocess.Popen([shutil.which("node"), str(ROOT / "tests/connect/person.mjs")], cwd=ROOT, text=True, encoding="utf-8",
                                        env={**env, "CONSENS_BASE": base, "CONSENS_HOME": str(home), "CONNECT_CODE": code},
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        threading.Thread(target=self.listen, daemon=True).start()
        self.device = self.next("ready")["device"]

    def listen(self):
        for line in self.process.stdout:
            self.log.append(line)
            try:
                self.said.put(json.loads(line))
            except json.JSONDecodeError:
                pass

    def next(self, event):
        try:
            while (found := self.said.get(timeout=30))["event"] != event:
                pass
            return found
        except Empty:
            pytest.fail(f"no {event}: {''.join(self.log)[-3000:]}")

    def does(self, do, **more):
        """Decides something there and returns what is open afterwards."""
        self.process.stdin.write(f"{json.dumps({'do': do, **more})}\n")
        self.process.stdin.flush()
        now = self.next("decided")
        assert now["error"] == "", now
        return now

    def sees(self, check):
        """Looks until something is asked of them."""
        for _ in range(100):
            if found := check(self.does("show")):
                return found
            time.sleep(0.1)
        pytest.fail("nothing was asked at the computer")

    def close(self):
        self.process.kill()
        self.process.wait(timeout=15)


def sends(page, text):
    page.locator("#questionInput").click()
    page.locator("#questionInput").fill(text)
    page.locator("#sendButton").click()


def test_an_answer_works_in_a_real_folder(browser, server, tmp_path):
    project = tmp_path / "shop"
    project.mkdir()
    (project / "notes.txt").write_text("one\ntwo\n", encoding="utf-8")
    (project / "alt.txt").write_text("old\n", encoding="utf-8")
    pictures = Path(os.environ.get("AGENT_SCREENSHOTS") or tmp_path)
    pictures.mkdir(parents=True, exist_ok=True)
    desk = Device(browser, server, DESKTOP, pictures, "echt-tisch")
    page, person, phone = desk.page, None, None
    try:
        # Connected from this browser, which is allowed there from the start.
        person = Person(server, tmp_path / "home", page.evaluate("() => App.connectSetup.newPairing()")["code"])
        for _ in range(100):
            page.evaluate("() => App.connect.load({ force: true })")
            if page.evaluate("() => App.connect.devices()[0]?.access === 1 && App.connect.devices()[0].providers.claude?.state === 'ready'"):
                break
            page.wait_for_timeout(200)
        choose = "id => App.agentChat.choosePlan(App.connect.entry('plan:claude:opus#' + id))"
        page.evaluate(choose, person.device)
        page.wait_for_function("id => App.connectAccess.of(id)?.key.state === 'allowed'", arg=person.device)
        chip = page.locator("#composerAccess")
        expect(chip).to_have_count(0)

        # The level is asked for here and given there, and so is the folder.
        open_models(page)
        menu = page.locator(MENU)
        menu.locator('[data-picker-level="access"]').click()
        settled(menu)
        menu.locator('[data-focus-key="access:all"]').click()
        assert person.sees(lambda now: now["question"]) == "access"
        person.does("grant", level="all")
        expect(chip).to_contain_text("Ganzer Computer", timeout=10000)
        menu.locator('[data-focus-key="access:folder"]').click()
        menu.locator('[data-focus-key="access:choose"]').click()
        assert person.sees(lambda now: now["question"]) == "folder"
        person.does("folder", path=str(project))
        expect(chip).to_contain_text("shop", timeout=10000)
        page.keyboard.press("Escape")

        # A command is allowed, the question answered.
        sends(page, "edit silent allow choose several")
        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator(".agent-hold-evidence-text")).to_have_text("git push", timeout=20000)
        desk.shot("befehl")
        card.locator(".agent-hold-continue").click()
        expect(card.locator(".agent-ask-row")).to_have_count(2)
        card.locator(".agent-ask-row").nth(1).click()
        card.locator(".agent-hold-continue").click()
        answer = page.locator("#agentAnswerBody")
        expect(answer).to_contain_text("from the fake plan.", timeout=20000)
        expect(answer).to_contain_text('allow={"action":"continue"}')
        expect(answer).to_contain_text('"picked":[1]')

        # What it changed, line by line, back and forth.
        box = page.locator(".changed-files")
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert", timeout=20000)
        box.locator(".changed-files-item", has_text="notes.txt").locator("button").click()
        expect(box.locator(".file-diff-line.is-added .file-diff-text")).to_have_text("from the answer")
        assert box.locator(".file-diff-line.is-added .file-diff-number").inner_text() == "3"
        desk.shot("dateien")
        # Written by a command: nothing proves that it was the AI, so it asks.
        box.locator(".changed-files-undo").click()
        asked = page.locator(".changed-files-dialog")
        asked.get_by_role("checkbox", name="notes.txt").click()
        asked.locator(".changed-files-go").click()
        expect(box.locator(".changed-files-title")).to_have_text("Rückgängig gemacht")
        expect(box).to_contain_text("2 Dateien blieben, wie sie sind, weil du sie nicht ausgewählt hast.")
        assert (project / "notes.txt").read_text(encoding="utf-8") == "one\ntwo\n" and (project / "new/neu.txt").exists()
        expect(asked).to_have_count(0)
        box.locator(".changed-files-undo").click()
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert")
        box.locator(".changed-files-undo").click()
        asked.get_by_role("checkbox", name="Alle auswählen").click()
        asked.locator(".changed-files-go").click()
        expect(box.locator(".changed-files-title")).to_have_text("Rückgängig gemacht")
        assert (project / "notes.txt").read_text(encoding="utf-8") == "one\ntwo\n"
        assert (project / "alt.txt").exists() and not (project / "new/neu.txt").exists()
        box.locator(".changed-files-undo").click()
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert")
        assert (project / "new/neu.txt").exists()

        # After a reload the chat, its folder and the key are still there. A no goes on without.
        page.reload()
        desk.ready()
        page.locator(".sidebar .bookmark").first.click()
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert", timeout=20000)
        expect(chip).to_contain_text("shop")
        sends(page, "allow")
        card.locator(".agent-hold-deny").click(timeout=20000)
        expect(answer).to_contain_text('allow={"action":"deny"}', timeout=20000)
        expect(answer).to_contain_text("from the fake plan.", timeout=20000)

        # Turned down, the chat still takes nothing unsigned.
        page.evaluate("() => App.connectAccess.choose('own')")
        expect(chip).to_have_count(0)

        # Another device of the account: the same number here and there, then it may.
        phone = Device(browser, server, PHONE, pictures, "echt-handy")
        phone.page.locator("#toggleSidebarButton").click()
        phone.rows().first.click()
        other = phone.page
        expect(other.locator(".changed-files").first).to_be_visible(timeout=20000)
        other.locator("#questionInput").click()
        other.locator("#questionInput").fill("hello")
        other.get_by_role("button", name="Erlauben", exact=True).click()
        code = other.locator("#approveDialog .approve-code")
        expect(code).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        [waiting] = person.sees(lambda now: now["waiting"])
        assert waiting["code"] == code.inner_text()
        phone.shot("geraet")
        person.does("approve", id=waiting["id"])
        expect(other.locator("#approveDialog")).to_be_hidden(timeout=10000)
        other.locator("#sendButton").click()
        expect(other.locator("#agentAnswerBody")).to_contain_text("Hello from the fake plan.", timeout=20000)

        # Back in the folder. Taken away at any time: what comes next is refused in words.
        other.evaluate("id => App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0])", person.device)
        expect(other.locator("#composerAccess")).to_contain_text("shop")
        person.does("grant", level="own")
        sends(other, "hello again")
        expect(other.locator("body")).to_contain_text(re.compile("nicht erlaubt|darf dort nicht mehr arbeiten"), timeout=20000)
        assert not desk.errors and not phone.errors
    finally:
        if person:
            person.close()
        for one in (desk, phone):
            if one:
                one.context.close()
