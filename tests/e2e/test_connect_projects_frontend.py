"""A project that goes on after the answer, in the built page
(docs/connect.md, "Laufende Projekte"): the line under the answer, the panel's
row, the view with its tools, and pointing at a part of the page.

`Shop` plays the computer and the app host: the page in the frame is a small
site of its own with the real script of the view in it.
"""
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_access import Station
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, PHONE, PHONE_DARK, _json, chat_row, device, phase4_server, shot, suffix, turn)
from test_connect_panel_frontend import PROJECT, begin, choose, level, open_panel
from tests.e2e_worker import port

VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
SHOP, API = "1111111111111111", "2222222222222222"
HOST = f"http://apps.localhost:{port(8033)}"
SCRIPT = (Path(__file__).resolve().parents[2] / "static/js/project-point.js").read_text(encoding="utf-8")
PAGE = """<!doctype html><html lang="de"><head><script>{script}</script><title>{title}</title><meta name="viewport" content="width=device-width">
<style>body{{margin:0;font:16px/1.5 system-ui;color:#2b211a;background:#faf6f0}}header{{display:flex;gap:24px;align-items:center;padding:18px 32px;background:#2f4a3c;color:#fff}}
header a{{color:#fff;text-decoration:none}}main{{max-width:960px;margin:0 auto;padding:40px 32px}}h1{{font-size:40px;line-height:1.1;margin:0 0 12px}}
.cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px;margin-top:28px}}.card{{padding:20px;border-radius:14px;background:#fff}}
button{{padding:12px 20px;border:0;border-radius:10px;background:#b4532a;color:#fff;font:inherit}}</style></head>
<body><header><b>Rösterei Nord</b><a href="/sorten">Sorten</a><a href="/">Start</a></header><main><h1>{title}</h1><p>Kleine Mengen, jeden Dienstag frisch.</p>
<button id="buy" data-v-inspector="src/components/Buy.vue:12:3" onclick="window.bought=1">In den Warenkorb</button>
<div class="cards"><div class="card">Brasilien</div><div class="card">Äthiopien</div><div class="card">Kolumbien</div></div><div style="height:900px"></div></main></body></html>"""


def running(id=SHOP, title="Kaffee-Shop", state="up", **more):
    return {"id": id, "title": title, "state": state, "port": 5173, "command": "npm run dev", "output": "", "limited": False, "outside": False, **more}


class Shop(Station):
    def __init__(self, *projects, more_turns=(), **more):
        super().__init__({**device(), "access": 1, "projects": True}, **more)
        self.projects = [dict(one) for one in (projects or [running()])]
        self.chats = [chat_row(1, "Shop für die Rösterei", provider="claude", project=PROJECT), chat_row(2, "Impressum prüfen", provider="claude")]
        first = turn(1, "Bau mir einen kleinen Shop und zeig ihn mir.", "Der Shop läuft. Die Startseite zeigt drei Sorten, der Warenkorb ist noch leer.", "claude")
        first["agent_settings"]["project"] = PROJECT
        first["agent_activity"] = [{"id": f"p{one['id'][0]}", "kind": "tool", "name": "start_project", "status": "succeeded",
                                    "project": {"id": one["id"], "title": one["title"]}} for one in self.projects]
        self.turns = {self.chats[0]["id"]: [first, *more_turns], self.chats[1]["id"]: [turn(3, "Zug oder Flug?", "Der Zug.", "claude")]}
        self.opened, self.closed, self.views, self.fail, self.site, self.served = [], [], [], None, "site", []

    def told(self, page):
        """What the computer's stream says when a project changes."""
        page.evaluate("([device, all]) => App.connectProjects.heard(device, all, false)", [MAC, {self.chats[0]["id"]: [
            {name: one[name] for name in ("id", "title", "state", "port", *(["code"] if "code" in one else []))} for one in self.projects]}])

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if "/projects" not in path:
            return super().reach(route)
        method, body = route.request.method, route.request.post_data_json if route.request.post_data else {}
        line = f"{method} /" + path.split("/connect/d/", 1)[1].split("/", 1)[1]
        self.calls.append((method, path))
        if not next(item["online"] for item in self.devices):
            return _json(route, {"error": "x", "code": "device_offline"}, 503)
        found = re.search(r"/projects/([0-9a-f]{16})/(\w+)$", path)
        if not found:
            return _json(route, {"projects": self.projects})
        one = next((item for item in self.projects if item["id"] == found[1]), None)
        if found[2] in ("open", "again"):
            refused = self.check(line, body)
            if refused:
                return _json(route, {"error": "x", **refused}, refused["status"])
        if self.fail:
            return _json(route, {"error": "x", "code": self.fail}, 409)
        if not one:
            return _json(route, {"error": "x", "code": "project_gone"}, 404)
        if found[2] == "open":
            if one["state"] != "up":
                return _json(route, {"error": "x", "code": "project_over"}, 409)
            self.opened.append(body)
            return _json(route, {"view": f"{len(self.opened):032x}", "key": "k" * 43, "limited": one["limited"] and not body.get("outside")})
        if found[2] == "close":
            self.closed.append(body["view"])
        if found[2] == "stop":
            one.update(state="ended", code="stopped")
        if found[2] == "again":
            one.update(state="up", code="")
        return _json(route, {"projects": self.projects})

    def grant(self, route):
        body = route.request.post_data_json
        self.views.append(body)
        path = body.get("path") or "/"
        return _json(route, {"url": f"{HOST}{path}"})

    def serve(self, route):
        parts = urlsplit(route.request.url)
        self.served.append(route.request.url)
        path = parts.path
        if self.site != "site":
            return route.fulfill(status=200, content_type="text/html", body=f"<script>top.postMessage({{consens:'project',state:{json.dumps(self.site)}}}, '*')</script>")
        title = "Unsere Sorten" if path.startswith("/sorten") else "Frisch gerösteter Kaffee"
        origin = urlsplit(self.server)._replace(path="").geturl()
        body = PAGE.format(script=SCRIPT.replace("__CONSENS_SITE__", origin), title=title)
        return route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    def routes(self):
        return {**super().routes(), "**/connect/views": self.grant, f"{HOST}/**": self.serve}


def start(browser, server, view, shop):
    shop.server = server
    context, page = begin(browser, server, view, shop, title="Shop für die Rösterei")
    shop.told(page)
    line = page.locator(".project-line").first
    expect(line).to_be_visible()
    return context, page, line


def stands(page):
    """The project stands in the view, and the view knows it."""
    page.wait_for_function("() => document.querySelector('.project-view') && !document.querySelector('[data-tool=\"point\"]').disabled")
    level(page.locator("#connectPanel"))
    return page.frame_locator(".project-frame").frame_locator("iframe")


@VIEWS
def test_the_line_under_the_answer_opens_the_project(browser, phase4_server, view):
    shop = Shop()
    context, page, line = start(browser, phase4_server, view, shop)
    try:
        expect(line).to_contain_text("Kaffee-Shop")
        expect(line).to_contain_text("Läuft auf MacBook Pro")
        assert page.locator(".project-view").count() == 0
        shot(page, f"1-zeile-{suffix(view)}")
        line.get_by_role("button").click()
        site = stands(page)
        expect(site.locator("h1")).to_have_text("Frisch gerösteter Kaffee")
        shot(page, f"2-ansicht-{suffix(view)}")
        assert shop.signed == [f"POST /agent/chats/{shop.chats[0]['id']}/projects/{SHOP}/open"]
        assert shop.views[0]["framed"] is True and shop.views[0]["key"] == "k" * 43
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        page.locator("#connectPanel .connect-panel-level:not([inert]) .connect-panel-back").click()
        top = level(page.locator("#connectPanel"))
        expect(top).to_contain_text("Kaffee-Shop")
        shot(page, f"3-leiste-{suffix(view)}")
        page.wait_for_timeout(200)
        assert shop.closed == [f"{1:032x}"]
        assert page.locator(".project-frame").count() == 0
    finally:
        context.close()


def test_the_page_goes_on_reloads_and_goes_back(browser, phase4_server):
    shop = Shop()
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        line.get_by_role("button").click()
        site = stands(page)
        back = page.locator('[data-tool="back"]')
        expect(back).to_be_disabled()
        site.get_by_role("link", name="Sorten").click()
        expect(page.locator(".project-where")).to_have_text("Unsere Sorten")
        expect(back).to_be_enabled()
        served = len(shop.served)
        page.locator('[data-tool="reload"]').click()
        page.wait_for_function("() => document.querySelector('.project-where').textContent === 'Unsere Sorten'")
        page.wait_for_timeout(300)
        assert len(shop.served) == served + 1
        back.click()
        expect(page.locator(".project-where")).to_have_text("Frisch gerösteter Kaffee")
        assert len(shop.opened) == 1, "all of it in one view"
    finally:
        context.close()


@VIEWS
def test_pointing_at_a_part_puts_it_over_the_field(browser, phase4_server, view):
    shop = Shop()
    context, page, line = start(browser, phase4_server, view, shop)
    phone = view[0] < 700
    try:
        line.get_by_role("button").click()
        site = stands(page)
        tool = page.locator('[data-tool="point"]')
        tool.tap() if phone else tool.click()
        expect(page.locator(".project-pick")).to_be_visible()
        buy = site.locator("#buy")
        if phone:
            buy.tap()
            expect(page.locator(".project-pick")).to_contain_text("In den Warenkorb")
            shot(page, f"4-zeigen-{suffix(view)}")
            page.locator(".project-pick .is-main").click()
        else:
            buy.hover()
            shot(page, f"4-zeigen-{suffix(view)}")
            buy.click()
        note = page.locator(".composer-line").first
        expect(note).to_be_visible()
        page.wait_for_timeout(300)
        shot(page, f"5-notiz-{suffix(view)}")
        assert page.evaluate("() => document.activeElement.id") == "questionInput"
        frame = next(one for one in page.frames if one.url.startswith(HOST))
        assert frame.evaluate("() => [window.bought, document.querySelectorAll('[popover]').length]") == [None, 0]
        page.locator("#questionInput").fill("Mach den Knopf grün.")
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__asked?.length")
        asked = page.evaluate("() => window.__asked[0].body.question")
        assert "Mach den Knopf grün." in asked and "src/components/Buy.vue, line 12" in asked and "#buy" in asked and "“Kaffee-Shop”" in asked, asked
    finally:
        context.close()


@VIEWS
def test_one_that_did_not_start_says_why_and_starts_again(browser, phase4_server, view):
    shop = Shop(running(state="ended", code="crashed", output="Error: Cannot find module 'vite'\n    at node:internal/modules/cjs/loader:1228\nnpm error code 1"))
    context, page, line = start(browser, phase4_server, view, shop)
    try:
        expect(line).to_contain_text("Abgestürzt")
        line.get_by_role("button").click()
        say = page.locator(".project-say")
        expect(say).to_contain_text("Cannot find module")
        level(page.locator("#connectPanel"))
        shot(page, f"6-abgestuerzt-{suffix(view)}")
        say.get_by_role("button").click()
        stands(page)
        assert [entry.rsplit("/", 1)[1] for entry in shop.signed] == ["again", "open"]
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_it_ends_goes_away_and_comes_back(browser, phase4_server, view):
    shop = Shop()
    context, page, line = start(browser, phase4_server, view, shop)
    try:
        line.get_by_role("button").click()
        stands(page)
        # The computer sleeps: what stands there can still be read.
        shop.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator(".project-strip")).to_contain_text("ist nicht erreichbar")
        expect(page.locator(".project-frame")).to_be_visible()
        shot(page, f"7-rechner-aus-{suffix(view)}")
        shop.devices[0]["online"] = True
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator(".project-strip")).to_be_hidden()
        page.locator('[data-tool="stop"]').click()
        expect(page.locator(".project-say")).to_contain_text("läuft nicht")
        level(page.locator("#connectPanel"))
        shot(page, f"8-beendet-{suffix(view)}")
        assert page.locator(".project-frame").count() == 0
    finally:
        context.close()


def test_project_ended_while_asleep_without_stream_update(browser, phase4_server):
    shop = Shop()
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        line.get_by_role("button").click()
        stands(page)
        shop.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator(".project-strip")).to_contain_text("ist nicht erreichbar")
        expect(page.locator(".project-frame")).to_have_attribute("inert", "")
        shop.projects[0].update(state="ended", code="crashed", output="Testserver beendet")
        shop.devices[0]["online"] = True
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator(".project-say")).to_contain_text("Testserver beendet")
        expect(page.locator(".project-frame")).to_have_count(0)
        assert [entry.rsplit("/", 1)[1] for entry in shop.signed] == ["open"]
    finally:
        context.close()


def test_a_view_that_ran_out_comes_back_once_and_then_asks(browser, phase4_server):
    shop = Shop()
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        shop.site = "over"
        line.get_by_role("button").click()
        expect(page.locator(".project-say")).to_contain_text("antwortet nicht")
        assert len(shop.opened) == 2
        shop.site = "site"
        page.locator(".project-say").get_by_role("button").click()
        stands(page)
    finally:
        context.close()


def test_the_view_can_be_widened_and_the_chat_keeps_its_room(browser, phase4_server):
    shop = Shop()
    context, page, line = start(browser, phase4_server, (1440, 900, "light"), shop)
    try:
        line.get_by_role("button").click()
        stands(page)
        shot(page, "9-breit")
        edge = page.locator(".project-resizer")
        width = lambda: page.locator("#connectPanel").bounding_box()["width"]  # noqa: E731
        before = width()
        box = edge.bounding_box()
        page.mouse.move(box["x"] + 3, 400)
        page.mouse.down()
        page.mouse.move(box["x"] - 90, 400, steps=4)
        page.mouse.up()
        page.wait_for_timeout(300)
        assert before + 60 < width() <= 1440 - 400
        page.mouse.move(5, 5)
        page.locator('[data-tool="phone"]').click()
        page.wait_for_timeout(200)
        assert page.locator(".project-fit").evaluate("node => node.clientWidth") == 390
        shot(page, "10-handybreite")
        page.locator("#connectPanel .connect-panel-level:not([inert]) .connect-panel-back").click()
        page.wait_for_timeout(500)
        assert width() < 360, "the panel itself is as narrow as before"
    finally:
        context.close()


def test_a_project_of_another_window_takes_its_place(browser, phase4_server):
    shop = Shop(running(), running(API, "Schnittstelle"))
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        expect(page.locator(".project-line")).to_have_count(2)
        line.get_by_role("button").click()
        stands(page)
        page.evaluate("() => new Promise(done => { const other = new BroadcastChannel('consens-project'); other.postMessage({ project: 'f'.repeat(16) }); setTimeout(done, 100); })")
        say = page.locator(".project-say")
        expect(say).to_contain_text("In einem anderen Fenster")
        say.get_by_role("button").click()
        stands(page)
        choose(page, "Impressum")
        expect(page.locator(".project-view")).to_have_count(0)
        expect(page.locator(".project-line")).to_have_count(0)
    finally:
        context.close()


def test_a_limited_view_says_what_it_leaves_out(browser, phase4_server):
    shop = Shop(running(limited=True))
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        line.get_by_role("button").click()
        stands(page)
        frame = next(one for one in page.frames if one.url.startswith(HOST))
        rights = "() => document.querySelector('.project-frame')?.contentDocument.querySelector('iframe')?.getAttribute('sandbox') || ''"
        assert "allow-scripts" in page.evaluate(rights) and "allow-popups" not in page.evaluate(rights)
        frame.evaluate("""() => { const meta = document.createElement('meta'); meta.httpEquiv = 'Content-Security-Policy'; meta.content = "img-src 'self'";
            document.head.append(meta); const picture = new Image(); picture.src = 'https://elsewhere.example/x.png'; document.body.append(picture); }""")
        strip = page.locator(".project-strip")
        expect(strip).to_contain_text("anderen Adressen")
        shot(page, "11-andere-adressen")
        strip.get_by_role("button").click()
        page.wait_for_function(f"() => ({rights})().includes('allow-popups')")
        stands(page)
        assert shop.opened[-1].get("outside") is True
    finally:
        context.close()


def test_the_view_stays_on_the_host_of_the_projects(browser, phase4_server):
    # The rule of /app allows some other addresses for the sign-in. They are none of the project's.
    shop = Shop(running(limited=True))
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        asked = []
        for address in ("https://elsewhere.web.app/**", "https://docs.google.com/**", "https://elsewhere.example/**"):
            context.route(address, lambda route: (asked.append(route.request.url), route.fulfill(status=200, content_type="text/html", body="<p>away</p>")))
        for address in ("https://elsewhere.web.app/?a=1", "https://docs.google.com/a", "https://elsewhere.example/"):
            line.get_by_role("button").click()
            expect(stands(page).locator("h1")).to_be_visible()
            frame = next(one for one in page.frames if one.url.startswith(HOST))
            with page.expect_console_message(lambda message: "frame-src" in message.text or "Content Security Policy" in message.text):
                frame.evaluate("address => { setTimeout(() => { location.href = address; }); }", address)
            page.wait_for_timeout(300)
            page.locator("#connectPanel .connect-panel-level:not([inert]) .connect-panel-back").click()
        assert asked == []
        # Its own pages still open one another.
        line.get_by_role("button").click()
        stands(page)
        frame = next(one for one in page.frames if one.url.startswith(HOST))
        frame.evaluate("() => { setTimeout(() => { location.href = '/sorten'; }); }")
        expect(stands(page).locator("h1")).to_have_text("Unsere Sorten")
    finally:
        context.close()


def test_another_origin_is_not_heard(browser, phase4_server):
    shop = Shop()
    context, page, line = start(browser, phase4_server, DESKTOP, shop)
    try:
        line.get_by_role("button").click()
        stands(page)
        page.evaluate("() => { const { port1, port2 } = new MessageChannel(); window.postMessage({ consens: 'project', state: 'much' }, '*'); window.postMessage({ consens: 'project', hello: 1 }, '*', [port2]); }")
        page.wait_for_timeout(200)
        expect(page.locator(".project-say")).to_be_hidden()
    finally:
        context.close()


def test_the_panels_row_leads_to_the_project(browser, phase4_server):
    shop = Shop(running(), running(API, "Schnittstelle", "ended", code="port_taken"))
    context, page, _ = start(browser, phase4_server, DARK, shop)
    try:
        panel = open_panel(page)
        top = level(panel)
        shot(page, "12-zwei-projekte")
        top.get_by_text("Kaffee-Shop").click()
        stands(page)
    finally:
        context.close()
