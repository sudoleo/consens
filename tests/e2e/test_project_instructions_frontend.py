"""A project's instructions in Chromium against the real routes and the
Firestore emulator (the journey harness of test_persisted_journeys.py): written
from the menu on the project's page, seen quietly in its chat, a sheet on a phone."""
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_persisted_journeys import journey, journey_server  # noqa: F401

SHOTS = Path('test-results')
TEXT = 'Prices in euros.\nI drive a 1998 Golf with 180,000 km.'


def open_sidebar(page):
    page.evaluate("""() => {
      const sidebar = document.querySelector('.sidebar');
      const phone = matchMedia('(max-width: 1099px)').matches;
      if (phone ? !sidebar.classList.contains('active') : sidebar.classList.contains('collapsed')) {
        document.getElementById('toggleSidebarButton').click();
      }
    }""")


def dark(page, on=True):
    page.evaluate("on => [document.documentElement, document.body].forEach(n => n.classList.toggle('dark-mode', on))", on)


def make_project(j, name, bookmarks=()):
    response = j.request('POST', '/projects', {'name': name})
    assert response.ok, response.text()
    project = response.json()['project']['id']
    for bookmark in bookmarks:
        assert j.request('PATCH', f'/bookmarks/{bookmark}/project', {'project_id': project}).ok
    return project


def reload(page):
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('() => window.__consensioAuthState?.known && App.chatProjects?.ordered().length')
    open_sidebar(page)
    page.wait_for_timeout(400)


def project_menu(page, action):
    if page.locator('#projectPage').is_hidden():
        page.evaluate('() => App.watch.openProject(App.chatProjects.ordered()[0].id)')
    page.locator('#projectPageMenu').click()
    page.locator(f'.bookmark-menu-item[data-action="{action}"]').click()


def test_instructions_are_written_seen_in_the_chat_and_removed(journey):
    j, page = journey, journey.page
    j.open()
    chat = j.run('What does a new clutch cost? ' + j.uid)['bookmark']
    other = j.run('How far is Mars? ' + j.uid)['bookmark']
    project = make_project(j, 'Car', [chat])
    reload(page)
    glyph = page.locator('#projectInstructionsButton')
    expect(glyph).to_have_count(0)

    page.evaluate('() => App.watch.openProject(App.chatProjects.ordered()[0].id)')
    page.locator('#projectPageMenu').click()
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / 'project-instructions-menu.png'))
    page.locator('.bookmark-menu-item[data-action="instructions"]').click()
    dialog = page.locator('#projectInstructionsDialog')
    field = page.locator('#projectInstructionsInput')
    expect(field).to_be_focused()
    page.wait_for_timeout(400)
    before = dialog.locator('.modal-content').bounding_box()
    page.screenshot(path=str(SHOTS / 'project-instructions-empty.png'))
    field.fill(TEXT)
    # A press beside the dialog keeps what was written.
    page.mouse.click(8, 8)
    expect(dialog).to_be_visible()
    page.screenshot(path=str(SHOTS / 'project-instructions-light.png'))
    dark(page)
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / 'project-instructions-dark.png'))
    dark(page, False)
    assert dialog.locator('.modal-content').bounding_box()['height'] == pytest.approx(before['height'], abs=1)
    with page.expect_response(lambda r: r.url.endswith('/instructions') and r.request.method == 'PUT') as saved:
        dialog.locator('.confirm-accept').click()
        expect(dialog).to_be_hidden()
    assert saved.value.ok, saved.value.text()
    state = j.control('state')['collections']['chat_state']
    assert state[f'project_{project}']['data']['instructions'] == TEXT
    assert state['projects']['data']['projects'][0]['instructions'] is True

    # The open chat is the other one: nothing says anything there.
    expect(glyph).to_be_hidden()
    page.evaluate('() => App.watch.openProject(App.chatProjects.ordered()[0].id)')
    page.locator('#projectPageLatest .project-entry-open').click()
    expect(glyph).to_be_visible()
    page.wait_for_timeout(500)
    page.screenshot(path=str(SHOTS / 'project-instructions-chat-light.png'))
    dark(page)
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / 'project-instructions-chat-dark.png'))
    dark(page, False)
    page.locator(f'.bookmark[data-id="{other}"] > p').click()
    expect(glyph).to_be_hidden()

    # After a reload the text is loaded into the field; empty removes it.
    reload(page)
    project_menu(page, 'instructions')
    expect(field).to_have_value(TEXT)
    expect(field).not_to_have_attribute('readonly', '')
    field.fill('')
    with page.expect_response(lambda r: r.url.endswith('/instructions') and r.request.method == 'PUT'):
        page.keyboard.press('ControlOrMeta+Enter')
    assert f'project_{project}' not in j.control('state')['collections']['chat_state']


def test_on_a_phone_the_dialog_is_a_sheet_and_the_projects_menu_leads_to_it(journey):
    j, page = journey, journey.page
    j.open()
    chat = j.run('What does a new clutch cost? ' + j.uid)['bookmark']
    project = make_project(j, 'Car', [chat])
    assert j.request('PUT', f'/projects/{project}/instructions', {'instructions': TEXT}).ok
    page.set_viewport_size({'width': 390, 'height': 844})
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('() => window.__consensioAuthState?.known && App.chatProjects?.ordered().length')

    page.evaluate('() => App.watch.openProject(App.chatProjects.ordered()[0].id)')
    page.locator('#projectPageMenu').click()
    item = page.locator('.bookmark-menu-item[data-action="instructions"]')
    expect(item).to_be_visible()
    page.wait_for_timeout(500)
    page.screenshot(path=str(SHOTS / 'project-instructions-phone-menu.png'))
    item.click()
    expect(page.locator('#projectInstructionsInput')).to_have_value(TEXT)
    page.wait_for_timeout(600)
    page.screenshot(path=str(SHOTS / 'project-instructions-phone.png'))
    sheet = page.locator('#projectInstructionsDialog .modal-content').bounding_box()
    assert sheet['width'] == pytest.approx(page.evaluate('() => document.body.getBoundingClientRect().width'), abs=1)
    assert sheet['y'] + sheet['height'] == pytest.approx(844, abs=1)
    page.locator('#projectInstructionsDialog .confirm-cancel').click()
    expect(page.locator('#projectInstructionsDialog')).to_be_hidden()
    expect(page.locator('#projectInstructionsButton')).to_have_count(0)
