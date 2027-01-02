"""What cuts an answer of the real Claude Code off, holds it up or comes in
between: the program is killed, the computer sleeps, the plan is used up, the
person writes, stops or looks from a second device. Started and limited like
test_connect_claude_real.py, by hand only:

    CONNECT_REAL=claude CONNECT_REAL_OUT=<folder> pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_connect_claude_real_pauses.py
"""
import json
import os
import re
import shutil
import signal
import subprocess
import time
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import ask, open_page
from test_connect_claude_real import begin, ended, picture, pytestmark, world  # noqa: F401 - the fixture and when all of this runs
from test_connect_frontend import PHONE
from test_connect_git_real import git, shop  # noqa: F401 - the fixture
from test_connect_real import COUNT, ROOT, counted, lines, until

RUNS = "() => App.runRegistry.isExecuting(App.runRegistry.visible()?.runId)"
STEPS = """Merk dir das Wort Apfel. Führe dann genau diese fünf Befehle aus, jeden einzeln und erst nach dem Ende des vorigen, ohne sonst etwas zu tun:
1. echo eins >> schritte.txt
2. echo zwei >> schritte.txt
3. sleep 12; echo drei >> schritte.txt
4. echo vier >> schritte.txt
5. echo fuenf >> schritte.txt
Antworte am Ende nur mit: Erledigt"""
COMMITS = """Merk dir das Wort Apfel. Führe dann genau diese vier Befehle aus, jeden einzeln und erst nach dem Ende des vorigen, ohne sonst etwas zu tun:
1. echo eins >> schritte.txt
2. git add schritte.txt && git commit -m "Schritt eins"
3. echo zwei >> schritte.txt; sleep 12
4. git add schritte.txt && git commit -m "Schritt zwei"
Antworte am Ende nur mit: Erledigt"""
ALL = ["eins", "zwei", "drei", "vier", "fuenf"]


@pytest.fixture(autouse=True)
def soon(monkeypatch):
    """What was ordered for after a limit begins at once then, not a minute later."""
    monkeypatch.setenv("CONSENS_TEST_LATER", "1")


@pytest.fixture()
def real(world, shop):  # noqa: F811
    """The world with Claude Code's own record of the chat beside the pictures."""
    base, computer = world
    yield base, computer
    for record in (Path.home() / ".claude/projects" / re.sub(r"[^A-Za-z0-9]", "-", str(shop.resolve()))).glob("*.jsonl"):
        shutil.copy(record, computer.out / f"claude-{record.name}")
    shutil.copy(computer.between / "timed.jsonl", computer.out / "timed.jsonl")


def processes():
    """pid to (parent, command)"""
    table = subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True, check=True).stdout
    return {int(pid): (int(parent), command) for pid, parent, command in (line.split(None, 2) for line in table.splitlines() if len(line.split(None, 2)) == 3)}


def tree(pid):
    """A program with everything it started, from the outside in."""
    table, found = processes(), [pid]
    for one in found:
        found += [child for child, (parent, _) in table.items() if parent == one]
    return found


def left(pids):
    now = processes()
    return {pid: now[pid][1][:90] for pid in pids if pid in now and "<defunct>" not in now[pid][1]}


def start(computer):
    computer.process = subprocess.Popen(computer.process.args, cwd=ROOT, stdout=computer.log, stderr=computer.log, env=computer.env)


def die(computer):
    """As in a crash: nothing is said to anybody. Returns what it had started."""
    whole = tree(computer.process.pid)
    os.kill(computer.process.pid, signal.SIGKILL)
    computer.process.wait(timeout=10)
    return whole[1:]


def allowed(page):
    """This device may work in the folder as well: the computer of the tests says yes by itself."""
    page.wait_for_function("() => App.connectAccess.of(App.connect.devices()[0]?.id)?.folders?.length === 1", timeout=20_000)
    page.evaluate("() => { App.connectAccess.ready(App.connect.devices()[0].id).then(value => { window.__ready = value; }); }")
    page.wait_for_function("() => window.__ready === true", timeout=20_000)


def said(shop):  # noqa: F811
    file = shop / "schritte.txt"
    return file.read_text(encoding="utf-8").split() if file.exists() else []


def last(computer):
    return max(computer.turns(), key=lambda turn: turn["created_at"])


def over(computer, *states):
    return until(lambda: (turn := last(computer))["status"] in (states or ("completed", "failed")) and turn, 180)


def knows(page, computer):
    """The session is the one from before."""
    ask(page, "Welches Wort solltest du dir merken? Antworte nur mit dem Wort, ohne Werkzeuge.")
    page.wait_for_timeout(800)
    assert "Apfel" in ended(page, computer, "wort")


@pytest.mark.parametrize("away", [0, 14], ids=["sofort", "spaeter"])
def test_a_crash_in_the_middle_of_a_step(browser, real, shop, away):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    ask(page, STEPS)
    until(lambda: said(shop)[-1:] == ["zwei"], 90)
    until(lambda: any("sleep 12" in command for command in left(tree(computer.process.pid)).values()), 30)
    page.wait_for_timeout(2500)
    picture(page, computer, "1-laeuft")
    others = die(computer)
    print("LEFT AFTER THE CRASH", left(others))
    page.wait_for_timeout(500 + away * 1000)
    picture(page, computer, "2-abgestuerzt")
    print("IN THE FILE BEFORE THE START", said(shop), left(others))
    start(computer)
    go_on = page.locator("#agentPlanCard:visible, .agent-failure:visible, #appMain").get_by_role("button", name="Weitermachen").first
    expect(go_on).to_be_visible(timeout=60_000)
    print("LEFT AFTER THE START", left(others))
    assert not left(others)
    before = said(shop)
    picture(page, computer, "3-wieder-da")
    go_on.click()
    page.wait_for_timeout(1500)
    ended(page, computer, "weiter")
    picture(page, computer, "4-weiter")
    print("IN THE FILE", before, said(shop))
    assert last(computer)["status"] == "completed"
    assert said(shop) == ALL
    knows(page, computer)
    assert page.failures == []


def test_a_crash_between_two_commits(browser, real, shop):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    before = git(shop, "rev-list", "--count", "HEAD").strip()
    ask(page, COMMITS)

    def second():
        always = page.locator(".agent-hold:visible").get_by_role("button", name="Nur diesen Befehl im Chat immer erlauben")
        if always.count():
            always.first.click()
            page.wait_for_timeout(800)
        return said(shop)[-1:] == ["zwei"]
    until(second, 120)
    page.wait_for_timeout(2000)
    picture(page, computer, "1-laeuft")
    others = die(computer)
    page.wait_for_timeout(1000)
    start(computer)
    go_on = page.get_by_role("button", name="Weitermachen").first
    expect(go_on).to_be_visible(timeout=60_000)
    assert not left(others)
    go_on.click()
    page.wait_for_timeout(1500)
    ended(page, computer, "weiter")
    picture(page, computer, "2-weiter")
    log = git(shop, "log", "--format=%s")
    print("COMMITS", before, log.split("\n"), said(shop))
    assert last(computer)["status"] == "completed"
    assert said(shop) == ["eins", "zwei"]
    assert log.count("Schritt eins") == log.count("Schritt zwei") == 1
    assert git(shop, "status", "--porcelain").strip() == ""
    assert page.failures == []


@pytest.mark.parametrize("reloads", [False, True], ids=["offen", "neu-geladen"])
def test_the_computer_sleeps_while_it_answers(browser, real, reloads):
    base, computer = real
    page = begin(browser, base)
    ask(page, COUNT)
    page.wait_for_function("() => (document.querySelector('#agentAnswerBody')?.innerText.match(/\\d+/g) || []).length > 20", timeout=90_000)
    asleep = tree(computer.process.pid)
    for pid in asleep:
        os.kill(pid, signal.SIGSTOP)
    try:
        page.wait_for_timeout(20_000)
        picture(page, computer, "1-schlaeft-20s")
        if reloads:
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => window.__consensioAuthState?.known === true", timeout=30_000)
            page.wait_for_timeout(8000)
            picture(page, computer, "2-neu-geladen")
        page.wait_for_timeout(50_000)
        picture(page, computer, "3-schlaeft-70s")
    finally:
        for pid in reversed(asleep):
            os.kill(pid, signal.SIGCONT)
    woke = time.monotonic()
    turn = over(computer)
    print("OVER", round(time.monotonic() - woke, 1), "s after waking up:", turn["status"], turn.get("agent_failure"))
    page.wait_for_timeout(2500)
    picture(page, computer, "4-wach")
    if reloads and not page.evaluate("() => Boolean(App.runRegistry.visible())"):
        page.locator(".sidebar .bookmark:visible p").first.click()
    page.wait_for_function(f"() => !({RUNS})()", timeout=30_000)
    page.wait_for_timeout(1500)
    picture(page, computer, "5-danach")
    assert turn["status"] == "completed"
    assert counted(turn["assistant_response"]) == 400
    assert counted(page.locator("#agentAnswerBody").inner_text()) == 400
    assert page.failures == []


def test_the_computer_sleeps_during_a_command(browser, real, shop):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    ask(page, STEPS)
    until(lambda: said(shop)[-1:] == ["zwei"], 90)
    until(lambda: any("sleep 12" in command for command in left(tree(computer.process.pid)).values()), 30)
    asleep = tree(computer.process.pid)
    for pid in asleep:
        os.kill(pid, signal.SIGSTOP)
    try:
        page.wait_for_timeout(65_000)
        picture(page, computer, "1-schlaeft")
    finally:
        for pid in reversed(asleep):
            os.kill(pid, signal.SIGCONT)
    ended(page, computer, "weiter")
    picture(page, computer, "2-danach")
    assert over(computer)["status"] == "completed"
    assert said(shop) == ALL
    assert page.failures == []


@pytest.mark.parametrize("way", ["klick", "neustart", "im-voraus"])
def test_the_plan_is_used_up_in_the_middle(browser, real, shop, way):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    if way == "im-voraus":
        page.evaluate("() => App.connect.ask(App.connect.devices()[0].id, 'POST', '/later', { auto: true, lang: 'de' }, { sign: true })")
    (computer.between / "limit.json").write_text(json.dumps({"after": 2, "free_in": 45 if way == "neustart" else 25}), encoding="utf-8")
    ask(page, STEPS.replace("sleep 12; ", ""))
    card = page.locator("#agentPlanCard")
    expect(card).to_contain_text(re.compile("aufgebraucht|Geht .* weiter"), timeout=90_000)
    turn = computer.turns()[0]
    print("LIMIT", turn["agent_failure"], turn["assistant_response"], said(shop))
    picture(page, computer, "1-limit")
    before = said(shop)
    assert before == ALL[:2]
    if way != "im-voraus":
        card.get_by_role("button", name=re.compile(r"^Um .* weitermachen$")).click()
    expect(card).to_contain_text(re.compile(r"Geht um .* weiter"))
    picture(page, computer, "2-vorgemerkt")
    if way == "neustart":
        die(computer)
        page.wait_for_timeout(3000)
        start(computer)
    until(lambda: len(computer.turns()) == 2, 120)
    page.wait_for_timeout(1500)
    picture(page, computer, "3-geht-weiter")
    ended(page, computer, "weiter")
    picture(page, computer, "4-danach")
    print("IN THE FILE", said(shop))
    assert over(computer)["status"] == "completed"
    assert said(shop) == ALL
    knows(page, computer)
    assert len(computer.turns()) == 3
    assert page.failures == []


def test_words_in_between_while_it_works(browser, real, shop):  # noqa: F811
    """A message that waits, then one that breaks the step off."""
    base, computer = real
    page = begin(browser, base)
    ask(page, "Führe erst den Befehl `sleep 20; echo lang > lang.txt` aus, danach `echo fertig > fertig.txt`. Antworte dann mit einem Satz.")
    until(lambda: any("sleep 20" in command for command in left(tree(computer.process.pid)).values()), 60)
    page.wait_for_timeout(1000)
    ask(page, "Schreib außerdem das Wort Birne in die Datei obst.txt.")
    page.wait_for_timeout(700)
    picture(page, computer, "1-wartet")
    until(lambda: (shop / "obst.txt").exists(), 40)
    print("READ WHILE THE COMMAND RAN", not (shop / "lang.txt").exists())
    picture(page, computer, "2-gelesen")
    ended(page, computer, "erste")
    picture(page, computer, "3-fertig")
    assert (shop / "lang.txt").exists() and (shop / "fertig.txt").exists() and "Birne" in (shop / "obst.txt").read_text(encoding="utf-8")
    first = over(computer)
    assert first["status"] == "completed" and not first.get("unread_notes")

    ask(page, "Führe den Befehl `sleep 33; echo spaet > spaet.txt` aus. Antworte dann mit einem Satz.")
    until(lambda: any("sleep 33" in command for command in left(tree(computer.process.pid)).values()), 60)
    page.locator("#questionInput").fill("Lass das mit dem Befehl. Schreib stattdessen nur das Wort: Stattdessen")
    page.locator("#questionInput").press("Meta+Enter")
    page.wait_for_timeout(1000)
    picture(page, computer, "4-sofort")
    text = ended(page, computer, "zweite")
    picture(page, computer, "5-stattdessen")
    print("AFTER THE HURRY", text, [item.get("status") for item in last(computer)["agent_activity"]], [c for c in left(tree(computer.process.pid)).values() if "sleep" in c])
    assert "Stattdessen" in text
    assert not (shop / "spaet.txt").exists()
    assert page.failures == []


def test_stop_and_ask_again_at_once(browser, real, shop):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    for number in (1, 2):
        ask(page, f"Merk dir das Wort Apfel. Führe den Befehl `sleep 4{number}; echo {number} > stopp{number}.txt` aus.")
        until(lambda: any(f"sleep 4{number}" in command for command in left(tree(computer.process.pid)).values()), 60)
        page.wait_for_timeout(700)
        page.locator("#sendButton").click()
        page.wait_for_function(f"() => !({RUNS})()", timeout=15_000)
    ask(page, "Was solltest du dir merken? Antworte nur mit dem Wort.")
    page.wait_for_timeout(1000)
    text = ended(page, computer, "danach")
    picture(page, computer, "1-danach")
    print("STOPPED TWICE", [(turn["status"], turn.get("error_code")) for turn in computer.turns()], text)
    assert "Apfel" in text
    # Two questions right after one another: the second goes to the running answer, or is asked after it.
    ask(page, "Schreib nur: Eins")
    ask(page, "Schreib nur: Zwei")
    until(lambda: last(computer)["status"] == "completed" and "Zwei" in last(computer)["assistant_response"], 60)
    ended(page, computer, "doppelt")
    picture(page, computer, "2-doppelt")
    print("TWO AT ONCE", [(turn["question"], turn["assistant_response"], turn.get("unread_notes")) for turn in computer.turns()[-2:]])
    assert not [command for command in left(tree(computer.process.pid)).values() if "sleep 4" in command]
    assert not list(shop.glob("stopp*.txt"))
    assert page.failures == []


def test_two_devices_at_one_answer(browser, real, shop):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    ask(page, STEPS)
    until(lambda: said(shop)[:1] == ["eins"], 90)
    phone = open_page(browser, base, PHONE)
    phone.set_default_timeout(30_000)
    if not phone.locator(".sidebar .bookmark:visible").count():
        phone.locator("#toggleSidebarButton").click()
    # The sidebar is still on its way in.
    phone.evaluate("() => [...document.querySelectorAll('.sidebar .bookmark p')].find(item => item.offsetParent).click()")
    phone.wait_for_function(RUNS, timeout=20_000)
    allowed(phone)
    picture(phone, computer, "1-telefon")
    ask(phone, "Schreib am Ende zusätzlich das Wort Telefon in die Antwort.")
    phone.wait_for_timeout(1500)
    picture(phone, computer, "2-telefon-nachricht")
    picture(page, computer, "2-rechner")
    for one, name in ((page, "rechner"), (phone, "telefon")):
        ended(one, computer, name)
    # The last words still come in one after the other.
    page.wait_for_timeout(1500)
    texts = [one.locator("#agentAnswerBody").inner_text().strip() for one in (page, phone)]
    picture(page, computer, "3-rechner")
    picture(phone, computer, "3-telefon")
    print("BOTH", texts, said(shop))
    assert texts[0] == texts[1] and "Telefon" in texts[0]
    assert said(shop) == ALL

    # Asked on one, stopped on the other.
    ask(phone, "Führe den Befehl `sleep 55` aus.")
    page.wait_for_function(RUNS, timeout=20_000)
    until(lambda: any("sleep 55" in command for command in left(tree(computer.process.pid)).values()), 60)
    page.wait_for_timeout(700)
    page.locator("#sendButton").click()
    for one in (page, phone):
        one.wait_for_function(f"() => !({RUNS})()", timeout=15_000)
    phone.wait_for_timeout(1000)
    picture(page, computer, "4-rechner-gestoppt")
    picture(phone, computer, "4-telefon-gestoppt")
    assert last(computer)["error_code"] == "cancelled"
    assert page.failures == [] and phone.failures == []


def test_a_long_output_and_a_stop_that_leaves_nothing(browser, real, shop):  # noqa: F811
    base, computer = real
    page = begin(browser, base)
    ask(page, "Führe genau den Befehl `seq 1 200000` aus, ohne Pipe und ohne Umleitung, die lange Ausgabe ist gewollt. Lies danach mit dem Werkzeug Read (nicht mit einem Befehl) die letzten Zeilen der gespeicherten Ausgabe und nenne nur die letzte Zahl.")
    page.wait_for_timeout(1000)
    text = ended(page, computer, "lang")
    picture(page, computer, "1-lange-ausgabe")
    step = next(item for item in last(computer)["agent_activity"] if item.get("command"))
    print("LONG", text, len(step.get("output") or ""), step.get("output_truncated"), (step.get("output") or "")[-300:])
    assert re.search(r"200[.\s]?000", text)
    assert step["output"].endswith("\n199999\n200000\n") or step["output"].endswith("\n199999\n200000")
    assert "persisted" not in step["output"] and "/Users" not in step["output"]
    ask(page, "Führe den Befehl `(sleep 61 & sleep 62 | cat; echo zu > zu.txt)` aus.")
    until(lambda: any("sleep 62" in command for command in left(tree(computer.process.pid)).values()), 60)
    whole = tree(computer.process.pid)[1:]
    page.wait_for_timeout(6000)
    picture(page, computer, "2-laeuft")
    stopped = time.monotonic()
    page.locator("#sendButton").click()
    page.wait_for_function(f"() => !({RUNS})()", timeout=15_000)
    print("STOPPED AFTER", round(time.monotonic() - stopped, 2), "s")
    picture(page, computer, "3-gestoppt")
    until(lambda: not left(whole), 10)
    print("STILL THERE", [command for command in (one[1] for one in processes().values()) if re.search(r"sleep 6[12]$", command)])
    assert not [command for _, command in processes().values() if re.search(r"sleep 6[12]$", command)]
    assert not (shop / "zu.txt").exists()
    turn = last(computer)
    assert turn["error_code"] == "cancelled"
    stopped = [item for item in turn["agent_activity"] if item.get("command")][-1]
    print("THE STOPPED STEP", stopped)
    assert stopped["status"] == "cancelled" and not stopped.get("output")
    assert page.failures == []
