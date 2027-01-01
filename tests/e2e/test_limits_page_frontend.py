"""The page Limits lies over whatever was open and leads back to exactly there
(static/js/sidebar-quota.js), and says honestly how its numbers come
(static/js/quota-panel.js). The states of a card: test_connect_frontend.py."""
import re
import time

import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, MAC, PHONE, Computer, _iso, _json, ask, chat_row, device, frame, open_app, phase4_server, pick, provider, turn, OPUS, shot  # noqa: F401 - pytest finds the server here
from test_sidebar_projects_frontend import Scene, scene

LONG = "Mietvertrag Absatz für Absatz"
OTHER = "Kündigung schreiben"
TEXT = "\n\n".join(f"Absatz {number}. Genug Text, damit sich der Chat über mehrere Bildschirme zieht und man mitten darin stehen kann." for number in range(60))
ROW, PAGE, BACK = "#quotaTrigger", "#sidebarQuota.is-open", "#limitsBack"


def computer():
    chats = [chat_row(1, LONG, provider="claude"), chat_row(2, OTHER, provider="claude")]
    return Computer(device(), chats=chats, turns={chats[0]["id"]: [turn(1, "Was steht darin?", TEXT, "claude")], chats[1]["id"]: [turn(2, "Wie kündige ich?", "Schriftlich.", "claude")]})


def into_the_middle(page):
    """A long chat, read half way, with a message begun and a passage marked."""
    page.locator("#bookmarksContainer .bookmark", has_text=LONG).click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Absatz 59")
    page.locator("#questionInput").fill("Und was heißt das für die Kaution?")
    page.evaluate("""() => { dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      document.querySelectorAll('#agentAnswerBody p')[28].scrollIntoView({ block: 'center', behavior: 'instant' }); }""")
    page.wait_for_timeout(500)
    page.evaluate("() => { const field = document.getElementById('questionInput'); field.focus({ preventScroll: true }); field.setSelectionRange(8, 11); window.__before = field; }")


PLACE = """() => ({ y: Math.round(scrollY), url: location.href, draft: questionInput.value, from: questionInput.selectionStart, to: questionInput.selectionEnd,
  focus: document.activeElement.id, page: App.watch.openPage(), alive: !document.querySelector('[inert]') })"""


def opened(page):
    expect(page.locator(PAGE)).to_be_visible()
    expect(page.locator(ROW)).to_have_attribute("aria-expanded", "true")


def closed(page):
    expect(page.locator(PAGE)).to_have_count(0)
    expect(page.locator(ROW)).to_have_attribute("aria-expanded", "false")
    page.wait_for_function("() => !history.state?.limits")


def leave_by_row(page):
    page.locator(ROW).click()


def leave_by_link(page):
    page.locator(BACK).click()


def leave_by_escape(page):
    page.keyboard.press("Escape")


def leave_by_browser(page):
    page.go_back()


@pytest.mark.parametrize("leave", [leave_by_link, leave_by_row, leave_by_escape, leave_by_browser])
def test_every_way_back_leads_to_the_same_place_in_a_long_chat(browser, phase4_server, leave):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer())
    try:
        into_the_middle(page)
        before, entries = page.evaluate(PLACE), page.evaluate("history.length")
        assert before["y"] > 800
        asked = []
        page.on("request", lambda request: asked.append(request.url) if "/conversation" in request.url or request.resource_type == "document" else None)
        for _ in range(3):
            page.locator(ROW).click()
            opened(page)
            expect(page.locator(BACK)).to_have_text("Zurück zum Chat")
            expect(page.locator("#questionInput")).to_have_js_property("value", before["draft"])
            # Neither keys nor the wheel reach the chat that is covered.
            page.mouse.move(800, 500)
            page.mouse.wheel(0, 900)
            page.keyboard.press("PageDown")
            page.wait_for_timeout(150)
            assert page.evaluate("Math.round(scrollY)") == before["y"]
            leave(page)
            closed(page)
            assert page.evaluate(PLACE) == before
        # However often it was opened, one step back leaves the chat.
        assert page.evaluate("history.length") <= entries + 1
        assert not asked
        page.go_back()
        page.wait_for_function("title => !document.getElementById('agentAnswerBody')?.textContent.includes(title)", arg="Absatz 59")
    finally:
        context.close()


def test_two_clicks_on_the_same_spot_and_both_ways_at_once(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer())
    try:
        into_the_middle(page)
        before = page.evaluate(PLACE)
        box = page.locator(ROW).bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        # A double click opens and does not close again at once.
        page.mouse.dblclick(x, y)
        page.wait_for_timeout(200)
        opened(page)
        page.wait_for_timeout(400)
        page.mouse.click(x, y)
        closed(page)
        assert page.evaluate(PLACE) == before
        # The link stands beside the row, at its height, and is large enough to be hit.
        page.wait_for_timeout(500)
        page.mouse.click(x, y)
        opened(page)
        link = page.locator(BACK).bounding_box()
        assert abs(link["y"] + link["height"] / 2 - y) < 1.5
        assert 0 <= link["x"] - page.evaluate("document.querySelector('.sidebar').getBoundingClientRect().right") <= 30
        assert link["height"] >= 36
        # From the press to the frame that shows it: under a tenth of a second, both ways.
        page.locator(BACK).click()
        closed(page)
        took = page.evaluate("""async () => { const painted = () => new Promise(done => requestAnimationFrame(() => setTimeout(done)));
          const times = [];
          for (let round = 0; round < 6; round++) { const began = performance.now(); quotaTrigger.click(); await painted(); times.push(performance.now() - began); await new Promise(done => setTimeout(done, 120)); }
          return times; }""")
        assert sorted(took)[len(took) // 2] < 100, took
    finally:
        context.close()


def test_an_answer_goes_on_behind_the_page(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer())
    try:
        pick(page, OPUS)
        ask(page, "Was steht in Absatz vier?")
        frame(page, "delta", text="Der vierte Absatz regelt")
        expect(page.locator("#agentAnswerBody")).to_contain_text("regelt")
        page.locator(ROW).click()
        opened(page)
        frame(page, "delta", text=" die Nebenkosten und")
        page.wait_for_function("() => document.getElementById('agentAnswerBody').textContent.includes('Nebenkosten')")
        # Escape belongs to the page that is on top, not to the answer behind it.
        page.keyboard.press("Escape")
        closed(page)
        assert page.evaluate("() => window.isRunActive()")
        frame(page, "delta", text=" die Heizung.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Der vierte Absatz regelt die Nebenkosten und die Heizung.")
    finally:
        context.close()


def test_from_projects_and_from_a_project(browser, phase4_server):  # noqa: F811
    context, page = scene(browser, phase4_server, "schmal-hell", Scene("viele", led=True))
    try:
        # Too narrow for a project beside its chat: it has a page of its own. Low enough to scroll.
        page.set_viewport_size({"width": 1180, "height": 560})
        page.locator("#sidebarProjects").click()
        expect(page.locator("#projectsPage")).to_be_visible()
        page.locator("#projectsPage .project-tile").last.scroll_into_view_if_needed()
        page.wait_for_timeout(300)
        place = "() => [Math.round(scrollY), location.pathname + location.hash, App.watch.openPage()]"
        for words, target in (("Zurück zu Projekte", "projects"), ("Zurück zum Projekt", "project")):
            if target == "project":
                page.locator("#projectsPage .project-tile").first.click()
                expect(page.locator("#projectPage")).to_be_visible()
                page.wait_for_timeout(400)
            before = page.evaluate(place)
            assert before[2] == target and (target != "projects" or before[0] > 20), before
            for leave in (leave_by_link, leave_by_browser, leave_by_escape, leave_by_row):
                page.locator(ROW).click()
                opened(page)
                expect(page.locator(BACK)).to_have_text(words)
                page.wait_for_timeout(500)
                leave(page)
                closed(page)
                page.wait_for_timeout(100)
                assert page.evaluate(place) == before, leave.__name__
        # And from there the browser still knows its way.
        page.go_back()
        expect(page.locator("#projectsPage")).to_be_visible()
    finally:
        context.close()


def test_usage_and_a_reload_keep_the_way_back(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer())
    try:
        into_the_middle(page)
        before = page.evaluate(PLACE)
        page.locator(ROW).click()
        opened(page)
        page.locator("#quotaUsage").click()
        expect(page.locator("#usagePage")).to_be_visible(timeout=15000)
        expect(page.locator(PAGE)).to_have_count(0)
        back = page.locator("#watchBackToChat")
        expect(back).to_have_text("Zurück zu Limits")
        back.click()
        opened(page)
        expect(page.locator(BACK)).to_have_text("Zurück zum Chat")
        page.wait_for_timeout(400)
        page.locator(BACK).click()
        closed(page)
        page.wait_for_timeout(400)
        now = page.evaluate(PLACE)
        assert {**now, "focus": ""} == {**before, "focus": ""}
        # Loaded on the page itself: the chat opens under it, and there is a way back.
        page.locator(ROW).click()
        opened(page)
        page.reload()
        opened(page)
        page.wait_for_function("() => document.getElementById('agentAnswerBody')?.textContent.includes('Absatz 59')")
        page.locator(BACK).click()
        closed(page)
        assert page.evaluate("location.href") == before["url"]
    finally:
        context.close()


def test_a_chat_chosen_beside_the_page_opens_as_always(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer())
    try:
        into_the_middle(page)
        here = page.evaluate("location.href")
        page.locator(ROW).click()
        opened(page)
        page.locator("#bookmarksContainer .bookmark", has_text=OTHER).click()
        expect(page.locator(PAGE)).to_have_count(0)
        expect(page.locator("#agentAnswerBody")).to_contain_text("Schriftlich.")
        page.wait_for_function("here => location.href !== here", arg=here)
        # One step back is the chat before, not the page that was left.
        page.go_back()
        page.wait_for_function("here => location.href === here", arg=here)
        expect(page.locator("#agentAnswerBody")).to_contain_text("Absatz 59")
        expect(page.locator(PAGE)).to_have_count(0)
        # The chat that is covered needs no opening: its row leads back, as the link does.
        page.wait_for_timeout(300)
        page.evaluate("() => scrollTo({ top: 900, behavior: 'instant' })")
        page.wait_for_timeout(300)
        place = page.evaluate("Math.round(scrollY)")
        page.locator(ROW).click()
        opened(page)
        page.locator("#bookmarksContainer .bookmark", has_text=LONG).click()
        closed(page)
        assert page.evaluate("Math.round(scrollY)") == place
        # Another page opens from here in one step as well.
        page.locator(ROW).click()
        opened(page)
        page.locator("#viewSwitchWatches").click()
        expect(page.locator("#watchDashboard")).to_be_visible()
        expect(page.locator(PAGE)).to_have_count(0)
        page.go_back()
        page.wait_for_function("here => location.href === here && App.watch.openPage() === ''", arg=here)
        expect(page.locator(PAGE)).to_have_count(0)
    finally:
        context.close()


def test_the_way_back_without_the_sidebar(browser, phase4_server):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer())
    try:
        page.locator("#sidebarToggleInner").click()
        expect(page.locator(ROW)).not_to_be_in_viewport()
        page.evaluate("() => App.usageLimit.openLimits()")
        opened(page)
        page.wait_for_timeout(300)
        link = page.locator(BACK).bounding_box()
        assert link["x"] < 30 and link["y"] > DESKTOP[1] * 0.7
        shot(page, "limits-seite-ohne-leiste")
        page.keyboard.press("Escape")
        closed(page)
    finally:
        context.close()


# --- How the numbers come -------------------------------------------------------

STATE, REFRESH = "#quotaState", "#quotaRefresh"


def value(page, plan, window=0):
    return page.locator(f'#quotaSources [data-source^="{plan}"] .limit').nth(window).locator(".limit-value")


def test_known_numbers_stand_at_once_and_new_ones_glide_in(browser, phase4_server):  # noqa: F811
    """The computer takes three seconds: until then the known number stands with
    a quiet sign, then the new one comes by itself and the sign goes."""
    own = Computer(device(), access=("claude",))
    asked = []

    def usage(route):
        asked.append(time.monotonic())
        _json(route, {"status": "sent"})

    def state(route):
        if asked and time.monotonic() - asked[0] > 3:
            own.devices[0]["providers"]["claude"] = provider("claude", used=(0.9, 0.61)) | {"usage_at": _iso()}
        _json(route, own.state())

    context, page = open_app(browser, phase4_server, own, extra=lambda page: (page.route("**/connect/d/*/usage", usage), page.route("**/agent/connect", state)))
    try:
        page.locator(ROW).click()
        opened(page)
        expect(value(page, "claude")).to_have_text("62 %", timeout=400)
        card = page.locator('#quotaSources [data-source^="claude"]')
        box = card.bounding_box()
        card.evaluate("node => { node.__same = true; }")
        expect(page.locator(STATE)).to_have_text("Wird aktualisiert…", timeout=1500)
        expect(value(page, "claude")).to_have_text("10 %", timeout=8000)
        expect(page.locator(STATE)).to_have_text(re.compile(r"^Stand \d\d:\d\d$"), timeout=2000)
        # The same card in the same place: nothing was drawn anew and nothing jumped.
        assert card.evaluate("node => node.__same") and card.bounding_box() == box
        expect(card.locator(".limit").first).to_have_attribute("data-state", "low")
        # Nobody asks on once it is there.
        lists = []
        page.on("request", lambda request: lists.append(request.url) if request.url.endswith("/agent/connect") else None)
        page.wait_for_timeout(2500)
        assert not lists and len(asked) == 1
    finally:
        context.close()


def test_a_computer_that_says_nothing_ends_the_wait(browser, phase4_server):  # noqa: F811
    claude = provider("claude") | {"usage": [], "usage_at": ""}
    context, page = open_app(browser, phase4_server, Computer(device(claude=claude, chatgpt=provider("chatgpt") | {"usage": [], "usage_at": ""})))
    try:
        page.locator(ROW).click()
        opened(page)
        cards = page.locator("#quotaSources .limits-source")
        reason = page.locator('#quotaSources [data-source^="claude"] .limits-reason')
        expect(reason).to_have_text("MacBook Pro wird gefragt…")
        boxes = [card.bounding_box() for card in cards.all()]
        expect(value(page, "claude")).to_have_text("–")
        expect(page.locator(REFRESH)).to_have_attribute("aria-busy", "true")
        expect(page.locator(REFRESH)).to_have_attribute("aria-busy", "false", timeout=20000)
        expect(page.locator(STATE)).to_have_text(re.compile("^Stand "))
        expect(reason).to_have_text("Claude hat keine Werte geschickt. Versuch es später noch einmal.")
        expect(page.locator('#quotaSources [data-source^="chatgpt"] .limits-reason')).to_have_text("Verbrauch unbekannt. ChatGPT nennt neue Werte mit der nächsten Antwort.")
        assert [card.bounding_box() for card in cards.all()] == boxes
        assert "0 %" not in page.locator("#quotaSources").inner_text()
        # The next visit knows who stays silent and doesn't wait as long again.
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        if not page.locator(PAGE).count():
            page.locator(ROW).click()
        opened(page)
        expect(page.locator(REFRESH)).to_have_attribute("aria-busy", "true")
        expect(page.locator(REFRESH)).to_have_attribute("aria-busy", "false", timeout=5000)
    finally:
        context.close()


@pytest.mark.parametrize("status,words", [(503, "MacBook Pro hat nicht geantwortet. Versuch es noch einmal."),
                                          (404, "MacBook Pro braucht dafür eine neuere Version von consens.")])
def test_a_refused_question_says_why(browser, phase4_server, status, words):  # noqa: F811
    old = provider("claude") | {"usage_at": _iso(minutes=-50)}
    context, page = open_app(browser, phase4_server, Computer(device(claude=old), access=("claude",)),
                             extra=lambda page: page.route("**/connect/d/*/usage", lambda route: _json(route, {"error": "x", "code": "x"}, status)))
    try:
        page.locator(ROW).click()
        opened(page)
        expect(page.locator('#quotaSources [data-source^="claude"] .limits-reason')).to_have_text(words)
        expect(page.locator('#quotaSources [data-source^="claude"] .limits-about')).to_have_text(re.compile("Stand "))
        expect(value(page, "claude")).to_have_text("62 %")
        expect(page.locator(REFRESH)).to_have_attribute("aria-busy", "false", timeout=3000)
    finally:
        context.close()


def test_without_a_connection_the_last_numbers_stay_and_a_click_tries_again(browser, phase4_server):  # noqa: F811
    own, broken = Computer(device(), access=("claude",)), []

    def state(route):
        if broken:
            route.abort()
        else:
            _json(route, own.state())

    context, page = open_app(browser, phase4_server, own, extra=lambda page: page.route("**/agent/connect", state))
    try:
        broken.append(True)
        page.locator(ROW).click()
        opened(page)
        page.locator(REFRESH).click(timeout=3000)
        expect(page.locator(STATE)).to_have_text("Keine Verbindung. Das sind die letzten bekannten Werte.", timeout=5000)
        expect(value(page, "claude")).to_have_text("62 %")
        shot(page, "limits-seite-keine-verbindung")
        broken.clear()
        own.devices[0]["providers"]["claude"] = provider("claude", used=(0.5, 0.61)) | {"usage_at": _iso()}
        page.wait_for_timeout(700)
        page.locator(REFRESH).click()
        expect(value(page, "claude")).to_have_text("50 %", timeout=5000)
        expect(page.locator(".limits-state")).not_to_have_class(re.compile("is-lost"), timeout=15000)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, (1280, 600, "light"), (320, 640, "light")], ids=lambda view: f"{view[0]}x{view[1]}-{view[2]}")
def test_nothing_is_cut_or_covered(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, computer(), view)
    try:
        page.evaluate("() => App.sidebarQuota.setOpen(true, { trigger: document.querySelector('.model-picker-display') })")
        expect(page.locator(PAGE)).to_be_visible()
        page.wait_for_timeout(1000)
        shot(page, f"limits-seite-{view[0]}x{view[1]}-{view[2]}")
        found = page.evaluate("""() => { const panel = document.getElementById('sidebarQuota'), back = document.getElementById('limitsBack').getBoundingClientRect();
          const cut = [...panel.querySelectorAll('.limit-name, .limit-sub, .limit-pace, .limit-left, .limits-title, .limits-state')].filter(node => node.getClientRects().length && node.scrollWidth > node.clientWidth + 1).map(node => node.textContent);
          const covered = back.width && !panel.dataset.long ? [...panel.querySelectorAll('.limits-source')].filter(card => { const box = card.getBoundingClientRect(); return box.bottom > back.top && box.top < back.bottom && box.left < back.right; }).length : 0;
          return { cut, covered, wide: panel.scrollWidth > panel.clientWidth + 1 }; }""")
        assert found == {"cut": [], "covered": 0, "wide": False}, found
        if view[0] < 700:
            small = page.evaluate("""() => [...document.querySelectorAll('#sidebarQuota button, #sidebarQuota a')].filter(node => node.getClientRects().length).map(node => {
              const box = node.getBoundingClientRect(), over = getComputedStyle(node, '::after'), more = side => Math.max(0, -parseFloat(over[side]) || 0);
              return [node.textContent.trim() || node.id, box.height + more('top') + more('bottom')]; }).filter(([, height]) => height < 44)""")
            assert not small, small
    finally:
        context.close()


def test_a_phone_opens_the_sheet_from_the_drawer_and_comes_back_to_it(browser, phase4_server):
    context, page = open_app(browser, phase4_server, computer(), PHONE)
    try:
        page.locator("#toggleSidebarButton").click()
        page.locator(ROW).click()
        opened(page)
        expect(page.locator(PAGE)).to_have_attribute("data-as", "sheet")
        page.keyboard.press("Escape")
        expect(page.locator(PAGE)).to_have_count(0)
        expect(page.locator(ROW)).to_be_focused()
        expect(page.locator(ROW)).to_be_in_viewport()
    finally:
        context.close()
