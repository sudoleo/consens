"""A waiting message still being edited when the response ends, in the built app."""
import json

import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import _choose_mode, _pro_account
from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401


@pytest.mark.parametrize("leave", ["Close", "Escape", "reload"])
def test_unread_edit_survives_the_end_of_the_response(browser, phase4_server, leave):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=_pro_account())
    try:
        chat, turn_id = "a" * 32, "b" * 32
        held, bookmarks = [], []
        turn = {"id": turn_id, "question": "Compare rates", "consensus": "Done", "status": "completed",
                "execution_mode": "agent", "mode": "Agent"}
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": chat}}))
        page.route("**/agent", lambda route: held.append(route))
        page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": bookmarks, "next_cursor": None}))
        page.route("**/bookmarks/*", lambda r: _json(r, {"bookmark": bookmarks[0]}))
        page.route("**/bookmarks/*/conversation*", lambda r: _json(r, {"chat_id": chat, "turns": [turn], "has_more": False}))
        # Hold the reply while the follow-up waits for the end of the run.
        page.route("**/agent/chats/*/live*", lambda r: _json(r, {"known": True, "done": False, "last_seq": 1,
            "events": [{"seq": 1, "type": "activity", "data": {"version": 1, "step_id": "completion:0",
                "kind": "tool", "id": "completion:0:call/tool", "name": "web_search", "status": "running"}}]}))
        page.route("**/notes", lambda r: _json(r, {"code": "not_running"}, status=409))
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          App.agentLive.UNANSWERED_MS = 100;
          const key = document.querySelector('[data-firebase-api-key]').dataset.firebaseApiKey;
          localStorage.setItem(`firebase:authUser:${key}:[DEFAULT]`, JSON.stringify({uid: App.authState.uid, emailVerified: true}));
        }""")
        field = page.locator("#questionInput")
        field.fill(turn["question"])
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.metadata.runActive")
        field.fill("Only 2026")
        field.press("Enter")
        edit = page.locator("#agentQueue .agent-queue-edit")
        expect(edit).to_be_visible()
        bookmark_id = held[0].request.post_data_json["bookmark_id"]
        bookmark = {"id": bookmark_id, "chat_id": chat, "turn_id": turn_id, "title": turn["question"], "query": turn["question"],
                    "mode": "Agent", "execution_mode": "agent", "has_consensus": True, "responses": {"consensus": "Done"}}
        final = {"chat_id": chat, "turn_id": turn_id, "turn": turn, "response": "Done", "bookmark_meta": bookmark}
        stream = "event: final\ndata: " + json.dumps(final) + "\n\n"
        if leave == "reload":
            # A duplicate inherits the waiting message before the first tab retires it.
            with page.expect_popup() as popup:
                page.evaluate("() => { window.open('about:blank'); }")
            duplicate = popup.value
            assert duplicate.evaluate("sessionStorage.getItem('agent_pending_runs_account-a')").find("Only 2026") >= 0
            page.bring_to_front()

        field.fill("Independent draft")
        page.evaluate("() => App.quote.set('Draft quote')")
        edit.click()
        dialog = page.locator("dialog.agent-note-editor")
        editor = dialog.locator("textarea")
        expect(editor).to_have_value("Only 2026")
        if leave == "Escape":
            marker = "sk-" + "synthetic-only-" * 2
            editor.select_text()
            editor.evaluate("""(field, text) => {
                localStorage.setItem("consensio.warnOnPaste", "1");
                const clipboardData = new DataTransfer();
                clipboardData.setData("text/plain", text);
                field.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles: true, cancelable: true}));
            }""", marker + "\nOnly 2027")
            warning = page.locator('dialog[aria-labelledby="pasteTitle"]')
            expect(warning).to_be_visible()
            expect(editor).to_have_value("Only 2026")
            expect(field).to_have_value("Independent draft")
            warning.locator('[value="remove"]').click()
            expect(editor).to_have_value("Only 2027")
            expect(editor).to_be_focused()
            assert marker not in page.evaluate("() => JSON.stringify([localStorage, sessionStorage])")
        if leave != "Close":
            editor.fill("Only 2027")
            editor.press("Escape")
            expect(dialog).to_be_visible()
        bookmarks.append(bookmark)
        held[0].fulfill(content_type="text/event-stream", body=stream)
        expect(dialog.locator(".confirm-accept")).to_have_text("Copy")
        expect(field).to_have_value("Independent draft")
        assert page.evaluate("() => App.quote.snapshot()") == "Draft quote"
        if leave == "reload":
            editor.fill("Only 2028")
            recovered = []
            _pro_account()(duplicate)
            duplicate.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": [], "next_cursor": None}))

            def recover(route):
                recovered.append(route.request.post_data_json)
                route.fulfill(content_type="text/event-stream", body=stream)

            duplicate.route("**/agent", recover)
            duplicate.route("**/agent/chats/*/live*", lambda r: _json(r, {"known": True, "done": True, "last_seq": 1,
                "events": [{"seq": 1, "type": "final", "data": final}]}))
            duplicate.goto(phase4_server + "/app", wait_until="domcontentloaded")
            duplicate.wait_for_function("() => !sessionStorage.getItem('agent_pending_runs_account-a')")
            expect(duplicate.locator("#questionInput")).to_have_value("")
            assert recovered and all(request.get("recover_only") for request in recovered)
            duplicate.close()
            page.reload(wait_until="domcontentloaded")
            page.locator(f'.bookmark[data-id="{bookmark_id}"]').click()
        elif leave == "Escape":
            editor.press("Escape")
        else:
            dialog.locator(".confirm-cancel").click()
        expect(dialog).to_have_count(0)
        expected = {"Close": "Only 2026", "Escape": "Only 2027", "reload": "Only 2028"}[leave]
        expect(field).to_have_value(expected + "\n\nIndependent draft")
        assert page.evaluate("() => App.quote.snapshot()") == "Draft quote"
        assert len(held) == 1
    finally:
        context.close()


def test_restoring_files_leaves_space_for_a_local_import(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=_pro_account())
    try:
        # Keep the actual reader and upload input, delay only the read itself.
        page.evaluate("""() => {
          const read = FileReader.prototype.readAsDataURL;
          FileReader.prototype.readAsDataURL = function(file) {
            window.finishRead = () => read.call(this, file);
          };
        }""")
        page.locator("#attachFileInput").set_input_files({"name": "new.txt", "mimeType": "text/plain", "buffer": b"new"})
        page.wait_for_function("() => window.finishRead && App.attachments.isImporting()")
        page.evaluate("""() => {
          const restored = ["one.txt", "two.txt"].map(name => ({ name, data: "b2xk", size: 3, mime: "text/plain" }));
          App.composerDrafts.addFiles(App.composerDrafts.current(), restored);
        }""")
        # A local read may already have a placeholder. It still owns the second slot.
        names = "() => window.getAttachmentsPayload().map(file => file.name)"
        assert page.evaluate(names) == ["one.txt"]
        assert page.evaluate("() => App.attachments.freeSlots()") == 0
        page.evaluate("() => window.finishRead()")
        page.wait_for_function("() => !App.attachments.isImporting()")
        assert page.evaluate(names) == ["one.txt", "new.txt"]
    finally:
        context.close()


def test_reload_during_upload_returns_the_question_and_file_together(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=_pro_account())
    uploads, questions = [], []
    try:
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        page.route("**/agent", lambda route: questions.append(route.request.post_data_json) or route.abort())
        page.route("**/agent/chats/*/files", lambda route:
                   uploads.append(route) if route.request.method == "POST" else _json(route, {"files": []}))
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          const key = document.querySelector('[data-firebase-api-key]').dataset.firebaseApiKey;
          localStorage.setItem(`firebase:authUser:${key}:[DEFAULT]`, JSON.stringify({uid: App.authState.uid, emailVerified: true}));
        }""")
        field = page.locator("#questionInput")
        field.fill("Read the plan")
        page.locator("#attachFileInput").set_input_files({"name": "plan.txt", "mimeType": "text/plain", "buffer": b"plan"})
        chip = page.locator("#attachmentBar .attachment-chip:not(.is-loading) .attachment-chip-name")
        expect(chip).to_have_text("plan.txt")
        with page.expect_request(lambda request: request.method == "POST" and request.url.endswith("/files")):
            page.locator("#sendButton").click()
        expect(field).to_have_value("")
        assert page.evaluate("() => App.draftFiles.flush()")
        page.reload(wait_until="domcontentloaded")
        expect(field).to_have_value("Read the plan")
        expect(chip).to_have_text("plan.txt")
        assert page.evaluate("() => atob(window.getAttachmentsPayload()[0].data)") == "plan"
        assert len(uploads) == 1 and not questions
    finally:
        context.close()
