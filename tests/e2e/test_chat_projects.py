"""Projects in the sidebar, in Chromium against the real routes and the
Firestore emulator (the journey harness of test_persisted_journeys.py).

The first project is made where a chat is: its menu's "Move to project"
asks for a name when there is no project yet, and the chat moves in and says
so on its row, also after a reload. The list looks into the project and back,
a search finds its chat by the project's name, and deleting it keeps the chat.
"""
from pathlib import Path

from playwright.sync_api import expect

# The journey harness: its fixtures, imported, are this module's too.
from test_persisted_journeys import journey, journey_server  # noqa: F401


def _open_sidebar(page):
    page.evaluate("() => { const sidebar = document.querySelector('.sidebar');"
                  " if (sidebar?.classList.contains('collapsed')) document.getElementById('toggleSidebarButton').click(); }")


def _stored(j, bookmark_id):
    return j.control('state')['collections']['bookmarks'][bookmark_id]['data']


def test_a_chat_moves_into_a_new_project_that_is_looked_into_found_and_deleted(journey):
    j = journey
    j.open()
    first = j.run('Which planets have rings? ' + j.uid)
    second = j.run('How far is Mars? ' + j.uid)
    page = j.page
    _open_sidebar(page)
    shots = Path('test-results')

    # No project yet: the entry offers the first one, and no row speaks of any.
    entry = page.locator('#sidebarProjects')
    expect(entry).to_be_visible()

    row = page.locator(f'.bookmark[data-id="{first["bookmark"]}"]')
    expect(row).to_contain_class('is-short')
    row.hover()
    row.locator('.bookmark-menu-button').click()
    page.locator('.bookmark-menu-item[data-action="move"]').click()
    # With no project, the picker asks for the first one's name at once.
    field = page.locator('.bookmark-menu-field input')
    expect(field).to_be_focused()
    page.locator('.bookmark-menu').screenshot(path=str(shots / 'projects-picker-first.png'))
    field.fill('Thesis')
    with page.expect_response(lambda r: r.url.endswith('/project') and r.request.method == 'PATCH') as moved:
        field.press('Enter')
    assert moved.value.ok, moved.value.text()

    expect(row.locator('.chat-place')).to_have_text('Thesis')
    expect(row.locator('.chat-place')).to_be_visible()
    expect(entry).to_be_visible()
    other = page.locator(f'.bookmark[data-id="{second["bookmark"]}"]')
    expect(other).to_contain_class('is-short')
    expect(other.locator('.chat-place')).to_be_hidden()
    stored = j.control('state')['collections']
    [project_id] = [entry['id'] for entry in stored['chat_state']['projects']['data']['projects']]
    assert stored['bookmarks'][first['bookmark']]['data']['project_id'] == project_id
    assert 'project_id' not in stored['bookmarks'][second['bookmark']]['data']
    # One list by date, both chats in it.
    order = page.evaluate("() => [...document.getElementById('bookmarksContainer').children]"
                          ".filter(n => n.offsetParent).map(n => n.dataset.id || n.textContent.trim())")
    assert order[:3] == ['Today', second['bookmark'], first['bookmark']], order
    page.locator('#appSidebar').screenshot(path=str(shots / 'projects-sidebar-list.png'))

    # The same after a reload.
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('() => window.__consensioAuthState?.known && document.querySelector("#bookmarksContainer .bookmark")')
    _open_sidebar(page)
    expect(row.locator('.chat-place')).to_have_text('Thesis')

    # A chat opened from the page of the project: the list has its chats alone, below its name, and leads back.
    entry.click()
    page.locator('.bookmark-menu.is-project-picker [role="menuitemradio"]', has_text='Thesis').click()
    expect(page.locator('#projectPageTitle')).to_have_text('Thesis')
    expect(other).to_be_visible()
    # Nothing else is open there, so what is over is not folded.
    expect(page.locator('#projectPageDone')).to_have_attribute('aria-expanded', 'true')
    page.locator('#projectPageOver .tasks-open').click()
    project = page.locator('.chat-project')
    expect(project.locator('.chat-project-name')).to_have_text('Thesis')
    expect(row).to_be_visible()
    expect(other).to_be_hidden()
    page.locator('#appSidebar').screenshot(path=str(shots / 'projects-sidebar-look.png'))
    project.locator('.chat-project-back').click()
    expect(project).to_have_count(0)
    expect(other).to_be_visible()

    # A search by the project's name finds its chat.
    page.locator('#bookmarkSearchTrigger').click()
    page.locator('#chatSearch').fill('thesis')
    expect(row).to_be_visible()
    expect(other).to_be_hidden()
    page.locator('#chatSearch').press('Escape')
    expect(other).to_be_visible()

    # The menu of a chat in a project has the way out of it.
    row.hover()
    row.locator('.bookmark-menu-button').click()
    expect(page.locator('.bookmark-menu-item[data-action="unproject"]')).to_be_visible()
    page.keyboard.press('Escape')

    # Deleting the project keeps its chat in the list.
    entry.click()
    page.locator('.bookmark-menu.is-project-picker [role="menuitemradio"]', has_text='Thesis').click()
    page.locator('#projectPageMenu').click()
    page.locator('.bookmark-menu-item[data-action="delete"]').click()
    expect(project).to_have_count(0)
    expect(row).to_be_visible()
    expect(entry).to_be_visible()
    with page.expect_response(lambda r: '/projects/' in r.url and r.request.method == 'DELETE', timeout=15000) as deleted:
        pass
    assert deleted.value.ok, deleted.value.text()
    stored = j.control('state')['collections']
    assert stored['chat_state']['projects']['data']['projects'] == []
    assert stored['bookmarks'][first['bookmark']]['data'].get('project_id') is None
