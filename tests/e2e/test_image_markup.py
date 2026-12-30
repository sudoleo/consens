"""Draft markup on a small touch screen, including the bytes the agent sees."""
import base64
import io
import json

from PIL import Image
from playwright.sync_api import expect

from test_phase4_frontend import phase4_server, _real_firebase_page, _json
from test_agent_chat_frontend import _choose_mode, _snapshot
from test_agent_inline_pictures_frontend import _touch, _png
from test_agent_workspace_frontend import _routes, CHAT
from test_desktop_chat_frontend import remember_account


def test_marked_picture_survives_reload_and_only_its_flattened_bytes_are_uploaded(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    uploads, files, runs, errors = [], [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    original = _png((255, 255, 255))
    fid = "d" * 32

    def resource(route):
        if route.request.method != "POST":
            return _json(route, {"files": files})
        payload = route.request.post_data_json
        uploads.append(payload)
        files.append({"id": fid, "name": payload["name"], "mime": "image/png", "status": "ready",
                      "size": len(base64.b64decode(payload["data"])), "warnings": []})
        _json(route, {"file": files[0]})

    def agent(route):
        payload = route.request.post_data_json
        runs.append(payload)
        turn = {"id": "b" * 32, "question": payload["question"], "consensus": "Marked.",
                "execution_mode": "agent", "status": "completed", "attachments": files}
        result = {"chat_id": CHAT, "turn_id": turn["id"], "turn": turn, "response": turn["consensus"],
                  "bookmark_meta": {"id": payload["bookmark_id"], "query": payload["question"], "has_consensus": True}}
        route.fulfill(content_type="text/event-stream", body="event: final\ndata: " + json.dumps(result) + "\n\n")

    try:
        page.set_viewport_size({"width": 320, "height": 640})
        _routes(page, files)
        page.route(f"**/agent/chats/{CHAT}/files", resource)
        page.route("**/agent", agent)
        page.evaluate("() => window.__switchE2EUser('account-a')")
        remember_account(page)
        _choose_mode(page, "agent")
        page.locator("#attachFileInput").set_input_files({"name": "spot.png", "mimeType": "image/png", "buffer": original})
        preview = page.locator("#attachmentBar .attachment-chip-preview")
        preview.tap()
        dialog = page.locator("#attachmentViewerModal")
        canvas = dialog.locator("canvas")
        button = lambda name: dialog.get_by_role("button", name=name, exact=True)

        def choose(tool):
            # A touch is turned into a click by the browser alone, and on a busy
            # machine that click can stay away. Fingers belong to the picture here.
            button(tool).click()
            expect(button(tool)).to_have_attribute("aria-pressed", "true")

        choose("Arrow")
        for control in dialog.locator(".picture-markup-controls button").all():
            box = control.bounding_box()
            assert box["height"] >= 44 and box["width"] >= 44
            assert box["x"] >= 0 and box["x"] + box["width"] <= 321
        box = canvas.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        cdp = context.new_cdp_session(page)
        _touch(cdp, page, [((x - 30, y), (x - 60, y)), ((x + 30, y), (x + 60, y))])
        expect(button("Undo")).to_be_disabled()
        assert abs(canvas.bounding_box()["width"] / box["width"] - 2) < 0.05
        _touch(cdp, page, [((x - 80, y - 45), (x, y + 45))])
        expect(button("Undo")).to_be_enabled()
        before = page.evaluate("getAttachmentsPayload()[0].data")
        choose("Text")
        page.touchscreen.tap(x + 75, y - 45)
        expect(dialog.locator("input")).to_be_focused()
        page.keyboard.type("Here")
        expect(dialog.locator("input")).to_have_value("Here")
        button("Done").click()
        marked = page.evaluate("getAttachmentsPayload()[0].data")
        assert marked != before
        choose("Arrow")
        page.touchscreen.tap(x + 60, y + 40)
        button("Undo").click()
        assert page.evaluate("getAttachmentsPayload()[0].data") == marked
        _snapshot(page, "markup-zoomed-phone")
        page.locator("#attachmentViewerClose").tap()
        # Wait for the tab's actual transaction, not just its sessionStorage pointer.
        page.wait_for_function("""async data => {
          const key = JSON.parse(sessionStorage.getItem('consensio.draftFiles.v1'))?.tab;
          if (!key) return false;
          const all = await App.deviceStore.area("drafts", {most: 5, days: 7}).get(key);
          return all?.[0][1][0].data === data;
        }""", arg=marked)
        page.reload()
        preview.tap()
        expect(button("Undo")).to_be_enabled()
        _snapshot(page, "markup-reloaded-phone")
        with page.expect_download() as save:
            button("Save unmarked image").click()
        assert save.value.path().read_bytes() == original
        # The editable history survived too. Remove everything, then reapply.
        button("Undo").click()
        assert page.evaluate("getAttachmentsPayload()[0].data") == before
        button("Undo").click()
        assert base64.b64decode(page.evaluate("getAttachmentsPayload()[0].data")) == original
        # Setting a label changes the toolbar height and can shift the fitted image.
        choose("Text")
        edge = canvas.bounding_box()
        page.touchscreen.tap(edge["x"] + edge["width"] / 2, edge["y"] + 2)
        expect(dialog.locator("input")).to_be_focused()
        page.keyboard.press("Escape")
        expect(button("Text")).to_be_visible()
        choose("Arrow")
        _touch(cdp, page, [((x - 40, y - 22.5), (x, y + 22.5))])
        choose("Text")
        page.touchscreen.tap(x + 37.5, y - 22.5)
        expect(dialog.locator("input")).to_be_focused()
        page.keyboard.type("Here")
        expect(dialog.locator("input")).to_have_value("Here")
        button("Done").click()
        page.locator("#attachmentViewerClose").tap()
        expected = page.evaluate("getAttachmentsPayload()[0]")
        page.locator("#questionInput").fill("What is marked?")
        page.locator("#sendButton").tap()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Marked.")
        assert uploads == [{"name": "Image 1 - spot.png", "data": expected["data"]}]
        assert runs[0]["file_ids"] == [fid] and "attachments" not in runs[0]
        for encoded in [marked, expected["data"]]:
            image = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGB")
            assert image.size == (640, 360)
            assert image.getpixel((320, 225))[1] < 100  # arrow tip
            label = image.crop((355, 117, 435, 152))
            assert label.getchannel("G").getextrema() == (33, 255)
        assert not errors
    finally:
        context.close()
