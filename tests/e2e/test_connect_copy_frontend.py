"""A chat in its own copy of a project, in the built page (docs/connect.md "Ein
Chat in eigener Kopie"). The station checks each signature itself."""
import json

import pytest
from playwright.sync_api import expect
from test_connect_access import FILES, WEBSITE, FOLDERS, open_saved
from test_connect_frontend import MAC, OPUS, _iso, _json, chat_row, device, frame, open_app, phase4_server, pick, settled, turn, unfold  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import TASKS, task
from test_connect_undo_frontend import Undoing, VIEWS, WIDTHS, picture

PROJECT = {"id": WEBSITE, "name": "website", "access": "folder", "keyed": True}
OTHER = "Preise anpassen"
CONSENT = {"copy": "a" * 16, "seen": "b" * 64}
LACKS = [{**file, "seen": "s"} for file in FILES]


class Copying(Undoing):
    """`lacks`: what the project does not have. `takes`: what a click brings over ({path: why} stays)."""

    def __init__(self, **more):
        super().__init__({**device(), "access": 1, "copies": 2}, **more)
        self.missing = False
        self.lacks, self.stays, self.taken, self.commits, self.unsaved, self.asked_for = [], {}, None, 0, None, []

    def reach(self, route):
        path = "/" + route.request.url.split("/connect/d/", 1)[1].split("/", 1)[1]
        if path.endswith("/folder"):
            return _json(route, {"here": not self.missing, "missing": self.missing, "branch": ""})
        if path.endswith("/look"):
            return _json(route, {"path": FILES[0]["path"], "kind": "changed", "from": "12 12", "cut": False, "lines": [["-", "  <h1>Kontakt</h1>"], ["+", "  <h1>Schreib uns</h1>"]]})
        if path.endswith("/changes") and "/turns/" not in path:
            return _json(route, {"files": self.lacks, "left": 0, "own": True, "missing": self.missing, "commits": self.commits, **({"taken": self.taken} if self.taken else {})})
        if "/copy/" not in path:
            return super().reach(route)
        body, step = json.loads(route.request.post_data), path.rsplit("/", 1)[1]
        refused = self.check(f"POST {path}", body) or self.refuse.get(step)
        if refused:
            return _json(route, {"error": "x", **refused}, refused["status"])
        self.asked_for.append((step, {name: value for name, value in body.items() if name != "proof"}))
        if step == "replace":
            if not self.missing:
                return _json(route, {"code": "folder_gone", "error": "x"}, 409)
            project = {**PROJECT, "copy": True}
            if not body.get("sure") or any(body.get(k) != v for k, v in CONSENT.items()):
                return _json(route, {"code": "copy_missing", "error": "x", **CONSENT, "project": project}, 409)
            self.missing = False
            return _json(route, {"status": "success", "project": project})
        if step == "drop":
            if self.unsaved and (not body.get("sure") or any(body.get(k) != self.unsaved.get(k, v) for k, v in CONSENT.items())):
                return _json(route, {"error": "x", "code": "copy_unsaved", **CONSENT, **self.unsaved}, 409)
            return _json(route, {"status": "success", "project": PROJECT})
        if step == "back":
            self.lacks, self.taken = LACKS, None
            return _json(route, {"files": [{"path": file["path"], "back": True} for file in LACKS]})
        said = [{"path": file["path"], "done": False, "why": self.stays[file["path"]]} if file["path"] in self.stays else {"path": file["path"], "done": True} for file in self.lacks]
        self.taken = {"id": "a" * 32, "files": [{"path": one["path"], "kind": "changed"} for one in said if one["done"]]}
        self.lacks = [file for file in self.lacks if file["path"] in self.stays]
        return _json(route, {"files": said})


def begun(browser, server, view, station=None, working=()):
    """A new chat in the folder, while `working` goes on there."""
    station = station or Copying(chats=[chat_row(7, OTHER, provider="claude", project=PROJECT)])
    context, page = open_app(browser, server, station, view, handheld=view[0] < 700, before=f"window.__firstTasks = {json.dumps(list(working))};" + TASKS)
    pick(page, OPUS)
    page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
    page.evaluate("([id, folder]) => App.connectAccess.choose('folder', folder, id)", [MAC, FOLDERS[0]])
    return context, page, station


def works():
    return task(7, OTHER, works_in=WEBSITE)


def opened(browser, server, view, lacks, *, files=FILES, **more):
    row = chat_row(1, "Kontaktseite umbauen", provider="claude", project={**PROJECT, "copy": True})
    answer = turn(1, "Bau die Kontaktseite um.", "Die Kontaktseite hat jetzt ein Formular. Das alte Bild habe ich entfernt.", "claude", changes={"files": files, "more": 0})
    answer["agent_settings"]["project"] = {**PROJECT, "copy": True}
    station = Copying(chats=[row], turns={row["id"]: [answer]})
    station.lacks = lacks
    for name, value in more.items():
        setattr(station, name, value)
    context, page = open_app(browser, server, station, view, handheld=view[0] < 700, before=TASKS)
    page.wait_for_function("id => App.connectAccess.of(id)", arg=MAC)
    page.evaluate("id => App.connectAccess.refresh(id)", MAC)
    open_saved(page, "#connectPanelButton")
    expect(page.locator(".several-missing")).to_have_count(1)
    expect(page.locator(".several-missing button, .changed-files")).to_have_count(0)
    return context, page, station, page.locator(".several-missing")


@WIDTHS
def test_the_file_history_stays_in_the_panel(browser, phase4_server, view):  # noqa: F811
    context, page, station, _ = opened(browser, phase4_server, view, LACKS, files=[{**file, "undo": True} for file in FILES])
    try:
        page.locator("#connectPanelButton").click()
        panel = page.locator("#connectPanel")
        panel.get_by_text("Dateien nach Antwort", exact=True).click()
        box = panel.locator(".changed-files")
        unfold(box)
        expect(box.locator(".changed-files-item")).to_have_count(3)
        expect(box.locator(".changed-files-turn")).to_be_visible()
        expect(box).to_contain_text("kontakt.html")
        expect(page.locator(".changed-files")).to_have_count(1)
        fits(page)
        picture(page, "dateien-rechts", view)
        box.locator(".changed-files-turn").click()
        expect(box.locator(".changed-files-kind")).to_have_text(["Zurückgenommen"] * 3)
        box.locator(".changed-files-turn").click()
        expect(box.locator(".changed-files-turn")).to_have_text("Zurücknehmen")
        assert station.undone == [{"back": True}, {"back": False}]
    finally:
        context.close()


def review(page):
    page.locator("#connectPanelButton").click()
    panel = page.locator("#connectPanel")
    panel.get_by_role("button", name="3 Dateien noch nicht im Projekt").click()
    return panel


def fits(page):
    panel = page.locator("#connectPanel")
    if panel.is_visible():
        panel.evaluate("el => Promise.all([...el.querySelectorAll('.connect-panel-level')].flatMap(level => level.getAnimations().map(anim => anim.finished.catch(() => null))))")
    # A phone's innerWidth grows with a page that is too wide.
    assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    assert page.evaluate("""() => [...document.querySelectorAll('#connectPanel button, #agentComposerNotice button')].filter(node => node.offsetParent && !node.closest("[inert]")).every(node => {
        const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; })""")


def write(page, words="Bau die Kontaktseite um."):
    page.locator("#questionInput").click()
    page.locator("#questionInput").fill(words)
    page.locator("#sendButton").click()


def check_automatic(page):
    page.locator("#composerAccess").click()
    menu = page.locator("#connectPlaceMenu")
    settled(menu)
    switch = menu.get_by_role("switch", name="In eigener Kopie")
    expect(switch).to_have_count(0)
    menu.locator(f'[data-key="folder:{WEBSITE}"]').click()


@VIEWS
def test_another_writer_leaves_the_choice_to_the_computer(browser, phase4_server, view):  # noqa: F811
    context, page, _ = begun(browser, phase4_server, view, working=[works()])
    try:
        notice = page.locator("#agentComposerNotice")
        write(page)
        page.wait_for_function("() => Boolean(window.__frame)")
        body = page.evaluate("() => window.__asked[0].body")
        assert (body["auto_workspace"], body["project"]) == (True, {"id": WEBSITE, "access": "folder"})
        assert "own_copy" not in body
        expect(notice).to_be_hidden()
        assert page.evaluate("() => window.__asked.length") == 1
        fits(page)
        frame(page, "accepted", chat_id=body["chat_id"], turn_id="t1", status="accepted")
        expect(page.locator("#composerAccess")).to_have_text("website")
        picture(page, "2-laeuft", view)
    finally:
        context.close()


def test_the_computer_decides_again_for_every_message_in_the_project(browser, phase4_server):  # noqa: F811
    context, page, station = begun(browser, phase4_server, (1440, 900, "light"), working=[works()])
    try:
        check_automatic(page)
        write(page)
        page.wait_for_function("() => Boolean(window.__frame)")
        body = page.evaluate("() => window.__asked[0].body")
        assert "own_copy" not in body
        answer = turn(1, "Bau die Kontaktseite um.", "Fertig.", "claude", changes={"files": FILES, "more": 0})
        frame(page, "final", response="Fertig.", chat_id=body["chat_id"], turn_id=answer["id"], turn=answer, bookmark_meta=chat_row(1, "Kontakt", provider="claude", id=body["chat_id"], project=PROJECT))
        page.evaluate("() => { window.__end(); window.__frame = null; }")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Fertig.")
        write(page, "Und die Farben?")
        page.wait_for_function("() => window.__asked.length === 2")
        assert "own_copy" not in page.evaluate("() => window.__asked[1].body")
        assert page.evaluate("() => window.__asked[1].body.auto_workspace") is True
        assert len([line for line in station.signed if line == "POST /agent"]) == 0, "the stand-in for the stream answers these"
    finally:
        context.close()


@pytest.mark.parametrize("copy", [True, False])
def test_the_answer_holds_for_that_chat_alone(browser, phase4_server, copy):  # noqa: F811
    context, page, station = begun(browser, phase4_server, (1440, 900, "light"), working=[works()])
    try:
        check_automatic(page)
        # The clock stands: another message is no double click, however soon it comes.
        page.evaluate("() => { const now = Date.now(); Date.now = () => now; }")
        write(page)
        page.wait_for_function("() => Boolean(window.__frame)")
        body = page.evaluate("() => window.__asked[0].body")
        assert body["auto_workspace"] is True
        assert "own_copy" not in body
        saved = turn(1, "Bau die Kontaktseite um.", "Fertig.", "claude")
        project = {**PROJECT, **({"copy": True} if copy else {})}
        frame(page, "final", response="Fertig.", chat_id=body["chat_id"], turn_id=saved["id"], turn=saved, bookmark_meta=chat_row(1, "Kontakt", provider="claude", id=body["chat_id"], project=project))
        page.evaluate("() => { window.__end(); window.__frame = null; }")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Fertig.")
        page.evaluate("() => App.agentChat.anotherChat()")
        expect(page.locator("#composerAccess")).to_have_text("website")
        write(page, "Und jetzt die Startseite.")
        page.wait_for_function("() => window.__asked.length === 2")
        assert page.evaluate("() => window.__asked[1].body.auto_workspace") is True
    finally:
        context.close()


@VIEWS
def test_a_new_chat_with_no_competition_skips_the_copy_switch(browser, phase4_server, view):  # noqa: F811
    context, page, _ = begun(browser, phase4_server, view)
    try:
        page.locator("#composerAccess").click()
        menu = page.locator("#connectPlaceMenu")
        settled(menu)
        switch = menu.get_by_role("switch", name="In eigener Kopie")
        expect(switch).to_have_count(0)
        picture(page, "3-menue", view)
        menu.locator(f'[data-key="folder:{WEBSITE}"]').click()
        write(page)
        page.wait_for_function("() => Boolean(window.__frame)")
        assert page.evaluate("() => window.__asked[0].body.auto_workspace") is True
        assert "own_copy" not in page.evaluate("() => window.__asked[0].body")
    finally:
        context.close()


@VIEWS
def test_the_project_gets_the_files_and_gives_them_back(browser, phase4_server, view):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, view, LACKS, commits=2)
    try:
        expect(box).to_be_hidden()
        box = review(page)
        expect(box).to_have_attribute("data-level", "missing")
        expect(box.locator(".agent-changes-item:visible")).to_have_count(3)
        expect(box).to_contain_text("2 Commits bleiben in der Kopie.")
        picture(page, "4b-dateien", view)
        box.get_by_role("button", name="Ins Projekt übernehmen").click()
        expect(box).to_contain_text("3 Dateien sind jetzt im Projekt.")
        back = box.get_by_role("button", name="Übernahme zurücknehmen")
        expect(back).to_be_focused()
        fits(page)
        picture(page, "5-uebernommen", view)
        back.click()
        expect(box.locator(".agent-changes-title")).to_have_text("3 Dateien noch nicht im Projekt")
        assert station.asked_for == [("take", {}), ("back", {"take": "a" * 32})]
        expect(page.locator('#composerAccess [data-level="copy"]')).to_be_visible()
    finally:
        context.close()


@VIEWS
def test_conflicts_and_replacements_stay_inside_the_list(browser, phase4_server, view):  # noqa: F811
    lacks = [{**LACKS[0], "open": "clash"}, {**LACKS[1], "replaces": True}, LACKS[2]]
    context, page, station, box = opened(browser, phase4_server, view, lacks, stays={FILES[0]["path"]: "clash", FILES[2]["path"]: "denied"})
    try:
        expect(box).to_be_hidden()
        box = review(page)
        expect(box).to_have_attribute("data-level", "missing")
        rows = box.locator(".agent-changes-item:visible")
        expect(rows).to_have_count(3)
        expect(rows.nth(0)).to_contain_text("Auch im Projekt geändert")
        expect(rows.nth(1)).to_contain_text("Ersetzt Änderungen im Projekt")
        rows.nth(1).scroll_into_view_if_needed()
        picture(page, "6-ueberschneidung", view)
        box.get_by_role("button", name="Ins Projekt übernehmen").click()
        expect(box).to_contain_text("1 Datei ist jetzt im Projekt.")
        expect(box.locator(".agent-changes-stays")).to_contain_text("schreibgeschützt")
        fits(page)
        head = box.locator(".agent-changes-head").evaluate("""node => { const [title, button] = ['.agent-changes-title', '.agent-changes-action'].map(name => node.querySelector(name).getBoundingClientRect());
            return { apart: title.right <= button.left || title.bottom <= button.top, lines: Math.round(title.height / parseFloat(getComputedStyle(node).lineHeight)) }; }""")
        assert head["apart"] and head["lines"] <= 2, head
        picture(page, "7-eine-bleibt", view)
        # Only what clashes is left: the chat's own AI is asked, on a click.
        station.lacks, station.stays = lacks[:1], {}
        box.locator(".copy-foot:visible").evaluate("node => { while (!node._copy) node = node.parentElement; return App.connectCopy.follow(node, node._copy.spec); }")
        box.get_by_role("button", name="Von der KI zusammenführen lassen").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        assert page.evaluate("() => window.__asked[0].body.question") == "Führe die Änderungen mit denen im Projekt zusammen."
    finally:
        context.close()


@VIEWS
def test_discard_keeps_the_copy_when_the_project_disappears_during_confirmation(browser, phase4_server, view):  # noqa: F811
    context, page, station, _ = opened(browser, phase4_server, view, [], commits=1, unsaved={"files": 0, "git": True})
    try:
        page.locator("#connectPanelButton").click()
        panel = page.locator("#connectPanel")
        panel.get_by_text("Tools und Details").click()
        panel.get_by_role("button", name="Kopie verwerfen").click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_contain_text("Commits oder laufende Git-Vorgänge gibt es vielleicht nur in dieser Kopie.")
        station.refuse["drop"] = {"status": 409, "code": "folder_gone"}
        dialog.get_by_role("button", name="Verwerfen").click()
        expect(page.get_by_text("Connect kann die Ordner nicht vergleichen.", exact=False).first).to_be_visible()
        expect(panel).to_contain_text("Arbeitet in einer eigenen Kopie")
    finally:
        context.close()


@VIEWS
def test_a_copy_goes_when_nobody_needs_it(browser, phase4_server, view):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, view, LACKS, unsaved={"files": 3, "git": False})
    try:
        page.locator("#connectPanelButton").click()
        panel = page.locator("#connectPanel")
        expect(panel).to_contain_text("Arbeitet in einer eigenen Kopie")
        expect(panel).to_contain_text("3 Dateien noch nicht im Projekt")
        picture(page, "8-leiste", view)
        panel.get_by_text("Tools und Details").click()
        panel.get_by_role("button", name="Kopie verwerfen").click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_contain_text("3 Dateien gibt es nur in dieser Kopie. Danach ist das endgültig weg.")
        picture(page, "9-verwerfen", view)
        dialog.get_by_role("button", name="Verwerfen").click()
        expect(panel).not_to_contain_text("eigenen Kopie")
        expect(box.locator(".agent-changes")).to_have_count(0)
        assert station.asked_for == [("drop", {"wait": True}), ("drop", {"sure": True, "wait": True, **CONSENT})]
    finally:
        context.close()


def test_a_replacement_copy_needs_a_new_confirmation_even_with_the_same_count(browser, phase4_server):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, (390, 844, "light"), LACKS, unsaved={"files": 3, "git": False})
    try:
        review(page)
        box = page.locator("#connectPanel .connect-panel-level.is-below")
        box.get_by_role("button", name="Kopie verwerfen").click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_contain_text("3 Dateien gibt es nur in dieser Kopie.")
        station.unsaved.update(copy="c" * 16, seen="d" * 64)
        dialog.get_by_role("button", name="Verwerfen").click()
        expect(dialog).to_contain_text("Dieser Chat hat jetzt eine andere Kopie.")
        dialog.get_by_role("button", name="Abbrechen").click()
        expect(box).to_contain_text("Kopie verwerfen")
        assert station.asked_for == [("drop", {"wait": True}), ("drop", {"sure": True, "wait": True, **CONSENT})]
    finally:
        context.close()


def test_an_unfinished_copy_needs_a_choice_before_resending(browser, phase4_server):  # noqa: F811
    context, page, _, _ = opened(browser, phase4_server, (390, 844, "light"), [])
    try:
        page.evaluate("() => { window.__refuse = { status: 409, code: 'copy_incomplete', error: 'x' }; }")
        write(page, "Und die Startseite.")
        card = page.locator("#agentPlanCard")
        expect(card).to_contain_text("Die Projektkopie wurde nicht fertig")
        expect(page.locator("#questionInput")).to_have_value("Und die Startseite.")
        page.evaluate("() => { window.__refuse = null; }")
        card.get_by_role("button", name="Kopie erstellen und senden").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        body = page.evaluate("() => window.__asked.at(-1).body")
        assert (body.get("own_copy"), body["question"]) == (True, "Und die Startseite.")
        fits(page)
    finally:
        context.close()


@WIDTHS
def test_a_message_without_room_for_a_copy_says_so(browser, phase4_server, view):  # noqa: F811
    context, page, _ = begun(browser, phase4_server, view, working=[works()])
    try:
        page.evaluate("() => App.connectAccess.setCopy(true)")
        page.evaluate("() => { window.__refuse = { status: 409, code: 'copies_full', error: 'x' }; }")
        write(page)
        card = page.locator("#agentPlanCard")
        expect(card).to_contain_text("Es gibt schon zu viele Kopien von Projekten")
        expect(card).not_to_contain_text("Discard")
        expect(page.locator("#questionInput")).to_have_value("Bau die Kontaktseite um.")
        picture(page, "10-zu-viele", view)
        page.evaluate("() => { window.__refuse = null; }")
        page.wait_for_timeout(500)
        card.get_by_role("button", name="Direkt im Projekt arbeiten").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        body = page.evaluate("() => window.__asked.at(-1).body")
        assert ("own_copy" in body, body["question"]) == (False, "Bau die Kontaktseite um.")
        expect(page.locator("#questionInput")).to_have_value("")
    finally:
        context.close()


@VIEWS
def test_replace_a_missing_copy_without_sending_or_switching_to_the_project(browser, phase4_server, view):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, view, [], missing=True)
    try:
        page.locator("#connectPanelButton").click()
        box = page.locator("#connectPanel")
        expect(box).to_contain_text("Die Arbeitskopie fehlt")
        fits(page)
        box.get_by_role("button", name="Neue Kopie erstellen").click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_contain_text("Dieser Chat erhält eine neue Kopie von „website“.")
        expect(dialog).to_contain_text("Bisherige Aufträge bleiben pausiert.")
        expect(dialog).to_contain_text("nicht mehr übernehmen oder rückgängig machen")
        dialog.get_by_role("button", name="Abbrechen").click()
        assert station.asked_for == [("replace", {})]
        panel = page.locator("#connectPanel")
        expect(panel).not_to_contain_text("Kopie verwerfen")
        panel.get_by_role("button", name="Neue Kopie erstellen").click()
        dialog.get_by_role("button", name="Neue Kopie erstellen").click()
        expect(panel).to_contain_text("Arbeitet in einer eigenen Kopie")
        expect(box.locator(".agent-changes")).to_have_count(0)
        assert station.asked_for == [("replace", {}), ("replace", {}), ("replace", {"sure": True, **CONSENT})]
        assert not page.evaluate("() => window.__asked?.length")
    finally:
        context.close()


def test_a_drive_returning_during_confirmation_leaves_the_copy_in_place(browser, phase4_server):  # noqa: F811
    context, page, station, box = opened(browser, phase4_server, (390, 844, "light"), [], missing=True)
    try:
        page.locator("#connectPanelButton").click()
        box = page.locator("#connectPanel")
        box.get_by_role("button", name="Neue Kopie erstellen").click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_be_visible()
        station.missing, station.lacks = False, LACKS
        dialog.get_by_role("button", name="Neue Kopie erstellen").click()
        expect(box).to_contain_text("3 Dateien noch nicht im Projekt")
        assert station.asked_for == [("replace", {}), ("replace", {"sure": True, **CONSENT})]
        assert not page.evaluate("() => window.__asked?.length")
    finally:
        context.close()
