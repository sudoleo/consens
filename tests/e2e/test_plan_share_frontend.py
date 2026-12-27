"""An answer from the user's computer as a public page, in the built page
(docs/connect.md "Teilen"): what is shown before the click is what goes out."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_access import WEBSITE, Station
from test_connect_frontend import CHATS, DARK, DESKTOP, MAC, PHONE, PHONE_DARK, _json, device, leaks, open_app, phase4_server, shot, suffix, turn  # noqa: F401

LEASE = CHATS[0]["id"]
ROWS = "\n".join(f"| {name} | {price} |" for name, price in [("Laufzeit", "24 Monate"), ("Kündigung", "3 Monate"), ("Kaution", "2.400 €")])
ANSWER = f"""Der Vertrag ist **in Ordnung**, zwei Stellen fallen auf. [S1]

Ich habe `/Users/anna/Umzug 2025/mietvertrag.pdf` und src/notizen/liste.md im Ordner umzug-leipzig auf Annas-MacBook-Pro gelesen, dazu [die Vorschau](http://localhost:3000/a).

| Punkt | Steht da |
| --- | --- |
{ROWS}

```sh
cd /Users/anna/Umzug\\ 2025 && open mietvertrag.pdf
```

Zum Portal: [Anmelden](https://portal.example.com/cb#access_token=marker1zugang)"""
SOURCES = [{"id": "S1", "title": "Mieterbund: Kündigungsfristen", "url": "https://www.mieterbund.de/fristen.html"},
           {"id": "S2", "title": "Router", "url": "http://192.168.178.1/"}]


def station(answer=ANSWER, **more):
    first = turn(1, "Welche Fristen gelten?", "Drei Monate.", "claude")
    last = turn(2, "Ist mein Mietvertrag in Ordnung?", answer, "claude", sources=SOURCES, made_images=1, **more)
    last["agent_settings"]["project"] = {"id": WEBSITE, "name": "umzug-leipzig", "access": "folder"}
    last["agent_activity"] = [{"kind": "tool", "id": "a1", "name": "command", "status": "done", "command": "cat marker-befehl", "output": "marker-ausgabe"}]
    return Station({**device(name="Annas MacBook Pro"), "access": 1, "chats": 1}, chats=[dict(row) for row in CHATS], turns={LEASE: [first, last]})


class Desk:
    """The two requests of the way out, and what they carried."""

    def __init__(self, *refusals):
        self.refusals, self.sent = list(refusals), []

    def __call__(self, page):
        def prepare(route):
            self.sent.append(route.request.post_data_json)
            if self.refusals:
                return _json(route, {"detail": "This answer couldn’t be prepared for sharing. Try again."}, self.refusals.pop(0))
            return _json(route, {"result_id": "R" * 16})

        def publish(route):
            self.sent.append(route.request.post_data_json)
            return _json(route, {"status": "success", "share_id": "S" * 16, "created": True, "url": "https://www.consens.io/s/mietvertrag-" + "S" * 16})
        page.route(re.compile(r"/agent/connect/share-result$"), prepare)
        page.route(re.compile(r"/api/share$"), publish)


def opened(browser, server, view, computer):
    context, page = open_app(browser, server, computer, view)
    show(page)
    return context, page


def show(page):
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
    page.locator(f'#bookmarksContainer .bookmark[data-id="pc_{MAC}_{LEASE}"]').click()
    expect(page.locator("#agentAnswerBody table")).to_be_visible()
    page.wait_for_timeout(400)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK, (320, 568, "light")], ids=lambda view: suffix(view) + ("-klein" if view[0] == 320 else ""))
def test_the_dialog_shows_what_goes_out_and_only_that_goes(browser, phase4_server, view):  # noqa: F811
    name = suffix(view) + ("-klein" if view[0] == 320 else "")
    context, page = opened(browser, phase4_server, view, station())
    try:
        desk = Desk()
        desk(page)
        seen = leaks(page)
        page.locator("#agentAnswer .agent-share-pill").click()
        dialog = page.locator("#shareModal[open]")
        page_view = dialog.locator(".plan-share-page")
        expect(page_view.locator(".plan-share-question")).to_have_text("Ist mein Mietvertrag in Ordnung?")
        expect(page_view).to_contain_text("…/mietvertrag.pdf und …/liste.md im Ordner … auf … gelesen, dazu die Vorschau.")
        expect(page_view.locator("table")).to_be_visible()
        assert page_view.locator(".md-table-tools:visible, .code-copy:visible").count() == 0, "a preview, no place to work"
        expect(page_view.locator(".plan-share-sources a")).to_have_text(["Mieterbund: Kündigungsfristen"])
        expect(dialog).to_contain_text("Die Frage und diese Antwort gehen an consens.io und werden zu einer öffentlichen Seite.")
        expect(dialog.locator(".plan-share-notes")).to_have_text("„…“ steht, wo die Antwort einen Pfad, einen Ordner oder deinen Computer nennt. Passwörter und Zugangsschlüssel in Links sind weggelassen.")
        expect(dialog.locator(".share-picture-warning")).to_have_text("Nicht verfügbare Bilder werden nicht geteilt.")
        expect(dialog.locator(".share-picture-option")).to_have_count(0)
        expect(page_view).to_contain_text("Zum Portal: Anmelden …")
        assert page_view.locator('a[href*="portal"]').count() == 0
        shown = page_view.inner_text()
        assert not re.search(r"anna|leipzig|2025|localhost|192\.168|Router", shown, re.I)
        assert not page.evaluate("() => /[\\uE000-\\uF8FF]/.test(document.getElementById('shareModal').textContent)")
        page.wait_for_timeout(400)
        assert desk.sent == [], "nothing leaves before the click"
        button = dialog.get_by_role("button", name="Öffentlichen Link erstellen")
        box = button.bounding_box()
        assert box["y"] + box["height"] <= view[1]
        assert page.evaluate("() => { const node = document.getElementById('shareModalBody'); return node.scrollWidth <= node.clientWidth; }")
        shot(page, f"teilen-{name}")
        button.click()
        expect(dialog.locator("#shareUrlInput")).to_have_value(re.compile("/s/mietvertrag-"))
        shot(page, f"geteilt-{name}")
        body, published = desk.sent
        assert set(body) == {"question", "answer", "sources", "plan", "label", "answered_at", "pictures"}
        assert published == {"result_id": "R" * 16}
        assert not re.search(r"anna|leipzig|2025|localhost|192\.168|marker|pc_|\b" + LEASE, str({**body, "answered_at": ""}), re.I)
        assert not [path for _, path, sent in seen if "Mietvertrag in Ordnung" in sent and not path.startswith(("/connect/", "/agent/connect/share-result"))]
    finally:
        context.close()


def test_an_earlier_answer_and_the_menu_share_their_own_words(browser, phase4_server):  # noqa: F811
    context, page = opened(browser, phase4_server, DESKTOP, station())
    try:
        Desk()(page)
        question = page.locator("#shareModal[open] .plan-share-question")
        page.locator("#threadHistory .agent-share-pill").click()
        expect(question).to_have_text("Welche Fristen gelten?")
        page.keyboard.press("Escape")
        expect(question).to_have_count(0)
        page.locator(f'.bookmark[data-id="pc_{MAC}_{LEASE}"] .bookmark-menu-button').first.dispatch_event("click", {"detail": 1})
        page.locator('.bookmark-menu-item[data-action="share"]').click()
        expect(question).to_have_text("Ist mein Mietvertrag in Ordnung?")
    finally:
        context.close()


def test_a_refusal_is_said_in_the_dialog_and_can_be_tried_again(browser, phase4_server):  # noqa: F811
    context, page = opened(browser, phase4_server, DESKTOP, station())
    try:
        desk = Desk(503)
        desk(page)
        page.locator("#agentAnswer .agent-share-pill").click()
        page.locator("#shareConfirmBtn").click()
        expect(page.locator("#shareDialogError")).to_be_visible()
        expect(page.locator("#shareConfirmBtn")).to_have_text("Noch einmal versuchen")
        shot(page, "teilen-fehler")
        page.locator("#shareConfirmBtn").click()
        expect(page.locator("#shareUrlInput")).to_be_visible()
        assert len(desk.sent) == 3
    finally:
        context.close()


def test_an_answer_stays_shareable_while_the_computer_is_away(browser, phase4_server):  # noqa: F811
    computer = station()
    context, page = opened(browser, phase4_server, DESKTOP, computer)
    try:
        computer.devices[0]["online"] = False
        page.reload()
        expect(page.locator("#agentAnswerBody table")).to_be_visible()
        Desk()(page)
        page.locator("#agentAnswer .agent-share-pill").click()
        page.locator("#shareConfirmBtn").click()
        expect(page.locator("#shareUrlInput")).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (320, 568, "light")], ids=["desktop", "phone"])
def test_retry_load_and_revoke_an_older_link_without_publishing(browser, phase4_server, view):
    context, page = opened(browser, phase4_server, view, station())
    desk = Desk()
    desk(page)
    name = suffix(view)
    reads, removed = [], []
    older = "A" * 16
    private = "B" * 16

    def links(route):
        reads.append(route.request.url.split("/api/my/shares")[1])
        if len(reads) == 1:
            return _json(route, {}, 503)
        if not reads[-1]:
            return _json(route, {"shares": [{"status": "revoked"}], "has_more": True, "next_cursor": "older"})
        return _json(route, {"site_url": phase4_server, "shares": [
            {"status": "active", "share_id": older, "question": "Fahrt nach Wien", "path": f"/s/{older}"},
            {"status": "active", "share_id": private, "question": "Reisekosten", "visibility": "private", "path": f"/s/{private}"},
        ]})

    def revoke(route):
        removed.append((route.request.method, route.request.url.rsplit("/", 1)[-1]))
        return _json(route, {}, 503 if len(removed) == 1 else 200)

    page.route("**/api/my/shares*", links)
    page.route("**/api/share/*", revoke)
    try:
        page.locator("#agentAnswer .agent-share-pill").click()
        page.locator("#shareListLink").click()
        dialog = page.locator("#shareModal[open]")
        expect(dialog).to_contain_text("Deine geteilten Links konnten nicht geladen werden.")
        dialog.get_by_role("button", name="Noch einmal versuchen").click()
        expect(dialog).to_contain_text("Du kannst ältere Links laden.")
        expect(dialog.locator(".share-list-empty")).to_have_count(0)
        shot(page, f"links-weiter-{name}")
        dialog.get_by_role("button", name="Mehr laden").click()
        rows = dialog.locator(".share-list > li")
        expect(rows).to_have_count(2)
        assert reads == ["", "", "?cursor=older"]

        def ask():
            if view[0] < 700:
                rows.first.locator(".share-list-more").click()
                dialog.locator('.share-list-menu [data-action="revoke"]').click()
            else:
                rows.first.locator(".share-danger-btn").click()
            expect(page.locator("#appConfirmDialog")).to_be_visible()

        ask()
        page.keyboard.press("Escape")
        expect(page.locator("#appConfirmDialog")).to_be_hidden()
        assert removed == []
        ask()
        page.locator("#appConfirmDialog .confirm-accept").click()
        expect(page.locator("#appToasts")).to_contain_text("nicht erreichbar")
        expect(rows).to_have_count(2)
        ask()
        page.locator("#appConfirmDialog .confirm-accept").click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text("Privat · Reisekosten")
        expect(rows.first.locator(".share-list-question")).to_be_focused()
        assert removed == [("DELETE", older)] * 2
        assert desk.sent == []
    finally:
        context.close()
