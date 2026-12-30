"""Synthetic clipboard formats, real composer and upload, mocked Agent endpoints."""
import base64
import json

from playwright.sync_api import expect
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401
from test_agent_chat_frontend import _choose_mode
from test_agent_image_previews import _png
from test_agent_workspace_frontend import CHAT, _routes


def _open(page):
    _routes(page, [])
    page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
    _choose_mode(page, "agent")
    expect(page.locator("#agentModelDropdown")).to_be_enabled()


def test_table_photo_and_bare_names_reach_send_once(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    uploads, questions = [], []
    photo = _png((30, 160, 40))
    file_id = "f" * 32
    try:
        _open(page)

        def files(route):
            if route.request.method != "POST":
                return _json(route, {"files": []})
            uploads.append(route.request.post_data_json)
            _json(route, {"file": {"id": file_id, "name": "photo.png", "mime": "image/png",
                                   "size": len(photo), "status": "ready", "warnings": []}})

        def answer(route):
            payload = route.request.post_data_json
            questions.append(payload)
            turn = {"id": "b" * 32, "question": payload["question"], "consensus": "Done.",
                    "execution_mode": "agent", "status": "completed", "agent_settings": {"file_ids": [file_id]}}
            result = {"chat_id": CHAT, "turn_id": turn["id"], "turn": turn, "response": "Done."}
            route.fulfill(content_type="text/event-stream", body="event: final\ndata: " + json.dumps(result) + "\n\n")

        page.route(f"**/agent/chats/{CHAT}/files", files)
        page.route("**/agent", answer)

        # The desktop paste handler performs the actual text edit. Dispatching
        # an untrusted paste on the textarea would skip the browser's edit.
        def paste(text, name=None):
            page.evaluate("""([text, name, data]) => {
                const clipboardData = new DataTransfer();
                clipboardData.setData('text/plain', text);
                if (name) clipboardData.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))],
                    name, { type: 'image/png' }));
                document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
            }""", [text, name, base64.b64encode(photo).decode()])

        field = page.locator("#questionInput")
        paste("Gold\t2400", "image.png")
        expect(field).to_have_value("Gold\t2400")
        expect(page.locator("#attachmentBar")).to_be_hidden()
        paste("photo.png", "photo.png")
        expect(page.locator("#attachmentBar .attachment-chip:not(.is-loading) .attachment-chip-name")).to_have_text("Image 1.png")
        expect(field).to_have_value("Gold\t2400 [Image 1] ")
        paste("\nplan.pdf\nnotes.txt")
        expected = "Gold\t2400 [Image 1] \nplan.pdf\nnotes.txt"
        expect(field).to_have_value(expected)
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Done.")
        assert [(a["name"], base64.b64decode(a["data"])) for a in uploads] == [("Image 1.png", photo)]
        assert [(q["question"], q["file_ids"]) for q in questions] == [(expected, [file_id])]
    finally:
        context.close()


def test_full_tray_cancel_then_retry_over_selection(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        _open(page)
        page.locator("#attachFileInput").set_input_files([
            {"name": name, "mimeType": "text/plain", "buffer": b"one"} for name in ("a.txt", "b.txt", "c.txt", "d.txt", "e.txt")])
        expect(page.locator("#attachmentBar .attachment-chip")).to_have_count(5)
        field = page.locator("#questionInput")
        field.fill("vor ALT danach")
        field.evaluate("el => el.setSelectionRange(4, 7)")
        log = "if (größe > 1) {\r\n\tprint('ä🎵…');\r\n}\r\n" * 300

        def paste():
            field.evaluate("""(el, text) => {
                const clipboardData = new DataTransfer();
                clipboardData.setData('text/plain', text);
                el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
            }""", log)

        paste()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_contain_text("No space for another attachment")
        dialog.locator(".confirm-cancel").click()
        expect(field).to_have_value("vor ALT danach")
        expect(dialog).not_to_be_visible()
        page.locator("#attachmentBar .attachment-chip-remove").last.click()
        field.focus()
        assert field.evaluate("el => [el.selectionStart, el.selectionEnd]") == [4, 7]
        paste()
        expect(field).to_have_value("vor  danach")
        data = page.evaluate("getAttachmentsPayload().find(a => a.name === 'Pasted text.txt').data")
        assert base64.b64decode(data).decode() == log
    finally:
        context.close()
