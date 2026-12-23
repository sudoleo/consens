"""Several chats of the sidebar at once, in Chromium against the real routes
and the Firestore emulator (the journey harness of test_persisted_journeys.py):
picked from a chat's menu or with a modifier, then moved, settled or deleted."""
import re
from pathlib import Path

from playwright.sync_api import expect

from test_persisted_journeys import journey, journey_server  # noqa: F401
from test_project_instructions_frontend import dark, make_project, open_sidebar

SHOTS = Path('test-results')
QUESTIONS = ('What does a new clutch cost?', 'How far is Mars?', 'Which heat pump suits an old house?',
             'Is oat milk better for the climate?')


def chats(j):
    j.open()
    return [j.run(f'{question} {j.uid}')['bookmark'] for question in QUESTIONS]


def reload(page):
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('() => window.__consensioAuthState?.known && document.querySelector(".bookmark[data-id]")')
    open_sidebar(page)
    page.wait_for_timeout(400)


def row(page, bookmark):
    return page.locator(f'.bookmark[data-id="{bookmark}"]')


def select_from_menu(page, bookmark):
    # On a phone a long press opens the menu; the button is out of reach of a finger.
    row(page, bookmark).locator('.bookmark-menu-button').dispatch_event('click', {'detail': 1})
    page.locator('.bookmark-menu-item[data-action="select"]').click()


def tops(page):
    return page.evaluate("""() => [...document.querySelectorAll('#bookmarksContainer .bookmark > p')]
      .map(node => { const box = node.getBoundingClientRect(); return [box.top, box.left, box.width]; })""")


def stored(j, bookmark):
    return j.control('state')['collections']['bookmarks'][bookmark]['data']


def bulk(page):
    return page.expect_response(lambda r: r.url.endswith('/bookmarks/bulk'))


def test_chats_are_picked_moved_settled_and_deleted_together(journey):
    j, page = journey, journey.page
    clutch, mars, pump, milk = chats(j)
    project = make_project(j, 'House')
    reload(page)
    # The chat last asked in is open again; here none is.
    page.locator('#newRunButton').click()
    expect(page.locator('.bookmark.is-active')).to_have_count(0)
    bar = page.locator('.chat-select-bar')
    count = bar.locator('.chat-select-count')
    page.mouse.move(900, 300)
    before = tops(page)

    select_from_menu(page, pump)
    expect(count).to_have_text('1 selected')
    row(page, milk).locator('> p').click()
    expect(count).to_have_text('2 selected')
    # Picked, not opened, and the list stands where it was.
    expect(page.locator('.bookmark.is-active')).to_have_count(0)
    page.mouse.move(900, 300)
    page.wait_for_timeout(400)
    assert tops(page) == before
    assert count.evaluate('node => node.scrollWidth <= node.clientWidth')
    page.screenshot(path=str(SHOTS / 'chat-select-light.png'))
    dark(page)
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / 'chat-select-dark.png'))
    dark(page, False)
    page.keyboard.press('Escape')
    expect(bar).to_have_count(0)
    expect(page.locator('.is-picked')).to_have_count(0)

    # Into the project, in one request, and back.
    select_from_menu(page, pump)
    row(page, milk).locator('> p').click()
    bar.locator('[data-action="move"]').click()
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / 'chat-select-move.png'))
    # Escape closes the menu first, the selection stays.
    page.keyboard.press('Escape')
    expect(page.locator('.bookmark-menu')).to_have_count(0)
    expect(count).to_have_text('2 selected')
    bar.locator('[data-action="move"]').click()
    with bulk(page) as moved:
        page.locator('.bookmark-menu-item', has_text='House').click()
    assert moved.value.ok, moved.value.text()
    expect(bar).to_have_count(0)
    assert [stored(j, each).get('project_id') for each in (pump, milk, mars)] == [project, project, None]
    undo = page.get_by_role('button', name='Undo')
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / 'chat-select-moved.png'))
    with bulk(page) as back:
        undo.click()
    assert back.value.ok
    assert [stored(j, each).get('project_id') for each in (pump, milk)] == [None, None]

    # Shift takes the rows between; settled chats leave the list and come back.
    select_from_menu(page, clutch)
    row(page, milk).locator('> p').click(modifiers=['Shift'])
    expect(count).to_have_text('4 selected')
    row(page, mars).locator('> p').click()
    with bulk(page) as settled:
        bar.locator('[data-action="settle"]').click()
        expect(row(page, pump)).to_have_count(0)
    assert settled.value.ok
    expect(row(page, mars)).to_be_visible()
    expect(page.locator('#appToasts')).to_contain_text('3 chats settled')
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / 'chat-select-settled.png'))
    assert stored(j, clutch)['archived'] is True
    with bulk(page):
        page.locator('#appToasts').get_by_role('button', name='Undo').click()
    expect(row(page, clutch)).to_be_visible()
    assert stored(j, clutch)['archived'] is False

    # By name it starts empty and brings the list back. Deleting asks once; the others stay.
    page.evaluate("() => App.commands.run('sidebar')")
    expect(page.locator('.sidebar')).to_have_class(re.compile('collapsed'))
    assert page.evaluate("() => App.commands.run('select-chats')")
    expect(count).to_have_text('Select')
    expect(bar.locator('[data-action="delete"]')).to_be_disabled()
    row(page, clutch).locator('> p').click()
    row(page, mars).locator('> p').click()
    bar.locator('[data-action="delete"]').click()
    dialog = page.locator('dialog[open]')
    expect(dialog).to_contain_text('Delete 2 chats?')
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / 'chat-select-delete.png'))
    with bulk(page) as deleted:
        dialog.locator('.confirm-accept').click()
    assert deleted.value.ok, deleted.value.text()
    expect(row(page, clutch)).to_be_hidden()
    expect(row(page, mars)).to_be_hidden()
    assert set(j.control('state')['collections']['bookmarks']) == {pump, milk}
    reload(page)
    expect(page.locator('.bookmark[data-id]')).to_have_count(2)


def test_on_a_phone_the_bar_takes_the_foot_and_fits_a_finger(journey):
    j, page = journey, journey.page
    clutch, mars, *_ = chats(j)
    make_project(j, 'House')
    page.set_viewport_size({'width': 390, 'height': 844})
    reload(page)
    before = tops(page)
    select_from_menu(page, clutch)
    row(page, mars).locator('> p').click()
    page.wait_for_timeout(500)
    assert tops(page) == before
    page.screenshot(path=str(SHOTS / 'chat-select-phone.png'))
    bar = page.locator('.chat-select-bar')
    for action in bar.locator('.chat-select-action').all():
        box = action.bounding_box()
        assert box['width'] >= 44 and box['height'] >= 44
    count = bar.locator('.chat-select-count')
    assert count.evaluate('node => node.scrollWidth <= node.clientWidth')
    bar.locator('[data-action="move"]').click()
    page.wait_for_timeout(500)
    page.screenshot(path=str(SHOTS / 'chat-select-phone-move.png'))
    page.keyboard.press('Escape')
    # The closed drawer keeps no selection.
    page.evaluate("() => document.getElementById('toggleSidebarButton').click()")
    expect(bar).to_have_count(0)
