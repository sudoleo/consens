"""What the AI of a chat on the user's computer saw of its own project
(docs/connect.md, „Der Browser der KI"): one quiet line with a picture."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, Computer, _iso, _json, ask, device, frame, open_app, phase4_server, pick, shot, suffix, turn)

WIDE, SMALL = (1440, 900, "light"), (320, 568, "light")
VIEWS = [WIDE, DARK, PHONE, PHONE_DARK, SMALL]
FIRST, SECOND = "a" * 32, "b" * 32
SHOP = """<!doctype html><body style="margin:0;font:16px system-ui;background:#f6f2ea;color:#222">
<header style="padding:20px 48px;background:#23423a;color:#fff;font-size:22px">Blumen am Markt</header>
<main style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px;padding:40px 48px">
<div style="background:#fff;height:320px;border-radius:12px"></div><div style="background:#fff;height:320px;border-radius:12px"></div>
<div style="background:%s;height:320px;border-radius:12px"></div></main>"""


def pictures(context):
    page = context.new_page()
    page.set_viewport_size({"width": 1280, "height": 800})
    made = []
    for colour in ("#fff", "#e9b7a0"):
        page.set_content(SHOP % colour)
        made.append(page.screenshot(type="jpeg", quality=70))
    page.close()
    return dict(zip((FIRST, SECOND), made, strict=True))


def step(number, **more):
    return {"version": 1, "id": f"c:{number}/tool", "step_id": f"c:{number}", "kind": "tool", "name": "browser", "started_at": _iso(seconds=-2), **more}


def seen(id, **more):
    return dict(status="succeeded", title="Blumen am Markt", url="http://localhost:5173/", page='heading 1 "Blumen am Markt"',
                view={"id": id, "width": 1280, "height": 800}, duration_ms=900, **more)


@pytest.mark.parametrize("view", VIEWS, ids=lambda view: f"{view[0]}-{view[2]}")
def test_a_look_at_the_page_is_a_line_with_its_picture(browser, phase4_server, view):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        shown = pictures(context)
        asked = []

        def picture(route):
            asked.append(route.request.url.split("?")[0].rsplit("/", 1)[-1])
            route.fulfill(body=shown[asked[-1]], content_type="image/jpeg")
        base = f"**/connect/d/{MAC}/files/*"
        page.route(base, lambda route: _json(route, {"files": [
            {"id": id, "name": "page.jpg", "kind": "page_view", "mime": "image/jpeg", "status": "ready", "turn_id": "d" * 32, "size": len(data)}
            for id, data in shown.items()]}))
        page.route(f"{base}/*", picture)
        pick(page, OPUS)
        ask(page, "Bau mir eine Seite für meinen Blumenladen und schau, ob sie gut aussieht.")
        body = page.evaluate("window.__asked[0].body")
        frame(page, "accepted", chat_id=body["chat_id"], turn_id="d" * 32)
        frame(page, "activity", version=1, id="m1/note", kind="progress", text="Die Seite steht. Ich sehe sie mir jetzt an.")
        frame(page, "activity", **step(1, status="running", action="look"))
        work = page.locator("#agentAnswerActivity")
        expect(work).to_contain_text("Seite")
        shot(page, f"seite-1-laeuft-{view[0]}-{view[2]}")
        frame(page, "activity", **step(1, action="look", **seen(FIRST)))
        frame(page, "activity", **step(2, status="running", action="click", target="In den Korb"))
        frame(page, "activity", **step(2, action="click", target="In den Korb", **seen(SECOND)))
        frame(page, "delta", text="Alles sitzt.")
        shot(page, f"seite-2-antwort-{view[0]}-{view[2]}")
        answer = turn(1, body["question"], "Alles sitzt. Der Knopf legt die Blumen in den Korb.", "claude", id="d" * 32, client_request_id=body["client_request_id"],
                      agent_activity=[step(1, action="look", **seen(FIRST)), step(2, action="click", target="In den Korb", **seen(SECOND))])
        computer.turns[body["chat_id"]] = [answer]
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=body["chat_id"], turn_id=answer["id"], bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("in den Korb")
        # The answer's own files are none of these.
        expect(page.locator("#agentAnswer .agent-file-row, #agentAnswer .agent-answer-pictures .agent-vm-picture")).to_have_count(0)
        shot(page, f"seite-3-fertig-{view[0]}-{view[2]}")
        head = work.locator("summary").first
        if not work.locator(".agent-vm-picture.is-step").first.is_visible():
            head.click()
        frames = work.locator(".agent-vm-picture.is-step")
        expect(frames).to_have_count(2)
        expect(frames.first).to_be_visible()
        page.wait_for_function("() => [...document.querySelectorAll('#agentAnswerActivity .agent-vm-picture img')].some(one => one.naturalWidth > 0)")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        box = frames.first.bounding_box()
        assert box["height"] <= 221 and box["x"] + box["width"] <= view[0]
        shot(page, f"seite-4-offen-{view[0]}-{view[2]}")
        frames.first.locator(".agent-vm-picture-open").click()
        large = page.locator("#attachmentViewerBody .attachment-viewer-image")
        expect(large).to_be_visible()
        shot(page, f"seite-5-gross-{view[0]}-{view[2]}")
        page.keyboard.press("ArrowRight")
        page.keyboard.press("Escape")
        expect(large).to_be_hidden()
        assert set(asked) <= {FIRST, SECOND}
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_what_the_page_loads_from_elsewhere_is_asked_in_its_own_words(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    try:
        pick(page, OPUS)
        ask(page, "Schau dir die Seite an.")
        frame(page, "accepted", status="accepted")
        frame(page, "hold", hold={"id": "b00000000007", "timeout_seconds": 43200, "kind": "access", "proof": True, "at": _iso(),
                                  "access": {"kind": "network", "host": "fonts.example.com", "page": True, "loads": True}})
        expect(page.get_by_text("Darf die Seite, die Claude geöffnet hat, etwas von fonts.example.com laden?")).to_be_visible()
        shot(page, f"nachladen-{suffix(view)}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, SMALL], ids=lambda view: f"{view[0]}-{view[2]}")
def test_a_website_stands_with_its_name_and_its_address(browser, phase4_server, view):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        shown = pictures(context)
        url = "https://www.buchladen.example/titel/ein-langer-name-der-nicht-in-die-zeile-passt?filiale=12"
        base = f"**/connect/d/{MAC}/files/*"
        page.route(base, lambda route: _json(route, {"files": [
            {"id": FIRST, "name": "page.jpg", "kind": "page_view", "mime": "image/jpeg", "status": "ready", "turn_id": "d" * 32, "size": len(shown[FIRST])}]}))
        page.route(f"{base}/*", lambda route: route.fulfill(body=shown[FIRST], content_type="image/jpeg"))
        pick(page, OPUS)
        ask(page, "Liegt das Buch in der Filiale am Marienplatz?")
        body = page.evaluate("window.__asked[0].body")
        frame(page, "accepted", chat_id=body["chat_id"], turn_id="d" * 32)
        done = step(1, action="open", **{**seen(FIRST), "title": "Der lange Weg | Buchladen", "url": url,
                                         "sources": [{"url": url, "title": "Der lange Weg | Buchladen"}]})
        frame(page, "activity", **done)
        answer = turn(1, body["question"], "Ja, zwei Exemplare liegen dort.", "claude", id="d" * 32,
                      client_request_id=body["client_request_id"], agent_activity=[done])
        computer.turns[body["chat_id"]] = [answer]
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=body["chat_id"], turn_id=answer["id"], bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("zwei Exemplare")
        work = page.locator("#agentAnswerActivity")
        source = work.locator(".agent-activity-sources a").first
        if not source.is_visible():
            work.locator("summary").first.click()
        expect(source).to_be_visible()
        assert source.get_attribute("href") == url
        page.wait_for_function("() => [...document.querySelectorAll('#agentAnswerActivity .agent-vm-picture img')].some(one => one.naturalWidth > 0)")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        shot(page, f"webseite-{view[0]}-{view[2]}")
    finally:
        context.close()
