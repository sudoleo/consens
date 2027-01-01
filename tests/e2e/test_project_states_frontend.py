"""The page of a project in every state it can be in, at a glance: what stands
there, what does not, and the pictures of it (AGENT_SCREENSHOTS). How a
project comes to be: test_project_page_real.py. What one row does:
test_project_feed_frontend.py."""
import json
import os
import re
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import expect
from test_connect_access import PLAIN
from test_connect_frontend import _iso, _json, chat_row, open_app, phase4_server, turn  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import TASKS, task
from test_sidebar_projects_frontend import Scene

ID, LEAD, FIRST = "p_roesterei001", 0x700, 0x701
NAME = "Rösterei am Markt"
LONG_NAME = "Sanierung der Ferienwohnung in Garmisch-Partenkirchen einschließlich Einspeisevergütungsabrechnung"
QUESTION = {**PLAIN, "request": "Auf der Seite steht noch Google Analytics. Nutzt ihr das noch?", "choices": ["Ja, behalten", "Nein, entfernen"]}
STEPS = [{"kind": "tool", "name": "vm_write_file", "status": "running", "path": "warenkorb/versand.js"}, {"kind": "tool", "name": "vm_run", "status": "running", "command": "npm test"},
         {"kind": "tool", "name": "web_search", "status": "running", "queries": ["Versandkosten Kaffee Österreich"]}, {"kind": "tool", "name": "vm_write_file", "status": "running", "path": "start/kopf.css"}, None]
AT_WORK = ["Versandkosten im Warenkorb", "Newsletter-Anmeldung reparieren", "Preise für Österreich recherchieren", "Kopfbild der Startseite", "Öffnungszeiten zu Ostern"]
WAITS = ["Datenschutzseite prüfen", "Produktfotos verkleinern", "Rechnungen als PDF", "Bewertungen einbauen"]
RESULTS = [("Startseite neu gestalten", "Die Startseite zeigt jetzt zuerst die drei neuen Röstungen, darunter die Öffnungszeiten. Auf dem Handy lädt sie in 0,9 Sekunden statt in 3,1."),
           ("Alte Links umleiten", "Alle 14 alten Adressen führen jetzt auf die richtige Seite."), ("Texte zur Röstung", "Drei Texte stehen, jeder unter 80 Wörtern."),
           ("Kontaktformular testen", "Die Mails kommen an, auch mit Anhang bis 10 MB."), ("Schriften lokal laden", "Es geht nichts mehr an Google Fonts.")]
MANY = [(f"{what} {where}", f"{done} {where} ist fertig und geprüft.") for where in ("Startseite", "Warenkorb", "Kasse", "Impressum", "Produktseite")
        for what, done in (("Fotos für", "Das Fotoset für"), ("Texte für", "Der Text für"), ("Farben für", "Die Farbwahl für"), ("Abstände für", "Das Raster für"))]


def picture(number):
    """A page on a screen, a phone or a photo, told apart by their colours."""
    wide, high = [(1200, 750), (780, 1200), (1200, 900)][number % 3]
    warm = [(176, 74, 38), (62, 98, 84), (52, 74, 120), (150, 112, 40)][number % 4]
    image = Image.new("RGB", (wide, high), (250, 248, 244))
    draw = ImageDraw.Draw(image)
    if number % 3 == 2:
        for y in range(high):
            share = y / high
            draw.line((0, y, wide, y), fill=tuple(round(part * (1 - share) + 236 * share) for part in warm))
        draw.ellipse((wide * .34, high * .3, wide * .66, high * .74), fill=(248, 240, 228))
    else:
        draw.rectangle((0, 0, wide, 92), fill=warm)
        draw.rounded_rectangle((44, 36, 260, 56), 8, fill=(255, 250, 240))
        draw.rounded_rectangle((44, 150, wide - 44, 150 + high * .3), 22, fill=tuple(round(part * .4 + 150) for part in warm))
        for row in range(5):
            top = 150 + high * .3 + 46 + row * 52
            draw.rounded_rectangle((44, top, wide - 80 - row * 90 % 300, top + 18), 8, fill=(208, 203, 194))
    out = BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


def shown(number):
    wide, high = [(1200, 750), (780, 1200), (1200, 900)][number % 3]
    return {"id": f"{number:032x}", "width": wide, "height": high, "title": ""}


class Project(Scene):
    """One project of the person's own whose chats are on their computer; `kind`: the state it is in."""

    def __init__(self, kind):
        self.called, self.placed, self.work, self.rows, self.holds = NAME, {}, [], [], {}
        self.next, self.beside = FIRST, []
        getattr(self, kind)()
        super().__init__(extra=self.rows)
        # Behind the page lies the project chat with what was said there.
        self.turns.update({f"{LEAD:032x}": [turn(0x1, "Mach die Website bereit für den Frühling.", "Ich habe die Aufgaben verteilt.", plan="claude")]})
        self.turns.update({row["id"]: [turn(int(row["id"], 16), row["title"], row["gist"], plan="claude")] for row in self.rows if row["id"] != f"{LEAD:032x}" and row.get("gist")})
        self.projects = [{"id": ID, "name": self.called, "instructions": False, "created_at": _iso(days=-9)}, *self.beside, *self.projects]

    def lead(self, gist, title="Website für den Frühling", state="", **at):
        self.rows.append(chat_row(LEAD, title, provider="claude", timestamp=_iso(**at), coordinates=True, orders=[{"id": "o1", "text": "Alles für den Frühling"}], order="o1", gist=gist))
        self.placed[f"{LEAD:032x}"] = ID
        if state:
            self.work.append(task(LEAD, title, state, gist=gist, since=_iso(minutes=-20)))

    def give(self, title, state="done", gist="", *, live=False, provider="claude", pictures=(), updates=(), told=None, **at):
        number, self.next = self.next, self.next + 1
        own = {"by": f"{LEAD:032x}", "serves": ["o1"], "begun": _iso(minutes=-30), "state": state}
        if pictures:
            own["pictures"] = list(pictures)
        if updates:
            own["updates"] = list(updates)
        self.rows.append(chat_row(number, title, provider=provider, timestamp=_iso(**(at or {"minutes": -self.next % 50})), gist=gist, task=own))
        self.placed[f"{number:032x}"] = ID
        if live or state != "done":
            self.work.append(task(number, title, state if not told or "waiting" not in told else "running", provider=provider, **({"gist": gist} if gist else {}), **(told or {})))
        return number

    def leer(self):
        pass

    def ohne(self):
        """Nobody hands out tasks here: chats like any other, the first of which is where it began."""
        for number, title, gist, at in ((LEAD, "Test des neuen Projekts", "Womit fangen wir an?", -9), (FIRST, "Zweiter Versuch", "Deine Nachricht ist da.", -5)):
            self.rows.append(chat_row(number, title, provider="claude", timestamp=_iso(minutes=-1 if number == LEAD else at), began=_iso(minutes=at), gist=gist))
            self.placed[f"{number:032x}"] = ID

    def eine(self):
        self.lead("Ich habe eine Aufgabe verteilt und melde mich, sobald sie fertig ist.", minutes=-4, state="running")
        self.give(AT_WORK[0], "running", minutes=-4, told={"step": STEPS[0], "since": _iso(minutes=-4)})

    def viele(self):
        self.lead("Neun Aufgaben sind verteilt, drei sind schon fertig.", minutes=-9, state="running")
        for index, title in enumerate(AT_WORK):
            self.give(title, "running", provider="chatgpt" if index % 2 else "claude", minutes=-3 - index, told={"step": STEPS[index], "since": _iso(minutes=-3 - 4 * index)})
        for index, title in enumerate(WAITS):
            self.give(title, "queued", minutes=-2, told={"since": _iso(minutes=-index - 1), "short": ["easy", "folder", "memory", ""][index]})
        for index, (title, gist) in enumerate(RESULTS[:3]):
            self.give(title, gist=gist, minutes=-12 - 9 * index, live=index == 0, pictures=[shown(index)] if index == 0 else [])

    def frage(self):
        self.lead("Vier Aufgaben sind verteilt.", minutes=-9, state="running")
        asks = self.give(WAITS[0], "running", minutes=-2, told={"waiting": True, "asks": QUESTION["request"], "ask": QUESTION["id"], "since": _iso(minutes=-6)})
        self.holds[f"{asks:032x}"] = QUESTION
        for index in range(2):
            self.give(AT_WORK[index], "running", minutes=-3, told={"step": STEPS[index], "since": _iso(minutes=-5 - index)})
        self.give(*RESULTS[0][:1], gist=RESULTS[0][1], minutes=-14, live=True, pictures=[shown(0)])
        self.give(*RESULTS[1][:1], gist=RESULTS[1][1], minutes=-31)

    def fehler(self):
        self.lead("Drei Aufgaben sind verteilt.", minutes=-40)
        self.give(AT_WORK[0], "failed", minutes=-3, told={"code": "limit_reached", "resets_at": _iso(hours=2), "resumable": True})
        self.give(AT_WORK[2], "failed", minutes=-9, provider="chatgpt", told={"code": "provider_error"})
        self.give(*RESULTS[1][:1], gist=RESULTS[1][1], minutes=-31)
        self.give("Alte Fotos löschen", "stopped", minutes=-50)

    def limit(self):
        """All of it goes on by itself once the plan is free again, and the project chat has said so."""
        self.lead("Zwei Aufgaben sind verteilt. Das Limit ist gerade erreicht.", minutes=-4, state="done")
        for index in range(2):
            self.give(AT_WORK[index], "failed", minutes=-3, told={"code": "limit_reached", "later": _iso(days=3 + index), "resets_at": _iso(days=3 + index)})
        self.give(*RESULTS[1][:1], gist=RESULTS[1][1], minutes=-31)

    def aus(self):
        """The computer is off: nothing of its chats comes."""
        self.lead("Zwei Aufgaben sind verteilt.", minutes=-9)
        self.give(AT_WORK[0], "running", minutes=-4)
        self.give(*RESULTS[1][:1], gist=RESULTS[1][1], minutes=-31)
        self.work = []

    def fertig(self):
        self.lead("Alle vier Aufgaben sind fertig. Die Startseite ist neu, die alten Links führen ans Ziel und das Kontaktformular kommt an.", minutes=-22, state="done")
        for index, (title, gist) in enumerate(RESULTS[:4]):
            self.give(title, gist=gist, minutes=-30 - 7 * index, live=index < 2, pictures=[shown(index)] if index % 2 == 0 else [], provider="chatgpt" if index % 2 else "claude")

    def zwanzig(self):
        for index, (title, gist) in enumerate(MANY):
            self.give(title, gist=gist, pictures=[shown(index)], provider="chatgpt" if index % 3 else "claude", hours=-1 - index * 7,
                      updates=[{"id": f"u{index}", "at": _iso(hours=-2 - index * 7), "text": "Ein erster Entwurf steht.", "pictures": []}] if index < 3 else [])
        self.lead("Alle zwanzig Aufgaben sind fertig.", hours=-9)

    def lang(self):
        self.called = LONG_NAME
        self.lead("Die Kostenaufstellung liegt vor.", title="Koordination der Sanierungsarbeiten und Behördenschriftverkehr", minutes=-9, state="running")
        self.give("Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung nachschlagen und in einfacher Sprache zusammenfassen", "running", minutes=-3,
                  told={"step": {"kind": "tool", "name": "web_search", "status": "running", "queries": ["Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung Bayern Zusammenfassung"]}, "since": _iso(minutes=-73)})
        self.give("Photovoltaikanlagenförderungsantrag vorbereiten", "queued", minutes=-3, told={"short": "easy"})
        self.give("Handwerkerangebote für Badezimmerrenovierung und Fußbodenheizungsinstallation vergleichen", live=True, minutes=-12, pictures=[shown(1)],
                  gist="Drei Angebote liegen vor. Das günstigste kostet 18.400 €, enthält aber keine Entsorgung; mit Entsorgung liegt der Betrieb aus Farchant mit 19.950 € vorn und kann im…")

    def kacheln(self):
        """All projects at once: one asks, one works, one waits, one is done, one has a long name."""
        self.frage()
        for number, (name, state, titles) in enumerate([("Umzug nach Leipzig", "running", ["Umzugsfirmen vergleichen", "Nachsendeauftrag vorbereiten", "Halteverbot beantragen"]),
                                                        ("Gartenfest", "queued", ["Zelt anfragen"]), ("Steuer 2026", "done", ["Belege sortieren"]), (LONG_NAME, "", ["Angebote einholen"])]):
            project = f"p_kachel{number:06d}"
            self.beside.append({"id": project, "name": name, "instructions": False, "created_at": _iso(days=-9)})
            for title in titles:
                self.next += 1
                self.rows.append(chat_row(self.next, title, provider="claude", timestamp=_iso(hours=-3 - number), gist="Alle 41 Belege sind sortiert."))
                self.placed[f"{self.next:032x}"] = project
                if state:
                    self.work.append(task(self.next, title, state, gist="Alle 41 Belege sind sortiert."))

    def routes(self):
        return {**super().routes(), re.compile(r"^https?://[^/]+/bookmarks\?"): lambda route: _json(route, {
            "status": "success", "bookmarks": self.saved, "pinned": [], "has_more": False, "next_cursor": None, "projects": self.projects, "plan_chats": self.placed})}

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if found := re.search(r"/([0-9a-f]{30}[0-9a-f]{2})$", path):
            if "files" in path or "pictures" in path:
                return route.fulfill(content_type="image/png", body=picture(int(found[1], 16)))
        if path.endswith("/archive"):
            chat = next(row for row in self.rows if row["id"] in path)
            return _json(route, {"status": "success", "bookmark": {**chat, "archived": json.loads(route.request.post_data)["archived"]}})
        for chat, hold in self.holds.items():
            if chat in path and path.endswith("/conversation"):
                return _json(route, {"status": "success", "chat_id": chat, "turns": [], "has_more": False, "next_cursor": None,
                                     "running": {"client_request_id": f"req-{int(chat, 16)}", "question": "Prüfe die Datenschutzseite.", "hold": {**hold, "at": _iso()}}})
        return super().reach(route)


# The sentence, what is asked, what is at work, the counts, and the results in sight.
STATES = {
    "leer": ("", 0, 0, [], 0),
    "eine": ("Eine Aufgabe arbeitet", 0, 1, [], 0),
    "viele": ("5 Aufgaben arbeiten", 0, 3, ["2 weitere", "4 warten", "3 fertig"], 3),
    "frage": ("2 Aufgaben arbeiten, eine braucht dich", 1, 2, ["2 fertig"], 2),
    "fehler": ("2 Aufgaben brauchen dich", 2, 0, ["1 fertig", "1 nicht fertig"], 1),
    "limit": (re.compile(r"^Limit erreicht, weiter geht es am \w+ um \d\d:\d\d$"), 0, 0, ["2 warten", "1 fertig"], 1),
    "aus": (re.compile(" ist nicht erreichbar$"), 0, 0, [], 0),
    "fertig": (re.compile("^Alles fertig seit "), 0, 0, ["4 fertig"], 5),
    "zwanzig": (re.compile("^Alles fertig seit "), 0, 0, ["20 fertig"], 5),
    "lang": ("Eine Aufgabe arbeitet", 0, 1, ["1 wartet", "1 fertig"], 1),
}
VIEWS = {"mac-hell": (1280, 900, "light"), "mac-dunkel": (1280, 900, "dark"), "handy-hell": (390, 844, "light"), "handy-dunkel": (390, 844, "dark")}


def opened(browser, server, kind, view, path=f"/app/project#{ID}"):
    computer = Project(kind)
    computer.devices[0]["online"] = kind != "aus"
    context, page = open_app(browser, server, computer, VIEWS[view], before=f"window.__firstTasks = {json.dumps(computer.work)};{TASKS}", handheld=VIEWS[view][0] < 700, path=path)
    page.wait_for_function("() => App.connectTasks?.connected?.() && App.connectTasks.heard()")
    return context, page


def snap(page, name, whole=False):
    if folder := os.environ.get("AGENT_SCREENSHOTS"):
        Path(folder).mkdir(parents=True, exist_ok=True)
        page.wait_for_timeout(700)
        page.screenshot(path=str(Path(folder) / f"projekt-{name}.png"), full_page=whole)


@pytest.mark.parametrize("view", VIEWS)
@pytest.mark.parametrize("kind", STATES)
def test_the_page_of_a_project_in_every_state(browser, phase4_server, kind, view):  # noqa: F811
    context, page = opened(browser, phase4_server, kind, view)
    try:
        expect(page.locator("#projectPageTitle")).to_have_text(LONG_NAME if kind == "lang" else NAME)
        says, asks, works, counts, results = STATES[kind]
        standing = page.locator("#projectPageStanding")
        expect(standing).to_have_text(says) if says else expect(standing).to_be_hidden()
        expect(page.locator("#projectPageAsks > *")).to_have_count(asks)
        expect(page.locator("#projectPageWorking > li")).to_have_count(works)
        expect(page.locator(".project-counts button:visible")).to_have_text(counts)
        expect(page.locator(".project-results > li")).to_have_count(results)
        if kind in ("viele", "frage") and view.startswith("mac"):
            # What is at work and the counts are in sight at once, also below an open question.
            foot = page.locator(".input-section .chat-input-container").bounding_box()["y"]
            shown = [page.locator(part).first.bounding_box() for part in ("#projectPageWorking > li", ".project-counts")]
            assert all(box["y"] + box["height"] <= foot for box in shown), (shown, foot)
        # What is at work stands over what came before; the counts of what is over stand last.
        if kind in ("viele", "fertig"):
            tops = [page.locator(part).bounding_box()["y"] for part in (".project-counts", "#projectPageLatest")]
            assert (tops == sorted(tops)) == (kind == "viele"), tops
        page.wait_for_timeout(900)
        # No part stands there without content.
        assert page.evaluate("""() => [...document.querySelectorAll('#projectPageInner section, #projectPageInner ul')]
          .filter(one => one.checkVisibility() && one.getBoundingClientRect().height && !one.innerText.trim() && !one.querySelector('img')).map(one => one.id)""") == []
        snap(page, f"nachher-{kind}-{view}")
        if kind == "frage":
            # The picture is small enough to leave room, and a press on it shows it large. Back leads to the page.
            page.locator("#projectPageNewest .agent-vm-picture-open").click()
            large = page.locator("dialog[open] img, [role=dialog]:visible img").first
            expect(large).to_be_visible()
            page.wait_for_timeout(600)
            assert large.bounding_box()["width"] >= page.locator("#projectPageNewest img").bounding_box()["width"]
            snap(page, f"nachher-bild-gross-{view}")
            page.keyboard.press("Escape")
            expect(large).to_be_hidden()
            expect(page.locator("#projectPageTitle")).to_be_visible()
        fits = "document.documentElement.scrollWidth <= document.documentElement.clientWidth"
        assert page.evaluate(fits)
        # What the project chat says meanwhile is only a dot at the way to it.
        way = page.locator("#projectPageChat")
        if way.is_visible():
            expect(way).to_have_accessible_name("Projektchat öffnen, neue Antwort" if kind == "limit" else "Projektchat öffnen")
        if kind == "viele":
            # A step without words of its own is not mentioned.
            expect(page.locator("#projectPageInner")).not_to_contain_text("an einem Schritt")
            # Only what a full memory or going easy holds back can be begun at once.
            page.locator("#projectPageWait").click()
            expect(page.locator("#projectPageWaiting > li")).to_have_count(3)
            page.locator("#projectPageAll").click()
            expect(page.locator("#projectPageWaiting > li")).to_have_count(4)
            expect(page.locator("#projectPageWaiting .project-entry-start:visible")).to_have_text(["Trotzdem starten", "Trotzdem starten"])
            page.locator("#projectPageWait").scroll_into_view_if_needed()
            snap(page, f"nachher-wartende-{view}")
        if kind == "zwanzig":
            page.locator("#projectPageMore").click()
            expect(page.locator(".project-results > li")).to_have_count(21)
            expect(page.locator("#projectPageMore")).to_be_hidden()
            # One row for each task, and none of what was over with its result.
            names = page.locator(".project-results .project-from-name").all_text_contents()
            assert len(set(names)) == 21, names
            assert not [words for words in page.locator(".project-results").all_text_contents() if "Ein erster Entwurf steht." in words]
        if kind == "lang":
            page.set_viewport_size({"width": 320, "height": 640})
            assert page.evaluate(fits)
            snap(page, f"nachher-lang-320-{view}")
    finally:
        context.close()


@pytest.mark.parametrize("view", VIEWS)
def test_what_is_over_can_be_settled_and_the_newest_takes_a_reaction(browser, phase4_server, view):  # noqa: F811
    context, page = opened(browser, phase4_server, "zwanzig", view)
    archived, mouse = [], view.startswith("mac")
    try:
        page.on("request", lambda request: archived.append(json.loads(request.post_data)["archived"]) if request.url.endswith("/archive") else None)
        results = page.locator(".project-results > li .project-from-name")
        expect(results.nth(3)).to_be_visible()
        first, second, main, third = results.all_text_contents()[:4]
        row = lambda name: page.locator(".project-results > li", has=page.get_by_text(name, exact=True))
        # The project chat is the field at the foot, and nobody puts that away by the way.
        expect(row(main).locator(".project-entry-ways > button")).to_have_count(0)
        # A finger cannot point at a row, so its check is always there.
        check = row(third).locator(".project-entry-settle")
        expect(check).to_have_accessible_name(f"„{third}“ als erledigt markieren")
        expect(check).to_have_css("opacity", "0" if mouse else "1")
        if mouse:
            row(third).hover()
            expect(check).to_have_css("opacity", "1")
        # What has a picture stands like what has none, and no sign lies on the words or the time of its row.
        lefts = page.locator(".project-results > li .project-from-name").evaluate_all("nodes => nodes.map(node => Math.round(node.getBoundingClientRect().left))")
        assert len(set(lefts)) == 1, lefts
        assert page.evaluate("""() => [...document.querySelectorAll('.project-results > li')].filter(one => {
          const signs = [...one.querySelectorAll('.project-entry-ways > button')].map(node => node.getBoundingClientRect());
          return ['.project-entry-time', '.project-entry-words', '.project-from-name'].some(part => { const node = one.querySelector(part), range = document.createRange(); range.selectNodeContents(node);
            const box = node.getBoundingClientRect(), text = range.getBoundingClientRect(), right = Math.min(box.right, text.right);
            return text.width && signs.some(sign => sign.left + 7 < right && sign.right > box.left && sign.top + 7 < text.bottom && sign.bottom - 7 > text.top); });
        }).map(one => one.innerText)""") == []
        snap(page, f"erledigen-{view}")
        expect(page.locator(".project-entry-react")).to_have_count(1)

        press = lambda node: node.click() if mouse else node.tap()
        press(check)
        expect(row(third)).to_have_count(0)
        snap(page, f"erledigt-{view}")
        press(page.get_by_role("button", name="Rückgängig"))
        expect(row(third)).to_have_count(1)
        assert archived == [True, False]
        # The newest goes, and the next one takes its place, large and with what one can do with it.
        press(row(first).locator(".project-entry-settle"))
        expect(page.locator("#projectPageNewest .project-from-name")).to_have_text(second)
        expect(page.locator("#projectPageNewest .project-entry-ways > button")).to_have_count(2)

        pill = page.locator(".project-entry-react")
        pill.hover() if mouse else pill.tap()
        bar = page.locator(".agent-reactions")
        expect(bar).to_be_visible()
        page.wait_for_timeout(400)
        snap(page, f"reagieren-{view}")
        press(bar.get_by_text("👍"))
        expect(pill).to_have_attribute("data-mark", "👍")
        snap(page, f"reagiert-{view}")
    finally:
        context.close()


@pytest.mark.parametrize("view", VIEWS)
def test_all_projects_at_a_glance(browser, phase4_server, view):  # noqa: F811
    context, page = opened(browser, phase4_server, "kacheln", view, "/app/projects")
    try:
        tiles = page.locator("#projectsPage .project-tile")
        # Opened by its address, too, the one that needs somebody stands first.
        expect(tiles.first).to_have_accessible_name(f"{NAME}, Braucht dich")
        expect(tiles.nth(1)).to_have_accessible_name("Umzug nach Leipzig, Arbeitet")
        expect(tiles.nth(2)).to_have_accessible_name("Gartenfest, Wartet")
        expect(tiles.nth(2).locator(".spinner")).to_have_count(0)
        # Up to three tasks each, whose signs stand still.
        assert all(0 < count <= 3 for count in tiles.evaluate_all("tiles => tiles.map(tile => tile.querySelectorAll('.project-tile-line, .project-tile-word').length)"))
        expect(tiles.first.locator(".project-tile-line").first).to_have_attribute("data-is", "needs")
        expect(tiles.locator(".project-tile-tasks .spinner")).to_have_count(0)
        snap(page, f"nachher-kacheln-{view}")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()
