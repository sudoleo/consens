"""The side chat beside a chat (side-chat.js) and Continue in a new chat
(chat-branch.js), in the built app with every API mocked: it docks beside the
chat on a desktop and covers a phone, the chat behind it stays as it is, and
an answer goes into the chat only when the user takes it there."""
import json
import re

import pytest
from playwright.sync_api import expect

from test_agent_workspace_frontend import CHAT, TURN_TWO, _routes, _shot
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401
from test_agent_chat_frontend import _choose_mode
from test_persisted_journeys import Journey, journey_server  # noqa: F401
from test_touch_targets import assert_tappable

SIDE = 'd' * 32
COPY = 'e' * 32
MAIN = {'id': 'b_agent_main', 'chat_id': CHAT, 'title': 'Trip to Rome', 'query': 'Plan three days in Rome', 'mode': 'Agent',
        'execution_mode': 'agent', 'has_consensus': True, 'title_source': 'generated', 'timestamp': '2026-12-20T10:00:00Z'}
ANSWER = """Three days are enough for the big sights if you book two of them ahead.

**Day 1:** Colosseum, Forum and Palatine, in the evening Monti.

**Day 2:** Vatican Museums at 8:00, St Peter's, Castel Sant'Angelo.

**Day 3:** Pantheon, Piazza Navona, Trastevere.

Book the Colosseum and the Vatican Museums now: both sell out weeks ahead."""
SIDE_ANSWER = "Yes. The combined ticket is valid for **24 hours**, so you can visit the Forum the next morning."


def _turn(turn_id, question, answer, **more):
    return {'id': turn_id, 'turn_id': turn_id, 'question': question, 'consensus': answer, 'execution_mode': 'agent', 'status': 'completed',
            'created_at': '2026-12-20T10:00:00Z', 'sources': [], 'agent_activity': [],
            'agent_settings': {'model_id': 'deepseek/deepseek-v4.1-flash', **more}}


def _open(browser, server, width, *, dark=False, german=False):
    context, page = _real_firebase_page(browser, server, has_touch=width < 700)
    if german:
        context.add_cookies([{'name': 'consens_lang', 'value': 'de', 'url': server}])
    calls, errors = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_viewport_size({'width': width, 'height': 860})
    _routes(page, [])
    page.route(f'**/agent/chats/{CHAT}/files', lambda r: _json(r, {'files': []}))

    def side(route):
        if route.request.method == 'GET':
            return _json(route, {'status': 'success', 'side': None})
        calls.append(('side', route.request.post_data_json))
        route.fulfill(status=201, content_type='application/json', body=json.dumps({'status': 'success', 'chat_id': SIDE}))
    page.route(f'**/agent/chats/{CHAT}/side', side)

    def branch(route):
        source = re.search(r'/chats/(\w+)/branch', route.request.url).group(1)
        calls.append(('branch', source, route.request.post_data_json))
        entry = {**MAIN, 'id': 'b_agent_copy', 'chat_id': COPY, 'title': 'Trip to Rome (2)'}
        route.fulfill(status=201, content_type='application/json',
                      body=json.dumps({'status': 'success', 'chat_id': COPY, 'bookmark_meta': entry}))
    page.route('**/agent/chats/*/branch', branch)

    def answer(route):
        payload = route.request.post_data_json
        calls.append(('ask', payload))
        turn = _turn('9' * 32, payload['question'], SIDE_ANSWER, temporary=True, side={'chat_id': CHAT, 'position': 1})
        frames = [('delta', {'text': SIDE_ANSWER[:30]}), ('delta', {'text': SIDE_ANSWER[30:]}),
                  ('final', {'chat_id': SIDE, 'turn_id': turn['id'], 'turn': turn, 'response': SIDE_ANSWER, 'temporary': True})]
        route.fulfill(content_type='text/event-stream',
                      body=''.join(f'event: {name}\ndata: {json.dumps(data)}\n\n' for name, data in frames))
    page.route('**/agent', answer)
    if german:
        page.reload()
    page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
    page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
    _choose_mode(page, 'agent')
    expect(page.locator('#agentModelDropdown')).to_be_enabled()
    expect(page.locator('#sideChatButton')).to_be_hidden()
    page.evaluate("""([meta, turn]) => { window.exitHeroMode?.(); App.bookmarkUi.added(meta);
      App.runRegistry.showSavedView({type:'bookmark'}, {bookmarkId: meta.id, chatId: meta.chat_id, turnId: turn.id, title: meta.title,
        executionMode:'agent', question: turn.question, consensus: turn.consensus, currentTurn: turn}); }""",
                  [MAIN, _turn(TURN_TWO, MAIN['query'], ANSWER)])
    expect(page.locator('#agentAnswerBody')).to_contain_text('Three days are enough')
    return context, page, calls, errors


def _place(page):
    return page.evaluate("""() => { const at = selector => { const box = document.querySelector(selector).getBoundingClientRect();
      return [box.left, box.top, box.right].map(Math.round); };
      return { answer: at('#agentAnswerBody'), field: at('.chat-input-container'), scroll: scrollY }; }""")


@pytest.mark.parametrize('dark', [False, True])
def test_the_glyphs_left_and_right_of_the_chat_are_one_set(browser, phase4_server, dark):
    """One ink and one weight of line, whatever grid a glyph is drawn on."""
    context, page, _, _ = _open(browser, phase4_server, 1440, dark=dark)
    try:
        page.evaluate("""() => { document.documentElement.classList.add('has-tasks');
          for (const id of ['browserButton', 'connectPanelButton']) document.getElementById(id).hidden = false; }""")
        page.wait_for_timeout(400)
        _shot(page, f'glyphs-{"dark" if dark else "light"}')
        glyphs = page.evaluate("""() => Object.fromEntries(['#newRunButton', '#bookmarkSearchTrigger', '#sidebarToggleInner', '#sidebarTasks',
            '#viewSwitchWatches', '#editSystemPromptBtn', '#sideChatButton', '#browserButton', '#connectPanelButton'].map(at => {
          const svg = document.querySelector(at + ' svg'), line = [...svg.children].find(part => part.getClientRects().length);
          const style = getComputedStyle(line), box = svg.getBoundingClientRect();
          return [at, {ink: style.stroke, line: parseFloat(style.strokeWidth) * box.width / svg.viewBox.baseVal.width}];
        }))""")
        assert len({glyph['ink'] for glyph in glyphs.values()}) == 1, glyphs
        assert all(abs(glyph['line'] - 1.42) < .03 for glyph in glyphs.values()), glyphs
    finally:
        context.close()


@pytest.mark.parametrize('width,dark', [(1440, False), (900, False), (390, True)])
def test_a_side_question_leaves_the_chat_as_it_is(browser, phase4_server, width, dark):
    context, page, calls, errors = _open(browser, phase4_server, width, dark=dark)
    name = f'side-chat-{width}-{"dark" if dark else "light"}'
    try:
        page.locator('#questionInput').fill('My draft')
        _shot(page, f'{name}-0-closed')
        page.locator('#sideChatButton').click()
        panel = page.locator('#sideChat')
        field = panel.locator('.side-chat-input')
        expect(field).to_be_focused()
        expect(panel.locator('.side-chat-empty').first).to_contain_text('Your questions stay out of it')
        assert panel.locator('.side-chat-model').inner_text() == page.locator('#agentModelDropdown option:checked').get_attribute('data-model-label')
        page.wait_for_timeout(500)
        _shot(page, f'{name}-1-empty')
        box, room = panel.bounding_box(), _place(page)
        # The page keeps the strip of its scrollbar.
        inner = page.evaluate("Math.round(document.querySelector('#sideChat').offsetParent?.clientWidth || document.body.parentElement.getBoundingClientRect().width)")
        assert round(box['x'] + box['width']) == inner, (box, inner)
        if width == 1440:
            # The chat narrows beside it: nothing of it lies beneath the panel.
            assert room['answer'][2] <= box['x'] and room['field'][2] <= box['x']
        else:
            assert box['width'] == (inner if width < 700 else 420)
        assert page.evaluate("document.querySelector('#appMain').inert") is (width < 700)
        if width < 700:
            assert_tappable(page, '.side-chat-send', drawn=[36, 36])
        field.fill('Can I do the Forum on another day?')
        field.press('Enter') if width > 700 else panel.locator('.side-chat-send').click()
        turn = panel.locator('.thread-history-turn')
        expect(turn).to_have_count(1)
        expect(turn.locator('.consensus-answer-body')).to_contain_text('valid for 24 hours')
        expect(turn.locator('.side-chat-take')).to_have_count(1)
        # Neither shared nor branched from here: it is not one of the chats.
        expect(turn.locator('.agent-share-pill, .agent-branch-pill')).to_have_count(0)
        page.wait_for_timeout(700)
        _shot(page, f'{name}-2-answer')
        assert calls[0] == ('side', {})
        asked = calls[1][1]
        assert asked['chat_id'] == SIDE and asked['question'] == 'Can I do the Forum on another day?' and asked['file_ids'] == []
        # The chat, its field and its list are untouched.
        expect(page.locator('#questionInput')).to_have_value('My draft')
        expect(page.locator('#threadHistory .thread-history-turn')).to_have_count(0)
        expect(page.locator('#bookmarksContainer .bookmark')).to_have_count(1)
        # A second question stands at the top; the page itself never scrolls.
        before = page.evaluate('scrollY')
        field.fill('And with children?')
        panel.locator('.side-chat-send').click()
        expect(turn).to_have_count(2)
        expect(turn.nth(1).locator('.side-chat-take')).to_have_count(1)
        page.wait_for_timeout(700)
        gap = page.evaluate("""() => document.querySelector('.side-chat-list > :last-child').getBoundingClientRect().top
          - document.querySelector('.side-chat-scroll').getBoundingClientRect().top""")
        assert abs(gap) <= 1 and page.evaluate('scrollY') == before
        assert [call[0] for call in calls] == ['side', 'ask', 'ask']
        _shot(page, f'{name}-3-second')
        # Taken over: a quote in the chat's own field, its draft kept.
        turn.nth(1).hover()
        turn.nth(1).locator('.side-chat-take').click()
        expect(page.locator('#composerQuoteText')).to_contain_text('valid for 24 hours')
        expect(page.locator('#questionInput')).to_have_value('My draft')
        if width > 700:
            page.locator('#sideChat .side-chat-close').click()
        expect(panel).to_be_hidden()
        page.wait_for_timeout(300)
        _shot(page, f'{name}-4-taken')
        assert page.evaluate("document.querySelector('#appMain').inert") is False
        # Opened again, it is still there.
        page.locator('#sideChatButton').click()
        expect(turn).to_have_count(2)
        page.keyboard.press('Escape')
        expect(panel).to_be_hidden()
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        assert not errors
    finally: context.close()


def test_the_bar_at_a_selection_is_small_and_leaves_the_text_free(browser, phase4_server):
    """One low line of words without a frame, over the selection: the
    selected words and what comes after them stay free to read. Where there
    is no room over it, and at a tall selection, it stands below."""
    context, page, _calls, errors = _open(browser, phase4_server, 1440)
    try:
        def select(shift, tall=0):
            page.evaluate("""([shift, tall]) => { const words = document.querySelector('#agentAnswerBody p');
              words.style.lineHeight = tall ? tall + 'px' : '';
              const body = document.querySelector('#agentAnswerBody'); body.style.transform = '';
              body.style.transform = `translateY(${shift - words.getBoundingClientRect().top}px)`;
              const range = document.createRange(); range.selectNodeContents(words);
              getSelection().removeAllRanges(); getSelection().addRange(range);
              for (const event of [new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }), new MouseEvent('mouseup', { bubbles: true })]) words.dispatchEvent(event); }""", [shift, tall])
            expect(page.locator('#memorySelectionMenu')).to_be_visible()
            return page.evaluate("""() => new Promise(done => setTimeout(() => { const menu = document.querySelector('#memorySelectionMenu');
              const box = menu.getBoundingClientRect(), words = getSelection().getRangeAt(0).getBoundingClientRect(), style = getComputedStyle(menu);
              done({ height: box.height, width: box.width, over: words.top - box.bottom, under: box.top - words.bottom, border: style.borderTopWidth, filled: style.backgroundColor }); }, 350))""")

        bar = select(shift=400)
        assert bar['height'] <= 32 and bar['width'] <= 200 and bar['border'] == '0px', bar
        assert 4 <= bar['over'] <= 10, bar
        assert 4 <= select(shift=12)['under'] <= 10
        assert 4 <= select(shift=12)['under'] <= 10
        menu = page.locator('#memorySelectionMenu')
        assert menu.locator('button:visible').evaluate_all("els => els.map(el => el.textContent.trim())") == ['Ask', 'On the side', '']
        # A contrast mode has no shadow to go by.
        page.emulate_media(forced_colors='active')
        expect(menu).to_have_css('border-top-width', '1px')
        assert not errors
    finally: context.close()


def test_selected_text_can_be_asked_about_on_the_side(browser, phase4_server):
    context, page, calls, errors = _open(browser, phase4_server, 1440)
    try:
        page.evaluate("""() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('#agentAnswerBody p'));
          getSelection().removeAllRanges(); getSelection().addRange(range);
          // The hand on the text brings the menu's own code (bundles.json selection).
          for (const event of [new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }), new MouseEvent('mouseup', {bubbles: true})]) document.querySelector('#agentAnswerBody p').dispatchEvent(event); }""")
        menu = page.locator('#memorySelectionMenu')
        expect(menu).to_be_visible()
        page.wait_for_timeout(200)
        _shot(page, 'side-chat-selection')
        # The memory's two actions wait behind the dots, in the same bar.
        expect(menu.get_by_role('button', name='Remember')).to_be_hidden()
        menu.get_by_role('button', name='More actions').click()
        expect(menu.get_by_role('button', name='Correct memory')).to_be_visible()
        expect(menu.get_by_role('button', name='Ask on the side')).to_be_hidden()
        _shot(page, 'side-chat-selection-memory')
        page.evaluate("document.body.classList.add('dark-mode')")
        page.wait_for_timeout(300)
        _shot(page, 'side-chat-selection-dark')
        page.evaluate("document.body.classList.remove('dark-mode')")
        page.locator('#agentAnswerBody p').first.dispatch_event('mouseup')
        menu.get_by_role('button', name='Ask on the side').click()
        panel = page.locator('#sideChat')
        expect(panel.locator('.side-chat-quote-text')).to_contain_text('Three days are enough')
        expect(page.locator('#composerQuote')).to_be_hidden()
        page.wait_for_timeout(400)
        _shot(page, 'side-chat-quote')
        panel.locator('.side-chat-input').fill('Which two?')
        page.keyboard.press('Enter')
        expect(panel.locator('.thread-ask-quote')).to_contain_text('Three days are enough')
        expect(panel.locator('.side-chat-take')).to_have_count(1)
        assert calls[1][1]['question'].startswith('Which two?\n\nQuoted from the previous answer:')
        # Text of the side chat stays there.
        page.evaluate("""() => { const p = document.querySelector('#sideChat .consensus-answer-body p'); const range = document.createRange();
          range.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(range);
          p.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
          p.dispatchEvent(new MouseEvent('mouseup', {bubbles: true})); }""")
        expect(menu.get_by_role('button', name='Ask on the side')).to_be_hidden()
        menu.get_by_role('button', name='Ask about this').click()
        expect(panel.locator('.side-chat-quote-text')).to_contain_text('valid for 24 hours')
        expect(page.locator('#composerQuote')).to_be_hidden()
        assert not errors
    finally: context.close()


@pytest.mark.parametrize('width', [1440, 390])
def test_an_answer_continues_in_a_new_chat(browser, phase4_server, width):
    context, page, calls, errors = _open(browser, phase4_server, width)
    try:
        page.route('**/bookmarks/b_agent_copy', lambda r: _json(r, {'bookmark': {**MAIN, 'id': 'b_agent_copy', 'chat_id': COPY,
                   'title': 'Trip to Rome (2)', 'responses': {'consensus': ANSWER}}}))
        copied = {**_turn('8' * 32, MAIN['query'], ANSWER), 'position': 1}
        page.route('**/bookmarks/b_agent_copy/conversation*', lambda r: _json(r, {'status': 'success', 'chat_id': COPY, 'turns': [copied],
                   'has_more': False, 'next_cursor': None}))
        page.evaluate("() => { const open = window.openBookmark; window.__opened = []; window.openBookmark = (id, options) => { window.__opened.push(id); return open(id, options); }; }")
        page.locator('#agentAnswer').hover()
        pill = page.locator('#agentAnswer .agent-branch-pill')
        expect(pill).to_have_count(1)
        page.wait_for_timeout(300)
        _shot(page, f'branch-{width}-row')
        pill.click()
        expect(page.locator('#bookmarksContainer .bookmark')).to_have_count(2)
        page.wait_for_function('window.__opened.length === 1')
        assert page.evaluate('window.__opened') == ['b_agent_copy']
        assert calls == [('branch', CHAT, {'turn_id': TURN_TWO, 'bookmark_id': MAIN['id']})]
        # Said once the new chat stands on the page.
        expect(page.locator('.toast')).to_contain_text('New chat from here')
        assert page.evaluate("App.runRegistry.getSelectedConversationIdentity().chatId") == COPY
        page.wait_for_timeout(300)
        middle = "sel => { const box = document.querySelector(sel).getBoundingClientRect(); return box.left + box.width / 2; }"
        assert abs(page.evaluate(middle, '.toast') - page.evaluate(middle, '.chat-input-container')) < 2
        _shot(page, f'branch-{width}-done')
        assert not errors
    finally: context.close()


def test_side_chat_and_branch_on_the_real_server(browser, journey_server):
    """The routes, the store and Firestore's own transactions behind both."""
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
        app.settled(bookmark=True)
        row = page.locator('#bookmarksContainer .bookmark')
        expect(row).to_have_count(1)
        main_bookmark = row.get_attribute('data-id')
        page.locator('#sideChatButton').click()
        panel = page.locator('#sideChat')
        # Commit the creation but drop its response before the browser sees it.
        created = []

        def lost_reply(route):
            if route.request.method != 'POST':
                return route.continue_()
            response = route.fetch()
            created.append(response.json()['chat_id'])
            route.abort()

        page.route('**/agent/chats/*/side', lost_reply)
        panel.locator('.side-chat-input').fill('Which day is the longest?')
        panel.locator('.side-chat-send').click()
        expect(panel.locator('.side-chat-problem')).to_be_visible(timeout=20000)
        assert len(created) == 1
        page.reload()
        page.wait_for_function('uid => window.__consensioAuthState?.uid === uid', arg=app.uid)
        row.click()
        expect(page.locator('#agentAnswerBody')).not_to_be_empty(timeout=20000)
        page.locator('#sideChatButton').click()
        panel.locator('.side-chat-input').fill('Which day is the longest?')
        panel.locator('.side-chat-send').click()
        expect(panel.locator('.side-chat-take')).to_have_count(1, timeout=20000)
        chats = app.settled()['collections']['chats']
        _shot(page, 'side-chat-real')
        assert [key for key, chat in chats.items() if chat['data'].get('side_of')] == created
        side = chats[created[0]]
        assert len(side['children']['turns']) == 1
        main_id, main = next((key, chat) for key, chat in chats.items() if not chat['data'].get('side_of'))
        assert side['data']['temporary'] is True and side['data']['side_of'] == main_id
        assert [turn['data']['question'] for turn in main['children']['turns'].values()] == ['Plan three days in Rome']
        # Not one of the chats of the list, but there again after a reload.
        expect(row).to_have_count(1)
        page.reload()
        page.wait_for_function('uid => window.__consensioAuthState?.uid === uid', arg=app.uid)
        row.click()
        expect(page.locator('#agentAnswerBody')).not_to_be_empty(timeout=20000)
        page.locator('#sideChatButton').click()
        expect(panel.locator('.thread-history-question-text')).to_have_text('Which day is the longest?')
        # Kept as its own chat: with the messages it was asked beside.
        panel.get_by_role('button', name='Keep as its own chat').click()
        expect(row).to_have_count(2)
        expect(panel).to_be_hidden()
        expect(page.locator('#threadHistory .thread-history-question-text')).to_have_text('Plan three days in Rome')
        expect(page.locator('#threadAsk .thread-ask-text')).to_have_text('Which day is the longest?')
        _shot(page, 'side-chat-kept')
        # A copied checklist must be saved on this chat despite its shared turn id.
        kept = page.evaluate('App.runRegistry.getSelectedConversationIdentity().chatId')
        first_turn = next(iter(main['children']['turns']))
        answer = page.locator('#threadHistory .thread-history-answer-body')
        expect(answer).to_have_attribute('data-task-chat', kept)
        answer.evaluate("body => window.injectMarkdown(body, '- [ ] Reserve tickets', [])")
        with page.expect_response('**/task-checks') as saved:
            answer.locator('.md-task-box').click()
        assert saved.value.ok and saved.value.url.endswith(f'/chats/{kept}/turns/{first_turn}/task-checks')
        chats = app.control('state')['collections']['chats']
        assert chats[kept]['children']['turns'][first_turn]['data']['task_checks'] == [0]
        assert not chats[main_id]['children']['turns'][first_turn]['data'].get('task_checks')
        # The two chats share the first turn id. Its copy must not share the draft.
        source = page.evaluate('App.runRegistry.getSelectedConversationIdentity().bookmarkId')
        field = page.locator('#questionInput')
        field.fill('Use the attached plan?')
        page.locator('#attachFileInput').set_input_files({'name': 'plan.txt', 'mimeType': 'text/plain', 'buffer': b'Rome'})
        page.wait_for_function('() => window.pendingAttachments.length === 1 && !App.attachments.isImporting()')
        held = []
        page.route('**/agent/chats/*/branch', lambda route: held.append(route), times=1)
        page.locator('#threadHistory .thread-history-answer').hover()
        with page.expect_request('**/agent/chats/*/branch'):
            page.locator('#threadHistory .agent-branch-pill').click()
        page.evaluate('id => window.openBookmark(id)', main_bookmark)
        expect(field).to_have_value('')
        response = held[0].fetch()
        copy = response.json()['bookmark_meta']['id']
        held[0].fulfill(response=response)
        expect(row).to_have_count(3)
        assert page.evaluate('App.runRegistry.getSelectedConversationIdentity().bookmarkId') == main_bookmark
        page.evaluate('id => window.openBookmark(id)', source)
        expect(field).to_have_value('Use the attached plan?')
        assert page.evaluate('window.pendingAttachments.map(f => [f.name, f.data])') == [['plan.txt', 'Um9tZQ==']]
        page.evaluate('id => window.openBookmark(id)', copy)
        expect(field).to_have_value('')
        assert page.evaluate('window.pendingAttachments.length') == 0
        expect(page.locator('#threadAsk .thread-ask-text')).to_have_text('Plan three days in Rome')
        expect(page.locator('#threadHistory .thread-history-turn')).to_have_count(0)
        # The copy is a chat like the others: it goes on.
        page.locator('#questionInput').fill('And a fourth day?')
        page.locator('#sendButton').click()
        expect(page.locator('#threadHistory .thread-history-turn')).to_have_count(1)
        app.settled()
        # Keeping copied the side chat. Its original has the same history before and after reload.
        page.unroute('**/agent/chats/*/side')
        for reload in (False, True):
            if reload:
                page.reload()
                page.wait_for_function('uid => window.__consensioAuthState?.uid === uid', arg=app.uid)
            page.evaluate('id => window.openBookmark(id)', main_bookmark)
            expect(page.locator('#agentAnswerBody')).not_to_be_empty()
            page.locator('#sideChatButton').click()
            expect(panel.locator('.thread-history-question-text')).to_have_text('Which day is the longest?')
        panel.locator('.side-chat-input').fill('How many hours?')
        panel.locator('.side-chat-send').click()
        expect(panel.locator('.side-chat-take')).to_have_count(2, timeout=20000)
        assert len(app.settled()['collections']['chats'][created[0]]['children']['turns']) == 2
    finally: app.close()


def test_a_replaced_side_chat_never_gets_the_stale_tabs_question(browser, journey_server):
    app = Journey(browser, journey_server)
    page = app.page
    try:
        app.open()
        page.locator('#attachTrigger').click()
        page.locator('#runModeControl [data-value="agent"]').click()
        expect(page.locator('#agentModelDropdown')).to_be_enabled()
        page.locator('#questionInput').fill('A day in Rome')
        page.locator('#sendButton').click()
        expect(page.locator('#agentAnswerBody')).not_to_be_empty(timeout=20000)
        app.settled(bookmark=True)
        page.locator('#sideChatButton').click()
        panel = page.locator('#sideChat')
        field = panel.locator('.side-chat-input')
        field.fill('Which day?')
        with page.expect_response(lambda r: r.url.endswith('/side') and r.request.method == 'POST') as opened:
            panel.locator('.side-chat-send').click()
        expect(panel.locator('.side-chat-take')).to_have_count(1, timeout=20000)
        app.settled()
        # The second tab replaces the chat without refreshing the first tab.
        response = opened.value
        other = page.request.post(response.url, headers={'Authorization': response.request.header_value('authorization')},
                                  data={'fresh': True, 'replaces': response.json()['chat_id']})
        assert other.status == 201 and other.json()['created'] is True
        field.fill('Only for the first chat')
        with page.expect_response(lambda r: r.url.endswith('/side') and r.request.method == 'POST') as reopened:
            panel.locator('.side-chat-send').click()
        assert reopened.value.json()['created'] is False
        expect(panel.locator('.side-chat-problem')).to_contain_text('Open it again before you ask')
        chats = app.settled()['collections']['chats']
        assert not chats[other.json()['chat_id']]['children'].get('turns')
    finally:
        app.close()
