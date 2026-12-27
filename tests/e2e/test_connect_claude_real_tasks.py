"""The real Claude Code in what goes beyond one answer: tasks at set times, a
conversation that changes sides, the memory, attached files and sharing. The
rest as in test_connect_claude_real.py, started by hand the same way
(docs/testing.md). One case at a time: PYTEST_ADDOPTS="-k memory".
"""
import json
import os
import re
import shutil
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import pytest
from playwright.sync_api import expect
from test_connect_checks_real import ask, empty_account, open_page
from test_connect_claude_real import OUT, RealComputer, begin, ended, picture
from test_connect_claude_real import pytestmark as only_by_hand
from test_connect_frontend import DESKTOP, PHONE
from test_connect_git_real import GIT
from test_connect_later_real import restart
from test_connect_real import UID, serving, until

from tests.e2e_worker import port

pytestmark = only_by_hand
PORT = port(8054)
OPEN = []


@pytest.fixture()
def place(tmp_path):
    folder = tmp_path / "laden"
    folder.mkdir()
    (folder / "bestand.csv").write_text("Sorte;Kilo\nSidamo;12\nHuila;7\nMandheling;3\n", encoding="utf-8")
    (folder / "README.md").write_text("# Rösterei\n\nDer Bestand steht in bestand.csv.\n", encoding="utf-8")
    return folder


@pytest.fixture()
def world(tmp_path, place, request):
    empty_account()
    out = OUT / re.sub(r"\W+", "-", request.node.name).strip("-")
    out.mkdir(parents=True, exist_ok=True)
    with serving(tmp_path, port=PORT, app="chat_seam_server", CONNECT_CHATGPT="all", AGENT_FILES_LOCAL_DIR=str(tmp_path / "files")) as (base, log):
        computer = RealComputer(base, CONSENS_TEST_FOLDER=str(place), **GIT)
        computer.out = out
        try:
            yield base, computer
        finally:
            for page in OPEN:
                if not page.is_closed():
                    note(computer, usage=page.evaluate("() => window.App?.connect?.devices()[0]?.providers?.claude?.usage"))
                    page.screenshot(path=str(out / "zuletzt.png"))
            OPEN.clear()
            (out / "program.txt").write_bytes((computer.home / "log.txt").read_bytes())
            (out / "server.txt").write_bytes(log.read_bytes())
            (out / "turns.json").write_text(json.dumps(said(computer), indent=1, ensure_ascii=False), encoding="utf-8")
            (out / "asked.txt").write_text(str(computer.asked()), encoding="utf-8")
            computer.close()
            forget(place)
    empty_account()


def forget(folder):
    """What Claude Code wrote down of a folder of this test."""
    shutil.rmtree(Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(folder.resolve())), ignore_errors=True)


def said(computer):
    return sorted(computer.turns(), key=lambda turn: turn["created_at"])


def note(computer, **found):
    """For whoever reads the run afterwards."""
    with (computer.out / "found.jsonl").open("a", encoding="utf-8") as file:
        file.write(json.dumps(found, ensure_ascii=False) + "\n")


def start(browser, base, view=DESKTOP, level="", **settings):
    page = begin(browser, base, view, level=level, **settings)
    OPEN.append(page)
    if not level:
        page.evaluate("() => { App.connectAccess.ready(App.connect.devices()[0].id).then(done => { window.__let = done; }); }")
        page.wait_for_function("() => window.__let === true")
        # This computer allows everything, so a chat would begin with that.
        page.evaluate("() => App.connectAccess.choose('own', null, App.connect.devices()[0].id)")
    return page


def new_chat(page):
    page.locator("#newRunButton").click()
    page.wait_for_timeout(300)


def answered(page, question):
    ask(page, question)
    return finished(page)


def finished(page):
    page.wait_for_timeout(1000)
    ended(page)
    # The last words still come in one by one, and a card after them.
    page.evaluate("() => { delete window.__still; }")
    page.wait_for_function("""() => {
      const text = document.querySelector('#agentAnswer').innerText, now = performance.now();
      if (text !== window.__still?.text) window.__still = { text, since: now };
      return now - window.__still.since > 900;
    }""")
    return page.locator("#agentAnswerBody").inner_text().strip()


SEND = """async ([method, path, body, sign]) => App.connect.ask(App.connect.devices()[0].id, method, path, body, sign ? { sign: true } : undefined)"""


def planned(page):
    return page.evaluate(SEND, ["GET", "/planned", None, False])["tasks"]


def plan(page, text, when, **more):
    body = {"id": os.urandom(16).hex(), "text": text, "when": when, "model_id": "plan:claude:haiku", "reasoning_effort": "default", "project": {"id": "", "access": "own"}, **more}
    return page.evaluate(SEND, ["POST", "/planned", body, True])["task"]


def moment(**delta):
    return datetime.now().astimezone() + timedelta(**delta)


def tasks_file(computer):
    [file] = computer.home.glob("h/accounts/*/planned.json")
    return json.loads(file.read_text(encoding="utf-8"))["tasks"]


def ran(computer, task, count=1, seconds=200):
    """The last `count` runs of a task are over."""
    def over():
        found = next((one for one in tasks_file(computer) if one["id"] == task), None)
        runs = found["runs"] if found else []
        return runs if len(runs) >= count and all(run["state"] != "running" for run in runs) else None
    return until(over, seconds)


def test_a_question_gets_an_answer_while_the_command_finishes(browser, world, place):
    """One real turn, with the three varieties known before the slow step begins."""
    base, computer = world
    page = start(browser, base, level="folder", model="opus")
    ask(page, "Lies zuerst bestand.csv. Starte danach genau diesen Testlauf als einen Befehl: "
              "touch begonnen && sleep 35 && echo fertig > ergebnis.txt . "
              "Der Punkt gehört nicht zum Befehl. Kontrolliere danach ergebnis.txt und nenne mir den Gesamtbestand.")
    until(lambda: (place / "begonnen").exists(), 90)
    message = "Welche drei Sorten prüfst du gerade?"
    field = page.locator("#questionInput")
    field.fill(message)
    start_time = time.monotonic()
    page.locator("#sendButton").click()
    page.wait_for_function("""question => {
      const shown = document.getElementById('agentAnswer').innerText;
      const at = shown.lastIndexOf(question);
      return at >= 0 && ['Sidamo', 'Huila', 'Mandheling'].every(name => shown.slice(at).includes(name));
    }""", arg=message, timeout=30000)
    note(computer, seconds_to_reply=round(time.monotonic() - start_time, 2))
    assert not (place / "ergebnis.txt").exists()
    picture(page, computer, "antwort-waehrend-befehl")
    assert "22" in ended(page)
    assert (place / "ergebnis.txt").read_text().strip() == "fertig"
    assert len(said(computer)) == 1


def test_a_request_for_each_picture_reaches_the_running_agent(browser, world, place):
    base, computer = world
    page = start(browser, base, level="folder", model="opus")
    labels = page.context.new_page()
    labels.set_viewport_size({"width": 480, "height": 200})
    for name, colour, text in [("a", "#34533a", "Sidamo"), ("b", "#9d3e2e", "Huila")]:
        labels.set_content(f"<body style='background:{colour};color:white;font:60px system-ui;padding:40px'>{text}")
        labels.screenshot(path=str(place / f"{name}.png"))
    labels.close()
    ask(page, "Schau dir das Etikett a.png an. Starte dann als einen Befehl: touch begonnen && sleep 18 . "
              "Danach öffne b.png und starte als zweiten Befehl: sleep 12 && touch fertig . "
              "Die Punkte gehören nicht zu den Befehlen. Zum Schluss vergleiche die Farben und die Sortennamen.")
    until(lambda: (place / "begonnen").exists(), 90)
    message = "Zeig mir immer ein Bild, wenn du dir ein Etikett anschaust."
    page.locator("#questionInput").fill(message)
    sent = time.monotonic()
    page.locator("#sendButton").click()
    photos = page.locator("#agentAnswer .agent-progress-pictures .agent-vm-picture img:visible")
    for at in range(2):
        image = photos.nth(at)
        expect(image).to_be_visible(timeout=60000)
        image.scroll_into_view_if_needed()
        image.evaluate("img => img.decode()")
        note(computer, picture=at, seconds=round(time.monotonic() - sent, 2))
        assert not (place / "fertig").exists()
        picture(page, computer, f"etikett-{at + 1}")
    assert photos.first.get_attribute("src") != photos.nth(1).get_attribute("src")
    ended(page)
    for variety in ("Huila", "Sidamo"):
        expect(page.locator("#agentAnswerBody")).to_contain_text(variety, timeout=10000)
    assert (place / "fertig").exists()
    assert len(said(computer)) == 1


# --- 1. What Claude prepares in a chat -------------------------------------------------------

def test_claude_prepares_the_times_it_is_asked_for(browser, world):
    base, computer = world
    page = start(browser, base)
    now = moment()
    tomorrow = (now + timedelta(days=1)).strftime("%Y-%m-%d")
    wanted = [
        ("Schau jeden Morgen um 8 Uhr nach, was die Tagesschau meldet, und fass es in drei Sätzen zusammen.", {"every": "daily", "time": "08:00"}),
        ("Such mir jeden Abend um 20 Uhr die Nachrichten aus Hamburg heraus.", {"every": "daily", "time": "20:00"}),
        ("Weck mich jeden Montag um 9 Uhr mit einem Spruch.", {"every": "weekly", "time": "09:00", "day": 1}),
        ("Schick mir an jedem Ersten im Monat vormittags um 10 eine Erinnerung an die Miete.", {"every": "monthly", "time": "10:00", "day": 1}),
        ("Erinnere mich werktags um halb acht daran, die Blumen zu gießen.", {"every": "weekdays", "time": "07:30"}),
        ("Und sonntags um 18 Uhr eine Zusammenfassung der Woche aus diesem Chat.", {"every": "weekly", "time": "18:00", "day": 7}),
        ("Erinnere mich morgen um 15 Uhr an den Zahnarzt.", {"every": "once", "day": tomorrow, "clock": "15:00"}),
        ("Erinnere mich in einer halben Stunde an die Wäsche.", {"every": "once", "in": 30}),
    ]
    wrong = []
    for index, (question, when) in enumerate(wanted):
        began = moment()
        new_chat(page)
        answer = answered(page, question)
        turn = said(computer)[-1]
        found = turn.get("agent_schedule") or {}
        card = page.locator("#agentAnswer ~ .agent-watch-card.is-plan, .agent-watch-card.is-plan")
        shown = card.last.inner_text() if card.count() else ""
        picture(page, computer, f"karte-{index}")
        note(computer, question=question, answer=answer, schedule=found, card=shown, steps=[item.get("name") or item.get("kind") for item in turn.get("agent_activity", [])])
        got = found.get("when", {})
        if got.get("every") == "once":
            at = datetime.fromisoformat(got["at"].replace("Z", "+00:00")).astimezone()
            fine = abs((at - began).total_seconds() / 60 - when["in"]) <= 2 if "in" in when else (at.strftime("%Y-%m-%d"), at.strftime("%H:%M")) == (when.get("day"), when.get("clock"))
        else:
            fine = got == when
        if not fine or not shown:
            wrong.append((question, got, answer[-300:]))
    assert wrong == []
    assert page.failures == []


def test_a_single_task_from_the_chat_runs_at_its_time(browser, world):
    base, computer = world
    page = start(browser, base)
    asked_at = moment()
    answered(page, "Erinnere mich einmalig in 2 Minuten daran, den Tee vom Herd zu nehmen.")
    turn = said(computer)[-1]
    card = page.locator(".agent-watch-card.is-plan")
    expect(card).to_have_count(1)
    note(computer, asked_at=str(asked_at), schedule=turn["agent_schedule"], card=card.inner_text(), answer=turn["assistant_response"])
    at = datetime.fromisoformat(turn["agent_schedule"]["when"]["at"].replace("Z", "+00:00"))
    assert 0 < (at - asked_at).total_seconds() <= 200
    card.get_by_role("button", name="Einplanen").click()
    expect(card).to_contain_text("Geplant")
    picture(page, computer, "1-geplant")
    [task] = tasks_file(computer)
    [run] = ran(computer, task["id"])
    note(computer, run=run, late=(datetime.fromisoformat(run["at"].replace("Z", "+00:00")) - at).total_seconds())
    assert run["state"] == "done" and run["chat"] == turn["chat_id"]
    # The page that stayed open shows it without a click.
    page.wait_for_function("() => document.querySelectorAll('#threadHistory .thread-history-question').length === 1", timeout=30_000)
    ended(page)
    page.wait_for_timeout(1000)
    picture(page, computer, "2-gelaufen")
    assert [one["position"] for one in said(computer)] == [1, 2]
    page.locator("#sidebarTasks").click()
    page.wait_for_timeout(1500)
    picture(page, computer, "3-aufgaben")
    page.evaluate("() => window.openWatchDashboard()")
    page.get_by_role("button", name="Beendet").click()
    expect(page.locator('.aw-row[data-watch-id^="plan:"]')).to_have_count(1)
    picture(page, computer, "4-geplant-seite")
    note(computer, row=page.locator('.aw-row[data-watch-id^="plan:"]').inner_text())
    assert page.failures == []


# --- 2. From the page Scheduled ---------------------------------------------------------------

def test_a_task_of_the_page_runs_while_nobody_looks(browser, world):
    base, computer = world
    page = start(browser, base)
    page.goto(f"{base}/app/watches", wait_until="domcontentloaded")
    page.get_by_role("button", name="Aufgabe mit eigenem Abo planen").click()
    sheet = page.locator("dialog.watch-sheet[open]")
    sheet.locator(".wc-row-who").click()
    sheet.locator(".wc-choice", has_text="Claude").click()
    expect(sheet.locator(".wc-choice-level select")).to_be_visible()
    sheet.locator(".wc-choice-level select").select_option("plan:claude:haiku")
    sheet.locator(".wc-done").click()
    sheet.locator(".wc-task").fill("Nenn mir eine Primzahl über 100. Nur die Zahl.")
    sheet.locator(".wc-row-when").click()
    sheet.locator('[data-interval="once"]').click()
    at = (moment(minutes=1) + timedelta(seconds=20)).replace(second=0, microsecond=0)
    sheet.locator("input.wc-date").fill(at.strftime("%Y-%m-%d"))
    sheet.locator("input[type=time]:visible").fill(at.strftime("%H:%M"))
    picture(page, computer, "1-dialog")
    sheet.locator(".wc-done").click()
    sheet.locator(".wc-start").click()
    expect(page.locator('.aw-row[data-watch-id^="plan:"]')).to_have_count(1, timeout=15_000)
    picture(page, computer, "2-liste")
    [task] = tasks_file(computer)
    page.context.close()
    [run] = ran(computer, task["id"])
    note(computer, run=run)
    assert run["state"] == "done" and re.search(r"\d{3}", run["text"])
    page = open_page(browser, base, PHONE)
    page.wait_for_timeout(1500)
    page.screenshot(path=str(computer.out / "3-danach-handy.png"))
    page.goto(f"{base}/app/watches", wait_until="domcontentloaded")
    row = page.locator('.aw-row[data-watch-id^="plan:"]')
    expect(row).to_have_count(1, timeout=20_000)
    note(computer, row=row.inner_text())
    page.screenshot(path=str(computer.out / "4-geplant-handy.png"))
    row.locator(".aw-open").click()
    page.wait_for_timeout(2500)
    page.screenshot(path=str(computer.out / "5-geoeffnet-handy.png"))
    assert page.failures == []


def test_a_program_that_was_off_and_a_chat_that_answers(browser, world):
    base, computer = world
    page = start(browser, base)
    # Off at its time, and on again a little later.
    away = plan(page, "Nenn mir ein Tier mit A. Nur das Wort.", {"every": "once", "at": moment(seconds=4).isoformat()})
    restart(computer, pause=6)
    [run] = ran(computer, away["id"])
    note(computer, away=run)
    assert run["state"] == "done"
    page.wait_for_function("() => App.connect.devices()[0]?.online && App.connect.devices()[0].providers.claude?.state === 'ready'", timeout=60_000)
    # In a chat where an answer is under way.
    ask(page, "Schreib die Zahlen von 1 bis 700 aus, durch Leerzeichen getrennt.")
    page.wait_for_function("() => document.querySelector('#agentAnswerBody')?.innerText.length > 20", timeout=60_000)
    chat = page.evaluate("() => App.connect.chat(App.runRegistry.visible().bookmark.id)?.chat")
    busy = plan(page, "Nenn mir ein Tier mit B. Nur das Wort.", {"every": "once", "at": moment(seconds=1).isoformat()}, chat=chat)
    page.wait_for_timeout(1500)
    assert page.evaluate("() => App.runRegistry.isExecuting(App.runRegistry.visible().runId)"), "too short to try it"
    picture(page, computer, "1-antwortet-noch")
    [run] = ran(computer, busy["id"])
    page.wait_for_timeout(2500)
    ended(page)
    picture(page, computer, "2-danach")
    turns = [turn for turn in said(computer) if turn["chat_id"] == chat]
    note(computer, busy=run, turns=[(turn["position"], turn["status"], turn["question"], turn["assistant_response"][-60:]) for turn in turns])
    assert [(turn["position"], turn["status"]) for turn in turns] == [(1, "completed"), (2, "completed")]
    assert turns[0]["assistant_response"].rstrip(" .").endswith(("700", "siebenhundert"))
    assert run["state"] == "done" and page.failures == []


# --- 3. Nothing new ----------------------------------------------------------------------------

def test_a_run_that_brings_nothing_new_is_quiet(browser, world, place):
    base, computer = world
    page = start(browser, base, level="folder")
    folder = page.evaluate("() => App.connectAccess.of(App.connect.devices()[0].id).folders[0].id")
    task = plan(page, "Lies bestand.csv und sag mir, welche Sorten unter 5 Kilo liegen.", {"every": "monthly", "time": "03:00", "day": 1}, project={"id": folder, "access": "folder"}, only_news=True)
    page.evaluate(SEND, ["POST", f"/planned/{task['id']}/run", {"request": os.urandom(16).hex()}, True])
    ran(computer, task["id"])

    def due(count):
        at = (moment(minutes=1) + timedelta(seconds=5)).replace(second=0, microsecond=0)
        page.evaluate(SEND, ["PATCH", f"/planned/{task['id']}", {"when": {"every": "daily", "time": at.strftime("%H:%M")}}, True])
        return ran(computer, task["id"], count)[0]

    same = due(2)
    (place / "bestand.csv").write_text("Sorte;Kilo\nSidamo;12\nHuila;2\nMandheling;3\n", encoding="utf-8")
    other = due(3)
    note(computer, same=same, other=other, answers=[turn["assistant_response"] for turn in said(computer)])
    page.evaluate("() => window.openWatchDashboard()")
    page.wait_for_timeout(1500)
    picture(page, computer, "1-liste")
    assert (same["state"], same.get("quiet")) == ("done", True)
    assert (other["state"], other.get("quiet")) == ("done", None) and "Huila" in other["text"]
    assert page.failures == []


# --- 4. The conversation changes sides ----------------------------------------------------------

PICK = """value => { const select = document.querySelector('#agentModelDropdown');
  select.value = [...select.options].find(option => !option.disabled && (value ? option.value.startsWith(value) : !option.value.startsWith('plan:'))).value;
  select.dispatchEvent(new Event('change', { bubbles: true })); }"""


def drawing(words, file):
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (640, 240), "white")
    pen = ImageDraw.Draw(image)
    pen.rectangle((20, 20, 620, 220), outline="black", width=4)
    pen.text((60, 80), words, fill="black", font=ImageFont.load_default(size=56))
    image.save(file)
    return file


def attach(page, *files):
    before = page.evaluate("() => window.pendingAttachments.length")
    page.locator("#attachFileInput").set_input_files([str(file) for file in files])
    page.wait_for_function("count => window.pendingAttachments.length === count && !App.attachments.isImporting()", arg=before + len(files), timeout=30_000)


def claude(page):
    page.evaluate("() => App.agentChat.choosePlan(App.connect.entry(`plan:claude:haiku#${App.connect.devices()[0].id}`))")


def test_a_conversation_goes_to_claude_and_back(browser, world, tmp_path):
    base, computer = world
    page = start(browser, base)
    page.evaluate(PICK, "")
    (tmp_path / "liste.txt").write_text("Einkauf: 3 Zitronen, 2 Gurken\n", encoding="utf-8")
    attach(page, tmp_path / "liste.txt", drawing("CODE 4711", tmp_path / "zettel.png"))
    answered(page, "Mein Hund heißt Balduin. Heb die Liste und den Zettel auf.")
    answered(page, "Und meine Katze heißt Mirabelle.")
    claude(page)
    picture(page, computer, "1-vor-dem-senden")
    there = answered(page, "Wie heißen meine Tiere, was steht auf der Liste und welcher Code steht auf dem Zettel?")
    picture(page, computer, "2-bei-claude")
    note(computer, there=there, steps=said(computer)[-1].get("agent_activity"))
    own = answered(page, "Merk dir für diesen Chat: Das Treffen ist am Bahnhof Altona. Antworte nur mit OK.")
    page.evaluate(PICK, "")
    back = answered(page, "Please recall")
    picture(page, computer, "3-zurueck")
    seams = page.locator("#threadHistory .thread-seam").all_inner_texts()
    questions = page.locator("#threadHistory .thread-history-question").all_inner_texts()
    note(computer, own=own, back=back, seams=seams, questions=questions)
    claude(page)
    again = answered(page, "Wo ist das Treffen, und wie heißt die Katze?")
    picture(page, computer, "4-wieder-claude")
    note(computer, again=again, seams=page.locator("#threadHistory .thread-seam").all_inner_texts(), questions=page.locator("#threadHistory .thread-history-question").all_inner_texts())
    assert all(word in there for word in ("Balduin", "Mirabelle", "Zitronen", "4711")), there
    assert "Altona" in back and len(questions) == 4, (back, questions)
    assert "Altona" in again and "Mirabelle" in again
    assert page.failures == []


def test_another_plan_goes_on_with_what_claude_said_and_made(browser, world):
    base, computer = world
    page = start(browser, base)
    first = answered(page, "Schreib eine Datei gruss.txt, in der nur steht: Moin aus Altona. Antworte in einem Satz.")
    page.evaluate(PICK, "plan:chatgpt")
    other = answered(page, "Please recall")
    picture(page, computer, "1-anderes-abo")
    claude(page)
    last = answered(page, "Was stand in der Datei, und wer hat zuletzt geantwortet?")
    picture(page, computer, "2-wieder-claude")
    note(computer, first=first, other=other, last=last)
    assert "gruss.txt" in other and "Altona" in last
    # It knows the answer in between and doesn't take it for something foreign.
    assert "GPT" in last and not re.search("nicht (bestätigen|prüfen)|kann ich nicht|nicht in", last), last
    assert len({turn["chat_id"] for turn in said(computer)}) == 1 and page.failures == []


# --- 5. Memory ----------------------------------------------------------------------------------

class Account:
    def __init__(self, base):
        self.client = httpx.Client(base_url=base, headers={"Authorization": f"Bearer token-{UID}"})

    def remembers(self):
        now = self.client.get("/api/my/memory").json()
        fields = {name: value for name, value in now["memory"].items() if name != "schema_version"}
        self.client.put("/api/my/memory", json={**fields, "enabled": True, "auto_memory": True, "expected_revision": now["revision"]}).raise_for_status()

    def texts(self):
        return [item["text"] for item in self.client.get("/api/my/memory").json()["items"]]


def test_what_claude_remembers_is_used_and_can_be_taken_back(browser, world):
    base, computer = world
    account = Account(base)
    account.remembers()
    page = start(browser, base)
    kept = answered(page, "Merk dir, dass ich kein Fleisch und keinen Fisch esse.")
    memory = page.locator("#agentAnswer .agent-memory-note")
    expect(memory.locator("li")).to_have_count(1, timeout=20_000)
    picture(page, computer, "1-gemerkt")
    note(computer, kept=kept, texts=account.texts(), shown=memory.inner_text())
    [text] = account.texts()

    new_chat(page)
    dinner = answered(page, "Schlag mir ein Abendessen für heute vor, mit drei Zutaten. Kurz.")
    picture(page, computer, "2-angewendet")
    new_chat(page)
    other = answered(page, "Wie viele Sekunden hat ein Tag?")
    note(computer, dinner=dinner, other=other)

    page.evaluate("id => window.openBookmark(id)", page.evaluate("() => [...document.querySelectorAll('#bookmarksContainer .bookmark')].at(-1).dataset.id"))
    expect(memory).to_be_visible(timeout=20_000)
    memory.get_by_role("button", name="Rückgängig machen").click()
    expect(memory.locator(".agent-memory-title")).to_have_text("Gedächtnisänderung rückgängig gemacht")
    assert account.texts() == []
    new_chat(page)
    after = answered(page, "Weißt du aus meinem Gedächtnis etwas über meine Ernährung? Antworte in einem Satz.")
    picture(page, computer, "3-zurueckgenommen")
    note(computer, after=after)
    assert re.search("fleisch|vegetar", text, re.I)
    assert not re.search(r"\b(Hähnchen|Hackfleisch|Lachs|Thunfisch|Speck|Schinken|Garnelen)\b", dinner, re.I), dinner
    assert not re.search("fleisch|vegetar", other, re.I), other
    assert page.failures == []


def test_a_chat_with_files_says_that_it_keeps_nothing(browser, world):
    base, computer = world
    account = Account(base)
    account.remembers()
    page = start(browser, base, level="folder")
    answer = answered(page, "Merk dir für alle künftigen Chats, dass ich kein Fleisch esse.")
    picture(page, computer, "1-mit-dateien")
    note(computer, answer=answer)
    assert account.texts() == [] and re.search("nicht[^.]*künftige", answer) and "consens" in answer, answer


def test_the_instructions_of_a_project_are_followed(browser, world):
    base, computer = world
    headers = {"Authorization": f"Bearer token-{UID}"}
    project = httpx.post(f"{base}/projects", headers=headers, json={"name": "Urlaub"}).json()["project"]["id"]
    httpx.put(f"{base}/projects/{project}/instructions", headers=headers, json={"instructions": "Alle Preise in Schweizer Franken. Wir reisen immer zu fünft."}).raise_for_status()
    page = start(browser, base)
    page.wait_for_function("id => App.chatProjects.known(id)", arg=project, timeout=20_000)
    page.evaluate("id => App.chatProjects.look(id)", project)
    row = page.locator(".chat-project")
    row.locator(".bookmark-menu-button").click()
    page.locator('.bookmark-menu-item[data-action="new"]').click()
    page.wait_for_timeout(800)
    claude(page)
    question = "Ein Zimmer kostet 40 Euro pro Person. Was zahlen wir zusammen ungefähr? Schätz den Kurs, such nicht. Eine Zeile."
    alone = answered(page, question)
    picture(page, computer, "1-ohne-ordner")
    # With files of the computer within reach the person sees the instructions first.
    page.evaluate("() => App.connectAccess.choose('all', null, App.connect.devices()[0].id)")
    row.locator(".bookmark-menu-button").click()
    page.locator('.bookmark-menu-item[data-action="new"]').click()
    page.wait_for_timeout(800)
    ask(page, question)
    dialog = page.locator("#appConfirmDialog[open]")
    expect(dialog).to_contain_text("Schweizer Franken")
    picture(page, computer, "2-mitschicken")
    dialog.get_by_role("button", name="Mitschicken").click()
    reaching = finished(page)
    picture(page, computer, "3-mit-dateien")
    note(computer, alone=alone, reaching=reaching)
    for answer in (alone, reaching):
        assert re.search("CHF|Franken", answer) and re.search("fünf|5", answer), answer
    assert page.failures == []


# --- 6. Files -------------------------------------------------------------------------------------

def paper(file):
    from reportlab.pdfgen import canvas
    sheet = canvas.Canvas(str(file))
    sheet.drawString(72, 760, "Mietvertrag Lagerraum")
    sheet.drawString(72, 730, "Die Kaution betraegt 1.234 Euro.")
    sheet.showPage()
    sheet.drawString(72, 760, "Kuendigungsfrist: 9 Wochen")
    sheet.save()
    return file


def test_attached_files_are_read_and_made_ones_can_be_opened(browser, world, tmp_path):
    base, computer = world
    page = start(browser, base)
    (tmp_path / "umsatz.csv").write_text("Monat;Umsatz\nJanuar;1200\nFebruar;800\nMärz;1000\n", encoding="utf-8")
    attach(page, drawing("GATE B42", tmp_path / "ticket.png"), paper(tmp_path / "vertrag.pdf"))
    picture(page, computer, "1-angehaengt")
    read = answered(page, "Welches Gate steht auf dem Bild, wie hoch ist die Kaution und wie lang ist die Kündigungsfrist?")
    note(computer, steps=said(computer)[-1].get("agent_activity"))
    attach(page, tmp_path / "umsatz.csv")
    read += " " + answered(page, "Wie hoch ist der Umsatz zusammen?")
    picture(page, computer, "2-gelesen")
    turn = said(computer)[-1]
    note(computer, read=read, steps=turn.get("agent_activity"), attachments=turn.get("attachments"))
    made = answered(page, "Mach daraus eine Datei umsatz-diagramm.svg mit einem einfachen Balkendiagramm und eine Datei summe.csv mit der Summe.")
    page.wait_for_timeout(1500)
    picture(page, computer, "3-erstellt")
    turn = said(computer)[-1]
    note(computer, made=made, files=turn.get("agent_files") or turn.get("files") or [name for name in turn if "file" in name], keys=sorted(turn))
    text = page.locator("#agentAnswer").inner_text()
    assert "B42" in read and "1.234" in read and "9" in read and re.search(r"3[.\s]?000", read), read
    assert "umsatz-diagramm" in text and "summe" in text, text
    assert page.failures == []


# --- 7. The language of the answer ------------------------------------------------------------------

GERMAN = re.compile(r"\b(der|die|das|ist|und|ein|eine|nicht|hier|liegt|liegen|steht|gibt|es|im|in|mit|Kilo|Datei|Dateien|Ordner)\b")
ENGLISH = re.compile(r"\b(the|is|are|and|this|here|there|folder|files|with|it|you|your|has|contains)\b", re.I)
SHORT = ["Was liegt in diesem Ordner?", "Worum geht es in dem Projekt?", "Welche Sorte hat am wenigsten Kilo?", "Fass README.md zusammen.", "Hallo, was kannst du hier?",
         "Wie viele Sorten gibt es?", "Schau dir bestand.csv an.", "Ist das ein Git-Repository?", "Schreib eine Zeile zu README.md dazu: Geöffnet ab 9 Uhr."]


def test_the_first_answer_in_a_folder_is_in_the_language_of_the_question(browser, world):
    base, computer = world
    page = start(browser, base, level="folder")
    for question in SHORT:
        new_chat(page)
        page.evaluate("() => { const id = App.connect.devices()[0].id; App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0], id); }")
        answered(page, question)
        turn = said(computer)[-1]
        between = [item["text"] for item in turn.get("agent_activity", []) if item.get("text")]
        words = turn["assistant_response"]
        note(computer, question=question, german=len(GERMAN.findall(words)), english=len(ENGLISH.findall(words)), answer=words, between=between)
    found = [json.loads(line) for line in (computer.out / "found.jsonl").read_text(encoding="utf-8").splitlines()][-len(SHORT):]
    assert [one["question"] for one in found if one["english"] > one["german"]] == []


# --- Sharing ------------------------------------------------------------------------------------------

def test_a_shared_answer_names_nothing_of_the_computer(browser, world, place):
    base, computer = world
    page = start(browser, base, level="folder")
    answer = answered(page, "Nenn mir den vollständigen Pfad von bestand.csv und die kleinste Sorte. Ein Satz.")
    page.locator("#agentAnswer .agent-share-pill, .agent-share-pill:visible").first.click()
    dialog = page.locator("#shareModal[open]")
    expect(dialog.locator(".plan-share-answer")).to_be_visible(timeout=20_000)
    page.wait_for_timeout(600)
    picture(page, computer, "1-teilen")
    shown = dialog.locator(".plan-share-answer").inner_text()
    dialog.locator("#shareConfirmBtn").click()
    expect(dialog.locator("#shareUrlInput")).to_have_value(re.compile("/s/"))
    link = dialog.locator("#shareUrlInput").input_value()
    text = page.evaluate("path => fetch(path).then(response => response.text())", "/s/" + link.split("/s/")[1])
    note(computer, answer=answer, shown=shown, link=link)
    for word in {Path.home().name, str(place), str(place.parent), "MacBook"}:
        assert word not in shown and word not in text, word
    assert "Mandheling" in text and page.failures == []
