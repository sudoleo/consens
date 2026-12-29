"""Projects, in Chromium against the real routes and the Firestore emulator
(the journey harness of test_persisted_journeys.py).

A project begins with a message on its own page: its name is the beginning of
the message until the chat has a title, and whoever turns back leaves nothing.
A chat moves into a project there is, says so on its row, also after a reload,
is found by the project's name, and stays when the project is deleted.
"""
import re
from pathlib import Path

from playwright.sync_api import expect

# The journey harness: its fixtures, imported, are this module's too.
from test_persisted_journeys import journey, journey_server  # noqa: F401

SHOTS = Path('test-results')


def _open_sidebar(page):
    page.evaluate("() => { const sidebar = document.querySelector('.sidebar');"
                  " if (sidebar?.classList.contains('collapsed')) document.getElementById('toggleSidebarButton').click(); }")


def _projects(j):
    return j.control('state')['collections'].get('chat_state', {}).get('projects', {}).get('data', {}).get('projects', [])


def _agent(page):
    page.locator('#attachTrigger').click()
    page.locator('#runModeControl [data-value="agent"]').click()


# Where the field was drawn, frame by frame: read once the frame is painted, for its glide begins in the last moment before.
WATCH = """() => { window.frames_ = []; const box = document.querySelector('.input-section .chat-input-container'), painted = new MessageChannel();
  painted.port1.onmessage = () => { window.frames_.push(Math.round(box.getBoundingClientRect().bottom)); if (window.frames_.length < 90) requestAnimationFrame(look); };
  const look = () => painted.port2.postMessage(0);
  requestAnimationFrame(look); }"""


def test_a_new_project_begins_with_a_message_and_is_nothing_before(journey):
    j = journey
    j.open()
    page = j.page
    _open_sidebar(page)
    _agent(page)
    asked = []
    page.on('request', lambda request: '/projects' in request.url and request.method != 'GET' and asked.append(request.method))

    # Turned back, with words in the field and without: there is no project, here or on the server.
    page.locator('#sidebarProjects').click()
    tiles = page.locator('#projectsPage .project-tile')
    expect(tiles).to_have_text(['New project'])
    for words in ('', 'Three days in Lisbon'):
        tiles.first.click()
        field = page.locator('#questionInput')
        expect(field).to_be_focused()
        expect(field).to_have_attribute('placeholder', 'What is it about?')
        if words:
            page.keyboard.type(words)
        page.locator('#projectPageBack').click()
        expect(tiles).to_have_text(['New project'])
    assert not asked and _projects(j) == []
    page.locator('#projectsPage').screenshot(path=str(SHOTS / 'projects-none.png'))

    # Sent, it is one, and its chat stands there. The field goes to its place in one movement.
    tiles.first.click()
    question = 'Plan three days in Lisbon by train for ' + j.uid
    page.fill('#questionInput', question)
    before = page.locator('.input-section .chat-input-container').bounding_box()
    page.evaluate(WATCH)
    page.click('#sendButton')
    page.wait_for_function('q => App.runRegistry.list().some(r => r.question === q)', arg=question)
    expect(page.locator('#projectPage')).to_be_hidden()
    page.wait_for_function('() => window.frames_.length >= 90')
    feet = page.evaluate('() => window.frames_')
    assert abs(feet[0] - (before['y'] + before['height'])) <= 2, feet[:4]
    steps = [after - at for at, after in zip(feet, feet[1:])]
    assert min(steps) >= -2, feet
    assert max(steps) <= .6 * (feet[-1] - feet[0]), feet
    page.wait_for_function('q => App.runRegistry.list().some(r => r.question === q && r.status === "succeeded")', arg=question, timeout=180000)
    j.producer_finished()
    j.settled(bookmark=True)
    assert asked.count('POST') == 1
    [project] = _projects(j)
    [(bookmark, saved)] = j.control('state')['collections']['bookmarks'].items()
    assert saved['data']['project_id'] == project['id']
    row = page.locator(f'.bookmark[data-id="{bookmark}"]')
    expect(row.locator('.chat-place')).to_have_text(project['name'])
    # Back leads to the project, whose address is its own by now, and from there to all of them.
    page.go_back()
    expect(page.locator('#projectPageTitle')).to_have_text(project['name'])
    expect(page.locator('#projectPageEarlier .project-chat, #projectPageNews .project-news')).to_have_count(1)
    assert page.url.endswith('/app/project#' + project['id'])
    page.go_back()
    expect(tiles).to_have_count(2)
    expect(tiles.nth(1).locator('.project-tile-name')).to_have_text(project['name'])

    # A name the person gives stays, whatever title comes.
    tiles.nth(1).click()
    page.locator('#projectPageMenu').click()
    page.locator('.bookmark-menu-item[data-action="rename"]').click()
    page.locator('.project-head > input').fill('Lisbon')
    with page.expect_response(lambda r: '/projects/' in r.url and r.request.method == 'PATCH') as renamed:
        page.keyboard.press('Enter')
    assert renamed.value.ok, renamed.value.text()
    expect(page.locator('#projectPageTitle')).to_have_text('Lisbon')
    late = j.request('PATCH', '/projects/' + project['id'], {'name': 'Three days by train', 'auto': True})
    assert late.ok, late.text()
    assert [one['name'] for one in _projects(j)] == ['Lisbon'] and not any(one.get('auto') for one in _projects(j))
    page.reload(wait_until='domcontentloaded')
    expect(page.locator('#projectPageTitle')).to_have_text('Lisbon')
    expect(row.locator('.chat-place')).to_have_text('Lisbon')


def test_a_chat_moves_into_a_project_is_found_by_it_and_stays_when_it_is_deleted(journey):
    j = journey
    made = j.request('POST', '/projects', {'name': 'Thesis'})
    assert made.ok, made.text()
    project_id = made.json()['project']['id']
    j.open()
    first = j.run('Which planets have rings? ' + j.uid)
    second = j.run('How far is Mars? ' + j.uid)
    page = j.page
    _open_sidebar(page)
    entry = page.locator('#sidebarProjects')
    row = page.locator(f'.bookmark[data-id="{first["bookmark"]}"]')
    other = page.locator(f'.bookmark[data-id="{second["bookmark"]}"]')
    expect(entry).to_be_visible()
    expect(row).to_contain_class('is-short')
    row.hover()
    row.locator('.bookmark-menu-button').click()
    page.locator('.bookmark-menu-item[data-action="move"]').click()
    # Only what there is: a new one begins on the page of the projects.
    expect(page.locator('.bookmark-menu.is-project-picker [role="menuitemradio"]')).to_have_text(['Thesis'])
    expect(page.locator('.bookmark-menu input')).to_have_count(0)
    page.locator('.bookmark-menu').screenshot(path=str(SHOTS / 'projects-picker.png'))
    with page.expect_response(lambda r: r.url.endswith('/project') and r.request.method == 'PATCH') as moved:
        page.locator('.bookmark-menu.is-project-picker [role="menuitemradio"]').click()
    assert moved.value.ok, moved.value.text()

    expect(row.locator('.chat-place')).to_have_text('Thesis')
    expect(row.locator('.chat-place')).to_be_visible()
    expect(other).to_contain_class('is-short')
    expect(other.locator('.chat-place')).to_be_hidden()
    stored = j.control('state')['collections']
    assert stored['bookmarks'][first['bookmark']]['data']['project_id'] == project_id
    assert 'project_id' not in stored['bookmarks'][second['bookmark']]['data']
    # One list by date, both chats in it.
    order = page.evaluate("() => [...document.getElementById('bookmarksContainer').children]"
                          ".filter(n => n.offsetParent).map(n => n.dataset.id || n.textContent.trim())")
    assert order[:3] == ['Today', second['bookmark'], first['bookmark']], order
    page.locator('#appSidebar').screenshot(path=str(SHOTS / 'projects-sidebar-list.png'))

    # The same after a reload.
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('() => window.__consensioAuthState?.known && document.querySelector("#bookmarksContainer .bookmark")')
    _open_sidebar(page)
    expect(row.locator('.chat-place')).to_have_text('Thesis')

    # A chat opened from the page of its project: the list beside it stays whole, and back leads to the project.
    entry.click()
    page.locator('#projectsPage .project-tile', has_text='Thesis').click()
    expect(page.locator('#projectPageTitle')).to_have_text('Thesis')
    page.locator('#projectPageEarlier .project-chat-open').click()
    expect(page.locator('#projectPage')).to_be_hidden()
    expect(row).to_have_class(re.compile('is-active'))
    expect(other).to_be_visible()
    page.go_back()
    expect(page.locator('#projectPageTitle')).to_be_visible()

    # A search by the project's name finds its chat.
    page.locator('#bookmarkSearchTrigger').click()
    page.locator('#chatSearch').fill('thesis')
    expect(row).to_be_visible()
    expect(other).to_be_hidden()
    page.locator('#chatSearch').press('Escape')
    expect(other).to_be_visible()

    # In its only project a chat has the way out, and no other one to go to.
    row.hover()
    row.locator('.bookmark-menu-button').click()
    expect(page.locator('.bookmark-menu-item[data-action="unproject"]')).to_be_visible()
    expect(page.locator('.bookmark-menu-item[data-action="move"]')).to_have_count(0)
    page.keyboard.press('Escape')

    # Deleting the project keeps its chat in the list.
    page.locator('#projectPageMenu').click()
    page.locator('.bookmark-menu-item[data-action="delete"]').click()
    expect(page.locator('#projectsPage .project-tile')).to_have_text(['New project'])
    expect(row).to_be_visible()
    with page.expect_response(lambda r: '/projects/' in r.url and r.request.method == 'DELETE', timeout=15000) as deleted:
        pass
    assert deleted.value.ok, deleted.value.text()
    assert _projects(j) == []
    assert j.control('state')['collections']['bookmarks'][first['bookmark']]['data'].get('project_id') is None
