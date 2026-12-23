"""A chat as a Markdown file, in Chromium against the real routes and the
Firestore emulator (the journey harness of test_persisted_journeys.py)."""
from pathlib import Path

from playwright.sync_api import expect

from test_chat_select_frontend import reload
from test_persisted_journeys import journey, journey_server  # noqa: F401

SHOTS = Path('test-results')


def test_a_chat_is_saved_as_markdown_from_its_menu(journey):
    j, page = journey, journey.page
    j.open()
    chat = j.run(f'What does a new clutch cost? {j.uid}')['bookmark']
    reload(page)
    row = page.locator(f'.bookmark[data-id="{chat}"]')
    row.hover()
    row.locator('.bookmark-menu-button').click()
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / 'chat-download-menu.png'))
    with page.expect_download() as download:
        page.locator('.bookmark-menu-item[data-action="download"]').click()
    assert download.value.suggested_filename.endswith('.md')
    text = Path(download.value.path()).read_text(encoding='utf-8')
    assert text.startswith('# ') and '## Question\n' in text
    # A comparison: each model's answer under its name.
    assert f'What does a new clutch cost? {j.uid}' in text and text.count('\n## ') == 3
    expect(page.locator('.bookmark.is-loading')).to_have_count(0)

    # The open chat, by name; a new chat has nothing to save.
    page.locator('#newRunButton').click()
    page.wait_for_function("() => !App.chatDownload.openChat()")
    assert not page.evaluate("() => App.commands.run('download')")
    row.locator('> p').click()
    page.wait_for_function("() => App.chatDownload.openChat()")
    page.locator('#questionInput').fill('/down')
    with page.expect_download() as again:
        page.keyboard.press('Enter')
    assert again.value.suggested_filename == download.value.suggested_filename

    page.set_viewport_size({'width': 390, 'height': 844})
    reload(page)
    row.locator('.bookmark-menu-button').dispatch_event('click', {'detail': 1})
    expect(page.locator('.bookmark-menu-item[data-action="download"]')).to_be_visible()
    page.wait_for_timeout(500)
    page.screenshot(path=str(SHOTS / 'chat-download-phone.png'))
