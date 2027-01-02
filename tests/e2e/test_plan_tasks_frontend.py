"""Tasks the user's own plan does at set times on their computer
(docs/connect.md, "Über das eigene Abo planen") in the built app: the one
dialog that makes them, the list, the panel and the card of a chat.

The computer is `Doer`: it keeps the tasks as connect/planned.mjs does, and
checks each signature that program asks for.
"""
import json
import re

import pytest
from playwright.sync_api import expect
from test_connect_access import FOLDERS
from test_connect_frontend import DARK, DESKTOP, MAC, PHONE, PHONE_DARK, VIEWS, _iso, _json, chat_row, device, midday, open_app, phase4_server, shot, suffix, turn  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import groups, row, sidebar, tasks_app, task as at_computer
from test_plan_schedules_frontend import WATCHES, Planner, at, open_page, plan_rows, task

NARROW = (320, 568, "light")
WIDE = (1440, 900, "light")
ALL = pytest.mark.parametrize("view", [DESKTOP, DARK, WIDE, PHONE, PHONE_DARK, NARROW], ids=lambda view: f"{suffix(view)}-{view[0]}")
CHAT = chat_row(7, "Offene Issues")
OPUS = "plan:claude:opus"

# On a phone a panel slides in from the side first.
FITS = """async one => {
    await Promise.all(one.getAnimations({ subtree: true }).map(each => each.finished.catch(() => {})));
    return one.scrollWidth <= one.clientWidth;
}"""


# The title is there in full height, beside the picture and over the state.
HEAD = """one => {
    const [picture, title, state] = [".wd-sheet-head", ".wd-sheet-title", ".wd-sheet-state"].map(name => one.querySelector(name).getBoundingClientRect());
    const top = one.querySelector(".wd-sheet-content").getBoundingClientRect().top;
    return title.height >= 18 && title.top > top && picture.right < title.left && title.bottom <= state.top + 1;
}"""


def own(number, name, when, **more):
    return {"id": f"{number:032x}", "source": "consens", "name": name, "given": "", "about": "", "prompt": name, "rhythm": {"every": "other", "n": 1, "times": []}, "when": when, "enabled": True, "off": "",
            "next": at(hours=20), "last": None, "over": False, "folder": "", "project": {"id": "", "access": "own"}, "provider": "claude", "model_id": OPUS, "reasoning_effort": "default", "model": "Claude Opus 5.6",
            "where": "computer", "url": "", "chat": CHAT["id"], "unread": False, "runs": [], "check": None, "only_news": False, "mail": True, "telegram": True, **more}


def level(sheet, button):
    """Into a level of the dialog or back. On a phone the one before slides out as a copy."""
    sheet.locator(button).click()
    expect(sheet.locator("form.wc")).to_have_count(1)


def ran(state="done", text="", code="", **delta):
    return {"at": _iso(**delta), "due": _iso(**delta), "state": state, "code": code, "text": text, "chat": CHAT["id"], "turn": "1" * 32}


ISSUES = own(1, "Schau die offenen Issues durch und fass zusammen, was neu ist und was drängt.", {"every": "weekdays", "time": "08:00"}, folder="website", project={"id": "0123456789ab", "access": "folder"}, only_news=True, check={"source": "other", "provider": "chatgpt", "model": "GPT-6 Terra"}, runs=[
    {**ran(text="Drei neue Issues. Dringend ist der Fehler beim Anmelden mit Safari.", hours=-4), "check": "other", "objections": 1}, {**ran(text="Dieselben Issues wie gestern.", days=-1, hours=-4), "quiet": True}, ran("missed", code="asleep", days=-2, hours=-4), ran("failed", code="limit_reached", days=-3, hours=-4)])
TASKS = [
    {**ISSUES, "unread": True},
    own(2, "Lass freitags die Tests laufen und sag mir, was rot ist.", {"every": "weekly", "time": "16:00", "day": 5}, folder="website", runs=[ran("needs", hours=-1)]),
    own(3, "Räum den Downloads-Ordner auf.", {"every": "monthly", "time": "09:00", "day": 1}, enabled=False, off="folder_unknown", next=None, runs=[ran(text="12 Dateien einsortiert.", days=-24)]),
    own(4, "Such mir ein Rezept für heute Abend.", {"every": "daily", "time": "17:00"}, chat="", next=at(hours=3)),
]


class Doer(Planner):
    def __init__(self, *devices, own=(), **more):
        super().__init__(*(devices or [{**device(), "schedules": 2, "access": 1}]), **{"tasks": [], "sources": [], "chats": [CHAT], **more})
        self.own, self.asked_for = [dict(item) for item in own], []

    def state(self):
        return {**super().state(), "reviewers": {"claude": ["openai", "gemini"], "chatgpt": ["anthropic", "gemini"]}}

    def reach(self, route):
        request = route.request
        path = "/" + request.url.split("/connect/d/", 1)[1].split("/", 1)[1]
        if not path.startswith("/planned") or not self.devices[0]["online"]:
            return super().reach(route)
        body = json.loads(request.post_data) if request.post_data else {}
        if request.method == "GET":
            return _json(route, {"now": _iso(), "zone": midday(), "most": 40, "tasks": self.own})
        self.asked_for.append((request.method, path, {name: value for name, value in body.items() if name != "proof"}))
        known = next((item for item in self.own if item["id"] in path), None)
        if request.method == "DELETE":
            self.own.remove(known)
            return _json(route, {"status": "success"})
        if request.method != "PATCH" or body != {"enabled": False}:
            refused = self.check(f"{request.method} {path}", body)
            if refused:
                return _json(route, {"error": "x", **refused}, refused["status"])
        when = body.get("when", {})
        if "if_changed" in when:
            body["when"] = when["schedule"]
            body["if_changed"] = when["if_changed"]
        if path == "/planned":
            known = own(0, body.get("name") or body["text"].split("\n")[0], body["when"], id=body["id"], prompt=body["text"], project=body["project"], only_news=body.get("only_news", False), check=body.get("check"), taken=body.get("taken", ""), folder="website" if body["project"]["id"] else "", chat=body.get("chat", ""))
            known["if_changed"] = body.get("if_changed")
            self.own.append(known)
        elif path.endswith("/run"):
            known["runs"] = [{**ran("running"), "due": None}, *known["runs"]]
        else:
            known.update({name: value for name, value in body.items() if name in ("when", "enabled", "project", "if_changed", "only_news", "mail", "telegram")})
            if body.get("confirm"):
                known.pop("helper")
                if known["over"]:
                    known.update(over=False)
                    known["runs"] = [{**ran("running"), "due": None}, *known["runs"]]
            if "enabled" in body:
                known.update(off="", next=at(hours=20) if body["enabled"] else None)
            known["prompt"] = body.get("text", known["prompt"])
        return _json(route, {"task": known}, 201 if path == "/planned" else 200)


@ALL
def test_they_stand_in_the_one_list_and_can_be_run_paused_and_deleted(browser, phase4_server, view):
    doer = Doer(own=TASKS)
    context, page = open_page(browser, phase4_server, doer, view)
    try:
        expect(plan_rows(page)).to_have_count(4)
        name = f"{suffix(view)}-{view[0]}"
        shot(page, f"abo-liste-{name}")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        plan_rows(page).filter(has_text="Downloads").locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel).to_contain_text("Dieser Ordner ist auf MacBook Pro nicht mehr erlaubt.")
        assert panel.evaluate(HEAD)
        assert panel.evaluate(FITS)
        shot(page, f"abo-abgeschaltet-{name}")
        page.keyboard.press("Escape")
        plan_rows(page).filter(has_text="Rezept").locator(".aw-open").click()
        expect(panel.locator(".wd-detail-actions button")).to_have_text(["Jetzt ausführen", "Pausieren"])
        panel.get_by_role("button", name="Pausieren").click()
        expect(panel.get_by_role("button", name="Fortsetzen")).to_be_focused()
        panel.get_by_role("button", name="Jetzt ausführen").click()
        expect(panel.locator(".wd-detail-status")).to_have_text("Läuft gerade · Zeitplan pausiert")
        expect(panel.get_by_role("button", name="Fortsetzen")).to_be_enabled()
        shot(page, f"abo-laeuft-{name}")
        panel.get_by_role("button", name="Löschen").click()
        page.locator("dialog[open]").last.get_by_role("button", name="Aufgabe löschen").click()
        expect(plan_rows(page)).to_have_count(3)
        assert [(method, path.rsplit("/", 1)[-1]) for method, path, _ in doer.asked_for] == [("PATCH", TASKS[3]["id"]), ("POST", "run"), ("DELETE", TASKS[3]["id"])]
        # Read already: the row opens the panel, not the chat.
        doer.own[0]["unread"] = False
        page.reload()
        expect(page.locator(".aw-row.is-new", has_text="Issues")).to_have_count(0)
        plan_rows(page).filter(has_text="Issues").locator(".aw-open").click()
        expect(panel).to_contain_text("Verpasst: MacBook Pro war aus oder im Ruhezustand.")
        expect(panel).to_contain_text("Der Prüfer hat 1 Anmerkung.")
        expect(panel.locator('[data-key="reader"]')).to_contain_text("GPT-6 Terra")
        # A long title takes two lines and stays whole beside the picture.
        assert panel.evaluate(HEAD)
        shot(page, f"abo-aufgabe-{name}")
        mail = panel.get_by_role("switch", name="E-Mail")
        mail.click()
        expect(mail).to_have_attribute("aria-checked", "false")
        assert doer.asked_for[-1] == ("PATCH", f"/planned/{ISSUES['id']}", {"sign_in": ".", "mail": False})
        shot(page, f"abo-mitteilungen-{name}")
        assert panel.evaluate(FITS)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, NARROW], ids=lambda view: f"{suffix(view)}-{view[0]}")
def test_a_helper_whose_account_nobody_confirmed_has_one_click(browser, phase4_server, view):
    name = f"{suffix(view)}-{view[0]}"
    mac = {**device(), "schedules": 2, "access": 1}
    mac["providers"]["chatgpt"]["account"] = "a…a@example.org"
    lost = {"helper": "chatgpt"}
    doer = Doer(mac, own=[
        own(1, "Schau die offenen Issues durch.", {"every": "weekdays", "time": "08:00"}, runs=[{**ran(text="Nichts Neues.", hours=-4), **lost}], **lost),
        own(2, "Vergleiche die drei Angebote.", {"every": "once", "at": _iso(hours=-4)}, over=True, next=None, runs=[{**ran(text="Ein Angebot fehlt noch.", hours=-4), **lost}], **lost),
    ])
    context, page = open_page(browser, phase4_server, doer, view)
    try:
        for words, button in [("Issues", "Konto bestätigen"), ("Angebote", "Bestätigen und erneut ausführen")]:
            plan_rows(page).filter(has_text=words).locator(".aw-open").click()
            panel = page.locator("dialog.wd-detail[open]")
            problem = panel.locator(".wd-problem")
            expect(problem).to_contain_text("a…a@example.org")
            expect(problem.get_by_role("button")).to_have_text([button])
            expect(panel).not_to_contain_text("Fortsetzen")
            assert panel.evaluate(FITS)
            shot(page, f"helferkonto-{words.lower()}-{name}")
            problem.get_by_role("button", name=button).click()
            expect(problem).to_have_count(0)
            assert [(method, body.get("confirm")) for method, _, body in doer.asked_for if method == "PATCH"][-1] == ("PATCH", True)
            page.keyboard.press("Escape")
            expect(panel).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_what_stopped_a_task_has_the_button_that_helps(browser, phase4_server, view):
    doer = Doer(own=TASKS)
    context, page = open_page(browser, phase4_server, doer, view)
    try:
        plan_rows(page).filter(has_text="Downloads").locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        # Nothing at the foot that would only be refused.
        expect(panel.locator(".wd-detail-actions button")).to_have_text(["Chat öffnen"])
        panel.locator(".wd-problem").get_by_role("button", name="Ordner wählen").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        first = sheet.locator('.wc-choice[data-key^="folder:"]').first
        expect(first).to_be_visible()
        shot(page, f"abo-ordner-{suffix(view)}")
        first.click()
        level(sheet, ".wc-done")
        sheet.locator(".wc-start").click()
        expect(sheet).to_have_count(0)
        expect(panel.locator(".wd-problem")).to_have_count(0)
        expect(panel.get_by_role("button", name="Pausieren")).to_be_visible()
        [(method, _, body)] = doer.asked_for
        assert (method, body["enabled"], body["project"]["again"]) == ("PATCH", True, True)
        panel.locator(".wd-sheet-content").evaluate("node => { node.scrollTop = node.scrollHeight; }")
        expect(panel.get_by_role("button", name="Löschen")).to_be_in_viewport(ratio=1)
        shot(page, f"abo-ende-{suffix(view)}")
    finally:
        context.close()


def test_local_commit_check_requires_a_folder_and_a_signed_choice(browser, phase4_server):
    doer = Doer({**device(), "schedules": 4, "access": 1})
    context, page = open_page(browser, phase4_server, doer, NARROW)
    try:
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        level(sheet, ".wc-row-who")
        sheet.locator(".wc-choice", has_text="Claude").click()
        level(sheet, ".wc-done")
        sheet.locator(".wc-task").fill("Prüfe die Änderungen.")
        level(sheet, ".wc-row-folder")
        switch = sheet.get_by_role("switch", name="Nur bei geändertem lokalem Git-Commit ausführen")
        expect(switch).to_have_count(0)
        sheet.locator('.wc-choice[data-key^="folder:"]').first.click()
        expect(switch).to_have_attribute("aria-checked", "false")
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "true")
        assert sheet.evaluate(FITS)
        level(sheet, ".wc-done")
        expect(sheet.locator(".wc-row-folder")).to_contain_text("Nur bei Git-Änderungen")
        sheet.locator(".wc-start").click()
        expect(plan_rows(page)).to_have_count(1)
        [(method, path, body)] = doer.asked_for
        assert (method, path, body["project"]["access"], body["when"]["if_changed"]) == ("POST", "/planned", "folder", "git_head")
        assert body["when"]["schedule"]["every"] == "daily"
        plan_rows(page).locator(".aw-open").click()
        expect(page.locator('.wd-detail [data-key="if_changed"]')).to_contain_text("lokale Git-Commit")
    finally:
        context.close()


def test_save_a_future_check_while_reviewers_are_busy(browser, phase4_server):
    doer = Doer()
    state = doer.state
    doer.state = lambda: {**state(), "review_status": {"claude": "busy"}}
    context, page = open_page(browser, phase4_server, doer, PHONE)
    try:
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        level(sheet, ".wc-row-who")
        sheet.locator(".wc-choice", has_text="Claude").click()
        level(sheet, ".wc-done")
        sheet.locator(".wc-task").fill("Lass die Tests laufen.")
        level(sheet, ".wc-row-when")
        sheet.locator('[data-interval="daily"]').click()
        level(sheet, ".wc-done")
        level(sheet, ".wc-row-reader")
        sheet.locator('.wc-choice[data-key="consens"]').click()
        expect(sheet.locator(".wc-level-hint")).to_contain_text("Tageskontingent")
        level(sheet, ".wc-done")
        expect(sheet.locator(".wc-row-reader")).to_contain_text("consens")
        sheet.locator(".wc-start").click()
        expect(plan_rows(page)).to_have_count(1)
        assert doer.asked_for[0][2]["check"]["source"] == "consens"
        # The yes counts for this task, not for the answers in other chats.
        assert page.evaluate("[App.userSettings.get('plan_check_tasks'), App.userSettings.get('plan_check_confirmed') ?? null]") == [doer.asked_for[0][2]["id"], None]
    finally:
        context.close()


@ALL
def test_the_dialog_that_starts_a_watch_makes_one(browser, phase4_server, view):
    doer = Doer()
    context, page = open_page(browser, phase4_server, doer, view)
    try:
        name = f"{suffix(view)}-{view[0]}"
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        expect(sheet.locator(".wc-row-who")).to_contain_text("consens")
        shot(page, f"neu-watch-{name}")
        level(sheet, ".wc-row-who")
        sheet.locator(".wc-choice", has_text="Claude").click()
        expect(sheet.locator(".wc-choice-level select")).to_be_visible()
        shot(page, f"neu-wer-{name}")
        level(sheet, ".wc-done")
        expect(sheet.locator("#watchSheetTitle")).to_have_text("Neue Aufgabe")
        expect(sheet.locator(".wc-row-goal")).to_be_hidden()
        sheet.locator(".wc-task").fill("Lass die Tests laufen\nund sag mir, was rot ist.")
        level(sheet, ".wc-row-when")
        expect(sheet.locator(".wc-segment:visible")).to_have_count(7)
        sheet.locator('[data-interval="weekly"]').click()
        expect(sheet.locator(".wc-picker-zone")).to_contain_text("Nach der Uhr des Computers")
        sheet.locator('[data-weekday="friday"]').click()
        sheet.get_by_role("switch", name="Nur bei Neuem melden").click()
        shot(page, f"neu-wann-{name}")
        assert sheet.locator(".wc-segment:visible").evaluate_all("all => all.every(one => one.scrollWidth <= one.clientWidth)")
        level(sheet, ".wc-done")
        level(sheet, ".wc-row-folder")
        sheet.locator('.wc-choice[data-key^="folder:"]').first.click()
        shot(page, f"neu-ordner-{name}")
        level(sheet, ".wc-done")
        # Nobody reads it over until the user wants that here.
        expect(sheet.locator(".wc-row-reader")).to_contain_text("Aus")
        level(sheet, ".wc-row-reader")
        sheet.locator('.wc-choice[data-key="other"]').click()
        expect(sheet.locator('.wc-choice[data-key="other"]')).to_contain_text("Dein ChatGPT-Abo")
        # Its own sign, as the plans have theirs.
        logo = sheet.locator('.wc-choice[data-key="consens"] .model-picker-consens-mark')
        assert "mark.svg" in logo.evaluate("one => getComputedStyle(one).maskImage") and logo.bounding_box()["width"] >= 16
        shot(page, f"neu-pruefer-{name}")
        level(sheet, ".wc-done")
        shot(page, f"neu-aufgabe-{name}")
        assert sheet.evaluate("one => one.scrollWidth <= one.clientWidth")
        sheet.locator(".wc-start").click()
        expect(plan_rows(page).filter(has_text="Lass die Tests laufen")).to_be_visible()
        [(method, path, body)] = doer.asked_for
        assert (method, path, body["text"], body["when"], body["project"]["access"], body["only_news"], body["check"]["source"]) == (
            "POST", "/planned", "Lass die Tests laufen\nund sag mir, was rot ist.", {"every": "weekly", "time": "08:00", "day": 5}, "folder", True, "other")
    finally:
        context.close()


@ALL
def test_what_stands_on_chatgpt_com_can_be_made_here(browser, phase4_server, view):
    context, page = open_page(browser, phase4_server, Doer(own=TASKS[:1]), view)
    name = f"{suffix(view)}-{view[0]}"
    try:
        note = page.locator(".aw-note", has_text="Aufgaben von chatgpt.com lassen sich hier nicht anzeigen.")
        expect(note.get_by_role("link", name="chatgpt.com öffnen")).to_be_visible()
        # No link breaks across lines. Found and measured in one step: the page may draw itself anew in between.
        page.wait_for_function("""() => {
            const links = [...document.querySelectorAll(".aw-note-actions .aw-note-action")];
            return links.length === 3 && links.every(one => one.getClientRects().length === 1);
        }""")
        shot(page, f"chatgpt-hinweis-{name}")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        note.get_by_role("button", name="Neue Aufgabe mit ChatGPT").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        expect(sheet.locator("#watchSheetTitle")).to_have_text("Neue Aufgabe")
        expect(sheet.locator(".wc-row-who")).to_contain_text("GPT-5.6 Sol")
        shot(page, f"chatgpt-neu-{name}")
        page.keyboard.press("Escape")
        note.get_by_role("button", name="Ausblenden").click()
        expect(note).to_have_count(0)
        expect(page.locator('.aw-foot-link[data-key="notify"]')).to_be_focused()
        page.reload()
        expect(plan_rows(page)).to_have_count(1)
        expect(page.locator(".aw-note", has_text="chatgpt.com")).to_have_count(0)
    finally:
        context.close()


@ALL
def test_all_mail_is_switched_off_in_one_place(browser, phase4_server, view):
    context, page = open_page(browser, phase4_server, Doer(own=[ISSUES]), view)
    name = f"{suffix(view)}-{view[0]}"
    try:
        page.locator('.aw-foot-link[data-key="notify"]').click()
        dialog = page.locator("dialog.wd-notify[open]")
        mail = dialog.get_by_role("switch", name="E-Mail")
        expect(mail).to_be_checked()
        shot(page, f"mail-an-{name}")
        with page.expect_request(lambda request: request.url.endswith("/api/my/settings") and request.method == "PATCH") as saved:
            mail.click()
        assert json.loads(saved.value.post_data)["settings"] == {"watch_emails": False}
        expect(mail).not_to_be_checked()
        expect(mail).to_be_focused()
        expect(dialog).to_contain_text("Aus für alle Watches und Aufgaben. Was sie finden, steht in ihren Chats.")
        shot(page, f"mail-aus-{name}")
        # The switch stays beside its words, also on the narrowest phone.
        assert dialog.locator(".aw-channel.is-switch").evaluate("""row => {
            const words = row.querySelector(".aw-channel-copy").getBoundingClientRect(), knob = row.querySelector(".wd-switch").getBoundingClientRect();
            return knob.left >= words.right && knob.top < words.bottom && row.scrollWidth <= row.clientWidth;
        }""")
        page.keyboard.press("Escape")
        plan_rows(page).locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        row = panel.locator('.wd-setting[data-key="mail"]')
        expect(row).to_contain_text("Aus für alle Watches und Aufgaben")
        expect(row.get_by_role("switch")).to_have_count(0)
        row.scroll_into_view_if_needed()
        shot(page, f"mail-aufgabe-{name}")
        assert panel.evaluate(FITS)
        row.get_by_role("button").click()
        mail.click()
        page.keyboard.press("Escape")
        expect(row.get_by_role("switch")).to_be_checked()
        expect(row.get_by_role("switch")).to_be_focused()
    finally:
        context.close()


def theirs(number, name, rhythm, **more):
    """A task of the Claude app as connect/schedules.mjs tells it to a page that can take it over."""
    return task(number, name, rhythm, **{"folder": "website", "exact_models": True, "model_id": OPUS, "folder_id": FOLDERS[0]["id"], "when": None, **more})


THIRD = theirs(1, "Abhängigkeiten prüfen", {"every": "day", "n": 3, "times": ["09:00"], "days": [], "dates": []}, when={"every": "days", "n": 3, "time": "09:00"},
               prompt="Prüf die Abhängigkeiten im Projekt.\n\nAktualisiere, was sicher ist, lass die Tests laufen und fass zusammen, was du geändert hast.",
               runs=[{"at": _iso(hours=-20), "due": "", "state": "done", "text": "2 Pakete aktualisiert, die Tests sind grün.", "needs": "", "url": ""}])


@pytest.mark.parametrize("view", [DESKTOP, NARROW], ids=["desktop", "phone"])
def test_a_copied_task_shows_the_last_two_actual_models_and_stays_active(browser, phase4_server, view):
    copied = own(1, "Abhängigkeiten prüfen", THIRD["when"], taken=THIRD["id"], taken_model="opus",
                 model="Claude Opus 5.7", runs=[
                     {**ran(text="Alle Pakete sind aktuell.", hours=-2), "model": "Claude Opus 5.7"},
                     {**ran(text="Zwei Pakete aktualisiert.", days=-3), "model": "Claude Opus 5.6"}])
    doer = Doer(own=[copied])
    context, page = open_page(browser, phase4_server, doer, view, watches=[])
    try:
        plan_rows(page).locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel).to_contain_text("Beim letzten Lauf hat Claude Opus 5.7 geantwortet, davor Claude Opus 5.6.")
        expect(panel.locator(".wd-find").first).to_contain_text("Claude Opus 5.7")
        expect(panel.locator(".wd-find").last).to_contain_text("Claude Opus 5.6")
        expect(panel.get_by_role("button", name="Pausieren", exact=True)).to_be_visible()
        assert panel.evaluate(FITS)
        shot(page, f"modellwechsel-{view[0]}")
        assert not doer.asked_for
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, NARROW], ids=["desktop", "phone"])
def test_a_missed_one_time_model_leads_to_the_model_picker(browser, phase4_server, view):
    once = own(1, "Abhängigkeiten prüfen", {"every": "once", "at": _iso(hours=-2)},
               over=True, enabled=False, next=None, runs=[ran("failed", code="model_unavailable", hours=-2)])
    doer = Doer(own=[once])
    context, page = open_page(browser, phase4_server, doer, view, watches=[])
    try:
        plan_rows(page).locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel.locator(".wd-detail-status")).to_have_text("Nicht gelaufen")
        expect(panel.locator(".wd-find")).to_contain_text("Das Modell war nicht verfügbar.")
        button = panel.get_by_role("button", name="Anderes Modell wählen")
        expect(button).to_be_visible()
        assert panel.evaluate(FITS)
        shot(page, f"modell-fehlt-{view[0]}")
        button.click()
        expect(page.locator('dialog.watch-sheet[open] select[id^="wcPlanModel"]')).to_be_visible()
        assert not doer.asked_for
    finally:
        context.close()


@ALL
def test_a_task_of_the_claude_app_is_taken_over(browser, phase4_server, view):
    doer = Doer({**device(), "schedules": 3, "access": 1}, tasks=[THIRD], sources=[{"id": "claude_app", "state": "ready"}])
    context, page = open_page(browser, phase4_server, doer, view, watches=[])
    name = f"{suffix(view)}-{view[0]}"
    try:
        plan_rows(page).locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        take = panel.get_by_role("button", name="In consens übernehmen")
        expect(panel).to_contain_text("Diese Läufe lassen sich nicht öffnen: Claude Code hat ihr Gespräch nicht mehr.")
        shot(page, f"ueber-aufgabe-{name}")
        assert panel.evaluate(FITS)
        take.click()
        sheet = page.locator("dialog.watch-sheet[open]")
        expect(sheet.locator("#watchSheetTitle")).to_have_text("„Abhängigkeiten prüfen“ übernehmen")
        expect(sheet.locator(".wc-row-when")).to_contain_text("Alle 3 Tage um 09:00")
        expect(sheet.locator(".wc-row-who")).to_contain_text("Opus 5.6")
        expect(sheet.locator(".wc-row-folder")).to_contain_text("website")
        expect(sheet.locator(".wc-taken")).to_be_hidden()
        shot(page, f"ueber-blatt-{name}")
        level(sheet, ".wc-row-when")
        expect(sheet.locator(".wc-segment:visible")).to_have_count(8)
        shot(page, f"ueber-wann-{name}")
        assert sheet.locator(".wc-segment:visible").evaluate_all("all => all.every(one => one.scrollWidth <= one.clientWidth)")
        level(sheet, ".wc-done")
        sheet.locator(".wc-start").click()
        expect(page.get_by_text("Pausiere sie jetzt in der Claude-App, sonst läuft sie doppelt.")).to_be_visible()
        expect(panel).to_contain_text("Diese Aufgabe läuft doppelt, in consens und in der Claude-App. Pausiere sie dort.")
        expect(take).to_have_count(0)
        shot(page, f"ueber-fertig-{name}")
        [(method, path, body)] = doer.asked_for
        assert body["taken_model"] == THIRD["model"]
        assert (method, path, body["taken"], body["name"], body["text"], body["when"], body["model_id"], body["project"]) == (
            "POST", "/planned", THIRD["id"], THIRD["name"], THIRD["prompt"], THIRD["when"], "plan:claude:" + THIRD["model"], {"id": FOLDERS[0]["id"], "access": "folder"})
        page.keyboard.press("Escape")
        # One row stands for both, up where consens starts it.
        expect(plan_rows(page)).to_have_count(1)
        expect(page.locator(".aw-section-title")).to_have_count(1)
        expect(page.locator(".aw-section-title")).not_to_have_text("Noch nicht in consens")
        expect(page.locator(".aw-note", has_text="läuft doppelt")).to_be_visible()
        shot(page, f"ueber-liste-{name}")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK, NARROW], ids=lambda view: f"{suffix(view)}-{view[0]}")
def test_what_consens_cannot_do_the_same_way_is_said_before_it_starts(browser, phase4_server, view):
    other = theirs(2, "Posteingang sortieren", {"every": "minute", "n": 20, "times": [], "days": [], "dates": []}, model="claude-opus-4-1", model_id="", folder="Buchhaltung", folder_id="")
    doer = Doer({**device(), "schedules": 3, "access": 1}, tasks=[other], sources=[{"id": "claude_app", "state": "ready"}])
    context, page = open_page(browser, phase4_server, doer, view, watches=[])
    name = f"{suffix(view)}-{view[0]}"
    try:
        expect(page.locator(".aw-section-title")).to_have_text("Noch nicht in consens")
        shot(page, f"ueber-zeile-{name}")
        # From the row itself, without the panel between.
        plan_rows(page).get_by_role("button", name="„Posteingang sortieren“ übernehmen").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        expect(sheet.locator(".wc-row-when")).to_contain_text("Zeit wählen")
        told = sheet.locator(".wc-taken")
        expect(told).to_contain_text("Den Zeitplan „Alle 20 Minuten“ gibt es in consens nicht.")
        expect(told).to_contain_text("Claude Opus 4.1 gibt es hier nicht")
        expect(told).to_contain_text("Der Ordner Buchhaltung ist hier noch nicht erlaubt")
        expect(sheet.locator(".wc-start")).to_be_disabled()
        shot(page, f"ueber-anders-{name}")
        level(sheet, ".wc-row-when")
        sheet.locator('[data-interval="hourly"]').click()
        level(sheet, ".wc-done")
        expect(told).not_to_contain_text("Zeitplan")
        expect(sheet.locator(".wc-start")).to_be_disabled()
        level(sheet, ".wc-row-who")
        sheet.locator(".wc-choice-level select").select_option(OPUS)
        level(sheet, ".wc-done")
        expect(sheet.locator(".wc-start")).to_be_enabled()
        assert doer.asked_for == []
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_the_empty_page_leads_to_it(browser, phase4_server, view):
    context, page = open_page(browser, phase4_server, Doer(), view, watches=[])
    try:
        link = page.get_by_role("button", name="Aufgabe mit eigenem Abo planen")
        expect(link).to_be_visible()
        shot(page, f"leer-{suffix(view)}")
        link.click()
        expect(page.locator("dialog.watch-sheet[open] #watchSheetTitle")).to_have_text("Neue Aufgabe")
    finally:
        context.close()


@VIEWS
def test_who_plans_without_full_auto_is_told_that_runs_wait(browser, phase4_server, view):
    answer = turn(1, "Mach das jeden Montag.", "Gern. Ich habe es für montags um 9 Uhr vorbereitet.", plan="claude",
                  agent_schedule={"text": "Hol die neuesten Zahlen.", "when": {"every": "weekly", "time": "09:00", "day": 1}, "zone": midday(), "model_id": OPUS, "reasoning_effort": "default"})
    row = {**CHAT, "project": {**FOLDERS[0], "access": "folder", "keyed": True}}
    doer = Doer({**device(), "schedules": 2, "access": 1, "auto": 1}, turns={CHAT["id"]: [answer]}, chats=[row])
    context, page = open_page(browser, phase4_server, doer, view)
    try:
        name = f"{suffix(view)}-{view[0]}"
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        level(sheet, ".wc-row-who")
        sheet.locator(".wc-choice", has_text="Claude").click()
        level(sheet, ".wc-done")
        level(sheet, ".wc-row-folder")
        sheet.locator('.wc-choice[data-key^="folder:"]').first.click()
        expect(sheet.locator(".wc-level-hint")).to_contain_text("kann schon vorher aufgeben")
        shot(page, f"hinweis-ordner-{name}")
        assert sheet.evaluate(FITS)
        level(sheet, ".wc-done")
        page.keyboard.press("Escape")
        expect(sheet).to_have_count(0)
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHAT['id']}")
        asks = page.locator(".agent-watch-card.is-plan .is-asks")
        expect(asks).to_contain_text("In diesem Chat ist Full Auto aus.")
        shot(page, f"hinweis-karte-{name}")
        page.evaluate("() => window.App.connectAccess.setAuto(true)")
        expect(asks).to_be_hidden()
        assert doer.switched == [(True, True)]
    finally:
        context.close()


@VIEWS
def test_what_the_ai_of_a_chat_prepared_begins_with_a_click(browser, phase4_server, view):
    answer = turn(1, "Mach das jeden Montag.", "Gern. Ich habe es für montags um 9 Uhr vorbereitet.", plan="claude",
                  agent_schedule={"text": "Schau die offenen Issues durch und fass zusammen, was neu ist.", "when": {"every": "weekly", "time": "09:00", "day": 1}, "zone": midday(), "model_id": OPUS, "reasoning_effort": "default"})
    doer = Doer(turns={CHAT["id"]: [answer]})
    context, page = open_app(browser, phase4_server, doer, view, handheld=view[0] < 700)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHAT['id']}")
        card = page.locator(".agent-watch-card.is-plan")
        expect(card).to_contain_text("Neue Aufgabe")
        shot(page, f"karte-{suffix(view)}")
        assert doer.asked_for == []
        card.get_by_role("button", name="Einplanen").click()
        expect(card).to_contain_text("Geplant")
        shot(page, f"karte-geplant-{suffix(view)}")
        [(_, path, body)] = doer.asked_for
        assert (path, body["id"], body["chat"]) == ("/planned", answer["id"], CHAT["id"])
    finally:
        context.close()


def test_a_program_that_only_reads_schedules_is_offered_nothing_of_it(browser, phase4_server):
    doer = Doer({**device(), "schedules": 1, "access": 1})
    context, page = open_page(browser, phase4_server, doer, DESKTOP, watches=WATCHES)
    try:
        page.locator("#watchDashNew").click()
        expect(page.locator("dialog.watch-sheet[open] .wc-row-when")).to_be_visible()
        expect(page.locator("dialog.watch-sheet[open] .wc-row-who")).to_be_hidden()
        assert not any("/planned" in path for _, path in doer.calls)
    finally:
        context.close()


@pytest.mark.parametrize("view", [WIDE, PHONE, NARROW], ids=lambda view: f"{suffix(view)}-{view[0]}")
def test_a_watch_can_do_what_a_task_of_a_plan_can(browser, phase4_server, view):
    """Side by side in one list: run now, change the words, how often, pause, end."""
    context, page = open_page(browser, phase4_server, Doer(own=TASKS), view)
    try:
        page.locator('.aw-row:not(.is-new, [data-watch-id^="plan:"]) .aw-open').first.click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel.locator(".wd-detail-actions button")).to_have_text(["Chat öffnen", "Jetzt ausführen", "Pausieren"])
        expect(panel.locator(".wd-detail-end")).to_have_text("Watch beenden")
        shot(page, f"watch-{suffix(view)}-{view[0]}")
        assert panel.locator(".wd-detail-more button").evaluate_all("all => all.every(one => one.scrollWidth <= one.clientWidth)")
        assert panel.evaluate(FITS)
        panel.locator('[data-key="task"] .wd-pill').click()
        expect(panel.locator("#wdTaskInput")).to_be_focused()
        shot(page, f"watch-text-{suffix(view)}-{view[0]}")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_a_run_shows_at_scheduled_and_not_in_the_list(browser, phase4_server, view):
    """The ring while it runs, the dot until its result was opened. What the person asked keeps its sign in the list."""
    mine, turn_id = chat_row(8, "Meine Frage"), "1" * 32
    task_ = own(1, "Offene Issues", {"every": "daily", "time": "08:00"}, runs=[ran("running")])

    class Inbox(Doer):
        def routes(self):
            return {**super().routes(), "**/user_status": lambda route: _json(route, {
                "tier": "free", "is_pro": False, "agent_access": True, "ai_consent": True, "connect": {"claude": True, "chatgpt": True}, "inbox": True})}
    doer = Inbox(own=[task_], chats=[CHAT, mine])
    context, page = tasks_app(browser, phase4_server, view, [at_computer(7, "Offene Issues"), at_computer(8, "Meine Frage")], doer, handheld=view[0] < 700)
    try:
        sidebar(page)
        entry = page.locator(".sidebar #viewSwitchWatches")
        sign = entry.locator(".sidebar-tasks-sign")
        expect(sign).to_have_class(re.compile(r"\bspinner\b"))
        expect(sign).to_be_visible()
        expect(entry).to_have_accessible_name("Geplant")
        expect(entry).to_have_accessible_description("Eine geplante Aufgabe läuft gerade")
        expect(row(page, "Offene Issues").locator(".chat-sign")).to_be_hidden()
        expect(row(page, "Meine Frage").locator(".chat-sign.spinner")).to_be_visible()
        assert groups(page)["Arbeitet"] == ["Meine Frage"]
        shot(page, f"geplant-laeuft-{suffix(view)}")
        task_["runs"] = [ran(text="Nichts Neues.")]
        page.evaluate("task => window.__tasks({ tasks: [task] })", at_computer(7, "Offene Issues", "done", turn=turn_id, request="req-7"))
        expect(sign).to_have_class(re.compile(r"\bis-news\b"))
        expect(sign).to_be_visible()
        expect(entry).to_have_accessible_description("Eine geplante Aufgabe hat etwas Neues")
        expect(row(page, "Offene Issues").locator(".chat-sign")).to_be_hidden()
        assert "Für dich" not in groups(page)
        shot(page, f"geplant-fertig-{suffix(view)}")
        # Opened, here or on another device.
        page.evaluate("id => window.__tasks({ gone: [id] })", f"{7:032x}")
        expect(sign).to_be_hidden()
    finally:
        context.close()
