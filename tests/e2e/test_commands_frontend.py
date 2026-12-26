"""The command palette, the shortcuts, the "/" menu and the saved prompts in
the real page (command-palette.js, commands.js, composer-slash.js,
saved-prompts.js), with every API mocked."""
import re

import pytest
from playwright.sync_api import expect

from test_agent_chat_frontend import CATALOG
from test_agent_workspace_frontend import _shot
from test_chat_search_frontend import CHAT, FILLER, HIT, PLACE, ROWS, TURNS
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401

PROMPTS = [{'id': 'sp_' + 'a' * 16, 'name': 'Contract review', 'text': 'Read this contract.\n\nList the risks for me.'},
           {'id': 'sp_' + 'b' * 16, 'name': 'Weekly plan', 'text': 'Plan my week with three priorities.'}]


@pytest.fixture
def app(browser, phase4_server):  # noqa: F811
    contexts = []

    def start(width=1440, height=860, dark=False):
        context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
        contexts.append(context)
        errors, sent = [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_viewport_size({'width': width, 'height': height})
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': ROWS, 'next_cursor': None}))
        page.route('**/bookmarks/b_rome/conversation*', lambda r: _json(r, {'chat_id': CHAT, 'turns': TURNS, 'has_more': False}))
        page.route('**/bookmarks/b_rome', lambda r: _json(r, {'bookmark': {
            **ROWS[0], 'execution_mode': 'agent', 'chat_id': CHAT, 'responses': {'consensus': FILLER}}}))
        page.route('**/bookmarks/search', lambda r: _json(r, {'results': [HIT] if 'traste' in r.request.post_data_json['query'] else []}))

        def prompts(route):
            request = route.request
            if request.method == 'GET':
                _json(route, {'prompts': PROMPTS})
                return
            sent.append((request.method, request.url.rsplit('/', 1)[-1], request.post_data_json))
            _json(route, {'prompt': {'id': 'sp_' + 'c' * 16, **(request.post_data_json or {})}})
        page.route('**/prompts', prompts)
        page.route('**/prompts/*', prompts)
        page.evaluate("async () => { await __switchE2EUser('account-a'); await window.loadBookmarks(); App.savedPrompts.load(); }")
        page.wait_for_function('() => App.savedPrompts.list().length === 2')
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        return page, errors, sent
    yield start
    for context in contexts:
        context.close()


@pytest.mark.parametrize('width,dark', [(1440, False), (820, True), (390, False)])
def test_the_palette_finds_a_chat_by_its_words_and_opens_it_there(app, width, dark):
    page, errors, _ = app(width, dark=dark)
    page.locator('#questionInput').focus()
    page.keyboard.press('ControlOrMeta+k')
    palette = page.locator('#commandPalette')
    field = palette.locator('.palette-input')
    expect(field).to_be_focused()
    expect(palette.locator('.palette-name').first).to_have_text('Three days in Rome')
    _shot(page, f'palette-{width}')
    field.fill('trastevere')
    expect(palette.locator('.palette-hit')).to_contain_text('Eat in Trastevere')
    _shot(page, f'palette-hit-{width}')
    box = palette.locator('.palette-content').bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= width
    page.keyboard.press('Enter')
    expect(palette).to_be_hidden()
    page.wait_for_function(PLACE)
    assert page.evaluate(PLACE)['word'] == 'Trastevere'
    assert not errors


def test_the_keys_reach_their_commands_and_a_dialog_keeps_them(app):
    page, errors, _ = app()
    page.locator('#questionInput').focus()
    sidebar = page.locator('.sidebar')
    page.keyboard.press('ControlOrMeta+Shift+S')
    expect(sidebar).to_have_class(re.compile('collapsed'))
    page.keyboard.press('ControlOrMeta+Shift+S')
    expect(sidebar).not_to_have_class(re.compile('collapsed'))
    page.keyboard.press('ControlOrMeta+/')
    overview = page.locator('#shortcutsDialog')
    expect(overview).to_be_visible()
    page.wait_for_timeout(300)
    _shot(page, 'shortcuts')
    page.keyboard.press('ControlOrMeta+Shift+S')
    expect(sidebar).not_to_have_class(re.compile('collapsed'))
    page.keyboard.press('Escape')
    expect(overview).to_be_hidden()
    expect(page.locator('#questionInput')).to_be_focused()
    # A command that leads into Settings opens its page there.
    page.keyboard.press('ControlOrMeta+k')
    page.keyboard.type('memory')
    page.keyboard.press('Enter')
    expect(page.locator('#memorySettingsSection')).to_be_visible()
    assert not errors


@pytest.mark.parametrize('width,height', [(1440, 860), (820, 600), (390, 760)])
def test_a_slash_offers_prompts_over_the_field(app, width, height):
    page, errors, _ = app(width, height)
    field = page.locator('#questionInput')
    field.click()
    page.keyboard.type('/')
    menu = page.locator('#slashMenu')
    expect(menu.locator('.slash-name').first).to_have_text('Contract review')
    page.wait_for_timeout(250)
    _shot(page, f'slash-{width}')
    box = menu.bounding_box()
    assert box['y'] >= 0 and box['y'] + box['height'] <= height
    # The menu is on top wherever it stands: its rows take the pointer.
    first = menu.locator('.slash-row').first
    first.click()
    expect(field).to_have_value(PROMPTS[0]['text'])
    expect(menu).to_be_hidden()
    expect(field).to_be_focused()
    page.locator('#questionInput').fill('')
    page.keyboard.type('/nothing here')
    expect(menu).to_be_hidden()
    assert not errors


def test_enter_in_the_slash_menu_sends_nothing(app):
    page, errors, _ = app()
    runs = []
    page.route('**/chats', lambda r: (runs.append(r.request.url), r.abort()))
    page.locator('#questionInput').click()
    page.keyboard.type('/week')
    for ime in ({'isComposing': True}, {'isComposing': False, 'keyCode': 229}):
        assert page.locator('#questionInput').evaluate('''(field, ime) => field.dispatchEvent(
            new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true, ...ime}))''', ime)
        expect(page.locator('#questionInput')).to_have_value('/week')
        expect(page.locator('#slashMenu')).to_be_visible()
    page.keyboard.press('Enter')
    expect(page.locator('#questionInput')).to_have_value(PROMPTS[1]['text'])
    page.wait_for_timeout(300)
    assert runs == [] and not errors


@pytest.mark.parametrize('width', [1440, 390])
def test_prompts_are_written_changed_and_used(app, width):
    page, errors, sent = app(width)
    page.locator('#attachTrigger').click()
    page.locator('#attachPromptsOption').click()
    dialog = page.locator('#savedPromptsDialog')
    expect(dialog.locator('.prompt-name')).to_have_text(['Contract review', 'Weekly plan'])
    page.wait_for_timeout(350)
    _shot(page, f'prompts-{width}')
    dialog.get_by_role('button', name='New prompt').click()
    page.locator('#savedPromptName').fill('Mail')
    page.locator('#savedPromptText').fill('Write a friendly mail.')
    page.wait_for_timeout(100)
    _shot(page, f'prompts-new-{width}')
    dialog.get_by_role('button', name='Save').click()
    expect(dialog.locator('.prompt-name')).to_have_text(['Contract review', 'Weekly plan', 'Mail'])
    assert sent == [('POST', 'prompts', {'name': 'Mail', 'text': 'Write a friendly mail.'})]
    dialog.locator('.prompt-use').last.click()
    expect(dialog).to_be_hidden()
    expect(page.locator('#questionInput')).to_have_value('Write a friendly mail.')
    assert not errors


def test_arrow_up_brings_the_last_question_back(app):
    page, errors, _ = app()
    page.evaluate("() => window.openBookmark('b_rome')")
    expect(page.locator('#threadAskText')).to_contain_text('how do I get there')
    page.locator('#questionInput').click()
    page.keyboard.press('ArrowUp')
    expect(page.locator('#questionInput')).to_have_value('And how do I get there?')
    page.keyboard.press('ArrowUp')
    expect(page.locator('#questionInput')).to_have_value('Where do I eat in Rome?')
    page.keyboard.press('ArrowDown')
    page.keyboard.press('ArrowDown')
    expect(page.locator('#questionInput')).to_have_value('')
    assert not errors
