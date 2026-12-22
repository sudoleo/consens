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
from test_connect_real import DESKTOP, Device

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

    def does(self, words):
        self.process.stdin.write(f"{words}\n")
        self.process.stdin.flush()
        return self.next("done")["result"]

    def close(self):
        self.process.kill()
        self.process.wait(timeout=15)


def test_an_answer_works_in_a_real_folder(browser, server, tmp_path):
    project = tmp_path / "shop"
    project.mkdir()
    (project / "notes.txt").write_text("one\ntwo\n", encoding="utf-8")
    (project / "alt.txt").write_text("old\n", encoding="utf-8")
    device = Device(browser, server, DESKTOP, tmp_path, "tisch")
    page, person = device.page, None
    try:
        made = page.evaluate("() => App.connectSetup.newPairing()")
        person = Person(server, tmp_path / "home", made["code"])
        assert person.does("grant folder") is True
        assert person.does(f"folder {project}") == ""
        page.wait_for_function("async () => { await App.connect.load({ force: true }); return App.connect.devices()[0]?.access === 1"
                               " && App.connect.devices()[0].providers.claude?.state === 'ready'; }", timeout=30000)
        page.evaluate("id => App.agentChat.choosePlan(App.connect.entry('plan:claude:opus#' + id))", person.device)
        page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=person.device)

        # Nothing beyond what the computer allows is offered as chosen.
        expect(page.locator("#composerAccess")).to_have_count(0)
        open_models(page)
        menu = page.locator(MENU)
        menu.locator('[data-picker-level="access"]').click()
        settled(menu)
        menu.locator('[data-focus-key="access:folder"]').click()
        menu.locator(".model-picker-access-option", has_text="shop").click()
        expect(page.locator("#composerAccess")).to_contain_text("shop")

        # This browser is let in at the computer, if the pairing has not done it.
        page.locator("#questionInput").fill("edit allow choose several")
        allow = page.get_by_role("button", name="Erlauben", exact=True)
        if page.evaluate("id => App.connectAccess.of(id).key.state", person.device) != "allowed":
            allow.click()
            code = page.locator("#approveDialog .approve-code")
            expect(code).to_have_text(re.compile(r"^\d{4} \d{4}$"))
            assert person.does("approve") == [code.inner_text()]
            expect(page.locator("#approveDialog")).to_be_hidden(timeout=10000)
        page.locator("#sendButton").click()

        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator(".agent-hold-evidence-text")).to_have_text("git push", timeout=20000)
        device.shot("befehl")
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
        device.shot("dateien")
        box.locator(".changed-files-undo").click()
        expect(box.locator(".changed-files-title")).to_have_text("Rückgängig gemacht")
        assert (project / "notes.txt").read_text(encoding="utf-8") == "one\ntwo\n"
        assert (project / "alt.txt").exists() and not (project / "new/neu.txt").exists()
        box.locator(".changed-files-undo").click()
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert")
        assert (project / "new/neu.txt").exists()

        # The chat keeps its folder over a reload; the key is still the same one.
        page.reload()
        device.ready()
        page.locator(".sidebar .bookmark").first.click()
        expect(page.locator(".changed-files .changed-files-title")).to_have_text("3 Dateien geändert", timeout=20000)
        expect(page.locator("#composerAccess")).to_contain_text("shop")

        # Taken away at any time: the next message on it is refused in words.
        page.evaluate("id => App.connectAccess.refresh(id, { force: true })", person.device)
        assert person.does("grant own") is True
        page.locator("#questionInput").fill("hello")
        page.locator("#sendButton").click()
        expect(page.locator(".plan-card:visible")).to_contain_text("nicht erlaubt", timeout=20000)
        assert not device.errors
    finally:
        if person:
            person.close()
        device.context.close()
