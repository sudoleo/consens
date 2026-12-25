"""A Watch whose chat was full went on in a new one (agent_watches.go_on): in
the built app each of the two chats leads to the other. Every API is mocked;
the move itself is covered in tests/test_agent_watch_goes_on.py."""
import pytest
from playwright.sync_api import expect

from test_agent_workspace_frontend import _routes, _shot
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401
from test_side_chat_frontend import _turn
from test_touch_targets import assert_tappable

FULL, NEW = 'c' * 32, 'd' * 32
TASK = 'Look every morning whether registration for the Hamburg marathon is open.'
RESULT = 'Not open yet. The page still says "Dates in January".'


def _entry(name, chat_id, title):
    return {'id': name, 'chat_id': chat_id, 'title': title, 'query': TASK, 'mode': 'Agent', 'execution_mode': 'agent',
            'has_consensus': True, 'title_source': 'generated', 'timestamp': '2026-12-20T10:00:00Z', 'responses': {}}


def _chat(page, entry, turns):
    page.route(f"**/bookmarks/{entry['id']}", lambda r: _json(r, {'bookmark': entry}))
    page.route(f"**/bookmarks/{entry['id']}/conversation*", lambda r: _json(r, {
        'chat_id': entry['chat_id'], 'turns': turns, 'has_more': False}))


@pytest.mark.parametrize('width,dark', [(1440, False), (390, True), (320, False)])
def test_the_full_chat_and_the_new_one_lead_to_each_other(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_viewport_size({'width': width, 'height': 860})
    entries = {'b_new': _entry('b_new', NEW, 'Marathon (2)'), 'b_full': _entry('b_full', FULL, 'Marathon')}
    turns = {'b_full': [_turn('1' * 32, 'Leave out the half marathon.', 'I will.'), _turn('2' * 32, 'And in English?', RESULT)],
             'b_new': [_turn('2' * 32, 'And in English?', RESULT), _turn('3' * 32, TASK, 'Registration opened this morning.')]}
    watch = {'id': 'w1', 'chat_id': NEW, 'bookmark_id': 'b_new', 'turn_id': '1' * 32, 'task': TASK, 'goal': '', 'status': 'active',
             'interval': 'daily', 'run_time': '08:00', 'timezone': 'Europe/Berlin', 'next_run_at': '2030-01-02T07:00:00+00:00',
             'runs': 501, 'last_run': None, 'ended': '', 'earlier_chats': [{'chat_id': FULL, 'bookmark_id': 'b_full'}]}
    try:
        _routes(page, [])
        page.route('**/bookmarks', lambda r: _json(r, {'bookmarks': list(entries.values()), 'has_more': False}))
        for name in entries:
            _chat(page, entries[name], turns[name])
        page.route('**/agent/watches?*', lambda r: _json(r, {'watches': [watch], 'intervals': ['daily'], 'active_count': 1, 'active_limit': 2}))
        page.route('**/agent/watches/w1/seen', lambda r: _json(r, {'watch': watch}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        page.evaluate("() => { window.openBookmark('b_full'); }")
        answer, way = page.locator('#agentAnswerBody'), page.locator('.agent-watch-way:visible')
        name = f'umzug-{width}-{"dunkel" if dark else "hell"}'

        expect(answer).to_contain_text('Not open yet')
        onward = way.get_by_role('button', name='This chat is full. It goes on in a new one.')
        expect(onward).to_be_visible()
        expect(way).to_have_count(1)
        # The last thing in the chat, under everything the answer offers.
        assert onward.bounding_box()['y'] > answer.bounding_box()['y'] + answer.bounding_box()['height']
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if width < 700:
            assert_tappable(page, '.agent-watch-way button')
        page.wait_for_timeout(500)
        _shot(page, f'{name}-voll')
        onward.click()

        expect(answer).to_contain_text('Registration opened this morning')
        back = way.get_by_role('button', name='Earlier messages are in the previous chat.')
        expect(back).to_be_attached()
        expect(way).to_have_count(1)
        back.scroll_into_view_if_needed()
        first = page.locator('#threadHistory .thread-history-turn').first
        assert back.bounding_box()['y'] < first.bounding_box()['y']
        page.wait_for_timeout(500)
        _shot(page, f'{name}-neu')
        back.click()
        expect(answer).to_contain_text('Not open yet')
        expect(onward).to_be_visible()
        assert not errors, errors
    finally:
        context.close()
