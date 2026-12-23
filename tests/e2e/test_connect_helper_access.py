"""A helper that works in the user's own folder (docs/connect.md "Rückfragen",
"Kopien eines Projekts"): its question stands in its window, with the same
cards and signatures as in the chat."""
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_access import COMMAND, NETWORK, Station, in_folder, start
from test_connect_frontend import DARK, DESKTOP, PHONE, _iso, _json, ask, frame, phase4_server, shot, suffix, turn  # noqa: F401
from test_connect_helpers_frontend import ONE, THREE, helper, told

TASK = "Bau die Übersicht."


class Shop(Station):
    """`hold`: what the helper at work asks."""

    def __init__(self, **more):
        done = turn(0xd1, "Passe die Regeln an.", "Die Regeln sind angepasst.", "claude", client_request_id="ask-e1")
        done["agent_settings"]["project"] = {"id": "a00000000001", "name": "website", "access": "folder"}
        super().__init__(turns={ONE: [done]}, **more)
        self.hold = {**COMMAND, "at": _iso()}

    def reach(self, route):
        path = urlsplit(route.request.url).path
        body = route.request.post_data_json if route.request.method == "POST" else {}
        if THREE in path and path.endswith("/conversation"):
            return _json(route, {"status": "success", "turns": [], "has_more": False, "next_cursor": None, "running": {
                "id": "r", "question": TASK, "client_request_id": "ask-e3", **({"hold": self.hold} if self.hold else {})}})
        if THREE in path and path.endswith("/live"):
            events = [{"type": "activity", "seq": 1, "data": {"version": 1, "id": "n/note", "kind": "progress", "text": "Ich richte die Vorschau ein."}}]
            after = int(re.search(r"after=(\d+)", route.request.url)[1])
            return _json(route, {"known": True, "done": False, "more": False, "last_seq": 1, "events": events[after:]})
        if THREE in path and path.endswith("/hold"):
            self.hold = None
        return super().reach(route)


def begin(browser, server, view, shop):
    context, page, _ = start(browser, server, view, shop)
    in_folder(page)
    ask(page, "Bau mir eine Übersicht.")
    frame(page, "accepted", chat_id=page.evaluate("() => window.__asked.at(-1).body.chat_id"), turn_id="t1", status="accepted")
    told(page, [helper(ONE, "Regeln anpassen", "claude", "done"), helper(THREE, "Übersicht bauen", "claude", waiting=bool(shop.hold))])
    rows = page.locator(".agent-progress .helper-row")
    expect(rows).to_have_count(2)
    return context, page, rows


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
@pytest.mark.parametrize("hold, press, action", [(COMMAND, ".agent-hold-continue", "continue"), (NETWORK, ".agent-hold-deny", "deny")], ids=["befehl", "netz"])
def test_a_helper_asks_in_its_window(browser, phase4_server, view, hold, press, action):
    shop = Shop()
    shop.hold = {**hold, "at": _iso()}
    context, page, rows = begin(browser, phase4_server, view, shop)
    try:
        expect(rows.nth(1)).to_contain_text("Wartet auf dich")
        rows.nth(1).click()
        window = page.get_by_role("dialog", name="Übersicht bauen")
        card = window.locator(".agent-hold-card")
        expect(card).to_be_visible()
        expect(page.locator("#agentHold .agent-hold-card")).to_have_count(0)
        window.locator(".helper-window").evaluate("node => Promise.all(node.getAnimations().map(motion => motion.finished))")
        assert window.locator(".helper-window").evaluate("node => node.scrollWidth <= node.clientWidth")
        box, whole = card.bounding_box(), window.locator(".helper-window").bounding_box()
        assert box["x"] >= whole["x"] and box["x"] + box["width"] <= whole["x"] + whole["width"] + 1
        shot(page, f"helfer-frage-{action}-{suffix(view)}")
        card.locator(press).click()
        expect(card).to_have_count(0)
        assert [(one["id"], one["action"]) for one in shop.decisions] == [(hold["id"], action)]
        said = [line for line in shop.signed if line.endswith("/hold")]
        assert [THREE in line for line in said] == ([True] if action == "continue" else [])
        expect(window.get_by_role("button", name="Helfer stoppen")).to_be_visible()
    finally:
        context.close()
