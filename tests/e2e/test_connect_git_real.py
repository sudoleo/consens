"""A developer's change from the first question to the merged pull request: the
built page, the app with its Firestore emulator, the program, and Git itself in
a small repository with a remote of its own (docs/connect.md, "Stand des
Projekts"). Only the words of the two plans (tests/connect/scripted.mjs) and
what GitHub says (a stand-in for `gh`) are written down here.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DARK, DESKTOP, PHONE, suffix, unfold
from test_connect_real import serving, until

from tests.e2e_worker import port

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the stand-in for gh is a script")
PORT = port(8048)
GIT = {"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
PRICE = """export function price(net, country) {
  const vat = country === "de" ? 0.19 : 0;
  return net * (1 + vat);
}
"""
VAT = "Rechne die Mehrwertsteuer in den Preis ein."
COMMIT = "Committe die offenen Änderungen, pushe den Branch und öffne einen Pull Request nach main."
FIX = "Ein Prüfer hat hier eine Anmerkung."
TESTS = "Lass die Tests laufen."
CHECKS = "Im Pull Request #12 sind Checks fehlgeschlagen."
SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": VAT, "answer": "Der Preis enthält jetzt die Mehrwertsteuer.", "marks": [], "mends": [],
     "files": {"src/price.js": PRICE, "test/price.test.js": "import { price } from '../src/price.js';\nconsole.assert(price(100, 'de') === 119);\n"},
     "work": [{"changed": "src/price.js", "code": 'const vat = country === "de" ? 0.19 : 0;', "kind": "doubtful", "note": "Für alle anderen Länder ist die Steuer 0. In Österreich sind es 20 Prozent."}]},
    {"ask": TESTS, "answer": "Alle Tests sind grün, auch `src/price.js:2` und [der Test](test/price.test.js:1). Mit `npm test` startest du sie selbst.", "marks": [], "mends": [], "steps": [{"command": "npm test", "prints": "✔ price.test.js (38 ms)\n✔ cart.test.js (112 ms)\n", "output": "✔ 214 Tests\n"}]},
    {"ask": FIX, "answer": "Die Anmerkung stimmt. Österreich rechnet jetzt mit 20 Prozent.", "marks": [], "mends": [],
     "files": {"src/price.js": PRICE.replace('country === "de" ? 0.19 : 0', '{ de: 0.19, at: 0.2 }[country] ?? 0')}},
    {"ask": COMMIT, "answer": "Committet, gepusht und als Pull Request #12 geöffnet.", "marks": [], "mends": [],
     "runs": ["git add -A && git commit -qm 'Mehrwertsteuer im Preis' && git push -q -u origin HEAD"]},
    {"ask": CHECKS, "answer": "Der Test prüfte noch den alten Preis.", "marks": [], "mends": [], "files": {"test/price.test.js": "// neu\n"}},
], "whole": [{"changed": "src/price.js", "code": 'const vat = country === "de" ? 0.19 : 0;', "kind": "doubtful", "note": "Der Test rechnet mit 19 Prozent, der Warenkorb noch mit 16."}]}
PULL = {"number": 12, "title": "Mehrwertsteuer im Preis", "url": "https://github.com/rosterei/shop/pull/12", "state": "OPEN", "isDraft": False, "baseRefName": "main", "mergeable": "MERGEABLE",
        "reviewDecision": "", "headRefOid": "a" * 40, "isCrossRepository": False, "updatedAt": "2026-12-25T10:00:00Z"}


def check(name, conclusion=""):
    return {"name": name, "workflowName": "CI", "status": "COMPLETED" if conclusion else "IN_PROGRESS", "conclusion": conclusion, "startedAt": "2026-12-25T10:00:00Z", "detailsUrl": f"https://github.com/rosterei/shop/actions/runs/1/job/2"}


def git(folder, *args):
    return subprocess.run(["git", *args], cwd=folder, env={**os.environ, **GIT}, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture()
def shop(tmp_path):
    folder, far = tmp_path / "shop", tmp_path / "far.git"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(far))
    git(tmp_path, "init", "-q", "-b", "main", str(folder))
    (folder / "src").mkdir()
    (folder / "src/price.js").write_text("export function price(net) {\n  return net;\n}\n", encoding="utf-8")
    (folder / "README.md").write_text("# Rösterei\n", encoding="utf-8")
    git(folder, "add", ".")
    git(folder, "commit", "-qm", "Anfang")
    git(folder, "remote", "add", "origin", "https://github.com/rosterei/shop.git")
    git(folder, "config", "remote.origin.pushurl", str(far))
    git(folder, "push", "-q", "-u", "origin", "main")
    git(folder, "switch", "-qc", "feat/mehrwertsteuer")
    return folder


class GitHub:
    def __init__(self, folder):
        self.bin, self.answer = folder / "bin", folder / "pulls.json"
        self.bin.mkdir()
        self.say()
        (self.bin / "gh").write_text(f"#!/bin/sh\n[ \"$1\" = run ] && printf 'test\\tRun tests\\t2026-12-25T10:00:00Z expected 119 but got 120\\n' || cat '{self.answer}'\n", encoding="utf-8")
        (self.bin / "gh").chmod(0o755)

    def say(self, *checks, **pull):
        self.answer.write_text(json.dumps([{**PULL, "statusCheckRollup": list(checks), **pull}] if checks or pull else []), encoding="utf-8")


@pytest.fixture()
def served(tmp_path, shop):
    empty_account()
    script = tmp_path / "script"
    script.mkdir()
    (script / "script.json").write_text(json.dumps(SCRIPT), encoding="utf-8")
    github = GitHub(tmp_path)
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all") as (base, log):
        computer = Computer(base, script, CONSENS_TEST_FOLDER=str(shop), CONSENS_TEST_CHECKS="1", PATH=f"{github.bin}{os.pathsep}{os.environ['PATH']}", **GIT)
        computer.let("review", "mend", "round")
        try:
            yield base, computer, github
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def begin(browser, base, view, depth="work"):
    page = open_page(browser, base, view)
    page.evaluate("""depth => { if (depth) { App.userSettings.set("plan_checker", "other"); App.userSettings.set("plan_checker_known", "other"); App.userSettings.set("plan_checker_depth", depth); }
      App.agentChat.choosePlan(App.connect.entry(`plan:chatgpt:gpt-6.3-astra#${App.connect.devices()[0].id}`)); }""", depth)
    page.wait_for_function("() => App.connectAccess.of(App.connect.devices()[0].id)?.folders?.length === 1")
    page.evaluate("() => { App.connectAccess.ready(App.connect.devices()[0].id).then(done => { window.__let = done; }); }")
    page.wait_for_function("() => window.__let === true")
    page.evaluate("() => { const id = App.connect.devices()[0].id; App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0], id); }")
    return page


def ended(page, words):
    expect(page.locator("#agentAnswerBody")).to_contain_text(words, timeout=20_000)
    page.wait_for_function("() => !App.runRegistry.isExecuting(App.runRegistry.visible()?.runId)")


def level(page, settled=False):
    """The branch, one level down in the panel. On a phone the panel makes room for the message that was sent.
    `settled`: the lookup this begins by itself is over, and whatever GitHub says from then on only a click brings."""
    if not page.locator("#connectPanel").is_visible():
        page.locator("#connectPanelButton").click()
    if not page.locator(".connect-panel.is-deeper").count():
        # Until Git has answered, the row only says the name of the branch.
        if not page.locator(".connect-panel-tools[open]").count():
            page.locator(".connect-panel-tools summary").click()
        row = page.locator("button.connect-panel-row", has_text="feat/mehrwertsteuer")
        if settled:
            page.evaluate("""() => { performance.setResourceTimingBufferSize(2000); addEventListener("click", () => { window.__entered = performance.now(); }, { capture: true, once: true }); }""")
        row.click()
        if settled:
            # An earlier lookup can still be under way: only one that began after the click is its own.
            page.wait_for_function("""() => {
              const since = performance.getEntriesByType("resource").filter(({ startTime }) => startTime >= window.__entered);
              const listed = since.find(({ name }) => name.endsWith("/git"));
              return Boolean(listed) && since.some(({ name, startTime }) => name.endsWith("/git/pull") && startTime >= listed.responseEnd);
            }""")
    return page.locator('.connect-panel-scroll[data-kind="git"]')


@pytest.mark.parametrize("outage", [False, True], ids=["success", "outage"])
def test_only_the_confirmed_job_is_requested_once(browser, served, shop, tmp_path, outage):
    base, _computer, github = served
    head = git(shop, "rev-parse", "HEAD")
    branch = git(shop, "branch", "--show-current")
    github.say({**check("test", "FAILURE"), "__typename": "CheckRun"}, headRefOid=head, headRefName=branch)
    job = {"id": 2, "run_id": 1, "head_sha": head, "name": "test", "status": "completed", "conclusion": "failure", "run_attempt": 1}
    workflow = {"id": 1, "head_sha": head, "head_branch": branch, "head_repository": {"full_name": "rosterei/shop"},
                "pull_requests": [{"number": 12, "head": {"sha": head}}], "status": "completed", "run_attempt": 1}
    report = {"id": 3, "name": "Ergebnis", "expired": False, "workflow_run": {"id": 1, "head_sha": head}}
    files = {"total_count": 2, "artifacts": [report, {**report, "id": 4, "name": "Fremd", "workflow_run": {"id": 9, "head_sha": head}}]}
    calls = tmp_path / "reruns"
    (github.bin / "gh").write_text(f"""#!/bin/sh
case "$1" in
  pr) if [ -f '{calls}' ] && [ '{outage}' = True ]; then exit 1; fi
      cat '{github.answer}' ;;
  run) printf 'test\\tRun tests\\t2026-12-25T10:00:00Z expected 119 but got 120\\n' ;;
  api) case "$4" in
    repos/rosterei/shop/actions/jobs/2) echo '{json.dumps(job)}' ;;
    repos/rosterei/shop/actions/runs/1) echo '{json.dumps(workflow)}' ;;
    repos/rosterei/shop/actions/runs/1/artifacts*) echo '{json.dumps(files)}' ;;
    *) echo "$*" >> '{calls}'
       if [ '{outage}' = True ]; then exit 1; fi ;;
  esac ;;
  *) exit 1 ;;
esac
""", encoding="utf-8")
    page = begin(browser, base, PHONE, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    panel = level(page)
    panel.get_by_role("button", name="Protokoll und Artefakte für test").click()
    expect(panel.locator(".git-job-log")).to_contain_text("expected 119 but got 120")
    expect(panel.locator(".git-artifact")).to_have_attribute("href", "https://github.com/rosterei/shop/actions/runs/1/artifacts/3")
    expect(panel).not_to_contain_text("Fremd")
    restart = panel.get_by_role("button", name="Job erneut starten")
    restart.click()
    dialog = page.locator("#appConfirmDialog")
    expect(dialog).to_contain_text(head[:12])
    expect(dialog).to_contain_text("Kosten")
    dialog.locator(".confirm-cancel").click()
    expect(restart).to_be_enabled()
    assert not calls.exists()
    restart.click()
    dialog.locator(".confirm-accept").click()
    if outage:
        expect(panel.locator(".git-job-log")).to_have_count(0)
        expect(panel).to_contain_text("Neustart unbestätigt.")
        expect(restart).to_have_count(0)
    else:
        expect(panel).to_contain_text("Neustart angefordert.")
    assert calls.read_text(encoding="utf-8").splitlines() == ["api --hostname github.com repos/rosterei/shop/actions/jobs/2/rerun --method POST"]
    assert page.failures == []
    page.context.close()


def test_choosing_another_target_replaces_the_comparison_and_its_checks(browser, served, shop):
    base, _computer, github = served
    (shop / "README.md").write_text("# Rösterei Nord\n", encoding="utf-8")
    git(shop, "commit", "-qam", "Nord")
    git(shop, "branch", "release")
    github.answer.write_text(json.dumps([
        {**PULL, "statusCheckRollup": [check("test", "SUCCESS")]},
        {**PULL, "number": 17, "baseRefName": "release", "url": "https://github.com/rosterei/shop/pull/17",
         "statusCheckRollup": [check("test", "ACTION_REQUIRED")]},
    ]), encoding="utf-8")
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    panel = level(page)
    readme = panel.locator(".agent-changes-file", has_text="README.md")
    readme.click()
    expect(panel.locator(".file-diff .takes-note.is-added")).to_contain_text("Rösterei Nord")
    release = panel.get_by_role("button", name="#17 → release")
    release.click()
    expect(release).to_have_attribute("aria-pressed", "true")
    expect(panel.locator(".git-pull")).to_contain_text("Checks warten auf Freigabe bei GitHub")
    expect(panel.locator(".git-files")).to_contain_text("seit release")
    expect(readme).to_have_count(0)
    expect(panel.locator(".takes-note")).to_have_count(0)
    main = panel.get_by_role("button", name="#12 → main")
    main.click()
    expect(main).to_have_attribute("aria-pressed", "true")
    expect(panel.locator(".git-files")).to_contain_text("seit main")
    expect(readme).to_be_visible()
    expect(panel.locator(".git-pull")).to_contain_text("Checks grün")
    assert page.failures == []
    page.context.close()


def test_choose_an_additional_repository_and_read_its_exact_file(browser, served, shop):
    base, computer, _ = served
    computer.let("step")
    (shop / ".git").rename(shop.parent / "original.git")
    (shop / "broken" / ".git").mkdir(parents=True)
    for n in range(1, 14):
        project = shop / f"shop-{n:02}"
        git(shop, "init", "-qb", "main", str(project))
        (project / "preis").write_text(f"unchanged in {n}\n", encoding="utf-8")
    last = shop / "shop-13"
    tab = last / "preis\tneu.txt"
    tab.write_text("before\n", encoding="utf-8")
    git(last, "add", ".")
    git(last, "commit", "-qm", "base")
    tab.write_text("after\n", encoding="utf-8")
    git(last, "init", "-qb", "nested", "inside")
    (last / "inside" / "secret.txt").write_text("inner\n", encoding="utf-8")
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, TESTS)
    ended(page, "Alle Tests sind grün")
    if not page.locator("#connectPanel").is_visible():
        page.locator("#connectPanelButton").click()
    page.locator(".connect-panel-tools summary").click()
    rows = page.locator("#connectPanel .connect-panel-row")
    expect(rows.filter(has_text="Direkte Git-Unterordner")).to_contain_text("12 von 14", timeout=20_000)
    expect(rows.filter(has_text="broken")).to_contain_text("Nicht lesbar")
    rows.filter(has_text="shop-13").click()
    level = page.locator('.connect-panel-scroll[data-kind="git"]')
    expect(level.locator(".agent-changes-file")).to_have_count(1)
    level.locator(".agent-changes-file", has_text=r"preis\tneu.txt").click()
    expect(level.locator(".file-diff")).to_contain_text("after")
    expect(level.locator(".file-diff")).to_contain_text("before")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_from_the_change_to_the_merged_pull_request(browser, served, shop, view):
    base, computer, github = served
    page, tag = begin(browser, base, view), suffix(view)
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    until(lambda: computer.turns()[0].get("agent_review", {}).get("status") == "succeeded")
    assert computer.turns()[0]["agent_review"]["audit"]["process"][0]["line"] == 2
    git_level = level(page)
    expect(git_level.locator(".git-stand .git-line")).to_have_text("2 Dateien nicht committet")
    expect(git_level.locator(".git-review")).to_contain_text("1 Anmerkung offen")
    expect(git_level.locator(".git-review")).to_contain_text("price.js · Zeile 2")
    git_level.locator(".agent-changes-file", has_text="price.js").first.click()
    expect(git_level.locator(".line-mark")).to_contain_text("In Österreich sind es 20 Prozent.")
    expect(git_level.locator(".agent-changes-item", has_text="price.js").first.locator(".agent-changes-kind")).to_have_text("Anmerkung")
    snap(page, f"git-1-anmerkung-{tag}")
    if view is PHONE:
        page.evaluate("() => App.connectPanel.rest()")
    # The same words where the answer stands, under the same line.
    unfold(page)
    mine = page.locator(".changed-files-item", has_text="price.js").first
    expect(mine.locator(".changed-files-kind")).to_have_text("Anmerkung")
    mine.locator(".changed-files-file").click()
    expect(mine.locator(".line-mark")).to_contain_text("In Österreich sind es 20 Prozent.")
    assert "country ===" in mine.locator(".line-mark").evaluate("node => node.previousElementSibling.textContent")
    mine.locator(".line-mark").scroll_into_view_if_needed()
    snap(page, f"git-1-im-chat-{tag}")
    git_level = level(page)

    git_level.locator(".git-review").get_by_role("button", name="Von der KI beheben lassen").click()
    ended(page, "Österreich rechnet jetzt mit 20 Prozent")
    snap(page, f"git-2-behoben-{tag}")
    git_level = level(page)
    expect(git_level.locator(".git-review")).to_contain_text("Keine offenen Anmerkungen", timeout=10_000)

    git_level.get_by_role("button", name="Committen, pushen und Pull Request öffnen").click()
    github.say(check("test"), check("lint"))
    ended(page, "als Pull Request #12 geöffnet")
    assert git(shop, "log", "-1", "--format=%s", "origin/feat/mehrwertsteuer") == "Mehrwertsteuer im Preis"
    git_level = level(page)
    expect(git_level.locator(".git-pull")).to_contain_text("Checks laufen", timeout=10_000)
    expect(git_level.locator(".git-stand")).to_contain_text("1 Commit vor main")
    expect(git_level.locator(".git-ways button")).to_have_count(0)
    # Left open before the answer that changed it.
    expect(git_level.locator(".agent-changes-item.is-open .file-diff")).to_contain_text("{ de: 0.19, at: 0.2 }")
    expect(git_level.locator(".line-mark")).to_have_count(0)
    snap(page, f"git-3-pull-request-{tag}")

    github.say(check("test", "FAILURE"), check("lint", "FAILURE"), check("bauen", "SUCCESS"))
    page.wait_for_timeout(2_100)
    page.locator(".connect-panel-back").click()
    page.locator(".connect-panel-row", has_text="feat/mehrwertsteuer").click()
    expect(git_level.locator(".git-pull")).to_contain_text("2 Checks fehlgeschlagen", timeout=10_000)
    snap(page, f"git-4-checks-rot-{tag}")
    page.evaluate("() => { const view = document.scrollingElement; view.scrollTo(0, 0); }")
    git_level.locator(".git-pull").get_by_role("button", name="Von der KI beheben lassen").click()
    ended(page, "Der Test prüfte noch den alten Preis")
    # The new message comes into view like one from the field.
    expect(page.locator("#threadAsk")).to_be_in_viewport()
    snap(page, f"git-5-gesendet-{tag}")
    expect(level(page).get_by_role("button", name="Committen und pushen")).to_be_visible(timeout=10_000)
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE, DARK], ids=["desktop", "phone", "dark"])
def test_a_plan_reads_the_whole_change_on_a_click(browser, served, shop, view):
    base, computer, _github = served
    tag = "dunkel" if view is DARK else suffix(view)
    (shop / "logo.png").write_bytes(b"\x89PNG\0\1")
    page = begin(browser, base, view, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    git_level = level(page)
    whole = git_level.locator(".git-whole")
    press = whole.get_by_role("button", name="Ganze Änderung von Claude prüfen lassen")
    expect(press).to_be_visible(timeout=10_000)
    snap(page, f"ganz-1-knopf-{tag}")
    press.click()
    expect(whole).to_contain_text("Claude prüft die ganze Änderung…", timeout=10_000)
    snap(page, f"ganz-2-laeuft-{tag}")
    page.locator(".connect-panel-back").click()
    computer.let("whole")
    waits = page.locator(".connect-panel-row", has_text="Ganze Änderung geprüft · 1 Anmerkung offen")
    expect(waits).to_be_visible(timeout=15_000)
    waits.click()
    expect(whole).to_contain_text("Ganze Änderung von Claude geprüft")
    expect(git_level.locator(".git-review")).to_contain_text("price.js · Zeile 2")
    whole.locator("summary").click()
    expect(whole).to_contain_text("logo.png")
    snap(page, f"ganz-3-ergebnis-{tag}")
    (shop / "README.md").write_text("# Rösterei Nord\n", encoding="utf-8")
    page.locator(".connect-panel-back").click()
    expect(waits).to_have_count(0)
    page.locator("button.connect-panel-row", has_text="feat/mehrwertsteuer").click()
    expect(whole).to_contain_text("1 Datei seitdem geändert", timeout=10_000)
    expect(whole.get_by_role("button", name="Noch einmal von Claude prüfen lassen")).to_be_visible()
    snap(page, f"ganz-4-veraltet-{tag}")
    git_level.locator(".git-mark").get_by_role("button", name="Von der KI beheben lassen").click()
    ended(page, "Österreich rechnet jetzt mit 20 Prozent")
    expect(level(page).locator(".git-review")).to_contain_text("Keine offenen Anmerkungen", timeout=10_000)
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE, DARK], ids=["desktop", "phone", "dark"])
def test_failed_checks_go_to_the_ai_by_themselves_once_switched_on(browser, served, shop, view):
    base, computer, github = served
    tag = "dunkel" if view is DARK else suffix(view)
    git(shop, "commit", "--allow-empty", "-qm", "Mehrwertsteuer im Preis")
    head = git(shop, "rev-parse", "HEAD")
    github.say(check("test", "SUCCESS"), check("lint", "SUCCESS"), headRefOid=head)
    page = begin(browser, base, view, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    git_level = level(page)
    switch = git_level.get_by_role("switch", name="Rote Checks von selbst beheben")
    expect(switch).to_have_attribute("aria-checked", "false", timeout=10_000)
    snap(page, f"checks-1-aus-{tag}")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true", timeout=10_000)
    expect(git_level.locator(".git-pull")).to_contain_text("auch bei geschlossener Seite")
    snap(page, f"checks-2-an-{tag}")
    if view is PHONE:
        page.evaluate("() => App.connectPanel.rest()")
    github.say(check("test", "FAILURE"), check("lint", "FAILURE"), headRefOid=head)
    ended(page, "Der Test prüfte noch den alten Preis")
    expect(page.locator("#threadAsk")).to_contain_text("Im Pull Request #12 sind Checks fehlgeschlagen.")
    expect(page.locator("#threadAsk .thread-watch-run")).to_contain_text("Von selbst gesendet")
    snap(page, f"checks-3-von-selbst-{tag}")
    until(lambda: json.loads(next(computer.home.glob("h/accounts/*/check_fixer.json")).read_text(encoding="utf-8"))["orders"][0]["why"] == "same")
    page.reload()
    git_level = level(page)
    expect(switch).to_have_attribute("aria-checked", "false", timeout=15_000)
    expect(git_level.locator(".git-pull")).to_contain_text("ohne neuen Commit noch einmal rot")
    snap(page, f"checks-4-aufgehoert-{tag}")
    assert len(computer.turns()) == 2
    assert page.failures == []
    page.context.close()


def test_no_automatic_try_without_a_job_log(browser, served, shop):
    base, computer, github = served
    github.say({**check("test", "FAILURE"), "detailsUrl": ""}, headRefOid=git(shop, "rev-parse", "HEAD"))
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    panel = level(page)
    panel.get_by_role("switch", name="Rote Checks von selbst beheben").click()

    def stopped():
        saved = next(computer.home.glob("h/accounts/*/check_fixer.json"), None)
        orders = json.loads(saved.read_text(encoding="utf-8"))["orders"] if saved else []
        return orders and orders[0].get("why") == "no_logs" and orders[0]

    order = until(stopped)
    assert order["tries"] == 0
    page.reload()
    pull = level(page).locator(".git-pull")
    expect(pull).to_contain_text("Kein Link zum Job", timeout=15_000)
    expect(pull.get_by_role("button", name="Ohne Protokolle von der KI beheben lassen")).to_be_visible()
    assert len(computer.turns()) == 1
    assert page.failures == []
    page.context.close()


def test_a_failed_check_waits_for_github_approval(browser, served, shop):
    base, _computer, github = served
    github.say(check("test", "FAILURE"), check("deploy", "ACTION_REQUIRED"))
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    pull = level(page).locator(".git-pull")
    expect(pull).to_contain_text("Checks warten auf Freigabe bei GitHub")
    expect(pull).to_contain_text("1 Check fehlgeschlagen")
    expect(pull.get_by_role("button", name="Von der KI beheben lassen")).to_have_count(0)
    assert page.failures == []
    page.context.close()


def test_git_preview_uses_the_original_name_with_a_tab(browser, served, shop):
    base, _computer, _github = served
    tab = shop / "preis\tneu.txt"
    (shop / "preis").write_text("another file\n", encoding="utf-8")
    tab.write_text("before\n", encoding="utf-8")
    git(shop, "add", ".")
    git(shop, "commit", "-qm", "Preise")
    git(shop, "update-ref", "refs/remotes/origin/main", "HEAD")
    tab.write_text("after\n", encoding="utf-8")
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    panel = level(page)
    panel.locator(".agent-changes-file", has_text=r"preis\tneu.txt").click()
    expect(panel.locator(".file-diff")).to_contain_text("before")
    expect(panel.locator(".file-diff")).to_contain_text("after")
    assert page.failures == []
    page.context.close()


def test_git_preview_refreshes_a_file_edited_after_listing(browser, served, shop):
    base, _computer, _github = served
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    panel = level(page)
    row = panel.locator(".agent-changes-file", has_text="price.js").first
    expect(row).to_be_visible()
    (shop / "src/price.js").write_text("export const currentPrice = 42;\n", encoding="utf-8")
    row.click()
    expect(panel.locator(".file-diff")).to_contain_text("currentPrice = 42")
    assert page.failures == []
    page.context.close()


def test_pull_lookup_recovers_from_a_missing_first_reply(browser, served, shop):
    base, _computer, github = served
    github.answer.unlink()
    page = begin(browser, base, DESKTOP, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    pull = level(page, settled=True).locator(".git-pull")
    expect(pull).to_contain_text("Der Pull Request konnte nicht aktualisiert werden.")
    expect(pull).not_to_contain_text("Letzter bekannter Stand")
    github.say(state="CLOSED")
    pull.get_by_role("button", name="Pull Request aktualisieren").click()
    expect(pull).to_contain_text("Geschlossen")
    expect(pull).not_to_contain_text("Pull Request aktualisieren")
    assert page.failures == []
    page.context.close()


def test_git_actions_remain_available_without_a_github_login(browser, served, shop):
    base, _computer, github = served
    (github.bin / "gh").write_text("#!/bin/sh\nexit 4\n", encoding="utf-8")
    page = begin(browser, base, PHONE, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    panel = level(page)
    expect(panel.get_by_role("button", name="Committen, pushen und Pull Request öffnen")).to_be_visible()
    expect(panel.locator(".git-pull")).to_be_empty()
    assert page.failures == []
    page.context.close()


def test_unreachable_repository_keeps_actions_and_refresh_observes_a_branch_switch(browser, served, shop):
    base, _computer, github = served
    github.answer.unlink()
    page = begin(browser, base, DARK, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    # It must see the outage before the branch moves.
    panel = level(page, settled=True)
    pull = panel.locator(".git-pull")
    expect(pull).to_contain_text("Der Pull Request konnte nicht aktualisiert werden.")
    expect(panel.get_by_role("button", name="Committen, pushen und Pull Request öffnen")).to_be_visible()
    git(shop, "switch", "-qc", "feat/zweiter")
    git(shop, "add", ".")
    git(shop, "commit", "-qm", "Im zweiten Branch")
    github.say(state="CLOSED")
    pull.get_by_role("button", name="Pull Request aktualisieren").click()
    expect(panel.locator(".git-stand")).to_contain_text("Im zweiten Branch")
    expect(pull).to_contain_text("Geschlossen")
    assert page.failures == []
    page.context.close()


def test_the_panel_shows_where_the_project_stands_in_the_dark(browser, served, shop):
    base, _computer, github = served
    git(shop, "commit", "--allow-empty", "-qm", "Ein erster Schritt")
    github.say(check("test", "FAILURE"))
    page = begin(browser, base, DARK, depth="")
    ask(page, VAT)
    ended(page, "enthält jetzt die Mehrwertsteuer")
    expect(page.locator("#connectPanelButton.is-asking")).to_be_visible(timeout=10_000)
    page.locator("#connectPanelButton").click()
    panel = page.locator("#connectPanel")
    expect(panel).to_contain_text("1 Check fehlgeschlagen")
    expect(panel).to_contain_text("Pull Request #12")
    snap(page, "git-5-leiste-dunkel")
    git_level = level(page)
    expect(git_level.locator(".git-review")).to_contain_text("Von keinem Prüfer gelesen")
    git_level.locator("summary").click()
    expect(git_level.locator(".git-commits")).to_contain_text("Ein erster Schritt")
    snap(page, "git-6-stand-dunkel")
    page.locator(".connect-panel-back").click()
    expect(page.locator("#connectPanelButton.is-asking")).to_have_count(0)
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_long_command_shows_what_it_prints_while_it_runs(browser, served, view):
    base, computer, _github = served
    page, tag = begin(browser, base, view, depth=""), suffix(view)
    ask(page, TESTS)
    activity = page.locator("#agentAnswer .agent-activity").first
    expect(activity).to_contain_text("npm test", timeout=10_000)
    snap(page, f"ausgabe-1-zu-{tag}")
    activity.locator("summary").first.click()
    activity.locator(".agent-activity-steps > summary").click()
    expect(activity.locator("pre", has_text="cart.test.js")).to_be_visible()
    snap(page, f"ausgabe-2-offen-{tag}")
    computer.let("step")
    ended(page, "Alle Tests sind grün")
    named = page.locator("#agentAnswerBody .names-file")
    expect(named).to_have_text(["src/price.js:2", "der Test"])
    expect(named.last).to_have_css("text-decoration-line", "underline")
    named.first.click()
    viewer = page.locator(".file-viewer-code")
    expect(viewer).to_contain_text("return net;", timeout=10_000)
    beside = viewer.evaluate("""node => { const line = node.querySelector('.file-viewer-line').getBoundingClientRect(), numbers = node.querySelector('.file-viewer-gutter').firstChild;
      const place = document.createRange(); place.setStart(numbers, 2); place.setEnd(numbers, 3); const second = place.getBoundingClientRect();
      return [Math.abs(line.top + line.height / 2 - second.top - second.height / 2), line.width / node.getBoundingClientRect().width]; }""")
    assert beside[0] < 1 and beside[1] > .98, "the whole line it was opened at is marked"
    snap(page, f"datei-1-zeile-{tag}")
    page.keyboard.press("Escape")
    named.last.click()
    expect(page.locator("body")).to_contain_text("Diese Datei liegt nicht im Ordner dieses Chats.")
    page.keyboard.press("ControlOrMeta+k")
    page.locator(".palette-input").fill("price")
    found = page.locator(".palette-row", has_text="price.js").first
    expect(found).to_contain_text("src", timeout=10_000)
    snap(page, f"datei-2-suche-{tag}")
    found.click()
    expect(viewer).to_contain_text("return net;", timeout=10_000)
    assert page.failures == []
    page.context.close()
