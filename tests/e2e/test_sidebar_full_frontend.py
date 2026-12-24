"""The sidebar with a lot in it at once: 300 chats, six projects, five folders
on the computer, eight tasks and Watches (docs/connect.md "Die Leiste am Chat")."""
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import MAC, Computer, _iso, _json, chat_row, device, open_app, phase4_server, shot, suffix  # noqa: F401
from test_connect_tasks_frontend import TASKS, task
from test_watch_review_fixes_frontend import _watch, _watch_routes

WIDE, WIDE_DARK, TALL, TALL_DARK, SMALL = (1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark"), (320, 568, "light")
VIEWS = pytest.mark.parametrize("view", [WIDE, WIDE_DARK, TALL, TALL_DARK, SMALL],
                                ids=lambda view: suffix(view) + ("-klein" if view[0] == 320 else ""))
PROJECTS = [("p_umzug0000001", "Umzug nach Leipzig"), ("p_steuer000002", "Steuer 2026"), ("p_shop00000003", "Rösterei Nord"),
            ("p_garten000004", "Garten"), ("p_master000005", "Masterarbeit"), ("p_reise0000006", "Portugal im Mai")]
FOLDERS = [("aaaaaaaaaaa1", "roesterei-shop"), ("aaaaaaaaaaa2", "masterarbeit"), ("aaaaaaaaaaa3", "Steuer"),
           ("aaaaaaaaaaa4", "wetterstation"), ("aaaaaaaaaaa5", "Fotos 2026")]
SUBJECTS = ["Mietvertrag", "Kaution", "Umzugsfirma", "Nebenkosten", "Balkonkraftwerk", "Wärmepumpe", "Hausrat", "Steuererklärung",
            "Bewerbung", "Kündigung", "Nachtzug", "Lissabon", "Fahrrad", "Küche", "Laufplan", "Impfungen", "Hochbeet", "Rasen",
            "Literaturliste", "Umfrage", "Statistik", "Kaffeesorten", "Versand", "Impressum", "Warenkorb"]
DOING = ["prüfen", "vergleichen", "planen", "kürzen", "ausrechnen", "zusammenfassen", "als Liste", "für nächste Woche"]


def title(number):
    return f"{SUBJECTS[number * 7 % len(SUBJECTS)]} {DOING[number * 3 % len(DOING)]}"


def age(number):
    """The newest within hours, then thinner: about five months for the whole list."""
    return timedelta(minutes=25 + number * 38 + number * number * 11)


class Full(Computer):
    """180 chats at consens and 120 on the computer, both in pages. `filed`:
    which of the computer's chats stand in a project."""

    def __init__(self, filed=(), online=True):
        now = datetime.now(timezone.utc)
        at = [(now - age(number)).isoformat() for number in range(300)]
        own = [number for number in range(300) if number % 5 in (1, 3)]
        saved = [chat_row(0x5000 + number, title(number), timestamp=at[number], model_label="Claude Opus 5.6",
                          project_id=PROJECTS[number // 5 % 6][0] if number % 5 == 0 else None) for number in range(300) if number not in own]
        saved[12].update(pinned=True, pinned_at=_iso(days=-9))
        chats = [chat_row(number + 1, title(number), timestamp=at[number], provider="claude" if number % 3 else "chatgpt",
                          **({"project": {"id": FOLDERS[number // 10 % 5][0], "name": FOLDERS[number // 10 % 5][1], "access": "folder"}}
                             if number % 5 == 1 else {})) for number in own]
        super().__init__({**device(online=online), "chats": 1}, chats=chats, saved=saved)
        self.projects = [{"id": id, "name": name, "created_at": _iso(days=-40), "instructions": index < 2}
                         for index, (id, name) in enumerate(reversed(PROJECTS))]
        self.filed = dict(filed)
        self.moves = []

    def routes(self):
        return {**super().routes(), re.compile(r"^https?://[^/]+/bookmarks\?"): self.first,
                re.compile(r"^https?://[^/]+/projects(/|$)"): self.project}

    @staticmethod
    def page_of(rows, query):
        start = int(query.get("cursor", ["0"])[0] or 0)
        end = start + int(query.get("limit", ["35"])[0])
        return {"bookmarks": rows[start:end], "has_more": end < len(rows), "next_cursor": str(end) if end < len(rows) else None}

    def first(self, route):
        query = parse_qs(urlsplit(route.request.url).query)
        more = {} if query.get("cursor") else {"projects": self.projects, "plan_chats": self.filed, "pinned": [row for row in self.saved if row["pinned"]]}
        return _json(route, {"status": "success", "pinned": [], **self.page_of(self.saved, query), **more})

    def project(self, route):
        parts = urlsplit(route.request.url).path.split("/")
        return _json(route, {"status": "success", "bookmarks": [row for row in self.saved if row.get("project_id") == parts[2]]})

    def reach(self, route):
        parts = urlsplit(route.request.url)
        if parts.path.endswith(f"/{MAC}/bookmarks") and self.devices[0]["online"]:
            return _json(route, {"status": "success", "pinned": [], **self.page_of(self.chats, parse_qs(parts.query))})
        return super().reach(route)


def at_work(computer):
    """Eight running or in line, one that failed and one that asks."""
    rows = [row for row in computer.chats if "project" not in row or row["project"]["access"] == "own"]
    states = ["running"] * 6 + ["queued"] * 2 + ["failed", "asking"]
    found = []
    for index, state in enumerate(states):
        row = rows[index]
        found.append(task(int(row["id"], 16), row["title"], "running" if state == "asking" else state, row["provider"], since=_iso(minutes=-3 - index * 7),
                          **({"waiting": True} if state == "asking" else {}),
                          **({"code": "limit_reached", "resets_at": _iso(hours=1)} if state == "failed" else {})))
    return found


def full_app(browser, server, view, computer, opened=("p_umzug0000001",), tasks=None):
    import json
    watches = {"watches": [_watch("w1", "Mietspiegel Leipzig", unread=True), _watch("w2", "Bahnpreise Porto"), _watch("w3", "Röstmaschinen gebraucht")], "calls": []}
    before = (f"window.__firstTasks = {json.dumps(at_work(computer) if tasks is None else tasks)};{TASKS}"
              f"localStorage.setItem('projects_open', {json.dumps(json.dumps(list(opened)))});")
    context, page = open_app(browser, server, computer, view, before=before, extra=lambda page: _watch_routes(page, watches))
    if view[0] < 700:
        page.locator("#toggleSidebarButton").click()
    expect(page.locator("#bookmarksContainer .chat-project").first).to_be_visible()
    page.wait_for_timeout(900)
    return context, page


def outline(page):
    """The visible lines of the list as (kind, words)."""
    return page.evaluate("""() => [...document.querySelectorAll('#bookmarksContainer > *')].filter(node => node.getClientRects().length).map(node => [
      node.matches('.chat-list-heading') ? 'heading' : node.matches('.connect-folder') ? 'folder' : node.matches('.chat-project') ? 'project'
        : node.matches('.bookmark') ? (node.classList.contains('in-project') ? 'inside' : 'chat') : 'other',
      (node.querySelector('.chat-project-name, p')?.textContent || node.textContent).trim()])""")


@VIEWS
def test_the_full_sidebar(browser, phase4_server, view):
    computer = Full(filed={f"{number + 1:032x}": PROJECTS[number % 6][0] for number in (3, 8, *range(53, 120, 5))})
    context, page = full_app(browser, phase4_server, view, computer)
    try:
        lines = outline(page)
        print("\n".join(f"{kind:8}{words}" for kind, words in lines[:60]))
        name = suffix(view) + ("-klein" if view[0] == 320 else "")
        shot(page, f"leiste-voll-{name}")
        scroller = page.locator(".sidebar-content")
        scroller.evaluate("el => { el.scrollTop = el.clientHeight * 0.9; }")
        shot(page, f"leiste-voll-weiter-{name}")
    finally:
        context.close()
