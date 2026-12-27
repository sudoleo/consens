"""The sidebar's search through the words of the chats (chat-search.js): a
found chat shows the words under its name, and opens where they stand. With
every API mocked, and once through the real server and Firestore."""
import pytest
from playwright.sync_api import expect

from test_agent_chat_frontend import CATALOG
from test_agent_workspace_frontend import _shot
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401
from test_persisted_journeys import Journey, journey_server  # noqa: F401

CHAT = 'a' * 32
FILLER = '\n\n'.join(f'Paragraph {i}. The usual advice about getting around the city.' for i in range(30))
OLD = f"{FILLER}\n\nEat in **Trastevere**, a little away from the big squares.\n\n{FILLER}"


def _turn(mark, position, question, answer):
    return {'id': mark * 32, 'question': question, 'consensus': answer, 'status': 'completed', 'mode': 'Agent',
            'execution_mode': 'agent', 'position': position, 'sources': [], 'agent_activity': []}


TURNS = [_turn('b', 1, 'Where do I eat in Rome?', OLD), _turn('c', 2, 'And how do I get there?', FILLER)]
ROWS = [{'id': 'b_rome', 'title': 'Three days in Rome', 'query': 'And how do I get there?', 'mode': 'Agent',
         'title_source': 'generated', 'timestamp': '2026-12-20T10:00:00Z'},
        {'id': 'b_tax', 'title': 'Tax return', 'query': 'Until when?', 'mode': 'Agent', 'title_source': 'generated',
         'timestamp': '2026-12-19T10:00:00Z'}]
HIT = {'bookmark_id': 'b_rome', 'chat_id': CHAT, 'turn_id': 'b' * 32, 'place': 'answer', 'before': '…around the city. Eat in ',
       'match': 'Trastevere', 'after': ', a little away from the big squares. Paragraph 0. The usual advice about getting…'}
# Where the found word stands in the window, and the word the page has tinted.
PLACE = """() => { const range = [...(CSS.highlights.get('chat-search') || [])][0]; if (!range) return null;
  return { word: range.toString(), top: range.getBoundingClientRect().top / innerHeight }; }"""


@pytest.mark.parametrize('width,dark', [(1440, False), (820, False), (390, True)])
def test_a_word_of_an_earlier_answer_finds_the_chat_and_opens_it_there(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, asked = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': width, 'height': 860})
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': ROWS, 'next_cursor': None}))
        page.route('**/bookmarks/b_rome/conversation*', lambda r: _json(r, {'chat_id': CHAT, 'turns': TURNS, 'has_more': False}))
        page.route('**/bookmarks/b_rome', lambda r: _json(r, {'bookmark': {
            **ROWS[0], 'execution_mode': 'agent', 'chat_id': CHAT, 'responses': {'consensus': FILLER}}}))

        def search(route):
            asked.append(route.request.post_data_json['query'])
            _json(route, {'status': 'success', 'results': [HIT] if 'traste' in asked[-1] else []})
        page.route('**/bookmarks/search', search)
        page.evaluate("async () => { await __switchE2EUser('account-a'); await window.loadBookmarks(); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        rows = page.locator('#bookmarksContainer .bookmark')
        if width < 1100:
            page.locator('#toggleSidebarButton').click()
        if width >= 700:
            page.locator('#bookmarkSearchTrigger').click()
        field = page.locator('#chatSearch')
        field.fill('trastevere')
        expect(rows.filter(visible=True)).to_have_count(1)
        line = rows.first.locator('.bookmark-hit')
        expect(line).to_contain_text('Eat in Trastevere, a little away')
        # Name, then the words under it; a pointer's "…" stands beside the name.
        name = rows.first.locator('p')
        expect(name).to_have_text('Three days in Rome')
        at = name.bounding_box()
        assert at['width'] > 150 and line.bounding_box()['y'] >= at['y'] + at['height'] - 1, at
        if width > 700:
            rows.first.hover()
            dots = rows.first.locator('.bookmark-menu-button').bounding_box()
            assert abs(dots['y'] + dots['height'] / 2 - at['y'] - at['height'] / 2) < 2, (dots, at)
        assert asked == ['trastevere']
        assert page.evaluate("document.querySelector('.sidebar').scrollWidth <= document.querySelector('.sidebar').clientWidth + 1")
        page.wait_for_timeout(300)
        _shot(page, f'chat-search-{width}-found')
        rows.first.click()
        page.wait_for_function("() => CSS.highlights.has('chat-search')")
        page.wait_for_timeout(800)
        place = page.evaluate(PLACE)
        assert place['word'] == 'Trastevere' and .25 < place['top'] < .4, place
        _shot(page, f'chat-search-{width}-opened')
        if width > 1100:
            # The search stays; from elsewhere in the open chat the row leads back.
            page.evaluate('window.scrollTo(0, 0)')
            rows.first.click()
            page.wait_for_timeout(800)
            assert .25 < page.evaluate(PLACE)['top'] < .4
            # A name that holds the word needs no line; nothing found says so.
            field.fill('tax')
            expect(rows.filter(visible=True).locator('> p')).to_have_text(['Tax return'])
            field.fill('volcano')
            expect(page.locator('#bookmarksSearchEmpty')).to_have_text('No chats match “volcano”')
            field.press('Escape')
            expect(rows.filter(visible=True)).to_have_count(2)
            expect(page.locator('.bookmark-hit')).to_have_count(0)
        assert not errors
    finally:
        context.close()


def test_the_words_of_an_answer_are_found_on_the_real_server(browser, journey_server):
    app = Journey(browser, journey_server)
    page = app.page
    try:
        app.open()
        page.locator('#attachTrigger').click()
        page.locator('#runModeControl [data-value="agent"]').click()
        expect(page.locator('#agentModelDropdown')).to_be_enabled()
        page.locator('#questionInput').fill('Plan three days in Rome')
        page.locator('#sendButton').click()
        expect(page.locator('#agentAnswerBody')).not_to_be_empty(timeout=20000)
        state = app.settled(bookmark=True)
        chat_id = next(iter(state['collections']['chats']))
        row = page.locator('#bookmarksContainer .bookmark')
        expect(row).to_have_count(1)
        # Words of the answer alone, not of the name or the question.
        found = app.request('POST', '/bookmarks/search', {'query': 'evidence agrees'}).json()['results']
        assert [hit['chat_id'] for hit in found] == [chat_id]
        assert app.request('POST', '/bookmarks/search', {'query': 'evidence agrees'}, uid='journey-' + 'f' * 32).json()['results'] == []
        page.locator('#bookmarkSearchTrigger').click()
        page.locator('#chatSearch').fill('evidence agrees')
        expect(row.locator('.bookmark-hit mark')).to_have_text('evidence agrees')
        _shot(page, 'chat-search-real')
        # Deleted with its chat.
        bookmark_id = row.get_attribute('data-id')
        assert app.request('DELETE', '/bookmark', {'id_token': 'token-' + app.uid, 'bookmarkId': bookmark_id}).ok
        assert not app.control('state')['collections'].get('chat_texts')
        assert app.request('POST', '/bookmarks/search', {'query': 'evidence agrees'}).json()['results'] == []
    finally:
        app.close()
