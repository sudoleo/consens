"""A computer that runs short of memory, as the built page shows it
(docs/connect.md, "Wenn der Rechner kämpft"): the line, the view behind it and
a question that waits. What the computer says is played; none is loaded."""
import json
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_access import Station
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, _iso, _json, ask, device, frame, open_app, phase4_server, pick, shot, suffix, turn)
from test_connect_tasks_frontend import TASKS, saved_rows, task
from test_ios_navigation import host

GB = 1024 ** 3
LEASE, SHOP = f"{1:032x}", f"{2:032x}"
ANSWER = "Der Vertrag ist in Ordnung.\n\n" + "\n\n".join(f"{number}. Paragraf {number} hält, was üblich ist, und bindet dich nicht länger als drei Monate." for number in range(1, 13))
OWN = [{"kind": "chat", "id": SHOP, "title": "App für meine Ausgaben", "request": "req-2", "bytes": int(5.2 * GB)},
       {"kind": "project", "id": "a" * 16, "chat": SHOP, "title": "Ausgaben", "bytes": int(1.4 * GB)},
       {"kind": "browser", "bytes": int(0.8 * GB)}, {"kind": "ready", "bytes": int(0.31 * GB)}, {"kind": "program", "bytes": int(0.12 * GB)}]
OTHERS = [{"name": "Final Cut Pro", "bytes": int(9.7 * GB)}, {"name": "Google Chrome", "bytes": int(6.1 * GB)}, {"name": "Photoshop", "bytes": int(3.3 * GB)}]


class Struggling(Station):
    """Its program tells who holds the memory, the names of other programs only with a signature."""

    def __init__(self, **more):
        super().__init__(chats=saved_rows(), turns={LEASE: [turn(0xa1, "Prüfe den Mietvertrag", ANSWER, "claude")]}, **more)
        self.own, self.freed, self.begun, self.eased = list(OWN), [], [], []

    def reach(self, route):
        path = urlsplit(route.request.url).path.split("/connect/d/", 1)[1].split("/", 1)[1]
        body = route.request.post_data_json if route.request.post_data and "/files/" not in path else {}
        if path == "load":
            if body.get("others"):
                refused = self.check("POST /load", body)
                if refused:
                    return _json(route, {"error": "x", **refused}, refused["status"])
            return _json(route, {"items": self.own, **({"others": OTHERS} if body.get("others") else {})})
        if path == "recovery" and not body.get("later"):
            return _json(route, {"status": "success", "count": 41, "bytes": int(12.4 * GB), "partial": False, "low": False,
                                 "first": 1798675200000, "last": 1798761600000, "places": [{"id": "a" * 32, "project": ""}]})
        if path == "recovery":
            self.later = getattr(self, "later", 0) + 1
            return _json(route, {"status": "success"})
        if path == "load/easy":
            self.eased.append(body["on"])
            return _json(route, {"easy": {"on": body["on"], "times": 0, "ms": 0}})
        if path == "load/free" or path.endswith("/stop"):
            self.freed.append(body.get("kind") or path)
            self.own = [item for item in self.own if item["kind"] != (body.get("kind") or "chat")]
            return _json(route, {"status": "stopped"})
        if path.endswith("/start"):
            self.begun.append(path)
            return _json(route, {"status": "started"})
        return super().reach(route)


def tight(**more):
    return {"level": "tight", "since": _iso(minutes=-1), "freed": int(2.1 * GB), **more}


# Something of the open chat was ended: that is what a chat hears of.
CUT = [{"kind": "command", "chat": LEASE, "bytes": 11 * GB}]


def strain(page, now):
    page.evaluate("strain => window.__tasks({ strain })", now)


def begin(browser, server, view, station, tasks=(), *, native=False, **more):
    before = f"window.__firstTasks = {json.dumps(list(tasks))};" + TASKS
    if native:
        before += host(native_chat=True)
    return open_app(browser, server, station, view, handheld=view[0] < 700, before=before, **more)


def open_chat(page):
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
    page.locator("#bookmarksContainer .bookmark", has_text="Mietvertrag prüfen").click()
    expect(page.get_by_text("Paragraf 12 hält")).to_be_visible()
    page.wait_for_timeout(500)


def fits(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")


LINE = ".input-section .computer-strain"


@pytest.mark.parametrize("view", [PHONE_DARK, (320, 568, "light")], ids=suffix)
def test_in_the_app_the_answer_never_shows_through_the_memory_notice(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, Struggling(), native=True)
    try:
        page.wait_for_function("() => document.documentElement.classList.contains('native-chat')")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{LEASE}")
        last = page.get_by_text("Paragraf 12 hält")
        expect(last).to_be_visible()
        page.wait_for_function("() => snapshots.at(-1)?.surface === 'thread'")
        line = page.locator(LINE)
        strain(page, tight(ended=CUT))
        expect(line).to_be_visible()
        page.wait_for_function("""() => snapshots.at(-1).trayHeight >=
            document.querySelector('.input-section .computer-strain').getBoundingClientRect().height - 1""")
        # The last paragraph passes directly under the top line while scrolling.
        last.evaluate("""node => {
            const bar = document.querySelector('.input-section .computer-strain');
            window.scrollBy({top: node.getBoundingClientRect().top - bar.getBoundingClientRect().top - 2, behavior:'instant'});
        }""")
        page.wait_for_function("""() => {
            const item = [...document.querySelectorAll('#agentAnswerBody li, #agentAnswerBody p')].find(el => el.textContent.includes('Paragraf 12'));
            const y = document.querySelector('.input-section .computer-strain').getBoundingClientRect().top;
            return item && Math.abs(item.getBoundingClientRect().top - y) < 8;
        }""")
        shot(page, f"speicher-app-{suffix(view)}")
        normal = line.screenshot(animations="disabled")
        last.evaluate("node => node.style.visibility = 'hidden'")
        assert line.screenshot(animations="disabled") == normal
        last.evaluate("node => node.style.removeProperty('visibility')")
        page.evaluate("window.scrollTo({top: document.body.scrollHeight, behavior:'instant'})")
        page.wait_for_function("""() => document.querySelector('#agentAnswerBody').getBoundingClientRect().bottom
            <= document.querySelector('.input-section .computer-strain').getBoundingClientRect().top""")
        line.locator(".computer-strain-hide").click()
        expect(line).to_be_hidden()
        page.wait_for_function("() => snapshots.at(-1).trayHeight === 0")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_one_quiet_line_and_who_holds_the_memory_behind_it(browser, phase4_server, view):
    station = Struggling()
    context, page = begin(browser, phase4_server, view, station)
    line, dialog, tag = page.locator(LINE), page.locator("#strainDialog"), suffix(view)
    try:
        open_chat(page)
        expect(line).to_have_count(0)
        where = "() => [...document.querySelectorAll('p, li')].find(el => el.textContent.includes('Paragraf 12')).getBoundingClientRect().y"
        field = "() => document.querySelector('.input-section .chat-input-container').getBoundingClientRect().y"
        before = page.evaluate(where), page.evaluate(field)
        strain(page, tight(level="critical", easy=False, ended=[{"kind": "command", "chat": SHOP, "bytes": 11 * GB}]))
        page.wait_for_timeout(300)
        expect(line).to_have_count(0)
        strain(page, tight(easy=False, ended=CUT))
        expect(line.locator(".computer-strain-words")).to_have_text("Befehl mit 11 GB beendet")
        expect(line.get_by_role("button", name="Rechner schonen")).to_have_count(0)
        assert line.bounding_box()["height"] <= 36, "one line at every width"
        page.wait_for_timeout(300)
        assert page.evaluate(field) == before[1], "the field stays where it is"
        assert page.evaluate(where) == before[0], "what is being read stays where it is"
        assert fits(page)
        expect(page.locator("dialog[open]")).to_have_count(0)
        assert not any(path.endswith("/load") for _, path in station.calls), "nobody asked yet"
        shot(page, f"zeile-beendet-{tag}")

        line.get_by_role("button", name="Details").click()
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("heading").first).to_have_text("Arbeitsspeicher auf deinem Mac")
        own, others = dialog.locator(".strain-list.is-own"), dialog.locator(".strain-list.is-theirs")
        expect(own.locator(".strain-name")).to_have_text(["App für meine Ausgaben", "Ausgaben", "Browser der KI", "Bereit für deine nächste Nachricht", "Das consens-Programm"])
        expect(own.locator(".strain-size")).to_have_text(["5,2 GB", "1,4 GB", "819 MB", "317 MB", "123 MB"])
        expect(others.locator(".strain-name")).to_have_text(["Final Cut Pro", "Google Chrome", "Photoshop"])
        expect(others.get_by_role("button")).to_have_count(0)
        edges = dialog.locator(".strain-size").evaluate_all("all => new Set(all.map(one => Math.round(one.getBoundingClientRect().right))).size")
        assert edges == 1, "all sizes stand on one edge"
        assert "POST /load" in station.signed
        shot(page, f"ansicht-{tag}")
        own.get_by_role("button", name="„Browser der KI“ stoppen").click()
        expect(own.locator(".strain-row")).to_have_count(4)
        assert station.freed == ["browser"]
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        kept = page.evaluate("() => document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })")
        assert "Final Cut" not in kept, "the names go with the view"

        strain(page, None)
        expect(line).to_be_hidden()
        page.wait_for_timeout(300)
        assert (page.evaluate(where), page.evaluate(field)) == before
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_a_question_that_waits_says_for_what_and_starts_on_a_click(browser, phase4_server, view):
    station, tag = Struggling(), suffix(view)
    context, page = begin(browser, phase4_server, view, station, [task(2, "App für meine Ausgaben")])
    line = page.locator(LINE)
    try:
        pick(page, OPUS)
        ask(page, "Was kostet eine Wärmepumpe im Altbau?")
        chat = page.evaluate("() => window.__asked.at(-1).body.chat_id")
        request = page.evaluate("() => window.__asked.at(-1).body.client_request_id")
        frame(page, "accepted", chat_id=chat, turn_id="t1", status="accepted")
        frame(page, "activity", version=1, kind="status", id="r/queued", status="queued", short="memory", clear_response=False)
        waiting = task(0xc6, "Was kostet eine Wärmepumpe im Altbau?", "queued", request=request, short="memory", since=_iso(minutes=-2))
        waiting["id"] = chat
        page.evaluate("data => window.__tasks(data)", {"strain": tight(level="critical"), "tasks": [waiting]})
        expect(line.locator(".computer-strain-words")).to_have_text("Arbeitsspeicher knapp")
        assert line.bounding_box()["height"] <= 36, "one line at every width"
        assert line.locator(".computer-strain-words").evaluate("node => node.scrollWidth <= node.clientWidth"), "nothing is cut off"
        expect(page.get_by_role("log", name="Zwischenstände")).to_contain_text("Startet, sobald Arbeitsspeicher frei ist")
        expect(line.get_by_role("button", name="Ausblenden")).to_have_count(0)
        assert fits(page)
        shot(page, f"wartet-{tag}")

        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#sidebarTasks").click()
        listed = page.locator("#tasksPage")
        expect(listed.locator(".computer-strain")).to_contain_text("consens hat 2,1 GB freigemacht.")
        row = listed.locator('[data-state="queued"]')
        expect(row.locator(".tasks-words")).to_have_text("Startet, sobald Arbeitsspeicher frei ist")
        assert fits(page)
        shot(page, f"aufgaben-{tag}")
        row.get_by_role("button", name="„Was kostet eine Wärmepumpe im Altbau?“ trotzdem starten").click()
        page.wait_for_timeout(300)
        assert station.begun == [f"agent/chats/{chat}/requests/{request}/start"]
        page.evaluate("data => window.__tasks(data)", {"strain": None, "tasks": [{**waiting, "state": "running", "short": ""}]})
        expect(listed.locator(".computer-strain:visible")).to_have_count(0)
        expect(listed.get_by_role("button", name=re.compile("trotzdem starten"))).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE, PHONE_DARK, (320, 568, "light")], ids=suffix)
def test_backups_that_have_grown_are_said_quietly_where_somebody_works(browser, phase4_server, view):
    """The size, the way to them and the trash, in whole sentences. Put away once it is gone everywhere."""
    station = Struggling()
    station.devices = [{**device(), "access": 1, "copies": 4}]
    context, page = begin(browser, phase4_server, view, station)
    try:
        open_chat(page)
        line = page.locator(LINE)
        expect(line).to_have_count(0)
        page.evaluate("data => window.__tasks(data)", {"strain": None, "saved": {"bytes": int(12.4 * GB)}})
        expect(line.locator(".computer-strain-words")).to_have_text(
            "Deine Sicherungen sind auf etwa 12,4 GB angewachsen. Lösche, was du nicht mehr brauchst, und leere danach den Papierkorb.")
        show = line.get_by_role("button", name="Sicherungen anzeigen")
        expect(show).to_be_in_viewport()
        expect(line.get_by_role("button", name="Ausblenden")).to_be_in_viewport()
        assert line.locator(".computer-strain-words").evaluate("node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight + 1"), "nothing is cut off"
        field = page.locator(".input-section > .chat-input-container").bounding_box()
        assert line.bounding_box()["y"] + line.bounding_box()["height"] <= field["y"] + 1
        assert fits(page)
        shot(page, f"sicherungen-hinweis-{suffix(view)}")
        show.click()
        expect(page.locator("#ownPlansSettings .connect-backups")).to_be_in_viewport()
        page.keyboard.press("Escape")
        if page.locator("#ownPlansSettings").is_visible():
            page.keyboard.press("Escape")
        expect(page.locator("#ownPlansSettings")).to_be_hidden()
        line.get_by_role("button", name="Ausblenden").click()
        expect(line).to_be_hidden()
        page.wait_for_timeout(200)
        assert station.later == 1
    finally:
        context.close()


def test_a_folder_wait_cannot_be_skipped(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Struggling(), [])
    try:
        pick(page, OPUS)
        ask(page, "Ändere die Kontaktseite")
        body = page.evaluate("() => window.__asked.at(-1).body")
        frame(page, "accepted", chat_id=body["chat_id"], turn_id="t1", status="accepted")
        frame(page, "activity", version=1, kind="status", id="r/queued", status="queued", short="folder", clear_response=False)
        waiting = task(0xc6, "Ändere die Kontaktseite", "queued", request=body["client_request_id"], short="folder", since=_iso(minutes=-2))
        waiting["id"] = body["chat_id"]
        page.evaluate("data => window.__tasks(data)", {"tasks": [waiting]})
        words = "Wartet, bis dieser Ordner frei ist"
        expect(page.get_by_role("log", name="Zwischenstände")).to_contain_text(words)
        expect(page.locator(LINE)).to_contain_text("Ein anderer Chat")
        page.locator(LINE).get_by_role("button", name="Aufgaben ansehen").click()
        row = page.locator('#tasksPage [data-state="queued"]')
        expect(row.locator(".tasks-words")).to_have_text(words)
        expect(row.locator(".tasks-go")).to_be_hidden()
        expect(row.locator(".tasks-stop")).to_be_visible()
    finally:
        context.close()


def test_a_device_nobody_allowed_there_sees_no_names(browser, phase4_server):
    station = Struggling(known="")
    context, page = begin(browser, phase4_server, PHONE, station)
    dialog = page.locator("#strainDialog")
    try:
        open_chat(page)
        strain(page, tight(ended=CUT))
        page.locator(LINE).get_by_role("button", name="Details").click()
        expect(dialog.locator(".strain-row")).to_have_count(5)
        expect(dialog).to_contain_text("Die Namen sieht nur ein Gerät, das du dort erlaubt hast.")
        expect(dialog).not_to_contain_text("Final Cut")
        shot(page, "ansicht-ohne-freigabe-handy-hell")
        dialog.locator(".strain-close").click()
        # Put away, it comes back with something new alone.
        page.locator(LINE).get_by_role("button", name="Ausblenden").click()
        expect(page.locator(LINE)).to_be_hidden()
        strain(page, {**tight(ended=CUT), "since": _iso()})
        expect(page.locator(LINE)).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_the_line_offers_to_spare_the_computer_and_a_question_says_that_it_waits_for_it(browser, phase4_server, view):
    station, tag = Struggling(), suffix(view)
    context, page = begin(browser, phase4_server, view, station)
    line, listed = page.locator(LINE), page.locator("#tasksPage .computer-strain")
    try:
        open_chat(page)
        chat = page.evaluate("App.connectTasks.front()")
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#sidebarTasks").click()
        strain(page, tight(easy=False))
        spare = listed.get_by_role("button", name="Rechner schonen")
        expect(spare).to_be_visible()
        assert fits(page)
        shot(page, f"schalter-zeile-{tag}")
        spare.click()
        expect(page.get_by_text("Ausschalten kannst du das unter „Limits“.")).to_be_visible()
        assert station.eased == [True]
        shot(page, f"schalter-zeile-danach-{tag}")
        strain(page, tight(easy=True))
        expect(spare).to_be_hidden()

        page.evaluate("id => window.openBookmark(id)", chat)
        waiting = {**task(1, "Mietvertrag prüfen", "queued", request="req-9", short="easy", since=_iso(minutes=-1)), "id": chat.split("_")[-1]}
        page.evaluate("data => window.__tasks(data)", {"strain": None, "tasks": [waiting]})
        expect(line.locator(".computer-strain-words")).to_have_text("Rechner wird geschont")
        assert line.bounding_box()["height"] <= 36, "one line at every width"
        expect(line.get_by_role("button", name="Details")).to_have_count(0)
        assert fits(page)
        shot(page, f"schalter-wartet-{tag}")
        line.get_by_role("button", name="Trotzdem starten").click()
        page.wait_for_timeout(300)
        assert len(station.begun) == 1
        off = line.get_by_role("button", name="„Rechner schonen“ ausschalten")
        if view[0] < 700:
            expect(off).to_have_count(0)
            return
        off.click()
        expect(page.get_by_text("„Rechner schonen“ ist auf", exact=False)).to_be_visible()
        assert station.eased == [True, False]
    finally:
        context.close()
