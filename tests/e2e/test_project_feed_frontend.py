"""A project as one thing: its one row in the list of chats, its page with what
works and what came of the rest, and the way back from one of its chats
(docs/codebase-map.md "Projektseite"), in the made-up station of
test_sidebar_projects_frontend.py."""
import os
import re
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import expect
from test_connect_frontend import _iso, _json, chat_row, phase4_server  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import task
from test_projects_frontend import press
from test_sidebar_projects_frontend import CONSENS, Scene, scene, snap
from test_touch_layers import lift, swipe

LEAD, CART, HEADER, TESTS, MAILS = 0x700, 0x701, 0x702, 0x703, 0x704
PICTURE = "9" * 32
CI, REPORT = "Consens CI watch", "Consens chat review"


def screen():
    """What a task shows of its work: a page with a list."""
    image = Image.new("RGB", (1200, 750), (250, 249, 246))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, 280, 750), fill=(236, 234, 228))
    for row in range(7):
        draw.rounded_rectangle((36, 70 + row * 84, 244, 88 + row * 84), 8, fill=(190, 187, 178))
        draw.rounded_rectangle((340, 90 + row * 84, 1100 - row * 60, 112 + row * 84), 8, fill=(214, 211, 203))
    out = BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


class Working(Scene):
    """A project chat with two tasks at work and two that are done; beside it what runs by the clock in the same folder."""

    def __init__(self, *more):
        given = lambda number, state="running", **told: {"task": {"by": f"{LEAD:032x}", "serves": ["o1"], "begun": _iso(minutes=-9), "state": state, **told}}
        shown = {"pictures": [{"id": PICTURE, "width": 1200, "height": 750, "title": "Verlauf"}],
                 "updates": [{"id": "u1", "at": _iso(minutes=-5), "text": "Ich habe mir den Verlauf angesehen und fange mit den Zeilen an."},
                             {"id": "u2", "at": _iso(seconds=-50), "text": "So sieht der Verlauf jetzt aus: ruhig und ohne Projekte.", "pictures": [PICTURE]}]}
        super().__init__(extra=[
            self.made(LEAD, "Projektseite neu bauen", minutes=-4, coordinates=True, orders=[{"id": "o1", "text": "Alles auf einmal"}], order="o1",
                      gist="Ich habe vier Aufgaben verteilt. Zwei laufen noch, die Tests sind schon durch."),
            self.made(CART, "Verlauf aufräumen", "chatgpt", minutes=-3, **given(CART, **shown)), self.made(HEADER, "Zurück führt ins Projekt", minutes=-2, **given(HEADER)),
            self.made(TESTS, "Tests für die Projektseite", "chatgpt", minutes=-1, gist="Alle 48 Tests laufen durch. Zwei davon sind neu und prüfen, dass Geplantes draußen bleibt.", **given(TESTS, "done")),
            self.made(MAILS, "Mails auf dem Handy", days=-1, gist="Die Mails haben jetzt auf jedem Handy die richtige Breite.", **given(MAILS, "done")),
            self.made(0x705, CI, "chatgpt", minutes=-6, gist="Alles grün."), self.made(0x706, REPORT, minutes=-7, gist="Unvollständiger Bericht.")])
        self.work = [task(CART, "Verlauf aufräumen", provider="chatgpt", since=_iso(minutes=-3), step={"kind": "tool", "name": "vm_write_file", "status": "running", "path": "static/js/chat-list.js"}),
                     task(HEADER, "Zurück führt ins Projekt", since=_iso(minutes=-6), step={"kind": "tool", "name": "vm_run", "status": "running", "command": "npm test"}), *more]

    def made(self, number, title, provider="claude", **more):
        at = {key: more.pop(key) for key in ("minutes", "days") if key in more}
        return chat_row(number, title, provider=provider, timestamp=_iso(**at), project=CONSENS, **more)

    def reach(self, route):
        if route.request.url.split("?")[0].endswith(f"/{PICTURE}"):
            return route.fulfill(content_type="image/png", body=screen())
        return super().reach(route)

    def routes(self):
        return {**super().routes(), "**/user_status": lambda route: _json(route, {"tier": "free", "is_pro": False, "agent_access": True, "ai_consent": True,
                                                                                  "connect": {"claude": True, "chatgpt": True}, "inbox": True})}


def works(page, computer):
    page.evaluate("tasks => window.__tasks({ all: true, now: new Date().toISOString(), tasks })", computer.work)
    expect(page.locator("#sidebarProjects > .sidebar-tasks-sign")).to_have_class(re.compile(r"\bspinner\b"))
    page.wait_for_timeout(500)


# The list of chats as it is read from top to bottom.
ROWS = """() => [...document.querySelectorAll('#bookmarksContainer > .bookmark')].filter(node => node.checkVisibility()).map(node => node.querySelector('p').textContent)"""


def into(page):
    # Wider, the project opens in its chat (test_project_runs_frontend.py).
    if page.viewport_size["width"] >= 1200:
        page.set_viewport_size({"width": 1180, "height": page.viewport_size["height"]})
    press(page, page.locator("#sidebarProjects"))
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")
    press(page, page.locator("#projectsPage .project-tile", has_text="consens").first)
    expect(page.locator("#projectPageTitle")).to_have_text("consens")
    page.wait_for_function("() => !document.body.classList.contains('is-paging')")


@pytest.mark.parametrize("name", ["schmal-hell", "handy-hell", "handy-dunkel"])
def test_the_entry_projects_and_the_page_of_one_say_what_happens(browser, phase4_server, name):  # noqa: F811
    computer = Working()
    context, page = scene(browser, phase4_server, name, computer)
    try:
        works(page, computer)
        snap(page, f"verlauf-{name}")
        rows = page.evaluate(ROWS)
        expect(page.locator("#sidebarProjects")).to_have_accessible_name("Projekte, eins arbeitet")
        assert not {"Projektseite neu bauen", "Verlauf aufräumen", "Zurück führt ins Projekt", "Tests für die Projektseite", "Mails auf dem Handy"} & set(rows)
        # What only runs in the same folder is a chat like any other.
        assert {CI, REPORT} <= set(rows)

        into(page)
        expect(page.locator("#projectPageTitle")).to_have_text("consens")
        expect(page.locator("#appSidebar")).not_to_have_class(re.compile(r"\bactive\b"))
        working, updates = page.locator("#projectPageWorking > .project-entry"), page.locator(".project-results > .project-entry")
        expect(working.locator(".project-from-name")).to_have_text(["Verlauf aufräumen", "Zurück führt ins Projekt"])
        expect(updates.locator(".project-from-name")).to_have_text(["Verlauf aufräumen", "Tests für die Projektseite", "Mails auf dem Handy"])
        expect(updates.first.locator(".project-entry-words")).to_have_text("So sieht der Verlauf jetzt aus: ruhig und ohne Projekte.")
        expect(page.locator("#projectPageInner")).not_to_contain_text(CI)
        picture = updates.first.locator(".project-entry-pictures img")
        expect(picture).to_be_visible()
        page.wait_for_function("image => image.naturalWidth > 0", arg=picture.element_handle())
        expect(page.locator("#projectPageStanding")).to_have_text("2 Aufgaben arbeiten")
        # The newest result stands over what is at work, those before it below.
        tops = [one.bounding_box()["y"] for one in (updates.first, working.first, updates.nth(1))]
        assert tops == sorted(tops)
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        page.wait_for_timeout(600)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=str(Path(folder) / f"projekt-{name}.png"))
        # Completed tasks remain available after their unread marker has gone.
        expect(page.locator("#projectPageDone")).to_have_text("2 fertig")
        expect(page.locator("#projectPageWait")).to_be_hidden()
        press(page, page.locator("#projectPageDone"))
        expect(page.locator("#projectPageFinished .project-from-name")).to_have_text(["Tests für die Projektseite", "Mails auf dem Handy"])
        expect(working).to_have_count(2)
        expect(updates).to_have_count(3)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=str(Path(folder) / f"fertige-aufgaben-{name}.png"))
        press(page, page.locator("#projectPageDone"))
        expect(page.locator("#projectPageFinished")).to_be_hidden()
        # An update leads to the chat it comes from.
        updates.first.locator(".project-entry-open").click(position={"x": 60, "y": 14})
        expect(page.locator("#projectPage")).to_be_hidden()
        expect(page.locator(f'.bookmark[data-id$="{CART:032x}"]')).to_have_class(re.compile(r"\bis-active\b"))
        back = page.locator("#chatProjectBack")
        expect(back).to_be_visible()
        expect(back).to_have_accessible_name("Zurück zum Projekt")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.wait_for_timeout(500)
            page.screenshot(path=str(Path(folder) / f"zurueck-{name}.png"))
        assert back.locator("path").get_attribute("d") == page.locator("#watchBackToChat path").get_attribute("d")
        if page.viewport_size["width"] < 1100:
            expect(back.locator("span")).to_be_hidden()
            assert back.bounding_box()["x"] < page.locator("#toggleSidebarButton").bounding_box()["x"]
        else:
            expect(back.locator("span")).to_be_visible()
            expect(back.locator("span")).to_have_text("Zurück zum Projekt")
            sidebar = page.locator("#appSidebar").bounding_box()
            assert sidebar["width"] <= back.bounding_box()["x"] < sidebar["width"] + 40
            page.locator("#sidebarToggleInner").click()
            toggle = page.locator("#toggleSidebarButton")
            expect(toggle).to_be_visible()
            page.wait_for_function("() => document.querySelector('#chatProjectBack').getBoundingClientRect().x < 100")
            edge = toggle.bounding_box()
            assert back.bounding_box()["x"] >= edge["x"] + edge["width"]
            # New chat and the chat's name leave the way back alone.
            page.wait_for_function("""() => {
              const [fresh, back, name] = ['#topNewRunButton', '#chatProjectBack', '#chatTitle'].map(one => document.querySelector(one).getBoundingClientRect());
              return fresh.width && name.width && fresh.right <= back.left && back.right <= name.left;
            }""")
        back.click()
        expect(page.locator("#projectPageTitle")).to_have_text("consens")
        expect(back).to_be_hidden()
    finally:
        context.close()


def test_a_finger_leads_from_a_chat_back_to_its_project(browser, phase4_server):  # noqa: F811
    computer = Working()
    context, page = scene(browser, phase4_server, "handy-hell", computer)
    try:
        works(page, computer)
        into(page)
        expect(page.locator("#projectPageTitle")).to_have_text("consens")
        page.locator(".project-entry", has_text="Tests für die Projektseite").locator(".project-entry-open").tap()
        expect(page.locator("#projectPage")).to_be_hidden()
        page.wait_for_timeout(700)
        cdp = context.new_cdp_session(page)
        swipe(cdp, page, (60, 400), (230, 402))
        snap(page, "zurueck-mitten")
        lift(cdp)
        page.wait_for_function("() => location.pathname === '/app/project' && !document.body.classList.contains('is-paging')")
        expect(page.locator("#projectPageTitle")).to_be_visible()
        assert page.locator("#appSidebar").bounding_box()["x"] < 0
    finally:
        context.close()
