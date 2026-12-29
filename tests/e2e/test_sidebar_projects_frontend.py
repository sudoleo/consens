"""The one list of all chats, each with its project and the plan that answers,
and the look into one project (docs/codebase-map.md "Chatliste: Projekte").
Edges are measured."""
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
from test_ios_navigation import host, keyboard, state, tap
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
            chats += [self.chat(SHOP, AT_WORK, minutes=-3), self.chat(SHOP, "Versandkosten je Land", "chatgpt", days=-3),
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
        # No two chats of the same moment: which of them stands first would be chance.
        if "days" in at:
            at = {**at, "seconds": -self.number}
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
    before = f"window.__firstTasks = {json.dumps(work)};{TASKS}" + (f"localStorage.setItem('sidebar_width', '{width}');" if width else "")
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


def chat(page, title):
    return page.locator("#bookmarksContainer > .bookmark", has_text=title)


def projects(page):
    """The menu of the projects, open."""
    page.locator("#sidebarProjects").evaluate("button => button.click()")
    menu = page.locator(".bookmark-menu.is-project-picker:not(.is-leaving)")
    expect(menu).to_be_visible()
    return menu.locator('[role="menuitemradio"]')


def look_into(page, name):
    """The page of the project, and the list as it is once one of its chats was opened there."""
    projects(page).filter(has_text=name).click()
    expect(page.locator("#projectPageTitle")).to_have_text(name)
    expect(page.locator("#bookmarksContainer > .chat-project")).to_have_count(0)
    page.evaluate("() => App.chatProjects.look(decodeURIComponent(location.hash.slice(1)))")
    # On a phone the page of the project takes the place of the list.
    if page.evaluate("() => typeof bar !== 'undefined'"):
        # The page belongs to History as well: its tab leads to the list.
        state(page, "history")
        tap(page, "history")
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().x === 0")
    elif page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
    head = page.locator("#bookmarksContainer > .chat-project")
    expect(head.locator(".chat-project-name")).to_have_text(name)
    page.wait_for_timeout(500)
    return head


def seen(page):
    return page.locator("#bookmarksContainer > .bookmark:visible > p").all_text_contents()


# Where each title begins, and where the project and plan sit relative to it.
MEASURE = """() => [...document.querySelectorAll('#bookmarksContainer > .bookmark')].filter(row => row.getClientRects().length).map(row => {
  const box = node => { const at = node.getBoundingClientRect(); return node.getClientRects().length ? { left: at.left, right: at.right, top: at.top, width: at.width, height: at.height } : null; };
  const name = row.querySelector('p'), about = row.querySelector('.chat-about'), art = about.querySelector('.folder-art'), place = about.querySelector('.chat-place');
  const image = about.querySelector('.folder-art img'), ring = row.querySelector('.chat-sign.spinner');
  // Turned, its box is larger than the ring.
  if (ring) ring.style.animation = 'none';
  return { words: name.textContent, box: box(row), name: box(name), place: place.textContent, cut: place.scrollWidth > place.clientWidth,
    begins: (art.getClientRects().length ? art : place).getBoundingClientRect().left, art: box(art), plan: box(about.querySelector('.chat-plan')),
    fit: image && getComputedStyle(image).objectFit, ring: ring && box(ring), state: about.querySelector('.chat-state').textContent,
    surface: getComputedStyle(row).backgroundColor, lines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)) }; })"""


def check_mixed_rows(rows, phone):
    assert {bool(row["place"]) for row in rows} == {True, False}
    for row in rows:
        title, plan = row["name"], row["plan"]
        if row["place"]:
            assert row["box"]["height"] == (58 if phone else 50), row
            assert row["art"] and abs(row["begins"] - title["left"]) <= .5, row
            assert title["top"] + title["height"] <= plan["top"] + 1, row
        else:
            assert row["box"]["height"] == (46 if phone else 36), row
            assert not row["art"] and title["right"] <= plan["left"], row
            assert abs(title["top"] + title["height"] / 2 - plan["top"] - plan["height"] / 2) <= .5, row


@pytest.mark.parametrize("name", VIEWS)
def test_only_chats_with_a_project_have_a_second_line(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        snap(page, f"liste-{name}")
        rows = page.evaluate(MEASURE)
        assert page.locator("#bookmarksContainer > .chat-project").count() == 0
        said = {row["words"]: row["place"] for row in rows}
        assert [said[title] for title in (HERE, AT_WORK, "Vier Tage Lissabon", "Balkonkraftwerk ausrechnen")] == ["consens", "roesterei-shop", "Portugal im Mai", ""]
        check_mixed_rows(rows, name.startswith("handy"))
        for part in ("left", "right"):
            assert len({row["box"][part] for row in rows}) == 1, [(row["words"], row["box"]) for row in rows]
        assert {row["lines"] for row in rows} == {1}
        assert len({row["name"]["left"] for row in rows}) == 1
        assert len({round(row["plan"]["left"], 1) for row in rows}) == 1, [(row["words"], row["plan"]) for row in rows]
        assert {(row["plan"]["width"], row["plan"]["height"]) for row in rows} == {(row["plan"]["width"],) * 2 for row in rows}
        # An icon keeps its shape.
        assert {row["fit"] for row in rows} == {None, "contain"}
        # At work the ring turns at the very end, and nothing else has one.
        [work] = [row for row in rows if row["ring"]]
        assert work["words"] == AT_WORK and work["state"] == "3 Min."
        assert abs(work["ring"]["right"] - work["plan"]["right"]) <= .5 and work["name"]["right"] < work["ring"]["left"]
        assert page.evaluate("() => { const el = document.querySelector('.sidebar-content'); return el.scrollWidth <= el.clientWidth; }")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel"])
def test_the_pointer_brings_the_tools_and_moves_nothing(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        for title in (AT_WORK, "Welche Kaffeemühle"):
            row = chat(page, title)
            before = [row.locator(part).bounding_box() for part in ("p", ".chat-about", ".chat-plan")]
            row.hover()
            page.wait_for_timeout(250)
            assert [row.locator(part).bounding_box() for part in ("p", ".chat-about", ".chat-plan")] == before
            snap(page, f"zeiger-{title.split(' ')[0].lower()}-{name}")
            expect(row.locator(".bookmark-menu-button")).to_have_css("opacity", "1")
        # The tools stand on the line of the name.
        middle = lambda node: (lambda box: box["y"] + box["height"] / 2)(node.bounding_box())
        heights = [middle(row.locator(part)) for part in ("p", ".bookmark-settle-button", ".bookmark-menu-button")]
        assert max(heights) - min(heights) <= 1.5, heights
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel", "handy-hell"])
def test_the_list_looks_into_a_project_and_back(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("viele"))
    try:
        everything = seen(page)
        items = projects(page)
        assert len(items.all_text_contents()) == 12
        assert items.all_text_contents()[:4] == ["consens", "roesterei-shop", "Portugal im Mai", "fotos"]
        page.wait_for_timeout(300)
        snap(page, f"projekte-menue-{name}")
        page.keyboard.press("Escape")
        expect(page.locator(".bookmark-menu.is-project-picker")).to_have_count(0)
        head = look_into(page, "Portugal im Mai")
        assert seen(page) == ["Vier Tage Lissabon", "Nachtzug oder Flug"]
        expect(page.locator("#bookmarksContainer > .chat-list-heading:visible")).to_have_count(0)
        snap(page, f"ins-projekt-{name}")
        head.locator(".chat-project-back").click()
        expect(head).to_have_count(0)
        assert seen(page) == everything
        head = look_into(page, "consens")
        assert len(seen(page)) == 8 and HERE in seen(page)
        snap(page, f"in-den-ordner-{name}")
    finally:
        context.close()


def test_a_new_chat_begins_where_the_list_looks(browser, phase4_server):
    context, page = scene(browser, phase4_server)
    try:
        look_into(page, "Portugal im Mai")
        page.locator("#newRunButton").click()
        expect(page.locator("body")).to_have_class(re.compile("project-armed"))
        assert page.evaluate("() => App.chatProjects.armed()") == TRIP
        # With the keys: the arrow of the head goes back, and its focus to the way in.
        page.locator(".chat-project-back").focus()
        page.keyboard.press("Enter")
        expect(page.locator("#sidebarProjects")).to_be_focused()
        page.locator("#newRunButton").click()
        assert page.evaluate("() => App.chatProjects.armed()") is None
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-dunkel"])
def test_without_a_project_every_chat_is_one_line(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("leer"))
    try:
        # The entry stays: it is the way to the first one.
        expect(page.locator("#sidebarProjects")).to_be_visible()
        rows = page.evaluate(MEASURE)
        assert {row["box"]["height"] for row in rows} == {46 if name.startswith("handy") else 36}
        # Two of them were answered by a plan: then each says by whom.
        assert len({round(row["plan"]["left"], 1) for row in rows}) == 1
        assert all(row["name"]["right"] <= row["plan"]["left"] for row in rows)
        snap(page, f"leer-{name}")
    finally:
        context.close()


def test_without_a_plan_nothing_stands_beside_the_name(browser, phase4_server):
    computer = Scene("leer")
    computer.chats.clear()
    context, page = scene(browser, phase4_server, "schmal-hell", computer)
    try:
        expect(chat(page, "Wärmepumpe im Altbau")).to_be_visible()
        expect(page.locator("#bookmarksContainer .chat-plan:visible")).to_have_count(0)
        snap(page, "ohne-abo-schmal-hell")
    finally:
        context.close()


def test_a_folder_is_hidden_until_a_chat_begins_there(browser, phase4_server):
    computer = Scene()
    context, page = scene(browser, phase4_server, computer=computer)
    try:
        head = look_into(page, "roesterei-shop")
        head.locator(".bookmark-menu-button").click()
        items = page.locator(".bookmark-menu .bookmark-menu-item")
        expect(items).to_have_text(["Neuer Chat", "Projekt ausblenden"])
        snap(page, "menue-ordner")
        items.last.click()
        expect(head).to_have_count(0)
        expect(chat(page, AT_WORK).locator(".chat-place")).to_have_text("roesterei-shop")
        notice = page.locator("#appToasts .is-shown")
        expect(notice).to_contain_text("roesterei-shop ist ausgeblendet")
        notice.get_by_role("button", name="Rückgängig").click()
        # Its page is there again, too.
        expect(page.locator("#projectPageTitle")).to_have_text("roesterei-shop")
        page.locator("#projectPageMenu").click()
        items.last.click()
        page.mouse.move(900, 400)
        # AT_WORK can already be visible from storage. Only a fresh row
        # proves that the initial load has ended and again() can run.
        computer.chats.insert(0, computer.chat(None, "Neue Liste vom Mac", seconds=-1))
        page.reload()
        expect(chat(page, "Neue Liste vom Mac")).to_be_visible()
        expect(chat(page, AT_WORK)).to_be_visible()
        assert "roesterei-shop" not in projects(page).all_text_contents()
        page.keyboard.press("Escape")
        computer.chats.insert(0, computer.chat(SHOP, "Neuer Rabattcode", seconds=2))
        page.evaluate("id => App.connectChats.again(id)", MAC)
        expect(chat(page, "Neuer Rabattcode")).to_be_visible()
        assert "roesterei-shop" in projects(page).all_text_contents()
        page.keyboard.press("Escape")
        assert not [line for line in computer.signed if "icon" not in line], "nothing happens on the computer"
        # The menu of an own project keeps what is the person's to change.
        look_into(page, "Portugal im Mai").locator(".bookmark-menu-button").click()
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
        expect(chat(page, "Windmesser")).to_be_visible()
        said = projects(page).all_text_contents()
        snap(page, "gleiche-namen-schmal-hell")
        for name in ("consens · Projekte", "consens · Archiv", "wetterstation · MacBook Pro", "wetterstation · Werkstatt-PC", "roesterei-shop"):
            assert name in said, said
        page.keyboard.press("Escape")
        expect(chat(page, "Alte Fassung").locator(".chat-place")).to_have_text("consens · Archiv")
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
            [...list.children].filter(node => node.getClientRects().length && !node.matches('.bookmarks-skeleton')).map(node => [(node.querySelector('p') || node).textContent.trim(), Math.round(node.getBoundingClientRect().top)])));
          requestAnimationFrame(look); }; requestAnimationFrame(look);""")
        page.reload()
        page.wait_for_function("id => App.connectAccess?.of(id)", arg=MAC)
        page.wait_for_timeout(1200)
        frames = [json.loads(line) for line in dict.fromkeys(page.evaluate("() => window.__seen"))]
        assert [(row["words"], row["place"]) for row in page.evaluate(MEASURE)] == [(row["words"], row["place"]) for row in before]
        last = dict(map(tuple, frames[-1]))
        assert len(frames[0]) == len(frames[-1]), (len(frames), frames[0])
        moved = [(words, top, last[words]) for frame in frames for words, top in frame if words in last and abs(last[words] - top) > 1]
        assert not moved, (len(frames), moved[:8])
    finally:
        context.close()


def test_a_computer_that_is_off_leaves_its_chats_in_place(browser, phase4_server):
    computer = Scene()
    context, page = scene(browser, phase4_server, "schmal-hell", computer)
    try:
        page.wait_for_function("() => (localStorage.getItem('consensio.planChats.v1') || '').includes('wetterstation')")
        before = [(row["words"], row["place"]) for row in page.evaluate(MEASURE)]
        computer.devices[0]["online"] = False
        page.reload()
        expect(chat(page, HERE)).to_have_class(re.compile("is-away"))
        assert [(row["words"], row["place"]) for row in page.evaluate(MEASURE)] == before
        expect(chat(page, "Vier Tage Lissabon")).not_to_have_class(re.compile("is-away"))
        snap(page, "rechner-aus-schmal-hell")
        expect(look_into(page, "consens")).to_have_class(re.compile("is-away"))
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel", "handy-hell"])
def test_only_the_open_chat_has_a_surface(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        chat(page, HERE).click()
        page.wait_for_function("() => document.querySelector('.sidebar .bookmark.is-active')")
        if VIEWS[name][0][0] < 700:
            page.wait_for_timeout(500)
            page.locator("#toggleSidebarButton").click()
            page.wait_for_timeout(500)
        else:
            page.mouse.move(900, 400)
        page.wait_for_timeout(400)
        snap(page, f"offener-chat-{name}")
        rows = page.evaluate(MEASURE)
        assert [row["words"] for row in rows if row["surface"] != rows[-1]["surface"]] == [HERE]
    finally:
        context.close()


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
            rows = page.evaluate(MEASURE)
            check_mixed_rows(rows, phone=True)
            assert len({row["name"]["left"] for row in rows}) == len({row["plan"]["right"] for row in rows}) == 1
            assert max(row["plan"]["right"] for row in rows) <= width - 20
        expect(page.locator("#sidebarProjects")).to_be_visible()
        # The end of the list stands above the app's bar.
        page.locator(".sidebar-content").evaluate("el => { el.scrollTop = el.scrollHeight; }")
        end = page.locator("#bookmarksContainer > .bookmark:visible").last.bounding_box()
        assert end["y"] + end["height"] <= height - 94
    finally:
        context.close()


def test_the_page_of_a_project_in_the_app_keeps_the_bar_and_has_its_field_above_it(browser, phase4_server):
    context, page = scene(browser, phase4_server, app=(390, 844, "dark"))
    try:
        projects(page).filter(has_text="roesterei-shop").click()
        expect(page.locator("#projectPageTitle")).to_have_text("roesterei-shop")
        field = page.locator(".input-section .chat-input-container")
        expect(field).to_be_visible()
        state(page, "history")
        page.wait_for_timeout(500)
        snap(page, "app-projektseite")
        box = field.bounding_box()
        # The bar is 83 px high, with the strip for the home indicator.
        assert 844 - 140 < box["y"] + box["height"] <= 844 - 83
        # On the keyboard it stands at its edge, and the button that closes the keyboard has its corner to itself.
        ways, done = page.locator("#projectPageMenu"), page.locator("#nativeKeyboardDone")
        page.locator("#questionInput").focus()
        keyboard(page, 336)
        expect(done).to_be_visible()
        expect(ways).to_be_hidden()
        page.wait_for_function("el => { const { bottom } = el.getBoundingClientRect(); return bottom <= innerHeight - 336 && bottom > innerHeight - 380; }", arg=field.element_handle())
        page.evaluate("() => document.getElementById('questionInput').blur()")
        keyboard(page, 0)
        expect(done).to_be_hidden()
        expect(ways).to_be_visible()
        tap(page, "chat")
        expect(page.locator("#projectPage")).to_be_hidden()
        assert not page.evaluate("() => document.body.classList.contains('project-armed') || App.chatProjects.leads()")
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

        head = look_into(page, "roesterei-shop")
        pull(head)
        expect(head).to_be_visible()
        assert page.locator("#appSidebar").bounding_box()["x"] == 0
        state(page, "history")
        expect(page.locator(".bookmark-swipe")).to_have_count(0)
        pull(chat(page, "Versandkosten je Land"))
        buttons = page.locator(".bookmark-swipe").get_by_role("button")
        expect(buttons).to_have_count(3)
        assert buttons.evaluate_all("buttons => buttons.map(b => b.dataset.action)") == ["pin", "delete", "settle"]
        snap(page, "app-wischen")
    finally:
        context.close()
