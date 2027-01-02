"""Work on the user's real folders in the built page (docs/connect.md "An
echten Projekten arbeiten"): the level of access, questions of the program,
changed files, allowing a browser.

`Station` plays a computer whose program knows levels, as the contract
describes it. It checks every signature itself, so a request that a real one
would refuse is refused here too.
"""
import base64
import hashlib
import json
import re
import time

import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from playwright.sync_api import expect
from reading_order import read_as_seen
from test_touch_targets import HIT_AREA
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, MENU, OPUS, PHONE, SOL, provider, VIEWS, Computer, _iso, _json, ask, chat_row, device, frame, open_app, open_models,
    phase4_server, pick, settled, shot, suffix, turn, unfold)

WEBSITE, BUDGET, WEATHER = "a00000000001", "a00000000002", "a00000000003"
FOLDERS = [{"id": WEBSITE, "name": "website", "place": "Projekte"}, {"id": BUDGET, "name": "Haushaltsbuch", "place": "Dokumente"},
           {"id": WEATHER, "name": "wetter-app", "place": "Projekte"}]
LEVELS = ["own", "folder", "all"]
FILES = [{"path": "src/pages/kontakt.html", "kind": "changed", "added": 18, "removed": 3, "lines": True},
         {"path": "src/components/formular.js", "kind": "added", "added": 12, "removed": 0, "lines": True},
         {"path": "assets/alt.png", "kind": "deleted", "added": 0, "removed": 0, "lines": False}]
DIFF = {"path": FILES[0]["path"], "kind": "changed", "from": "12 12", "cut": False, "lines": [
    [" ", "<main>"], ["-", "  <h1>Kontakt</h1>"], ["+", "  <h1>Schreib uns</h1>"], ["+", "  <form id=\"kontakt\" method=\"post\">"],
    ["+", "    <input name=\"mail\" type=\"email\" required>"], [" ", "  </form>"], ["@", "40 42"], [" ", "  <footer>"],
    ["-", "    <a href=\"mailto:alt@example.org\">Mail</a>"], ["+", "    <a href=\"/impressum\">Impressum</a>"], [" ", "  </footer>"]]}
COMMAND = {"id": "b00000000001", "timeout_seconds": 43200, "kind": "access", "proof": True,
           "access": {"kind": "command", "command": "npm install --save-dev vite", "why": "Damit läuft die Vorschau der Seite.", "folder": ""}}
OUTSIDE = {**COMMAND, "id": "b00000000005", "access": {**COMMAND["access"], "command": "brew install imagemagick", "why": "", "outside": True}}
INSIDE = {**COMMAND, "id": "b00000000006", "access": {**COMMAND["access"], "command": "rm -rf *", "why": "", "folder": "src/pages"}}
NETWORK = {"id": "b00000000002", "timeout_seconds": 43200, "kind": "access", "proof": True, "access": {"kind": "network", "host": "registry.npmjs.org"}}
ITSELF = {"id": "b00000000008", "timeout_seconds": 43200, "kind": "access", "proof": True, "access": {"kind": "computer"}}
PAGE = {**NETWORK, "id": "b00000000005", "access": {"kind": "network", "host": "developer.mozilla.org", "page": True}}
LOADS = {**NETWORK, "id": "b00000000007", "access": {"kind": "network", "host": "fonts.gstatic.com", "page": True, "loads": True, "whole": True}}
PLAIN = {"id": "b00000000003", "timeout_seconds": 43200, "kind": "ask", "ask": "choice", "proof": True, "multiple": False,
         "request": "Soll das Formular auch eine Kopie an den Absender schicken?", "choices": ["Ja", "Nein", "Nur auf Wunsch"], "options": []}
ROWS = {**PLAIN, "id": "b00000000004", "request": "Welche Seiten soll ich anpassen?", "multiple": True, "choices": ["Start", "Kontakt", "Impressum"],
        "options": [{"label": "Start", "description": "Neuer Text und ein Bild"}, {"label": "Kontakt", "description": "Das Formular"},
                    {"label": "Impressum", "description": "Nur die Adresse"}]}


def code_of(key):
    digits = str(20_000_000 + int(key[:6], 16))  # the real one throws dice
    return f"{digits[:4]} {digits[4:]}"


class Station(Computer):
    """One computer whose program knows levels. `known`: "allowed", "waiting" or "" for the browser that asks."""

    def __init__(self, *devices, most="all", folders=FOLDERS, known="allowed", **more):
        super().__init__(*([{"access": 1, **item} for item in devices] or [{**device(), "access": 1, "auto": 1}]), **more)
        self.most, self.folders, self.known, self.asking, self.command = most, [dict(item) for item in folders], known, "", ""
        self.key, self.spki, self.name, self.nonces, self.signed, self.unsigned = "", "", "", set(), [], []
        self.others = [{"id": "c" * 32, "name": "Mac, Safari", "state": "allowed", "added_at": _iso(days=-20), "used_at": _iso(hours=-3)}]
        self.chosen = None
        # None: a program that knows no skills and tools of the user.
        self.tools, self.asked = None, []
        self.ahead, self.answers, self.refuse, self.decisions, self.patches, self.gone = 0, [], {}, [], [], set()
        self.switched = []
        self.full_auto = None
        self.needs_consent = False

    # What the computer keeps

    def list(self, key):
        self.key = key or self.key
        own = self.known if key else ""
        return {"most": self.most, "needs_consent": self.needs_consent, **({"access_window": self.access_window, "local": getattr(self, "local", {})} if hasattr(self, "access_window") else {}),
                **({"full_auto": self.full_auto, "auto_folder": True, "consent": 2, "access_window": getattr(self, "access_window", "ready")} if self.full_auto is not None else {}), "asking": self.asking, "now": self.now(), "folders": self.folders,
                **({"chosen": self.chosen} if self.chosen else {}), **({"tools": self.tools} if self.tools is not None else {}),
                "commands": {plan: {"own": "contained", "folder": "contained", "all": "free"} for plan in ("claude", "chatgpt")},
                "key": {"id": key or "", "state": own or "unknown", "code": code_of(key) if own == "waiting" else ""},
                "devices": ([{"id": key, "name": self.name or "Mac, Chrome", "state": own, "added_at": _iso(), "used_at": _iso()}] if own and key else [])
                + self.others}

    def now(self):
        return int(time.time() * 1000) + self.ahead

    def check(self, line, body):
        """The refusal of a request that needs a signature, or None (docs/connect.md "Unterschrift")."""
        proof = body.get("proof")
        if not proof:
            return {"status": 403, "code": "proof_required"}
        assert list(body)[-1] == "proof", "the signature is the last field"
        rest = json.dumps({name: value for name, value in body.items() if name != "proof"}, ensure_ascii=False, separators=(",", ":"))
        said = json.dumps(["consens-access-1", MAC, line, proof["key"], proof["at"], proof["nonce"], rest], ensure_ascii=False, separators=(",", ":"))
        if self.spki:
            raw = base64.urlsafe_b64decode(proof["sign"] + "==")
            assert len(raw) == 64
            assert hashlib.sha256(base64.b64decode(self.spki)).hexdigest()[:32] == proof["key"]
            try:
                serialization.load_der_public_key(base64.b64decode(self.spki)).verify(
                    encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")), said.encode(), ec.ECDSA(hashes.SHA256()))
            except InvalidSignature:
                return {"status": 403, "code": "proof_required"}
        if abs(proof["at"] - self.now()) > 600_000 or proof["nonce"] in self.nonces:
            return {"status": 403, "code": "proof_expired", "now": self.now()}
        self.nonces.add(proof["nonce"])
        self.signed.append(line)
        return None

    # The routes

    def reach(self, route):
        request = route.request
        method, path = request.method, "/" + request.url.split("/connect/d/", 1)[1].split("/", 1)[1].split("?")[0]
        online = next((item["online"] for item in self.devices if item["id"] == request.url.split("/connect/d/", 1)[1].split("/")[0]), False)
        body = json.loads(request.post_data) if request.post_data and method in ("POST", "PATCH") else {}
        line = f"{method} {path}"
        if not online or not re.search(r"^/access|/access$|/auto$|/hold$|/changes/|/notes$|/shorten$|^/chats$|/install$|^/providers/gemini/login$", path):
            return super().reach(route)
        self.calls.append((method, path))
        if line in self.refuse:
            status, answer = self.refuse[line]
            return _json(route, {"error": "x", **answer}, status)
        if path == "/access":
            found = re.search(r"key=([0-9a-f]{32})", request.url)
            return _json(route, self.list(found and found.group(1)))
        if path == "/access/ask":
            if body["what"] == "restrict":
                assert body["stop"] is True
                self.most = "own"
                return _json(route, {})
            self.asking = body["what"]
            self.asked += [body["tool"]] if "tool" in body else []
            return _json(route, {"asking": self.asking, **({"command": self.command} if self.command else {})}, 202)
        if path.endswith(("/install", "/gemini/login")):
            refused = self.check(line, body)
            if refused:
                return _json(route, {"error": "x", **refused}, refused["status"])
            _, _, plan, what = path.split("/")
            if plan == "gemini" and body.get("verify") is True:
                self.devices[0]["providers"][plan]["detail"] = "verification_required"
                return _json(route, {}, 202)
            self.devices[0]["providers"][plan] = provider(plan, "installing" if what == "install" else "signing_in")
            return _json(route, {}, 202)
        if path == "/access/devices":
            self.spki, self.name, self.known = body["spki"], body["name"], "waiting"
            refused = self.check(line, body)
            if refused:
                return _json(route, {"error": "x", **refused}, refused["status"])
            pending = {"id": body["proof"]["key"], "state": "waiting", "code": code_of(body["proof"]["key"])}
            if self.command:
                pending["command"] = self.command
            return _json(route, pending, 202)
        if path.startswith("/access/folders/"):
            self.folders = [item for item in self.folders if item["id"] != path.rsplit("/", 1)[1]]
            return _json(route, {"status": "ok"})
        if path.startswith("/access/tools/") and method == "POST":
            refused = self.check(line, body)
            if refused:
                return _json(route, {"error": "x", **refused}, refused["status"])
            for item in self.tools:
                if item["id"] == path.split("/")[3]:
                    item["logins"][body["provider"]] = "open"
            return _json(route, {"state": "opening"}, 202)
        if path.startswith("/access/tools/"):
            for item in self.tools:
                item["on"] = item["on"] and item["id"] != path.rsplit("/", 1)[1]
            return _json(route, {"status": "ok"})
        if path.startswith("/access/devices/"):
            gone = path.rsplit("/", 1)[1]
            self.others = [item for item in self.others if item["id"] != gone]
            if gone == self.key:
                self.known = ""
            return _json(route, {"status": "ok"})
        if path == "/chats":
            return super().reach(route)
        if path.endswith("/access"):
            self.patches.append(body["access"])
            return _json(route, {"project": {"id": "", "name": "", "access": body["access"], "keyed": True}})
        if path.endswith("/auto"):
            refused = self.check(line, body) if body["on"] else None
            if refused:
                return _json(route, {"error": "x", **refused}, refused["status"])
            self.switched.append((body["on"], "proof" in body))
            if path == "/access/auto":
                self.full_auto = body["on"]
                return _json(route, {"full_auto": self.full_auto})
            return _json(route, {"project": {**FOLDERS[0], "access": "folder", "keyed": True, **({"auto": True} if body["on"] else {})}})
        if path.endswith(("/hold", "/notes", "/shorten")):
            if "proof" in body:
                refused = self.check(line, body)
                if refused:
                    return _json(route, {"error": "x", **refused}, refused["status"])
            else:
                self.unsigned.append(line)
        if path.endswith("/hold"):
            self.decisions.append({name: value for name, value in body.items() if name != "proof"})
            return _json(route, {"status": "decided"})
        if path.endswith("/notes"):
            self.notes.append(body)
            return _json(route, {"status": "added", "id": body["note_id"]})
        if path.endswith("/shorten"):
            context = {"used": 9000, "window": 200_000, "shortened": True}
            return route.fulfill(status=200, content_type="text/event-stream", body=f"event: final\ndata: {json.dumps({'context': context})}\n\n")
        if int(path.rsplit("/", 1)[1]) in self.gone:
            return _json(route, {"error": "x", "code": "changes_gone"}, 404)
        return _json(route, DIFF)


def start(browser, server, view=DESKTOP, station=None, *, model=OPUS, **more):
    station = station or Station(chats=CHATS)
    context, page = open_app(browser, server, station, view, handheld=view[0] < 700, **more)
    pick(page, model)
    page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
    return context, page, station


def in_folder(page, *, auto=False):
    """The level on which the AI asks before commands and addresses, unless Full auto stays on."""
    page.evaluate("([id, folder]) => App.connectAccess.choose('folder', folder, id)", [MAC, FOLDERS[0]])
    if not auto:
        page.evaluate("() => App.connectAccess.setAuto(false)")


PLACES = "#connectPlaceMenu"


def access_menu(page):
    """Where the chat works: its own button, no level of the model menu."""
    button = page.locator("#composerAccess")
    if not button.is_visible():
        page.locator("#questionInput").click()
    button.click()
    menu = page.locator(PLACES)
    settled(menu)
    return menu


def begin(page, question="Bau die Kontaktseite um."):
    ask(page, question)
    chat = page.evaluate("() => window.__asked.at(-1).body.chat_id")
    frame(page, "accepted", chat_id=chat, turn_id="t1", status="accepted")
    return chat


def picture(page, name, view):
    page.mouse.move(2, 2)
    shot(page, f"{name}-{suffix(view)}")


@VIEWS
def test_where_a_chat_works_has_its_own_button(browser, phase4_server, view):
    context, page, _ = start(browser, phase4_server, view)
    phone = view[0] < 700
    try:
        button = page.locator("#composerAccess")
        # Before the first message a choice: at the field, on a phone in the head, for there the field belongs to the words.
        expect(page.locator(".app-mobile-header > #composerAccess" if phone else ".composer-lead > #composerAccess")).to_be_visible()
        menu = access_menu(page)
        rows = menu.locator(".place-row")
        # A phone cannot show the window for a new folder, so it offers none.
        expect(rows).to_have_count(5 if phone else 6)
        expect(menu.locator('[aria-current="true"]')).to_have_text(re.compile("Ganzer Computer"))
        expect(menu).to_contain_text("Auch andere Apps nutzen node.")
        picture(page, "1-ort", view)
        menu.locator(f'[data-key="folder:{WEBSITE}"]').click()
        expect(menu).to_have_count(0)
        expect(button).to_have_text("website")
        expect(button).to_have_attribute("aria-label", "Chat arbeitet in: website")
        picture(page, "1b-gewaehlt", view)
        # The model menu names models and reviewers only.
        open_models(page)
        settled(page.locator(MENU))
        expect(page.locator(MENU)).not_to_contain_text("website")
        page.keyboard.press("Escape")
        assert fits(page)
        # Afterwards it says where the chat is, over the chat; the field has no more to carry.
        begin(page)
        expect(page.locator(".app-mobile-header > #composerAccess" if phone else ".app-top-actions > #composerAccess")).to_be_visible()
        expect(page.locator("#input-area #composerAccess")).to_have_count(0)
        picture(page, "1c-laufend", view)
        assert fits(page)
    finally:
        context.close()


def test_each_level_of_the_menu_says_what_it_holds(browser, phase4_server):
    """A list holds choices only: "Back" stands beside it, and rows that lead on are buttons."""
    station = Station(chats=CHATS)
    context, page = open_app(browser, phase4_server, station, DESKTOP)
    menu, lists = page.locator(MENU), page.locator(MENU).get_by_role("listbox")
    strays = """n => [...n.querySelectorAll('[role="listbox"], [role="menu"]')].flatMap(list => [...list.querySelectorAll('button')]
      .filter(row => row.getAttribute('role') !== (list.getAttribute('role') === 'menu' ? 'menuitem' : 'option')).map(row => row.textContent))"""
    try:
        pick(page, OPUS)
        page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
        for level, choices in (("", 0), ("secondary", None), ("models", None)):
            open_models(page)
            settled(menu)
            if level:
                menu.locator(f'[data-picker-level="{level}"]').click()
                settled(menu)
            assert menu.evaluate(strays) == [], level or "overview"
            if choices is not None:
                expect(menu.get_by_role("option")).to_have_count(choices)
            if choices:
                expect(lists).to_have_accessible_name("Claude, über dein Abo")
            if level:
                page.keyboard.press("Escape")
            page.keyboard.press("Escape")
            expect(menu).to_be_hidden()
    finally:
        context.close()


@VIEWS
@pytest.mark.parametrize("hold, name", [(COMMAND, "2-befehl"), (NETWORK, "2b-adresse"), (PAGE, "2g-seite"), (ITSELF, "2h-computer"), (PLAIN, "2c-frage"), (ROWS, "2d-frage-mehrere")],
                         ids=["command", "network", "page", "itself", "plain", "rows"])
def test_a_question_waits_above_the_field(browser, phase4_server, view, hold, name):
    context, page, station = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        assert asked(page)[0]["project"] == {"id": WEBSITE, "access": "folder"}
        frame(page, "activity", version=1, kind="progress", id="n1/note", text="Ich schaue mir die Seite an.")
        frame(page, "activity", version=1, kind="hold", id=f"hold/hold-{hold['id']}", state="waiting", halt=hold["kind"],
              **{name: hold[name] for name in ("access", "ask", "request", "choices") if name in hold})
        given = {**hold, "at": _iso()}
        frame(page, "hold", hold=given)
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_be_visible()
        expect(page.locator(".agent-hold-step:visible")).to_be_visible()
        expect(page.locator(".agent-hold-step:visible")).not_to_contain_text("Wartet")
        picture(page, name, view)
        read_as_seen(card)
        if hold is COMMAND:
            expect(card).to_contain_text("außerhalb des Ordners")
            expect(card.locator(".agent-hold-always")).to_have_text("Nur diesen Befehl im Chat immer erlauben")
            card.locator(".agent-hold-continue").click()
        elif hold is NETWORK:
            expect(card.locator(".agent-hold-title")).to_have_text("Darf Claude mit einem Befehl auf registry.npmjs.org zugreifen?")
            card.locator(".agent-hold-deny").click()
        elif hold is PAGE:
            expect(card.locator(".agent-hold-title")).to_have_text("Darf Claude Seiten von developer.mozilla.org lesen?")
            card.get_by_role("button", name="Für diesen Chat erlauben").click()
        elif hold is ITSELF:
            expect(card.locator(".agent-hold-title")).to_have_text("Darf die KI diesen Computer selbst bedienen?")
            expect(card.locator(".agent-hold-always")).to_have_count(0)
            card.get_by_role("button", name="Erlauben", exact=True).click()
        elif hold is PLAIN:
            card.locator(".agent-ask-choice").nth(2).click()
        else:
            card.locator(".agent-ask-row").nth(2).click()
            card.locator(".agent-ask-row").nth(0).click()
            page.emulate_media(forced_colors="active")
            signs = card.locator(".agent-ask-row-check svg")
            assert [signs.nth(n).is_visible() for n in range(3)] == [True, False, True], "a contrast mode shows what is chosen"
            page.emulate_media(forced_colors="none")
            picture(page, "2e-frage-gewaehlt", view)
            card.locator(".agent-hold-continue").click()
        expect(card).to_have_count(0)
        [said] = station.decisions
        line = next(line for line in station.signed + station.unsigned if line.endswith("/hold"))
        assert said["id"] == hold["id"]
        assert (line in station.signed) == (hold is not NETWORK)
        shown = hashlib.sha256(json.dumps(given, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        assert said.get("shown") == (None if hold is NETWORK else shown)
        assert {name: said[name] for name in ("action", "choice", "choices") if name in said} == {
            "b00000000001": {"action": "continue"}, "b00000000002": {"action": "deny"}, "b00000000005": {"action": "continue"}, "b00000000008": {"action": "continue"}, "b00000000003": {"action": "choose", "choice": 2},
            "b00000000004": {"action": "choose", "choices": [0, 2]}}[hold["id"]]
    finally:
        context.close()


def test_previous_access_opens_setup_directly_from_plus(browser, phase4_server):
    station = Station(chats=CHATS)
    station.full_auto, station.needs_consent = False, True
    context, page, _ = start(browser, phase4_server, station=station)
    try:
        page.locator("#attachTrigger").click()
        setup = page.locator("#attachAutoOption")
        expect(setup).to_have_text("Full Auto einrichten")
        setup.click()
        page.wait_for_function("id => App.connectAccess.of(id).asking === 'access'", arg=MAC)
        assert not station.full_auto and not station.switched
        station.needs_consent, station.full_auto, station.asking = False, True, ""
        expect(setup).to_be_hidden(timeout=8000)
        page.wait_for_function("id => App.connectAccess.of(id).fullAuto === true", arg=MAC)
        page.locator("#attachTrigger").click()
        expect(page.locator("#attachPlaceOption")).to_be_visible()
        expect(setup).to_be_hidden()
    finally:
        context.close()


def test_folder_default_changes_only_at_the_computer(browser, phase4_server):
    station = Station(chats=CHATS, most="folder")
    station.full_auto = False
    station.access_window = "ready"
    context, page, _ = start(browser, phase4_server, station=station)
    try:
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        switch = page.get_by_role("switch", name="Full Auto", exact=True)
        expect(switch).not_to_be_checked()
        switch.click()
        expect(page.locator(".connect-access-row").filter(has_text="Zugriff ändern")).to_contain_text("Fenster")
        expect(switch).not_to_be_checked()
        assert station.asking == "access" and not station.full_auto and not station.switched
        station.asking, station.full_auto = "", True
        expect(switch).to_be_checked(timeout=8000)
        switch.click()
        page.wait_for_function("id => App.connectAccess.of(id).fullAuto === false", arg=MAC)
        assert station.switched == [(False, False)]
    finally:
        context.close()


@VIEWS
def test_the_project_chat_keeps_the_folder_button_with_whole_computer_access(browser, phase4_server, view):
    station = Station(chats=CHATS)
    station.full_auto = True
    context, page, _ = start(browser, phase4_server, view, station)
    try:
        page.evaluate("() => { App.chatProjects = {...App.chatProjects, leads: () => true}; }")
        access_menu(page)
        switch = full_auto(page)
        expect(switch).to_have_attribute("aria-checked", "true")
        expect(switch).to_contain_text("Claude kann hier Befehle")
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "false")
        page.keyboard.press("Escape")
        assert page.evaluate("id => App.connectAccess.forMessage(id)", MAC) == {"id": "", "access": "all", "auto": False}
    finally:
        context.close()


def ask_before_commands(page):
    # A folder on a fully approved computer starts with Full Auto enabled.
    access_menu(page)
    auto = full_auto(page)
    expect(auto).to_have_attribute("aria-checked", "true")
    auto.click()
    expect(auto).to_have_attribute("aria-checked", "false")
    page.keyboard.press("Escape")


def full_auto(page):
    return page.locator(f'{PLACES} [data-key="auto"]')


@VIEWS
def test_full_auto_is_a_switch_of_the_chat(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view)
    button = page.locator("#composerAccess")
    try:
        # An older computer cannot turn off its whole-computer permission mode.
        access_menu(page)
        expect(full_auto(page)).to_have_count(0)
        page.keyboard.press("Escape")
        in_folder(page, auto=True)
        access_menu(page)
        # On from the start, where the computer gave all of it.
        expect(full_auto(page)).to_have_attribute("aria-checked", "true")
        expect(full_auto(page)).to_contain_text("Daten ins Internet senden")
        full_auto(page).click()
        expect(full_auto(page)).to_have_attribute("aria-checked", "false")
        full_auto(page).click()
        expect(full_auto(page)).to_have_attribute("aria-checked", "true")
        settled(page.locator(PLACES))
        ends = "node => node.getBoundingClientRect().right"
        assert full_auto(page).locator(".place-switch").evaluate(ends) == pytest.approx(page.locator(f"{PLACES} .place-check").evaluate(ends), abs=1)
        picture(page, "3-auto-an", view)
        page.keyboard.press("Escape")
        expect(button).to_have_attribute("aria-label", "Chat arbeitet in: website")
        picture(page, "3b-auto-neu", view)
        if view[0] < 700:
            page.set_viewport_size({"width": 320, "height": 640})
            picture(page, "3d-auto-schmal", view)
            assert button.locator(".composer-access-name").evaluate("node => node.clientWidth") > 36, "the folder can still be told"
            assert fits(page)
            page.set_viewport_size({"width": view[0], "height": view[1]})
        begin(page)
        [body] = asked(page)
        assert body["project"] == {"id": WEBSITE, "access": "folder", "auto": True} and "proof" in body
        assert not station.switched, "a new chat begins with it"
        expect(button).to_have_text("website")
        picture(page, "3c-auto-laufend", view)
        assert fits(page)
        # Off at once, and nobody has to be allowed for that.
        access_menu(page)
        full_auto(page).click()
        expect(full_auto(page)).to_have_attribute("aria-checked", "false")
        page.keyboard.press("Escape")
        assert station.switched == [(False, False)]
        access_menu(page)
        full_auto(page).click()
        expect(full_auto(page)).to_have_attribute("aria-checked", "true")
        assert station.switched[1:] == [(True, True)]
    finally:
        context.close()


@VIEWS
@pytest.mark.parametrize("hold, name", [(COMMAND, "4-letzte-frage"), (LOADS, "4b-projekt-laedt")], ids=["command", "loads"])
def test_a_question_can_be_the_last_one(browser, phase4_server, view, hold, name):
    context, page, station = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        frame(page, "activity", version=1, kind="hold", id=f"hold/hold-{hold['id']}", state="waiting", halt="access", access=hold["access"])
        frame(page, "hold", hold={**hold, "auto": True, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_be_visible()
        picture(page, name, view)
        assert fits(page)
        read_as_seen(card)
        card.get_by_role("button", name="Full Auto für diesen Chat einschalten").click()
        expect(card).to_have_count(0)
        assert station.switched == [(True, True)] and not station.decisions
        expect(page.get_by_text("Daten ins Internet senden")).to_be_visible()
        picture(page, f"{name}-danach", view)
        with page.expect_response(lambda answer: answer.url.endswith("/auto")):
            page.get_by_role("button", name="Rückgängig").click()
        assert station.switched[1:] == [(False, False)]
    finally:
        context.close()


def test_a_project_loads_from_the_web_after_one_yes(browser, phase4_server):
    context, page, station = start(browser, phase4_server)
    try:
        in_folder(page)
        begin(page)
        frame(page, "hold", hold={**LOADS, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator(".agent-hold-title")).to_have_text("Darf das Projekt etwas aus dem Web laden, zuerst von fonts.gstatic.com?")
        read_as_seen(card)
        card.get_by_role("button", name="Für diesen Chat erlauben").click()
        expect(card).to_have_count(0)
        assert [said["action"] for said in station.decisions] == ["always"]
    finally:
        context.close()


@pytest.mark.parametrize("up", [0, 40], ids=["at-the-end", "just-above"])
@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_the_text_stays_where_it_is_when_an_answered_card_goes(browser, phase4_server, view, up):
    context, page, station = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        frame(page, "delta", text="\n\n".join(f"Absatz {n}: " + "Ich lese den Text dazu genau durch. " * 6 for n in range(16)))
        last = page.locator("#agentAnswerBody p").last
        expect(last).to_contain_text("Absatz 15")
        frame(page, "hold", hold={**ITSELF, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_be_visible()
        end = "() => document.scrollingElement.scrollHeight - innerHeight - scrollY"
        page.wait_for_function(f"() => ({end})() <= 1")
        page.wait_for_timeout(500)
        # The last pixels of the way there are no move of the card.
        page.wait_for_function(f"() => ({end})() < .5")
        if up:
            page.evaluate("up => scrollBy(0, -up)", up)
        read_as_seen(card)
        page.evaluate("""() => {
          const text = [...document.querySelectorAll('#agentAnswerBody p')].at(-1);
          window.__tops = [];
          const look = () => { window.__tops.push(Math.round(text.getBoundingClientRect().top)); window.__look = requestAnimationFrame(look); };
          look();
        }""")
        card.locator(".agent-hold-continue").evaluate("button => button.click()")
        expect(card).to_have_count(0)
        page.wait_for_timeout(400)
        tops = page.evaluate("() => { cancelAnimationFrame(window.__look); return window.__tops; }")
        assert max(tops) - min(tops) <= 1, "nothing moves with the card"
        # Its place is no gap that stays: the next words fill it.
        frame(page, "delta", text="\n\n" + "\n\n".join("Ich öffne jetzt das Programm. " * 12 for _ in range(5)))
        page.wait_for_function("""() => {
          const words = [...document.querySelectorAll('#agentAnswerBody p')].at(-1).getBoundingClientRect(), field = document.querySelector('.input-section').getBoundingClientRect();
          return document.querySelectorAll('#agentAnswerBody p').length > 20 && (words.bottom > field.top || field.top - words.bottom < 160);
        }""")
    finally:
        context.close()


@VIEWS
def test_a_card_takes_no_answer_before_anyone_can_have_read_it(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        card = page.locator("#agentHold .agent-hold-card")
        frame(page, "hold", hold={**COMMAND, "at": _iso()})
        yes = card.locator(".agent-hold-continue")
        yes.click(trial=True)
        yes.focus()
        page.mouse.move(2, 2)
        page.wait_for_timeout(300)
        # The next question comes, and the click and the Enter that were on their way fall on it.
        seen = page.evaluate("""async hold => {
          const look = () => { const style = getComputedStyle(document.querySelector('#agentHold .agent-hold-continue')); return [style.opacity, style.color, style.backgroundColor]; };
          const before = look();
          const next = new Promise(resolve => new MutationObserver(resolve).observe(document.querySelector('#agentHold'), { childList: true }));
          window.__frame('hold', { hold });
          await next;
          const button = document.querySelector('#agentHold .agent-hold-continue');
          button.click();
          return { same: JSON.stringify(look()) === JSON.stringify(before), waits: button.getAttribute('aria-disabled'),
            focus: document.activeElement === document.querySelector('#agentHold .agent-hold-card') };
        }""", {**PAGE, "at": _iso()})
        page.keyboard.press("Enter")
        assert seen == {"same": True, "waits": "true", "focus": True}
        page.wait_for_timeout(700)
        assert not station.decisions
        page.keyboard.press("Tab")
        assert page.evaluate("() => document.activeElement.closest('.agent-hold-actions') !== null")
        yes.click()
        expect(card).to_have_count(0)
        assert [said["id"] for said in station.decisions] == [PAGE["id"]]
        # A button that waits for a choice keeps waiting.
        frame(page, "hold", hold={**ROWS, "at": _iso()})
        page.wait_for_timeout(700)
        expect(yes).to_have_attribute("aria-disabled", "true")
    finally:
        context.close()


def changed(files=FILES, **more):
    return {"files": files, "more": 0, **more}


def saved(view, browser, server, changes, access="folder", **more):
    """A chat that has worked in the user's files, now on `access`."""
    project = {"id": "", "name": "", "access": access, "keyed": True} if access == "own" else {"id": WEBSITE, "name": "website", "access": access, "keyed": True}
    row = chat_row(1, "Kontaktseite umbauen", provider="claude", project=project)
    answer = turn(1, "Bau die Kontaktseite um.", "Die Kontaktseite hat jetzt ein Formular. Das alte Bild habe ich entfernt.", "claude", changes=changes)
    answer["agent_settings"]["project"] = {"id": WEBSITE, "name": "website", "access": "all" if access == "all" else "folder", "keyed": True}
    station = Station(chats=[row], turns={row["id"]: [answer]}, **more)
    context, page, _ = start(browser, server, view, station)
    return context, page, station, row


def open_saved(page, shows=".changed-files"):
    row = page.locator(".sidebar .bookmark", has_text="Kontaktseite")
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
    row.click()
    page.wait_for_selector(shows)


@VIEWS
def test_what_others_changed_meanwhile_stands_apart(browser, phase4_server, view):
    """A pull beside the answer is not its work: it counts with nothing and cannot be taken back here."""
    others = [{"path": f"src/pulled-{i}.js", "kind": "changed", "added": 3, "removed": 1, "lines": True, "other": True} for i in range(35)]
    context, page, _, _ = saved(view, browser, phase4_server, changed([{"path": "entwurf.svg", "kind": "added", "added": 12, "removed": 0, "lines": True, "undo": True}, *others]))
    try:
        open_saved(page)
        box = page.locator(".changed-files:not(.is-beside)")
        beside = box.locator(".is-beside")
        title = beside.locator(".changed-files-title")
        fold = beside.locator("[data-focus=fold]")
        expect(title).to_have_text("35 weitere Dateien haben sich währenddessen im Ordner geändert")
        expect(box.locator(".changed-files-turn")).to_have_count(1)
        assert title.evaluate("el => el.scrollWidth <= el.clientWidth")
        assert fold.evaluate("el => el.scrollWidth <= el.clientWidth")
        picture(page, "13-daneben", view)
        fold.click()
        expect(beside.locator(".changed-files-item:visible")).to_have_count(12)
        expect(beside.locator(".changed-files-turn")).to_have_count(0)
        picture(page, "13b-daneben-offen", view)
        assert fits(page)
    finally:
        context.close()


@VIEWS
def test_two_new_pictures_have_a_specific_summary(browser, phase4_server, view):
    files = [{"path": f"bilder/{name}.jpg", "kind": "added", "added": 0, "removed": 0,
              "lines": False, "undo": True} for name in ("garten", "fassade")]
    context, page, _, _ = saved(view, browser, phase4_server, changed(files))
    try:
        open_saved(page)
        box = page.locator(".changed-files")
        expect(box.locator(".changed-files-title")).to_have_text("2 neue Dateien")
        unfold(box)
        expect(box.locator(".changed-files-kind")).to_have_text(["Neu", "Neu"])
        picture(page, "zwei-neue-bilder", view)
    finally:
        context.close()


@VIEWS
def test_the_changed_files_open(browser, phase4_server, view):
    context, page, station, _ = saved(view, browser, phase4_server, changed())
    try:
        open_saved(page)
        box = page.locator(".changed-files")
        expect(box.locator(".changed-files-title")).to_have_text("3 Dateien geändert")
        expect(box.locator(".changed-files-item:visible")).to_have_count(0)
        picture(page, "3-dateien", view)
        unfold(box)
        assert not any("/changes/" in path for _, path in station.calls)
        box.locator("button.changed-files-file").first.click()
        expect(box.locator(".file-diff")).to_be_visible()
        assert box.locator(".file-diff-number").all_inner_texts() == ["12", "", "13", "14", "15", "16", "42", "", "43", "44"]
        picture(page, "3b-datei-offen", view)
        expect(box.locator("button:not(.changed-files-file, .file-diff-number, .file-fold)")).to_have_count(0)
    finally:
        context.close()


@VIEWS
def test_a_file_without_a_view_is_only_its_name(browser, phase4_server, view):
    files = [FILES[0], {"path": "medien/film.mov", "kind": "changed", "added": 0, "removed": 0, "lines": False}, FILES[1],
             {"path": "bauen.sh", "kind": "changed", "added": 0, "removed": 0, "lines": False, "rights": ["644", "755"]}]
    context, page, station, _ = saved(view, browser, phase4_server, changed(files))
    station.gone = {2}
    try:
        open_saved(page)
        box = page.locator(".changed-files")
        unfold(box)
        rows = box.locator(".changed-files-item")
        expect(rows.nth(1).get_by_role("button")).to_have_count(0)
        expect(rows.nth(3)).to_contain_text("Jetzt ausführbar")
        before = rows.nth(2).bounding_box()
        rows.nth(2).get_by_role("button").click()
        expect(rows.nth(2).get_by_role("button")).to_have_count(0)
        assert rows.nth(2).bounding_box() == before
        expect(box.locator(".changed-files-words")).to_have_count(0)
        picture(page, "3c-ohne-ansicht", view)
    finally:
        context.close()


@VIEWS
def test_new_files_the_answer_shows_are_not_listed_again(browser, phase4_server, view):
    names = ["angebot.csv", "kontakte.csv"]
    files = [{"path": f"export/{name}", "kind": "added", "added": 4, "removed": 0, "lines": True} for name in names]
    context, page, station, row = saved(view, browser, phase4_server, changed(files))
    answer = station.turns[row["id"]][0]
    answer["agent_activity"] = [{"id": f"share:{n}", "kind": "tool", "status": "succeeded", "name": "vm_share_file", "path": name} for n, name in enumerate(names)]
    page.route(f"**/connect/d/{MAC}/files/{row['id']}", lambda route: _json(route, {"files": [
        {"id": char * 32, "name": name, "kind": "vm_file", "mime": "text/csv", "status": "ready", "turn_id": answer["id"], "size": 64} for char, name in zip("ab", names)]}))
    try:
        open_saved(page, "#agentAnswer .agent-file-row")
        expect(page.locator("#agentAnswer .agent-file-row")).to_have_count(2)
        expect(page.locator(".changed-files")).to_have_count(0)
        picture(page, "3d-neue-dateien", view)
    finally:
        context.close()


@VIEWS
def test_a_new_browser_is_allowed_at_the_computer(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view, Station(chats=CHATS, known=""))
    try:
        if view[0] < 700:
            page.locator("#questionInput").click()
        page.locator("#questionInput").fill("Räum meinen Schreibtisch auf.")
        notice = page.get_by_role("button", name="Erlauben", exact=True)
        expect(notice).to_be_visible()
        picture(page, "4a-hinweis", view)
        notice.click()
        dialog = page.locator("#approveDialog")
        expect(dialog.locator(".approve-code")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        assert dialog.locator(".approve-code").inner_text() == code_of(station.key)
        expect(dialog.locator(".approve-steps")).to_be_hidden()
        picture(page, "4-geraet", view)
        station.known = "allowed"
        expect(dialog).to_be_hidden(timeout=6000)
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__asked)")
        body = page.evaluate("() => window.__asked[0].body")
        assert body["project"] == {"id": "", "access": "all"}
        assert station.check("POST /agent", body) is None
    finally:
        context.close()


@pytest.mark.parametrize("view, platform, language", [
    (DESKTOP, "mac", "en"), (PHONE, "mac", "de"), ((320, 568, "dark"), "windows", "de"), (DARK, "linux", "de"),
])
def test_terminal_approval(browser, phase4_server, view, platform, language):
    pc = device(platform=platform, name="Mac mini von Max" if platform == "mac" else "Studio")
    station = Station({**pc, "access": 2}, chats=CHATS, known="")
    station.command = "consens-connect asks"
    station.others.append({**station.others[0], "id": "d" * 32, "name": "iPhone, consens", "state": "waiting"})
    context, page, _ = start(browser, phase4_server, view, station, language=language,
                             before="Object.defineProperty(navigator, 'clipboard', {value: {writeText: async line => window.copied = line}})")
    try:
        page.evaluate("id => { App.connectApprove.open(id); }", MAC)
        dialog = page.locator("#approveDialog")
        steps = dialog.locator(".approve-steps")
        expect(steps).to_be_visible()
        expect(steps).to_contain_text("PowerShell" if platform == "windows" else "Terminal")
        expect(steps.locator(".approve-browser")).to_have_text(station.name)
        expect(steps.locator(".approve-code")).to_have_text(code_of(station.key))
        expect(steps.locator(".approve-skip")).to_contain_text("Several devices" if language == "en" else "Mehrere Geräte")
        command = r'& "$HOME\.consens\bin\consens-connect.cmd" asks' if platform == "windows" else "~/.consens/bin/consens-connect asks"
        expect(steps.locator("code")).to_have_text(command)
        assert steps.evaluate("el => el.scrollWidth <= el.clientWidth")
        close = dialog.locator(".connect-close")
        expect(close).to_be_focused()
        expect(close).to_have_css("outline-style", "none")
        picture(page, "4-terminal-" + platform, view)
        copy = steps.get_by_role("button", name="Copy the command" if language == "en" else "Befehl kopieren")
        page.keyboard.press("Tab")
        expect(copy).to_be_focused()
        expect(copy).to_have_css("outline-style", "solid")
        copy.tap() if view[0] < 700 else copy.click()
        expect(copy).to_have_css("outline-style", "none")
        assert page.evaluate("window.copied") == command
        station.known = "allowed"
        expect(dialog).to_be_hidden(timeout=6000)
    finally:
        context.close()


@VIEWS
def test_a_browser_is_asked_early_and_once_so_that_nobody_is_stuck_away_from_home(browser, phase4_server, view):
    station = Station({**device(), "access": 2}, chats=CHATS, known="", most="")
    context, page, station = start(browser, phase4_server, view, station)
    try:
        hint = page.locator("#agentComposerNotice")
        expect(hint).to_contain_text("Vom Handy aus Schritte freigeben:" if view[0] < 700 else "Von hier aus Schritte freigeben:")
        assert fits(page)
        words, press = hint.locator("#agentComposerMessage").bounding_box(), hint.get_by_role("button").bounding_box()
        assert press["y"] < words["y"] + words["height"], "one line, also on a phone"
        picture(page, "4c-frueh", view)
        hint.get_by_role("button", name="Dieses Gerät erlauben").click()
        dialog = page.locator("#approveDialog")
        expect(dialog.locator(".approve-code")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        expect(dialog.locator(".approve-note")).to_contain_text("Die Anfrage wartet eine Woche.")
        expect(dialog.locator(".approve-instead")).to_be_hidden()
        picture(page, "4d-frueh-geraet", view)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        # Put off for now: the way back to the same code stays until it is answered there.
        expect(hint).to_contain_text("Erlaube dieses Gerät einmal auf MacBook Pro.")
        assert fits(page)
        picture(page, "4e-spaeter", view)
        hint.get_by_role("button", name="Code zeigen").click()
        expect(dialog.locator(".approve-code")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        page.keyboard.press("Escape")
        # Nothing stood in the way of the message itself.
        page.locator("#questionInput").fill("Hallo")
        expect(page.locator("#sendButton")).to_be_enabled()
        # Allowed there meanwhile, it goes by itself.
        station.known = "allowed"
        expect(hint).to_be_hidden(timeout=15000)
    finally:
        context.close()


SMALL = (320, 640, "light")
NARROW = pytest.mark.parametrize("view", [DESKTOP, SMALL], ids=["desktop", "320"])


@pytest.mark.parametrize("width", [320, 390])
def test_the_way_to_allow_a_phone_follows_the_last_word(browser, phase4_server, width):
    context, page, _ = start(browser, phase4_server, (width, 568, "light"), Station(chats=CHATS, known=""))
    try:
        page.locator("#questionInput").click()
        page.locator("#questionInput").fill("Räum meinen Schreibtisch auf.")
        allow = page.get_by_role("button", name="Erlauben", exact=True)
        expect(allow).to_be_visible()
        picture(page, "4a-hinweis-schmal", (width, 568, "light"))
        words, link, reach = page.evaluate("""() => {
            const range = document.createRange(), text = document.getElementById('agentComposerMessage').firstChild;
            range.setStart(text, text.length - 4); range.setEnd(text, text.length);
            const button = document.getElementById('agentComposerAction'), box = button.getBoundingClientRect(), last = range.getBoundingClientRect();
            const hit = y => document.elementFromPoint(box.left + box.width / 2, y) === button;
            const middle = (box.top + box.bottom) / 2;
            return [[last.top, last.bottom, last.right], [box.top, box.bottom, box.left], hit(middle - 20) && hit(middle + 8)];
        }""")
        assert abs((words[0] + words[1]) - (link[0] + link[1])) <= 6 and 0 < link[2] - words[2] <= 12, (words, link)
        assert reach
    finally:
        context.close()


def fits(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")


def asked(page):
    return page.evaluate("() => (window.__asked || []).map(({ body }) => body)")


def test_a_program_without_levels_changes_nothing(browser, phase4_server):
    computer = Computer(device(), chats=CHATS)
    context, page = open_app(browser, phase4_server, computer)
    try:
        pick(page, OPUS)
        open_models(page)
        expect(page.locator(MENU)).to_be_visible()
        page.keyboard.press("Escape")
        begin(page)
        [body] = asked(page)
        assert "project" not in body and "proof" not in body
        expect(page.locator("#composerAccess")).to_have_count(0)
        assert not [path for _method, path in computer.calls if "/access" in path]
    finally:
        context.close()


def test_the_place_by_keyboard(browser, phase4_server):
    context, page, _ = start(browser, phase4_server)
    try:
        chip = page.locator("#composerAccess")
        expect(chip).to_have_attribute("aria-label", "Chat arbeitet in: Ganzer Computer")
        chip.focus()
        page.keyboard.press("Enter")
        menu = page.locator(PLACES)
        settled(menu)
        focused = "() => document.activeElement.dataset.key"
        for _ in range(8):
            if page.evaluate(focused) == "own":
                break
            page.keyboard.press("ArrowDown")
        assert page.evaluate(focused) == "own"
        page.keyboard.press("Escape")
        expect(menu).to_have_count(0)
        expect(chip).to_be_focused()
        page.keyboard.press("Enter")
        menu.locator('[data-key="own"]').focus()
        page.keyboard.press("Enter")
        expect(menu).to_have_count(0)
        expect(chip).to_be_focused()
        expect(chip).to_have_text("Ordner wählen")
        begin(page)
        assert asked(page)[0]["project"] == {"id": "", "access": "own"}
        expect(chip).to_have_text("Neuer Ordner")
    finally:
        context.close()


@NARROW
def test_more_is_given_at_the_computer_alone(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view, Station(chats=CHATS, most="own"))
    try:
        expect(page.locator("#composerAccess")).to_have_text("Ordner wählen")
        menu = access_menu(page)
        menu.locator('[data-key="all"]').click()
        expect(menu.locator('[data-key="all"] + .place-todo')).to_contain_text("Bestätige es auf MacBook Pro.")
        assert fits(page)
        shot(page, f"5-warten-{view[0]}")
        station.most, station.asking = "all", ""
        expect(menu.locator('[data-key="all"]')).to_have_attribute("aria-current", "true", timeout=6000)
        station.refuse["POST /access/ask"] = (409, {"code": "declined"})
        if view is DESKTOP:
            menu.locator('[data-key="choose"]').click()
            expect(menu.locator('[data-key="choose"] + .place-todo')).to_contain_text("Das wurde auf MacBook Pro abgelehnt.")
            station.refuse.clear()
            menu.locator('[data-key="choose"]').click()
            expect(menu.locator('[data-key="choose"] + .place-todo')).to_contain_text("Das Fenster ist auf MacBook Pro offen.")
            station.folders.insert(0, {"id": "a00000000009", "name": "steuer", "place": "Dokumente"})
            station.asking = ""
            expect(page.locator("#composerAccess")).to_contain_text("steuer", timeout=6000)
            # The same folder again: only `chosen` tells it from a closed window.
            page.keyboard.press("Escape")
            for chosen, now in (({"id": WEBSITE, "at": 1}, "website"), (None, "Ordner wählen")):
                if chosen is None:
                    access_menu(page).locator('[data-key="own"]').click()
                page.evaluate("id => App.connectAccess.askThere(id, 'folder')", MAC)
                page.wait_for_function("id => App.connectAccess.of(id).asking === 'folder'", arg=MAC)
                station.chosen, station.asking = chosen or station.chosen, ""
                page.wait_for_function("id => App.connectAccess.of(id).asking === ''", arg=MAC)
                expect(page.locator("#composerAccess")).to_have_text(now)
    finally:
        context.close()


@pytest.mark.parametrize("access", ["folder", "own"])
def test_an_unknown_phone_writes_into_a_project_chat_only_once_allowed(browser, phase4_server, access):
    """`own`: turned down since. What was said before still wants a signature after it."""
    context, page, station, row = saved(PHONE, browser, phase4_server, changed(), access=access, known="")
    try:
        open_saved(page)
        expect(page.locator("#agentAnswerBody")).to_contain_text("Die Kontaktseite hat jetzt ein Formular.")
        field = page.locator("#questionInput")
        field.click()
        field.fill("Mach das Formular kürzer.")
        expect(page.locator("#sendButton")).to_be_disabled()
        page.get_by_role("button", name="Erlauben", exact=True).click()
        dialog = page.locator("#approveDialog")
        expect(dialog.locator(".approve-code")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        expect(dialog.locator(".approve-instead")).to_have_text("Ohne Erlaubnis in einem neuen Chat weitermachen")
        shot(page, f"4c-projekt-chat-{access}")
        station.known = "allowed"
        expect(dialog).to_be_hidden(timeout=6000)
        assert field.input_value() == "Mach das Formular kürzer." and not asked(page)
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__asked)")
        [body] = asked(page)
        assert body["chat_id"] == row["id"] and body["project"] == {"id": WEBSITE if access == "folder" else "", "access": access}
        assert station.check("POST /agent", body) is None
    finally:
        context.close()


def test_without_the_approval_the_words_go_to_a_new_chat(browser, phase4_server):
    context, page, _, row = saved(PHONE, browser, phase4_server, changed(), known="")
    try:
        open_saved(page)
        field = page.locator("#questionInput")
        field.click()
        field.fill("Mach das Formular kürzer.")
        page.get_by_role("button", name="Erlauben", exact=True).click()
        page.get_by_role("button", name="Ohne Erlaubnis in einem neuen Chat weitermachen").click()
        expect(page.locator("#approveDialog")).to_be_hidden()
        expect(page.locator(".changed-files")).to_have_count(0)
        assert field.input_value() == "Mach das Formular kürzer."
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__asked)")
        [body] = asked(page)
        assert body["chat_id"] != row["id"] and body["project"] == {"id": "", "access": "own"} and "proof" not in body
    finally:
        context.close()


def test_a_chat_goes_down_at_once_and_stays_in_its_folder(browser, phase4_server):
    context, page, station, row = saved(DESKTOP, browser, phase4_server, changed(), access="all")
    try:
        open_saved(page)
        expect(page.locator("#composerAccess")).to_contain_text("Ganzer Computer")
        access_menu(page).locator('[data-key="own"]').click()
        expect(page.locator("#composerAccess")).to_have_text("Neuer Ordner")
        assert station.patches == ["own"] and not station.signed
        # Another folder begins a new chat with it.
        menu = access_menu(page)
        expect(menu).to_contain_text("Ein anderer Ordner beginnt einen neuen Chat.")
        menu.locator(f'[data-key="folder:{BUDGET}"]').click()
        expect(page.locator("#composerAccess")).to_contain_text("Haushaltsbuch")
        begin(page, "Trag den Einkauf ein.")
        [body] = asked(page)
        assert body["chat_id"] != row["id"] and body["project"] == {"id": BUDGET, "access": "folder", "auto": True}
        station.spki = page.evaluate("() => App.connectKey.of(App.connect.user()).then(key => key.spki)")
        assert station.check("POST /agent", body) is None
    finally:
        context.close()


def test_a_message_the_computer_does_not_take(browser, phase4_server):
    context, page, _ = start(browser, phase4_server)
    try:
        page.evaluate("refusal => { window.__refuse = refusal; }", {"status": 409, "code": "folder_gone", "error": "x"})
        field = page.locator("#questionInput")
        field.fill("Räum auf.")
        page.locator("#sendButton").click()
        panel = page.locator(".plan-card:visible")
        expect(panel).to_contain_text("Den Ordner gibt es nicht mehr")
        expect(page.locator("#composerAccess")).to_contain_text("Ganzer Computer")
        shot(page, "6-ordner-weg")
        panel.get_by_role("button", name="Ordner wählen").click()
        expect(page.locator(f'{PLACES} [data-key="folder:{BUDGET}"]')).to_be_visible()
    finally:
        context.close()


def test_a_wrong_clock_is_put_right_once(browser, phase4_server):
    station = Station(chats=CHATS)
    station.ahead = 40 * 60 * 1000
    context, page, _ = start(browser, phase4_server, station=station)
    try:
        in_folder(page)
        begin(page)
        frame(page, "hold", hold={**COMMAND, "at": _iso(minutes=40)})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_be_visible()
        card.locator(".agent-hold-always").click()
        expect(card).to_have_count(0)
        assert [said["action"] for said in station.decisions] == ["always"]
        assert [path for _method, path in station.calls if path.endswith("/hold")].__len__() == 2
        # A computer that stays apart says what to do.
        station.refuse[next(line for line in station.signed if line.endswith("/hold"))] = (403, {"code": "proof_expired", "now": station.now()})
        frame(page, "hold", hold={**NETWORK, "at": _iso(minutes=40)})
        card.locator(".agent-hold-continue").click()
        expect(card).to_contain_text("Stell die Uhrzeit")
        expect(card.locator(".agent-hold-deny")).to_be_enabled()
    finally:
        context.close()


@NARROW
def test_what_does_not_match_at_the_computer_says_what_to_do(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        station.refuse[f"POST /agent/chats/{asked(page)[0]['chat_id']}/requests/{asked(page)[0]['client_request_id']}/hold"] = (409, {"code": "hold_changed"})
        frame(page, "hold", hold={**COMMAND, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        card.locator(".agent-hold-continue").click()
        expect(card).to_contain_text("MacBook Pro fragt etwas anderes, als hier steht.")
        expect(card.locator(".agent-hold-deny")).to_be_enabled()
        assert not station.decisions and fits(page)
        shot(page, f"8-frage-anders-{view[0]}")
    finally:
        context.close()
    context, page, _ = start(browser, phase4_server, view)
    try:
        page.evaluate("refusal => { window.__refuse = refusal; }", {"status": 409, "code": "file_changed", "error": "x"})
        page.locator("#questionInput").fill("Fass die Datei zusammen.")
        page.locator("#sendButton").click()
        expect(page.locator(".plan-card:visible")).to_contain_text("Ein Anhang kam verändert anHäng ihn noch einmal an und schick deine Nachricht erneut.")
        assert fits(page)
        shot(page, f"8-anhang-anders-{view[0]}")
    finally:
        context.close()


@NARROW
def test_a_question_outlives_a_sleeping_computer(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        long = "find . -name '*.tmp' -print0 | xargs -0 rm --\u202e\u200b " + "/sehr/langer/pfad" * 30
        frame(page, "hold", hold={**COMMAND, "at": _iso(), "access": {**COMMAND["access"], "command": long, "why": "<img src=x onerror=alert(1)>"}})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator(".agent-hold-evidence-text")).to_contain_text(r"--\u{202e}\u{200b} /sehr")
        expect(card.locator(".agent-ask-request")).to_have_text("<img src=x onerror=alert(1)>")
        expect(card.locator(".agent-hold-continue")).to_be_in_viewport()
        assert fits(page)
        shot(page, f"7-langer-befehl-{view[0]}")
        station.devices[0]["online"] = False
        card.locator(".agent-hold-continue").click()
        expect(card).to_contain_text("MacBook Pro ist nicht erreichbar. Deine Antwort ist nicht angekommen.")
        assert not station.decisions
        station.devices[0]["online"] = True
        # Decided at the computer meanwhile: the card goes without a word.
        station.refuse[f"POST /agent/chats/{asked(page)[0]['chat_id']}/requests/{asked(page)[0]['client_request_id']}/hold"] = (409, {"code": "hold_over"})
        card.locator(".agent-hold-continue").click()
        expect(card).to_have_count(0)
    finally:
        context.close()


def test_two_windows_have_one_question(browser, phase4_server):
    row = chat_row(1, "Kontaktseite umbauen", provider="claude", project={"id": WEBSITE, "name": "website", "access": "folder"})
    station = Station(chats=[row])
    running = {**turn(1, "Bau die Kontaktseite um.", "", "claude"), "status": "pending", "completed_at": None, "hold": {**COMMAND, "at": _iso()}}
    base = station.reach

    def reach(route):
        path = route.request.url.split("?")[0]
        if path.endswith("/conversation"):
            return _json(route, {"status": "success", "chat_id": row["id"], "turns": [], "has_more": False, "next_cursor": None, "running": running})
        if path.endswith("/live"):
            return _json(route, {"known": True, "done": False, "events": [], "last_seq": 0, "more": False})
        return base(route)

    station.reach = reach
    context, page, _ = start(browser, phase4_server, station=station)
    try:
        page.evaluate("() => { window.__refuse = { status: 200, recovery_state: 'running' }; }")
        page.locator(".sidebar .bookmark", has_text="Kontaktseite").click()
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_contain_text("Darf Claude diesen Befehl ausführen?")
        card.locator(".agent-hold-deny").click()
        expect(card).to_have_count(0)
        assert station.decisions[0]["action"] == "deny" and not [line for line in station.signed if line.endswith("/hold")]
    finally:
        context.close()


@NARROW
def test_two_hundred_files_and_long_paths(browser, phase4_server, view):
    files = [{"path": f"{'ein-sehr-langer-ordnername/' * 6}{'datei' * 20}-{number}.js", "kind": "changed", "added": number * 1000, "removed": 3, "lines": True}
             for number in range(200)]
    context, page, _, _ = saved(view, browser, phase4_server, changed(files, more=41))
    try:
        open_saved(page)
        box = page.locator(".changed-files")
        expect(box.locator(".changed-files-title")).to_have_text("241 Dateien geändert")
        unfold(box)
        expect(box.locator(".changed-files-item")).to_have_count(12)
        assert fits(page)
        shot(page, f"8-viele-dateien-{view[0]}")
        box.locator(".changed-files-all").click()
        expect(box.locator(".changed-files-item")).to_have_count(200)
        assert page.evaluate("() => document.activeElement.closest('.changed-files-item') === document.querySelectorAll('.changed-files-item')[12]")
        page.keyboard.press("Enter")
        expect(box.locator(".file-diff")).to_have_count(1)
        assert fits(page)
    finally:
        context.close()


@pytest.mark.parametrize("code, title", [("chat_unsigned", "Für mehr Zugriff braucht es einen neuen Chat"),
                                         ("folder_needed", "Für deine Ordner braucht es einen neuen Chat")])
def test_what_only_a_new_chat_can_have_takes_the_words_along(browser, phase4_server, code, title):
    row = chat_row(1, "Kontaktseite umbauen", provider="claude", project={"id": "", "name": "", "access": "own"})
    station = Station(chats=[row], turns={row["id"]: [turn(1, "Hallo", "Hallo zurück.", "claude")]})
    context, page, _ = start(browser, phase4_server, station=station)
    try:
        page.locator(".sidebar .bookmark", has_text="Kontaktseite").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Hallo zurück.")
        access_menu(page).locator('[data-key="all"]').click()
        page.evaluate("refusal => { window.__refuse = refusal; }", {"status": 409, "code": code, "error": "x"})
        page.locator("#questionInput").fill("Räum die Downloads auf.")
        page.locator("#sendButton").click()
        panel = page.locator(".plan-card:visible")
        expect(panel).to_contain_text(title)
        shot(page, f"6b-{code}")
        page.evaluate("() => { window.__refuse = null; window.__asked = []; }")
        panel.get_by_role("button", name="Neuen Chat starten").click()
        expect(page.locator("#questionInput")).to_have_value("Räum die Downloads auf.")
        expect(page.locator("#composerAccess")).to_contain_text("Ganzer Computer")
        menu = page.locator(f'{PLACES} [data-key="own"]')
        if code == "folder_needed":
            expect(menu).to_be_visible()
            page.keyboard.press("Escape")
        else:
            expect(menu).to_have_count(0)
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__asked.length > 0")
        [body] = asked(page)
        assert body["chat_id"] != row["id"] and body["project"] == {"id": "", "access": "all"} and body["question"] == "Räum die Downloads auf."
    finally:
        context.close()


@VIEWS
def test_a_command_says_where_it_runs(browser, phase4_server, view):
    context, page, _ = start(browser, phase4_server, view)
    try:
        in_folder(page)
        begin(page)
        card = page.locator("#agentHold .agent-hold-card")
        for hold, name in ((INSIDE, ""), (OUTSIDE, "2f-befehl-ausserhalb")):
            step = {"version": 1, "kind": "hold", "id": f"hold/hold-{hold['id']}", "halt": "access", "access": hold["access"]}
            frame(page, "activity", **step, state="waiting")
            frame(page, "hold", hold={**hold, "at": _iso()})
            expect(card).to_contain_text(hold["access"]["command"])
            if hold is INSIDE:
                expect(card.locator(".agent-hold-where")).to_have_text("Im Ordner src/pages")
            else:
                expect(card.get_by_role("heading")).to_have_text("Darf Claude diesen Befehl außerhalb des Ordners ausführen?")
                expect(card.locator(".agent-hold-where")).to_have_count(0)
                expect(page.locator(".agent-hold-step:visible").last).to_contain_text("außerhalb des Ordners")
                picture(page, name, view)
            card.locator(".agent-hold-deny").click()
            expect(card).to_have_count(0)
            frame(page, "activity", **step, state="deny")
    finally:
        context.close()


@VIEWS
def test_the_folder_goes_while_the_answer_begins(browser, phase4_server, view):
    row = chat_row(1, "Kontaktseite umbauen", provider="claude", project={"id": WEBSITE, "name": "website", "access": "folder", "keyed": True})
    station = Station(chats=[row], turns={row["id"]: [turn(1, "Bau die Kontaktseite um.", "", "claude", failure={"code": "folder_gone", "error": "x"})]})
    context, page, _ = start(browser, phase4_server, view, station)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row['id']}")
        panel = page.locator(".plan-card:visible")
        expect(panel).to_contain_text("Den Ordner gibt es nicht mehr")
        expect(panel).to_contain_text("Er wurde auf MacBook Pro verschoben, umbenannt oder gelöscht.")
        picture(page, "6c-ordner-weg-waehrenddessen", view)
        station.folders[0]["gone"] = True
        panel.get_by_role("button", name="Ordner wählen").click()
        menu = page.locator(PLACES)
        expect(menu.locator(f'[data-key="folder:{BUDGET}"]')).to_be_visible()
        settled(menu)
        menu.locator(f'[data-key="folder:{BUDGET}"]').click()
        expect(page.locator("#composerAccess")).to_contain_text("Haushaltsbuch")
        assert not page.evaluate("() => App.agentChat.openChat()")
        expect(page.locator("#questionInput")).to_have_value("Bau die Kontaktseite um.")
    finally:
        context.close()


@VIEWS
def test_the_line_has_a_number_the_terminal_shows_too(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(), view, handheld=False)
    try:
        page.evaluate("() => { App.connectSetup.open({ terminal: true }); }")
        number = page.locator(".connect-number")
        expect(number).to_contain_text("Am Computer steht dieselbe Zahl.")
        expect(number.locator("strong")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        digits = re.search(r"\d{4} \d{4}", number.inner_text()).group()
        key = page.evaluate("() => App.connectKey.of(App.connect.user()).then(key => key.id)")
        whole = hashlib.sha256(json.dumps(["consens-pair-1", "K7RQM-4WXTH", key], separators=(",", ":")).encode()).digest()
        assert digits.replace(" ", "") == f"{int.from_bytes(whole[:6], 'big') % 100_000_000:08d}"
        page.wait_for_timeout(400)
        assert page.evaluate("() => { const view = document.querySelector('.connect-view'); return view.scrollHeight <= view.clientHeight; }")
        picture(page, "11-zahl-beim-verbinden", view)
    finally:
        context.close()


def test_a_browser_without_webcrypto_shows_no_number(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(), DESKTOP, before="Object.defineProperty(Crypto.prototype, 'subtle', { value: undefined });")
    try:
        page.evaluate("() => { App.connectSetup.open({ terminal: true }); }")
        expect(page.locator("#connectDialog code")).to_contain_text("K7RQM")
        expect(page.locator(".connect-number")).to_be_hidden()
    finally:
        context.close()


@VIEWS
def test_nothing_is_decided_there_yet(browser, phase4_server, view):
    """Connected in the terminal while the app runs: its window has the question."""
    context, page, station = start(browser, phase4_server, view, Station(chats=CHATS, most=""))
    try:
        page.evaluate("id => { App.connectSetup.open({ device: id, fresh: true }); }", MAC)
        dialog = page.locator("#connectDialog")
        expect(dialog.locator(".connect-foot")).to_have_text("Leg auf MacBook Pro fest, womit die KI arbeiten darf.")
        page.wait_for_timeout(400)
        picture(page, "10-noch-offen-verbunden", view)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        station.asking = "access"
        page.evaluate("id => App.connectAccess.refresh(id, { force: true })", MAC)
        menu = access_menu(page)
        expect(menu.locator(".place-hint").last).to_have_text("Auf MacBook Pro wartet eine Frage auf dich.")
        picture(page, "10b-noch-offen-menue", view)
        # What is picked meanwhile waits for the same answer, without a second question.
        menu.locator('[data-key="all"]').click()
        expect(menu.locator('[data-key="all"] + .place-todo')).to_contain_text("Bestätige es auf MacBook Pro.")
        assert not [path for _, path in station.calls if path == "/access/ask"]
        station.most, station.asking = "all", ""
        expect(page.locator("#composerAccess")).to_contain_text("Ganzer Computer", timeout=6000)
    finally:
        context.close()


def test_the_other_window_was_faster(browser, phase4_server):
    """It said no, this one says yes: what counts is what the computer took."""
    context, page, station = start(browser, phase4_server)
    try:
        in_folder(page)
        begin(page)
        chat = asked(page)[0]["chat_id"]
        step = {"version": 1, "kind": "hold", "id": f"hold/hold-{COMMAND['id']}", "halt": "access", "access": COMMAND["access"]}
        frame(page, "activity", **step, state="waiting")
        frame(page, "hold", hold={**COMMAND, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_be_visible()
        station.refuse = {line: (409, {"code": "hold_over"}) for line in [f"POST /agent/chats/{chat}/requests/{asked(page)[0]['client_request_id']}/hold"]}
        card.locator(".agent-hold-continue").click()
        expect(card).to_have_count(0)
        assert not station.decisions
        frame(page, "activity", **step, state="deny")
        expect(page.locator(".agent-hold-step:visible")).to_contain_text("nicht erlaubt")
    finally:
        context.close()


@NARROW
def test_settings_list_folders_and_devices(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view)
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if view[0] < 700:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        rows = page.locator(".connect-settings .connect-access-row")
        expect(rows).to_have_count(2)
        rows.nth(0).click()
        expect(page.locator(".connect-access-entry")).to_have_count(3)
        shot(page, f"9-einstellungen-ordner-{view[0]}")
        page.get_by_role("button", name="Entfernen: Haushaltsbuch").click()
        expect(page.locator(".connect-access-entry")).to_have_count(2)
        rows.nth(1).click()
        expect(page.locator(".connect-access-list")).to_contain_text("Dieses Gerät")
        shot(page, f"9b-einstellungen-geraete-{view[0]}")
        page.get_by_role("button", name="Entfernen: Mac, Safari").click()
        expect(page.locator(".connect-access-entry")).to_have_count(1)
        assert fits(page)
    finally:
        context.close()


class Habits(Station):
    """A computer that can continue by itself and go easy."""

    def __init__(self, **more):
        super().__init__({**device(), "later": 2, "load": 2}, **more)
        self.tools = [dict(item) for item in TOOLS]
        self.auto = self.easy = self.uses = self.fast = False

    def list(self, key):
        return {**super().list(key), "later": {"auto": self.auto}, "easy": {"on": self.easy}, "fast": {"on": self.fast}, "computer": {"on": self.uses}}

    def reach(self, route):
        path = route.request.url.split("/connect/d/", 1)[1].split("/", 1)[1]
        if path == "later":
            self.auto = route.request.post_data_json["auto"]
            return _json(route, {"auto": self.auto})
        if path == "computer":
            body = route.request.post_data_json
            refusal = self.check("POST /computer", body) if body["on"] else None
            if refusal:
                return _json(route, {"error": "x", **refusal}, refusal["status"])
            self.uses = body["on"]
            return _json(route, {"computer": {"on": self.uses}})
        if path == "load/easy":
            self.easy = route.request.post_data_json["on"]
            return _json(route, {"easy": {"on": self.easy, "times": 0, "ms": 0}})
        if path == "fast":
            self.fast = route.request.post_data_json["on"]
            return _json(route, {"fast": {"on": self.fast}})
        return super().reach(route)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, (320, 568, "light")], ids=["desktop", "dark", "phone", "narrow"])
def test_settings_sort_what_belongs_to_a_computer(browser, phase4_server, view):
    """Plans, access, behavior; what is on or off is a switch in its row, and the plate under the mouse is the row itself."""
    context, page, station = start(browser, phase4_server, view, Habits())
    phone = view[0] < 700
    try:
        if phone:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if phone:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        settings = page.locator("#ownPlansSettings .connect-settings")
        expect(settings.locator(".connect-group-title")).to_have_text(["Zugriff", "Verhalten"])
        expect(settings.locator(".connect-group")).to_have_count(3)
        expect(settings).not_to_contain_text("undefined")
        # Drawn anew with each look at the computer, so each is looked up at the moment itself.
        uses, later, fast, easy = (settings.get_by_role("switch", name=name) for name in ("KI darf diesen Computer bedienen", "Nach einem Limit weiter", "Schnelle Antworten von ChatGPT", "Rechner schonen"))
        expect(easy).to_be_visible()
        picture(page, "12-verbindungen", view)
        expect(uses).not_to_be_checked()
        uses.click()
        expect(uses).to_be_checked()
        assert station.uses
        uses.click()
        expect(uses).not_to_be_checked()
        later.click()
        expect(later).to_be_checked()
        fast.click()
        expect(fast).to_be_checked()
        easy.click()
        expect(easy).to_be_checked()
        assert station.auto and station.fast and station.easy
        page.evaluate("() => document.querySelector('#ownPlansSettings [role=switch][aria-label=\"Rechner schonen\"]').scrollIntoView({ block: 'nearest' })")
        picture(page, "12b-verbindungen-schalter", view)
        assert fits(page)
        if not phone:
            row = settings.locator("button.connect-plan").nth(1)
            row.hover()
            page.wait_for_timeout(400)
            shot(page, f"12c-verbindungen-hover-{suffix(view)}")
            lines = "row => [row.parentElement, row.parentElement.nextElementSibling].filter(Boolean).map(item => getComputedStyle(item, '::before').opacity)"
            assert set(row.evaluate(lines)) == {"0"}
            inside = "row => { const plate = row.getBoundingClientRect(), item = row.parentElement.getBoundingClientRect(); return plate.top === item.top && plate.bottom === item.bottom; }"
            assert row.evaluate(inside)
    finally:
        context.close()


def test_logging_out_takes_the_key_along(browser, phase4_server):
    context, page, station = start(browser, phase4_server)
    try:
        first = page.evaluate("() => App.connectKey.of('account-a').then(key => key.id)")
        readable = page.evaluate("() => App.connectKey.of('account-a').then(key => crypto.subtle.exportKey('pkcs8', key.privateKey)).then(() => true, () => false)")
        assert first == station.key and readable is False
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        assert page.evaluate("() => App.connectKey.of('account-a').then(key => key.id)") == first
        page.evaluate("id => App.connectAccess.refresh(id, { force: true })", MAC)
        page.evaluate("() => App.connectAccess.leave()")
        assert ("DELETE", f"/access/devices/{first}") in station.calls and station.known == ""
        assert page.evaluate("() => App.connectKey.of('account-a').then(key => key.id)") != first
    finally:
        context.close()


def test_a_browser_without_storage_keeps_its_key_for_the_page(browser, phase4_server):
    context, page, station = start(browser, phase4_server, station=Station(chats=CHATS, known=""),
                                   before="Object.defineProperty(window, 'indexedDB', { value: { open() { throw new Error('private'); } } });")
    try:
        page.locator("#questionInput").fill("Räum auf.")
        page.get_by_role("button", name="Erlauben", exact=True).click()
        dialog = page.locator("#approveDialog")
        expect(dialog).to_contain_text("In einem privaten Fenster gilt das, bis du es schließt.")
        # Declined at the computer: the page says so and offers the way without it.
        expect(dialog.locator(".approve-code")).to_have_text(re.compile(r"\d{4} \d{4}"))
        station.known = ""
        expect(dialog).to_contain_text("hat es nicht erlaubt.", timeout=6000)
        shot(page, "4b-abgelehnt")
        dialog.get_by_role("button", name="Ohne Erlaubnis in einem neuen Ordner arbeiten").click()
        expect(dialog).to_be_hidden()
        expect(page.locator("#composerAccess")).to_have_text("Ordner wählen")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__asked)")
        assert asked(page)[0]["project"]["access"] == "own"
    finally:
        context.close()


@VIEWS
def test_a_tool_that_wants_a_login(browser, phase4_server, view):
    """The answer that went without it says so, one click opens the page at the computer, and Settings know how it stands."""
    station = Station(chats=CHATS)
    station.tools = [{**TOOLS[0]}, {**TOOLS[1], "name": "tickets", "on": True, "logins": {"claude": "needed"}}]
    context, page, station = start(browser, phase4_server, view, station)
    try:
        chat = begin(page, "Welche Tickets sind offen?")
        step = {"version": 1, "kind": "tool", "name": "own_tool", "id": "s0/unstarted", "server": "tickets", "tool": "", "status": "failed", "login": TOOLS[1]["id"]}
        frame(page, "activity", **step)
        frame(page, "delta", text="Ohne das Ticketsystem kann ich das nicht sehen.")
        turn = {"id": "t1", "question": "Welche Tickets sind offen?", "status": "completed", "execution_mode": "agent", "consensus": "Ohne das Ticketsystem kann ich das nicht sehen.",
                "created_at": "2026-12-25T10:00:00Z", "completed_at": "2026-12-25T10:00:04Z", "agent_activity": [step], "agent_settings": {"model_id": "plan:claude:opus", "label": "Claude Opus", "project": {"id": "", "name": "", "access": "all", "keyed": True}}}
        frame(page, "final", response=turn["consensus"], chat_id=chat, turn_id="t1", turn=turn, bookmark_meta=chat_row(1, "Tickets", provider="claude", id=chat, project=turn["agent_settings"]["project"]))
        line = page.locator(".tool-login")
        expect(line).to_contain_text("tickets braucht eine Anmeldung.")
        picture(page, "11-anmeldung-noetig", view)
        line.get_by_role("button", name="Anmelden: tickets").click()
        expect(line).to_contain_text("Mach im Browser auf")
        expect(line.get_by_role("button", name="Erneut öffnen: tickets")).to_be_visible()
        assert [name for name in station.signed if name.endswith("/login")] == [f"POST /access/tools/{TOOLS[1]['id']}/login"]
        picture(page, "11b-anmeldung-offen", view)

        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if view[0] < 700:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        row = page.locator(".connect-settings .connect-access-row").filter(has_text="Skills und Tools")
        expect(row).to_have_count(1)
        row.click()
        entry = page.locator(".connect-access-entry").nth(1)
        expect(entry).to_contain_text("Mach im Browser auf")
        station.tools[1]["logins"]["claude"] = "failed"
        expect(entry).to_contain_text("Die Anmeldung hat nicht geklappt.", timeout=6000)
        page.evaluate("() => document.querySelectorAll('.connect-access-entry')[1].scrollIntoView({ block: 'nearest' })")
        picture(page, "11c-anmeldung-einstellungen", view)
        words, enter, off = (item.bounding_box() for item in (entry.locator(".connect-access-words"), *entry.get_by_role("button").all()))
        assert enter["y"] == off["y"] and (enter["y"] >= words["y"] + words["height"]) == (view[0] < 700)
        entry.get_by_role("button", name="Anmelden: tickets").click()
        expect(entry).to_contain_text("Mach im Browser auf")
        station.tools[1]["logins"]["claude"] = "in"
        expect(entry).to_contain_text("Angemeldet", timeout=6000)
        expect(entry.get_by_role("button")).to_have_count(1)
        assert fits(page)
        expect(page.locator(".tool-login")).to_contain_text("Du bist bei tickets angemeldet.")
    finally:
        context.close()


@VIEWS
def test_a_summary_needs_what_a_message_there_needs(browser, phase4_server, view):
    """A chat in a folder: a browser that is not allowed is told so where the button would be, and nothing begins before the click."""
    station = Station({**device(), "access": 1, "shorten": 1}, chats=CHATS, known="")
    context, page, station = start(browser, phase4_server, view, station)
    asked = lambda: [line for _, line in station.calls if line.endswith("/shorten")]
    try:
        project = {"id": WEBSITE, "name": "website", "access": "folder", "keyed": True}
        page.evaluate("() => App.connectAccess.choose('own')")
        chat = begin(page, "Was steht in der Datei?")
        turn = {"id": "t1", "question": "Was steht in der Datei?", "status": "completed", "execution_mode": "agent", "consensus": "Die Preise vom Mai.",
                "created_at": "2026-12-25T10:00:00Z", "completed_at": "2026-12-25T10:00:04Z", "agent_activity": [], "agent_context": {"used": 142_000, "window": 200_000},
                "agent_settings": {"model_id": "plan:claude:opus", "label": "Claude Opus", "project": project}}
        frame(page, "delta", text=turn["consensus"])
        frame(page, "final", response=turn["consensus"], chat_id=chat, turn_id="t1", turn=turn, bookmark_meta=chat_row(1, "Preise", provider="claude", id=chat, project=project))
        page.wait_for_function("() => !App.agentChat.answering()")
        menu = page.locator(MENU)
        open_models(page)
        menu.locator('[data-picker-level="context"]').click()
        expect(menu.get_by_role("status")).to_contain_text("Erlaube dieses Gerät einmal auf")
        expect(menu.get_by_role("button", name="Chat zusammenfassen")).to_have_count(0)
        picture(page, "12-zusammenfassen-erlauben", view)
        menu.get_by_role("button", name="Erlauben", exact=True).click()
        dialog = page.locator("#approveDialog")
        expect(dialog.locator(".approve-code")).to_have_text(re.compile(r"\d{4} \d{4}"))
        station.known = "allowed"
        expect(dialog).to_be_hidden(timeout=6000)
        assert asked() == []
        if not menu.is_visible():
            open_models(page)
            menu.locator('[data-picker-level="context"]').click()
        menu.get_by_role("button", name="Chat zusammenfassen").click()
        expect(menu).to_contain_text("Frühere Nachrichten sind zusammengefasst.")
        assert len(asked()) == 1 and [line for line in station.signed if line.endswith("/shorten")]
        assert fits(page)
    finally:
        context.close()


def test_the_sign_of_the_level_takes_a_finger(browser, phase4_server):
    context, page, _ = start(browser, phase4_server, PHONE)
    try:
        in_folder(page)
        begin(page)
        page.locator("#questionInput").click()
        chip = page.locator("#composerAccess")
        expect(chip).to_be_visible()
        page.wait_for_function("() => !document.body.matches('.composer-animating, .composer-gliding')")
        area = chip.evaluate(HIT_AREA)
        assert min(area["hit"]) >= 43, area
    finally:
        context.close()


TOOLS = [{"id": "d00000000001", "kind": "skill", "name": "briefe", "source": "claude", "folder": "", "on": True},
         {"id": "d00000000002", "kind": "server", "name": "notizen", "source": "claude", "folder": "", "on": False},
         {"id": "d00000000003", "kind": "server", "name": "shop", "source": "codex", "folder": WEBSITE, "on": False, "only": "chatgpt"}]


@VIEWS
def test_own_skills_and_tools(browser, phase4_server, view):
    """Settings switch one off and ask at the computer for a yes; "/" calls a skill, and the answer says what ran."""
    station = Station(chats=CHATS)
    station.tools = [dict(item) for item in TOOLS]
    context, page, station = start(browser, phase4_server, view, station)
    try:
        field = page.locator("#questionInput")
        field.click()
        field.fill("/bri")
        skill = page.locator("#slashMenu .slash-row")
        expect(skill).to_have_count(1)
        expect(skill).to_contain_text("/briefe")
        picture(page, "10-skill-im-feld", view)
        skill.click()
        expect(field).to_have_value("/briefe ")
        expect(page.locator("#slashMenu")).to_be_hidden()
        begin(page, "/briefe Schreib Oma zum Geburtstag.")
        steps = [{"id": "s0/unstarted", "server": "shop", "tool": "", "status": "failed"}, {"id": "s1/tool", "server": "notizen", "tool": "suche", "status": "succeeded"},
                 {"id": "s2/tool", "server": "notizen", "tool": "lesen", "status": "running"}]
        for step in steps:
            frame(page, "activity", version=1, kind="tool", name="own_tool", **step)
        expect(page.locator("#agentAnswerActivity .agent-progress .agent-current-status")).to_have_text("Verwende notizen · lesen…")
        picture(page, "10b-werkzeug-laeuft", view)
        page.locator("#agentAnswerActivity > details > summary").click()
        done = page.locator("#agentAnswerActivity .agent-activity-timeline")
        expect(done.get_by_text("shop ist nicht gestartet")).to_be_visible()
        expect(done.get_by_text("notizen · suche verwendet")).to_be_visible()
        picture(page, "10d-schritte", view)
        page.evaluate("() => App.agentChat.stop?.()")

        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if view[0] < 700:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        row = page.locator(".connect-settings .connect-access-row").filter(has_text="Skills und Tools")
        # On a phone a copy of the page before still slides away.
        expect(row).to_have_count(1)
        expect(row).to_contain_text("1 an")
        row.click()
        entries = page.locator(".connect-access-entry")
        expect(entries).to_have_count(3)
        expect(entries.nth(2)).to_contain_text("Tools · Codex · website · Nur mit ChatGPT")
        page.get_by_role("button", name="Einschalten: notizen").click()
        expect(entries.nth(1)).to_contain_text("Bestätige es auf")
        assert station.asked == ["d00000000002"] and not station.tools[1]["on"]
        # The list is drawn anew with each look at the computer, so the row is looked up at the moment itself.
        entries.first.evaluate("() => document.querySelectorAll('.connect-access-entry')[1].scrollIntoView({ block: 'nearest' })")
        # On a phone a note takes two lines, and still stands apart from the next entry.
        apart = """list => list.slice(1).map((entry, i) => entry.querySelector('.connect-access-name').getBoundingClientRect().top
            - list[i].querySelector('small').getBoundingClientRect().bottom)"""
        assert min(entries.evaluate_all(apart)) >= 6
        picture(page, "10c-einstellungen", view)
        # The yes at the computer.
        station.asking, station.tools[1]["on"] = "", True
        expect(page.get_by_role("button", name="Ausschalten: notizen")).to_be_visible(timeout=6000)
        expect(row).to_contain_text("2 an")
        page.get_by_role("button", name="Ausschalten: briefe").click()
        expect(page.get_by_role("button", name="Einschalten: briefe")).to_be_visible()
        expect(row).to_contain_text("1 an")
        assert fits(page)
    finally:
        context.close()


@VIEWS
def test_claude_code_can_be_put_there_from_here(browser, phase4_server, view):
    """Only after a click, only by an allowed browser. Signing in stays with the person at the computer."""
    away = {**device(claude=provider("claude", "absent")), "access": 1, "installs": 1}
    station = Station(away, chats=CHATS, known="")
    context, page, station = start(browser, phase4_server, view, station, model=SOL)
    claude = lambda **now: station.devices[0]["providers"].update(claude=provider("claude", **now))  # noqa: E731
    dialog, press = page.locator("#connectDialog"), page.locator("#connectDialog").get_by_role("button", name="Installieren")
    try:
        page.evaluate("id => { App.connectSetup.open({ device: id }); }", MAC)
        expect(dialog).to_contain_text("Claude Code kommt direkt von Anthropic")
        picture(page, "30-claude-fehlt", view)
        assert not [call for call in station.calls if call[1].endswith("/install")], "nothing before the click"
        press.click()
        expect(page.locator("#approveDialog .approve-code")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
        # On a phone the notice never lies across the sheet's upper edge, on its way in or out either.
        page.evaluate("""() => { window.__across = []; (function look() { requestAnimationFrame(look);
          const toast = document.querySelector('#connectDialog .toast')?.getBoundingClientRect(), top = document.getElementById('connectDialog').firstElementChild.getBoundingClientRect().top;
          if (toast && innerWidth < 700 && top - toast.height >= 68 && toast.top < top && toast.bottom > top) window.__across.push([toast.bottom, top]); })(); }""")
        # The dialog can show progress while the signed request is still on its way.
        with page.expect_response(lambda answer: answer.url.endswith("/providers/claude/install"), timeout=8000):
            station.known = "allowed"
        expect(dialog).to_contain_text("Wird eingerichtet", timeout=8000)
        assert "POST /providers/claude/install" in station.signed
        if view[0] < 700:
            notice, main = page.locator(".toast.is-shown").bounding_box(), dialog.locator("[data-main]").last.bounding_box()
            assert notice["y"] + notice["height"] <= main["y"], "a notice never lies on the main button"
        picture(page, "31-claude-kommt", view)
        claude(state="absent", detail="provider_busy")
        page.evaluate("Date.now = (now => () => now() + 60000)(Date.now)")
        expect(dialog).to_contain_text("Anthropic ist gerade nicht erreichbar", timeout=8000)
        expect(dialog.get_by_role("link", name="So geht’s")).to_have_attribute("href", re.compile("^https://code\\.claude\\.com/docs/"))
        picture(page, "32-claude-klappt-nicht", view)
        assert page.evaluate("() => window.__across") == []
        press.click()
        expect(dialog).to_contain_text("Wird eingerichtet")
        claude(state="signed_out", detail="signed_out")
        expect(dialog.locator(".connect-claude-signin code")).to_have_text("~/.local/bin/claude auth login", timeout=8000)
        picture(page, "33-claude-anmelden", view)
        claude()
        expect(dialog).to_contain_text("Alles bereit", timeout=8000)
        expect(dialog.locator(".connect-claude-signin")).to_have_count(0)
        assert fits(page)
    finally:
        context.close()


def test_a_program_that_cannot_install_shows_the_way_instead(browser, phase4_server):
    station = Station({**device(claude=provider("claude", "absent")), "access": 1}, chats=CHATS)
    context, page, station = start(browser, phase4_server, station=station, model=SOL)
    dialog = page.locator("#connectDialog")
    try:
        page.evaluate("id => { App.connectSetup.open({ device: id }); }", MAC)
        expect(dialog.get_by_role("link", name="Claude: So geht’s")).to_be_visible()
        expect(dialog.get_by_role("button", name="Installieren")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE])
def test_access_settings_request_a_local_choice(browser, phase4_server, view):
    station = Station({**device(), "access": 1}, most="own")
    station.access_window = "ready"
    context, page, _ = start(browser, phase4_server, view, station)
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if view[0] < 700:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        access = page.get_by_role("list", name="Zugriff", exact=True)
        row = access.locator(".connect-access-row").filter(has_text="Zugriff ändern")
        button = row.get_by_role("button", name="Zugriff ändern")
        expect(button).to_be_enabled()
        expect(row).to_contain_text("Neuer Ordner")
        expect(access.get_by_role("button", name="Gespeicherte Ordner · derzeit inaktiv")).to_be_visible()
        picture(page, "zugriff-aendern", view)
        button.click()
        expect(row).to_contain_text("Fenster")
        assert station.asking == "access" and station.most == "own"
        station.asking, station.access_window = "", "away"
        expect(row).to_contain_text("Öffne consens direkt auf diesem Computer", timeout=8000)
        expect(button).to_be_enabled()
        picture(page, "zugriff-abwesend", view)
        button.click()
        expect(row).to_contain_text("Fenster")
        station.local = {"running": True, "retry": station.now() + 1800000}
        station.asking, station.access_window, station.most = "", "ready", "folder"
        expect(row).to_contain_text("Deine Ordner", timeout=8000)
        expect(row).to_contain_text("Uhr")
        expect(row).to_contain_text("Laufende Antworten")
        picture(page, "zugriff-pause", view)
        row.get_by_role("button", name="Auf „Neuer Ordner“ beschränken").click()
        expect(row).to_contain_text("Neuer Ordner")
        assert [path for method, path in station.calls if method == "POST" and path.startswith("/access/")] == ["/access/ask"] * 3
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=["desktop", "phone"])
def test_the_backups_of_the_approved_computer_open_there_or_say_where(browser, phase4_server, view):
    """Nothing here deletes. At the computer its folder opens, from a phone the row says where it is."""
    here, other = "a" * 32, "b" * 32
    place = "/Users/max/.consens/accounts/3f2a/recovery"

    class Saved(Station):
        asked, cleared = [], False

        def reach(self, route):
            if not route.request.url.endswith("/recovery"):
                return super().reach(route)
            body = route.request.post_data_json
            assert not self.check("POST /recovery", body)
            assert set(body) <= {"wait", "check", "open", "here", "proof"}
            if "open" in body:
                self.asked.append((body["open"], body["here"]))
                return _json(route, {"status": "success", "open": body["here"], "path": place if body["open"] == here else "/Volumes/Platte/Shop/.git/consens-backups"})
            return _json(route, {"status": "success", "count": 28, "bytes": 3 * 2**29, "partial": False, "low": True,
                                 "first": 1798675200000, "last": 1798761600000, "places": [{"id": here, "project": ""}, {"id": other, "project": "Shop"}]})

    context, page, station = start(browser, phase4_server, view, Saved({**device(), "copies": 4}))
    try:
        # The browser of the test runs on any system, and sits at this computer only on the wide page.
        page.evaluate("own => { App.connect.sits = device => own && device.online; }", view[0] > 700)
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if view[0] < 700:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        settings = page.locator("#ownPlansSettings .connect-settings")
        settings.locator(".connect-plan-item").last.evaluate("item => item.scrollIntoView({block: 'center'})")
        row = settings.locator(f'[data-focus^="recovery-{here}"]')
        expect(row).to_have_text("Sicherungen anzeigen")
        expect(settings).to_contain_text("28 Sicherungen")
        expect(settings).to_contain_text("Dateigröße insgesamt ca. 1,5 GiB")
        expect(settings).to_contain_text("nur noch wenig Platz")
        expect(settings.locator(f'[data-focus^="recovery-{other}"]')).to_have_text("Sicherungen von Shop anzeigen")
        row.click()
        shown = settings.locator(".connect-backups-place")
        expect(shown).to_contain_text("Der Ordner ist auf MacBook" if view[0] > 700 else "wähle dort „Sicherungen anzeigen“")
        expect(shown).to_contain_text("Leere danach den Papierkorb")
        expect(shown.locator("code")).to_have_text(place)
        assert station.asked == [(here, view[0] > 700)]
        shown.evaluate("node => node.scrollIntoView({block: 'center'})")
        settled(page.locator("#ownPlansSettings"))
        expect(shown.get_by_role("button", name="Pfad kopieren")).to_be_in_viewport()
        assert fits(page)
        # The dialog cuts what runs over its edge, so the page's own width says nothing about it.
        assert row.evaluate("""button => {
            const all = button.closest('.connect-backups'), edge = all.getBoundingClientRect(), words = all.querySelector('.connect-plan-words');
            const inside = [...all.querySelectorAll('*')].every(node => node.getBoundingClientRect().right <= edge.right + .5);
            return inside && Math.abs(all.querySelector('.connect-backups-place').getBoundingClientRect().left - words.getBoundingClientRect().left) < 1;
        }""")
        page.screenshot(path=f"storage-{suffix(view)}.png", animations="disabled")
        expect(settings.get_by_role("button", name="löschen")).to_have_count(0)
    finally:
        context.close()
