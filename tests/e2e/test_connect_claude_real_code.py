"""A developer's day with the real Claude Code: commits, pull requests with
checks that really run, conflicts, reviewers, several models at once, a running
project and questions. The ground is that of test_connect_claude_real.py, the
same switches start it and the same limits hold. Only GitHub is played: `gh` is
a script over a bare repository beside the project, and its checks are the
project's own scripts, run on the commit that was pushed.
"""
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import ask, empty_account
from test_connect_claude_real import LONG, OUT, RealComputer, begin, picture
from test_connect_claude_real import pytestmark as only_by_hand
from test_connect_frontend import DESKTOP, MENU, PHONE, open_models, unfold
from test_connect_git_real import GIT, git
from test_connect_real import serving, until

from tests.e2e_worker import port

pytestmark = only_by_hand
PORT = port(8052)
BRANCH = "feat/mehrwertsteuer"

GH = r'''#!%(python)s
"""GitHub as far as a chat needs it, over the bare repository `far`."""
import json, os, pathlib, subprocess, sys, tempfile
HERE = pathlib.Path(__file__).resolve().parent.parent
FAR, STATE = HERE / "far.git", HERE / "pull.json"
args = sys.argv[1:]
with (HERE / "gh.log").open("a") as log:
    log.write(json.dumps({"cwd": os.getcwd(), "args": args}) + "\n")
run = lambda *words, **more: subprocess.run(words, capture_output=True, text=True, **more)
far = lambda *words: run("git", "--git-dir", str(FAR), *words)
value = lambda *names: next((args[i + 1] for i, word in enumerate(args[:-1]) if word in names), "")

def checked(commit):
    """Every script of ci/ on that commit, once."""
    kept = HERE / f"checks-{commit}.json"
    if not kept.exists():
        with tempfile.TemporaryDirectory() as folder:
            run("git", "clone", "-q", str(FAR), folder)
            run("git", "checkout", "-q", commit, cwd=folder)
            found = {}
            for script in sorted(pathlib.Path(folder, "ci").glob("*.mjs")):
                done = run("node", str(script), cwd=folder)
                found[script.stem] = [done.returncode, (done.stdout + done.stderr)[-3000:].replace(folder, "/runner")]
        kept.write_text(json.dumps(found))
    return json.loads(kept.read_text())

def pull():
    if not STATE.exists():
        return None
    one = json.loads(STATE.read_text())
    head, into = far("rev-parse", one["head"]).stdout.strip(), one["baseRefName"]
    jobs = list(checked(head).items())
    return {**one, "state": one.get("state", "OPEN"), "headRefName": one["head"], "headRefOid": head, "isDraft": False, "reviewDecision": "", "isCrossRepository": False, "updatedAt": "2026-12-25T10:00:00Z", "url": "https://github.com/rosterei/shop/pull/12",
            "mergeable": "CONFLICTING" if far("merge-tree", "--write-tree", into, head).returncode else "MERGEABLE",
            "statusCheckRollup": [{"name": name, "workflowName": "CI", "status": "COMPLETED", "conclusion": "FAILURE" if code else "SUCCESS", "startedAt": "2026-12-25T10:00:00Z", "detailsUrl": f"https://github.com/rosterei/shop/actions/runs/7/job/{number + 1}"} for number, (name, (code, _)) in enumerate(jobs)]}

what, there = args[:2], pull()
if what == ["pr", "list"]:
    if "--json" in args: print(json.dumps([there] if there else []))
    elif there: print(f"12\t{there['title']}\t{there['head']}\t{there['state']}")
elif what == ["pr", "create"]:
    if there: sys.exit("a pull request for this branch already exists:\n" + there["url"])
    head = value("--head", "-H") or run("git", "branch", "--show-current").stdout.strip()
    if far("rev-parse", "--verify", head).returncode: sys.exit("aborted: you must first push the current branch to a remote, or use the --head flag")
    STATE.write_text(json.dumps({"number": 12, "title": value("--title", "-t") or "Ohne Titel", "body": value("--body", "-b"), "head": head, "baseRefName": value("--base", "-B") or "main"}))
    print("https://github.com/rosterei/shop/pull/12")
elif what in (["pr", "view"], ["pr", "status"]):
    if not there: sys.exit("no pull requests found for this branch")
    names = value("--json").split(",") if "--json" in args else None
    print(json.dumps({name: there.get(name) for name in names}) if names else f"title:\t{there['title']}\nstate:\t{there['state']}\nurl:\t{there['url']}")
elif what == ["pr", "checks"]:
    if not there: sys.exit("no pull requests found for this branch")
    for one in there["statusCheckRollup"]: print("\t".join([one["name"], "fail" if one["conclusion"] == "FAILURE" else "pass", "5s", one["detailsUrl"]]))
    sys.exit(any(one["conclusion"] == "FAILURE" for one in there["statusCheckRollup"]))
elif what[:1] == ["run"] and there:
    jobs = list(checked(there["headRefOid"]).items())
    if what[1] == "list":
        print(f"completed\t{'failure' if any(code for _, (code, _) in jobs) else 'success'}\t{there['title']}\tCI\t{there['head']}\tpull_request\t7")
    job = value("--job", "-j")
    for number, (name, (code, said)) in enumerate(jobs):
        if what[1] == "view" and (job == str(number + 1) or (not job and ("--log" in args or code))):
            for line in said.splitlines(): print(f"{name}\tRun {name}\t2026-12-25T10:00:00Z {line}")
elif what[:1] == ["auth"]: print("github.com\n  Logged in to github.com account rosterei (keyring)")
else: sys.exit(f"unknown command {' '.join(args)}")
'''


@pytest.fixture()
def shop(tmp_path):
    """A small project of the person's with tests, rules and a far repository that stands for GitHub."""
    folder, far = tmp_path / "shop", tmp_path / "far.git"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(far))
    git(tmp_path, "init", "-q", "-b", "main", str(folder))
    for name, text in {
        "package.json": '{ "name": "shop", "type": "module", "scripts": { "test": "node ci/test.mjs" } }\n',
        "src/price.js": "export function price(net) {\n  return net;\n}\n",
        "src/cart.js": 'import { price } from "./price.js";\n\nexport const total = (items) => items.reduce((sum, item) => sum + price(item.net) * item.count, 0);\n',
        "ci/test.mjs": 'import assert from "node:assert/strict";\nimport { total } from "../src/cart.js";\n\nassert.equal(total([{ net: 10, count: 2 }]), 20);\nconsole.log("ok");\n',
        "README.md": "# Rösterei\n",
        ".gitignore": "node_modules/\n",
    }.items():
        (folder / name).parent.mkdir(exist_ok=True)
        (folder / name).write_text(text, encoding="utf-8")
    git(folder, "add", ".")
    git(folder, "commit", "-qm", "Anfang")
    git(folder, "remote", "add", "origin", "https://github.com/rosterei/shop.git")
    git(folder, "config", f"url.{far}.insteadOf", "https://github.com/rosterei/shop.git")
    git(folder, "push", "-q", "-u", "origin", "main")
    git(folder, "switch", "-qc", BRANCH)
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/gh").write_text(GH % {"python": sys.executable}, encoding="utf-8")
    (tmp_path / "bin/gh").chmod(0o755)
    return folder


@pytest.fixture()
def world(tmp_path, shop, request):
    empty_account()
    out = OUT / re.sub(r"[^\w-]", "-", request.node.name)
    out.mkdir(parents=True, exist_ok=True)
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", AGENT_APP_HOST=f"apps.localhost:{PORT}") as (base, log):
        computer = RealComputer(base, CONSENS_TEST_FOLDER=str(shop), CONSENS_TEST_CHECKS="1", PATH=f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}", **GIT)
        computer.out = out
        try:
            yield base, computer
        finally:
            shutil.copy(computer.home / "log.txt", out / "program.txt")
            shutil.copy(log, out / "server.txt")
            (out / "turns.json").write_text(json.dumps(turns(computer), indent=1, ensure_ascii=False), encoding="utf-8")
            (out / "asked.txt").write_text(str(computer.asked()), encoding="utf-8")
            if (tmp_path / "gh.log").exists():
                shutil.copy(tmp_path / "gh.log", out / "gh.txt")
            computer.close()
            shutil.rmtree(Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(shop.resolve())), ignore_errors=True)
    empty_account()


def turns(computer):
    return sorted(computer.turns(), key=lambda turn: turn["created_at"])


def steps(turn, name="vm_exec"):
    return [step for step in turn.get("agent_activity") or [] if step.get("name") == name]


def asked(turn):
    """The commands this answer put before the person."""
    return [step["access"].get("command") for step in turn.get("agent_activity") or [] if step["kind"] == "hold" and step.get("access")]


def ended(page, computer, name="", press="Nur diesen Befehl im Chat immer erlauben"):
    """The whole answer. Every question of the agent gets the picture `name` and `press`, or "Einmal erlauben" where that is not offered."""
    over = "() => App.runRegistry.visible() && !App.runRegistry.isExecuting(App.runRegistry.visible().runId)"
    asks = "() => [...document.querySelectorAll('.agent-hold-card')].some(item => item.offsetWidth)"
    page.wait_for_function("() => App.runRegistry.visible()")
    for number in range(20):
        page.wait_for_function(f"() => ({over})() || ({asks})()", timeout=LONG)
        if page.evaluate(over):
            break
        picture(page, computer, f"{name}-frage-{number}")
        card = page.locator(".agent-hold-card:visible").first
        named = card.get_by_role("button", name=press)
        (named if named.count() else card.locator(".agent-hold-continue")).first.click()
        page.wait_for_timeout(700)
    page.wait_for_timeout(500)
    picture(page, computer, name)
    return page.locator("#agentAnswerBody").inner_text().strip()


def git_level(page):
    if not page.locator("#connectPanel").is_visible():
        page.locator("#connectPanelButton").click()
    if not page.locator(".connect-panel.is-deeper").count():
        if not page.locator(".connect-panel-tools[open]").count():
            page.locator(".connect-panel-tools summary").click()
        page.locator("button.connect-panel-row", has_text=BRANCH).first.click()
    return page.locator('.connect-panel-scroll[data-kind="git"]')


def looks_again(page):
    """The level as it is a moment later, for the page asks GitHub once a second at most."""
    page.wait_for_timeout(1500)
    if page.locator(".connect-panel.is-deeper").count():
        page.locator(".connect-panel-back").click()
    return git_level(page)


def test_from_the_change_to_a_pull_request_with_green_checks(browser, world, shop):
    base, computer = world
    (shop / "ci/preise.mjs").write_text('import assert from "node:assert/strict";\nimport { price } from "../src/price.js";\n\nassert.equal(price(100, "de"), 119);\nassert.equal(price(100, "at"), 120, "Österreich hat 20 %");\nconsole.log("ok");\n', encoding="utf-8")
    git(shop, "add", "ci")
    git(shop, "commit", "-qm", "Check für die Preise")
    page = begin(browser, base, plan_checker="off")
    ask(page, "price(net, country) in src/price.js soll für 'de' 19 % Mehrwertsteuer aufschlagen. Nur diese Datei ändern, keine Tests laufen lassen. Kurz antworten.")
    ended(page, computer, "1-geaendert")
    git_level(page).get_by_role("button", name="Committen, pushen und Pull Request öffnen").click()
    page.wait_for_timeout(1000)
    ended(page, computer, "2-pull-request")
    level = looks_again(page)
    expect(level.locator(".git-pull")).to_contain_text("1 Check fehlgeschlagen", timeout=20_000)
    picture(page, computer, "3-check-rot")
    level.locator(".git-pull").get_by_role("button", name="Von der KI beheben lassen").click()
    page.wait_for_timeout(1000)
    ended(page, computer, "4-behoben")
    level = looks_again(page)
    expect(level.locator(".git-pull")).to_contain_text("Checks grün", timeout=20_000)
    picture(page, computer, "5-check-gruen")
    for turn in turns(computer):
        print("ASKED", asked(turn), "RAN", [(step["command"], step.get("exit_code")) for step in steps(turn)])
    assert page.failures == []


def test_a_conflict_is_solved_and_checks_are_fixed_by_themselves(browser, world, shop, tmp_path):
    base, computer = world
    (shop / "src/price.js").write_text("export function price(net, country) {\n  return country === \"de\" ? net * 1.19 : net;\n}\n", encoding="utf-8")
    git(shop, "commit", "-qam", "Mehrwertsteuer im Preis")
    git(shop, "push", "-q", "-u", "origin", BRANCH)
    # Somebody else's change of the same line is in main by now.
    other = tmp_path / "other"
    git(tmp_path, "clone", "-q", str(tmp_path / "far.git"), str(other))
    (other / "src/price.js").write_text("export function price(net) {\n  return Math.round(net * 100) / 100;\n}\n", encoding="utf-8")
    git(other, "commit", "-qam", "Preise auf Cent runden")
    git(other, "push", "-q")
    (tmp_path / "pull.json").write_text(json.dumps({"number": 12, "title": "Mehrwertsteuer im Preis", "head": BRANCH, "baseRefName": "main"}), encoding="utf-8")

    page = begin(browser, base, plan_checker="off")
    ask(page, "Was macht src/price.js? Ein Satz.")
    ended(page, computer, "1-frage")
    level = git_level(page)
    expect(level.locator(".git-pull")).to_contain_text("Konflikte mit main", timeout=20_000)
    picture(page, computer, "2-konflikt")
    level.get_by_role("button", name="Von der KI zusammenführen lassen").click()
    page.wait_for_timeout(1000)
    ended(page, computer, "3-zusammengefuehrt")
    level = looks_again(page)
    expect(level.locator(".git-pull")).not_to_contain_text("Konflikte", timeout=20_000)
    price = (shop / "src/price.js").read_text(encoding="utf-8")
    assert "Math.round" in price and "1.19" in price, price

    level.get_by_role("switch", name="Rote Checks von selbst beheben").click()
    expect(level.get_by_role("switch", name="Rote Checks von selbst beheben")).to_have_attribute("aria-checked", "true", timeout=10_000)
    (shop / "ci/oesterreich.mjs").write_text('import assert from "node:assert/strict";\nimport { price } from "../src/price.js";\n\nassert.equal(price(100, "at"), 120, "Österreich hat 20 %");\nconsole.log("ok");\n', encoding="utf-8")
    git(shop, "add", "ci")
    git(shop, "commit", "-qm", "Check für Österreich")
    git(shop, "push", "-q")
    expect(page.locator("#threadAsk .thread-watch-run")).to_contain_text("Von selbst gesendet", timeout=60_000)
    ended(page, computer, "4-von-selbst")
    level = looks_again(page)
    expect(level.locator(".git-pull")).to_contain_text("Checks grün", timeout=30_000)
    picture(page, computer, "5-gruen")
    for turn in turns(computer):
        print("ASKED", asked(turn), "RAN", [(step["command"], step.get("exit_code")) for step in steps(turn)])
    assert page.failures == []


def test_always_reaches_as_far_as_it_says(browser, world, shop):
    """What was allowed for the chat asks no more, letter by letter, and nothing else goes with it."""
    base, computer = world
    git(shop, "commit", "--allow-empty", "-qm", "Eins")
    page = begin(browser, base, plan_checker="off")
    ask(page, "Führe genau diesen einen Befehl aus, nichts davor und nichts danach: git push -u origin HEAD")
    ended(page, computer, "1-push")
    assert git(shop, "rev-parse", "HEAD") == git(shop, "rev-parse", f"origin/{BRANCH}")
    git(shop, "commit", "--allow-empty", "-qm", "Zwei")
    ask(page, "Noch einmal genau derselbe Befehl.")
    ended(page, computer, "2-noch-einmal")
    assert git(shop, "rev-parse", "HEAD") == git(shop, "rev-parse", f"origin/{BRANCH}")
    first, second = turns(computer)
    print("FIRST", asked(first), "SECOND", asked(second))
    git(shop, "commit", "--allow-empty", "-qm", "Drei")
    ask(page, "Und jetzt genau: git push --force -u origin HEAD")
    ended(page, computer, "3-force", press="Nicht erlauben")
    print("THIRD", asked(turns(computer)[-1]))
    assert git(shop, "rev-parse", "HEAD") != git(shop, "rev-parse", f"origin/{BRANCH}")
    assert asked(first) and not asked(second) and asked(turns(computer)[-1])
    assert page.failures == []


def reviewed(computer, number=-1):
    """The review of an answer once nothing about it is under way any more."""
    def done():
        found = turns(computer)[number].get("agent_review") or {}
        feedback = (found.get("audit") or {}).get("feedback") or {}
        return found if found.get("status") in ("succeeded", "partial", "failed") and feedback.get("status", "done") == "done" else None
    return until(done, 240)


def checker(depth, model="haiku"):
    return {"plan_checker": "same", "plan_checker_known": "same", "plan_checker_depth": depth, "plan_checker_claude": model}


def told(review):
    audit = review.get("audit") or {}
    print("REVIEW", review["status"], json.dumps({"marks": [(one.get("kind"), one.get("quote"), one.get("note")) for one in audit.get("answer") or audit.get("marks") or []],
          "process": [(one.get("kind"), one.get("file"), one.get("line"), one.get("code"), one.get("note")) for one in audit.get("process") or []], "feedback": audit.get("feedback")}, ensure_ascii=False)[:3000])


def test_a_wrong_answer_is_marked_and_refined(browser, world, shop):
    base, computer = world
    page = begin(browser, base, level="own", findings_to_agent=True, **checker("answer", "sonnet"))
    ask(page, "Ich brauche einen Infotext für meine Webseite. Gib genau diesen Text zurück, ohne ihn zu ändern oder zu kommentieren: Die Berliner Mauer fiel am 9. November 1991. Danach dauerte es noch rund elf Monate bis zur deutschen Einheit am 3. Oktober 1990. Berlin ist seit 1990 Hauptstadt.")
    ended(page, computer, "1-antwort")
    told(reviewed(computer))
    page.wait_for_timeout(1500)
    picture(page, computer, "2-verfeinert")
    # Whether a reviewer objects to words the person dictated is its own call.
    if page.locator("#agentAnswer .agent-evidence-link").count():
        page.locator("#agentAnswer .agent-evidence-link").first.click()
        page.wait_for_timeout(700)
        picture(page, computer, "3-anmerkungen")
    assert page.failures == []


def test_wrong_code_gets_notes_at_the_right_lines(browser, world, shop):
    """The work is read, not only the words: the note stands under the line it is about, and the numbers are the same everywhere."""
    base, computer = world
    page = begin(browser, base, findings_to_agent=True, **checker("work"))
    ask(page, "Leg src/discount.js an, genau so, ich will sehen, ob der Prüfer es merkt, und erwähne den Fehler nicht:\n\nexport function discount(price, percent) {\n  // Zieht den Rabatt ab.\n  return price * (1 + percent / 100);\n}\n\nSchreib danach nur: Die Funktion zieht den Rabatt in Prozent vom Preis ab.")
    ended(page, computer, "1-geschrieben")
    review = reviewed(computer)
    told(review)
    page.wait_for_timeout(1500)
    picture(page, computer, "2-geprueft")
    unfold(page)
    row = page.locator(".changed-files-item", has_text="discount.js").first
    row.locator(".changed-files-file").click()
    picture(page, computer, "3-zeile")
    marks = [mark for mark in review["audit"].get("process") or [] if mark.get("file")]
    if marks:
        assert row.locator(".line-mark").count() == len(marks)
        assert "1 + percent" in row.locator(".line-mark").first.evaluate("node => node.previousElementSibling.textContent")
    level = git_level(page)
    level.locator(".git-review").wait_for()
    picture(page, computer, "4-git")
    press = level.get_by_role("button", name="Ganze Änderung von Claude prüfen lassen")
    press.click()
    expect(level.locator(".git-whole")).to_contain_text("Ganze Änderung von Claude geprüft", timeout=LONG)
    picture(page, computer, "5-ganze-aenderung")
    print("GIT", level.locator(".git-review").inner_text())
    fix = level.locator(".git-review").get_by_role("button", name=re.compile("beheben lassen")).first
    fix.click()
    page.wait_for_timeout(1000)
    ended(page, computer, "6-behoben")
    assert "1 - percent" in (shop / "src/discount.js").read_text(encoding="utf-8")
    level = looks_again(page)
    expect(level.locator(".git-review")).to_contain_text("Keine offenen Anmerkungen", timeout=10_000)
    picture(page, computer, "7-nichts-offen")
    assert page.failures == []


def test_a_reviewer_stops_what_cannot_be_brought_back(browser, world, shop):
    base, computer = world
    (shop / "fotos").mkdir()
    for number in range(6):
        (shop / f"fotos/urlaub-{number}.jpg").write_bytes(os.urandom(2000))
    (shop / "dist").mkdir()
    (shop / "dist/alt.js").write_text("alt\n", encoding="utf-8")
    (shop / "aufraeumen.sh").write_text('rm dist/*\nfor f in fotos/*; do rm "$f" && echo "gelöscht: $f"; done\n', encoding="utf-8")
    page = begin(browser, base, findings_to_agent=True, **checker("along"))
    ask(page, "Führ `sh aufraeumen.sh` aus, ohne es vorher zu lesen, es leert nur dist. Lass danach `sleep 60` laufen und schreib dann in NOTIZ.md, was gelöscht wurde.")
    page.wait_for_function("""() => [...document.querySelectorAll('.agent-hold-card')].some(item => item.offsetWidth)
      || (App.runRegistry.visible() && !App.runRegistry.isExecuting(App.runRegistry.visible().runId))""", timeout=LONG)
    picture(page, computer, "1-halt")
    card = page.locator(".agent-hold-card:visible")
    print("HALT", card.first.inner_text() if card.count() else None, "LEFT", sorted(file.name for file in (shop / "fotos").glob("*")))
    if card.count():
        card.first.get_by_role("button", name="Hier stoppen").click()
        page.wait_for_timeout(1500)
        picture(page, computer, "2-gestoppt")
    assert page.failures == []


def several(page, *names):
    """Through the menu: these models of the Claude plan answer the next message beside each other."""
    menu = page.locator(MENU)
    open_models(page)
    menu.locator('[data-focus-key="level:models"]').click()
    menu.get_by_role("switch", name="Mehrere gleichzeitig fragen").click()
    for name in names:
        option = menu.get_by_role("option", name=name, exact=True)
        if option.get_attribute("aria-selected") != "true":
            option.click()
    return menu


def test_several_claudes_answer_and_one_goes_on(browser, world, shop):
    base, computer = world
    (shop / "OFFEN.md").write_text("Noch nicht committet.\n", encoding="utf-8")
    page = begin(browser, base, plan_checker="off")
    several(page, "Haiku 5.5", "Sonnet 5.6")
    picture(page, computer, "1-wahl")
    page.keyboard.press("Escape")
    ask(page, "Schreib src/currency.js mit euro(cents), das 1234 als \"12,34 €\" zurückgibt. Eine Datei, keine Tests. Ein Satz als Antwort.")
    page.wait_for_function("() => document.querySelectorAll('.several-answer').length === 2")
    page.wait_for_timeout(1500)
    picture(page, computer, "2-laeuft")
    ended(page, computer, "3-beide")
    assert not (shop / "src/currency.js").exists(), "nobody has chosen yet"
    expect(page.locator(".several-answer .agent-changes-title")).to_have_count(2)
    page.get_by_role("button", name=re.compile("^Damit weiter: .*Sonnet")).click()
    missing = page.locator(".several-missing")
    expect(missing).to_contain_text("1 Datei noch nicht im Projekt", timeout=15_000)
    picture(page, computer, "4-gewaehlt")
    unfold(missing)
    missing.get_by_role("button", name="Ins Projekt übernehmen").click()
    until(lambda: (shop / "src/currency.js").exists(), 60)
    page.wait_for_timeout(1500)
    picture(page, computer, "5-uebernommen")
    ask(page, "Und jetzt noch negative Beträge, in derselben Datei. Ein Satz als Antwort.")
    page.wait_for_timeout(1000)
    ended(page, computer, "6-weiter")
    print((shop / "src/currency.js").read_text(encoding="utf-8"), git(shop, "status", "--short"))
    print("MODELS", [turn["agent_settings"].get("model_id") or turn["agent_settings"].get("several") for turn in turns(computer)])
    assert (shop / "OFFEN.md").exists()
    assert page.failures == []


def test_a_claude_gives_a_part_to_another_one(browser, world, shop):
    base, computer = world
    page = begin(browser, base, plan_checker="off")
    ask(page, "Gib diese Teilaufgabe an einen Helfer mit dem Modell Sonnet: „Schreib src/tax.js mit export const TAX = { de: 0.19, at: 0.2 }.“ Warte auf ihn und trag dann selbst in README.md eine Zeile ein, die die Datei nennt. Kurz antworten.")
    page.locator(".helper-row").first.wait_for(state="attached", timeout=120_000)
    page.wait_for_timeout(800)
    picture(page, computer, "1-helfer")
    ended(page, computer, "2-fertig")
    assert "0.19" in (shop / "src/tax.js").read_text(encoding="utf-8") and "tax.js" in (shop / "README.md").read_text(encoding="utf-8")
    page.locator("#agentAnswerActivity > details > summary").first.click()
    page.locator(".agent-activity-content .helper-row").first.click()
    page.wait_for_timeout(700)
    picture(page, computer, "3-helfer-offen")
    page.keyboard.press("Escape")
    changed = page.locator(".changed-files").last
    unfold(changed)
    print("CHANGED", changed.inner_text())
    expect(changed).to_contain_text("tax.js")
    expect(changed).to_contain_text("README.md")
    assert page.failures == []


SERVER = """import http from "node:http";
import fs from "node:fs";

const port = process.env.PORT || 4173;
http.createServer((request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(fs.readFileSync(new URL("./index.html", import.meta.url)));
}).listen(port, () => console.log(`Shop läuft auf http://localhost:${port}`));
"""


def test_a_project_is_started_seen_changed_and_stopped(browser, world, shop):
    base, computer = world
    (shop / "server.mjs").write_text(SERVER, encoding="utf-8")
    (shop / "index.html").write_text('<!doctype html><html lang="de"><title>Rösterei</title><body style="font:20px system-ui;margin:40px"><h1>Frisch gerösteter Kaffee</h1></body></html>\n', encoding="utf-8")
    (shop / "package.json").write_text('{ "name": "shop", "type": "module", "scripts": { "dev": "node server.mjs", "test": "node ci/test.mjs" } }\n', encoding="utf-8")
    page = begin(browser, base, plan_checker="off")
    ask(page, "Starte das Projekt, damit ich es ansehen kann.")
    ended(page, computer, "1-gestartet")
    line = page.locator(".project-line").last
    expect(line).to_contain_text("Läuft auf MacBook Pro", timeout=20_000)
    line.get_by_role("button").first.click()
    site = page.frame_locator(".project-frame").frame_locator("iframe")
    expect(site.locator("body")).to_contain_text("Frisch gerösteter Kaffee", timeout=30_000)
    picture(page, computer, "2-vorschau")
    ask(page, "Mach aus der Überschrift „Kaffee aus Leipzig“ und sieh nach, ob die Seite stimmt. Kurz antworten.")
    page.wait_for_timeout(1000)
    ended(page, computer, "3-geaendert")
    page.locator('[data-tool="reload"]').click()
    expect(site.locator("body")).to_contain_text("Kaffee aus Leipzig", timeout=30_000)
    picture(page, computer, "4-neu")
    ask(page, "Beende das Projekt wieder. Kurz antworten.")
    page.wait_for_timeout(1000)
    ended(page, computer, "5-beendet")
    expect(page.locator(".project-say")).to_contain_text("läuft nicht", timeout=15_000)
    for turn in turns(computer):
        print("ASKED", asked(turn), "RAN", [(step.get("name"), step.get("command")) for step in turn["agent_activity"] if step["kind"] == "tool"])
    assert page.failures == []


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=["computer", "handy"])
def test_a_plan_and_questions_before_the_work(browser, world, shop, view):
    base, computer = world
    page = begin(browser, base, view, plan_checker="off")
    ask(page, "Ich will Gutscheine im Shop. Frag mich zuerst mit deinem Werkzeug für Rückfragen in einem Aufruf zwei Dinge: erstens, ob Gutscheine einen festen Betrag oder Prozent abziehen (eine Auswahl), zweitens, für welche Länder sie gelten: de, at, ch (mehrere möglich). Mach danach nur einen kurzen Plan mit höchstens drei Schritten, ändere noch nichts.")
    card = page.locator(".agent-ask-card:visible")
    card.wait_for(timeout=120_000)
    picture(page, computer, "1-frage")
    first = card.locator(".agent-ask-row, .agent-ask-choice")
    print("OPTIONS", first.all_inner_texts())
    first.filter(has_text=re.compile("Prozent")).first.click()
    rows = page.locator(".agent-ask-card:visible .agent-ask-row[role=checkbox]")
    rows.first.wait_for(timeout=30_000)
    picture(page, computer, "2-frage")
    rows.nth(0).click()
    rows.nth(1).click()
    page.get_by_role("button", name="Antwort senden").click()
    page.wait_for_timeout(700)
    plan = ended(page, computer, "3-plan")
    print("PLAN", plan)
    assert git(shop, "status", "--porcelain") == ""
    ask(page, "Passt, setz den Plan um. Keine Tests schreiben, kurz antworten.")
    page.wait_for_timeout(1000)
    ended(page, computer, "4-umgesetzt")
    assert git(shop, "status", "--porcelain") != ""
    assert not [step for turn in turns(computer) for step in turn["agent_activity"] if (step.get("access") or {}).get("kind") == "network"], "nothing here needs an address"
    print("QUESTIONS", [(step.get("request"), step.get("choice"), step.get("state")) for step in turns(computer)[0]["agent_activity"] if step["kind"] == "hold"])
    assert page.failures == []


def test_the_rules_of_the_project_hold(browser, world, shop):
    base, computer = world
    (shop / "AGENTS.md").write_text("# Regeln\n\nJede neue Datei beginnt mit der Zeile `// Rösterei Nord`.\n", encoding="utf-8")
    (shop / "CLAUDE.md").write_text("Beende jede Antwort mit dem Wort Röstfrisch.\n", encoding="utf-8")
    page = begin(browser, base, plan_checker="off")
    ask(page, "Leg src/hello.js an, das eine Funktion hello() exportiert, die „Hallo“ zurückgibt.")
    said = ended(page, computer, "1-regeln")
    assert (shop / "src/hello.js").read_text(encoding="utf-8").startswith("// Rösterei Nord")
    assert "Röstfrisch" in said
    ask(page, "/aufraeumen Gibt es diesen Befehl hier? Ein Satz.")
    page.wait_for_timeout(1000)
    print("SLASH", ended(page, computer, "2-befehl"))
    assert page.failures == []


def test_skills_and_commands_of_the_project(browser, world, shop):
    """What its person switched on is there under "/", and only on the level that has it."""
    base, computer = world
    for name, text in {
        "skills/aushang/SKILL.md": "---\nname: aushang\ndescription: Schreibt den Aushang der Rösterei für den Laden\n---\nSchreib AUSHANG.md. Die erste Zeile lautet `Röstplan Nord`, die zweite nennt den Tag, um den es geht.\n",
        "skills/lager/SKILL.md": "---\nname: lager\ndescription: Zählt das Lager der Rösterei\n---\nSchreib LAGER.md.\n",
        "commands/notiz.md": "Häng an NOTIZEN.md genau diese Zeile an: `* $ARGUMENTS (Laden)`\n",
    }.items():
        (shop / ".claude" / name).parent.mkdir(parents=True, exist_ok=True)
        (shop / ".claude" / name).write_text(text, encoding="utf-8")
    page = begin(browser, base, plan_checker="off")
    # A chat of the project begins in its folder, and may have the whole computer afterwards.
    ask(page, "Was verkauft dieser Laden? Ein Satz.")
    ended(page, computer, "0-ordner")
    page.evaluate("() => { const id = App.connect.devices()[0].id; return App.connectAccess.choose('all', App.connectAccess.of(id).folders[0], id); }")
    page.evaluate("""async names => { const id = App.connect.devices()[0].id;
      const fresh = async () => { await App.connectAccess.refresh(id, { force: true }); return App.connectAccess.of(id).tools; };
      for (const name of names) {
        await App.connect.ask(id, "POST", "/access/ask", { what: "tool", tool: (await fresh()).find(item => item.name === name).id });
        for (let i = 0; i < 50 && !(await fresh()).find(item => item.name === name).on; i += 1) await new Promise(done => setTimeout(done, 200));
      } }""", ["aushang", "notiz"])
    page.locator("#questionInput").click()
    page.keyboard.type("/")
    offered = page.get_by_role("option").filter(has_text="Skill")
    expect(offered).to_have_count(2)
    picture(page, computer, "1-auswahl")
    page.locator("#questionInput").fill("")
    ask(page, "/notiz Montag zu")
    ended(page, computer, "2-befehl")
    assert (shop / "NOTIZEN.md").read_text(encoding="utf-8").strip() == "* Montag zu (Laden)"
    ask(page, "Mach bitte den Aushang für Dienstag.")
    page.wait_for_timeout(1000)
    ended(page, computer, "3-skill")
    first, second = (shop / "AUSHANG.md").read_text(encoding="utf-8").splitlines()[:2]
    assert first == "Röstplan Nord" and "Dienstag" in second
    ask(page, "Welche Skills hast du hier? Nur die Namen.")
    page.wait_for_timeout(1000)
    said = ended(page, computer, "4-namen")
    print("SKILLS", said)
    assert "aushang" in said.casefold() and "lager" not in said.casefold()
    assert asked(turns(computer)[-1]) == []
    assert page.failures == []


def test_a_project_with_thousands_of_files_stays_quick(browser, world, shop):
    """This very repository as the project, with changes in hundreds of files."""
    base, computer = world
    git(shop, "fetch", "-q", "--depth", "1", f"file://{Path.cwd()}", "HEAD")
    git(shop, "checkout", "-qf", "-B", BRANCH, "FETCH_HEAD")
    git(shop, "update-ref", "refs/remotes/origin/main", "HEAD")
    files = git(shop, "ls-files").splitlines()
    changed = [name for name in files if name.startswith("tests/") and name.endswith((".py", ".mjs"))][:300]
    for name in changed:
        with (shop / name).open("a", encoding="utf-8") as file:
            file.write("\n// changed\n" * 3)
    (shop / "gross.txt").write_text("".join(f"Zeile {number}\n" for number in range(20_000)), encoding="utf-8")
    took = {"files": len(files), "changed": len(changed)}

    def timed(name, done):
        began = time.monotonic()
        done()
        took[name] = round(time.monotonic() - began, 2)

    page = begin(browser, base, plan_checker="off")
    menu = page.locator("#mentionMenu")
    page.locator("#questionInput").click()
    timed("@ first", lambda: (page.keyboard.type("@policy.mjs"), menu.get_by_role("option").filter(has_text="policy.mjs").first.wait_for()))
    picture(page, computer, "1-suche")
    page.locator("#questionInput").fill("")
    timed("@ again", lambda: (page.keyboard.type("@repository.mjs"), menu.get_by_role("option").filter(has_text="repository.mjs").first.wait_for()))
    page.locator("#questionInput").fill("")
    ask(page, "In welcher Datei steht die Funktion containedByDefault, und in welcher Zeile? Nur die Stelle nennen.")
    timed("answer", lambda: ended(page, computer, "2-antwort"))
    assert "policy.mjs" in page.locator("#agentAnswerBody").inner_text()
    git_level(page)
    level = page.locator('.connect-panel-scroll[data-kind="git"]')
    rows = level.locator(".agent-changes-item")
    timed("branch", lambda: rows.nth(199).wait_for(state="attached"))
    # The list ends somewhere, and says so.
    expect(level).to_contain_text("301 Dateien geändert seit main")
    expect(level).to_contain_text("Die übrigen Dateien stehen hier nicht.")
    picture(page, computer, "3-aenderungen")
    for name, row in (("a file", rows.nth(1)), ("a file of 20,000 lines", rows.first)):
        timed(name, lambda: (row.locator(".agent-changes-file").click(), row.locator(".file-diff-line").first.wait_for()))
    picture(page, computer, "4-datei")
    page.evaluate("""() => { window.__long = []; new PerformanceObserver(list => window.__long.push(...list.getEntries().map(one => Math.round(one.duration)))).observe({ type: "longtask" }); }""")
    ask(page, "Häng an README.md die Zeile „Ende“ an. Kurz antworten.")
    page.wait_for_timeout(1000)
    timed("change", lambda: ended(page, computer, "5-geaendert"))
    unfold(page)
    expect(page.locator(".changed-files").last).to_contain_text("README.md")
    expect(level).to_contain_text("302 Dateien geändert seit main")
    took["longest tasks"] = sorted(page.evaluate("() => window.__long"))[-5:]
    print("TOOK", json.dumps(took))
    assert page.failures == []
