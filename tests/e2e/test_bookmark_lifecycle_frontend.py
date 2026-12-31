"""Bookmark interaction against built assets and isolated, delayed HTTP fixtures."""
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server, _real_firebase_page, _json
from test_agent_chat_frontend import CATALOG
from test_model_answer_reader import reader_screenshot


def _open_row_menu(page, row):
    if page.evaluate("matchMedia('(hover: none)').matches"):
        row.locator("p").dispatch_event("pointerdown", {"pointerType": "touch", "pointerId": 2, "isPrimary": True})
        # The previous sheet may still be leaving while the finger is down.
        expect(row.locator(".bookmark-menu-button")).to_have_attribute("aria-expanded", "true")
        row.locator("p").dispatch_event("pointercancel", {"pointerType": "touch", "pointerId": 2})
    else:
        row.hover()
        row.locator('.bookmark-menu-button').click()
    menu = page.locator('.bookmark-menu')
    expect(menu).to_be_visible()
    return menu


@pytest.mark.parametrize('width,status,reduced', [(1280, 200, False), (390, 403, False), (390, 500, True)])
def test_delete_leaves_at_once_offers_undo_and_restores_on_failure(browser, phase4_server, width, status, reduced):
    """The row's "…" is a menu; Delete hides the chat at once and only
    deletes it once "Chat deleted · Undo" ran out."""
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    requests, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': width, 'height': 800})
        page.emulate_media(reduced_motion='reduce' if reduced else 'no-preference')
        bookmarks = [{'id': 'first', 'title': 'Delete this bookmark', 'query': 'Question', 'mode': 'Standard',
                      'has_consensus': True},
                     {'id': 'second', 'title': 'Keep this bookmark', 'query': 'Another question', 'mode': 'Agent',
                      'has_consensus': True},
                     {'id': 'third', 'title': 'Direct comparison', 'query': 'Third question', 'mode': 'Standard',
                      'has_consensus': False}]
        # "Move to project" needs a destination, including after Undo.
        target = {'id': 'p_aaaaaaaaaaaa', 'name': 'Thesis', 'created_at': ''}
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': bookmarks, 'projects': [target], 'next_cursor': None}))
        page.route('**/bookmark', lambda r: requests.append(r))
        page.evaluate('() => window.loadBookmarks()')
        if width < 1100:
            page.locator('#toggleSidebarButton').click()
        # Only where a pointer has the browser's own menu replaced.
        tab = ['Open in a new tab'] if width >= 1100 else []
        # Agent answers are shared like Consensus ones.
        agent_menu = _open_row_menu(page, page.locator('.bookmark[data-id="second"]'))
        expect(agent_menu.locator('.bookmark-menu-item')).to_have_text(['Pin', 'Rename', 'Move to project', *tab, 'Share', 'Download as Markdown', 'Select', 'Settle', 'Delete'])
        page.keyboard.press('Escape')
        expect(page.locator('.bookmark-menu')).to_have_count(0)
        # A chat without a saved answer has nothing to share: no Share that could only say so.
        direct_menu = _open_row_menu(page, page.locator('.bookmark[data-id="third"]'))
        expect(direct_menu.locator('.bookmark-menu-item')).to_have_text(['Pin', 'Rename', 'Move to project', *tab, 'Download as Markdown', 'Select', 'Settle', 'Delete'])
        page.keyboard.press('Escape')
        expect(page.locator('.bookmark-menu')).to_have_count(0)
        row = page.locator('.bookmark[data-id="first"]')
        menu = _open_row_menu(page, row)
        expect(menu.locator('.bookmark-menu-item')).to_have_text(['Pin', 'Rename', 'Move to project', *tab, 'Share', 'Download as Markdown', 'Select', 'Settle', 'Delete'])
        reader_screenshot(page, f'bookmark-menu-{width}')
        menu.get_by_role('menuitem', name='Delete').click()
        expect(row).to_be_hidden()
        # The app's one notice line (App.toast), with its Undo.
        notice = page.locator('#appToasts .toast.is-shown')
        expect(notice).to_contain_text('Chat deleted')
        reader_screenshot(page, f'bookmark-undo-{width}')
        # Undo brings it back; nothing went to the server.
        notice.get_by_role('button', name='Undo').click()
        expect(row).to_be_visible()
        page.wait_for_timeout(250)
        assert not requests

        menu = _open_row_menu(page, row)
        menu.get_by_role('menuitem', name='Delete').click()
        expect(row).to_be_hidden()
        assert not requests
        # A stale metadata refresh cannot resurrect the hidden row.
        page.evaluate('() => window.loadBookmarks()')
        expect(row).to_be_hidden()
        # The line runs out (settled here instead of waiting 5 s): now it deletes.
        page.evaluate('() => App.undoNotice.current().settle()')
        page.wait_for_function('() => true')
        page.wait_for_timeout(150)
        assert len(requests) == 1
        expect(row).to_have_count(0)
        _json(requests[0], {'status': 'success'} if status == 200 else {'detail': 'Deletion failed'}, status)
        page.wait_for_timeout(250)
        expect(row).to_have_count(0 if status == 200 else 1)
        expect(page.locator('.bookmark[data-id="second"]')).to_be_visible()
        if status != 200:
            expect(row).to_be_visible()
            assert page.evaluate("bookmarksData.some(item => item.id === 'first')")
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize('width', [1280, 390])
def test_chat_rows_open_by_keyboard_and_rename_in_place(browser, phase4_server, width):
    """The title is the row's keyboard control; the menu
    is a real menu (keys, Escape, a press elsewhere); Rename edits in place."""
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    renames, opened, errors = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': width, 'height': 800})
        bookmarks = [{'id': 'first', 'title': 'Keep me even with a long title that runs to the edge', 'query': 'Question',
                      'mode': 'Standard', 'has_consensus': True},
                     {'id': 'second', 'title': 'Other chat', 'query': 'Another question', 'mode': 'Agent'}]
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': bookmarks, 'next_cursor': None}))

        def title(route):
            body = route.request.post_data_json
            renames.append(body)
            _json(route, {'status': 'success', 'bookmark': {'id': 'first', 'title': body['title'], 'title_source': 'user',
                                                            'query': 'Question', 'mode': 'Standard', 'has_consensus': True}})
        page.route('**/bookmarks/first/title', title)
        page.evaluate('() => window.loadBookmarks()')
        page.evaluate("() => { window.openBookmark = id => { window.__opened = (window.__opened || []).concat(id); return Promise.resolve(); }; }")
        if width < 1100:
            page.locator('#toggleSidebarButton').click()
        first = page.locator('.bookmark[data-id="first"]')
        action = first.locator('.bookmark-menu-button')
        expect(action).to_have_css('opacity', '0')
        expect(action).to_have_css('pointer-events', 'none')
        if width >= 1100:
            expect(first.locator('p')).to_have_css('font-size', '14px')
            first.locator('p').click(button='right')
            expect(page.locator('.bookmark-menu')).to_be_visible()
            page.keyboard.press('Escape')
            expect(page.locator('.bookmark-menu')).to_have_count(0)
            page.mouse.move(width // 2, 300)
        # The title is focusable and Enter opens the chat.
        first.locator('p').focus()
        if width >= 1100:
            # The keyboard sees what a pointer would: the name fades under the row's buttons.
            expect(first.locator('p')).not_to_have_css('mask-image', 'none')
        page.keyboard.press('Enter')
        assert page.evaluate('window.__opened') == ['first']
        page.keyboard.press('Tab')
        if width >= 1100:
            assert page.evaluate("document.activeElement.classList.contains('bookmark-settle-button')")
            page.keyboard.press('Tab')
        assert page.evaluate("document.activeElement.classList.contains('bookmark-menu-button')")
        expect(action).to_have_css('opacity', '1')
        if width >= 1100:
            expect(first.locator('p')).not_to_have_css('mask-image', 'none')
        page.keyboard.press('Enter')
        menu = page.locator('.bookmark-menu')
        expect(menu).to_be_visible()
        assert page.evaluate("document.activeElement.textContent") == 'Pin'
        page.keyboard.press('ArrowDown')
        assert page.evaluate("document.activeElement.textContent") == 'Rename'
        page.keyboard.press('Escape')
        expect(menu).to_have_count(0)
        assert page.evaluate("document.activeElement.classList.contains('bookmark-menu-button')")
        # Tab goes on in the list, not at the start of the page. A phone's sheet keeps it inside.
        if width >= 1100:
            page.keyboard.press('Enter')
            expect(menu).to_be_visible()
            page.keyboard.press('Tab')
            expect(menu).to_have_count(0)
            assert page.evaluate("document.activeElement.closest('.bookmark')?.dataset.id") == 'second'
        # A press elsewhere closes it, opening no chat.
        _open_row_menu(page, first)
        page.evaluate("() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))")
        expect(page.locator('.bookmark-menu')).to_have_count(0)
        # Rename in place: same row height, Escape keeps the old name, Enter saves.
        height = first.bounding_box()['height']
        _open_row_menu(page, first).get_by_role('menuitem', name='Rename').click()
        field = first.locator('.bookmark-rename-input')
        expect(field).to_be_focused()
        assert abs(first.bounding_box()['height'] - height) < 0.5
        page.keyboard.type('Changed my mind')
        page.keyboard.press('Escape')
        expect(first.locator('p')).to_have_text('Keep me even with a long title that runs to the edge')
        assert not renames
        # With a mouse a double click on the open chat's row does it too.
        if width >= 1100:
            first.evaluate("row => row.classList.add('is-active')")
            first.locator('p').dblclick()
            expect(field).to_be_focused()
        else:
            _open_row_menu(page, first).get_by_role('menuitem', name='Rename').click()
        page.keyboard.press('ControlOrMeta+A')
        page.keyboard.type('Heat pump plan')
        page.keyboard.press('Enter')
        expect(first.locator('p')).to_have_text('Heat pump plan')
        page.wait_for_timeout(200)
        assert renames == [{'title': 'Heat pump plan'}]
        assert page.evaluate("bookmarksData.find(item => item.id === 'first').title") == 'Heat pump plan'
        assert page.evaluate('window.__opened') == ['first'] * (2 if width >= 1100 else 1)
        # A long press on a phone selects no text.
        assert page.evaluate("getComputedStyle(document.querySelector('.bookmark')).userSelect") == 'none'
        assert not errors
    finally:
        context.close()


def test_chat_search_without_a_match_says_so(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        bookmarks = [{'id': 'first', 'title': 'Heat pump', 'query': 'Question', 'mode': 'Agent'}]
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': bookmarks, 'next_cursor': None}))
        page.evaluate('() => window.loadBookmarks()')
        expect(page.locator('.bookmark[data-id="first"]')).to_be_visible()
        page.evaluate("() => window.filterBookmarks('volcano')")
        expect(page.locator('#bookmarksSearchEmpty')).to_have_text('No chats match “volcano”')
        page.evaluate("() => window.filterBookmarks('heat')")
        expect(page.locator('#bookmarksSearchEmpty')).to_be_hidden()
        expect(page.locator('.bookmark[data-id="first"]')).to_be_visible()
    finally:
        context.close()


def test_chats_stand_in_date_groups_and_pin_to_the_top(browser, phase4_server):
    """Pinned chats lead (the first page brings them whatever their age), the
    rest stand under Today / Yesterday / Previous 7 days / …, Pin and Unpin
    move a chat at once, and the sidebar's search reads the names and the questions."""
    context, page = _real_firebase_page(browser, phase4_server)
    pins, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': 1280, 'height': 800})
        ago = page.evaluate('''() => {
            const now = new Date();
            return [0, 1, 3, 18, 400].map(days =>
                new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString());
        }''')
        rows = {
            'today': {'title': 'Heat pump plan', 'query': 'Which heat pump for an old house?', 'timestamp': ago[0]},
            'yesterday': {'title': 'Ice cream', 'query': 'Best flavour?', 'timestamp': ago[1]},
            'week': {'title': 'Running shoes', 'query': 'Adidas or Asics?', 'timestamp': ago[2]},
            'month': {'title': 'Garden', 'query': 'Where to plant tomatoes?', 'timestamp': ago[3]},
            'old': {'title': 'Tax return', 'query': 'Which form?', 'timestamp': ago[4],
                    'pinned': True, 'pinned_at': ago[1]},
        }
        meta = {key: {'id': key, 'mode': 'Agent', 'has_consensus': True, **value} for key, value in rows.items()}
        page.route('**/bookmarks?*', lambda r: _json(r, {
            'bookmarks': [meta['today'], meta['yesterday'], meta['week'], meta['month']], 'pinned': [meta['old']],
            'next_cursor': None}))

        def pin(route):
            body = route.request.post_data_json
            bookmark_id = route.request.url.split('/bookmarks/')[1].split('/')[0]
            pins.append((bookmark_id, body['pinned']))
            _json(route, {'status': 'success', 'bookmark': {
                **meta[bookmark_id], 'pinned': body['pinned'],
                'pinned_at': datetime.now(timezone.utc).isoformat() if body['pinned'] else None}})
        page.route('**/bookmarks/*/pin', pin)
        page.evaluate('() => window.loadBookmarks()')
        expect(page.locator('.bookmark[data-id="today"]')).to_be_visible()

        order = """() => [...document.querySelectorAll('#bookmarksContainer > :is(.bookmark, .chat-list-heading)')]
          .filter(node => node.getClientRects().length).map(node => node.dataset.id || node.textContent)"""
        expected = ['Pinned', 'old', 'Today', 'today', 'Yesterday', 'yesterday',
                    'Previous 7 days', 'week', 'Previous 30 days', 'month']
        for width in (1280, 1000, 1280):
            page.set_viewport_size({'width': width, 'height': 800})
            assert page.evaluate(order) == expected
        reader_screenshot(page, 'chat-list-groups-1280')

        # Pin: the latest pin leads, at once and after the server said yes.
        menu = _open_row_menu(page, page.locator('.bookmark[data-id="week"]'))
        menu.get_by_role('menuitem', name='Pin').click()
        expect(page.locator('#bookmarksContainer > .bookmark').first).to_have_attribute('data-id', 'week')
        page.wait_for_function("() => bookmarksData.find(item => item.id === 'week').pinned_at")
        assert pins == [('week', True)]
        # Unpin: the chat goes back to its own date, under its own year.
        menu = _open_row_menu(page, page.locator('.bookmark[data-id="old"]'))
        menu.get_by_role('menuitem', name='Unpin').click()
        year = page.evaluate(f"() => String(new Date('{ago[4]}').getFullYear())")
        expect(page.locator('#bookmarksContainer > .bookmark').last).to_have_attribute('data-id', 'old')
        assert page.evaluate(order) == ['Pinned', 'week', 'Today', 'today', 'Yesterday', 'yesterday',
                                        'Previous 30 days', 'month', year, 'old']
        assert pins == [('week', True), ('old', False)]

        # The search: the question counts too, empty groups say nothing.
        page.evaluate('() => document.activeElement.blur()')
        page.locator('#bookmarkSearchTrigger').click()
        expect(page.locator('#chatSearch')).to_be_focused()
        page.keyboard.type('old house')
        expect(page.locator('.bookmark[data-id="yesterday"]')).to_be_hidden()
        assert page.evaluate(order) == ['Today', 'today']
        assert not errors
    finally:
        context.close()


def test_settle_moves_a_chat_to_the_archive_and_unarchive_brings_it_back(browser, phase4_server):
    """Settle in the row menu takes the chat out of the list at once and
    offers Undo; "Archived chats" in the account menu finds it and
    Unarchive puts it back under its date."""
    context, page = _real_firebase_page(browser, phase4_server)
    calls, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': 1280, 'height': 800})
        ago = page.evaluate('() => [0, 3].map(days => new Date(Date.now() - days * 864e5).toISOString())')
        meta = {
            'today': {'id': 'today', 'title': 'Heat pump plan', 'query': 'Which heat pump?', 'mode': 'Agent',
                      'has_consensus': True, 'timestamp': ago[0]},
            'week': {'id': 'week', 'title': 'Running shoes', 'query': 'Adidas or Asics?', 'mode': 'Agent',
                     'has_consensus': True, 'timestamp': ago[1]},
        }
        settled = set()
        page.route('**/bookmarks?*', lambda r: _json(r, {
            'bookmarks': [row for key, row in meta.items() if key not in settled], 'pinned': [], 'next_cursor': None}))

        def archive(route):
            archived = route.request.post_data_json['archived']
            bookmark_id = route.request.url.split('/bookmarks/')[1].split('/')[0]
            calls.append((bookmark_id, archived))
            (settled.add if archived else settled.discard)(bookmark_id)
            _json(route, {'status': 'success', 'bookmark': {
                **meta[bookmark_id], 'archived': archived,
                'archived_at': datetime.now(timezone.utc).isoformat() if archived else None}})
        page.route('**/bookmarks/*/archive', archive)
        page.route('**/bookmarks/archived', lambda r: _json(r, {'status': 'success', 'bookmarks': [
            {**meta[key], 'archived': True, 'archived_at': ago[0]} for key in settled]}))
        page.evaluate('() => window.loadBookmarks()')
        row = page.locator('.bookmark[data-id="week"]')
        expect(row).to_be_visible()

        # Settle: out of the list at once, Undo brings it back.
        _open_row_menu(page, row).get_by_role('menuitem', name='Settle').click()
        expect(row).to_have_count(0)
        notice = page.locator('#appToasts .toast.is-shown')
        expect(notice).to_contain_text('Chat settled')
        notice.get_by_role('button', name='Undo').click()
        expect(row).to_be_visible()
        assert calls == [('week', True), ('week', False)]

        # Settled again, it waits in the archive.
        _open_row_menu(page, row).get_by_role('menuitem', name='Settle').click()
        expect(row).to_have_count(0)
        page.locator('#accountIdentity').click()
        page.get_by_role('menuitem', name='Archived chats').click()
        dialog = page.locator('#chatArchiveDialog')
        expect(dialog).to_be_visible()
        expect(dialog.locator('.chat-archive-name')).to_have_text(['Running shoes'])
        reader_screenshot(page, 'chat-archive-1280')

        dialog.get_by_role('button', name='Unarchive').click()
        expect(dialog.locator('.chat-archive-name')).to_have_count(0)
        expect(dialog.locator('.chat-archive-status')).to_contain_text('Chat unarchived')
        page.keyboard.press('Escape')
        expect(dialog).to_be_hidden()
        expect(row).to_be_visible()
        assert calls == [('week', True), ('week', False), ('week', True), ('week', False)]
        assert not errors
    finally:
        context.close()


# Where a first question stands on an unscrolled page (chat-scroll.js landing).
LANDING = """() => { const column = document.querySelector('.container'); const ask = document.getElementById('threadAsk');
  return column.getBoundingClientRect().top + scrollY + parseFloat(getComputedStyle(column).paddingTop)
    + parseFloat(getComputedStyle(ask).marginTop); }"""


@pytest.mark.parametrize('mode,width,reduced', [('Agent', 1280, False), ('Standard', 390, False), ('Agent', 390, True)])
def test_open_bookmark_stands_at_its_newest_question_without_a_ride(browser, phase4_server, mode, width, reduced):
    """An opened chat shows its newest question at once,
    before its first frame, and never cut off under the phone header."""
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': width, 'height': 800})
        page.emulate_media(reduced_motion='reduce' if reduced else 'no-preference')
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        text = '\n\n'.join(f'Paragraph {i}. Saved conversation content for reading.' for i in range(65))
        execution = 'agent' if mode == 'Agent' else 'consensus'
        turns = [{'id': 'b' * 32, 'question': 'Read the saved conversation', 'consensus': text, 'status': 'completed',
                  'mode': mode, 'execution_mode': execution, 'position': 1},
                 {'id': 'c' * 32, 'question': 'And the short follow-up?', 'consensus': text, 'status': 'completed',
                  'mode': mode, 'execution_mode': execution, 'position': 2}]
        bookmark = {'id': 'long', 'query': turns[1]['question'], 'mode': mode, 'chat_id': 'a' * 32,
                    'responses': {'consensus': text}}
        page.route('**/bookmarks/long/conversation*', lambda r: _json(r, {'chat_id': 'a' * 32, 'turns': turns, 'has_more': False}))
        page.route('**/bookmarks/long', lambda r: _json(r, {'bookmark': bookmark}))
        page.evaluate("async () => { await __switchE2EUser('account-a'); }")
        page.evaluate("""() => {
          window.__positions = [];
          const original = window.scrollTo.bind(window);
          window.scrollTo = options => { __positions.push(options.top); original(options); };
          // Every painted frame's position.
          window.__frames = [];
          const tick = () => { __frames.push(scrollY); requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        }""")
        page.evaluate("() => window.openBookmark('long')")
        page.wait_for_function("() => document.getElementById('threadAskText')?.textContent.includes('short follow-up')")
        page.wait_for_timeout(900)
        # Only the current surface owns the answer. Hidden panels must
        # not repeat all of the work of rendering the long Agent turn.
        if mode == 'Agent':
            expect(page.locator('#agentAnswerBody')).to_contain_text('Paragraph 64.')
            expect(page.locator('#consensusAnswerBody')).to_be_empty()
        else:
            expect(page.locator('#consensusAnswerBody')).to_contain_text('Paragraph 64.')
        landing = page.evaluate(LANDING)
        assert abs(page.evaluate("document.getElementById('threadAsk').getBoundingClientRect().top") - landing) < 3
        assert page.evaluate('scrollY') > 500
        # One move (the opening skeleton sits at the top, then the chat), no ride.
        painted = page.evaluate("[...new Set(__frames)]")
        assert len(painted) <= 2, painted
        # Reading upwards after it remains under user control.
        page.mouse.move(width // 2, 300)
        page.mouse.wheel(0, -600)
        page.wait_for_function(f"() => document.getElementById('threadAsk').getBoundingClientRect().top - ({landing}) > 300")
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize('width', [1280, 390])
def test_the_field_belongs_to_the_chosen_chat(browser, phase4_server, width):
    """From the click on, the field is the chosen chat's: a message sent while
    it still loads goes out there, and the draft of the chat before waits in
    its own (composer-drafts.js). A one-line draft moves nothing on a wide
    screen; on a phone it keeps open the field that is one small line without."""
    held, sent, errors = [], [], []

    def setup(page):
        page.set_viewport_size({'width': width, 'height': 800})
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True, 'ai_consent': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        page.route('**/agent/chats/*/files*', lambda r: _json(r, {'files': [], 'documents': []}))

        def agent(route):
            sent.append(route.request.post_data_json)
            _json(route, {'error': 'Refused for this test.', 'code': 'invalid_request'}, 422)
        page.route('**/agent', agent)
        for key, letter in (('alpha', 'a'), ('beta', 'b')):
            serve(page, key, letter)

    def serve(page, key, letter):
        turn = {'id': letter * 32, 'question': f'Question in {key}', 'consensus': f'Answer in {key}. ' * 80, 'status': 'completed',
                'mode': 'Agent', 'execution_mode': 'agent', 'position': 1}
        bookmark = {'id': key, 'query': turn['question'], 'title': turn['question'], 'mode': 'Agent', 'chat_id': letter * 32,
                    'turn_id': turn['id'], 'responses': {'consensus': turn['consensus']}}
        page.route(f'**/bookmarks/{key}/conversation*',
                   lambda r: _json(r, {'chat_id': letter * 32, 'turns': [turn], 'has_more': False}))
        page.route(f'**/bookmarks/{key}', lambda r: held.append((r, {'bookmark': bookmark})))

    context, page = _real_firebase_page(browser, phase4_server, before_goto=setup)

    def choose(key):
        page.evaluate("id => { window.openBookmark(id); }", key)
        page.wait_for_function("id => App.runRegistry.opening() === id", arg=key)

    def arrive():
        while held:
            route, body = held.pop(0)
            _json(route, body)

    box = "() => { const b = document.querySelector('.chat-input-container').getBoundingClientRect(); return [b.top, b.height].map(Math.round); }"
    try:
        page.wait_for_function("() => document.getElementById('agentModelDropdown')?.dataset.catalog === 'ready'")
        field = page.locator('#questionInput')
        temporary = page.locator('#temporaryChatButton')
        assert temporary.evaluate("el => !el.hidden")
        choose('alpha')
        page.wait_for_timeout(200)
        # Already the saved chat's controls, not a new chat's until it arrives.
        assert temporary.evaluate("el => el.hidden")
        expect(field).to_have_attribute('placeholder', 'Ask a follow-up')
        arrive()
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer in alpha.')
        page.wait_for_timeout(500)
        empty = page.evaluate(box)
        field.fill('Half a thought about alpha')
        field.blur()
        choose('beta')
        expect(field).to_have_value('')
        field.press('ArrowUp')
        expect(field).to_have_value('')
        field.fill('Meant for beta')
        page.locator('#sendButton').click()
        page.wait_for_timeout(300)
        assert sent == []
        arrive()
        page.wait_for_function("() => App.runRegistry.list().length === 1")
        page.wait_for_function("() => App.runRegistry.list()[0].status === 'failed'")
        assert [(body['chat_id'], body['question']) for body in sent] == [('b' * 32, 'Meant for beta')]
        # Refused: back in its chat, and alpha's words are back in alpha.
        expect(field).to_have_value('Meant for beta')
        page.evaluate("() => { window.openBookmark('alpha'); }")
        expect(field).to_have_value('Half a thought about alpha')
        page.wait_for_timeout(500)
        top, height = page.evaluate(box)
        if width > 1099:
            assert [top, height] == empty
        else:
            assert empty[1] < 60 < height
            assert abs(top + height - sum(empty)) <= 60, "it grows upwards from the same edge"
            assert page.evaluate("() => !App.composer.isCollapsed()")
        assert errors == []
    finally:
        context.close()


def test_a_chat_deleted_while_it_opens_gives_the_view_back(browser, phase4_server):
    """No opening stays pending: Send waits for it (App.runRegistry.whenOpened)."""
    held, errors = [], []

    def setup(page):
        page.set_viewport_size({'width': 390, 'height': 800})
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True, 'ai_consent': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        page.route('**/agent/chats/*/files*', lambda r: _json(r, {'files': [], 'documents': []}))
        page.route('**/bookmark', lambda r: _json(r, {'status': 'deleted'}))
        for key, letter in (('alpha', 'a'), ('beta', 'b'), ('gamma', 'c')):
            serve(page, key, letter)

    def serve(page, key, letter):
        turn = {'id': letter * 32, 'question': f'Question in {key}', 'consensus': f'Answer in {key}.', 'status': 'completed',
                'mode': 'Agent', 'execution_mode': 'agent', 'position': 1}
        bookmark = {'id': key, 'query': turn['question'], 'title': turn['question'], 'mode': 'Agent', 'chat_id': letter * 32,
                    'turn_id': turn['id'], 'responses': {'consensus': turn['consensus']}}
        page.route(f'**/bookmarks/{key}/conversation*',
                   lambda r: _json(r, {'chat_id': letter * 32, 'turns': [turn], 'has_more': False}))
        page.route(f'**/bookmarks/{key}', lambda r: held.append((r, bookmark)) if key == 'gamma' else _json(r, {'bookmark': bookmark}))

    context, page = _real_firebase_page(browser, phase4_server, before_goto=setup)
    answer = page.locator('#agentAnswerBody')

    def settled():
        page.wait_for_function("() => App.runRegistry.opening() === ''")
        expect(page.locator('.thread-opening')).to_have_count(0)
        expect(answer).to_contain_text('Answer in beta.')
        assert page.evaluate("() => App.runRegistry.whenOpened()") is True

    try:
        page.wait_for_function("() => document.getElementById('agentModelDropdown')?.dataset.catalog === 'ready'")
        for key in ('alpha', 'beta'):
            page.evaluate("id => openBookmark(id)", key)
            expect(answer).to_contain_text(f'Answer in {key}.')
        # Still loading from the server.
        page.evaluate("() => { openBookmark('gamma'); }")
        page.wait_for_function("() => App.runRegistry.opening() === 'gamma'")
        page.evaluate("() => { deleteBookmark('gamma'); }")
        page.wait_for_timeout(100)
        for route, bookmark in held:
            _json(route, {'bookmark': bookmark})
        settled()
        # Seen a moment ago, drawn one frame later under the closing menu.
        page.locator('#toggleSidebarButton').click()
        expect(page.locator('.sidebar.active')).to_be_visible()
        page.evaluate("() => { openBookmark('alpha'); deleteBookmark('alpha'); }")
        settled()
        assert errors == []
    finally:
        context.close()


def test_choosing_a_chat_answers_at_once_and_loads_detail_and_transcript_together(browser, phase4_server):
    """The row is marked and the thread shows the chat's
    question with a skeleton at once; detail and transcript load side by
    side; a chat seen a moment ago is back at once."""
    context, page = _real_firebase_page(browser, phase4_server)
    errors, held = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': 1280, 'height': 800})
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        chats = {}
        for key, question in (('first', 'What is the first chat about?'), ('second', 'And the second one?')):
            turn = {'id': key[0] * 32, 'question': question, 'consensus': f'Answer of the {key} chat.', 'status': 'completed',
                    'mode': 'Agent', 'execution_mode': 'agent', 'position': 1}
            chats[key] = {'turn': turn, 'bookmark': {'id': key, 'query': question, 'title': question, 'mode': 'Agent',
                                                      'chat_id': key[0] * 31 + 'f', 'responses': {'consensus': turn['consensus']}}}
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': [
            {'id': key, 'title': chat['bookmark']['title'], 'query': chat['bookmark']['query'], 'mode': 'Agent'} for key, chat in chats.items()],
            'next_cursor': None}))

        def conversation(route):
            key = route.request.url.split('/bookmarks/')[1].split('/')[0]
            held.append(('conversation', key, route))

        def detail(route):
            key = route.request.url.split('/bookmarks/')[1].split('?')[0]
            held.append(('detail', key, route))
        page.route('**/bookmarks/*/conversation*', conversation)
        page.route('**/bookmarks/first', detail)
        page.route('**/bookmarks/second', detail)
        page.evaluate("async () => { await __switchE2EUser('account-a'); await window.loadBookmarks(); }")

        def release(kind, key):
            for item in list(held):
                if item[0] == kind and item[1] == key:
                    held.remove(item)
                    chat = chats[key]
                    if kind == 'detail':
                        _json(item[2], {'bookmark': chat['bookmark']})
                    else:
                        _json(item[2], {'chat_id': chat['bookmark']['chat_id'], 'turns': [chat['turn']], 'has_more': False})

        page.locator('.bookmark[data-id="first"]').click()
        # Both requests are out before either answered.
        page.wait_for_timeout(200)
        assert sorted(kind for kind, key, _ in held if key == 'first') == ['conversation', 'detail']
        expect(page.locator('.bookmark[data-id="first"]')).to_have_class(re.compile(r'(^|\s)is-active(\s|$)'))
        expect(page.locator('.thread-opening .thread-opening-question')).to_have_text('What is the first chat about?')
        expect(page.locator('.thread-opening .answer-skeleton')).to_be_visible()
        release('conversation', 'first'); release('detail', 'first')
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the first chat.')
        expect(page.locator('.thread-opening')).to_have_count(0)
        # A selected row keeps the entire title until the menu button appears.
        page.mouse.move(640, 300)
        expect(page.locator('.bookmark[data-id="first"].is-active > p')).to_have_css('mask-image', 'none')

        page.locator('.bookmark[data-id="second"]').click()
        page.wait_for_timeout(150)
        expect(page.locator('.bookmark[data-id="second"]')).to_have_class(re.compile(r'(^|\s)is-active(\s|$)'))
        expect(page.locator('.bookmark[data-id="first"]')).not_to_have_class(re.compile(r'(^|\s)is-active(\s|$)'))
        release('detail', 'second'); release('conversation', 'second')
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the second chat.')

        # Back to the first: on screen at once, before its check returns.
        page.locator('.bookmark[data-id="first"]').click()
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the first chat.')
        expect(page.locator('.thread-opening')).to_have_count(0)
        page.wait_for_timeout(150)
        assert any(key == 'first' for _, key, _ in held)
        release('detail', 'first'); release('conversation', 'first')
        page.wait_for_timeout(200)
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the first chat.')

        # The chat on screen, its row again: not drawn anew, the typed
        # follow-up stays; only the background check goes out.
        page.locator('#questionInput').fill('And what did it cost?')
        page.locator('.bookmark[data-id="first"]').click()
        page.wait_for_timeout(150)
        expect(page.locator('#questionInput')).to_have_value('And what did it cost?')
        expect(page.locator('.thread-opening')).to_have_count(0)
        assert any(key == 'first' for _, key, _ in held)
        release('detail', 'first'); release('conversation', 'first')
        page.wait_for_timeout(200)
        expect(page.locator('#questionInput')).to_have_value('And what did it cost?')
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the first chat.')

        # Back from another chat to one that changed meanwhile: its check
        # draws it anew, and what was typed and attached before the check
        # returned stays.
        page.locator('.bookmark[data-id="second"]').click()
        page.wait_for_timeout(150)
        release('detail', 'second'); release('conversation', 'second')
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the second chat.')
        page.locator('.bookmark[data-id="first"]').click()
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the first chat.')
        page.locator('#questionInput').fill('Which one is cheaper?')
        page.locator('#attachFileInput').set_input_files({'name': 'offer.txt', 'mimeType': 'text/plain', 'buffer': b'Price 42 EUR'})
        expect(page.locator('#attachmentBar')).to_contain_text('offer.txt')
        chats['first']['turn']['consensus'] = 'Answer of the first chat, now longer.'
        chats['first']['bookmark']['responses']['consensus'] = 'Answer of the first chat, now longer.'
        page.wait_for_timeout(150)
        release('detail', 'first'); release('conversation', 'first')
        expect(page.locator('#agentAnswerBody')).to_contain_text('Answer of the first chat, now longer.')
        expect(page.locator('#questionInput')).to_have_value('Which one is cheaper?')
        expect(page.locator('#attachmentBar')).to_contain_text('offer.txt')
        assert not errors
    finally:
        context.close()


def test_a_page_of_project_chats_leaves_room_for_older_chats(browser, phase4_server):
    """A page of chats in one project shows no row at all. Fill the
    space with the next page, then let the reader ask for older chats."""
    context, page = _real_firebase_page(browser, phase4_server)
    pages, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': 1280, 'height': 800})
        project = {'id': 'p_aaaaaaaaaaaa', 'name': 'Thesis', 'created_at': ''}
        filed = [{'id': f'filed{index}', 'title': f'Filed {index}', 'query': 'Q', 'mode': 'Agent',
                  'project_id': project['id'], 'timestamp': '2026-11-19T10:00:00Z'} for index in range(35)]
        loose = [{'id': f'loose{index}', 'title': f'Loose {index}', 'query': 'Q', 'mode': 'Agent',
                  'project_id': None, 'timestamp': '2026-11-18T10:00:00Z'} for index in range(35)]

        oldest = {**loose[0], 'id': 'oldest', 'title': 'Oldest', 'timestamp': '2026-11-17T10:00:00Z'}
        rows = {'': filed, 'next': loose, 'end': [oldest]}

        def bookmarks(route):
            cursor = parse_qs(urlsplit(route.request.url).query).get('cursor', [''])[0]
            pages.append(cursor)
            more = {'': 'next', 'next': 'end'}.get(cursor)
            _json(route, {'bookmarks': rows[cursor], 'pinned': [],
                          'next_cursor': more, 'has_more': bool(more),
                          **({} if cursor else {'projects': [project]})})
        page.route('**/bookmarks?*', bookmarks)
        page.evaluate('() => window.loadBookmarks()')
        expect(page.locator('#sidebarProjects')).to_be_visible()
        expect(page.locator('.bookmark[data-id="filed0"]')).to_be_hidden()
        expect(page.locator('.bookmark[data-id="filed0"] .chat-place')).to_have_text('Thesis')
        expect(page.locator('.bookmark[data-id="loose0"]')).to_be_visible()
        assert pages == ['', 'next']
        page.locator('#bookmarksLoadMore').click()
        expect(page.locator('.bookmark[data-id="oldest"]')).to_be_visible()
        assert pages == ['', 'next', 'end']
        expect(page.locator('#bookmarksLoadMore')).to_have_count(0)
        assert not errors
    finally:
        context.close()
