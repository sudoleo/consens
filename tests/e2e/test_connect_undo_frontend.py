"""Taking back what an answer changed in a project, in the built page
(docs/connect.md "Zurücknehmen"). The station checks each signature itself."""
import json

import pytest
from playwright.sync_api import expect
from test_connect_access import FILES, WEBSITE, Station, open_saved, start
from test_connect_frontend import MAC, _json, chat_row, phase4_server, shot, turn, unfold  # noqa: F401 - pytest finds the server here

SIZES = [(1440, 900), (390, 844), (320, 568)]
VIEWS = pytest.mark.parametrize("view", [(*size, look) for size in SIZES for look in ("light", "dark")], ids=lambda view: f"{view[0]}-{view[2]}")
WIDTHS = pytest.mark.parametrize("view", [(*size, "light") for size in SIZES], ids=lambda view: f"{view[0]}")
CHANGED = [{**file, "undo": True} for file in FILES]


class Undoing(Station):
    """`stays`: {path: why} of the files that do not change."""

    def __init__(self, *args, **more):
        super().__init__(*args, **more)
        self.stays, self.undone = {}, []

    def reach(self, route):
        request = route.request
        path = "/" + request.url.split("/connect/d/", 1)[1].split("/", 1)[1]
        if not path.endswith("/undo"):
            return super().reach(route)
        body = json.loads(request.post_data)
        refused = self.check(f"POST {path}", body) or self.refuse.get("undo")
        if refused:
            return _json(route, {"error": "x", **refused}, refused["status"])
        self.undone.append({name: value for name, value in body.items() if name != "proof"})
        if body["back"] == "preview":
            return _json(route, {"last": body["last"], "previous": "", "copy": self.in_copy})
        chat = path.split("/")[3]
        files = [file for file in self.turns[chat][0]["changes"]["files"] if file["path"] in body.get("paths", [file["path"]])]
        return _json(route, {"files": [{"path": file["path"], **({"back": not body["back"], "why": self.stays[file["path"]]} if file["path"] in self.stays
                                                                  else {"back": body["back"]})} for file in files]})


def opened(browser, server, view, files=CHANGED, activity=(), more=0, rewind=False):
    row = chat_row(1, "Kontaktseite umbauen", provider="claude", project={"id": WEBSITE, "name": "website", "access": "folder", "keyed": True})
    answer = turn(1, "Bau die Kontaktseite um.", "Die Kontaktseite hat jetzt ein Formular. Das alte Bild habe ich entfernt.", "claude", changes={"files": files, "more": more})
    answer["agent_settings"]["project"] = {"id": WEBSITE, "name": "website", "access": "folder", "keyed": True}
    answer["agent_activity"] = list(activity)
    station = Undoing(chats=[row], turns={row["id"]: [answer]})
    station.in_copy = rewind == "copy"
    if rewind:
        station.devices[0].update(chats=1, undo=2)
    context, page, _ = start(browser, server, view, station)
    open_saved(page)
    return context, page, station, page.locator(".changed-files")


def test_signed_rewind_from_an_answer(browser, phase4_server):
    context, page, station, _ = opened(browser, phase4_server, (1440, 900, "light"), rewind=True)
    try:
        page.locator(".agent-rewind-pill").first.click(timeout=5000)
        dialog = page.get_by_role("dialog", name="Auf den Stand vor dieser Nachricht zurücksetzen")
        expect(dialog).to_contain_text("Commits")
        expect(dialog.get_by_role("button", name="Nur Gespräch")).to_be_visible()
        expect(dialog.get_by_role("button", name="Dateien und Gespräch")).to_be_visible()
        dialog.get_by_role("button", name="Nur Dateien").click()
        expect(dialog).to_have_count(0)
        expect(page.get_by_text("Dateiänderungen zurückgenommen", exact=True).first).to_be_visible()
        assert station.undone == [{"back": action, "last": f"{1:032x}"} for action in ("preview", "rewind")]
    finally:
        context.close()


def test_rewind_a_copy_does_not_branch_into_unrelated_files(browser, phase4_server):
    context, page, station, _ = opened(browser, phase4_server, (1440, 900, "light"), rewind="copy")
    try:
        page.locator(".agent-rewind-pill").first.click(timeout=5000)
        dialog = page.get_by_role("dialog", name="Auf den Stand vor dieser Nachricht zurücksetzen")
        expect(dialog).to_contain_text("dieser Kopie")
        expect(dialog.get_by_role("button", name="Dateien und Gespräch")).to_have_count(0)
        dialog.get_by_role("button", name="Abbrechen").click()
        assert len(station.undone) == 1
    finally:
        context.close()


def picture(page, name, view):
    page.mouse.move(2, 2)
    shot(page, f"{name}-{view[0]}-{view[2]}")


def fits(page):
    assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    assert page.evaluate("""() => [...document.querySelectorAll('.changed-files button')].every(node => {
        const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; })""")


@VIEWS
def test_an_answer_goes_back_and_comes_again(browser, phase4_server, view):  # noqa: F811
    command = {"id": "s1", "kind": "tool", "status": "succeeded", "name": "vm_exec", "command": "npm test"}
    context, page, station, box = opened(browser, phase4_server, view, activity=[command])
    try:
        turn_all = box.locator(".changed-files-turn")
        expect(turn_all).to_have_text("Zurücknehmen")
        fits(page)
        picture(page, "1-zurueck", view)
        unfold(box)
        rows = box.locator(".changed-files-item")
        deleted = rows.filter(has_text="alt.png").locator(".changed-files-base")
        expect(deleted).to_have_css("text-decoration-line", "line-through")
        before = [rows.nth(n).bounding_box() for n in range(3)]
        turn_all.click()
        expect(box.locator(".changed-files-kind")).to_have_text(["Zurückgenommen"] * 3)
        expect(turn_all).to_have_text("Wiederherstellen")
        expect(turn_all).to_be_focused()
        expect(deleted).to_have_css("text-decoration-line", "none")
        assert [rows.nth(n).bounding_box() for n in range(3)] == before, "nothing jumps"
        expect(box.locator(".changed-files-note")).to_have_text("Was Befehle außerhalb dieses Ordners getan haben, lässt sich nicht zurücknehmen.")
        fits(page)
        picture(page, "2-zurueckgenommen", view)
        turn_all.click()
        expect(box.locator(".changed-files-kind")).to_have_text(["Neu", "Gelöscht"])
        expect(deleted).to_have_css("text-decoration-line", "line-through")
        assert station.undone == [{"back": True}, {"back": False}]
        assert len([line for line in station.signed if line.endswith("/undo")]) == 2
    finally:
        context.close()


@VIEWS
def test_one_file_and_why_one_stays(browser, phase4_server, view):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, view)
    station.stays = {FILES[1]["path"]: "changed"}
    try:
        unfold(box)
        rows = box.locator(".changed-files-item")
        # The picture has no lines to show, but a way back.
        rows.nth(2).locator(".changed-files-file").click()
        # A locator click auto-scrolls even if the field is covering the action.
        def above_field(name):
            button = rows.nth(2).get_by_role("button", name=name)
            expect(button).to_be_visible()
            page.wait_for_function("""button => {
              const field = document.querySelector(".input-section");
              const fade = -parseFloat(getComputedStyle(field, "::before").top);
              const box = button.getBoundingClientRect();
              return box.bottom <= field.getBoundingClientRect().top - fade + 1
                && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            }""", arg=button.element_handle(), timeout=3500)
            return button

        target = above_field("Zurücknehmen").bounding_box()
        page.mouse.click(target["x"] + target["width"] / 2, target["y"] + target["height"] / 2)
        expect(above_field("Wiederherstellen")).to_be_focused()
        assert station.undone == [{"back": True, "paths": [FILES[2]["path"]]}]
        picture(page, "3-eine-datei", view)
        box.locator(".changed-files-turn").click()
        expect(rows.nth(1).locator(".changed-files-stays")).to_have_text("Sie wurde seitdem noch einmal geändert und bleibt deshalb, wie sie ist.")
        expect(box.locator(".changed-files-turn")).to_have_text("Wiederherstellen")
        fits(page)
        picture(page, "4-eine-bleibt", view)
    finally:
        context.close()


@WIDTHS
def test_the_line_says_closed_what_somebody_has_to_know(browser, phase4_server, view):  # noqa: F811
    files = [CHANGED[0], {**CHANGED[1], "replaced": True}, CHANGED[2]]
    context, page, station, box = opened(browser, phase4_server, view, files)
    station.stays = {FILES[0]["path"]: "changed"}
    try:
        line, rows = box.locator(".file-fold"), box.locator(".changed-files-item:visible")
        expect(line).to_have_attribute("aria-expanded", "false")
        expect(rows).to_have_count(0)
        expect(line).to_contain_text("Andere Änderung ersetzt")
        expect(box.locator(".changed-files-turn")).to_be_hidden()
        fits(page)
        picture(page, "6-zu-mit-hinweis", view)
        unfold(box)
        top = line.bounding_box()["y"]
        box.locator(".changed-files-turn").click()
        expect(rows.locator(".changed-files-stays")).to_contain_text("Sie wurde seitdem noch einmal geändert und bleibt deshalb, wie sie ist.")
        if view[0] > 640:
            expect(box.locator(".changed-files-standing")).to_have_text("2 zurückgenommen")
        fits(page)
        line.focus()
        page.keyboard.press("Enter")
        expect(rows).to_have_count(0)
        page.keyboard.press("Enter")
        expect(rows).to_have_count(3)
        expect(line).to_have_attribute("aria-expanded", "true")
        assert line.bounding_box()["y"] == top
    finally:
        context.close()


@WIDTHS
def test_a_list_closed_at_the_end_of_the_page_glides(browser, phase4_server, view):  # noqa: F811
    """Folding shortens the page under a reader at its end; the line must not jump there in one frame."""
    files = [{"path": f"src/{number}.js", "kind": "changed", "added": 1, "removed": 0, "lines": True} for number in range(12)]
    context, page, _, box = opened(browser, phase4_server, view, files)
    try:
        page.set_viewport_size({"width": view[0], "height": 520})
        unfold(box)
        page.mouse.move(view[0] / 2, 200)
        page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_function("() => window.scrollY > 40")
        page.wait_for_timeout(300)
        jumped = page.evaluate("""() => { const line = document.querySelector('.file-fold'), top = () => line.getBoundingClientRect().top, before = top();
            line.click(); return Math.abs(top() - before); }""")
        assert jumped < 2, jumped
        expect(box.locator("[data-disclosing]")).to_have_count(0)
        expect(box.locator(".changed-files-item:visible")).to_have_count(0)
    finally:
        context.close()


@WIDTHS
def test_it_waits_for_the_answer_that_works_there(browser, phase4_server, view):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, view)
    station.refuse["undo"] = {"status": 409, "code": "folder_busy", "chat": "b" * 32, "title": "Preise anpassen"}
    try:
        unfold(box)
        box.locator(".changed-files-turn").click()
        expect(box.locator(".changed-files-note")).to_have_text("„Preise anpassen“ arbeitet noch in diesem Ordner. Versuch es danach noch einmal.")
        expect(box.locator(".changed-files-turn")).to_have_text("Zurücknehmen")
        picture(page, "5-wartet", view)
        # The computer goes off, and the page says that instead.
        station.refuse["undo"] = {"status": 503, "code": "device_offline"}
        box.locator(".changed-files-turn").click()
        expect(box.locator(".changed-files-note")).to_contain_text("ist nicht erreichbar")
    finally:
        context.close()


def test_a_browser_nobody_allowed_is_allowed_first(browser, phase4_server):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, (1440, 900, "light"))
    try:
        unfold(box)
        station.known = ""
        page.evaluate("id => App.connectAccess.refresh(id, { force: true })", MAC)
        box.locator(".changed-files-turn").click()
        expect(page.locator("dialog[open]")).to_be_visible()
        assert not station.undone
    finally:
        context.close()


def test_new_files_of_a_project_can_be_taken_back_though_the_answer_shows_them(browser, phase4_server):  # noqa: F811
    files = [{"path": "angebot.csv", "kind": "added", "added": 4, "removed": 0, "lines": True, "undo": True}]
    share = {"id": "s1", "kind": "tool", "status": "succeeded", "name": "vm_share_file", "path": "angebot.csv"}
    context, _, _, box = opened(browser, phase4_server, (1440, 900, "light"), files, [share])
    try:
        expect(box.locator(".changed-files-turn")).to_have_text("Zurücknehmen")
    finally:
        context.close()
