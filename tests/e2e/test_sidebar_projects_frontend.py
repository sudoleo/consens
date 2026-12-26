"""The one list "Projects": the person's own projects and the folders on their
computers (docs/codebase-map.md "Chatliste: Projekte"). Edges are measured."""
import base64
import json
import os
import re
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import expect
from test_connect_access import Station
from test_connect_frontend import MAC, _iso, _json, chat_row, device, open_app, phase4_server  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import TASKS, task
from test_ios_navigation import host, state, tap
from test_kept_start_frontend import _token
from test_touch_layers import lift, swipe

VM = "b1b2c3d4e5f60719"


def folder(char, name, access="folder", **more):
    return {"id": char * 12, "name": name, "access": access, "keyed": True, **more}


CONSENS, SHOP, WEATHER, LONG = folder("a", "consens"), folder("b", "roesterei-shop"), folder("c", "wetterstation"), folder("d", "kundenportal-frontend-neu-2026")
MORE = [folder(char, name) for char, name in zip("ef0123", ["fotos", "steuer", "masterarbeit", "notizen", "podcast", "garten-app"], strict=True)]
TRIP, MOVING = "p_reise0000001", "p_umzug0000002"
OWN = [{"id": TRIP, "name": "Portugal im Mai", "instructions": True},
       {"id": MOVING, "name": "Umzug nach Leipzig mit allem, was dazugehört", "instructions": False}]
HERE = "zeig mir mal kurz wie consens.io aussieht auf neuen Handys"
AT_WORK = "Warenkorb rundet falsch"


def shop_icon():
    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, 63, 63), 14, fill=(176, 74, 38, 255))
    draw.ellipse((18, 12, 46, 52), fill=(255, 240, 225, 255))
    out = BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


class Scene(Station):
    """`kind`: "normal", "viele" (ten folders) or "leer" (no project at all)."""

    def __init__(self, kind="normal", extra=()):
        self.number, chats, saved, self.projects = 0, [], [], []
        if kind != "leer":
            chats += [self.chat(CONSENS, HERE, seconds=-20), self.chat({**CONSENS, "copy": True}, "Seitenleiste aufräumen", "chatgpt", minutes=-30)]
            chats += [self.chat(CONSENS, title, "chatgpt" if index % 2 else "claude", days=-1 - index) for index, title in enumerate(
                ["Ladezeit der Startseite messen", "Favicon für dunkle Tabs", "Mails auf dem Handy prüfen", "Kontomenü kürzen", "Tests schneller machen", "Preise anpassen"])]
            chats += [self.chat(SHOP, AT_WORK, seconds=-50), self.chat(SHOP, "Versandkosten je Land", "chatgpt", days=-3),
                      self.chat(WEATHER, "Regensensor kalibrieren", days=-12), self.chat(LONG, "Anmeldung umbauen", days=-20)]
            self.projects = [{**OWN[0], "created_at": _iso(days=-9)}, {**OWN[1], "created_at": _iso(days=-5)}]
            saved += [chat_row(0x500, "Vier Tage Lissabon", timestamp=_iso(minutes=-40), project_id=TRIP),
                      chat_row(0x501, "Nachtzug oder Flug", timestamp=_iso(days=-2), project_id=TRIP),
                      chat_row(0x502, "Umzugsfirmen vergleichen", timestamp=_iso(days=-4), project_id=MOVING)]
        if kind == "viele":
            chats += [self.chat(project, f"Etwas in {project['name']}", days=-2 - index) for index, project in enumerate(MORE)]
        chats += [self.chat(None, "Balkonkraftwerk ausrechnen", "chatgpt", seconds=-15), self.chat(None, "Kündigung schreiben", days=-1, hours=-1), *extra]
        saved += [chat_row(0x600 + index, title, timestamp=_iso(**at)) for index, (title, at) in enumerate([
            ("Wärmepumpe im Altbau", {"seconds": -10}), ("Welche Kaffeemühle passt zu einer Siebträgermaschine?", {"seconds": -70}), ("Laufplan für zehn Kilometer", {"days": -1}),
            ("Hochbeet bepflanzen", {"days": -3}), ("Bewerbung kürzen", {"days": -5}), ("Impfungen für Kenia", {"days": -16})])]
        super().__init__({**device(), "access": 1, "copies": 1, "chats": 1}, chats=chats, saved=saved,
                         folders=[{"id": item["id"], "name": item["name"], "place": "Projekte"} for item in [CONSENS, SHOP, WEATHER, LONG, *MORE]])

    def chat(self, project, title, provider="claude", **at):
        self.number += 1
        return chat_row(self.number, title, provider=provider, timestamp=_iso(**at), **({"project": project} if project else {}))

    def list(self, key):
        return {**super().list(key), "folder_icons": True}

    def routes(self):
        return {**super().routes(), re.compile(r"^https?://[^/]+/bookmarks\?"): lambda route: _json(route, {
            "status": "success", "bookmarks": self.saved, "pinned": [], "has_more": False, "next_cursor": None, "projects": self.projects, "plan_chats": {}}),
            re.compile(r"^https?://[^/]+/projects(/|$)"): lambda route: _json(route, {"status": "success", "bookmarks": [
                row for row in self.saved if row.get("project_id") == urlsplit(route.request.url).path.split("/")[2]]})}

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if not path.endswith("/icon"):
            return super().reach(route)
        assert self.check("POST /access/" + path.split("/access/")[1], route.request.post_data_json) is None
        png = Path("static/favicon-dark.png" if route.request.post_data_json["dark"] else "static/favicon.png").read_bytes() if CONSENS["id"] in path \
            else shop_icon() if SHOP["id"] in path else b""
        return _json(route, {"image": "data:image/png;base64," + base64.b64encode(png).decode() if png else ""})


def snap(page, name):
    """Only the list, so that a hair's breadth can be seen."""
    folder = os.environ.get("AGENT_SCREENSHOTS")
    if not folder:
        return
    Path(folder).mkdir(parents=True, exist_ok=True)
    page.wait_for_timeout(400)
    clip = {} if page.viewport_size["width"] < 700 else {"clip": {"x": 0, "y": 0, "width": page.locator(".sidebar").bounding_box()["width"] + 40, "height": page.viewport_size["height"]}}
    page.screenshot(path=f"{folder}/{name}.png", **clip)


VIEWS = {"schmal-hell": ((1440, 900, "light"), 260), "schmal-dunkel": ((1440, 900, "dark"), 0), "breit-hell": ((1440, 900, "light"), 380),
         "handy-hell": ((390, 844, "light"), 0), "handy-dunkel": ((390, 844, "dark"), 0)}


def scene(browser, server, name="schmal-dunkel", computer=None, *, app=None):
    """`app` is the view of the iPhone app, whose own bar opens the list as History."""
    view, width = (app, 0) if app else VIEWS[name]
    computer = computer or Scene()
    work = [task(int(row["id"], 16), row["title"], provider=row["provider"], since=_iso(minutes=-3)) for row in computer.chats if row["title"] == AT_WORK]
    before = (f"window.__firstTasks = {json.dumps(work)};{TASKS}" + (f"localStorage.setItem('sidebar_width', '{width}');" if width else "")
              + f"if (!sessionStorage.begun) {{ sessionStorage.begun = 1; localStorage.setItem('projects_open', JSON.stringify(['{TRIP}'])); }}")
    def island(page):
        page.context.new_cdp_session(page).send("Emulation.setSafeAreaInsetsOverride", {"insets": {"top": 59, "bottom": 34}})

    context, page = open_app(browser, server, computer, view, before=(host() if app else "") + before, handheld=view[0] < 700, extra=island if app else None)
    page.wait_for_function("id => App.connectAccess.of(id)", arg=MAC)
    if app:
        page.wait_for_function("() => bar.length")
        tap(page, "history")
        state(page, "history")
    elif view[0] < 700:
        page.locator("#toggleSidebarButton").click()
    expect(page.locator("#bookmarksContainer > .bookmark:visible").first).to_be_visible()
    page.wait_for_timeout(700)
    return context, page


def project(page, name):
    return page.locator("#bookmarksContainer > .chat-project", has=page.get_by_text(name, exact=True))


def chat(page, title):
    return page.locator("#bookmarksContainer > .bookmark", has_text=title)


def names(page):
    return page.locator("#bookmarksContainer > .chat-project:visible .chat-project-name").all_text_contents()


def group(page, title):
    """The heading a loose chat stands under, or the project."""
    return chat(page, title).evaluate("""row => { let node = row;
      while ((node = node.previousElementSibling)) if (!node.hidden && node.matches(row.matches('.in-project') ? '.chat-project' : '.chat-list-heading')) return node.innerText.trim(); }""")


MEASURE = """() => [...document.querySelectorAll('#bookmarksContainer > :is(.bookmark, .chat-project, .chat-project-empty, .chat-projects-more)')]
  .filter(node => node.getClientRects().length).map(node => {
    const words = node.querySelector('.chat-project-name, .chat-project-more-word, p') || node, range = document.createRange();
    range.selectNodeContents(words);
    const box = node.getBoundingClientRect(), text = range.getBoundingClientRect(), style = getComputedStyle(node);
    const kind = node.matches('.chat-project, .chat-projects-more') ? 'project' : node.matches('.in-project, .chat-project-empty') ? 'inside' : 'loose';
    return { kind, words: words.textContent, left: box.left, right: box.right, height: box.height, start: text.left,
      lines: Math.round(text.height / parseFloat(getComputedStyle(words).lineHeight)), size: style.fontSize, surface: style.backgroundColor }; })"""


@pytest.mark.parametrize("name", VIEWS)
def test_projects_and_chats_are_rows_of_one_list(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        snap(page, f"liste-{name}")
        assert names(page) == ["consens", "roesterei-shop", "Portugal im Mai", "Umzug nach Leipzig mit allem, was dazugehört", "wetterstation", "kundenportal-frontend-neu-2026"]
        rows = page.evaluate(MEASURE)
        assert {row["kind"] for row in rows} == {"project", "inside", "loose"}
        for part in ("height", "left", "right", "size", "surface"):
            assert len({row[part] for row in rows}) == 1, (part, [(row["words"], row[part]) for row in rows])
        assert {row["lines"] for row in rows} == {1}, rows
        # A chat's title begins exactly below the name of its project.
        edge = {round(row["start"], 1) for row in rows if row["kind"] != "loose"}
        assert max(edge) - min(edge) <= .5, [(row["words"], row["start"]) for row in rows]
        art = page.locator("#bookmarksContainer .chat-project:visible .folder-art").evaluate_all("nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return [box.x + box.width / 2, box.width, box.height]; })")
        assert len({tuple(one) for one in art}) == 1, art
        # Whose plan answers says the chat, not the list.
        assert page.locator("#bookmarksContainer > .bookmark > :is(svg, img)").count() == 0
        assert page.evaluate("() => { const el = document.querySelector('.sidebar-content'); return el.scrollWidth <= el.clientWidth; }")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel"])
def test_the_pointer_brings_arrow_plus_and_menu_and_moves_nothing(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        for title in ("consens", "Umzug nach Leipzig mit allem, was dazugehört", "roesterei-shop"):
            row = project(page, title)
            before = [row.bounding_box(), row.locator(".chat-project-name").bounding_box()]
            row.hover()
            page.wait_for_timeout(250)
            assert [row.bounding_box(), row.locator(".chat-project-name").bounding_box()] == before
            expect(row.locator(".chevron")).to_have_css("opacity", "1")
            expect(row.locator(".folder-art")).to_have_css("opacity", "0")
            snap(page, f"zeiger-{title.split(' ')[0].lower()}-{name}")
        middle = lambda node: (lambda box: (round(box["x"] + box["width"] / 2, 1), round(box["y"] + box["height"] / 2, 1)))(node.bounding_box())
        project(page, "consens").hover()
        ours = [middle(project(page, "consens").locator(part)) for part in (".chat-project-new", ".bookmark-menu-button")]
        chat(page, "Wärmepumpe im Altbau").hover()
        snap(page, f"zeiger-chat-{name}")
        theirs = [middle(chat(page, "Wärmepumpe im Altbau").locator(part)) for part in (".bookmark-settle-button", ".bookmark-menu-button")]
        assert max(abs(one[0] - other[0]) for one, other in zip(ours, theirs, strict=True)) <= .5, (ours, theirs)
        assert len({y for _, y in ours}) == len({y for _, y in theirs}) == 1
        # The keys find the same.
        page.mouse.move(900, 400)
        project(page, "consens").locator(".chat-project-toggle").focus()
        page.keyboard.press("Tab")
        expect(project(page, "consens").locator(".chat-project-new")).to_be_focused()
        expect(project(page, "consens").locator(".chat-project-new")).to_have_css("opacity", "1")
        snap(page, f"tasten-{name}")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel", "handy-hell"])
def test_many_projects_show_the_last_used_and_the_chats_stay_near(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("viele"))
    try:
        first = ["consens", "roesterei-shop", "Portugal im Mai", "fotos", "steuer", "Umzug nach Leipzig mit allem, was dazugehört"]
        assert names(page) == first
        snap(page, f"viele-{name}")
        more = page.locator(".chat-projects-more")
        more.click()
        page.wait_for_timeout(400)
        assert len(names(page)) == 12 and names(page)[:6] == first
        snap(page, f"viele-alle-{name}")
        page.get_by_role("button", name="Weniger anzeigen: Projekte").click()
        page.wait_for_timeout(400)
        assert names(page) == first
        # A project out of sight that has the open chat comes into it.
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{next(row['id'] for row in Scene('viele').chats if row['title'] == 'Etwas in podcast')}")
        if VIEWS[name][0][0] > 700:
            expect(project(page, "podcast")).to_be_visible()
            expect(project(page, "podcast")).to_have_class(re.compile("is-current"))
            snap(page, f"viele-offener-chat-{name}")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-dunkel"])
def test_without_a_project_the_list_has_no_such_group(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("leer"))
    try:
        assert page.locator(".chat-project, .chat-projects-more").count() == 0
        snap(page, f"leer-{name}")
    finally:
        context.close()


def test_a_folder_is_hidden_until_a_chat_begins_there(browser, phase4_server):
    computer = Scene()
    context, page = scene(browser, phase4_server, computer=computer)
    try:
        row = project(page, "roesterei-shop")
        row.hover()
        row.locator(".bookmark-menu-button").click()
        items = page.locator(".bookmark-menu .bookmark-menu-item")
        expect(items).to_have_text(["Neuer Chat", "Projekt ausblenden"])
        snap(page, "menue-ordner")
        items.last.click()
        expect(row).to_have_count(0)
        assert group(page, AT_WORK) == "Heute"
        notice = page.locator("#appToasts .is-shown")
        expect(notice).to_contain_text("roesterei-shop ist ausgeblendet")
        notice.get_by_role("button", name="Rückgängig").click()
        expect(row).to_be_visible()
        assert group(page, AT_WORK).startswith("roesterei-shop")
        row.hover()
        row.locator(".bookmark-menu-button").click()
        items.last.click()
        page.mouse.move(900, 400)
        # AT_WORK can already be visible from storage. Only a fresh row
        # proves that the initial load has ended and again() can run.
        computer.chats.insert(0, computer.chat(None, "Neue Liste vom Mac", seconds=-1))
        page.reload()
        expect(chat(page, "Neue Liste vom Mac")).to_be_visible()
        expect(chat(page, AT_WORK)).to_be_visible()
        expect(row).to_have_count(0)
        computer.chats.insert(0, computer.chat(SHOP, "Neuer Rabattcode", seconds=2))
        page.evaluate("id => App.connectChats.again(id)", MAC)
        expect(row).to_be_visible()
        page.wait_for_timeout(500)
        assert group(page, AT_WORK).startswith("roesterei-shop")
        assert not [line for line in computer.signed if "icon" not in line], "nothing happens on the computer"
        # The menu of an own project keeps what is the person's to change.
        project(page, "Portugal im Mai").hover()
        project(page, "Portugal im Mai").locator(".bookmark-menu-button").click()
        expect(items).to_have_text(["Neuer Chat", "Anweisungen", "Umbenennen", "Projekt löschen"])
        snap(page, "menue-eigenes")
    finally:
        context.close()


def test_equal_names_say_what_tells_them_apart(browser, phase4_server):
    twin, far = folder("9", "consens"), folder("8", "wetterstation")
    computer = Scene()
    computer.folders += [{"id": twin["id"], "name": "consens", "place": "Archiv"}]
    computer.chats.append(computer.chat(twin, "Alte Fassung", seconds=-60))
    computer.devices.append({**device(VM, "Werkstatt-PC"), "access": 1})
    reach = computer.reach

    def both(route):
        if f"/connect/d/{VM}/" not in route.request.url:
            return reach(route)
        if route.request.url.split("?")[0].endswith("/bookmarks"):
            return _json(route, {"status": "success", "bookmarks": [chat_row(0x99, "Windmesser", provider="claude", project=far, timestamp=_iso(seconds=-70))], "pinned": [], "has_more": False, "next_cursor": None})
        return _json(route, {"error": "x", "code": "not_found"}, 404)
    computer.reach = both
    context, page = scene(browser, phase4_server, "schmal-hell", computer)
    try:
        page.locator(".chat-projects-more").click()
        page.wait_for_timeout(400)
        said = page.locator("#bookmarksContainer > .chat-project:visible .chat-project-toggle").evaluate_all("nodes => nodes.map(node => [...node.children].map(part => part.textContent))")
        snap(page, "gleiche-namen-schmal-hell")
        for names_ in (["consens", "Projekte"], ["consens", "Archiv"], ["wetterstation", "MacBook Pro"], ["wetterstation", "Werkstatt-PC"], ["roesterei-shop"]):
            assert names_ in said, said
        assert {row["lines"] for row in page.evaluate(MEASURE)} == {1}
    finally:
        context.close()


@pytest.mark.parametrize("kept", [False, True], ids=["erster-besuch", "wiederkehr"])
def test_nothing_jumps_while_the_list_loads(browser, phase4_server, kept):
    """`kept`: this browser knows who is signed in, so the list stands there before anybody answers."""
    computer = Scene()
    context, page = scene(browser, phase4_server, computer=computer)
    try:
        page.wait_for_function("() => (localStorage.getItem('consensio.planChats.v1') || '').includes('wetterstation')")
        before = page.evaluate(MEASURE)
        if kept:
            page.evaluate("token => localStorage.setItem('id_token', token)", _token())
        page.add_init_script("""window.__seen = []; const look = () => {
          const list = document.querySelector('#bookmarksContainer');
          if (list && list.querySelector('.bookmark') && list.querySelector('.bookmark').getClientRects().length) window.__seen.push(JSON.stringify(
            [...list.children].filter(node => node.getClientRects().length && !node.matches('.bookmarks-skeleton')).map(node => [(node.querySelector('.chat-project-name, p') || node).textContent.trim(), Math.round(node.getBoundingClientRect().top)])));
          requestAnimationFrame(look); }; requestAnimationFrame(look);""")
        page.reload()
        page.wait_for_function("id => App.connectAccess?.of(id)", arg=MAC)
        page.wait_for_timeout(1200)
        seen = [json.loads(line) for line in dict.fromkeys(page.evaluate("() => window.__seen"))]
        assert [row["words"] for row in page.evaluate(MEASURE)] == [row["words"] for row in before]
        last = dict(map(tuple, seen[-1]))
        assert len(seen[0]) == len(seen[-1]), (len(seen), seen[0])
        moved = [(words, top, last[words]) for frame in seen for words, top in frame if words in last and abs(last[words] - top) > 1]
        assert not moved, (len(seen), moved[:8])
    finally:
        context.close()


def test_a_computer_that_is_off_leaves_its_projects_in_place(browser, phase4_server):
    computer = Scene()
    context, page = scene(browser, phase4_server, "schmal-hell", computer)
    try:
        page.wait_for_function("() => (localStorage.getItem('consensio.planChats.v1') || '').includes('wetterstation')")
        before = names(page)
        computer.devices[0]["online"] = False
        page.reload()
        expect(project(page, "consens")).to_have_class(re.compile("is-away"))
        assert names(page) == before
        expect(project(page, "Portugal im Mai")).not_to_have_class(re.compile("is-away"))
        page.wait_for_timeout(500)
        snap(page, "rechner-aus-schmal-hell")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel", "handy-hell"])
def test_only_the_open_chat_has_a_surface(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        phone = VIEWS[name][0][0] < 700
        chat(page, HERE).click()
        page.wait_for_function("() => document.querySelector('.sidebar .bookmark.is-active')")
        if phone:
            page.wait_for_timeout(500)
            page.locator("#toggleSidebarButton").click()
            page.wait_for_timeout(500)
        else:
            page.mouse.move(900, 400)
        page.wait_for_timeout(400)
        snap(page, f"offener-chat-{name}")
        rows = page.evaluate(MEASURE)
        surfaces = [row["words"] for row in rows if row["surface"] != rows[-1]["surface"]]
        assert surfaces == [HERE]
        # Closed, the project says where the reader is.
        project(page, "consens").locator(".chat-project-toggle").click()
        page.mouse.move(900, 400)
        page.wait_for_timeout(600)
        snap(page, f"offener-chat-zu-{name}")
        assert [row["words"] for row in page.evaluate(MEASURE) if row["surface"] != rows[-1]["surface"]] == ["consens"]
    finally:
        context.close()


# Of every line of the list: where its sign, its words and what stands at its
# end lie, and whether something of the words is missing.
APP_LINES = """() => [...document.querySelectorAll('#sidebarTasks, #bookmarksContainer > *')].filter(node => node.getClientRects().length).map(node => {
  const seen = part => part && part.getClientRects().length && getComputedStyle(part).opacity !== '0' && getComputedStyle(part).display !== 'none';
  const middle = part => { const box = part.getBoundingClientRect(); return Math.round((box.x + box.width / 2) * 2) / 2; };
  const words = node.querySelector('.chat-project-name, .chat-project-more-word, p, .projects-toggle > span, h3') || node.querySelector('span') || node;
  const range = document.createRange(); range.selectNodeContents(words);
  const text = range.getBoundingClientRect(), box = node.getBoundingClientRect(), clip = words.getBoundingClientRect();
  return { words: words.textContent.trim(), project: node.matches('.chat-project'), inside: node.matches('.in-project, .chat-project-empty, .chat-projects-more'), heading: node.matches('.chat-list-heading'),
    height: Math.round(box.height * 10) / 10, start: Math.round(text.left * 2) / 2, end: Math.min(text.right, clip.right),
    off: (text.top + text.bottom) / 2 - (box.top + box.bottom) / 2, cut: words.scrollHeight - words.clientHeight,
    sign: [...node.querySelectorAll(':scope > .folder-art, :scope > svg')].filter(seen).map(middle),
    last: [...node.querySelectorAll('.chat-projects-add, .chat-project-new, .task-dot, .sidebar-tasks-sign')].filter(seen).map(middle) }; })"""


@pytest.mark.parametrize("kind,view", [("normal", (390, 844, "light")), ("viele", (320, 568, "light")), ("viele", (430, 932, "dark"))])
def test_the_app_shows_the_list_as_its_history(browser, phase4_server, kind, view):
    context, page = scene(browser, phase4_server, computer=Scene(kind), app=view)
    try:
        width, height, _ = view
        snap(page, f"app-{kind}-{width}")
        for larger in (False, True):
            if larger:
                page.add_style_tag(content=".sidebar { --font-size-base: 26px; --font-size-ui: 21px; --font-size-xs: 19px; }")
                snap(page, f"app-{kind}-{width}-gross")
            lines = page.evaluate(APP_LINES)
            called = [line["words"] for line in lines if line["project"]]
            assert len(called) == 6 == len(set(called))
            rows = {line["height"] for line in lines if not line["heading"] and line["words"] != "Aufgaben"}
            assert len(rows) == 1 and min(rows) >= 44 and (larger or rows == {44}), rows
            assert min(line["height"] for line in lines) >= 44
            assert not [line for line in lines if line["cut"] > 0 or abs(line["off"]) > 1]
            # One edge for the signs, one for the words beside them, one for what ends a line.
            assert len({sign for line in lines for sign in line["sign"]}) == 1, lines
            assert len({line["start"] for line in lines if line["project"] or line["inside"] or line["words"] == "Aufgaben"}) == 1, lines
            assert len({line["start"] for line in lines if line["heading"] or not (line["project"] or line["inside"] or line["words"] == "Aufgaben")}) == 1, lines
            assert {sign for line in lines for sign in line["last"]} == {width - 30}, lines
            assert max(line["end"] for line in lines) <= width - 20
        # The end of the list stands above the app's bar.
        page.locator(".sidebar-content").evaluate("el => { el.scrollTop = el.scrollHeight; }")
        end = page.locator("#bookmarksContainer > .bookmark:visible").last.bounding_box()
        assert end["y"] + end["height"] <= height - 94
    finally:
        context.close()


def test_a_pull_on_a_project_leaves_the_history_of_the_app_in_place(browser, phase4_server):
    context, page = scene(browser, phase4_server, app=(390, 844, "light"))
    try:
        cdp = page.context.new_cdp_session(page)
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().x === 0")

        def pull(row):
            box = row.bounding_box()
            swipe(cdp, page, (320, box["y"] + 22), (150, box["y"] + 25))
            lift(cdp)

        pull(project(page, "roesterei-shop"))
        expect(project(page, "roesterei-shop")).to_have_class(re.compile("is-open"))
        assert page.locator("#appSidebar").bounding_box()["x"] == 0
        state(page, "history")
        expect(page.locator(".bookmark-swipe")).to_have_count(0)
        pull(chat(page, "Versandkosten je Land"))
        expect(page.locator(".bookmark-swipe").get_by_role("button")).to_have_count(2)
        snap(page, "app-wischen")
    finally:
        context.close()


def test_app_folder_reverses_on_the_next_tap_without_regrouping(browser, phase4_server):
    context, page = scene(browser, phase4_server, app=(390, 844, "dark"))
    try:
        button = project(page, "consens").locator(".chat-project-toggle")
        expect(button).to_have_attribute("aria-expanded", "true")
        button.evaluate("""button => {
            const order = App.sidebarOrder;
            window.sorts = 0;
            App.sidebarOrder = {...order, begin(...args) { sorts++; return order.begin(...args); }};
            window.taps = [];
            window.addEventListener("click", event => {
                if (!button.contains(event.target)) return;
                const animations = document.querySelector("#bookmarksContainer").getAnimations({ subtree: true });
                const folds = animations.filter(a => a.effect.getKeyframes().some(k => k.clipPath));
                taps.push([button.getAttribute("aria-expanded"), folds.length > 0 &&
                    folds.every(a => a.effect.getTiming().duration === App.motion.ms("state"))]);
            });
        }""")
        button.tap()
        button.tap()
        page.wait_for_function("() => !document.querySelector('#bookmarksContainer .is-folding')")
        assert page.evaluate("taps") == [["false", True], ["true", True]]
        assert page.evaluate("sorts") == 0
        expect(button).to_have_attribute("aria-expanded", "true")
        expect(chat(page, HERE)).to_be_visible()
    finally:
        context.close()
