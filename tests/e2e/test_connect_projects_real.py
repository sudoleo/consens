"""A project on the person's computer for real, from the chat that starts it
to the end of it: the built page, the app with its Firestore emulator and its
app host, and the program with its own line for what is looked at
(docs/connect.md, "Laufende Projekte"). Only the words of the two plans are
played (tests/connect/fake_driver.mjs). No provider is reached.

The project is a small one that needs nothing installed. By hand:

    CONNECT_PROJECT       a folder with a project of one's own, ready to run
    CONNECT_PROJECT_START its command (`npm run dev`)
    CONNECT_PROJECT_FILE  a file in it, and
    CONNECT_PROJECT_WAS   words in that file which its page shows
"""
import json
import os
import shlex
import time
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account, open_page
from test_connect_frontend import DESKTOP, PHONE, shot, suffix
from test_connect_real import serving, until

from tests.e2e_worker import port

PORT = int(os.environ.get("CONNECT_PROJECT_PORT", port(8048)))
OWN = os.environ.get("CONNECT_PROJECT", "")
START = os.environ.get("CONNECT_PROJECT_START", "node server.cjs")
FILE = os.environ.get("CONNECT_PROJECT_FILE", "page.html")
WAS = os.environ.get("CONNECT_PROJECT_WAS", "Frisch gerösteter Kaffee")
SERVER = r"""
const fs = require("node:fs"), http = require("node:http"), listeners = new Set();
http.createServer((request, response) => {
  const stand = String(fs.statSync("page.html").mtimeMs);
  if (request.url.startsWith("/news")) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    listeners.add(response);
    response.on("close", () => listeners.delete(response));
    // Send the headers now, so the browser can confirm the subscription before the edit.
    response.write(": ready\n\n");
    // Changed between the page and this line, as every real one makes good.
    if (request.url !== "/news?" + stand) response.write("data: new\n\n");
    return;
  }
  if (request.url === "/away") { response.writeHead(302, { location: "https://elsewhere.example/" }); response.end(); return; }
  if (request.url === "/crash") process.exit(3);
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(fs.readFileSync("page.html", "utf8").replace("STAND", stand));
}).listen(0, "127.0.0.1", function () { console.log("ready on http://localhost:" + this.address().port); });
fs.watchFile("page.html", { interval: 100 }, () => { for (const one of listeners) one.write("data: new\n\n"); });
"""
PAGE = """<!doctype html><html lang="de"><head><title>Rösterei</title><meta name="viewport" content="width=device-width">
<script>
const news = new EventSource("/news?STAND");
news.onopen = () => document.documentElement.dataset.live = "ready";
news.onmessage = () => location.reload();
</script></head>
<body style="font:18px system-ui;margin:40px"><h1>Frisch gerösteter Kaffee</h1><p><a href="/away">Partner</a> <a href="/crash">Ende</a></p></body></html>"""


@pytest.fixture()
def place(tmp_path):
    folder = Path(OWN).resolve() if OWN else tmp_path / "shop"
    if not OWN:
        folder.mkdir()
        (folder / "server.cjs").write_text(SERVER, encoding="utf-8")
        (folder / "page.html").write_text(PAGE, encoding="utf-8")
    kept = (folder / FILE).read_text(encoding="utf-8")
    yield folder
    (folder / FILE).write_text(kept, encoding="utf-8")


@pytest.fixture()
def served(tmp_path, place, monkeypatch):
    empty_account()
    monkeypatch.setenv("CONSENS_TEST_FOLDER", str(place))
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", AGENT_APP_HOST=f"apps.localhost:{PORT}") as (base, log):
        computer = Computer(base, "")
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def begin(browser, base, view, plan, level="all"):
    page = open_page(browser, base, view)
    page.evaluate("plan => App.agentChat.choosePlan(App.connect.entry(`plan:${plan}#${App.connect.devices()[0].id}`))", plan)
    page.wait_for_function("() => App.connectAccess.of(App.connect.devices()[0].id)?.folders?.length === 1")
    # The computer lets this device in (tests/connect/computer.mjs), as its person would in a window there.
    page.evaluate("() => { App.connectAccess.ready(App.connect.devices()[0].id).then(done => { window.__let = done; }); }")
    page.wait_for_function("() => window.__let === true")
    page.evaluate("level => { const id = App.connect.devices()[0].id; App.connectAccess.choose(level, App.connectAccess.of(id).folders[0], id); }", level)
    return page


def start(page, place, level="all", title="Rösterei"):
    # With the whole computer allowed, a chat works in a folder of its own.
    command = START if level == "folder" else f"cd {shlex.quote(str(place))} && {START}"
    ask(page, f"use {json.dumps([['start_project', {'command': command, 'title': title}]], ensure_ascii=False)}")
    line = page.locator(".project-line").last
    expect(line).to_contain_text("Läuft auf MacBook Pro", timeout=60_000)
    return line


def opened(page, words=WAS):
    site = page.frame_locator(".project-frame").frame_locator("iframe")
    expect(site.locator("body")).to_contain_text(words, timeout=30_000)
    page.wait_for_function("() => !document.querySelector('[data-tool=\"point\"]').disabled")
    return site


@pytest.mark.parametrize("view, plan, level", [(DESKTOP, "claude:opus", "all"), (PHONE, "chatgpt:gpt-test", "folder")], ids=["desktop-claude", "handy-chatgpt"])
def test_started_seen_changed_pointed_at_and_stopped(browser, served, place, view, plan, level):
    base, computer = served
    if level == "folder" and not Path("/usr/bin/sandbox-exec").exists():
        level = "all"
    page, tag = begin(browser, base, view, plan, level), suffix(view)
    line = start(page, place, level)
    began = time.monotonic()
    line.get_by_role("button").click()
    site = opened(page)
    print("first look", round((time.monotonic() - began) * 1000), "ms")
    shot(page, f"echt-1-{tag}")

    # The AI, or anybody, changes a file: the page follows without a touch.
    if not OWN:
        expect(site.locator("html")).to_have_attribute("data-live", "ready", timeout=30_000)
    file = place / FILE
    file.write_text(file.read_text(encoding="utf-8").replace(WAS, "Ein neuer Satz"), encoding="utf-8")
    opened(page, "Ein neuer Satz")
    shot(page, f"echt-2-geaendert-{tag}")

    tool = page.locator('[data-tool="point"]')
    tool.click()
    part = page.frame_locator(".project-frame").frame_locator("iframe").get_by_text("Ein neuer Satz").first
    if view[0] < 700:
        part.tap()
        page.locator(".project-pick .is-main").click()
    else:
        part.click()
    expect(page.locator(".composer-line")).to_contain_text("Ein neuer Satz")
    ask(page, "Größer bitte.")
    until(lambda: len(computer.turns()) == 2)
    said = max(computer.turns(), key=lambda turn: turn["created_at"])["question"]
    assert "Größer bitte." in said and "Parts of the running project" in said and "selector: " in said, said
    shot(page, f"echt-3-gefragt-{tag}")
    # The fake asks to read a page. An approved computer starts folder chats in Full Auto.
    if level == "folder":
        expect(page.locator("#agentAnswerBody")).to_contain_text('page={"action":"continue"}', timeout=20_000)
        expect(page.locator(".agent-hold-deny")).to_have_count(0)
    else:
        page.locator(".agent-hold-deny").click()
    page.wait_for_function("() => !App.runRegistry.isExecuting(App.runRegistry.visible()?.runId)")
    page.locator("#connectPanelButton").click() if view[0] < 700 else None
    page.locator('[data-tool="stop"]').click()
    expect(page.locator(".project-say")).to_contain_text("läuft nicht")
    assert page.failures == []


@pytest.mark.skipif(bool(OWN), reason="needs the pages of the small project")
def test_it_leads_elsewhere_crashes_and_comes_back(browser, served, place):
    base, computer = served
    page = begin(browser, base, DESKTOP, "claude:opus")
    start(page, place).get_by_role("button").click()
    site = opened(page)
    # Another site never stands in the view: it is offered as a link.
    site.get_by_role("link", name="Partner").click()
    expect(page.frame_locator(".project-frame").frame_locator("iframe").locator("body")).to_contain_text("elsewhere.example")
    shot(page, "echt-4-andere-adresse")
    page.locator('[data-tool="reload"]').click()
    site = opened(page)
    site.get_by_role("link", name="Ende").click()
    expect(page.locator(".project-say")).to_contain_text("abgestürzt", timeout=15_000)
    shot(page, "echt-5-abgestuerzt")
    page.locator(".project-say").get_by_role("button").click()
    opened(page)

    # The program ends: nothing goes on without it.
    computer.process.terminate()
    computer.process.wait(15)
    expect(page.locator(".project-strip")).to_contain_text("nicht erreichbar", timeout=40_000)
    assert page.failures == []
