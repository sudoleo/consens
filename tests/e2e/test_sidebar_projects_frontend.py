"""The one list of all chats, each with its project and the plan that answers
(docs/codebase-map.md "Chatliste: Projekte"). Edges are measured."""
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
from test_connect_frontend import MAC, _iso, _json, chat_row, device, open_app, phase4_server, turn  # noqa: F401 - pytest finds the server here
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
    """`kind`: "normal", "viele" (ten folders) or "leer" (no project at all). `led`: a project was begun in each folder, whose newest chat hands out the others."""

    def __init__(self, kind="normal", extra=(), led=False):
        self.number, self.told, chats, saved, self.projects = 0, {}, [], [], []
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
        if led:
            leads = {}
            for row in chats:
                lead = leads.setdefault(row["project"]["id"], row["id"])
                row.update({"coordinates": True, "orders": []} if lead == row["id"] else self.given(lead))
            self.told = {lead: [turn(0x1, "Was ist zu tun?", "Zwei Dinge.")] for lead in leads.values()}
        chats += [self.chat(None, "Balkonkraftwerk ausrechnen", "chatgpt", seconds=-15), self.chat(None, "Kündigung schreiben", days=-1, hours=-1), *extra]
        saved += [chat_row(0x600 + index, title, timestamp=_iso(**at)) for index, (title, at) in enumerate([
            ("Wärmepumpe im Altbau", {"seconds": -10}), ("Welche Kaffeemühle passt zu einer Siebträgermaschine?", {"seconds": -70}), ("Laufplan für zehn Kilometer", {"days": -1}),
            ("Hochbeet bepflanzen", {"days": -3}), ("Bewerbung kürzen", {"days": -5}), ("Impfungen für Kenia", {"days": -16})])]
        super().__init__({**device(), "access": 1, "copies": 1, "chats": 1}, chats=chats, saved=saved,
                         folders=[{"id": item["id"], "name": item["name"], "place": "Projekte"} for item in [CONSENS, SHOP, WEATHER, LONG, *MORE]])
        self.turns.update(self.told)

    def chat(self, project, title, provider="claude", **at):
        self.number += 1
        # No two chats of the same moment: which of them stands first would be chance.
        if "days" in at:
            at = {**at, "seconds": -self.number}
        return chat_row(self.number, title, provider=provider, timestamp=_iso(**at), **({"project": project} if project else {}))

    @staticmethod
    def given(lead):
        return {"task": {"by": lead, "serves": [], "begun": _iso(days=-1), "state": "done"}}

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


def row_shot(page, name):
    """The sidebar as a picture in the folder ROW_SHOTS, if one is given."""
    folder = os.environ.get("ROW_SHOTS")
    if folder:
        Path(folder).mkdir(parents=True, exist_ok=True)
        page.wait_for_timeout(400)
        page.locator("#appSidebar").screenshot(path=str(Path(folder) / f"chatzeilen-{name}.png"))


VIEWS = {"schmal-hell": ((1440, 900, "light"), 260), "schmal-dunkel": ((1440, 900, "dark"), 0), "breit-hell": ((1440, 900, "light"), 380),
         "klein-hell": ((320, 640, "light"), 0), "handy-hell": ((390, 844, "light"), 0), "handy-dunkel": ((390, 844, "dark"), 0)}


def scene(browser, server, name="schmal-dunkel", computer=None, *, app=None, working=(AT_WORK,)):
    """`app` is the view of the iPhone app, whose own bar opens the list as History."""
    view, width = (app, 0) if app else VIEWS[name]
    computer = computer or Scene()
    work = [task(int(row["id"], 16), row["title"], provider=row["provider"], since=_iso(minutes=-3)) for row in computer.chats if row["title"] in working]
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


def check_rows(rows, phone):
    """All rows have the same height. A quiet title and plan share the middle."""
    assert {row["box"]["height"] for row in rows} == {58 if phone else 50}, [(row["words"], row["box"]["height"]) for row in rows]
    def middle(box):
        return box["top"] + box["height"] / 2
    for row in rows:
        title, plan = row["name"], row["plan"]
        if row["place"] or row["state"] or row["ring"]:
            assert title["top"] + title["height"] <= plan["top"] + 1, row
        else:
            assert abs(middle(title) - middle(row["box"])) < 1 and abs(middle(title) - middle(plan)) < 1, row
            assert title["right"] < plan["left"], row
        assert bool(row["art"]) == bool(row["place"]), row
        if row["place"]:
            assert abs(row["begins"] - title["left"]) <= .5, row


def check_mixed_rows(rows, phone):
    assert {bool(row["place"]) for row in rows} == {True, False}
    check_rows(rows, phone)


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell"])
def test_running_chats_keep_their_ring_and_time_in_place_with_and_without_a_folder(browser, phase4_server, name):
    titles = (AT_WORK, "Balkonkraftwerk ausrechnen")
    context, page = scene(browser, phase4_server, name, working=titles)
    try:
        row_shot(page, "arbeitet-" + name)
        rows = [row for row in page.evaluate(MEASURE) if row["words"] in titles]
        assert len(rows) == 2 and {bool(row["place"]) for row in rows} == {True, False}
        assert len({row["box"]["height"] for row in rows}) == 1
        for row in rows:
            ring, plan = row["ring"], row["plan"]
            assert ring and row["state"] == "3 Min.", row
            assert row["name"]["right"] < ring["left"] and abs(ring["right"] - plan["right"]) < 1, row
            assert ring["top"] + ring["height"] <= plan["top"], row
    finally:
        context.close()


@pytest.mark.parametrize("name", VIEWS)
def test_every_chat_row_has_the_same_height_with_or_without_a_project(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        snap(page, f"liste-{name}")
        row_shot(page, name)
        rows = page.evaluate(MEASURE)
        said = {row["words"]: row["place"] for row in rows}
        assert [said[title] for title in (HERE, AT_WORK, "Balkonkraftwerk ausrechnen")] == ["consens", "roesterei-shop", ""]
        # One row stands for the chats of a project.
        assert "Vier Tage Lissabon" not in said
        expect(page.locator(".project-row", has_text="Portugal im Mai")).to_have_count(1)
        check_mixed_rows(rows, page.viewport_size["width"] < 700)
        # A project's row is as high, and so is a chat before chat-about.js has written its second line.
        assert set(page.locator("#bookmarksContainer > .project-row:visible").evaluate_all("rows => rows.map(row => row.offsetHeight)")) == {rows[0]["box"]["height"]}
        bare = page.evaluate("""() => { const row = [...document.querySelectorAll('#bookmarksContainer > .bookmark')].find(node => node.getClientRects().length);
          const at = () => [row.offsetHeight, row.querySelector('p').getBoundingClientRect().top - row.getBoundingClientRect().top];
          const parts = [...row.querySelectorAll(':scope > :is(.chat-about, .chat-sign)')], whole = at();
          parts.forEach(node => { node.style.display = 'none'; });
          const without = at();
          parts.forEach(node => { node.style.display = ''; });
          return [whole, without]; }""")
        assert bare[0] == bare[1], bare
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


@pytest.mark.parametrize("name", ["schmal-hell", "handy-dunkel"])
def test_without_any_project_the_rows_keep_their_height(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("leer"))
    try:
        # The entry stays: it leads to where the first one begins.
        expect(page.locator("#sidebarProjects")).to_be_visible()
        rows = page.evaluate(MEASURE)
        assert not any(row["place"] for row in rows)
        check_rows(rows, page.viewport_size["width"] < 700)
        # Two of them were answered by a plan: then each says by whom.
        assert len({round(row["plan"]["left"], 1) for row in rows}) == 1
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


def test_a_pull_on_a_chat_leaves_the_history_of_the_app_in_place(browser, phase4_server):
    context, page = scene(browser, phase4_server, app=(390, 844, "light"))
    try:
        cdp = page.context.new_cdp_session(page)
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().x === 0")

        def pull(row):
            box = row.bounding_box()
            swipe(cdp, page, (320, box["y"] + 22), (150, box["y"] + 25))
            lift(cdp)

        pull(chat(page, "Seitenleiste aufräumen"))
        buttons = page.locator(".bookmark-swipe").get_by_role("button")
        expect(buttons).to_have_count(3)
        assert buttons.evaluate_all("buttons => buttons.map(b => b.dataset.action)") == ["pin", "delete", "settle"]
        assert page.locator("#appSidebar").bounding_box()["x"] == 0
        snap(page, "app-wischen")
    finally:
        context.close()


@pytest.mark.parametrize("app", [(390, 844, "dark"), (390, 844, "light")], ids=["dunkel", "hell"])
def test_the_sign_of_a_folder_is_painted_in_every_row(browser, phase4_server, app):
    """On an iPhone a filtered picture stayed blank inside a filtered, see-through box; no browser here shows that."""
    context, page = scene(browser, phase4_server, app=app)
    try:
        page.wait_for_function("() => document.querySelectorAll('.bookmark .folder-art.with-icon > img').length > 2")
        page.evaluate("() => document.querySelector('.bookmark:has(.folder-art > img)').classList.add('is-active')")
        page.wait_for_timeout(300)
        signs = page.evaluate("""() => [...document.querySelectorAll('.bookmark .folder-art:has(> img)')].filter(art => art.getClientRects().length).map(art => {
            const box = getComputedStyle(art), image = getComputedStyle(art.firstElementChild.matches('img') ? art.firstElementChild : art.querySelector('img'));
            return { box: [box.filter, box.opacity], filter: image.filter, opacity: image.opacity, open: art.closest('.bookmark').matches('.is-active, [data-task]') }; })""")
        assert {tuple(sign["box"]) for sign in signs} == {("none", "1")}, signs
        assert {sign["open"] for sign in signs} == {True, False}
        assert all(float(sign["opacity"]) == (1 if sign["open"] else .62) for sign in signs), signs
        # The sign of consens would vanish against the page and is turned around, in quiet rows too.
        assert any(sign["filter"] == "invert(1)" for sign in signs if not sign["open"]), signs
        snap(page, f"zeichen-{app[2]}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [(390, 844, "dark"), (390, 844, "light"), (320, 568, "dark"), None], ids=["dunkel", "hell", "klein", "desktop"])
def test_a_project_taken_off_the_history_is_said_on_one_card(browser, phase4_server, view):
    context, page = scene(browser, phase4_server, computer=Scene(led=True), app=view)
    try:
        page.wait_for_function("() => document.querySelector('.project-row .folder-art > img')")
        rows = page.locator(".project-row")
        before = rows.count()
        for name in ("consens", "kundenportal-frontend-neu-2026"):
            row = page.locator(".project-row", has=page.locator(".project-row-name", has_text=re.compile(f"^{name}$")))
            page.evaluate("id => App.projectRows.setSettled(id, true)", row.get_attribute("data-project"))
            expect(row).to_have_count(0)
            toast = page.locator("#appToasts .toast.is-shown")
            expect(toast.locator(".toast-heading")).to_have_text(name)
            expect(toast.locator(".toast-message")).to_have_text("Nur noch unter „Projekte“")
            expect(toast.locator(".folder-art > :is(img, svg)").first).to_be_attached()
            page.wait_for_timeout(500)
            snap(page, f"meldung-{name[:7]}-{view[0] if view else 'desktop'}-{view[2] if view else 'dunkel'}")
            if not view and os.environ.get("AGENT_SCREENSHOTS"):
                page.screenshot(path=f"{os.environ['AGENT_SCREENSHOTS']}/meldung-{name[:7]}-ganz.png")
            undo = toast.get_by_role("button", name="Rückgängig")
            assert toast.evaluate("""el => {
                const box = part => el.querySelector(part).getBoundingClientRect();
                const mark = box('.folder-art'), heading = box('.toast-heading'), message = box('.toast-message'), action = box('.toast-action');
                return mark.right < heading.left && heading.bottom <= message.top && Math.max(heading.right, message.right) <= action.left
                    && parseFloat(getComputedStyle(el.querySelector('.toast-action')).fontSize) >= 12
                    && el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height <= 82; }""")
            # Only its button takes it back, not a tap on the card.
            toast.locator(".toast-heading").click()
            page.wait_for_timeout(150)
            expect(row).to_have_count(0)
            undo.click()
            expect(row).to_have_count(1)
        assert rows.count() == before
    finally:
        context.close()
