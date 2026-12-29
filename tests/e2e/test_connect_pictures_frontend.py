"""Pictures the AI of a chat on the user's computer names in its answer
(connect/shown.mjs, docs/connect.md, „Bilder in der Antwort"): they stand where
the words put them, whole, and nothing below moves when they arrive."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, Computer, _iso, _json, ask, device, frame, open_app, phase4_server, pick, shot, suffix, turn)

TURN = "d" * 32
SITE = """<!doctype html><body style="margin:0;font:18px system-ui;background:%(paper)s;color:%(ink)s">
<header style="padding:22px 6%%;background:%(bar)s;color:#fff;font-size:24px;font-weight:600">Blumen am Markt</header>
<h1 style="margin:36px 6%% 8px;font-size:44px;letter-spacing:-.02em">Frisch vom Feld</h1><p style="margin:0 6%% 28px;opacity:.7">Sträuße, die heute Morgen noch auf dem Feld standen.</p>
<main style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:24px;padding:0 6%%">
<div style="background:%(one)s;height:260px;border-radius:16px"></div><div style="background:%(two)s;height:260px;border-radius:16px"></div>
<div style="background:%(three)s;height:260px;border-radius:16px"></div></main>"""
OLD = dict(paper="#ffffff", ink="#222", bar="#777", one="#ddd", two="#d5d5d5", three="#ccc")
NEW = dict(paper="#f6f2ea", ink="#20302b", bar="#23423a", one="#e9b7a0", two="#c8d5b9", three="#f2d6a2")
NIGHT = dict(paper="#101413", ink="#e9efe9", bar="#1d2b26", one="#5b3a30", two="#38452f", three="#5e4c26")


def picture(context, look, width, height):
    page = context.browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=2)
    page.set_content(SITE % look)
    data = page.screenshot(type="jpeg", quality=80)
    page.close()
    return data, width * 2, height * 2


class Shown:
    """The files of the chat, each with the place its name has in the text."""

    def __init__(self, page, context):
        self.page, self.files, self.bytes, self.held = page, [], {}, []
        self.context, self.hold = context, False
        base = f"**/connect/d/{MAC}/files/*"
        page.route(base, lambda route: _json(route, {"files": [] if self.hold else self.files}))
        page.route(f"{base}/*", self.serve)

    def serve(self, route):
        if self.hold:
            self.held.append(route)
            return
        route.fulfill(body=self.bytes[route.request.url.split("?")[0].rsplit("/", 1)[-1]], content_type="image/jpeg")

    def release(self):
        self.hold = False
        for route in self.held:
            self.serve(route)
        self.held = []

    def add(self, letter, caption, look, width=1280, height=800):
        id = letter * 32
        data, wide, high = picture(self.context, look, width, height)
        self.bytes[id] = data
        self.files.append({"id": id, "name": f"{letter}.jpg", "kind": "vm_file", "mime": "image/jpeg", "status": "ready", "turn_id": TURN,
                           "size": len(data), "width": wide, "height": high, "origin": {"source": "vm", "path": f"shots/{letter}.jpg", "caption": caption, "ref": id[:12]}})
        return f"![{caption}](picture:{id[:12]})", {"id": id, "width": wide, "height": high, "title": caption}


def drawn(page, count):
    """One loads once it comes near the screen, which a jump past it does not count as."""
    pictures = page.locator("#agentAnswer .agent-vm-picture:not(.is-step)")
    expect(pictures).to_have_count(count)
    for at in range(count):
        pictures.nth(at).scroll_into_view_if_needed()
        expect(pictures.nth(at)).not_to_have_class(re.compile("is-loading"))


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_pictures_stand_where_the_words_put_them(browser, phase4_server, view):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        shown = Shown(page, context)
        first, note = shown.add("a", "Die Startseite, wie sie jetzt ist", OLD)
        before, _ = shown.add("b", "Vorher: grau, ohne Hierarchie", OLD)
        after, _ = shown.add("c", "Nachher: warme Flächen, die Überschrift führt", NEW)
        light, _ = shown.add("e", "Handy, hell", NEW, 390, 844)
        dark, _ = shown.add("f", "Handy, dunkel", NIGHT, 390, 844)
        table = [shown.add(letter, name, look)[0] for letter, name, look in [("1", "Warm", NEW), ("2", "Dunkel", NIGHT)]]
        waiting, shown.files = shown.files, []
        shown.hold = True
        pick(page, OPUS)
        ask(page, "Mach die Startseite schöner und zeig mir vorher und nachher.")
        body = page.evaluate("window.__asked[0].body")
        frame(page, "accepted", chat_id=body["chat_id"], turn_id=TURN)
        frame(page, "resources", files=waiting[:1])
        frame(page, "activity", version=1, id="m1/note", step_id="m1", kind="progress", text="So sieht die Seite gerade aus. Ich ordne sie jetzt neu.", pictures=[note])
        step = {"version": 1, "id": "c:1/tool", "step_id": "c:1", "kind": "tool", "name": "vm_exec", "command": "npm run build", "started_at": _iso(seconds=-9)}
        frame(page, "activity", **step, status="running")
        live = page.locator("#agentAnswerActivity .agent-progress-pictures .agent-vm-picture")
        expect(live).to_be_visible(timeout=9000)
        shot(page, f"bilder-1-zwischendurch-laedt-{suffix(view)}")
        shown.release()
        page.wait_for_function("() => document.querySelector('.agent-progress-pictures img')?.naturalWidth > 0")
        shown.hold = True
        shot(page, f"bilder-1-zwischendurch-{suffix(view)}")
        frame(page, "activity", **step, status="succeeded", exit_code=0, duration_ms=4000)
        # Each file is named before the words with its place.
        frame(page, "resources", files=waiting[1:3])
        text = f"Die neue Startseite steht.\n\n{before} {after}\n\n"
        words = f"{text}Die Überschrift trägt jetzt die Seite, die Karten haben Luft."
        frame(page, "delta", text=words)
        places = page.locator("#agentAnswerBody .md-picture-line .agent-vm-picture")
        expect(places).to_have_count(2)
        below = page.get_by_text("Die Überschrift trägt jetzt")
        expect(below).to_be_visible()
        page.wait_for_timeout(500)
        shot(page, f"bilder-2-platz-{suffix(view)}")
        spot = below.evaluate("one => one.getBoundingClientRect().top - document.querySelector('#agentAnswerBody').getBoundingClientRect().top")
        shown.release()
        drawn(page, 2)
        assert below.evaluate("one => one.getBoundingClientRect().top - document.querySelector('#agentAnswerBody').getBoundingClientRect().top") == pytest.approx(spot, abs=.5)
        boxes = [places.nth(at).locator(".agent-vm-picture-open").bounding_box() for at in range(2)]
        for box in boxes:
            # Whole: nothing of a picture is cut off.
            assert box["width"] / box["height"] == pytest.approx(1.6, abs=.02)
        if view[0] > 700:
            assert boxes[0]["y"] == pytest.approx(boxes[1]["y"], abs=1) and boxes[0]["height"] == pytest.approx(boxes[1]["height"], abs=1)
        else:
            assert boxes[1]["y"] > boxes[0]["y"] + boxes[0]["height"] and boxes[0]["width"] > view[0] * .8
        shot(page, f"bilder-3-vergleich-{suffix(view)}")

        frame(page, "resources", files=waiting[3:])
        whole = (f"{words}\n\nAuf dem Handy, hell und dunkel:\n\n{light}\n{dark}\n\n| Richtung | Bild | Wirkung |\n| --- | --- | --- |\n"
                 f"| Warm | {table[0]} | ruhig, nah |\n| Dunkel | {table[1]} | edel, kühl |\n\nIch würde die warme nehmen.")
        frame(page, "delta", text=whole[len(words):])
        shown.files = waiting
        answer = turn(1, body["question"], whole, "claude", id=TURN, client_request_id=body["client_request_id"], agent_activity=[
            {"version": 1, "id": "m1/note", "step_id": "m1", "kind": "progress", "text": "So sieht die Seite gerade aus. Ich ordne sie jetzt neu.", "pictures": [note]},
            {**step, "status": "succeeded", "exit_code": 0, "duration_ms": 4000}])
        computer.turns[body["chat_id"]] = [answer]
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=body["chat_id"], turn_id=TURN, bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        # All of them in the text. The one of the sentence in between stays in the history.
        expect(page.locator("#agentAnswerBody .agent-vm-picture")).to_have_count(6)
        expect(page.locator("#agentAnswer .agent-answer-pictures .agent-vm-picture")).to_have_count(0)
        drawn(page, 6)
        phones = [page.locator("#agentAnswerBody .agent-vm-picture-open").nth(at).bounding_box() for at in (2, 3)]
        assert phones[0]["y"] == pytest.approx(phones[1]["y"], abs=1), "two phones stand beside each other, also on a phone"
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        for name, spot in [("handys", page.get_by_text("Auf dem Handy, hell")), ("tabelle", page.locator("#agentAnswerBody table")), ("ende", page.get_by_text("Ich würde die warme"))]:
            spot.evaluate("one => one.scrollIntoView({ block: 'start' })")
            page.evaluate("() => window.scrollBy(0, -90)")
            shot(page, f"bilder-4-{name}-{suffix(view)}")

        places.first.locator(".agent-vm-picture-open").click()
        large = page.locator("#attachmentViewerBody .attachment-viewer-image")
        expect(large).to_be_visible()
        page.wait_for_function("() => document.querySelector('#attachmentViewerBody .attachment-viewer-image')?.naturalWidth === 2560")
        shot(page, f"bilder-5-gross-{suffix(view)}")
        page.keyboard.press("ArrowRight")
        page.keyboard.press("Escape")
        expect(large).to_be_hidden()

        # Answering a picture: it lies in the message, and the field waits for the words.
        places.first.locator(".agent-vm-picture-open").click()
        expect(large).to_be_visible()
        page.get_by_role("button", name="Zum Chat hinzufügen").last.click()
        expect(large).to_be_hidden()
        chips = page.locator("#attachmentBar .attachment-chip")
        expect(chips).to_have_count(1)
        expect(chips).to_be_in_viewport()
        expect(page.locator("#questionInput")).to_be_focused()
        if view[0] > 700:
            places.nth(1).scroll_into_view_if_needed()
            places.nth(1).hover()
            places.nth(1).get_by_role("button", name="Zum Chat hinzufügen").click()
            expect(chips).to_have_count(2)
        page.locator("#questionInput").fill("So, aber die Überschrift größer.")
        page.wait_for_timeout(300)
        shot(page, f"bilder-5-antworten-{suffix(view)}")
        assert [file["mime"] for file in page.evaluate("window.getAttachmentsPayload()")] == ["image/jpeg"] * chips.count()

        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{body['chat_id']}")
        expect(page.locator("#agentAnswerBody .agent-vm-picture")).to_have_count(6)
        page.locator("#agentAnswerActivity > details > summary").first.click()
        expect(page.locator("#agentAnswerActivity .agent-activity-pictures .agent-vm-picture")).to_be_visible()
        shot(page, f"bilder-6-verlauf-{suffix(view)}")
    finally:
        context.close()


def test_pictures_and_page_views_from_earlier_steps_open_in_their_chat(browser, phase4_server):
    chat = "a" * 32
    computer = Computer(device(), turns={chat: []})
    context, page = open_app(browser, phase4_server, computer)
    try:
        shown = Shown(page, context)
        _, note = shown.add("a", "Entwurf", OLD, 410, 260)
        _, view = shown.add("b", "Vorschau", NEW, 640, 480)
        shown.files[-1]["kind"] = "page_view"
        activity = [
            {"id": "m1/note", "step_id": "m1", "version": 1, "kind": "progress", "text": "Mein Entwurf", "pictures": [note]},
            {"id": "s1/tool", "step_id": "s1", "version": 1, "kind": "tool", "name": "browser", "status": "succeeded",
             "action": "look", "title": "Vorschau", "view": view, "duration_ms": 400},
        ]
        computer.turns[chat] = [turn(1, "Zeig die Entwürfe.", "Fertig.", "claude", id=TURN, agent_activity=activity),
                                turn(2, "Danke.", "Gerne.", "claude")]
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        history = page.locator("#threadHistory .agent-answer-activity").first
        history.locator(":scope > details > summary").click()
        pictures = history.locator(".agent-vm-picture.is-step")
        expect(pictures).to_have_count(2)
        for index, picture in enumerate([note, view]):
            tile = pictures.nth(index)
            tile.scroll_into_view_if_needed()
            expect(tile).to_have_attribute("data-files-key", "step:file:" + picture["id"])
            expect(tile.locator("img")).to_have_js_property("naturalWidth", picture["width"])
            tile.locator(".agent-vm-picture-open").click()
            expect(page.locator("#attachmentViewerBody .attachment-viewer-image")).to_have_js_property("naturalWidth", picture["width"])
            page.keyboard.press("Escape")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_many_pictures_are_all_there(browser, phase4_server, view):
    chat = "a" * 32
    computer = Computer(device(), turns={chat: []})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        shown = Shown(page, context)
        looks = [OLD, NEW, NIGHT, NEW, OLD]
        marks = [shown.add(letter, f"Entwurf {at + 1}", looks[at])[0] for at, letter in enumerate("abcef")]
        computer.turns[chat] = [turn(1, "Zeig mir alle Entwürfe.", f"Fünf Entwürfe:\n\n{' '.join(marks)}\n\nDer zweite ist mein Favorit.", "claude", id=TURN)]
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        places = page.locator("#agentAnswerBody .agent-vm-picture")
        expect(places).to_have_count(5)
        places.last.scroll_into_view_if_needed()
        drawn(page, 5)
        for at in range(5):
            box = places.nth(at).locator(".agent-vm-picture-open").bounding_box()
            assert box["width"] / box["height"] == pytest.approx(1.6, abs=.03) and box["width"] > (200 if view[0] > 700 else 140)
        shot(page, f"bilder-7-viele-{suffix(view)}")
        if view[0] > 700:
            places.first.hover()
            expect(places.first.locator(".agent-vm-picture-tools")).to_have_css("opacity", "1")
            shot(page, f"bilder-8-zeiger-{suffix(view)}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_pictures_with_a_paragraph_each_are_one_small_group(browser, phase4_server, view):
    """So the AI writes them most of the time. Nine would fill three screens one below the other."""
    chat = "a" * 32
    computer = Computer(device(), turns={chat: []})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        shown = Shown(page, context)
        looks = [NEW, NIGHT, OLD]
        marks = [shown.add(letter, f"Entwurf {at + 1}", looks[at % 3])[0] for at, letter in enumerate("abcef1234")]
        apart = "\n\n".join
        computer.turns[chat] = [turn(1, "Zeig mir alle.", f"Neun Entwürfe:\n\n{apart(marks)}\n\nDer zweite ist mein Favorit.", "claude", id=TURN)]
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        group = page.locator("#agentAnswerBody .md-picture-line")
        expect(group).to_have_count(1)
        places = group.locator(".agent-vm-picture")
        expect(places).to_have_count(9)
        expect(places.locator("visible=true")).to_have_count(6)
        group.scroll_into_view_if_needed()
        page.wait_for_function("() => [...document.querySelectorAll('#agentAnswerBody .agent-vm-picture:not([data-row-hidden]) img')].every(one => one.naturalWidth)")
        shot(page, f"bilder-9-gruppe-{suffix(view)}")
        assert group.bounding_box()["height"] < 480
        widths = {round(places.nth(at).bounding_box()["width"]) for at in range(6)}
        assert max(widths) - min(widths) <= 1
        assert places.nth(5).locator(".agent-vm-picture-open").evaluate("one => getComputedStyle(one, '::after').content") == '"+3"'
        places.nth(5).locator(".agent-vm-picture-open").click()
        expect(page.locator("#attachmentViewerCount")).to_have_text("6 / 9")
    finally:
        context.close()


def middle(page):
    return page.locator(".attachment-viewer-image").evaluate("one => { const box = one.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; }")


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_the_pictures_of_a_chat_are_a_slideshow(browser, phase4_server, view):
    """Every picture of the chat, in the order they are read. The arrows never move, so one clicks on
    without looking for them, and nothing blinks on the way; a finger carries the picture with it."""
    chat, first = "a" * 32, "b" * 32
    computer = Computer(device(), turns={chat: []})
    phone = view[0] < 700
    context, page = open_app(browser, phase4_server, computer, view, handheld=phone)
    try:
        shown = Shown(page, context)
        old = [shown.add("a", "Die Startseite, wie sie jetzt ist", OLD)[0], shown.add("b", "Der Shop", OLD, 1280, 1700)[0]]
        for file in shown.files:
            file["turn_id"] = first
        new = [shown.add("c", "Warm", NEW)[0], shown.add("e", "Handy, hell", NEW, 390, 844)[0], shown.add("f", "Handy, dunkel", NIGHT, 390, 844)[0], shown.add("1", "Dunkel", NIGHT)[0]]
        computer.turns[chat] = [turn(1, "Wie sieht es aus?", f"So:\n\n{old[0]}\n\nUnd der Shop:\n\n{old[1]}", "claude", id=first),
                                turn(2, "Mach es schöner.", f"Vier Entwürfe:\n\n{' '.join(new)}\n\nIch nehme den warmen.", "claude", id=TURN)]
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        places = page.locator("#agentAnswerBody .agent-vm-picture")
        expect(places).to_have_count(4)
        page.wait_for_function("() => [...document.querySelectorAll('#agentAnswerBody .agent-vm-picture img')].every(one => one.naturalWidth)")
        places.nth(0).locator(".agent-vm-picture-open").click()
        viewer, count = page.locator("#attachmentViewerModal"), page.locator("#attachmentViewerCount")
        strip = viewer.locator(".attachment-viewer-small")
        expect(count).to_have_text("3 / 6")
        expect(strip).to_have_count(6)
        expect(strip.locator("img")).to_have_count(6)
        expect(strip.nth(2)).to_have_attribute("aria-current", "true")
        expect(strip.nth(2)).to_have_attribute("aria-label", "Bild 3 von 6")
        page.wait_for_function("() => document.querySelectorAll('.attachment-viewer-side').length === 2")
        page.wait_for_timeout(400)
        shot(page, f"diashow-1-{suffix(view)}")
        seen = "() => { window.__blank = 0; const look = () => { if (!document.querySelector('.attachment-viewer-image')?.naturalWidth || document.querySelector('.attachment-viewer-loading')) window.__blank += 1; requestAnimationFrame(look); }; look(); }"
        page.evaluate(seen)
        if phone:
            expect(viewer.locator(".attachment-viewer-nav").first).to_be_hidden()
            cdp = context.new_cdp_session(page)
            touch = lambda kind, x=None, y=430: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [] if x is None else [{"x": x, "y": y}]})
            at = middle(page)[0]
            touch("touchStart", 330)
            for x in range(320, 169, -10):
                touch("touchMove", x)
                page.wait_for_timeout(16)
            # Under the finger, not after it.
            assert at - middle(page)[0] == pytest.approx(160, abs=12)
            shot(page, f"diashow-2-unterwegs-{suffix(view)}")
            for x in (150, 130, 100):
                touch("touchMove", x)
                page.wait_for_timeout(16)
            touch("touchEnd")
            expect(count).to_have_text("4 / 6")
            page.wait_for_timeout(450)
            assert middle(page)[0] == pytest.approx(195, abs=1)
            shot(page, f"diashow-3-{suffix(view)}")
            strip.nth(5).click()
            expect(count).to_have_text("6 / 6")
            page.wait_for_timeout(450)
            touch("touchStart", 300)
            for x in range(290, 90, -20):
                touch("touchMove", x)
                page.wait_for_timeout(16)
            touch("touchEnd")
            page.wait_for_timeout(450)
            expect(count).to_have_text("6 / 6")
            # Two quick swipes are two pages, also while the first is still on its way.
            for _ in range(2):
                touch("touchStart", 90)
                for x in range(120, 301, 45):
                    touch("touchMove", x)
                    page.wait_for_timeout(16)
                touch("touchEnd")
            expect(count).to_have_text("4 / 6")
            page.wait_for_timeout(450)
            assert middle(page)[0] == pytest.approx(195, abs=1)
            assert page.evaluate("window.__blank") == 0
            # Down closes it, as before.
            touch("touchStart", 195, 300)
            for y in range(310, 700, 30):
                touch("touchMove", 195, y)
                page.wait_for_timeout(16)
            touch("touchEnd")
            expect(viewer).to_be_hidden()
        else:
            following = page.locator("#attachmentViewerNext")
            box = following.bounding_box()
            assert 44 <= box["width"] <= 56 and 44 <= box["height"] <= 56
            spot = (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            card = viewer.locator(".attachment-viewer")
            current = viewer.locator(".attachment-viewer-image")
            assert card.bounding_box()["width"] == pytest.approx(current.bounding_box()["width"] + 34, abs=1)
            assert viewer.locator(".attachment-viewer-side").evaluate_all("""sides => sides.every(side => {
                const edge = side.closest('.attachment-viewer-body').getBoundingClientRect();
                const r = side.getBoundingClientRect();
                return r.right <= edge.left || r.left >= edge.right;
            })""")
            for place in (4, 5, 6):
                page.mouse.click(*spot)
                expect(count).to_have_text(f"{place} / 6")
                assert following.bounding_box() == box
                if place == 4:
                    page.wait_for_timeout(450)
                    shot(page, f"diashow-2-hoch-{suffix(view)}")
                    portrait = current.bounding_box()
                    assert card.bounding_box()["width"] == pytest.approx(max(320, portrait["width"]) + 34, abs=1)
                    assert viewer.locator("#attachmentViewerStrip").evaluate("""bar => {
                      const actions = document.querySelector('.attachment-viewer-actions').getBoundingClientRect();
                      const r = bar.getBoundingClientRect();
                      return r.width >= 3 * 44 && (r.right <= actions.left || r.bottom <= actions.top);
                    }""")
            page.mouse.click(*spot)
            page.wait_for_timeout(500)
            expect(count).to_have_text("6 / 6")
            expect(following).to_have_attribute("aria-disabled", "true")
            shot(page, f"diashow-3-ende-{suffix(view)}")
            # Two fingers on a trackpad: one page, and the browser stays where it is.
            page.mouse.move(640, 400)
            for delta in (-20, -40, -50, -40, -30, -20, -10, -5):
                page.mouse.wheel(delta, 0)
                page.wait_for_timeout(16)
            expect(count).to_have_text("5 / 6")
            page.wait_for_timeout(500)
            for _ in range(4):
                page.keyboard.press("ArrowLeft")
            expect(count).to_have_text("1 / 6")
            page.wait_for_timeout(500)
            # Magnified, the arrows leave the picture to the hand that moves it.
            page.locator(".attachment-viewer-image").dblclick()
            page.wait_for_timeout(450)
            shot(page, f"diashow-4-vergroessert-{suffix(view)}")
            page.keyboard.press("0")
            page.set_viewport_size({"width": 720, "height": 620})
            page.wait_for_timeout(300)
            shot(page, f"diashow-5-schmal-{suffix(view)}")
            page.set_viewport_size({"width": 1100, "height": 480})
            page.wait_for_timeout(300)
            expect(viewer.locator("#attachmentViewerStrip")).to_be_hidden()
            shot(page, f"diashow-6-flach-{suffix(view)}")
            assert page.evaluate("window.__blank") == 0
            current.click()
            expect(viewer).to_be_visible()
            # A click next to the button, inside the old invisible strip, closes.
            arrow = following.bounding_box()
            page.mouse.click(arrow["x"] + 20, arrow["y"] - 40)
            expect(viewer).to_be_hidden()
            places.nth(1).locator(".agent-vm-picture-open").click()
            expect(current).to_be_visible()
            page.wait_for_timeout(450)
            edge = current.bounding_box()
            page.mouse.click(edge["x"] - 6, edge["y"] + edge["height"] / 2)
            expect(viewer).to_be_hidden()
    finally:
        context.close()
