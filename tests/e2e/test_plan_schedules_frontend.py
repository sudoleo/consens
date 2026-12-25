"""The page Scheduled in the built app: the Watches, and what Claude and
ChatGPT do on a schedule on the user's computers (docs/connect.md, "Geplante
Aufgaben lesen").

The computer is `Planner`: it answers POST /schedules as connect/schedules.mjs
does, and only to a signature it knows.
"""
import json
import re
from datetime import datetime, timedelta, timezone

import pytest
from playwright.sync_api import expect
from test_connect_access import Station
from test_connect_frontend import DARK, DESKTOP, MAC, PHONE, VIEWS, _iso, _json, device, open_app, phase4_server, shot, suffix  # noqa: F401 - pytest finds the server here

PROMPT = "Geh durch meine Mails seit gestern Abend.\n\nNenn mir, was heute eine Antwort braucht, und schreib für jede einen Entwurf."


def at(**delta):
    """A full or half hour, as schedules have them."""
    moment = datetime.now(timezone.utc) + timedelta(**delta)
    return moment.replace(minute=30 if moment.minute >= 30 else 0, second=0, microsecond=0).isoformat()


def local(**delta):
    """The same moment on the clock of the page (test_connect_frontend.midday)."""
    return datetime.fromisoformat(at(**delta)) - timedelta(hours=datetime.now(timezone.utc).hour - 12)


def clock(**delta):
    return local(**delta).strftime("%H:%M")


def day(**delta):
    return local(**delta).isoweekday()


def ahead_today():
    """Whether something of the lists below still runs before the page's midnight."""
    return local(hours=3).date() == local().date()


def task(number, name, rhythm, **more):
    return {"id": f"{number:016x}", "source": "claude_app", "name": name, "about": "", "prompt": PROMPT, "rhythm": rhythm, "enabled": True,
            "next": at(hours=4), "last": _iso(hours=-20), "over": False, "folder": "", "model": "claude-opus-5-6", "url": "", "where": "computer", "runs": [], **more}


def run(state="done", text="", needs="", **delta):
    return {"at": _iso(**delta), "due": "", "state": state, "text": text, "needs": needs, "url": ""}


def daily(time):
    return {"every": "day", "n": 1, "times": [time], "days": [], "dates": []}


def weekly(time, *days):
    return {"every": "week", "n": 1, "times": [time], "days": list(days), "dates": []}


TASKS = [
    task(1, "Morgenüberblick", weekly(clock(hours=3), 1, 2, 3, 4, 5), about="Mails und Termine des Tages", next=at(hours=3), folder="Dokumente", runs=[
        run(text="3 Mails brauchen heute eine Antwort, die Entwürfe liegen bereit.", hours=-20), run(text="Keine dringenden Mails.", days=-2), run(text="Eine Rechnung ist morgen fällig.", days=-3), run(days=-4)]),
    task(2, "Kontoauszüge ablegen", weekly(clock(days=3, hours=2), day(days=3, hours=2)), next=at(days=3, hours=2), folder="Haushalt", runs=[
        run("needs", "Die Bank verlangt eine neue Anmeldung.", "Melde dich einmal bei der Bank an, dann läuft es weiter.", hours=-5), run(text="4 Auszüge abgelegt.", days=-7), run("failed", days=-14)]),
    task(3, "Neues aus der Klimaforschung", weekly(clock(days=5, hours=-4), day(days=5, hours=-4)), source="claude_cloud", where="cloud", next=at(days=5, hours=-4), url="https://claude.ai/code/scheduled/trig_1", runs=[
        run(text="Zwei neue Studien zum Golfstrom, beide mit Einschränkungen.", days=-2), run(text="Nichts Wesentliches.", days=-9)]),
    task(4, "Abhängigkeiten prüfen", daily(clock(hours=17)), source="chatgpt_app", model="gpt-6.1-sol", next=at(hours=17), folder="website", runs=[
        run(text="Alles aktuell.", hours=-10), run(text="2 Pakete aktualisiert, die Tests sind grün.", days=-1, hours=-10)]),
    task(5, "Steuerunterlagen sammeln", {"every": "month", "n": 1, "times": [clock(days=20)], "days": [], "dates": [local(days=20).day]}, source="chatgpt_app", model="gpt-6.1-sol", next=at(days=20), last="", runs=[]),
    task(6, "Wohnungsanzeigen ansehen", daily("12:00"), enabled=False, next="", runs=[run(text="Zwei passende Anzeigen in Altona.", days=-12)]),
    task(7, "An die Präsentation erinnern", {"every": "once", "n": 1, "times": [_iso(days=-1)], "days": [], "dates": []}, enabled=False, next="", over=True, runs=[run(text="Erinnerung geschickt.", days=-1)]),
]
SOURCES = [{"id": "claude_app", "state": "ready"}, {"id": "claude_cloud", "state": "ready"}, {"id": "chatgpt_app", "state": "ready"}]


def watch(number, words, **more):
    looks = [{"at": _iso(days=number_ - 9), "outcome": "finding" if number_ in (3, 7) else "quiet", "summary": ""} for number_ in range(9)]
    return {"id": f"w{number}", "chat_id": f"{number:032x}", "turn_id": "", "bookmark_id": f"agent_b{number}", "task": words, "goal": "", "status": "active", "interval": "daily",
            "run_time": clock(hours=6), "run_weekday": "", "timezone": "", "next_run_at": at(hours=6), "created_at": _iso(days=-10), "runs": 9,
            "last_run": {"at": _iso(hours=-18), "outcome": "quiet", "summary": ""}, "ended": "", "unread": False, "email_enabled": True, "telegram_enabled": False, "image": None,
            "looks": looks, "looking": False, **more}


LISBON = ("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'%3E%3Cpath fill='%23f3b27a' d='M0 0h40v40H0z'/%3E"
          "%3Ccircle cx='28' cy='13' r='5' fill='%23fff2d9'/%3E%3Cpath fill='%23c9613f' d='M0 26l9-7 8 6 9-8 14 10v13H0z'/%3E%3Cpath fill='%232f6f8f' d='M0 33h40v7H0z'/%3E%3C/svg%3E")


WATCHES = [
    watch(1, "Sag mir, wenn die Anmeldung für den Hamburg-Marathon 2027 öffnet."),
    watch(2, "Behalte die Preise für Flüge nach Lissabon im März im Blick.", unread=True,
          last_run={"at": _iso(hours=-3), "outcome": "finding", "summary": "Lufthansa fliegt am 12. März für 118 € hin und zurück, 60 € weniger als letzte Woche."}, image={"url": LISBON, "kind": "article"}),
]


class Planner(Station):
    def __init__(self, *devices, tasks=TASKS, sources=SOURCES, **more):
        super().__init__(*(devices or [device()]), **more)
        for item in self.devices:
            item.setdefault("schedules", 1)
        self.tasks, self.sources, self.reads = tasks, sources, 0

    def reach(self, route):
        if not route.request.url.endswith("/schedules"):
            return super().reach(route)
        refused = self.check("POST /schedules", json.loads(route.request.post_data))
        if refused:
            return _json(route, {"error": "x", **refused}, refused["status"])
        self.reads += 1
        return _json(route, {"now": _iso(), "zone": "Europe/Berlin", "sources": self.sources, "tasks": self.tasks, "more": False})


def open_page(browser, server, planner, view=DESKTOP, watches=WATCHES, **more):
    def routes(page):
        answer = {"watches": watches, "intervals": ["daily", "weekly"], "active_count": len(watches), "active_limit": 5}
        page.route("**/agent/watches", lambda route: _json(route, answer))
        page.route("**/agent/watches?*", lambda route: _json(route, answer))
    context, page = open_app(browser, server, planner, view, path="/app/watches", extra=routes, handheld=view[0] < 700, **more)
    expect(page.locator("#watchDashboard")).to_be_visible()
    return context, page


def plan_rows(page):
    return page.locator('.aw-row[data-watch-id^="plan:"]')


@VIEWS
def test_the_tasks_of_both_plans_stand_among_the_watches(browser, phase4_server, view):
    planner = Planner()
    context, page = open_page(browser, phase4_server, planner, view)
    try:
        expect(page.locator("#watchDashTitle")).to_have_text("Geplant")
        # What waits for the reader comes first, whoever asks.
        expect(page.locator(".aw-section-title")).to_have_text(["Neu", *(["Heute"] if ahead_today() else []), "Demnächst", "Pausiert"])
        expect(plan_rows(page)).to_have_count(6)
        first = page.locator(".aw-row").first
        expect(first).to_contain_text("Kontoauszüge ablegen")
        expect(first).to_contain_text("Melde dich einmal bei der Bank an")
        shot(page, f"geplant-{suffix(view)}")
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight); document.querySelector('.container')?.scrollTo(0, 1e6)")
        shot(page, f"geplant-unten-{suffix(view)}")
        elsewhere = page.locator(".aw-note", has_text="Was du auf chatgpt.com geplant hast, siehst du nur dort.")
        expect(elsewhere.get_by_role("link", name="chatgpt.com öffnen")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator(".aw-filter-choice", has_text="ChatGPT").click()
        expect(plan_rows(page)).to_have_count(2)
        expect(page.locator(".aw-sign")).to_have_count(0)
        page.locator(".aw-filter-choice", has_text="Alle").click()
        plan_rows(page).filter(has_text="Morgenüberblick").locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel).to_contain_text(f"Mo bis Fr um {TASKS[0]['rhythm']['times'][0]}")
        expect(panel).to_contain_text("MacBook Pro")
        shot(page, f"geplant-aufgabe-{suffix(view)}")
        panel.locator(".wd-prompt-title").click()
        expect(panel.locator(".wd-prompt-text")).to_contain_text("Geh durch meine Mails")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_task_that_waited_is_no_longer_new_once_read(browser, phase4_server, view):
    context, page = open_page(browser, phase4_server, Planner(), view)
    try:
        new = page.locator(".aw-row.is-new", has_text="Kontoauszüge")
        new.locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel).to_contain_text("Die Bank verlangt eine neue Anmeldung.")
        shot(page, f"geplant-braucht-dich-{suffix(view)}")
        page.keyboard.press("Escape")
        expect(new).to_have_count(0)
        expect(plan_rows(page).filter(has_text="Kontoauszüge")).to_have_count(1)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_only_an_allowed_browser_sees_them(browser, phase4_server, view):
    planner = Planner(known="")
    context, page = open_page(browser, phase4_server, planner, view)
    try:
        note = page.locator(".aw-note", has_text="Erlaube diesen Browser auf MacBook Pro")
        expect(note).to_be_visible()
        expect(plan_rows(page)).to_have_count(0)
        assert planner.reads == 0
        shot(page, f"geplant-nicht-erlaubt-{suffix(view)}")
        note.get_by_role("button", name="Erlauben").click()
        expect(page.get_by_text(re.compile(r"\d{4} \d{4}")).first).to_be_visible()
        planner.known = "allowed"
        expect(plan_rows(page).first).to_be_visible(timeout=15000)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_without_watches_the_tasks_alone_make_the_page(browser, phase4_server, view):
    context, page = open_page(browser, phase4_server, Planner(), view, watches=[])
    try:
        expect(plan_rows(page).first).to_be_visible()
        expect(page.locator(".aw-hero")).to_have_count(0)
        shot(page, f"geplant-ohne-watch-{suffix(view)}")
    finally:
        context.close()


def test_a_sleeping_computer_keeps_its_last_list_without_the_prompts(browser, phase4_server):
    planner = Planner()
    context, page = open_page(browser, phase4_server, planner)
    try:
        expect(plan_rows(page).first).to_be_visible()
        assert "Geh durch meine Mails" not in page.evaluate("JSON.stringify({ ...localStorage })")
        planner.devices[0]["online"] = False
        page.reload()
        expect(plan_rows(page).first).to_be_visible()
        expect(page.locator(".aw-note", has_text="MacBook Pro ist nicht erreichbar")).to_be_visible()
        shot(page, "geplant-computer-aus-desktop-hell")
        # Taken off, a computer takes its tasks along.
        planner.devices.clear()
        page.reload()
        expect(page.locator(".aw-row").first).to_be_visible()
        expect(plan_rows(page)).to_have_count(0)
        assert "Morgenüberblick" not in page.evaluate("JSON.stringify({ ...localStorage })")
    finally:
        context.close()


def test_a_program_that_cannot_read_them_yet_is_not_asked(browser, phase4_server):
    planner = Planner({**device(), "schedules": 0})
    context, page = open_page(browser, phase4_server, planner, DARK)
    try:
        expect(page.locator(".aw-note", has_text="Die Aufgaben von MacBook Pro erscheinen, sobald")).to_be_visible()
        assert not any(path.endswith("/schedules") for _, path in planner.calls)
        assert page.locator(f'[data-watch-id^="plan:{MAC}"]').count() == 0
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_watch_runs_from_monday_to_friday_or_once_a_month(browser, phase4_server, view):
    def routes(page):
        answer = {"watches": WATCHES, "intervals": ["hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly"], "active_count": 2, "active_limit": 20}
        page.route("**/agent/watches", lambda route: _json(route, answer))
        page.route("**/agent/watches?*", lambda route: _json(route, answer))
    context, page = open_app(browser, phase4_server, Planner(), view, path="/app/watches", extra=routes, handheld=view[0] < 700)
    try:
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        expect(sheet.locator(".wc-task")).to_be_focused()
        shot(page, f"neue-watch-{suffix(view)}")
        sheet.locator(".wc-row-when").click()
        picker = sheet.locator(".wc-picker")
        expect(picker.locator(".wc-segment:visible")).to_have_count(6)
        shot(page, f"rhythmus-{suffix(view)}")
        picker.locator('[data-interval="monthly"]').click()
        expect(picker.get_by_label("Tag im Monat")).to_be_visible()
        # No word is wider than its segment.
        assert picker.locator(".wc-segment").evaluate_all("all => all.every(one => one.scrollWidth <= one.clientWidth)")
        shot(page, f"rhythmus-monatlich-{suffix(view)}")
    finally:
        context.close()
