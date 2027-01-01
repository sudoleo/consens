"""Projects pinned to the sidebar (static/js/sidebar-pins.js, docs/codebase-map.md "Projekte"), in the made-up station of
test_sidebar_projects_frontend.py: both kinds, how they stand, what opens them, and what becomes of the list below them.
And the way back from a project chat to all projects (static/js/projects-page.js)."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import _iso, _json, chat_row, phase4_server  # noqa: F401 - pytest finds the server here
from test_projects_frontend import beside, press
from test_sidebar_projects_frontend import Scene, scene, snap

SHOP_NAME, TRIP_NAME = "roesterei-shop", "Portugal im Mai"


class Pinned(Scene):
    """An account that keeps what is pinned. `names`: further projects of it, all pinned."""
    def __init__(self, names=(), fails=False):
        super().__init__(led=True)
        self.fails, self.asked = fails, []
        for index, name in enumerate(names):
            project = f"p_pinned{index:06d}"
            self.projects.append({"id": project, "name": name, "created_at": _iso(days=-3), "pinned_at": _iso(hours=-20 + index)})
            self.saved.append(chat_row(0x900 + index, f"Chat {index}", timestamp=_iso(days=-2), project_id=project))

    def change(self, route):
        path, body = re.sub(r"^https?://[^/]+", "", route.request.url).split("/"), route.request.post_data_json
        if self.fails:
            return _json(route, {"error": "no"}, status=503)
        project = next(entry for entry in self.projects if entry["id"] == path[2])
        if route.request.method == "DELETE":
            self.projects.remove(project)
            return _json(route, {"status": "success"})
        self.asked.append(body)
        if "name" in body:
            project["name"] = body["name"]
        elif body["pinned"]:
            project["pinned_at"] = _iso()
        else:
            project.pop("pinned_at", None)
        return _json(route, {"status": "success", "project": project})

    def routes(self):
        return {**super().routes(), re.compile(r"^https?://[^/]+/projects/p_\w+(/pin)?$"): self.change}


def pins(page):
    return page.locator("#sidebarPins .sidebar-pin-open")


def row(page, name):
    return page.locator(".sidebar-pin", has_text=name)


def choose(page, action):
    press(page, page.locator(f'.bookmark-menu:not(.is-leaving) [data-action="{action}"]'))
    page.wait_for_function("() => !document.querySelector('.bookmark-menu')")


def pin(page, name):
    tile = page.locator(".project-tiles > li", has_text=name)
    press(page, tile.locator(".project-options"))
    expect(page.locator(".bookmark-menu .bookmark-menu-item").first).to_have_text("In Seitenleiste anheften")
    choose(page, "pin")


def test_projects_of_both_kinds_stand_below_the_entry_and_stay_after_a_reload(browser, phase4_server):  # noqa: F811
    account = Pinned()
    context, page = scene(browser, phase4_server, computer=account)
    try:
        beside(page)
        expect(page.locator("#sidebarPins")).to_be_hidden()
        entry = page.locator("#sidebarProjects")
        expect(entry).to_have_accessible_name("Projekte, eins arbeitet")
        gap = page.evaluate("() => document.querySelector('#bookmarksContainer').getBoundingClientRect().top - document.querySelector('#sidebarProjects').getBoundingClientRect().bottom")
        entry.click()
        pin(page, SHOP_NAME)
        pin(page, TRIP_NAME)
        expect(pins(page)).to_have_text([SHOP_NAME, TRIP_NAME])
        # It says itself that it works, so the entry does not.
        expect(pins(page).first).to_have_accessible_name(f"{SHOP_NAME}, Arbeitet")
        expect(entry).to_have_accessible_name("Projekte")
        # What lies on the computer is not told to consens.
        assert account.asked == [{"pinned": True}]
        places = page.evaluate("""() => ['#sidebarProjects > span', '.sidebar-pin-name', '#sidebarProjects', '.sidebar-pin-open', '#sidebarPins', '#bookmarksContainer']
          .map(one => document.querySelector(one).getBoundingClientRect()).map(({ left, top, bottom, height }) => ({ left, top, bottom, height }))""")
        word, name, head, first, all_pins, chats = places
        assert abs(word["left"] - name["left"]) < 1 and head["height"] == first["height"] and first["top"] == head["bottom"]
        assert abs(chats["top"] - all_pins["bottom"] - gap) < 1
        snap(page, "angeheftet")
        page.reload()
        expect(pins(page)).to_have_text([SHOP_NAME, TRIP_NAME])
    finally:
        context.close()


def test_one_of_a_folder_stands_there_before_consens_has_answered(browser, phase4_server):  # noqa: F811
    """One of the account: test_kept_start_frontend.py."""
    context, page = scene(browser, phase4_server, computer=Pinned())
    try:
        page.evaluate("name => App.chatProjects.pin(App.chatProjects.all().find(one => one.name === name).id, true)", SHOP_NAME)
        expect(pins(page)).to_have_text([SHOP_NAME])
        # Long enough for the list to be kept for the next start.
        page.wait_for_timeout(600)
        page.route(re.compile(r"^https?://[^/]+/bookmarks\?"), lambda route: None)
        page.reload()
        expect(pins(page)).to_have_text([SHOP_NAME])
    finally:
        context.close()


def test_the_row_opens_its_project_and_has_the_mark(browser, phase4_server):  # noqa: F811
    account = Pinned()
    context, page = scene(browser, phase4_server, computer=account)
    try:
        beside(page)
        page.locator("#sidebarProjects").click()
        pin(page, SHOP_NAME)
        pin(page, TRIP_NAME)
        entry, shop, trip = page.locator("#sidebarProjects"), row(page, SHOP_NAME).locator(".sidebar-pin-open"), row(page, TRIP_NAME).locator(".sidebar-pin-open")
        expect(entry).to_have_attribute("aria-current", "page")
        shop.click()
        expect(page.locator("#projectPageTitle")).to_have_text(SHOP_NAME)
        expect(shop).to_have_attribute("aria-current", "page")
        expect(entry).not_to_have_attribute("aria-current", "page")
        # From one to the other the page is the same one.
        trip.click()
        expect(page.locator("#projectPageTitle")).to_have_text(TRIP_NAME)
        expect(trip).to_have_attribute("aria-current", "page")
        expect(shop).not_to_have_attribute("aria-current", "page")
        # With room beside it the project chat is the project.
        page.set_viewport_size({"width": 1440, "height": 900})
        shop.click()
        expect(page.locator("#projectPage")).to_be_hidden()
        expect(shop).to_have_attribute("aria-current", "true")
        expect(entry).not_to_have_class(re.compile("is-around"))
        # The keyboard goes the same way, and the "…" has a stop of its own.
        trip.focus()
        page.keyboard.press("Tab")
        expect(row(page, TRIP_NAME).locator(".sidebar-pin-options")).to_be_focused()
        expect(row(page, TRIP_NAME).locator(".sidebar-pin-options")).to_have_css("opacity", "1")
    finally:
        context.close()


def test_a_row_is_renamed_deleted_brought_back_and_taken_out_in_the_sidebar(browser, phase4_server):  # noqa: F811
    account = Pinned()
    account.projects[0]["pinned_at"] = _iso(hours=-1)
    context, page = scene(browser, phase4_server, computer=account)
    try:
        trip = row(page, TRIP_NAME)
        trip.click(button="right")
        expect(page.locator(".bookmark-menu .bookmark-menu-item")).to_have_text(["Aus Seitenleiste lösen", "Umbenennen", "Projekt löschen"])
        choose(page, "rename")
        field = page.locator("#sidebarPins .bookmark-rename-input")
        expect(field).to_be_focused()
        expect(field).to_have_value(TRIP_NAME)
        snap(page, "umbenennen")
        field.fill("Portugal")
        page.keyboard.press("Enter")
        expect(pins(page)).to_have_text(["Portugal"])
        row(page, "Portugal").hover()
        row(page, "Portugal").locator(".sidebar-pin-options").click()
        choose(page, "delete")
        expect(page.locator("#sidebarPins")).to_be_hidden()
        page.locator("#appToasts .is-shown button", has_text="Rückgängig").click()
        expect(pins(page)).to_have_text(["Portugal"])
        row(page, "Portugal").locator(".sidebar-pin-options").focus()
        page.keyboard.press("Enter")
        expect(page.locator(".bookmark-menu .bookmark-menu-item").first).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("#sidebarPins")).to_be_hidden()
        expect(page.locator("#sidebarProjects")).to_be_focused()
        assert account.asked == [{"name": "Portugal"}, {"pinned": False}]
    finally:
        context.close()


def test_a_tile_gets_another_name_where_the_old_one_stood(browser, phase4_server):  # noqa: F811
    context, page = scene(browser, phase4_server, computer=Pinned())
    try:
        page.locator("#sidebarProjects").click()
        tile = page.locator(".project-tiles > li", has_text=TRIP_NAME)
        before = tile.bounding_box()
        tile.hover()
        tile.locator(".project-options").click()
        choose(page, "rename")
        field = page.locator(".project-tiles .bookmark-rename-input")
        expect(field).to_be_focused()
        box = field.bounding_box()
        assert before["x"] < box["x"] and box["x"] + box["width"] < before["x"] + before["width"] and field.evaluate("one => !one.closest('button')")
        field.fill("Portugal")
        page.keyboard.press("Enter")
        expect(page.locator(".project-tile-name", has_text="Portugal")).to_have_text("Portugal")
        expect(page.locator("#projectsPage")).to_be_visible()
        # The name of a folder is the computer's.
        folder = page.locator(".project-tiles > li", has_text=SHOP_NAME)
        folder.hover()
        folder.locator(".project-options").click()
        expect(page.locator('.bookmark-menu:not(.is-leaving) [data-action="rename"]')).to_have_count(0)
    finally:
        context.close()


def test_what_consens_does_not_take_goes_back(browser, phase4_server):  # noqa: F811
    context, page = scene(browser, phase4_server, computer=Pinned(fails=True))
    try:
        page.locator("#sidebarProjects").click()
        pin(page, TRIP_NAME)
        expect(page.get_by_text("Dieses Projekt konnte nicht angeheftet werden.")).to_be_visible()
        expect(page.locator("#sidebarPins")).to_be_hidden()
    finally:
        context.close()


def test_many_leave_the_chats_in_sight(browser, phase4_server):  # noqa: F811
    context, page = scene(browser, phase4_server, computer=Pinned([f"Projekt mit einem ziemlich langen Namen {index}" for index in range(14)]))
    try:
        for height, rows in ((900, 5.5), (700, 3.5)):
            page.set_viewport_size({"width": 1440, "height": height})
            page.wait_for_timeout(200)
            sizes = page.evaluate("""() => { const list = document.getElementById('sidebarPins'), name = list.querySelector('.sidebar-pin-name');
              return [list.clientHeight, list.firstElementChild.offsetHeight, list.classList.contains('goes-on'), list.scrollWidth <= list.clientWidth, name.scrollWidth > name.clientWidth]; }""")
            assert abs(sizes[0] - rows * sizes[1]) <= 1 and sizes[2:] == [True, True, True], sizes
            assert page.locator("#bookmarksContainer > .bookmark:visible").nth(2).bounding_box()["y"] < height - 120
        page.evaluate("() => { const list = document.getElementById('sidebarPins'); list.scrollTop = list.scrollHeight; }")
        expect(page.locator("#sidebarPins")).not_to_have_class(re.compile("goes-on"))
        # Opened from elsewhere its row comes into sight.
        page.evaluate("() => App.watch.openProject('p_pinned000000')")
        page.wait_for_function("() => document.getElementById('sidebarPins').scrollTop === 0")
    finally:
        context.close()


@pytest.mark.parametrize("name", ["handy-dunkel", "klein-hell"])
def test_on_a_phone_they_go_with_the_list_and_open_over_it(browser, phase4_server, name):  # noqa: F811
    account = Pinned(["Sanierung der Ferienwohnung in Garmisch-Partenkirchen"])
    account.projects[0]["pinned_at"] = _iso(hours=-30)
    context, page = scene(browser, phase4_server, name, account)
    try:
        expect(pins(page)).to_have_count(2)
        places = page.evaluate("""() => [...document.querySelector('.sidebar-content').children].map(one => one.id || one.className)""")
        assert places.index("sidebarPins") == places.index("sidebarProjects") + 1
        box, dots = pins(page).first.bounding_box(), row(page, TRIP_NAME).locator(".sidebar-pin-options")
        assert box["height"] >= 44 and dots.bounding_box()["height"] >= 44
        expect(dots).to_have_css("opacity", "1")
        assert page.evaluate("() => { const list = document.querySelector('.sidebar-content'); return list.scrollWidth <= list.clientWidth; }")
        snap(page, f"angeheftet-{name}")
        dots.tap()
        expect(page.locator(".bookmark-menu .bookmark-menu-item").first).to_have_text("Aus Seitenleiste lösen")
        page.keyboard.press("Escape")
        pins(page).first.tap()
        expect(page.locator("#projectPageTitle")).to_have_text(TRIP_NAME)
        expect(page.locator(".sidebar.active")).to_have_count(0)
    finally:
        context.close()


def test_from_a_project_chat_the_way_back_leads_to_all_projects_where_one_was(browser, phase4_server):  # noqa: F811
    context, page = scene(browser, phase4_server, computer=Pinned([f"Projekt {index}" for index in range(24)]))
    try:
        page.set_viewport_size({"width": 1440, "height": 700})
        page.locator("#sidebarProjects").click()
        # The one with a computer's chat is used last: below it there is enough to come back from.
        expect(page.locator(".project-tile").nth(20)).to_be_visible()
        page.evaluate("() => window.scrollTo(0, 260)")
        page.wait_for_function("() => scrollY > 200")
        at = page.evaluate("scrollY")
        page.evaluate("id => App.watch.openProject(App.chatProjects.all().find(one => one.name === id).id)", SHOP_NAME)
        back = page.locator("#chatProjectBack")
        expect(back).to_have_text("Projekte")
        expect(back).to_have_accessible_name("Zurück zu den Projekten")
        # Too narrow for the panel beside it the project has a page again, and the way leads there.
        page.set_viewport_size({"width": 1190, "height": 700})
        expect(back).to_have_text("Zurück zum Projekt")
        page.set_viewport_size({"width": 1440, "height": 700})
        expect(back).to_have_text("Projekte")
        # With the list closed it stands beside the name of the chat, and neither covers the other.
        page.locator("#sidebarToggleInner").click()
        page.wait_for_function("""() => { const [arrow, name] = ['#chatProjectBack', '#chatTitle'].map(one => document.querySelector(one).getBoundingClientRect());
          return arrow.left < 100 && name.width && arrow.right <= name.left; }""")
        back.focus()
        page.keyboard.press("Enter")
        expect(page.locator("#projectsPage")).to_be_visible()
        expect(back).to_be_hidden()
        page.wait_for_function("at => Math.abs(scrollY - at) < 2", arg=at)
        page.go_back()
        expect(back).to_have_text("Projekte")
    finally:
        context.close()
