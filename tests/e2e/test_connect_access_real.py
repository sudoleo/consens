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
from reading_order import read_as_seen
from test_connect_access import ask_before_commands
from test_connect_frontend import settled, unfold
from test_connect_real import DESKTOP, PHONE, Device

from app.core.e2e_profile import assert_safe_e2e_environment
from tests.e2e_worker import PROJECT_ENV, PROJECT_ID, port

ROOT = Path(__file__).resolve().parents[2]
PORT = port(8046)


@pytest.fixture()
def server(tmp_path):
    env = {**os.environ, "E2E_TEST_MODE": "1", "FIRESTORE_EMULATOR_HOST": os.environ.get("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8085"),
           **PROJECT_ENV,
           "MOCK_LLM": "1", "MOCK_AUTH": "0", "MOCK_LLM_DELAY_MS": "0", "OPENROUTER_API_KEY": "e2e-dummy-key",
           "CONNECT_ACCESS": "all", "CONNECT_CLAUDE": "all", "CONNECT_CHATGPT": "all"}
    env.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
    assert_safe_e2e_environment(env)
    # Other files use the same account and emulator: a reviewer chosen there would check the answers here as well.
    emptied = urllib.request.Request(f"http://{env['FIRESTORE_EMULATOR_HOST']}/emulator/v1/projects/{PROJECT_ID}/databases/(default)/documents", method="DELETE")
    urllib.request.urlopen(emptied, timeout=10).close()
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
            if page.evaluate("() => App.connect.devices()[0]?.access >= 1 && App.connect.devices()[0].providers.claude?.state === 'ready'"):
                break
            page.wait_for_timeout(200)
        choose = "id => App.agentChat.choosePlan(App.connect.entry('plan:claude:opus#' + id))"
        page.evaluate(choose, person.device)
        page.wait_for_function("id => App.connectAccess.of(id)?.key.state === 'allowed'", arg=person.device)
        chip = page.locator("#composerAccess")
        expect(chip).to_have_text("Ordner wählen")

        # The level is asked for here and given there, and so is the folder.
        chip.click()
        menu = page.locator("#connectPlaceMenu")
        settled(menu)
        menu.locator('[data-key="all"]').click()
        assert person.sees(lambda now: now["question"]) == "access"
        person.does("grant", level="all", confirmed=True, device=person.device, consent=2)
        expect(chip).to_contain_text("Ganzer Computer", timeout=10000)
        # With the button still there, the open menu follows the grant.
        expect(chip).to_have_attribute("aria-expanded", "true")
        settled(menu)
        expect(menu.locator('[data-key="auto"]')).to_have_attribute("aria-checked", "true")
        menu.locator('[data-key="choose"]').click()
        assert person.sees(lambda now: now["question"]) == "folder"
        person.does("folder", path=str(project))
        expect(chip).to_contain_text("shop", timeout=10000)
        page.keyboard.press("Escape")

        # A command is allowed, the question answered.
        ask_before_commands(page)
        sends(page, "edit allow choose several")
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

        # What it changed, line by line.
        box = page.locator(".changed-files")
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert", timeout=20000)
        unfold(box)
        box.locator(".changed-files-item", has_text="notes.txt").locator("button").click()
        expect(box.locator(".file-diff-line.is-added .file-diff-text")).to_have_text("from the answer")
        assert box.locator(".file-diff-line.is-added .file-diff-number").inner_text() == "3"
        desk.shot("dateien")

        # After a reload the chat, its folder and the key are still there, also
        # where the chat is open before the computer's list of chats is there. A no goes on without.
        late, holding = [], [True]
        page.route("**/connect/d/*/bookmarks?*", lambda route: late.append(route) if holding else route.continue_())
        page.reload()
        desk.ready()
        page.locator(".sidebar .bookmark").first.click()
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert", timeout=20000)
        assert late
        expect(chip).to_have_count(0)
        holding.clear()
        for held in late:
            held.continue_()
        expect(chip).to_contain_text("shop")
        sends(page, "allow")
        card.locator(".agent-hold-deny").click(timeout=20000)
        expect(answer).to_contain_text('allow={"action":"deny"}', timeout=20000)
        expect(answer).to_contain_text("from the fake plan.", timeout=20000)

        # The last question of this chat: its answer has it, the next one asks nothing, and switched off it asks again.
        sends(page, "allow")
        # The denied card can still be fading out with the very same command.
        current = page.locator("#agentHold[data-id] .agent-hold-card:visible")
        expect(current.locator(".agent-hold-evidence-text")).to_have_text("git push", timeout=20000)
        read_as_seen(current)
        desk.shot("letzte-frage")
        current.get_by_role("button", name="Full Auto für diesen Chat einschalten").click()
        expect(answer).to_contain_text('allow={"action":"continue"}', timeout=20000)
        expect(answer).to_contain_text("from the fake plan.", timeout=20000)
        sends(page, "allow host page")
        for asked in ("allow", "host", "page"):
            expect(answer).to_contain_text(f'{asked}={{"action":"continue"}}', timeout=20000)
        expect(card).to_have_count(0)
        chip.click()
        settled(menu)
        expect(menu.locator('[data-key="auto"]')).to_have_attribute("aria-checked", "true")
        desk.shot("full-auto")
        menu.locator('[data-key="auto"]').click()
        expect(menu.locator('[data-key="auto"]')).to_have_attribute("aria-checked", "false")
        page.keyboard.press("Escape")
        sends(page, "allow")
        card.locator(".agent-hold-deny").click(timeout=20000)
        expect(answer).to_contain_text('allow={"action":"deny"}', timeout=20000)

        # Turned down, the chat still takes nothing unsigned.
        page.evaluate("() => App.connectAccess.choose('own')")
        expect(chip).to_have_text("Neuer Ordner")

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


def test_a_change_of_the_persons_own_in_the_way_is_named_before_and_kept_after(browser, server, tmp_path):
    project = tmp_path / "shop"
    project.mkdir()
    ground = "".join(f"zeile {number}\n" for number in range(1, 41))
    (project / "preis.txt").write_text(ground, encoding="utf-8")
    (project / "texte.txt").write_text(ground, encoding="utf-8")
    theirs = ground.replace("zeile 20\n", "zeile 20, von mir\n")
    pictures = Path(os.environ.get("AGENT_SCREENSHOTS") or tmp_path)
    pictures.mkdir(parents=True, exist_ok=True)
    desk = Device(browser, server, DESKTOP, pictures, "echt-eigenes")
    page, person = desk.page, None

    opener, panel = page.locator("#connectPanelButton"), page.locator("#connectPanel")

    def shots(name, at, *, details=False):
        for width, height in ((1440, 900), (390, 844), (320, 568)):
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(350)
            if details and opener.get_attribute("aria-expanded") == "false":
                opener.click()
            if details:
                expect(at.locator(".agent-changes-kind").first).to_be_visible()
            at().evaluate("node => node.scrollIntoView({ block: 'start' })")
            page.wait_for_timeout(250)
            assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
            desk.shot(f"{name}-{width}")
        page.set_viewport_size({"width": 1440, "height": 900})

    try:
        person = Person(server, tmp_path / "home", page.evaluate("() => App.connectSetup.newPairing()")["code"])
        person.does("grant", level="all", confirmed=True, device=person.device, consent=2)
        person.does("folder", path=str(project))
        for _ in range(100):
            page.evaluate("() => App.connect.load({ force: true })")
            if page.evaluate("() => App.connect.devices()[0]?.access >= 1 && App.connect.devices()[0].providers.claude?.state === 'ready'"):
                break
            page.wait_for_timeout(200)
        page.evaluate("id => App.agentChat.choosePlan(App.connect.entry('plan:claude:opus#' + id))", person.device)
        page.evaluate("() => App.connectAccess.reload()")
        page.wait_for_function("id => App.connectAccess.of(id)?.key.state === 'allowed' && App.connectAccess.of(id)?.folders?.length", arg=person.device)
        page.evaluate("id => App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0])", person.device)
        page.evaluate("id => { App.connectSeveral.set(true); App.connectSeveral.flip('plan:chatgpt:gpt-test#' + id); }", person.device)
        changed = {"preis.txt": ground.replace("zeile 20\n", "zeile 20, von der KI\n"), "texte.txt": ground.replace("zeile 20\n", "zeile 20, neu\n")}
        sends(page, f"save {json.dumps(changed)}")
        page.locator(".several-take:visible").nth(1).wait_for(timeout=20000)

        # Meanwhile the person works on both, on one of them at the same place.
        (project / "preis.txt").write_text(theirs, encoding="utf-8")
        (project / "texte.txt").write_text(ground.replace("zeile 2\n", "zeile 2, von mir\n"), encoding="utf-8")
        page.locator(".several-take:visible").first.click()
        # The chat itself stays free of it: the list is a level of the panel.
        panel, opener = page.locator("#connectPanel"), page.locator("#connectPanelButton")
        waits = panel.get_by_role("button", name="2 Dateien noch nicht im Projekt")
        expect(opener).to_have_class(re.compile("is-asking"), timeout=20000)
        expect(page.locator(".several-missing")).to_be_hidden()
        opener.click()
        waits.click()
        expect(panel).to_have_attribute("data-level", "missing")
        rows = panel.locator(".agent-changes-item:visible")
        expect(rows).to_have_count(2, timeout=15000)
        mark = rows.filter(has_text="preis.txt").locator(".agent-changes-kind")
        expect(mark).to_have_text("Auch im Projekt geändert")
        expect(rows.filter(has_text="texte.txt").locator(".agent-changes-kind")).to_have_count(0)

        def listed():
            # A narrower window hides the panel until the person asks for it.
            if opener.get_attribute("aria-expanded") == "false":
                opener.click()
            if waits.is_visible():
                waits.click()
            expect(mark).to_be_visible()
            return panel.locator(".agent-changes")

        shots("vorher", listed)

        # Taken over goes only what fits: the line of the person stays, and the way out is offered.
        listed()
        panel.get_by_role("button", name="Ins Projekt übernehmen").click()
        expect(panel).to_contain_text("1 Datei ist jetzt im Projekt.", timeout=20000)
        expect(rows).to_have_count(1)
        expect(mark).to_have_text("Auch im Projekt geändert")
        assert (project / "preis.txt").read_text(encoding="utf-8") == theirs
        assert (project / "texte.txt").read_text(encoding="utf-8") == ground.replace("zeile 2\n", "zeile 2, von mir\n").replace("zeile 20\n", "zeile 20, neu\n")
        panel.get_by_role("button", name="Von der KI zusammenführen lassen").click()
        expect(page.get_by_text(re.compile("^Übernimm die Änderungen aus der Antwort von .+ ins Projekt\\.$")).first).to_be_visible(timeout=20000)
        expect(page.locator("#agentAnswerBody")).to_contain_text("from the fake plan.", timeout=20000)
        # This AI only says hello: asking it alone has touched nothing.
        assert (project / "preis.txt").read_text(encoding="utf-8") == theirs

        # The AI takes its own version, and says nothing of it.
        sends(page, "carry")
        box = page.locator(".changed-files:visible").last
        unfold(box)
        row = box.locator(".changed-files-item", has_text="preis.txt")
        expect(row.locator(".changed-files-kind")).to_have_text("Andere Änderung ersetzt", timeout=20000)
        assert (project / "preis.txt").read_text(encoding="utf-8") == changed["preis.txt"]
        row.locator(".changed-files-file").click()
        expect(row.locator(".file-diff-line.is-removed")).to_contain_text("zeile 20, von mir")
        with page.expect_download() as given:
            row.get_by_role("button", name="Vorherige Fassung herunterladen").click()
        assert given.value.suggested_filename == "preis.txt"
        assert Path(given.value.path()).read_text(encoding="utf-8") == theirs
        shots("nachher", lambda: box)
        page.emulate_media(color_scheme="dark")
        shots("nachher-dunkel", lambda: box)

        # Saved like that, and shown the same after a reload.
        page.reload()
        desk.ready()
        page.locator(".sidebar .bookmark").first.click()
        unfold(box)
        expect(row.locator(".changed-files-kind")).to_have_text("Andere Änderung ersetzt", timeout=20000)
        assert not desk.errors
    finally:
        if person:
            person.close()
        desk.context.close()
