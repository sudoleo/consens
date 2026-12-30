"""The page Projects, a project and the way between them, and where a new
project begins (docs/codebase-map.md "Projekte"), in the made-up station of
test_sidebar_projects_frontend.py. How a project comes to be and is stored:
test_chat_projects.py. What happens in one: test_project_page_real.py."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import MAC, OPUS, _iso, _json, chat_row, device, open_app, phase4_server, pick, shot  # noqa: F401 - pytest finds the server here
from test_ios_navigation import keyboard, state, tap
from test_sidebar_projects_frontend import AT_WORK, LONG, SHOP, VIEWS, VM, Scene, chat, folder, snap
from test_sidebar_projects_frontend import scene as any_scene
from test_touch_layers import lift, swipe

PHONES = {"handy-hell", "handy-dunkel", "klein-hell"}


def scene(browser, server, name="schmal-dunkel", computer=None, **more):
    """The folders of the made-up computer have projects in them."""
    return any_scene(browser, server, name, computer or Scene(led=True), **more)


def press(page, at):
    """As a person does it: with a finger on a phone."""
    at.tap() if page.viewport_size["width"] < 700 else at.click()


def overview(page):
    """All projects, opened from the list of chats."""
    press(page, page.locator("#sidebarProjects"))
    expect(page.locator("#projectsPage")).to_be_visible()
    page.wait_for_function("() => !document.body.classList.contains('is-paging') && document.getElementById('appSidebar').getAnimations().length === 0")
    return page.locator("#projectsPage .project-tile")


def into(page, name):
    press(page, page.locator("#projectsPage .project-tile", has_text=name))
    expect(page.locator("#projectPageTitle")).to_have_text(name)
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")


def names(page):
    return page.locator("#projectsPage .project-tile-name").all_text_contents()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-dunkel", "klein-hell"])
def test_from_all_projects_into_one_and_back_to_the_same_place(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("viele", led=True))
    try:
        everything = page.locator("#bookmarksContainer > .bookmark > p").all_text_contents()
        tiles = overview(page)
        snap(page, f"projekte-{name}")
        order = names(page)
        # What is at work stands first, then what was used last. One name in it is long.
        assert order[:3] == ["roesterei-shop", "consens", "Portugal im Mai"] and len(order) == 12
        expect(tiles.first).to_have_accessible_name("roesterei-shop Arbeitet")
        # A long name and the status both keep their own space, including on the smallest phone.
        overlaps = tiles.evaluate_all("""tiles => tiles.flatMap(tile => {
          const menu = tile.parentElement.querySelector('.project-options').getBoundingClientRect();
          const range = document.createRange();
          return [...tile.querySelectorAll('.project-tile-name,.project-tile-word')].flatMap(label => {
            range.selectNodeContents(label);
            const bottom = label.getBoundingClientRect().bottom;
            return [...range.getClientRects()].some(r => r.top < bottom && r.left < menu.right && r.right > menu.left && r.top < menu.bottom && r.bottom > menu.top)
              ? [label.textContent] : [];
          });
        })""")
        assert not overlaps, overlaps
        assert page.url.endswith("/app/projects")
        boxes = tiles.evaluate_all("tiles => tiles.map(tile => { const { width, height } = tile.getBoundingClientRect(); return [Math.round(width), Math.round(height)]; })")
        assert len(set(map(tuple, boxes))) == 1, boxes
        # Low enough that there is something to scroll, on a wide screen as well.
        page.set_viewport_size({"width": page.viewport_size["width"], "height": 560})
        page.locator("#projectsPage .project-tile", has_text="garten-app").scroll_into_view_if_needed()
        page.evaluate("() => scrollBy(0, 40)")
        stood = page.evaluate("() => scrollY")
        assert stood > 0
        for back in (page.locator("#projectPageBack"), None):
            into(page, "garten-app")
            assert "/app/project#" in page.url
            # On a wide screen its field is that of a chat, one line high, also where a new chat is behind it.
            if name == "schmal-hell":
                expect(page.locator("body")).to_have_class(re.compile(r"\bis-project-field\b"))
                assert page.locator(".chat-input-container").evaluate("field => field.getBoundingClientRect().height") <= 52
            press(page, back) if back else page.go_back()
            expect(page.locator("#projectsPage")).to_be_visible()
            expect(page.locator("#projectPage")).to_be_hidden()
            page.wait_for_function("at => scrollY === at && !document.body.classList.contains('is-paging')", arg=stood)
            assert names(page) == order
        # The way went no step further than it came: one step back leads to the chat.
        page.go_back()
        expect(page.locator("#projectsPage")).to_be_hidden()
        assert page.url.endswith("/app")
        assert page.locator("#bookmarksContainer > .bookmark > p").all_text_contents() == everything
    finally:
        context.close()


def test_no_line_of_a_name_begins_with_its_hyphen(browser, phase4_server):
    for name in ("handy-hell", "klein-hell"):
        context, page = scene(browser, phase4_server, name)
        try:
            overview(page)
            title = page.locator(".project-tile-name", has_text=LONG["name"])
            lines = title.evaluate("""node => { const text = node.firstChild, range = document.createRange(), lines = [];
              for (let index = 0; index < text.length; index++) { range.setStart(text, index); range.setEnd(text, index + 1); const { top } = range.getBoundingClientRect();
                if (!lines.length || Math.abs(lines.at(-1).top - top) > 4) lines.push({ top, words: "" }); lines.at(-1).words += text.data[index]; }
              return lines.map(line => line.words); }""")
            # A part that has room in a line stays in one piece, on the smallest phone too.
            assert len(lines) > 1 and all(line.endswith("-") for line in lines[:-1]), lines
            assert lines[0] == "kundenportal-", lines
        finally:
            context.close()


@pytest.mark.parametrize("name", ["handy-hell", "klein-hell"])
def test_the_finger_takes_a_project_back_to_all_of_them(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        overview(page)
        into(page, "Portugal im Mai")
        cdp, width = context.new_cdp_session(page), page.viewport_size["width"]
        # Not far enough: the project stays.
        swipe(cdp, page, (60, 400), (110, 402))
        lift(cdp)
        page.wait_for_function("() => !document.body.classList.contains('is-paging')")
        expect(page.locator("#projectPageTitle")).to_be_visible()
        swipe(cdp, page, (60, 400), (width - 20, 404))
        # All projects lie below it while it goes.
        expect(page.locator("#projectsPage .project-tile").first).to_be_visible()
        snap(page, f"zurueck-mit-dem-finger-{name}")
        lift(cdp)
        page.wait_for_function("() => !document.body.classList.contains('is-paging') && location.pathname === '/app/projects'")
        expect(page.locator("#projectPage")).to_be_hidden()
        assert page.evaluate("() => [document.getElementById('projectPage'), document.querySelector('.input-section')].every(one => !one.style.translate)")
        # The list of chats stayed where it is.
        assert page.locator("#appSidebar").bounding_box()["x"] + page.locator("#appSidebar").bounding_box()["width"] <= 0
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell"])
def test_an_account_without_a_project_finds_only_the_way_to_the_first(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("leer"))
    try:
        overview(page)
        expect(page.locator("#projectsPageNew")).to_be_visible()
        assert names(page) == []
        snap(page, f"projekte-leer-{name}")
        # And no chat can be moved into one that is not there.
        row = chat(page, "Wärmepumpe im Altbau")
        if name in PHONES:
            page.go_back()
            expect(page.locator("#projectsPage")).to_be_hidden()
            page.locator("#toggleSidebarButton").tap()
            page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().left === 0")
            box = row.bounding_box()
            finger = context.new_cdp_session(page)
            finger.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": box["x"] + 90, "y": box["y"] + 20, "id": 1}]})
            page.wait_for_timeout(700)
            lift(finger)
        else:
            row.hover()
            row.locator(".bookmark-menu-button").click()
        expect(page.locator(".bookmark-menu .bookmark-menu-item").first).to_be_visible()
        expect(page.locator('.bookmark-menu-item[data-action="move"]')).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell"])
def test_an_account_without_a_computer_has_its_projects_too(browser, phase4_server, name):
    computer = Scene(led=True)
    computer.chats.clear()
    computer.devices.clear()
    context, page = open_app(browser, phase4_server, computer, VIEWS[name][0], handheld=name in PHONES, path="/app/projects",
                             ready="() => document.querySelectorAll('#projectsPage .project-tile').length > 1")
    try:
        assert names(page) == ["Portugal im Mai", "Umzug nach Leipzig mit allem, was dazugehört"]
        into(page, "Portugal im Mai")
        expect(page.locator(".project-results .project-from-name")).to_have_text(["Vier Tage Lissabon", "Nachtzug oder Flug"])
        expect(page.locator(".input-section .chat-input-container")).to_be_visible()
        expect(page.locator("#composerAccess")).to_have_count(0)
        press(page, page.locator("#projectPageBack"))
        press(page, page.locator("#projectsPageNew"))
        field = page.locator("#questionInput")
        expect(field).to_have_attribute("placeholder", "Worum geht es?")
        expect(page.locator("#composerAccess")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell", "klein-hell"])
def test_a_new_project_has_its_field_where_the_words_are(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        overview(page)
        pick(page, OPUS)
        press(page, page.locator("#projectsPageNew"))
        title, field = page.locator("#projectPageNewTitle"), page.locator(".input-section .chat-input-container")
        expect(title).to_have_text("Neues Projekt")
        expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Worum geht es?")
        page.wait_for_function("() => !document.body.classList.contains('is-paging')")
        above, box, height = page.locator(".project-start").bounding_box(), field.bounding_box(), page.viewport_size["height"]
        if name in PHONES:
            assert height - 20 <= box["y"] + box["height"] <= height
            # Nobody asked for the keyboard.
            expect(page.locator("#questionInput")).not_to_be_focused()
        else:
            assert 16 <= box["y"] - above["y"] - above["height"] <= 32
            expect(page.locator("#questionInput")).to_be_focused()
        # The place it works in is chosen above, never in the field of a phone.
        choice = page.locator("#composerAccess")
        expect(choice).to_be_visible()
        assert choice.evaluate("node => Boolean(node.closest('.input-section'))") == (name not in PHONES)
        press(page, choice)
        rows = page.locator("#connectPlaceMenu .place-row[data-key^='folder:']")
        expect(rows.first).to_be_visible()
        # Where it lies is said where two have the same name only.
        assert rows.filter(has_text="Projekte").count() == 0
        snap(page, f"neues-projekt-ordner-{name}")
        press(page, rows.filter(has_text="roesterei-shop"))
        expect(choice).to_contain_text("roesterei-shop")
        # Left without a word it was nothing.
        press(page, page.locator("#projectPageBack"))
        expect(page.locator("#projectsPage")).to_be_visible()
        assert "Neues Projekt" not in names(page) and len(names(page)) == 6
        page.wait_for_function("() => !document.body.classList.contains('is-paging')")
        assert not page.evaluate("() => App.chatProjects.armed() || document.body.classList.contains('is-project-new')")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel", "klein-hell"])
def test_the_newest_result_has_the_same_room_on_every_side(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    try:
        overview(page)
        into(page, "wetterstation")
        entry = page.locator(".project-entry.is-large").first
        expect(entry).to_be_visible()
        if name not in PHONES:
            entry.hover()
        shot(page, f"projekt-ergebnis-{name}")
        room = entry.evaluate("""node => {
          const box = node.getBoundingClientRect(), name = node.querySelector('.project-from-name').getBoundingClientRect(), last = [...node.querySelectorAll('.project-entry-line, .project-entry-pictures, .project-from-name')].filter(one => one.offsetHeight).at(-1).getBoundingClientRect();
          return { top: name.top - box.top, left: name.left - box.left, bottom: box.bottom - last.bottom, page: box.left, title: name.left - document.getElementById('projectPageTitle').getBoundingClientRect().left };
        }""")
        assert all(12 <= room[side] <= 18 for side in ("top", "left", "bottom")), room
        assert room["page"] >= 0 and abs(room["title"]) <= 1, room
    finally:
        context.close()


@pytest.mark.parametrize("project, hint", [("wetterstation", "An den Projektchat…"), ("Portugal im Mai", "Was soll passieren?")], ids=["projektchat", "neuer-chat"])
@pytest.mark.parametrize("name", ["schmal-hell", "schmal-dunkel"])
def test_the_cloud_computer_stands_in_the_plus_menu_of_a_project(browser, phase4_server, name, project, hint):
    """The field has a chat's one line there, also where a new chat begins behind it."""
    context, page = scene(browser, phase4_server, name)
    try:
        page.evaluate("() => document.body.classList.add('viewer-has-workspace')")
        icon, row = page.locator("#composerWorkspaceButton"), page.locator("#attachWorkspaceOption")
        expect(icon).to_be_visible()
        overview(page)
        into(page, project)
        expect(page.locator("#questionInput")).to_have_attribute("placeholder", hint)
        expect(icon).to_be_hidden()
        # The words have all the room up to the models, on the same line.
        page.wait_for_function("""() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const words = box("#questionInput"), models = box(".composer-models"), room = models.left - words.right;
            return room >= 0 && room <= 16 && models.top < words.bottom;
        }""")
        shot(page, f"projekt-feld-{project.split()[0].lower()}-{name}")
        page.locator("#attachTrigger").click()
        expect(row).to_be_visible()
        # The field is at the foot of the page: below it there is no room.
        menu, field = page.locator("#attachMenu").bounding_box(), page.locator(".chat-input-container").bounding_box()
        assert menu["y"] >= 0 and menu["y"] + menu["height"] <= field["y"]
        shot(page, f"projekt-plus-{project.split()[0].lower()}-{name}")
        page.keyboard.press("Escape")
        page.locator("#projectPageBack").click()
        page.locator("#newRunButton, #mobileNewRunButton").locator("visible=true").first.click()
        expect(icon).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell"])
def test_a_project_begun_without_a_connection_is_there_and_gone_when_its_words_are_taken_back(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name)
    waiting = page.locator(".agent-queue-item.is-outbox")
    try:
        overview(page)
        pick(page, OPUS)
        press(page, page.locator("#projectsPageNew"))
        page.wait_for_function("() => !document.body.classList.contains('is-paging')")
        context.set_offline(True)
        page.locator("#questionInput").fill("Drei Tage Lissabon planen")
        press(page, page.locator("#sendButton"))
        expect(waiting).to_be_visible()
        page.go_back()
        expect(page.locator("#projectPageTitle")).to_have_text("Drei Tage Lissabon planen")
        page.wait_for_function("() => !document.body.classList.contains('is-paging')")
        expect(waiting).to_be_visible()
        snap(page, f"projekt-ohne-netz-{name}")
        press(page, page.locator("#projectPageBack"))
        expect(page.locator("#projectsPage")).to_be_visible()
        assert "Drei Tage Lissabon planen" in names(page)
        into(page, "Drei Tage Lissabon planen")
        # Taken back to be changed, it is in the field over which it waited.
        press(page, waiting.get_by_role("button").first)
        expect(waiting).to_have_count(0)
        expect(page.locator("#questionInput")).to_have_value("Drei Tage Lissabon planen")
        press(page, page.locator("#projectPageBack"))
        expect(page.locator("#projectsPage .project-tile", has_text="Drei Tage Lissabon planen")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell"])
def test_words_stay_where_they_were_written(browser, phase4_server, name):
    context, page = scene(browser, phase4_server, name, Scene("viele", led=True))
    field, drafts = page.locator("#questionInput"), page.locator("#chatDrafts")

    def still():
        page.wait_for_function("() => !document.body.classList.contains('is-paging')")

    def chats():
        if name in PHONES:
            page.locator("#toggleSidebarButton").tap()
            page.wait_for_function("() => document.getElementById('appSidebar').getAnimations().length === 0")

    try:
        press(page, page.locator("#newRunButton"))
        field.fill("Angefangen im neuen Chat")
        chats()
        overview(page)
        into(page, "garten-app")
        expect(field).to_be_visible()
        expect(field).to_have_value("")
        field.fill("Das Beet am Zaun")
        press(page, page.locator("#projectPageBack"))
        still()
        press(page, page.locator("#projectsPageNew"))
        still()
        expect(field).to_have_value("")
        field.fill("Drei Tage Lissabon planen")
        press(page, page.locator("#projectPageBack"))
        still()
        into(page, "consens")
        expect(field).to_have_value("")
        press(page, page.locator("#projectPageBack"))
        still()
        into(page, "garten-app")
        expect(field).to_have_value("Das Beet am Zaun")
        snap(page, f"entwurf-im-projekt-{name}")
        # The list names all three, and leads to each.
        press(page, page.locator("#projectPageBack"))
        still()
        chats()
        press(page, drafts.locator("summary"))
        expect(drafts.locator("button")).to_have_count(3)
        assert sorted(drafts.locator("button").all_text_contents()) == ["Etwas in garten-app", "Neuer Chat", "Neues Projekt"]
        press(page, drafts.get_by_role("button", name="Neues Projekt"))
        still()
        expect(page.locator("#projectPageNewTitle")).to_be_visible()
        expect(field).to_have_value("Drei Tage Lissabon planen")
        # As Firebase leaves it, so that the first frame knows whose drafts they are.
        page.evaluate("""() => localStorage.setItem(`firebase:authUser:${document.querySelector('[data-firebase-api-key]').dataset.firebaseApiKey}:[DEFAULT]`,
          JSON.stringify({ uid: App.authState.uid, emailVerified: true }))""")
        page.reload(wait_until="domcontentloaded")
        expect(page.locator("#projectPageNewTitle")).to_be_visible(timeout=30_000)
        expect(field).to_have_value("Drei Tage Lissabon planen")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell"])
def test_whoever_compares_begins_a_project_with_the_agent(browser, phase4_server, name):
    """Compare knows no projects: the choice stays, and rests as long as a chat begins in one."""
    context, page = scene(browser, phase4_server, name)
    mode = lambda: page.evaluate("() => [App.runMode.preference(), App.runMode.effective()]")
    try:
        page.evaluate("() => App.runMode.set('compare')")
        assert mode() == ["compare", "compare"]
        overview(page)
        for where in ("Neues Projekt", "Portugal im Mai"):
            press(page, page.locator("#projectsPage :is(.project-tile, #projectsPageNew)", has_text=where))
            expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Worum geht es?" if where == "Neues Projekt" else "Was soll passieren?")
            page.wait_for_function("() => !document.body.classList.contains('is-paging')")
            assert mode() == ["compare", "agent"]
            snap(page, f"vergleich-{where.split()[0].lower()}-{name}")
            press(page, page.locator("#projectPageBack"))
            expect(page.locator("#projectPage")).to_be_hidden()
            page.wait_for_function("() => !document.body.classList.contains('is-paging')")
        page.go_back()
        expect(page.locator("#projectsPage")).to_be_hidden()
        page.wait_for_function("() => App.runMode.effective() === 'compare'")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["handy-hell", "klein-hell"])
def test_on_a_phone_the_field_belongs_to_the_words(browser, phase4_server, name):
    """Whatever the folder of the new chat is called: it stands in the head."""
    context, page = scene(browser, phase4_server, name)
    try:
        page.evaluate("folder => App.connectFolders.start({ device: App.connect.devices()[0].id, ...folder })", {"id": LONG["id"], "name": LONG["name"]})
        choice, width = page.locator(".app-mobile-header > #composerAccess"), page.viewport_size["width"]
        expect(choice).to_contain_text(LONG["name"])
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().right <= 0")
        snap(page, f"ordner-im-kopf-{name}")
        expect(page.locator(".input-section #composerAccess")).to_have_count(0)
        words = page.locator("#questionInput").bounding_box()
        assert words["width"] >= width - 90, words
        # Between the buttons of the head, over none of them.
        parts = page.locator(".app-mobile-header").evaluate("""head => [...head.querySelectorAll('button, a')].filter(one => one.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && one.getClientRects().length)
          .map(one => one.getBoundingClientRect()).map(({ left, right }) => [left, right]).sort((one, other) => one[0] - other[0])""")
        assert len(parts) >= 3 and all(one[1] <= other[0] + .5 for one, other in zip(parts, parts[1:])), parts
        assert parts[-1][1] <= width
        # In a project there is nothing to choose, in the head or anywhere.
        page.evaluate("id => App.watch.openProject(id)", f"{MAC}/{SHOP['id']}")
        expect(page.locator("#projectPageTitle")).to_have_text("roesterei-shop")
        expect(page.locator("#composerAccess:visible")).to_have_count(0)
        expect(page.locator("#questionInput")).to_have_attribute("placeholder", "An den Projektchat…")
    finally:
        context.close()


def test_swiping_a_project_only_settles_its_history_entry(browser, phase4_server):
    context, page = scene(browser, phase4_server, app=(390, 844, "light"))
    try:
        line = page.locator("#bookmarksContainer .project-row", has_text="roesterei-shop")
        expect(line).to_be_visible()
        finger = context.new_cdp_session(page)
        box = line.bounding_box()
        x, y = box["x"] + box["width"] - 50, box["y"] + box["height"] / 2
        swipe(finger, page, (x, y), (x - 85, y + 3))
        lift(finger)
        tray = line.locator(".bookmark-swipe")
        expect(tray.locator("button")).to_have_count(1)
        expect(tray.get_by_role("button", name="Erledigt")).to_be_visible()
        page.wait_for_function("row => { const still = window.__left === row.scrollLeft; window.__left = row.scrollLeft; return still && Math.abs(row.scrollLeft - 68) < 1; }", arg=line.element_handle())
        swipe(finger, page, (x - 65, y), (20, y + 2))
        expect(line).to_have_attribute("data-armed", "")
        lift(finger)
        expect(line).to_have_count(0)
        expect(page.locator("#projectPage")).to_be_hidden()
        page.locator("#appToasts .is-shown").get_by_role("button", name="Rückgängig").tap()
        expect(line).to_be_visible()
        state(page, "history")
    finally:
        context.close()


def test_settle_a_project_from_history_and_restore_from_its_tile(browser, phase4_server):
    computer = Scene(led=True)
    context, page = scene(browser, phase4_server, computer=computer)
    try:
        line = page.locator("#bookmarksContainer .project-row", has_text="roesterei-shop")
        press(page, line.locator(".project-options"))
        menu = page.locator(".bookmark-menu .bookmark-menu-item")
        expect(menu).to_have_text(["Erledigt", "Projekt ausblenden"])
        press(page, menu.first)
        expect(line).to_have_count(0)
        expect(page.locator("#projectPage")).to_be_hidden()
        press(page, page.locator("#appToasts .is-shown").get_by_role("button", name="Rückgängig"))
        expect(line).to_be_visible()
        press(page, line.locator(".project-options"))
        press(page, menu.first)
        expect(line).to_have_count(0)
        overview(page)
        tile = page.locator(".project-tiles > li", has_text="roesterei-shop")
        press(page, tile.locator(".project-options"))
        expect(menu).to_have_text(["Wieder im Verlauf anzeigen", "Projekt ausblenden"])
        press(page, menu.first)
        expect(line).to_have_count(1)
        press(page, tile.locator(".project-options"))
        press(page, menu.last)
        expect(tile).to_have_count(0)
        expect(page.locator("#projectsPage")).to_be_visible()
        expect(chat(page, AT_WORK).locator(".chat-place")).to_have_text("roesterei-shop")
        assert not [entry for entry in computer.signed if "icon" not in entry]
    finally:
        context.close()


def test_a_folder_is_hidden_until_a_chat_begins_there(browser, phase4_server):
    computer = Scene(led=True)
    context, page = scene(browser, phase4_server, computer=computer)
    try:
        overview(page)
        into(page, "roesterei-shop")
        items = page.locator(".bookmark-menu .bookmark-menu-item")
        page.locator("#projectPageMenu").click()
        expect(items).to_have_text(["Neuer Chat", "Alles stoppen", "Projekt ausblenden"])
        snap(page, "menue-ordner")
        items.last.click()
        # It is gone from all projects, which stand there now, and its chats stay.
        expect(page.locator("#projectsPage")).to_be_visible()
        assert "roesterei-shop" not in names(page)
        expect(chat(page, AT_WORK).locator(".chat-place")).to_have_text("roesterei-shop")
        notice = page.locator("#appToasts .is-shown")
        expect(notice).to_contain_text("roesterei-shop ist ausgeblendet")
        notice.get_by_role("button", name="Rückgängig").click()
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
        expect(page.locator("#projectsPage .project-tile", has_text="consens")).to_be_visible()
        assert "roesterei-shop" not in names(page)
        computer.chats.insert(0, {**computer.chat(SHOP, "Neuer Rabattcode", seconds=2), **computer.given(next(row["id"] for row in computer.chats if row["title"] == AT_WORK))})
        page.evaluate("id => App.connectChats.again(id)", MAC)
        expect(page.locator("#projectsPage .project-tile", has_text="roesterei-shop")).to_be_visible()
        # It comes last: nothing changes its place under the pointer.
        assert names(page)[-1] == "roesterei-shop"
        assert not [line for line in computer.signed if "icon" not in line], "nothing happens on the computer"
        # The menu of an own project keeps what is the person's to change.
        into(page, "Portugal im Mai")
        page.locator("#projectPageMenu").click()
        expect(items).to_have_text(["Umbenennen", "Anweisungen", "Projekt löschen"])
        snap(page, "menue-eigenes")
    finally:
        context.close()


def test_equal_names_say_what_tells_them_apart(browser, phase4_server):
    twin, far = folder("9", "consens"), folder("8", "wetterstation")
    computer = Scene(led=True)
    computer.folders += [{"id": twin["id"], "name": "consens", "place": "Archiv"}]
    computer.chats.append({**computer.chat(twin, "Alte Fassung", seconds=-60), "coordinates": True, "orders": []})
    computer.projects.append({"id": "p_reise0000009", "name": "Portugal im Mai", "instructions": False, "created_at": _iso(days=-40)})
    computer.devices.append({**device(VM, "Werkstatt-PC"), "access": 1})
    reach = computer.reach

    def both(route):
        if f"/connect/d/{VM}/" not in route.request.url:
            return reach(route)
        if route.request.url.split("?")[0].endswith("/bookmarks"):
            return _json(route, {"status": "success", "bookmarks": [chat_row(0x99, "Windmesser", provider="claude", project=far, timestamp=_iso(seconds=-70), coordinates=True, orders=[])], "pinned": [], "has_more": False, "next_cursor": None})
        return _json(route, {"error": "x", "code": "not_found"}, 404)
    computer.reach = both
    context, page = scene(browser, phase4_server, "schmal-hell", computer)
    try:
        expect(page.locator(".project-row", has_text="Werkstatt-PC")).to_be_visible()
        tiles = overview(page)
        snap(page, "gleiche-namen-schmal-hell")
        said = [" · ".join(parts) for parts in tiles.evaluate_all("""tiles => tiles.map(tile => ["name", "hint"].map(part => tile.querySelector(`.project-tile-${part}:not([hidden])`)?.textContent).filter(Boolean))""")]
        for name in ("consens · Projekte", "consens · Archiv", "wetterstation · MacBook Pro", "wetterstation · Werkstatt-PC", "roesterei-shop"):
            assert name in said, said
        assert len([name for name in said if re.match(r"Portugal im Mai · Seit \d", name)]) == 2, said
        expect(page.locator(".project-row-name", has_text="Archiv")).to_have_text("consens · Archiv")
        # The same two in the choice of a folder.
        pick(page, OPUS)
        press(page, page.locator("#projectsPageNew"))
        press(page, page.locator("#composerAccess"))
        rows = page.locator("#connectPlaceMenu .place-row[data-key^='folder:']")
        expect(rows.filter(has_text="Archiv")).to_have_count(1)
        assert rows.filter(has_text="Projekte").count() == 1
    finally:
        context.close()


def test_a_project_in_the_app_keeps_the_bar_and_has_its_field_above_it(browser, phase4_server):
    context, page = scene(browser, phase4_server, app=(390, 844, "dark"))
    try:
        overview(page)
        state(page, "history")
        snap(page, "app-projekte")
        page.evaluate("""() => {
            window.fieldFades = 0;
            window.fieldFocus = 0;
            document.getElementById('questionInput').addEventListener('focus', () => window.fieldFocus++);
            document.addEventListener('animationstart', e => {
                if (e.animationName === 'project-field') window.fieldFades++;
            });
        }""")
        into(page, "roesterei-shop")
        field = page.locator(".input-section .chat-input-container")
        expect(field).to_be_visible()
        state(page, "history")
        page.wait_for_timeout(500)
        assert page.evaluate("[window.fieldFades, window.fieldFocus]") == [0, 0]
        snap(page, "app-projektseite")
        box = field.bounding_box()
        # The bar is 83 px high, with the strip for the home indicator.
        assert 844 - 140 < box["y"] + box["height"] <= 844 - 83
        # On the keyboard it stands at its edge, and the button that closes the keyboard has its corner to itself.
        ways, done = page.locator("#projectPageMenu"), page.locator("#nativeKeyboardDone")
        top = page.evaluate("window.scrollY")
        page.locator("#questionInput").tap()
        keyboard(page, 336)
        expect(done).to_be_visible()
        expect(ways).to_be_hidden()
        page.wait_for_function("el => { const { bottom } = el.getBoundingClientRect(); return bottom <= innerHeight - 336 && bottom > innerHeight - 380; }", arg=field.element_handle())
        done.tap()
        expect(page.locator("#questionInput")).not_to_be_focused()
        keyboard(page, 0)
        expect(page.locator("#projectPage")).to_be_visible()
        assert page.evaluate("window.scrollY") == top
        expect(done).to_be_hidden()
        expect(ways).to_be_visible()
        page.locator("#projectPageBack").tap()
        expect(page.locator("#projectsPage")).to_be_visible()
        into(page, "Portugal im Mai")
        tap(page, "chat")
        expect(page.locator("#projectPage")).to_be_hidden()
        assert not page.evaluate("() => document.body.classList.contains('project-armed') || App.chatProjects.leads()")
    finally:
        context.close()
