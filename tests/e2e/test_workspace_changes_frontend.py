"""The files an answer changed in the workspace, in the built page
(docs/agent-mode.md "Geänderte Dateien"): the list of an answer over the
user's own plan, read from the server, so the workspace may sleep. Isolated
HTTP fixtures; no paid calls."""
import json

import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import _choose_mode
from test_agent_limit_notice_frontend import CHAT, _routes
from test_connect_access import DIFF, FILES
from test_connect_frontend import MAC_BROWSER, Screen, _json, _real_firebase_page, phase4_server, shot  # noqa: F401  (fixture)

SIZES = [(1440, 900), (390, 844), (320, 568)]
VIEWS = pytest.mark.parametrize("view", [(*size, look) for size in SIZES for look in ("light", "dark")], ids=lambda view: f"{view[0]}-{view[2]}")
TEXT = "The contact page has a form now, and the old picture is gone."


class Workspace:
    """What the server says of the first answer's files."""

    def __init__(self, page):
        self.asked, self.refuse, self.stays = [], None, {}
        page.route(f"**/agent/chats/{CHAT}/turns/*/changes/*", self.lines)
        page.route(f"**/agent/chats/{CHAT}/turns/*/undo", self.undo)

    def lines(self, route):
        self.asked.append(route.request.url.rsplit("/turns/", 1)[1][32:])
        return _json(route, DIFF)

    def undo(self, route):
        body = route.request.post_data_json
        self.asked.append((route.request.url.rsplit("/turns/", 1)[1][:32], body))
        if self.refuse:
            return _json(route, {"error": "x", **self.refuse[1]}, self.refuse[0])
        return _json(route, {"files": [{"path": path, "back": body["back"]} if path not in self.stays
                                       else {"path": path, "back": not body["back"], "why": self.stays[path]}
                                       for path in body.get("paths") or [file["path"] for file in FILES]]})


def opened(browser, server, view):
    context, page = _real_firebase_page(Screen(browser, server, view, "de", MAC_BROWSER), server, has_touch=view[0] < 700)
    turns, bookmark, calls = [], {}, []
    page.set_viewport_size({"width": view[0], "height": view[1]})
    _routes(page, turns, bookmark, calls)
    first = []

    def answer(route):
        if first:
            return route.fallback()
        body = route.request.post_data_json
        first.append(body)
        turn = {"id": "a" * 32, "turn_id": "a" * 32, "question": body["question"], "status": "completed", "position": 1, "mode": "Agent",
                "execution_mode": "agent", "consensus": TEXT, "differences": "", "model_answers": {}, "sources": [],
                "agent_settings": {"model_id": body["model_id"], "label": "DeepSeek V4.1 Flash"}, "completed_at": "2026-12-25T01:00:00Z",
                "agent_activity": [{"version": 1, "step_id": "completion:0", "id": "completion:0:c/tool", "kind": "tool", "name": "vm_exec",
                                    "command": "npm test", "exit_code": 0, "status": "succeeded", "started_at": "2026-12-25T00:59:00Z"}],
                "changes": {"files": [{**file, "undo": True} for file in FILES], "more": 0}}
        turns.append(turn)
        meta = {"id": body["bookmark_id"], "title": body["question"], "query": body["question"], "mode": "Agent", "has_consensus": True}
        final = {"chat_id": CHAT, "turn_id": turn["id"], "response": TEXT, "turn": turn, "bookmark_meta": meta}
        return route.fulfill(content_type="text/event-stream", body=f"event: final\ndata: {json.dumps(final)}\n\n")
    page.route("**/agent", answer)
    workspace = Workspace(page)
    page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
    dark = view[2] == "dark"
    page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
    _choose_mode(page, "agent")
    ask(page, "Rebuild the contact page")
    return context, page, workspace, page.locator(".changed-files")


def ask(page, question):
    page.locator("#questionInput").fill(question)
    page.locator("#sendButton").click()
    page.wait_for_function("question => App.runRegistry.visible()?.question === question && App.runRegistry.visible()?.status === 'succeeded'", arg=question)


def picture(page, name, view):
    page.mouse.move(2, 2)
    page.locator(".changed-files").scroll_into_view_if_needed()
    page.wait_for_timeout(1100)
    shot(page, f"{name}-{view[0]}-{view[2]}")


@VIEWS
def test_the_list_opens_and_goes_back(browser, phase4_server, view):  # noqa: F811
    context, page, workspace, box = opened(browser, phase4_server, view)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert")
        picture(page, "1-liste", view)
        rows = box.locator(".changed-files-item")
        rows.first.locator(".changed-files-file").click()
        expect(rows.first.locator(".file-diff")).to_contain_text("Schreib uns")
        assert workspace.asked == ["/changes/0"]
        picture(page, "2-zeilen", view)
        rows.first.locator(".changed-files-file").click()
        turn_all = box.locator(".changed-files-turn")
        before = [rows.nth(n).bounding_box() for n in range(3)]
        turn_all.click()
        expect(box.locator(".changed-files-kind")).to_have_text(["Zurückgenommen"] * 3)
        assert [rows.nth(n).bounding_box() for n in range(3)] == before, "nothing jumps"
        expect(box.locator(".changed-files-note")).to_have_text("Was Befehle außerhalb dieses Ordners getan haben, lässt sich nicht zurücknehmen.")
        picture(page, "3-zurueckgenommen", view)
        assert workspace.asked[1:] == [("a" * 32, {"back": True})]
        workspace.stays = {FILES[0]["path"]: "changed"}
        turn_all.click()
        expect(rows.first.locator(".changed-files-stays")).to_have_text("Sie wurde seitdem noch einmal geändert und bleibt deshalb, wie sie ist.")
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("view", [(*size, "light") for size in SIZES], ids=lambda view: f"{view[0]}")
def test_an_earlier_answer_keeps_its_list_and_says_why_nothing_goes_back(browser, phase4_server, view):  # noqa: F811
    context, page, workspace, box = opened(browser, phase4_server, view)
    try:
        # Two sends within 450 ms count as one gesture (run-registry.js claimStartAction).
        page.wait_for_timeout(500)
        ask(page, "And the footer?")
        expect(box).to_have_count(1)
        assert page.evaluate("() => Boolean(document.querySelector('#threadHistory .changed-files'))")
        turn_all, note = box.locator(".changed-files-turn"), box.locator(".changed-files-note")
        workspace.refuse = (503, {"code": "workspace_unavailable"})
        turn_all.click()
        expect(note).to_have_text("Der Arbeitsplatz ist gerade nicht erreichbar. Versuch es gleich noch einmal.")
        expect(turn_all).to_have_text("Zurücknehmen")
        picture(page, "4-nicht-erreichbar", view)
        workspace.refuse = (409, {"code": "folder_busy", "title": "Preise anpassen"})
        turn_all.click()
        expect(note).to_have_text("„Preise anpassen“ arbeitet noch in diesem Ordner. Versuch es danach noch einmal.")
        workspace.refuse = None
        turn_all.click()
        expect(turn_all).to_have_text("Wiederherstellen")
        assert workspace.asked[-1] == ("a" * 32, {"back": True})
    finally:
        context.close()
