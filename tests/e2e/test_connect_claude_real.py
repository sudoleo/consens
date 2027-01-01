"""The real Claude Code in a real folder, through everything that is ours: the
built page, the app with its Firestore emulator and the program of this
repository (tests/connect/computer.mjs). Only started by hand
(docs/testing.md), because it uses the plan of whoever is signed in here:

    CONNECT_REAL=claude   the only way it runs, at most CONNECT_REAL_MOST questions per test (12)
    CONNECT_REAL_OUT      where the pictures and logs go

ChatGPT and consens' own models are played, so nothing but that plan is used.
"""
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account, open_page, whole
from test_connect_frontend import DESKTOP, PHONE, unfold
from test_connect_git_real import GIT, GitHub, git, shop  # noqa: F401 - the fixture
from test_connect_real import KIND, MOST, MOST_USED, Program, lines, serving, until

from tests.e2e_worker import port

pytestmark = [
    pytest.mark.skipif(KIND != "claude", reason="uses the plan of whoever is signed in here: only with CONNECT_REAL=claude"),
    pytest.mark.skipif(bool(os.environ.get("CI")), reason="never in the CI"),
]
PORT = port(8052)
OUT = Path(os.environ.get("CONNECT_REAL_OUT") or tempfile.gettempdir())
LONG = 240_000


class RealComputer(Computer):
    """The computer of the other tests with the Claude Code of this one."""

    def __init__(self, base, **env):
        self.between = Path(tempfile.mkdtemp(prefix="cl-")).resolve()
        command = shutil.which("claude") or str(Path.home() / ".local/bin/claude")
        (self.between / "timed.json").write_text(json.dumps({"command": command, "most": MOST}), encoding="utf-8")
        claude = Program.script(self.between / "claude", f'"{Path("tests/connect/timed_claude.mjs").resolve()}" "{self.between}"')
        # What this test may run in would tell Claude Code that it is a part of another one.
        kept = {name: os.environ.pop(name) for name in list(os.environ) if name.startswith(("CLAUDE", "ANTHROPIC"))}
        try:
            super().__init__(base, "", CONSENS_TEST_REAL="claude", CONSENS_TEST_CLAUDE=str(claude), **env)
        finally:
            os.environ.update(kept)

    def asked(self):
        return len([item for item in lines(self.between / "timed.jsonl") if item["event"] == "asked"])

    def close(self):
        super().close()
        records = Path.home() / ".claude" / "projects"
        for folder in (self.home, self.between):
            for record in records.glob(f"{re.sub(r'[^A-Za-z0-9]', '-', str(folder))}-*") if records.is_dir() else ():
                shutil.rmtree(record)
        shutil.rmtree(self.between, ignore_errors=True)


@pytest.fixture()
def world(tmp_path, shop, request):  # noqa: F811
    empty_account()
    github = GitHub(tmp_path)
    out = OUT / request.node.name
    out.mkdir(parents=True, exist_ok=True)
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all") as (base, log):
        computer = RealComputer(base, CONSENS_TEST_FOLDER=str(shop), CONSENS_TEST_CHECKS="1", PATH=f"{github.bin}{os.pathsep}{os.environ['PATH']}", **GIT)
        computer.github, computer.out = github, out
        try:
            yield base, computer
        finally:
            shutil.copy(computer.home / "log.txt", out / "program.txt")
            shutil.copy(log, out / "server.txt")
            (out / "turns.json").write_text(json.dumps(computer.turns(), indent=1, ensure_ascii=False), encoding="utf-8")
            (out / "asked.txt").write_text(str(computer.asked()), encoding="utf-8")
            computer.close()
            shutil.rmtree(Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(shop.resolve())), ignore_errors=True)
    empty_account()


def begin(browser, base, view=DESKTOP, model="haiku", level="folder", **settings):
    page = open_page(browser, base, view)
    page.set_default_timeout(30_000)
    used = page.evaluate("""async () => { for (let i = 0; i < 100 && !App.connect.devices()[0].providers.claude.usage?.length; i += 1) { await new Promise(done => setTimeout(done, 200)); await App.connect.load({ force: true }); }
      return App.connect.devices()[0].providers.claude.usage.map(item => [item.window, 1 - item.left]); }""")
    if not used or max(share for _, share in used) > MOST_USED:
        pytest.fail(f"Less than a fifth of the plan is left, or nobody knows: {used}")
    page.evaluate("""([model, settings]) => { for (const [name, value] of Object.entries(settings)) App.userSettings.set(name, value);
      App.agentChat.choosePlan(App.connect.entry(`plan:claude:${model}#${App.connect.devices()[0].id}`)); }""", [model, settings])
    if level:
        page.wait_for_function("() => App.connectAccess.of(App.connect.devices()[0].id)?.folders?.length === 1")
        page.evaluate("() => { App.connectAccess.ready(App.connect.devices()[0].id).then(done => { window.__let = done; }); }")
        page.wait_for_function("() => window.__let === true")
        page.evaluate("level => { const id = App.connect.devices()[0].id; App.connectAccess.choose(level, App.connectAccess.of(id).folders[0], id); }", level)
    return page


def ended(page, computer=None, name=""):
    """The whole answer. A question of the agent gets the picture `name` and a yes."""
    over = "() => App.runRegistry.visible() && !App.runRegistry.isExecuting(App.runRegistry.visible().runId)"
    asks = "() => [...document.querySelectorAll('.agent-hold-allow, .agent-hold button')].some(item => item.offsetWidth)"
    for number in range(12):
        page.wait_for_function(f"() => ({over})() || ({asks})()", timeout=LONG)
        if page.evaluate(over):
            break
        picture(page, computer, f"{name}-frage-{number}")
        print("ASKED", page.locator(".agent-hold:visible").first.inner_text())
        always = page.locator(".agent-hold:visible").get_by_role("button", name="Nur diesen Befehl im Chat immer erlauben")
        (always if always.count() else page.locator(".agent-hold-allow:visible")).first.click()
        page.wait_for_timeout(800)
    return page.locator("#agentAnswerBody").inner_text().strip()


def picture(page, computer, name):
    page.mouse.move(2, 200)
    page.wait_for_timeout(500)
    page.screenshot(path=str(computer.out / f"{name}.png"))


def test_a_change_is_checked_refined_committed_and_taken_back(browser, world, shop):  # noqa: F811
    base, computer = world
    page = begin(browser, base, plan_checker="same", plan_checker_known="same", plan_checker_depth="work", plan_checker_claude="haiku")
    ask(page, "Ändere src/price.js: price(net, country) soll für 'de' 19 % und für 'at' 20 % Mehrwertsteuer aufschlagen, sonst nichts. Kurz antworten.")
    page.wait_for_timeout(1500)
    picture(page, computer, "1-laeuft")
    ended(page)
    until(lambda: computer.turns()[0].get("agent_review", {}).get("status") in ("succeeded", "partial", "failed"), 240)
    whole(page)
    picture(page, computer, "2-geprueft")
    assert "0.2" in (shop / "src/price.js").read_text(encoding="utf-8") or "20" in (shop / "src/price.js").read_text(encoding="utf-8")
    assert computer.turns()[0]["agent_review"]["status"] in ("succeeded", "partial"), computer.turns()[0]["agent_review"]
    unfold(page)
    row = page.locator(".changed-files-item", has_text="price.js").first
    row.locator(".changed-files-file").click()
    picture(page, computer, "3-aenderung")

    if not page.locator("#connectPanel").is_visible():
        page.locator("#connectPanelButton").click()
    if not page.locator(".connect-panel-tools[open]").count():
        page.locator(".connect-panel-tools summary").click()
    page.locator("button.connect-panel-row", has_text="feat/mehrwertsteuer").click()
    level = page.locator('.connect-panel-scroll[data-kind="git"]')
    level.get_by_role("button", name="Committen, pushen und Pull Request öffnen").wait_for()
    picture(page, computer, "4-git")
    level.get_by_role("button", name="Committen", exact=True).click()
    page.wait_for_timeout(1000)
    ended(page, computer, "5")
    assert git(shop, "status", "--porcelain", "--", "src") == "", git(shop, "status")
    picture(page, computer, "5-committet")

    ask(page, "Schreib in README.md eine zweite Zeile: Preise mit Steuer. Sonst nichts.")
    page.wait_for_timeout(1000)
    ended(page)
    assert "Preise mit Steuer" in (shop / "README.md").read_text(encoding="utf-8")
    unfold(page.locator(".changed-files").last)
    page.locator(".changed-files", has_text="README.md").last.get_by_role("button", name="Zurücknehmen").click()
    page.wait_for_timeout(1500)
    picture(page, computer, "6-zurueck")
    if (again := page.locator("dialog[open], .agent-hold:visible").get_by_role("button", name="Zurücknehmen")).count():
        again.last.click()
    until(lambda: "Preise mit Steuer" not in (shop / "README.md").read_text(encoding="utf-8"), 20)
    picture(page, computer, "7-zurueckgenommen")
    assert page.failures == []
