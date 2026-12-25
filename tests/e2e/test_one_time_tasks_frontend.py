"""One-time tasks (interval "once") in the built app: the dialog that makes
one, the list and the panel."""
import json

import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, PHONE, PHONE_DARK, _iso, _json, midday, open_app, phase4_server, shot, suffix  # noqa: F401 - pytest finds the server here
from test_plan_schedules_frontend import WATCHES, Planner, at, watch

NARROW = (320, 568, "light")
EVERY = ["once", "hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly"]


def once(number, words, **more):
    return watch(number, words, **{"interval": "once", "run_date": "2099-03-04", "run_time": "09:00", "timezone": midday(), "next_run_at": at(hours=2), "own_chat": True, "runs": 0, "last_run": None, "looks": [], **more})


def over(number, words, ended, summary=""):
    return once(number, words, status="done", ended=ended, next_run_at=None, unread=True, last_run={"at": _iso(hours=-number), "outcome": "finding" if ended == "ran" else ended, "summary": summary})


ALL = [*WATCHES, once(3, "Erinnere mich an den Anruf beim Zahnarzt."), over(4, "Such mir ein Hotel in Lissabon für Mitte März.", "ran", "Drei Hotels passen, am besten liegt das in der Alfama."),
       over(5, "Fass die Haushaltsdebatte von heute Abend zusammen.", "missed")]


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK, NARROW], ids=lambda view: f"{suffix(view)}-{view[0]}")
def test_one_is_made_shown_and_deleted(browser, phase4_server, view):
    watches, sent, name = [dict(item) for item in ALL], [], f"{suffix(view)}-{view[0]}"

    def answer(route):
        request = route.request
        if request.method == "POST":
            sent.append(json.loads(request.post_data))
            watches.append(once(6, sent[-1]["task"], run_date=sent[-1]["run_date"], run_time=sent[-1]["run_time"], next_run_at=at(days=3)))
            return _json(route, {"watch": watches[-1]})
        return _json(route, {"watches": watches, "intervals": EVERY[1:], "active_count": 2, "active_limit": 20, "once": {"active_count": 1, "active_limit": 20}})

    def gone(route):
        sent.append("stop")
        ended = next(item for item in watches if item["id"] == "w3")
        ended.update(status="done", ended="user", next_run_at=None)
        return _json(route, {"watch": ended})

    def routes(page):
        page.route("**/agent/watches", answer)
        page.route("**/agent/watches?*", answer)
        page.route("**/agent/watches/w3/stop", gone)
    context, page = open_app(browser, phase4_server, Planner(tasks=[], sources=[]), view, path="/app/watches", extra=routes, handheld=view[0] < 700)
    try:
        rows = page.locator(".aw-row")
        expect(rows).to_have_count(5)
        expect(rows.filter(has_text="Haushaltsdebatte")).to_contain_text("konnte")
        shot(page, f"einmalig-liste-{name}")
        page.locator("#watchDashNew").click()
        sheet = page.locator("dialog.watch-sheet[open]")
        sheet.locator(".wc-task").fill("Schau, ob der Zug am Freitag pünktlich fährt.")
        sheet.locator(".wc-row-when").click()
        expect(sheet.locator("form.wc")).to_have_count(1)
        sheet.locator('[data-interval="once"]').click()
        expect(sheet.locator("input.wc-time")).to_have_count(2)
        shot(page, f"einmalig-wann-{name}")
        assert sheet.locator(".wc-segment:visible").evaluate_all("all => all.every(one => one.scrollWidth <= one.clientWidth)")
        sheet.locator(".wc-done").click()
        expect(sheet.locator("form.wc")).to_have_count(1)
        expect(sheet.locator(".wc-row-goal")).to_be_hidden()
        expect(sheet.locator("#watchSheetTitle")).to_have_text("Neue Aufgabe")
        shot(page, f"einmalig-neu-{name}")
        assert sheet.evaluate("one => one.scrollWidth <= one.clientWidth")
        sheet.locator(".wc-start").click()
        expect(rows).to_have_count(6)
        assert (sent[0]["interval"], sent[0]["goal"]) == ("once", "")
        rows.filter(has_text="Zahnarzt").locator(".aw-open").click()
        panel = page.locator("dialog.wd-detail[open]")
        expect(panel.locator(".wd-detail-actions button")).to_have_text(["Jetzt ausführen", "Aufgabe löschen"])
        shot(page, f"einmalig-aufgabe-{name}")
        panel.get_by_role("button", name="Aufgabe löschen").click()
        question = page.locator("dialog[open]", has_text="Diese Aufgabe löschen?")
        question.get_by_role("button", name="Aufgabe löschen").click()
        expect(rows.filter(has_text="Zahnarzt")).to_have_count(0)
        assert sent[-1] == "stop"
    finally:
        context.close()
