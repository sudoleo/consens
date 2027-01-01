"""A project on a wide screen: its project chat in the middle, a chat like any
other, and the project's other chats beside it (static/js/project-runs.js,
docs/connect.md "Die Leiste am Chat"). The page of a project, which narrower
screens and the phone have: test_project_states_frontend.py."""
import os
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_frontend import phase4_server  # noqa: F401 - pytest finds the server here
from test_project_states_frontend import AT_WORK, ID, LEAD, LONG_NAME, NAME, QUESTION, RESULTS, WAITS, opened

WIDE = ["mac-hell", "mac-dunkel"]
HEADS = {"viele": ["Arbeitet", "Wartet", "Fertig"], "frage": ["Braucht dich", "Arbeitet", "Fertig"], "fehler": ["Braucht dich", "Fertig"], "limit": ["Wartet", "Fertig"],
         "fertig": ["Fertig"], "zwanzig": ["Fertig"], "lang": ["Arbeitet", "Wartet", "Fertig"]}


def snap(page, name):
    if folder := os.environ.get("AGENT_SCREENSHOTS"):
        Path(folder).mkdir(parents=True, exist_ok=True)
        page.wait_for_timeout(700)
        page.screenshot(path=str(Path(folder) / f"laeufe-{name}.png"))


def tile(page, kind="viele"):
    return page.locator("#projectsPage .project-tile", has_text=LONG_NAME if kind == "lang" else NAME)


def into(browser, server, kind, view="mac-hell"):
    context, page = opened(browser, server, kind, view, path="/app/projects")
    tile(page, kind).click()
    expect(page.locator("#connectPanel")).to_be_visible()
    expect(page.locator("#projectsPage")).to_be_hidden()
    # Come to rest, or the click on a button meets the panel on its way in.
    page.wait_for_timeout(500)
    return context, page


def heads(page):
    return page.locator("#projectRuns .tasks-section:visible .tasks-heading")


def names(page, group):
    return page.locator(f'#projectRuns [data-group="{group}"] .tasks-name')


@pytest.mark.parametrize("view", WIDE)
@pytest.mark.parametrize("kind", HEADS)
def test_a_project_opens_its_chat_with_the_others_beside_it(browser, phase4_server, kind, view):  # noqa: F811
    context, page = into(browser, phase4_server, kind, view)
    try:
        expect(page.locator("#projectPage")).to_be_hidden()
        page.wait_for_function("lead => App.runRegistry.visible()?.bookmark?.id?.endsWith(lead) || App.runRegistry.getSelectedConversationIdentity()?.bookmarkId?.endsWith(lead)", arg=f"{LEAD:032x}")
        expect(page.locator("body")).to_contain_text("Ich habe die Aufgaben verteilt.")
        expect(heads(page)).to_have_text(HEADS[kind])
        # The chat in the middle is no row beside itself, and from the project chat the way back leads to all projects.
        expect(page.locator(f'#projectRuns [data-task-id$="{LEAD:032x}"]')).to_have_count(0)
        expect(page.locator("#chatProjectBack")).to_have_accessible_name("Zurück zu den Projekten")
        expect(page.locator("#chatProjectBack > span")).to_have_text("Projekte")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        assert page.evaluate("() => { const at = document.querySelector('#connectPanel .connect-panel-scroll'); return at.scrollWidth <= at.clientWidth; }")
        if kind == "viele":
            expect(page.locator("#connectPanelTitle")).to_have_text(NAME)
            expect(names(page, "running")).to_have_text(AT_WORK)
            assert sorted(names(page, "queued").all_text_contents()) == sorted(WAITS)
        if kind == "frage":
            expect(page.locator('#projectRuns [data-group="you"] .tasks-words')).to_have_text(QUESTION["request"])
        if kind == "zwanzig":
            expect(names(page, "done")).to_have_count(4)
            page.locator(".project-runs-more").click()
            expect(names(page, "done")).to_have_count(20)
            expect(page.locator(".project-runs-more")).to_be_hidden()
        snap(page, f"{kind}-{view}")
    finally:
        context.close()


def test_without_a_chat_that_hands_out_tasks_the_first_one_is_the_project(browser, phase4_server):  # noqa: F811
    context, page = into(browser, phase4_server, "ohne")
    try:
        expect(page.locator("#projectPage")).to_be_hidden()
        expect(page.locator("body")).to_contain_text("Ich habe die Aufgaben verteilt.")
        # Written to last or not, it stays the one, and the list has only the other.
        expect(page.locator("#projectRuns .tasks-name")).to_have_text(["Zweiter Versuch"])
        expect(page.locator("#chatProjectBack")).to_have_text("Projekte")
        snap(page, "ohne-mac-hell")
        page.locator("#projectRuns .tasks-open").click()
        expect(page.locator("#chatProjectBack")).to_have_text("Zurück zum Projekt")
        page.locator("#chatProjectBack").click()
        expect(page.locator("body")).to_contain_text("Ich habe die Aufgaben verteilt.")
    finally:
        context.close()


def test_one_opens_in_the_middle_and_the_way_back_leads_to_the_project_chat(browser, phase4_server):  # noqa: F811
    context, page = into(browser, phase4_server, "frage")
    try:
        row = page.locator("#projectRuns .tasks-row", has_text=RESULTS[1][0])
        # The panel stands still while the chats beside it change.
        page.evaluate("""() => { const panel = document.getElementById('connectPanel'); window.__left = 0;
          const look = () => { if (panel.hidden || panel.classList.contains('is-leaving')) window.__left += 1; requestAnimationFrame(look); }; look(); }""")
        row.locator(".tasks-open").click()
        expect(row.locator(".tasks-open")).to_have_attribute("aria-current", "true")
        expect(page.locator("#connectPanel")).to_be_visible()
        expect(page.locator("#connectPanelTitle")).to_have_text(NAME)
        back = page.locator("#chatProjectBack")
        expect(back).to_have_text("Zurück zum Projekt")
        snap(page, "aufgabe")
        back.click()
        expect(back).to_have_text("Projekte")
        expect(page.locator("body")).to_contain_text("Ich habe die Aufgaben verteilt.")
        expect(page.locator('#projectRuns [aria-current="true"]')).to_have_count(0)
        expect(page.locator("#projectPage")).to_be_hidden()
        assert page.evaluate("window.__left") == 0
    finally:
        context.close()


def test_the_panel_of_a_project_is_always_there_and_narrower(browser, phase4_server):  # noqa: F811
    context, page = into(browser, phase4_server, "frage")
    try:
        panel = page.locator("#connectPanel")
        # Nobody asked for it, so it takes the focus from nothing.
        assert not page.evaluate("document.querySelector('#connectPanel').contains(document.activeElement)")
        expect(panel.get_by_role("button", name="Leiste schließen")).to_have_count(0)
        assert panel.bounding_box()["width"] < 300
        # Of the open chat only the way to it stands here.
        expect(panel.locator(".connect-panel-own")).to_be_hidden()
        page.locator(".connect-panel-more button").click()
        expect(panel.locator(".connect-panel-own")).to_be_visible()
        page.wait_for_timeout(500)
        assert panel.bounding_box()["width"] > 300
        page.keyboard.press("Escape")
        expect(page.locator("#projectRuns")).to_be_visible()
        expect(page.locator(".connect-panel-more button")).to_be_focused()
        page.keyboard.press("Escape")
        page.wait_for_timeout(300)
        expect(panel).to_be_visible()
        page.locator("#sidebarProjects").click()
        expect(page.locator("#projectsPage")).to_be_visible()
        expect(panel).to_be_hidden()
        page.go_back()
        expect(panel).to_be_visible()
    finally:
        context.close()


def test_the_menu_in_the_panel_does_what_the_page_did(browser, phase4_server):  # noqa: F811
    context, page = into(browser, phase4_server, "viele")
    try:
        page.locator(".connect-panel-options").click()
        menu = page.locator(".bookmark-menu")
        expect(menu.locator("[data-action]")).to_have_text(["In Seitenleiste anheften", "Neuer Chat", "Umbenennen", "Anweisungen", "Alles stoppen", "Projekt löschen"])
        snap(page, "menue")
        menu.locator('[data-action="rename"]').click()
        field = page.locator("#connectPanel .bookmark-rename-input")
        expect(field).to_be_focused()
        expect(field).to_have_value(NAME)
        page.keyboard.press("Escape")
        expect(page.locator("#connectPanelTitle")).to_have_text(NAME)
        expect(page.locator("#connectPanel")).to_be_visible()
    finally:
        context.close()


def test_a_project_of_a_computer_that_is_off_still_opens(browser, phase4_server):  # noqa: F811
    context, page = opened(browser, phase4_server, "aus", "mac-hell", path=f"/app/project#{ID}")
    try:
        expect(page.locator("#projectPageTitle")).to_have_text(NAME)
        page.locator("#sidebarProjects").click()
        tile(page).click()
        # Which of its chats is the project chat only the computer says, so the page tells how it stands.
        expect(page.locator("#projectPageStanding")).to_contain_text("ist nicht erreichbar")
        snap(page, "aus")
    finally:
        context.close()
