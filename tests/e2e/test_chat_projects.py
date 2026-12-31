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
WATCH = """() => { window.frames_ = []; window.times_ = []; const box = document.querySelector('.input-section .chat-input-container'), painted = new MessageChannel();
  painted.port1.onmessage = () => { window.frames_.push(Math.round(box.getBoundingClientRect().bottom)); window.times_.push(performance.now()); if (window.frames_.length < 90) requestAnimationFrame(look); };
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
    expect(tiles).to_have_count(0)
    for words in ('', 'Three days in Lisbon'):
        page.locator('#projectsPageNew').click()
        field = page.locator('#questionInput')
        expect(field).to_be_focused()
        expect(field).to_have_attribute('placeholder', 'What is it about?')
        if words:
            page.keyboard.type(words)
        page.locator('#projectPageBack').click()
        expect(tiles).to_have_count(0)
    assert not asked and _projects(j) == []
    page.locator('#projectsPage').screenshot(path=str(SHOTS / 'projects-none.png'))

    # Sent, it is one, and its chat stands there. The field goes to its place in one movement.
    page.locator('#projectsPageNew').click()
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
    # A machine that paints nothing for a while shows a long way at once. That is no jump of the page.
    times = page.evaluate('() => window.times_')
    paused = [after - at for at, after in zip(times, times[1:])]
    way = feet[-1] - feet[0]
    assert all(step <= .6 * way or pause > 50 for step, pause in zip(steps, paused)), list(zip(feet, times))
    assert any(feet[0] < foot < feet[-1] for foot in feet), feet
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
    expect(page.locator('.project-results > .project-entry')).to_have_count(1)
    assert page.url.endswith('/app/project#' + project['id'])
    page.go_back()
    expect(tiles).to_have_count(1)
    expect(tiles.first.locator('.project-tile-name')).to_have_text(project['name'])

    # A name the person gives stays, whatever title comes.
    tiles.first.click()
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
    expect(row.locator('.chat-place')).to_be_hidden()
    height = row.bounding_box()['height']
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
    # The chats of a project stand on its page, not in the list.
    expect(row).to_be_hidden()
    expect(other.locator('.chat-place')).to_be_hidden()
    stored = j.control('state')['collections']
    assert stored['bookmarks'][first['bookmark']]['data']['project_id'] == project_id
    assert 'project_id' not in stored['bookmarks'][second['bookmark']]['data']
    order = page.evaluate("() => [...document.getElementById('bookmarksContainer').children]"
                          ".filter(n => n.offsetParent).map(n => n.dataset.id || n.textContent.trim())")
    assert order[:2] == ['Today', second['bookmark']] and first['bookmark'] not in order, order
    page.locator('#appSidebar').screenshot(path=str(SHOTS / 'projects-sidebar-list.png'))

    # The same after a reload.
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('() => window.__consensioAuthState?.known && document.querySelector("#bookmarksContainer .bookmark")')
    _open_sidebar(page)
    expect(row.locator('.chat-place')).to_have_text('Thesis')

    # A chat opened from the page of its project: the list beside it marks the entry Projects, and back leads to the project.
    entry.click()
    page.locator('#projectsPage .project-tile', has_text='Thesis').click()
    expect(page.locator('#projectPageTitle')).to_have_text('Thesis')
    page.locator('.project-results .project-entry-open').click()
    expect(page.locator('#projectPage')).to_be_hidden()
    expect(row).to_have_class(re.compile('is-active'))
    expect(entry).to_have_class(re.compile('is-around'))
    expect(other).to_be_visible()
    page.go_back()
    expect(page.locator('#projectPageTitle')).to_be_visible()

    # A search by the project's name finds its chat.
    page.locator('#bookmarkSearchTrigger').click()
    page.locator('#chatSearch').fill('thesis')
    expect(row).to_be_visible()
    # In its project the row is as high as it was without one.
    assert row.bounding_box()['height'] == height
    expect(other).to_be_hidden()

    # In its only project a chat has the way out, and no other one to go to.
    row.hover()
    row.locator('.bookmark-menu-button').click()
    expect(page.locator('.bookmark-menu-item[data-action="unproject"]')).to_be_visible()
    expect(page.locator('.bookmark-menu-item[data-action="move"]')).to_have_count(0)
    page.keyboard.press('Escape')
    page.locator('#chatSearch').press('Escape')
    expect(other).to_be_visible()
    expect(row).to_be_hidden()

    # Deleting from the grid keeps the chat in the list, too.
    page.locator('#projectPageBack').click()
    tile = page.locator('#projectsPage .project-tiles > li', has_text='Thesis')
    tile.locator('.project-options').click()
    expect(page.locator('.bookmark-menu-item[data-action="delete"]')).to_have_text("Delete project")
    page.locator('.bookmark-menu-item[data-action="delete"]').click()
    expect(page.locator('#projectsPage .project-tile')).to_have_count(0)
    expect(row).to_be_visible()
    with page.expect_response(lambda r: '/projects/' in r.url and r.request.method == 'DELETE', timeout=15000) as deleted:
        pass
    assert deleted.value.ok, deleted.value.text()
    assert _projects(j) == []
    assert j.control('state')['collections']['bookmarks'][first['bookmark']]['data'].get('project_id') is None


def test_dictation_starts_and_continues_the_same_project_chat(journey):
    from test_dictation import TONE, wait_for_sound

    j, page = journey, journey.page
    page.add_init_script(TONE)

    def status(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), 'dictation': True, 'audio_consent': True, 'ai_consent': True})

    page.route('**/user_status', status)
    uploads = []

    def transcribe(route):
        uploads.append(route.request.post_data_json['pcm16'])
        if len(uploads) == 3:
            route.fulfill(status=503, json={})
        else:
            route.fulfill(json={'text': question})

    page.route('**/api/my/dictation', transcribe)
    j.open()
    _agent(page)
    page.set_viewport_size({'width': 390, 'height': 844})
    page.evaluate('App.watch.openProject("")')
    questions = ['Plan the trip', 'Include train times', 'Find hotels']
    for index, question in enumerate(questions):
        page.evaluate('window.captureNode = null')
        expect(page.locator('#dictate')).to_be_visible()
        page.locator('#dictate').click()
        wait_for_sound(page)
        if index == 2:
            page.locator('#dictationStop').click()
            expect(page.locator('#dictationStop')).to_have_accessible_name('Try again')
            expect(page.locator('#projectPage')).to_be_visible()
        with page.expect_request('**/agent', timeout=10000) as request:
            page.locator('#dictationStop').click()
        if index == 2:
            assert len(uploads) == 4 and uploads[2] == uploads[3]
        assert request.value.post_data_json['dictated'] is True
        expect(page.locator('#threadAsk')).to_contain_text(question)
        page.wait_for_function('q => App.runRegistry.list().some(r => r.question === q && r.status === "succeeded")', arg=question)
        j.producer_finished()
        data = j.settled(bookmark=True)['collections']
        [project] = _projects(j)
        bookmarks = data['bookmarks'].values()
        assert len(bookmarks) == (2 if index == 2 else 1)
        assert all(saved['data']['project_id'] == project['id'] for saved in bookmarks)
        linked = {saved['data']['chat_id'] for saved in bookmarks}
        assert linked == set(data['chats'])
        if index == 0:
            [first_chat] = linked
            project_id = project['id']
        assert project['id'] == project_id
        assert first_chat in linked

        def saved_questions(chat_id):
            turns = data['chats'][chat_id]['children']['turns'].values()
            return [turn['data']['question'] for turn in sorted(turns, key=lambda t: t['data']['position'])]

        assert saved_questions(first_chat) == questions[:min(index + 1, 2)]
        if index == 2:
            [new_chat] = linked - {first_chat}
            assert saved_questions(new_chat) == [question]
        if index == 1:
            page.evaluate('id => App.watch.openProject(id)', project['id'])
            expect(page.locator('#projectPageTitle')).to_have_text(project['name'])
