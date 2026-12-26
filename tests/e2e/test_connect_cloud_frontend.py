"""The user's cloud computer as a helper of a chat on their own computer
(docs/connect.md, „Der Cloud-Rechner als Helfer"): @Cloud, the card that asks
once, its screen beside the chat and what it asks there. No computer of the
cloud is behind it: `Cloud` plays consens' side, and the picture is drawn here."""
import json
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from reading_order import read_as_seen
from test_connect_access import Station, start
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, PHONE, VIEWS, _iso, _json, ask, device, frame, phase4_server, shot, suffix, turn)
from test_connect_helpers_frontend import opened, told

ORDER = "a" * 32
TITLE = "Flüge nach Lissabon vergleichen"
TASK = "Such Flüge von Hamburg nach Lissabon, 12. bis 19. Februar, zwei Personen, und nenn die drei besten mit Preis."
HOLD = {"id": "b00000000009", "timeout_seconds": 43200, "kind": "access", "proof": True, "access": {"kind": "cloud", "title": TITLE, "task": TASK}}
SIZES = pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)

# Stands where noVNC draws the computer's screen.
SCREEN = """() => App.later.load('workspace-view').then(() => App.workspaceView._setLoader(async () => class {
  constructor(target) { this.listeners = {}; const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 800, className: 'played-screen' });
    canvas.style.cssText = 'display:block;width:100%;height:auto'; const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff'; pen.fillRect(0, 0, 1280, 800); pen.fillStyle = '#e8eaee'; pen.fillRect(0, 0, 1280, 64);
    pen.fillStyle = '#fff'; pen.fillRect(150, 14, 900, 36); pen.fillStyle = '#555'; pen.font = '20px system-ui'; pen.fillText('fluege.example/HAM-LIS', 170, 39);
    pen.fillStyle = '#1c2a3a'; pen.font = '600 44px system-ui'; pen.fillText('Hamburg – Lissabon', 80, 160);
    ['06:55  –  09:40    direkt', '11:20  –  16:05    1 Stopp', '17:45  –  20:30    direkt'].forEach((words, at) => {
      pen.fillStyle = '#f3f5f8'; pen.fillRect(80, 210 + at * 130, 1120, 104); pen.fillStyle = '#1c2a3a'; pen.font = '28px system-ui'; pen.fillText(words, 120, 272 + at * 130); });
    target.append(canvas); }
  addEventListener(name, run) { this.listeners[name] = run; }
  focus() {} disconnect() {} sendKey() {}
}))"""


def able(**more):
    return {**device(), "consens_helpers": True, "consens_images": True, "consens_cloud": True, "auto": 1, **more}


class Cloud(Station):
    """`frames`: what the order's live view holds. `away`: the page does not reach consens."""

    def __init__(self, *devices, **more):
        super().__init__(*(devices or [able()]), chats=CHATS, **more)
        self.frames, self.held, self.answers, self.secrets, self.away, self.asked_live = [], [], [], [], False, 0

    def routes(self):
        return {**super().routes(), "**/user_status": self.status, "**/agent/workspace/**": self.workspace, f"**/agent/chats/{ORDER}/**": self.order}

    def status(self, route):
        _json(route, {"tier": "free", "is_pro": False, "agent_access": True, "ai_consent": True, "connect": {plan: True for plan in self.access},
                      "vm_time": {"used_seconds": 600, "limit_seconds": 7200}})

    def workspace(self, route):
        if route.request.url.endswith("/control"):
            self.held.append(route.request.post_data_json["holder"])
        _json(route, {"status": "ok"})

    def order(self, route):
        path = urlsplit(route.request.url).path
        if self.away:
            return route.abort("connectionfailed")
        if path.endswith("/live"):
            self.asked_live += 1
            after = int(re.search(r"after=(\d+)", route.request.url)[1])
            events = [{"type": kind, "seq": number, "data": data} for number, (kind, data) in enumerate(self.frames, 1)]
            return _json(route, {"known": True, "done": any(kind == "final" for kind, _ in self.frames), "more": False, "last_seq": len(events), "events": events[after:]})
        (self.secrets if path.endswith("/secret") else self.answers).append(route.request.post_data_json)
        self.frames.append(("hold", {"hold": None}))
        return _json(route, {"status": "decided"})

    def sockets(self, page):
        page.route_web_socket("**/agent/workspace/view", lambda socket: socket.on_message(
            lambda _: socket.send(json.dumps({"state": "ready"}))))


def helper(state="running", **more):
    return {"id": ORDER, "request": "ask-cloud", "title": TITLE, "provider": "consens", "family": "cloud", "label": "Cloud computer", "state": state,
            "since": _iso(minutes=-2, seconds=-5), "ended_at": _iso() if state in ("done", "failed") else None,
            "step": {"kind": "tool", "name": "browser", "action": "open", "status": "running", "url": "https://fluege.example/lissabon"} if state == "running" else None,
            "gist": "", "code": None, **more}


def begin(browser, server, view, cloud=None, question="@Cloud Vergleich mir die Flüge nach Lissabon."):
    cloud = cloud or Cloud()
    context, page, _ = start(browser, server, view, cloud, extra=cloud.sockets)
    page.wait_for_function("() => document.body.classList.contains('viewer-has-workspace')")
    page.evaluate(SCREEN)
    ask(page, question)
    frame(page, "accepted", chat_id=sent(page)["chat_id"], turn_id="t1", status="accepted")
    return context, page, cloud


def sent(page):
    return page.evaluate("() => window.__asked.at(-1).body")


def hold(ask, **more):
    return ("hold", {"hold": {"id": f"c{len(ask):011x}", "ask": ask, "revision": 1, "at": _iso(), "timeout_seconds": 1800, **more}})


def picture(page, name, view):
    page.mouse.move(2, 2)
    shot(page, f"cloud-{name}-{suffix(view)}")


def fits(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")


@SIZES
def test_open_personal_cloud_computer_without_changing_local_access(browser, phase4_server, view):
    cloud = Cloud()
    context, page, _ = start(browser, phase4_server, view, cloud, extra=cloud.sockets)
    try:
        page.wait_for_function("() => document.body.classList.contains('viewer-has-workspace')")
        page.evaluate(SCREEN)
        access = page.locator("#composerAccess")
        expect(access).to_contain_text("Ganzer Computer")
        expect(page.locator("#composerWorkspaceButton")).to_be_hidden()
        if view == DESKTOP:
            mark = access.locator('[data-level="all"]')
            expect(mark).to_have_attribute("data-label", "Zugriff")
            expect(mark.locator("svg")).to_be_hidden()
            name = access.locator(".composer-access-name")
            assert name.evaluate("el => el.scrollWidth <= el.clientWidth")
        picture(page, "zugriff", view)
        page.locator("#attachTrigger").click()
        option = page.locator("#attachWorkspaceOption")
        expect(option).to_be_visible()
        expect(option).to_have_text("Cloud-Rechner öffnen")
        picture(page, "oeffnen", view)
        option.click()
        expect(page.locator("#attachMenu")).to_be_hidden()
        expect(page.locator(".workspace-view .played-screen")).to_be_visible()
        expect(access).to_contain_text("Ganzer Computer")
        assert not cloud.patches and not cloud.held
    finally:
        context.close()


@VIEWS
def test_cloud_is_offered_at_the_field_and_goes_with_the_message(browser, phase4_server, view):
    cloud = Cloud()
    context, page, _ = start(browser, phase4_server, view, cloud, extra=cloud.sockets)
    try:
        field, menu = page.locator("#questionInput"), page.locator("#mentionMenu")
        field.click()
        page.keyboard.type("@")
        row = menu.get_by_role("option", name=re.compile("^Cloud"))
        expect(row).to_contain_text("dein Rechner bei consens")
        assert row.locator(".mention-name").evaluate("node => node.scrollWidth <= node.clientWidth")
        picture(page, "1-angebot", view)
        row.click()
        expect(field).to_have_value("@Cloud ")
        page.keyboard.type("Vergleich mir die Flüge nach Lissabon.")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        assert sent(page)["consens_cloud"] == "named"
    finally:
        context.close()


def test_without_a_cloud_computer_nothing_offers_it(browser, phase4_server):
    cloud = Cloud(able(consens_cloud=False))
    context, page, _ = start(browser, phase4_server, DESKTOP, cloud, extra=cloud.sockets)
    try:
        page.locator("#questionInput").click()
        page.keyboard.type("@")
        expect(page.locator("#mentionMenu").get_by_role("option", name=re.compile("^Bild"))).to_be_visible()
        expect(page.locator("#mentionMenu").get_by_role("option", name=re.compile("^Cloud"))).to_have_count(0)
        page.keyboard.type("Cloud los")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        assert "consens_cloud" not in sent(page)
    finally:
        context.close()


@VIEWS
def test_it_is_asked_once_for_the_chat(browser, phase4_server, view):
    context, page, cloud = begin(browser, phase4_server, view, question="Welcher Flug nach Lissabon passt?")
    try:
        assert "consens_cloud" not in sent(page)
        frame(page, "activity", version=1, kind="hold", id=f"hold/hold-{HOLD['id']}", state="waiting", halt="access", access=HOLD["access"])
        frame(page, "hold", hold={**HOLD, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator(".agent-hold-title")).to_have_text("Darf Claude deinen Cloud-Rechner benutzen?")
        expect(card.get_by_text(TASK)).to_be_hidden()
        picture(page, "2-karte", view)
        card.locator("summary").click()
        expect(card.get_by_text(TASK)).to_be_visible()
        assert fits(page)
        picture(page, "2b-karte-auftrag", view)
        read_as_seen(card)
        card.get_by_role("button", name="Für diesen Chat erlauben").click()
        expect(card).to_have_count(0)
        [said] = cloud.decisions
        assert {name: said[name] for name in ("id", "action", "consens_cloud")} == {"id": HOLD["id"], "action": "continue", "consens_cloud": True}
        assert any(line.endswith("/hold") for line in cloud.signed)
        assert page.evaluate("() => App.connect.project(App.agentChat.openChat())?.cloud") is True
    finally:
        context.close()


def test_a_no_never_reaches_consens_as_a_yes(browser, phase4_server):
    context, page, cloud = begin(browser, phase4_server, DESKTOP, question="Welcher Flug nach Lissabon passt?")
    try:
        frame(page, "hold", hold={**HOLD, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator("[data-settling]")).to_have_count(0)
        card.get_by_role("button", name="Nicht erlauben").click()
        expect(card).to_have_count(0)
        [said] = cloud.decisions
        assert said["action"] == "deny" and "consens_cloud" not in said
        assert not page.evaluate("() => App.connect.project(App.agentChat.openChat())?.cloud")
    finally:
        context.close()


@VIEWS
def test_its_screen_stands_beside_the_chat_on_a_click(browser, phase4_server, view):
    context, page, cloud = begin(browser, phase4_server, view)
    try:
        cloud.frames = [("activity", {"version": 1, "id": "b/tool", "kind": "tool", "name": "browser", "action": "open", "status": "running", "url": "https://fluege.example/lissabon"})]
        told(page, [helper()])
        expect(page.locator("#helperBar .helper-bar-words")).to_have_text("1 Helfer arbeitet")
        page.wait_for_timeout(500)
        expect(page.locator(".workspace-view")).to_have_count(0)
        rows = opened(page, 1)
        expect(rows.first).to_contain_text(TITLE)
        expect(rows.first.locator(".model-picker-consens-mark")).to_be_visible()
        picture(page, "3-leiste", view)
        rows.first.click()
        panel = page.locator(".workspace-view")
        expect(panel.locator(".played-screen")).to_be_visible()
        expect(panel.locator(".workspace-view-errand-title")).to_have_text(TITLE)
        expect(panel.locator(".workspace-view-status")).to_contain_text("fluege.example")
        assert fits(page)
        page.wait_for_timeout(600)
        picture(page, "4-bildschirm", view)
        spot = panel.locator(".workspace-view-screen").first.bounding_box()["y"]

        # A question of its own: one click there answers it, and nothing goes over the user's computer.
        cloud.frames.append(hold("choice", request="Soll ich auch Flüge mit einem Stopp zeigen?", choices=["Ja", "Nein, nur direkt"]))
        card = panel.locator(".agent-hold-card")
        expect(card).to_be_visible()
        assert fits(page)
        picture(page, "5-rueckfrage", view)
        read_as_seen(card)
        card.get_by_role("button", name="Nein, nur direkt").click()
        expect(card).to_have_count(0)
        assert [(said["action"], said["choice"]) for said in cloud.answers] == [("choose", 1)]
        assert cloud.decisions == []
        assert panel.locator(".workspace-view-screen").first.bounding_box()["y"] == pytest.approx(spot, abs=1)

        # A sign-in: the browser is the user's at once, and the bar says so.
        cloud.frames.append(hold("browser", request="Bitte melde dich bei fluege.example an."))
        expect(panel.locator(".workspace-view-turn-says")).to_have_text("Du hast den Browser")
        expect(panel.locator(".workspace-view-turn-request")).to_have_text("Bitte melde dich bei fluege.example an.")
        assert cloud.held[-1] == "user"
        picture(page, "6-uebernommen", view)
        panel.get_by_role("button", name="Zurückgeben").click()
        page.wait_for_function("() => App.workspaceView.holder() === 'agent'")
        cloud.frames.append(("hold", {"hold": None}))
        # Handing that browser back is no message to any chat.
        assert page.evaluate("() => window.__asked.length") == 1

        cloud.frames.append(("final", {"response": "TAP fliegt direkt."}))
        expect(panel.locator(".workspace-view-errand-state")).to_have_text("Fertig")
        picture(page, "7-fertig", view)
        panel.get_by_role("button", name="Arbeitsplatz schließen").click()
        expect(page.locator(".workspace-view")).to_have_count(0)
        told(page, [helper("done", gist="TAP fliegt direkt, 189 € hin und zurück.")], "succeeded")
        expect(rows.first).to_contain_text("TAP fliegt direkt")
    finally:
        context.close()


@SIZES
def test_a_key_goes_to_the_workspace_alone(browser, phase4_server, view):
    context, page, cloud = begin(browser, phase4_server, view)
    try:
        cloud.frames = [hold("secret", request="Ich brauche den Schlüssel für die Flugsuche.", secret="FLUG_API_KEY")]
        told(page, [helper(waiting=True)])
        expect(page.locator("#helperBar .helper-bar-words")).to_have_text("Ein Helfer wartet auf dich")
        opened(page, 1).first.click()
        card = page.locator(".workspace-view .agent-hold-card")
        expect(card).to_be_visible()
        picture(page, "8-schluessel", view)
        expect(card.locator("[data-settling]")).to_have_count(0)
        card.locator("textarea").fill("sk-geheim")
        page.evaluate("() => { window.__seen = []; const real = window.fetch; window.fetch = (url, options) => { window.__seen.push([String(url), options?.body || '']); return real(url, options); }; }")
        card.get_by_role("button", name="Speichern").click()
        expect(card).to_have_count(0)
        assert [said["value"] for said in cloud.secrets] == ["sk-geheim"]
        assert [url for url, body in page.evaluate("() => window.__seen") if "sk-geheim" in str(body)] == [f"/agent/chats/{ORDER}/requests/{ORDER}/secret"]
    finally:
        context.close()


def test_a_cut_connection_comes_back_to_the_same_order(browser, phase4_server):
    context, page, cloud = begin(browser, phase4_server, DESKTOP)
    try:
        told(page, [helper()])
        opened(page, 1).first.click()
        panel = page.locator(".workspace-view")
        expect(panel.locator(".played-screen")).to_be_visible()
        cloud.away = True
        page.wait_for_timeout(3000)
        expect(panel.locator(".workspace-view-errand-state")).to_have_text("")
        cloud.frames.append(hold("confirm", request="Soll ich den Flug wirklich reservieren?"))
        cloud.away = False
        page.evaluate("() => window.dispatchEvent(new Event('online'))")
        card = panel.locator(".agent-hold-card")
        expect(card).to_be_visible(timeout=15000)
        expect(card.locator("[data-settling]")).to_have_count(0)
        # The answer itself gets lost: the card stays, says so and takes it once more.
        cloud.away = True
        card.get_by_role("button", name="Nicht erlauben").click()
        expect(card.locator(".agent-hold-clock")).to_contain_text("Versuch es noch einmal")
        cloud.away = False
        card.get_by_role("button", name="Nicht erlauben").click()
        expect(card).to_have_count(0)
        assert [said["action"] for said in cloud.answers] == ["deny"]
    finally:
        context.close()


@pytest.mark.parametrize("code, words", [
    ("cloud_busy", "Dein Cloud-Rechner arbeitet gerade an etwas anderem"), ("allowance_reached", "Dein Tageskontingent ist aufgebraucht"),
    ("cloud_time_over", "Die Zeit deines Cloud-Rechners ist für heute aufgebraucht"), ("cloud_unavailable", "Dein Cloud-Rechner ist gerade nicht verfügbar"),
    ("hold_timeout", "Seine Frage wurde nicht rechtzeitig beantwortet"), ("cancelled", "Gestoppt")])
def test_its_row_says_why_it_ended(browser, phase4_server, code, words):
    context, page, _ = begin(browser, phase4_server, DESKTOP)
    try:
        told(page, [helper("failed", code=code)], "succeeded")
        expect(opened(page, 1).first.locator(".helper-words")).to_have_text(words)
        if code == "cloud_busy":
            picture(page, "9-belegt", DESKTOP)
        # What it left is read in the helper's window: there is no screen to show any more.
        page.locator("#helperBar .helper-row").click()
        expect(page.locator("#helperDialog .helper-label").first).to_have_text("Cloud-Rechner ·")
        expect(page.locator("#helperDialog .helper-on")).to_have_text("consens")
        expect(page.locator(".workspace-view")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_its_window_names_the_model_and_lets_the_next_order_have_another(browser, phase4_server, view):
    cloud = Cloud(turns={ORDER: [turn(0xd1, TASK, "TAP fliegt direkt, 189 € hin und zurück.", "claude", client_request_id="ask-cloud")]})
    context, page, _ = begin(browser, phase4_server, view, cloud)
    try:
        told(page, [helper(on="Muse Ember 1.1")])
        rows = opened(page, 1)
        told(page, [helper("done", on="Muse Ember 1.1", gist="TAP fliegt direkt.")], "succeeded")
        rows.first.click()
        window = page.get_by_role("dialog", name=TITLE)
        expect(window.locator(".helper-label")).to_have_text("Cloud-Rechner ·")
        expect(window.locator(".helper-on")).to_have_text("Muse Ember 1.1")
        expect(window.locator(".helper-answer")).to_contain_text("TAP fliegt direkt")
        picked = window.get_by_label("Modell für die nächsten Aufträge")
        expect(picked.locator("option:checked")).to_have_text("Muse Ember 1.1 (Standard)")
        page.wait_for_timeout(300)
        picture(page, "8-modell", view)
        assert fits(page)
        spot = window.locator(".helper-answer").bounding_box()["y"]
        other = picked.locator("option").nth(1)
        picked.select_option(other.get_attribute("value"))
        assert page.evaluate("() => App.userSettings.get('cloud_model')") == other.get_attribute("value")
        assert window.locator(".helper-answer").bounding_box()["y"] == spot
        # The order that is over ran on what it ran on.
        expect(window.locator(".helper-on")).to_have_text("Muse Ember 1.1")
        expect(page.get_by_text("Ab dem nächsten Auftrag:")).to_be_visible()
        picture(page, "9-anderes-modell", view)
        assert picked.input_value() == other.get_attribute("value")
        picked.select_option("")
        assert page.evaluate("() => App.userSettings.get('cloud_model')") is None
    finally:
        context.close()
