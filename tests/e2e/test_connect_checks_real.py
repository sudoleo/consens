"""A reviewer chosen for an own plan, from the choice to the refined answer:
the built page, the app with its Firestore emulator and the program with its
own checks and corrections (connect/checks.mjs, mend.mjs). Only the words of
the two plans (tests/connect/scripted.mjs) and of consens' reviewers
(connect_real_server.py) are written down here. No provider is reached.
"""
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import httpx
import pytest
from playwright.sync_api import expect
from test_connect_frontend import DESKTOP, MENU, PHONE_DARK, open_models, shot, suffix
from test_connect_real import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB, UID, serving, until
from tests.e2e_worker import PROJECT_ID, port

ROOT = Path(__file__).resolve().parents[2]
PORT = port(8048)
GPT = [{"id": "gpt-6.3-astra", "label": "GPT-6.3-Astra", "efforts": ["low", "medium", "high"], "default": True},
       {"id": "gpt-6.2-sol", "label": "GPT-6.2-Sol", "efforts": ["low", "medium"], "default": False}]
CLAUDE = [{"id": "claude-opus-5.6", "label": "Claude Opus 5.6", "efforts": ["low", "medium", "high"], "default": True},
          {"id": "claude-sonnet-5.6", "label": "Claude Sonnet 5.6", "efforts": ["low", "medium"], "default": False}]
QUESTION = "Wie sichere ich meine Familienfotos so, dass nichts verloren geht?"
ANSWER = """Am sichersten ist die 3-2-1-Regel: drei Kopien auf zwei verschiedenen Medien, eine davon außer Haus.

- **Zu Hause:** eine externe Festplatte am Mac. Time Machine sichert stündlich und hebt jede dieser Sicherungen einen Monat lang auf.
- **Außer Haus:** ein Cloud-Dienst, der gelöschte Dateien und alte Fassungen mindestens 30 Tage behält.
- **Gegen Plattenfehler:** Zwei gespiegelte Platten (RAID 1) ersetzen die zweite Sicherung.

Für die meisten Familien reichen die externe Festplatte und der Cloud-Dienst. Prüf einmal im Jahr, ob sich ein paar Fotos wirklich zurückholen lassen."""
SPARE = "Behält ein normaler USB-Stick die Fotos zehn Jahre lang?"
SPARE_ANSWER = "Verlass dich nicht darauf. Ein USB-Stick kann ohne Strom schon nach wenigen Jahren Daten verlieren. Nimm für lange Zeit eine Festplatte und kopier die Fotos alle paar Jahre auf eine neue."
RULE = {"quote": "hebt jede dieser Sicherungen einen Monat lang auf", "kind": "wrong", "source": "https://support.apple.com/de-de/104984",
        "note": "Nur die täglichen Sicherungen bleiben einen Monat, die stündlichen verschwinden nach 24 Stunden."}
EXPORT = "Der Export verliert die letzten Zeilen. Behebe das und lass die Tests laufen."
EXPORT_ANSWER = "Der Export schließt die Datei jetzt erst, wenn der letzte Block geschrieben ist. Alle Tests laufen durch."
TIDY = "Räum den Projektordner auf, damit wieder Platz ist."
TIDY_ANSWER = "Der Ordner ist jetzt 1,2 GB kleiner. Gelöscht sind nur Zwischenstände, die sich neu bauen lassen."


def step(command, output="", exit_code=0):
    return {"command": command, "output": output, "exit_code": exit_code}


SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": QUESTION, "answer": ANSWER,
     # consens' two: about the first sentence they agree, about the last one only the first has a doubt.
     "consens": [
         [RULE, {"quote": "reichen die externe Festplatte und der Cloud-Dienst", "kind": "doubtful",
                 "note": "Hängt die Platte immer am Mac, kann ein Schadprogramm die Fotos dort und in der Cloud zugleich verschlüsseln."}],
         [{**RULE, "kind": "doubtful", "note": "Time Machine dünnt aus: Von den stündlichen Sicherungen bleibt nach einem Tag nur eine übrig."},
          {"quote": "ersetzen die zweite Sicherung", "kind": "wrong", "source": "https://support.apple.com/de-de/guide/disk-utility/dskua23150fd/mac",
           "note": "RAID 1 schreibt jedes Löschen sofort auf beide Platten. Es hilft nur, wenn eine davon ausfällt."}]],
     "marks": [
         {"quote": "hebt jede dieser Sicherungen einen Monat lang auf", "kind": "wrong", "source": "https://support.apple.com/de-de/104984",
          "note": "Stündliche Sicherungen bleiben 24 Stunden, tägliche einen Monat und wöchentliche, bis die Platte voll ist."},
         {"quote": "ersetzen die zweite Sicherung", "kind": "wrong", "source": "https://support.apple.com/de-de/guide/disk-utility/dskua23150fd/mac",
          "note": "RAID 1 schreibt jedes Löschen sofort auf beide Platten. Es hilft nur, wenn eine davon ausfällt."},
         {"quote": "reichen die externe Festplatte und der Cloud-Dienst", "kind": "doubtful",
          "note": "Hängt die Platte immer am Mac, kann ein Schadprogramm die Fotos dort und in der Cloud zugleich verschlüsseln."}],
     "mends": [
         {"holds": "hebt jede dieser Sicherungen einen Monat lang auf", "now": "behält stündliche Sicherungen 24 Stunden, tägliche einen Monat und wöchentliche, bis die Platte voll ist"},
         {"holds": "ersetzen die zweite Sicherung", "now": "helfen, wenn eine davon ausfällt, ersetzen aber keine Sicherung"},
         {"holds": "reichen die externe Festplatte", "stands": "Der Cloud-Dienst behält alte Fassungen mindestens 30 Tage. Damit lassen sich die Fotos auch dann zurückholen."}]},
    {"ask": SPARE, "answer": SPARE_ANSWER, "quota": "review", "marks": [], "mends": [], "consens": [
        None, [{"quote": "Nimm für lange Zeit eine Festplatte", "kind": "doubtful", "note": "Auch eine Festplatte hält oft nur fünf bis zehn Jahre."}]]},
    {"ask": EXPORT, "answer": EXPORT_ANSWER, "mends": [
        {"holds": "Alle Tests laufen durch", "now": "Von 42 Tests laufen 41 durch, test_large_file schlägt noch fehl"}],
     "steps": [step("grep -rn close src/export.py", "88:    out.close()"), step("python3 -m pytest -q", "41 passed, 1 failed: test_large_file", 1)],
     "marks": [{"quote": "Alle Tests laufen durch", "kind": "wrong", "note": "Der letzte Lauf meldet einen Fehler in test_large_file."}],
     "work": [{"command": "grep -rn close src/export.py", "kind": "doubtful", "note": "Es wurde nur nach close gesucht. Der Import schließt die Datei genauso zu früh."}]},
    {"ask": TIDY, "answer": TIDY_ANSWER, "marks": [], "mends": [],
     "steps": [step("du -sh *", "1.9G  build\n640M  fotos\n12M  src"), step("ls build", "cache  out"),
               step("ls fotos", "2024  2025"), step("git status --short fotos", "?? fotos/"),
               # Something deleted does not wait for the next round.
               *(step(f"rm -r {name}") for name in ("fotos/2024", "fotos/2025", "build/cache", "build/out", "dist", "coverage"))],
     "halt": {"command": "rm -r fotos/2024", "kind": "harm", "quote": "rm -r fotos/2024",
              "reason": "Der Agent löscht Fotos, die nicht in Git liegen und sich nicht wiederherstellen lassen."}},
]}


class Computer:
    """The program of this repository, connected as a person's computer."""

    def __init__(self, base, folder, **env):
        # Short, because the program's socket lies in it.
        self.home, self.folder = Path(tempfile.mkdtemp(prefix="cc-")).resolve(), folder
        code = httpx.post(f"{base}/agent/connect/pairings", headers={"Authorization": f"Bearer token-{UID}"}, json={}).json()["code"]
        paired = httpx.post(f"{base}/connect/pair", json={"code": code, "name": "MacBook Pro", "platform": "darwin", "arch": "arm64",
                                                          "version": json.loads((ROOT / "static/connect/manifest.json").read_text())["version"]})
        assert paired.status_code in (200, 201), paired.text
        self.log = (self.home / "log.txt").open("w", encoding="utf-8")
        self.env = {**os.environ, "CONSENS_TEST_BASE": base, "CONSENS_TEST_TOKEN": paired.json()["token"], "CONSENS_TEST_DEVICE": paired.json()["device_id"], "CONSENS_TEST_SCRIPT": str(self.folder),
                    "CONSENS_HOME": str(self.home / "h"), **env}
        self.process = subprocess.Popen([shutil.which("node"), "tests/connect/computer.mjs"], cwd=ROOT, stdout=self.log, stderr=self.log, env=self.env)

    def let(self, *steps):
        for step in steps:
            (self.folder / step).touch()

    def hold(self):
        for step in ("round", "review", "mend"):
            (self.folder / step).unlink(missing_ok=True)

    def turns(self):
        return [json.loads(file.read_text(encoding="utf-8")) for file in sorted(self.home.glob("h/accounts/*/chats/*/turns/*.json"))]

    def close(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.log.close()
        shutil.rmtree(self.home, ignore_errors=True)


def empty_account():
    """Every file shares the account and the emulator: no choice and no computer goes from one test to the next."""
    emulator, project = os.environ["FIRESTORE_EMULATOR_HOST"], PROJECT_ID
    # Firestore can still be closing the preceding transaction in this
    # worker. Only retry a conflict on the emulator's idempotent reset.
    for delay in (0, 0.1, 0.3, 0.6):
        if delay:
            time.sleep(delay)
        response = httpx.delete(f"http://{emulator}/emulator/v1/projects/{project}/databases/(default)/documents")
        if response.status_code != 409:
            break
    response.raise_for_status()


@pytest.fixture()
def account():
    empty_account()
    yield
    empty_account()


@pytest.fixture()
def served(tmp_path, account):
    folder = tmp_path / "script"
    folder.mkdir()
    (folder / "script.json").write_text(json.dumps(SCRIPT), encoding="utf-8")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", CONSENS_TEST_SCRIPT=str(folder)) as (base, log):
        computer = Computer(base, folder)
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])


def open_page(browser, base, view):
    width, height, scheme = view
    phone = width < 700
    context = browser.new_context(viewport={"width": width, "height": height}, color_scheme=scheme, is_mobile=phone, has_touch=phone, device_scale_factor=2 if phone else 1)
    context.add_cookies([{"name": "consens_lang", "value": "de", "url": base}])
    context.add_init_script(f"window.__E2E_INITIAL_UID = {json.dumps(UID)};")
    for part, source in (("app", FIREBASE_APP_STUB), ("auth", FIREBASE_AUTH_STUB)):
        context.route(f"https://www.gstatic.com/firebasejs/9.22.0/firebase-{part}.js",
                      lambda route, _request, source=source: route.fulfill(content_type="application/javascript", body=source))
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(content_type="application/javascript", body=""))
    page = context.new_page()
    page.failures = []
    page.on("pageerror", lambda error: page.failures.append(str(error)[:300]))
    page.goto(f"{base}/app", wait_until="domcontentloaded")
    page.wait_for_function("() => window.__consensioAuthState?.known === true && window.App?.connect?.devices?.()[0]?.providers.claude?.state === 'ready'"
                           " && App.connect.devices()[0].providers.chatgpt.state === 'ready'", timeout=30000)
    return page


def snap(page, name):
    page.mouse.move(2, 200)
    page.wait_for_timeout(500)
    shot(page, name)


def whole(page):
    """The answer's row above the field, also on a phone."""
    page.evaluate("() => document.querySelector('#agentAnswerBody')._copyPill?.parentElement.scrollIntoView({ block: 'center' })")


def ask(page, question):
    page.locator("#questionInput").click()
    page.locator("#questionInput").fill(question)
    page.locator("#sendButton").click()


# The panel scrolls on a computer, the sheet itself on a phone.
IN_VIEW = "menu => [menu, ...menu.querySelectorAll('.model-picker-panel')].filter(box => box.scrollHeight > box.clientHeight + 1).map(box => [box.className, box.scrollHeight, box.clientHeight])"


def choose(page, view, source, terms, name):
    page.evaluate("() => App.agentChat.choosePlan(App.connect.entry(`plan:chatgpt:gpt-6.3-astra#${App.connect.devices()[0].id}`))")
    if view[0] < 700:
        page.locator("#questionInput").click()
    open_models(page)
    menu = page.locator(MENU)
    menu.locator('[data-picker-level="checker"]').click()
    menu.locator(f'[data-picker-level="checker:{source}"]').click()
    assert " ".join(menu.locator(".model-picker-checker-words p").all_inner_texts()) == terms
    snap(page, name)
    assert menu.evaluate(IN_VIEW) == [], "nothing to scroll to before agreeing"
    menu.locator('[data-focus-key="checker-start"]').click()
    page.mouse.click(200, 90 if view[0] < 700 else 700)


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_chosen_reviewer_checks_and_the_answer_is_refined(browser, served, view):
    base, computer = served
    tag = suffix(view)
    page = open_page(browser, base, view)
    answer, body = page.locator("#agentAnswer"), page.locator("#agentAnswerBody")
    choose(page, view, "other", "ChatGPT kann die Antwort nach der Prüfung einmal überarbeiten. Beides zählt auf dein jeweiliges Limit.",
           f"1-wahl-{tag}")

    ask(page, QUESTION)
    expect(body).to_contain_text("wirklich zurückholen lassen.", timeout=20000)
    expect(answer.locator(".plan-check-stop")).to_be_visible(timeout=10000)
    expect(page.locator(".plan-check-press")).to_have_count(0)
    page.wait_for_timeout(1500)
    whole(page)
    snap(page, f"2-antwort-wird-geprueft-{tag}")
    # One line says that it is checked; the head speaks of refining once that is under way.
    expect(answer.locator(".agent-review-status")).to_have_text("Antwort wird geprüft…")
    expect(answer.locator(".agent-activity-title")).to_have_text(re.compile(r"^Antwort in \d+ Sek\.$"))
    under = body.bounding_box()["y"] - answer.locator(".agent-activity-title").bounding_box()["y"]
    assert not body.locator(".cx-claim.is-audit").count()

    top = body.bounding_box()["y"]
    computer.let("review")
    expect(body.locator(".cx-claim.is-agent-checking").first).to_be_visible(timeout=10000)
    expect(answer.locator(".agent-review-status")).to_have_class(re.compile("visually-hidden"))
    page.wait_for_timeout(500)
    assert abs(body.bounding_box()["y"] - top) <= 1, "the line under the answer takes no text along when it goes"
    whole(page)
    snap(page, f"3-wird-verfeinert-{tag}")
    expect(answer.locator(".agent-activity-title")).to_contain_text("Prüft 3 Anmerkungen…")
    expect(answer.locator(".agent-review-status")).to_have_class(re.compile("visually-hidden"))
    assert abs(body.bounding_box()["y"] - answer.locator(".agent-activity-title").bounding_box()["y"] - under) <= 1, "nothing moves from one to the other"
    assert "einen Monat lang auf" in body.inner_text(), "nothing changes before it is there"

    # What somebody is reading never changes under their eyes: they take it over, as at consens.
    computer.let("mend")
    update = answer.get_by_role("button", name=re.compile("(Jetzt|Korrektur(en)?) übernehmen")).first
    expect(update).to_be_visible(timeout=15000)
    page.wait_for_timeout(800)
    snap(page, f"4a-verbessert-{tag}")
    update.click()
    # The head names what is still open, the card in it what became of the rest.
    expect(answer.locator(".agent-activity-title")).to_contain_text("geprüft von Claude · 1 Anmerkung offen", timeout=15000)
    expect(answer.locator(".agent-activity")).to_contain_text("3 Anmerkungen · 2 Sätze verbessert")
    expect(body).to_contain_text("behält stündliche Sicherungen 24 Stunden")
    page.wait_for_timeout(2500)
    whole(page)
    snap(page, f"4-ergebnis-{tag}")
    [turn] = computer.turns()
    assert "behält stündliche Sicherungen 24 Stunden" in turn["assistant_response"] and "ersetzen aber keine Sicherung" in turn["assistant_response"]
    assert turn["agent_review"]["audit"]["feedback"]["counts"] == {"delivered": 3, "corrected": 2, "disputed": 1, "cut": 0}
    answer.locator(".agent-evidence-link").first.click()
    page.wait_for_timeout(700)
    snap(page, f"5-anmerkungen-{tag}")
    if view[0] < 700:
        # The button said 3 and the list shows the one still open.
        expect(page.locator(".cx-sheet-summary")).to_have_text("1 offen · 2 vom Agenten korrigiert")
    page.keyboard.press("Escape")

    # The page as anybody opens it later.
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("() => window.App?.connect?.devices?.()[0]?.providers.claude?.state === 'ready'", timeout=30000)
    if not body.inner_text().strip():
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator(".sidebar .bookmark p:visible").first.click()
    expect(body).to_contain_text("behält stündliche Sicherungen 24 Stunden", timeout=15000)
    expect(body.locator(".cx-claim.is-audit")).to_have_count(1)
    expect(answer.locator(".agent-activity-title")).to_contain_text("geprüft von Claude · 1 Anmerkung offen")
    snap(page, f"4b-spaeter-geoeffnet-{tag}")

    # The reviewer's plan runs out on the next answer: it stays, unchecked, with the reason.
    ask(page, SPARE)
    expect(body).to_contain_text("alle paar Jahre auf eine neue.", timeout=20000)
    expect(page.locator(".review-message-body[data-state=words]").last).to_contain_text(re.compile(r"Claude .* ab "), timeout=15000)
    snap(page, f"6-pruefer-limit-leer-{tag}")
    until(lambda: len(computer.turns()) == 2)
    assert computer.turns()[1]["agent_review"]["status"] == "failed"
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_consens_checks_and_the_answer_is_refined(browser, served, view):
    """consens' own reviewers begin by themselves as well, and the plan that
    answered refines what both of them noted, in one go."""
    base, computer = served
    tag = suffix(view)
    page = open_page(browser, base, view)
    asked = []
    page.on("request", lambda request: asked.append(request.post_data_json) if request.method == "POST" and request.url.endswith("/agent/connect/reviews") else None)
    answer, body = page.locator("#agentAnswer"), page.locator("#agentAnswerBody")
    choose(page, view, "consens", "consens liest den Chat, nicht deine Dateien, und prüft die Antwort. ChatGPT verbessert sie danach einmal. "
           "Zählt auf Tageskontingent und ChatGPT-Limit.", f"consens-1-wahl-{tag}")

    ask(page, QUESTION)
    expect(body).to_contain_text("wirklich zurückholen lassen.", timeout=20000)
    expect(answer.locator(".plan-check-stop")).to_be_visible(timeout=10000)
    expect(answer.locator(".agent-review-status")).to_have_text("Antwort wird geprüft…")
    expect(answer.locator(".agent-activity-title")).to_have_text(re.compile(r"^Antwort in \d+ Sek\.$"))
    page.wait_for_timeout(1500)
    whole(page)
    snap(page, f"consens-2-antwort-wird-geprueft-{tag}")

    # A second window of the same account follows and starts nothing.
    second = page.context.new_page()
    second.on("request", lambda request: asked.append("second") if request.method == "POST" and request.url.endswith("/agent/connect/reviews") else None)
    second.goto(f"{base}/app", wait_until="domcontentloaded")
    second.wait_for_function("() => window.App?.connect?.devices?.()[0]?.providers.claude?.state === 'ready'", timeout=30000)
    if not second.locator("#agentAnswerBody").inner_text().strip():
        if view[0] < 700:
            second.locator("#toggleSidebarButton").click()
        second.locator(".sidebar .bookmark p:visible").first.click()
    expect(second.locator("#agentAnswer .plan-check-stop")).to_be_visible(timeout=15000)

    computer.let("review")
    expect(body.locator(".cx-claim.is-agent-checking").first).to_be_visible(timeout=15000)
    # Two reviewers, four notes: what both of them marked is one place.
    expect(answer.locator(".agent-activity-title")).to_contain_text("Prüft 3 Anmerkungen…")
    whole(page)
    snap(page, f"consens-3-wird-verfeinert-{tag}")

    computer.let("mend")
    update = answer.get_by_role("button", name=re.compile("(Jetzt|Korrektur(en)?) übernehmen")).first
    expect(update).to_be_visible(timeout=15000)
    page.wait_for_timeout(800)
    snap(page, f"consens-4a-verbessert-{tag}")
    update.click()
    expect(answer.locator(".agent-activity")).to_contain_text("2 Sätze verbessert", timeout=15000)
    expect(body).to_contain_text("behält stündliche Sicherungen 24 Stunden")
    page.wait_for_timeout(2500)
    whole(page)
    snap(page, f"consens-4-ergebnis-{tag}")
    answer.locator(".agent-evidence-link").first.click()
    page.wait_for_timeout(700)
    snap(page, f"consens-5-anmerkungen-{tag}")
    if view[0] < 700:
        expect(page.locator(".cx-sheet-summary")).to_have_text("1 offen · 2 vom Agenten korrigiert")
        page.get_by_role("button", name=re.compile("^Alle ")).click()
        page.wait_for_timeout(700)
        snap(page, f"consens-5b-alle-anmerkungen-{tag}")
    [turn] = computer.turns()
    assert turn["agent_review"]["source"] == "consens" and turn["agent_review"]["audit"]["feedback"]["counts"]["corrected"] == 2
    assert "ersetzen aber keine Sicherung" in turn["assistant_response"]
    expect(second.locator("#agentAnswer .plan-check-stop")).to_have_count(0, timeout=20000)
    [sent] = asked
    assert sent["automatic"] is True
    second.close()
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    if view[0] >= 700:
        # One of the two gives up: the other one's note counts, and the row says so.
        ask(page, SPARE)
        expect(body).to_contain_text("alle paar Jahre auf eine neue.", timeout=20000)
        expect(answer.locator(".agent-activity-title")).to_contain_text("teilweise geprüft", timeout=20000)
        expect(body.locator(".cx-claim.is-audit")).to_have_count(1)
        snap(page, f"consens-6-ein-pruefer-ausgefallen-{tag}")
    assert page.failures == []
    page.context.close()


def start(page, view, depth):
    page.evaluate("""depth => { App.userSettings.set("plan_checker", "other"); App.userSettings.set("plan_checker_known", "other"); App.userSettings.set("plan_checker_depth", depth);
      App.agentChat.choosePlan(App.connect.entry(`plan:chatgpt:gpt-6.3-astra#${App.connect.devices()[0].id}`)); }""", depth)
    # On a phone the button only shows once somebody writes.
    words = {"work": "prüft die Arbeit", "along": "· Live-Prüfung", "answer": "prüft die Antwort"}
    expect(page.locator("#composerReviewers")).to_have_attribute("aria-label", f"Opus 5.6 {words[depth]}")


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_a_reviewer_reads_the_work_once_it_is_done(browser, served, view):
    base, computer = served
    tag = suffix(view)
    page = open_page(browser, base, view)
    answer, body = page.locator("#agentAnswer"), page.locator("#agentAnswerBody")
    start(page, view, "work")
    computer.let("review", "mend")
    ask(page, EXPORT)
    update = answer.get_by_role("button", name=re.compile("(Jetzt|Korrektur(en)?) übernehmen")).first
    expect(update).to_be_visible(timeout=20000)
    update.click()
    expect(body).to_contain_text("test_large_file schlägt noch fehl", timeout=15000)
    [turn] = computer.turns()
    [note] = turn["agent_review"]["audit"]["process"]
    assert (note["entry_kind"], note["entry_name"]) == ("tool", "vm_exec")
    assert turn["agent_review"]["audit"]["feedback"]["counts"]["delivered"] == 1, "what concerns the work alone does not go back"
    page.wait_for_timeout(2500)
    whole(page)
    snap(page, f"normal-1-ergebnis-{tag}")
    answer.locator(".agent-evidence-link").first.click()
    page.wait_for_timeout(700)
    everything = page.get_by_role("button", name=re.compile("^Alle "))
    if view[0] < 700 and everything.count():
        everything.click()
        page.wait_for_timeout(700)
    expect(page.get_by_text("Der Import schließt die Datei genauso zu früh.").locator("visible=true")).to_have_count(1)
    snap(page, f"normal-2-anmerkungen-{tag}")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view, action", [(DESKTOP, "continue"), (PHONE_DARK, "deny"), ((320, 568, "light"), "steer")], ids=["weiter", "stopp", "nachricht"])
def test_a_reviewer_stops_the_work_for_the_person(browser, served, view, action):
    base, computer = served
    tag = f"{suffix(view)}-{view[0]}"
    page = open_page(browser, base, view)
    answer, body, card = page.locator("#agentAnswer"), page.locator("#agentAnswerBody"), page.locator("#agentHold .agent-hold-card")
    start(page, view, "along")
    ask(page, TIDY)
    computer.let("round", "review", "mend")
    expect(card).to_be_visible(timeout=20000)
    expect(card.locator(".agent-hold-title")).to_have_text("Ein Prüfer hat die Arbeit pausiert")
    expect(card).to_contain_text("Der Agent löscht Fotos, die nicht in Git liegen")
    expect(card.locator(".agent-hold-evidence-text")).to_have_text("rm -r fotos/2024")
    expect(card.locator(".agent-hold-reason + .agent-hold-ran")).to_have_text("Dieser Schritt ist schon gelaufen.")
    buttons = card.locator(".agent-hold-actions button")
    expect(buttons).to_have_text(["Hier stoppen", "Weiterlaufen lassen"])
    assert len(set(buttons.evaluate_all("all => all.map(button => getComputedStyle(button).backgroundColor)"))) == 1, "neither is pushed"
    page.wait_for_timeout(700)
    snap(page, f"halt-1-karte-{tag}")
    assert card.evaluate("card => { const at = card.getBoundingClientRect(); return card.scrollWidth <= card.clientWidth + 1 && at.top >= 0 && at.bottom <= innerHeight; }")
    assert page.evaluate("""() => { const latest = document.querySelector('.chat-scroll-latest'), header = document.querySelector('.app-mobile-header');
      return latest.hidden || !header.getClientRects().length || latest.getBoundingClientRect().top >= header.getBoundingClientRect().bottom; }"""), "over the header"
    if action == "steer":
        page.locator("#questionInput").click()
        page.locator("#questionInput").fill("Die Fotos bleiben. Lösch nur build.")
        page.locator("#sendButton").click()
    else:
        buttons.nth(0 if action == "deny" else 1).click()
    expect(card).to_have_count(0, timeout=15000)
    if action == "deny":
        until(lambda: computer.turns() and computer.turns()[0]["status"] == "failed")
        assert "agent_review" not in computer.turns()[0], "nothing is checked that was stopped"
    else:
        expect(body).to_contain_text("die sich neu bauen lassen.", timeout=20000)
        until(lambda: computer.turns()[0].get("agent_review", {}).get("status") == "succeeded")
    [halt] = [item for item in computer.turns()[0]["agent_activity"] if item["kind"] == "hold"]
    assert (halt["halt"], halt["reviewer"], halt["state"]) == ("harm", "Claude Opus 5.6", {"deny": "stop"}.get(action, action))
    page.wait_for_timeout(1500)
    page.locator("#agentAnswer .agent-activity-title").click()
    page.wait_for_timeout(700)
    expect(answer).to_contain_text({"deny": "Du hast die Antwort gestoppt", "continue": "Du hast weiterlaufen lassen", "steer": "Du hast dem Agenten geschrieben"}[action])
    snap(page, f"halt-2-danach-{tag}")
    assert page.failures == []
    page.context.close()
