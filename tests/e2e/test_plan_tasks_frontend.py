"""Tasks the user's own plan does at set times on their computer
(docs/connect.md, "Über das eigene Abo planen") in the built app: the one
dialog that makes them, the list, the panel and the card of a chat.

The computer is `Doer`: it keeps the tasks as connect/planned.mjs does, and
checks each signature that program asks for.
"""
import json

import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, MAC, PHONE, PHONE_DARK, VIEWS, _iso, _json, chat_row, device, midday, open_app, phase4_server, shot, suffix, turn  # noqa: F401 - pytest finds the server here
from test_plan_schedules_frontend import WATCHES, Planner, at, open_page, plan_rows

NARROW = (320, 568, "light")
WIDE = (1440, 900, "light")
ALL = pytest.mark.parametrize("view", [DESKTOP, DARK, WIDE, PHONE, PHONE_DARK, NARROW], ids=lambda view: f"{suffix(view)}-{view[0]}")
CHAT = chat_row(7, "Offene Issues")
OPUS = "plan:claude:opus"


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
        if path == "/planned":
            known = own(0, body["text"].split("\n")[0], body["when"], id=body["id"], prompt=body["text"], project=body["project"], only_news=body.get("only_news", False), check=body.get("check"), folder="website" if body["project"]["id"] else "", chat=body.get("chat", ""))
            self.own.append(known)
        elif path.endswith("/run"):
            known["runs"] = [{**ran("running"), "due": None}, *known["runs"]]
        else:
            known.update({name: value for name, value in body.items() if name in ("when", "enabled", "project", "only_news", "mail", "telegram")})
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
        shot(page, f"abo-abgeschaltet-{name}")
        page.keyboard.press("Escape")
        plan_rows(page).filter(has_text="Rezept").locator(".aw-open").click()
        expect(panel.locator(".wd-detail-actions button")).to_have_text(["Jetzt ausführen", "Pausieren", "Löschen"])
        panel.get_by_role("button", name="Pausieren").click()
        expect(panel.get_by_role("button", name="Fortsetzen")).to_be_focused()
        panel.get_by_role("button", name="Jetzt ausführen").click()
        expect(panel.locator(".wd-detail-status")).to_have_text("Läuft gerade")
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
        shot(page, f"abo-aufgabe-{name}")
        mail = panel.get_by_role("switch", name="E-Mail")
        mail.click()
        expect(mail).to_have_attribute("aria-checked", "false")
        assert doer.asked_for[-1] == ("PATCH", f"/planned/{ISSUES['id']}", {"mail": False})
        shot(page, f"abo-mitteilungen-{name}")
        # On a phone it slides in from the side first.
        assert panel.evaluate("""async one => {
            await Promise.all(one.getAnimations({ subtree: true }).map(each => each.finished.catch(() => {})));
            return one.scrollWidth <= one.clientWidth;
        }""")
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


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_the_empty_page_leads_to_it(browser, phase4_server, view):
    context, page = open_page(browser, phase4_server, Doer(), view, watches=[])
    try:
        link = page.get_by_role("button", name="Etwas nach Zeitplan vom eigenen Abo erledigen lassen")
        expect(link).to_be_visible()
        shot(page, f"leer-{suffix(view)}")
        link.click()
        expect(page.locator("dialog.watch-sheet[open] #watchSheetTitle")).to_have_text("Neue Aufgabe")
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
        expect(panel.locator(".wd-detail-actions button")).to_have_text(["Chat öffnen", "Jetzt ausführen", "Pausieren", "Watch beenden"])
        shot(page, f"watch-{suffix(view)}-{view[0]}")
        assert panel.locator(".wd-detail-more button").evaluate_all("all => all.every(one => one.scrollWidth <= one.clientWidth)")
        assert panel.evaluate("one => one.scrollWidth <= one.clientWidth")
        panel.locator('[data-key="task"] .wd-pill').click()
        expect(panel.locator("#wdTaskInput")).to_be_focused()
        shot(page, f"watch-text-{suffix(view)}-{view[0]}")
    finally:
        context.close()
