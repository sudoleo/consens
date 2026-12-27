"""An open app window picks up a new deploy by itself (static/js/app-update.js).

/api/build is routed to name another build than the page was rendered with.
Leaving the page (visibilitychange to hidden) then reloads it, and the saved
chat that was open is on screen again afterwards. With a draft in the
composer nothing happens.
"""
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server, _real_firebase_page, _json
from test_agent_chat_frontend import CATALOG

LEAVE = """() => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}"""


def _open_saved_chat(page):
    page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
    page.route('**/agent/models', lambda r: _json(r, CATALOG))
    turn = {'id': 'b' * 32, 'question': 'What changed in the release?', 'status': 'completed',
            'consensus': 'Paragraph one of the saved answer.\n\nParagraph two of the saved answer.',
            'mode': 'Agent', 'execution_mode': 'agent'}
    bookmark = {'id': 'saved', 'query': turn['question'], 'mode': 'Agent', 'chat_id': 'a' * 32,
                'responses': {'consensus': turn['consensus']}}
    page.route('**/bookmarks/saved/conversation*', lambda r: _json(r, {'chat_id': 'a' * 32, 'turns': [turn], 'has_more': False}))
    page.route('**/bookmarks/saved', lambda r: _json(r, {'bookmark': bookmark}))
    page.route('**/api/build', lambda r: _json(r, {'build': 'f' * 7}))
    page.evaluate("async () => { await __switchE2EUser('account-a'); }")
    page.evaluate("() => window.openBookmark('saved')")
    expect(page.get_by_label('Agent answer', exact=True).get_by_text('Paragraph two of the saved answer.')).to_be_visible()


def test_leaving_the_page_loads_the_new_build_and_reopens_the_chat(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        _open_saved_chat(page)
        page.evaluate('() => { window.__beforeUpdate = true; }')
        with page.expect_navigation():
            page.evaluate(LEAVE)
        page.wait_for_function('() => window.__consensioAuthState?.known === true')
        expect(page.get_by_label('Agent answer', exact=True).get_by_text('Paragraph two of the saved answer.')).to_be_visible()
        assert page.evaluate('() => window.__beforeUpdate') is None
        assert page.evaluate("() => sessionStorage.getItem('consens.appUpdate.restore')") is None
        assert page.evaluate("() => App.runRegistry.getSelectedConversationIdentity()?.bookmarkId") == 'saved'
        assert not errors
    finally:
        context.close()


def test_a_draft_in_the_composer_keeps_the_page(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        _open_saved_chat(page)
        page.locator('#questionInput').fill('A follow-up I am still writing')
        page.evaluate('() => { window.__beforeUpdate = true; }')
        with page.expect_response('**/api/build'):
            page.evaluate(LEAVE)
        page.wait_for_timeout(500)
        assert page.evaluate('() => window.__beforeUpdate') is True
        assert page.locator('#questionInput').input_value() == 'A follow-up I am still writing'
    finally:
        context.close()


def test_missing_bundle_reload_recovers_unsent_text_and_file(browser, phase4_server):
    from test_desktop_chat_frontend import remember_account

    context, page = _real_firebase_page(browser, phase4_server)
    sent = []
    attempts = []
    removed = False

    def missing(route):
        if route.request.resource_type == "script":
            attempts.append(route.request.method)
        if removed:
            route.fulfill(status=404, body="")
        else:
            route.abort("connectionfailed")

    try:
        remember_account(page)
        for path in ["**/agent", "**/prepare", "**/ask_*", "**/chats"]:
            page.route(path, lambda route: (sent.append(route.request.url), route.abort()))
        asset = page.evaluate("""() => new URL(JSON.parse(document.getElementById('laterGroups').dataset.groups)
            .find(group => group.name === 'diagrams').scripts[0], location.href).href""")
        assert not page.evaluate("App.later.ready('diagrams')")
        page.route(asset, missing)
        field = page.locator("#questionInput")
        field.fill("Unsent notes")
        page.locator("#attachFileInput").set_input_files(
            {"name": "notes.txt", "mimeType": "text/plain", "buffer": b"plan"})
        expect(page.locator("#attachmentBar")).to_contain_text("notes.txt")
        assert not page.evaluate("App.later.load('diagrams')")
        expect(page.locator("#appToasts")).to_contain_text("Check your connection")
        reload_button = page.locator("#appToasts").get_by_role("button", name="Reload")
        expect(reload_button).to_have_count(0)
        expect(field).to_have_value("Unsent notes")
        removed = True
        assert not page.evaluate("App.later.load('diagrams')")
        expect(reload_button).to_be_visible()
        assert attempts == ["GET"] * 4
        field.fill("Last edit before reload")
        with page.expect_navigation():
            reload_button.click()
        page.wait_for_function("() => App.authState?.known && App.authState.uid === 'account-a'")
        expect(field).to_have_value("Last edit before reload")
        expect(page.locator("#attachmentBar .attachment-chip")).to_have_count(1)
        assert page.evaluate("pendingAttachments.map(file => [file.name, file.data])") == [["notes.txt", "cGxhbg=="]]
        assert not sent
    finally:
        context.close()
