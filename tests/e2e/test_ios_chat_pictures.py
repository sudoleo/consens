"""A picture on its own in the native editor while an answer is running."""
import base64
import re
from urllib.parse import unquote

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401
    Computer, OPUS, PHONE, _json, device, frame, open_app, phase4_server, pick, turn)
from test_ios_navigation import command, host, menu_items, native_menu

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
        expect(page.locator("#attachmentProviderNotice")).to_have_count(0)
        # The app's own field gets the mark, with the caret after it.
        assert page.evaluate("[snapshots.at(-1).text, snapshots.at(-1).caret]") == ["[Bild 1] ", 9]
        assert not command(page, "stop", text="")
        assert command(page, "send", text="")
        expect(page.locator("#attachmentBar")).to_be_hidden()
        page.wait_for_function("() => snapshots.at(-1).submit === 'stop'")
        if live:
            page.wait_for_function("() => App.runRegistry.visible().metadata.queue[0]?.state === 'waiting'")
            note, = computer.notes
            assert note["image_text"] == "Bild 1 - Ansicht.png" and "text" not in note
            assert computer.uploads == [base64.b64decode(PNG)]
            key, = note["file_ids"]
            assert note["attached"][key]["name"] == "Bild 1 - Ansicht.png"
            frame(page, "activity", version=1, kind="progress", id=f"r/note-{note['note_id']}", from_user=True,
                  text=note["image_text"], note_files=[{"id": key, "name": note["image_text"], "mime": "image/png", "size": len(computer.uploads[0])}])
            page.wait_for_function("() => pendingAttachments.length === 0")
            expect(page.locator(".agent-user-message-text").last).to_have_text("Bild 1 - Ansicht.png")
            expect(page.locator(".agent-user-message .attachment-chip-preview img")).to_be_visible()
            page.locator(".agent-user-message .attachment-chip-preview").click()
            expect(page.locator("#attachmentViewerBody img").first).to_be_visible()
            page.locator("#attachmentViewerClose").click()
            assert command(page, "paste", files=[{"name": "Zweites.png", "data": PNG, "mime": "image/png"}])
            page.wait_for_function("() => !App.attachments.isImporting() && snapshots.at(-1).blank === 'send'")
            assert command(page, "send", text="Bitte dieses Bild verwenden")
            expect(page.locator("#attachmentBar")).to_be_hidden()
            page.wait_for_function("() => App.runRegistry.visible().metadata.queue[0]?.state === 'waiting'")
            first, second = computer.notes
            assert second["image_text"] == "Bitte dieses Bild verwenden"
            assert first["note_id"] != second["note_id"] and first["file_ids"] != second["file_ids"]
            assert computer.uploads == [base64.b64decode(PNG)] * 2
            key, = second["file_ids"]
            frame(page, "activity", version=1, kind="progress", id=f"r/note-{second['note_id']}", from_user=True,
                  text=second["image_text"], note_files=[{"id": key, "name": "Zweites.png", "mime": "image/png", "size": len(computer.uploads[1])}])
            page.wait_for_function("() => pendingAttachments.length === 0")
            expect(page.locator(".agent-user-message .attachment-chip-preview img")).to_have_count(2)
            expect(page.locator("#agentQueue .agent-queue-item")).to_have_count(0)
            # The same picture can deliberately wait for the next answer.
            assert command(page, "paste", files=[{"name": "Später.png", "data": PNG, "mime": "image/png"}])
            page.wait_for_function("() => !App.attachments.isImporting() && snapshots.at(-1).blank === 'send'")
            key, rows = native_menu(page, "options")
            later = next(row for row in menu_items(rows) if row.get("symbol") == "clock" and "Antwort" in row.get("title", ""))
            assert command(page, "choice", key=key, index=later["run"])
            expect(page.locator("#agentQueue .agent-queue-item")).to_contain_text("Später.png")
            expect(page.locator("#attachmentBar")).to_be_hidden()
            frame(page, "activity", version=1, kind="status", id="r2/status", status="working")
            assert page.evaluate("App.runRegistry.visible().metadata.queue[0].afterAnswer")
            assert len(computer.notes) == len(computer.uploads) == 2
        else:
            expect(page.locator("#agentQueue .agent-queue-item")).to_contain_text("Ansicht.png")
            expect(page.locator("#agentQueue .agent-queue-state")).to_contain_text("Connect")
            assert not computer.notes and not computer.uploads
            page.locator("#agentQueue .agent-queue-remove").click()
            expect(page.locator("#attachmentBar")).to_be_visible()
            expect(page.locator("#attachmentProviderNotice")).to_have_count(0)
            page.wait_for_function("() => snapshots.at(-1).blank === 'send'")
        assert page.evaluate("window.isRunActive()")
        assert not any(re.search(r"/stop$", path) for _, path in computer.calls)
    finally:
        context.close()


def test_two_waiting_pictures_leave_room_to_steer_and_go_out_separately(browser, phase4_server):
    computer = Pictures({**device(), "note_images": True})
    context, page = open_app(browser, phase4_server, computer, PHONE, handheld=True, before=host(native_chat=True))
    try:
        page.set_default_timeout(10000)
        pick(page, OPUS)
        page.wait_for_function("() => snapshots.at(-1)?.written === 'send'")
        assert command(page, "send", text="Schau dir das an")
        page.wait_for_function("() => Boolean(window.__frame)")
        chat = page.evaluate("__asked[0].body.chat_id")
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32, status="accepted")
        frame(page, "activity", version=1, kind="status", id="r/status", status="working")
        page.wait_for_function("() => snapshots.at(-1).submit === 'stop'")
        for name in ("Eins.png", "Zwei.png", "Jetzt.png"):
            assert page.evaluate("App.attachments.freeSlots()") == 5
            assert command(page, "paste", files=[{"name": name, "data": PNG, "mime": "image/png"}])
            page.wait_for_function("() => !App.attachments.isImporting() && snapshots.at(-1).blank === 'send'")
            assert page.evaluate("App.attachments.freeSlots()") == 4
            if name == "Jetzt.png":
                assert command(page, "send", text="Nur das dritte")
            else:
                key, rows = native_menu(page, "options")
                later = next(row for row in menu_items(rows) if row.get("symbol") == "clock" and "Antwort" in row.get("title", ""))
                assert command(page, "choice", key=key, index=later["run"])
            expect(page.locator("#attachmentBar")).to_be_hidden()
            page.wait_for_function("() => snapshots.at(-1).submit === 'stop'")
        page.wait_for_function("() => App.runRegistry.visible().metadata.queue.at(-1)?.state === 'waiting'")
        note, = computer.notes
        key, = note["file_ids"]
        # It goes on after the two that wait.
        assert note["attached"][key]["name"] == "Bild 3 - Jetzt.png"
        assert note["image_text"] == "Nur das dritte"
        assert len(computer.uploads) == 1
        frame(page, "activity", version=1, kind="progress", id=f"r/note-{note['note_id']}", from_user=True,
              text=note["image_text"], note_files=[{"id": key, "name": "Bild 3 - Jetzt.png", "mime": "image/png", "size": len(computer.uploads[0])}])
        page.wait_for_function("() => pendingAttachments.length === 2")
        for index, name in enumerate(("[Bild 1] ", "[Bild 2] ")):
            body = page.evaluate("window.__asked.at(-1).body")
            done = turn(index + 1, body["question"], "Fertig", plan="claude", client_request_id=body["client_request_id"])
            computer.turns.setdefault(chat, []).append(done)
            frame(page, "final", response="Fertig", turn=done, chat_id=chat, turn_id=done["id"],
                  bookmark_meta=next(row for row in computer.chats if row["id"] == chat))
            page.evaluate("() => window.__end()")
            page.wait_for_function("n => window.__asked.length === n", arg=index + 2)
            sent = page.evaluate("window.__asked.at(-1).body")
            assert sent["question"] == name and len(sent["file_ids"]) == 1
            assert len(computer.uploads) == index + 2
            frame(page, "accepted", chat_id=chat, turn_id=f"{index + 2:032x}", status="accepted")
        assert page.evaluate("pendingAttachments.length") == 0
    finally:
        context.close()
