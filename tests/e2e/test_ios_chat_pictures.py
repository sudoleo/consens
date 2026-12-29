"""A picture on its own in the native editor while an answer is running."""
import base64
import re
from urllib.parse import unquote

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401
    Computer, OPUS, PHONE, _json, device, frame, open_app, phase4_server, pick)
from test_ios_navigation import command, host

PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="


class Pictures(Computer):
    def reach(self, route):
        req = route.request
        if req.method == "GET" and "/files/" in req.url and self.uploads:
            return route.fulfill(content_type="image/png", body=self.uploads[0])
        if req.method == "PUT" and "/files/" in req.url:
            name = unquote(req.headers["x-file-name"])
            self.uploads.append(req.post_data_buffer)
            return _json(route, {"file": {"id": req.url.split("/")[-1], "name": name, "status": "ready",
                                          "mime": "image/png", "size": len(req.post_data_buffer)}})
        return super().reach(route)


@pytest.mark.parametrize("live", [True, False])
def test_send_picture_while_answering(browser, phase4_server, live):
    computer = Pictures({**device(), "note_images": live})
    context, page = open_app(browser, phase4_server, computer, PHONE, handheld=True, before=host(native_chat=True))
    try:
        page.set_default_timeout(7000)
        pick(page, OPUS)
        page.wait_for_function("() => snapshots.at(-1)?.written === 'send'")
        assert command(page, "send", text="Schau dir das an")
        page.wait_for_function("() => Boolean(window.__frame)")
        frame(page, "accepted", chat_id=page.evaluate("__asked.at(-1).body.chat_id"), turn_id="t1", status="accepted")
        frame(page, "activity", version=1, kind="status", id="r/status", status="working")
        page.wait_for_function("() => snapshots.at(-1).submit === 'stop'")
        assert command(page, "paste", files=[{"name": "Ansicht.png", "data": PNG, "mime": "image/png"}])
        expect(page.locator("#attachmentBar")).to_be_visible()
        page.wait_for_function("() => !App.attachments.isImporting() && snapshots.at(-1).blank === 'send'")
        assert not command(page, "stop", text="")
        assert command(page, "send", text="")
        expect(page.locator("#attachmentBar")).to_be_hidden()
        page.wait_for_function("() => snapshots.at(-1).submit === 'stop'")
        if live:
            page.wait_for_function("() => App.runRegistry.visible().metadata.queue[0]?.state === 'waiting'")
            note, = computer.notes
            assert note["image_text"] == "Ansicht.png" and "text" not in note
            assert computer.uploads == [base64.b64decode(PNG)]
            key, = note["file_ids"]
            assert note["attached"][key]["name"] == "Ansicht.png"
            frame(page, "activity", version=1, kind="progress", id=f"r/note-{note['note_id']}", from_user=True,
                  text=note["image_text"], note_files=[{"id": key, "name": note["image_text"], "mime": "image/png", "size": len(computer.uploads[0])}])
            page.wait_for_function("() => pendingAttachments.length === 0")
            expect(page.locator(".agent-user-message-text").last).to_have_text("Ansicht.png")
            expect(page.locator(".agent-user-message .attachment-chip-preview img")).to_be_visible()
            page.locator(".agent-user-message .attachment-chip-preview").click()
            expect(page.locator("#attachmentViewerBody img").first).to_be_visible()
            page.locator("#attachmentViewerClose").click()
        else:
            expect(page.locator("#agentQueue .agent-queue-item")).to_contain_text("Ansicht.png")
            assert not computer.notes and not computer.uploads
            page.locator("#agentQueue .agent-queue-remove").click()
            expect(page.locator("#attachmentBar")).to_be_visible()
            page.wait_for_function("() => snapshots.at(-1).blank === 'send'")
        assert page.evaluate("window.isRunActive()")
        assert not any(re.search(r"/stop$", path) for _, path in computer.calls)
    finally:
        context.close()
