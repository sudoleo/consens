"""The user's cloud computer as a helper of a plan chat, the whole way and for real
(docs/connect.md, „Der Cloud-Rechner als Helfer"): the built page, the app with its
Firestore emulator, the program of this repository, a real computer at the provider and
consens' real agent on it. Only the plan's own AI is written down here (scripted.mjs).
It costs a few cents and is only started by hand (docs/testing.md):

    CONNECT_CLOUD_REAL=dry   nothing real, to try the way itself
    CONNECT_CLOUD_REAL=real  with the two keys in the file CONNECT_CLOUD_KEYS, or the
                             provider's token alone in the file CONNECT_CLOUD_TOKEN
    CONNECT_CLOUD_OUT        where result.json and the pictures go

The computer is named consens-test-…, works 14 minutes at most and is deleted at the end,
however that comes about.
"""
import json
import os
import re
import secrets
import signal
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import httpx
import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, Computer, ask, empty_account, open_page
from test_connect_frontend import DESKTOP
from test_connect_real import Line, serving, until
from tests.e2e.cloud_keys import key
from tests.e2e_worker import port

KIND = os.environ.get("CONNECT_CLOUD_REAL", "")
pytestmark = [
    pytest.mark.skipif(KIND not in ("real", "dry"), reason="costs money and a computer at the provider: only with CONNECT_CLOUD_REAL"),
    pytest.mark.skipif(bool(os.environ.get("CI")), reason="never in the CI"),
]
REAL = KIND == "real"
PORT, LINE_PORT = port(8066), port(8067)
API = "https://api.sprites.dev/v1/sprites/"
LONGEST = 14 * 60
FIRST = "@Cloud Öffne example.com, mach ein Bildschirmfoto davon und gib es mir als Datei."
SECOND = "Ich will auf dem Cloud-Rechner selbst eine Seite aussuchen. Lies mir danach vor, welche es ist."
THIRD = "Lass ihn jetzt fünf Minuten lang zählen."
SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": FIRST, "answer": "Hier ist das Bildschirmfoto von example.com. Die Seite trägt die Überschrift „Example Domain“.", "marks": [], "mends": [], "uses": [["use_cloud_computer", {
        "title": "Bildschirmfoto von example.com",
        "task": "Öffne https://example.com im Browser, mach ein Bildschirmfoto der Seite und gib es als PNG-Datei zurück. Nenn mir die Überschrift der Seite."}]]},
    {"ask": SECOND, "answer": "Du hast example.org geöffnet.", "marks": [], "mends": [], "uses": [["use_cloud_computer", {
        "title": "Eine Seite nach deiner Wahl",
        "task": "Öffne https://example.com im Browser. Bitte den Nutzer dann, den Browser zu übernehmen und dort selbst eine andere Adresse zu öffnen. "
                "Hat er ihn zurückgegeben, sag mir die genaue Adresse, die jetzt offen ist."}]]},
    {"ask": THIRD, "answer": "Fertig gezählt.", "marks": [], "mends": [], "uses": [["use_cloud_computer", {
        "title": "Fünf Minuten zählen", "task": "Führe in der Kommandozeile genau diesen Befehl aus und warte, bis er fertig ist: for i in $(seq 60); do echo $i; sleep 5; done"}]]},
]}
# How long until the screen shows more than an empty area, counted from the click on the row.
SEEN = """() => { const row = document.querySelector('#helperBar .helper-row'); window.__clicked = 0; window.__pictured = 0;
  row.addEventListener('click', () => { window.__clicked = performance.now(); }, { capture: true, once: true });
  const look = () => {
    const canvas = document.querySelector('.workspace-view-screen canvas');
    if (window.__clicked && canvas?.width > 300 && canvas.offsetWidth) {
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      const colours = new Set();
      for (let at = 0; at < data.length && colours.size < 4; at += 4 * 101) colours.add(data[at] << 16 | data[at + 1] << 8 | data[at + 2]);
      if (colours.size > 3) { window.__pictured = performance.now(); return; }
    }
    setTimeout(() => requestAnimationFrame(look), 30);
  };
  look(); }"""


def rows_open(page):
    """The one helper's row over the field. The line stays as it was left, in the next chat as well."""
    line = page.locator("#helperBar .helper-bar-line")
    expect(line).to_be_visible(timeout=60000)
    if line.get_attribute("aria-expanded") != "true":
        line.click()
    row = page.locator("#helperBar .helper-row")
    expect(row).to_have_count(1)
    page.locator("#helperBar:not(.is-moving)").wait_for()
    expect(row).to_be_visible()
    return row


@contextmanager
def computer_of_its_own(out):
    """A name nobody has yet, and nothing of that name afterwards."""
    name = f"consens-test-{secrets.token_hex(6)}"
    (out / "name.txt").write_text(name, encoding="utf-8")
    if not REAL:
        yield name
        return
    key("OPENROUTER_API_KEY")
    signed = {"Authorization": f"Bearer {key('SPRITES_TOKEN')}"}
    assert httpx.get(API + name, headers=signed, timeout=30).status_code == 404
    try:
        yield name
    finally:
        for _ in range(5):
            try:
                httpx.delete(API + name, headers=signed, timeout=60)
                gone = httpx.get(API + name, headers=signed, timeout=30).status_code
            except httpx.HTTPError:
                gone = 0
            if gone == 404:
                break
            time.sleep(3)
        (out / "gone.txt").write_text(f"{name} {gone}", encoding="utf-8")
        assert gone == 404, f"{name} is still there"


def test_a_real_cloud_computer_works_for_a_plan_chat(browser, tmp_path, monkeypatch):
    # A worktree inside the main folder reads that folder's .env; the server refuses to start with any of these.
    for name in list(os.environ):
        if name in ("AGENT_FILES_BUCKET", "RENDER_SERVICE_NAME") or name.startswith(("TELEGRAM_", "SMTP_")):
            monkeypatch.delenv(name)
    out = Path(os.environ.get("CONNECT_CLOUD_OUT") or tmp_path / "out")
    script, files = tmp_path / "script", tmp_path / "files"
    for folder in (out, script, files):
        folder.mkdir(parents=True, exist_ok=True)
    (script / "script.json").write_text(json.dumps(SCRIPT), encoding="utf-8")
    result = {"kind": KIND, "done": []}
    empty_account()
    base = f"http://127.0.0.1:{PORT}"

    def look(what="state"):
        return httpx.get(f"{base}/cloud-test/{what}", timeout=60).json()

    def used():
        file = script / "used"
        return [json.loads(line) for line in file.read_text(encoding="utf-8").splitlines()] if file.exists() else []

    def went(step, **more):
        result["done"].append(step)
        result.update(more)
        (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")

    def shot(page, name):
        page.wait_for_timeout(300)
        page.screenshot(path=str(out / f"echt-{name}.png"))

    def picture(page):
        page.wait_for_function("() => window.__pictured", timeout=240000)
        return round(page.evaluate("() => window.__pictured - window.__clicked"))

    with computer_of_its_own(out) as name, serving(tmp_path, port=PORT, app="connect_cloud_server", CONNECT_CHATGPT="all", CONNECT_CLOUD="all", CONNECT_CLOUD_NAME=name,
                                                   AGENT_FILES_LOCAL_DIR=str(files), AGENT_VM_ACCESS="all") as (_, log):
        before = look()
        assert before["name"] == name and before["project"].startswith("demo-") and before["hindered"] == ""
        line = Line(LINE_PORT, PORT)
        computer = Computer(f"http://127.0.0.1:{LINE_PORT}", script)
        # The computer at the provider never works longer than this, whatever hangs here.
        late = threading.Timer(LONGEST, os.kill, (os.getpid(), signal.SIGINT))
        late.start()
        page = None
        try:
            page = open_page(browser, base, DESKTOP)
            page.wait_for_function("() => document.body.classList.contains('viewer-has-workspace')")
            page.evaluate("""() => { const select = document.querySelector('#agentModelDropdown');
              select.value = [...select.options].find(option => !option.disabled && option.value.startsWith('plan:claude')).value;
              select.dispatchEvent(new Event('change', { bubbles: true })); }""")

            # 1. Named with @Cloud: a picture of a page, as a file.
            asked = time.time()
            ask(page, FIRST)
            expect(page.locator("#helperBar .helper-bar-words")).to_be_visible(timeout=30000)
            until(lambda: look()["held"] or not REAL, 60)
            page.wait_for_timeout(3000)
            expect(page.locator(".workspace-view")).to_have_count(0)
            expect(page.locator("#agentHold .agent-hold-card")).to_have_count(0)
            row = rows_open(page)
            shot(page, "1-leiste")
            if REAL:
                page.evaluate(SEEN)
                row.click()
                page.wait_for_timeout(1500)
                shot(page, "2-startet")
                went("clicked while it starts", first_picture_ms=picture(page))
                shot(page, "3-bildschirm")
            [told] = until(used, 420)
            assert not told["failed"], told["text"]
            went("first order", first_order_s=round(told["at"] / 1000 - asked, 1), first_text=told["text"])
            expect(page.locator("#agentAnswerBody")).to_contain_text("Hier ist das Bildschirmfoto", timeout=20000)
            if REAL:
                shot(page, "4-fertig-mit-bildschirm")
                page.locator(".workspace-view").get_by_role("button", name="Arbeitsplatz schließen").click()
            image = page.locator("#agentAnswer .agent-vm-picture img").first
            image.scroll_into_view_if_needed()
            page.wait_for_function("() => [...document.querySelectorAll('#agentAnswer .agent-vm-picture img')].some(image => image.complete && image.naturalWidth)", timeout=20000)
            shot(page, "5-ergebnis")
            # It is a file of the chat, not work done in its folder.
            expect(page.locator("#agentAnswer").get_by_text(re.compile("Datei(en)? geändert"))).to_have_count(0)
            # The program has the file, and the AI of the chat is told a place where it can open it.
            brought = [file for file in computer.home.rglob("*") if file.is_file() and file.read_bytes()[:4] == b"\x89PNG"]
            at = re.search(r"Files it brought[^\n]*?: (.+?)(?: \(at (.+?)\))[,.]", told["text"])
            assert brought and at, told["text"]
            assert any(str(file).endswith(at[2]) for file in brought), (at[2], brought)
            went("its files", files=[[str(file.relative_to(computer.home)), file.stat().st_size] for file in brought])
            until(lambda: not look()["chats"], 90)
            went("first chat deleted", after_first=look())

            # 2. Another chat, where nobody named it: the card, the user's hand and a line that breaks.
            page.locator("#newRunButton").click()
            page.wait_for_function("() => !App.agentChat.openChat()")
            ask(page, SECOND)
            card = page.locator("#agentHold .agent-hold-card")
            expect(card.locator(".agent-hold-title")).to_have_text("Darf Claude deinen Cloud-Rechner benutzen?", timeout=20000)
            card.locator("summary").click()
            shot(page, "6-karte")
            expect(card.locator("[data-settling]")).to_have_count(0)
            asked = time.time()
            card.get_by_role("button", name="Für diesen Chat erlauben").click()
            expect(card).to_have_count(0)
            if REAL:
                expect(page.locator("#helperBar .helper-bar-words")).to_have_text("Ein Helfer wartet auf dich", timeout=180000)
                went("it asks for the user", asked_after_s=round(time.time() - asked, 1))
                row = rows_open(page)
                shot(page, "7-wartet")
                page.evaluate(SEEN)
                row.click()
                panel = page.locator(".workspace-view")
                expect(panel.locator(".workspace-view-turn-says")).to_have_text("Du hast den Browser", timeout=60000)
                went("taken over", awake_picture_ms=picture(page))
                shot(page, "8-uebernommen")
                screen = panel.locator(".workspace-view-screen canvas")
                screen.click()
                page.keyboard.press("Control+l")
                page.wait_for_timeout(500)
                page.keyboard.type("example.org", delay=60)
                page.wait_for_timeout(300)
                page.keyboard.press("Enter")
                page.wait_for_timeout(4000)
                shot(page, "9-getippt")
                line.cut()
                cut = time.time()
                panel.get_by_role("button", name="Zurückgeben").click()
                page.wait_for_function("() => App.workspaceView.holder() === 'agent'")
            else:
                expect(page.locator("#helperBar .helper-bar-words")).to_be_visible(timeout=30000)
                line.cut()
                cut = time.time()
            while time.time() - cut < 20:
                page.wait_for_timeout(500)
            shot(page, "10-ohne-leitung")
            line.mend()
            told = until(lambda: used()[1:], 240)[0]
            assert not told["failed"] and "example.org" in told["text"], told["text"]
            went("second order", back_after_mending_s=round(told["at"] / 1000 - cut - 20, 1), second_text=told["text"])
            expect(page.locator("#agentAnswerBody")).to_contain_text("Du hast example.org geöffnet", timeout=40000)
            shot(page, "11-weitergearbeitet")
            if page.locator(".workspace-view").count():
                page.locator(".workspace-view").get_by_role("button", name="Arbeitsplatz schließen").click()
            until(lambda: not look()["chats"], 90)

            # 3. In the same chat nobody asks again. Stopped in the middle, it is free at once.
            ask(page, THIRD)
            order = until(lambda: look()["chats"], 60)[0] if REAL else None
            if REAL:
                until(lambda: look()["held"] == order, 60)
                expect(rows_open(page)).to_contain_text("Cloud-Rechner · ", timeout=90000)
            else:
                page.wait_for_timeout(4000)
            page.wait_for_timeout(5000)
            expect(card).to_have_count(0)
            shot(page, "12-zaehlt")
            stopped = time.time()
            page.get_by_role("button", name="Antwort stoppen").last.click()
            until(lambda: look()["hindered"] == "", 60)
            went("stopped", free_after_s=round(time.time() - stopped, 1))
            shot(page, "13-gestoppt")

            # 4. Nothing of the three is left there.
            until(lambda: not look()["chats"], 120)
            went("all chats deleted", left=look())
            if REAL:
                left = until(lambda: (seen := look("folders")) and not seen["folders"] and seen, 60)
                went("all folders deleted", folders=left)
            assert page.failures == []
            went("everything")
        finally:
            late.cancel()
            if page:
                try:
                    page.screenshot(path=str(out / "zuletzt.png"))
                except Exception:  # noqa: BLE001 - the page may be gone, and the computer has to go in any case
                    pass
            try:
                result["last"] = look()
            except httpx.HTTPError:
                pass
            (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
            (out / "program.txt").write_text((computer.home / "log.txt").read_text(encoding="utf-8"), encoding="utf-8")
            (out / "server.txt").write_text(log.read_text(encoding="utf-8"), encoding="utf-8")
            computer.close()
            line.close()
            empty_account()
