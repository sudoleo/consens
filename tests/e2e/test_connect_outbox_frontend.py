"""What a waiting message knows of itself (static/js/connect-outbox.js), in the
built page: the folder it was written for, whose it is and which chat it begins.
"""
import pytest
from playwright.sync_api import expect
from test_connect_access import BUDGET as HOUSE
from test_connect_access import FOLDERS, WEBSITE, Station, access_menu
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DESKTOP, MAC, OPUS, PHONE, open_app, phase4_server, pick, shot, suffix, turn)
from test_connect_offline_frontend import BEGUN, WAITING, Away, read_chat, records, write

ROW = CHATS[0]["id"]
# `__dead`: the network leads nowhere, and the browser believes that it is online.
# `__held`: what the computer says to a message is long on its way.
LINE = r"""(() => { const inner = window.fetch;
  window.fetch = async (url, options) => {
    if (window.__dead && /\/connect\/d\//.test(String(url))) throw new TypeError('Failed to fetch');
    const said = await inner(url, options);
    if (window.__held && /\/agent$/.test(String(url))) await window.__held;
    return said;
  }; })();"""
IN_WEBSITE, IN_HOUSE = {"id": WEBSITE, "access": "folder", "auto": True}, {"id": HOUSE, "access": "folder", "auto": True}


class Desk(Away, Station):
    """A computer whose program knows folders and that can be switched off."""


def desk(browser, server, view=DESKTOP, computer=None):
    computer = computer or Desk(chats=[dict(row) for row in CHATS])
    context, page = open_app(browser, server, computer, view, before=BEGUN + LINE, handheld=view[0] < 700,
                             extra=lambda page: page.context.expose_function("__begin", computer.begin))
    pick(page, OPUS)
    page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
    return context, page, computer


def work_in(page, folder):
    access_menu(page).locator(f'[data-key="folder:{folder}"]').click()


def begun(computer, count=1):
    """What the computer began, once it is that much."""
    return [(body["question"], body.get("project")) for body in computer.begun] if len(computer.begun) >= count else None


def arrives(page, computer, count=1):
    for _ in range(100):
        if len(computer.begun) >= count:
            break
        page.wait_for_timeout(50)
    page.wait_for_timeout(300)
    return begun(computer, count)


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
@pytest.mark.parametrize("after", ["nothing else", "another folder"])
def test_a_first_message_without_network_keeps_its_folder(browser, phase4_server, view, after):
    context, page, computer = desk(browser, phase4_server, view)
    try:
        work_in(page, WEBSITE)
        context.set_offline(True)
        write(page, "Wo steht der Rabatt?")
        expect(page.locator(WAITING)).to_contain_text("Wartet auf die Verbindung")
        if after == "another folder":
            work_in(page, HOUSE)
            expect(page.locator("#composerAccess")).to_have_text(FOLDERS[1]["name"])
        context.set_offline(False)
        assert arrives(page, computer) == [("Wo steht der Rabatt?", IN_WEBSITE)]
        expect(page.locator("#composerAccess")).to_have_text("website")
        shot(page, f"postausgang-ordner-{suffix(view)}")
        # What was picked in the meantime is for the next new chat.
        assert page.evaluate("id => App.connectAccess.known(id, '')", MAC) == (IN_HOUSE if after == "another folder" else IN_WEBSITE)
    finally:
        context.close()


@pytest.mark.parametrize("seen", [True, False], ids=["seen", "with-the-click"])
def test_a_message_to_a_computer_that_is_away_stays_in_the_folder_of_its_chat(browser, phase4_server, seen):
    project = {"id": WEBSITE, "name": "website", "access": "folder"}
    context, page, computer = desk(browser, phase4_server, computer=Desk(
        chats=[{**CHATS[0], "project": project}, *map(dict, CHATS[1:])], turns={ROW: [turn(7, "Wo steht der Preis?", "In price.js.", plan="claude")]}))
    try:
        read_chat(page, words="In price.js.")
        if seen:
            computer.switch(page, False)
        else:
            computer.devices[0]["online"] = False
        write(page, "Und der Rabatt?")
        expect(page.locator(WAITING)).to_contain_text("Wartet auf deinen Computer")
        # What the next new chat begins with is no matter of this message.
        page.locator("#newRunButton").click()
        page.evaluate("([id, folder]) => App.connectAccess.choose('folder', folder, id)", [MAC, FOLDERS[1]])
        computer.switch(page, True)
        assert arrives(page, computer) == [("Und der Rabatt?", {**IN_WEBSITE, "auto": False})]
        assert page.evaluate("id => App.connectAccess.known(id, '')", MAC) == IN_HOUSE
    finally:
        context.close()


def test_a_waiting_message_stays_editable_if_full_auto_was_enabled_elsewhere(browser, phase4_server):
    project = {"id": "", "name": "", "access": "own"}
    context, page, computer = desk(browser, phase4_server, computer=Desk(
        chats=[{**CHATS[0], "project": project}, *map(dict, CHATS[1:])], turns={ROW: [turn(7, "Wo steht der Preis?", "In price.js.", plan="claude")]}))
    try:
        read_chat(page, words="In price.js.")
        computer.switch(page, False)
        write(page, "Und der Rabatt?")
        row = page.locator(WAITING)
        expect(row).to_contain_text("Wartet auf deinen Computer")
        computer.chats[0]["project"] = {**project, "auto": True, "keyed": True}
        computer.switch(page, True)
        expect(row).to_contain_text("Nicht gesendet")
        row.get_by_role("button", name="Wartende Nachricht ändern").click()
        expect(page.locator("#questionInput")).to_have_value("Und der Rabatt?")
        expect(row).to_have_count(0)
        assert not computer.begun
    finally:
        context.close()


def test_a_first_message_that_meets_a_dead_line_keeps_its_folder(browser, phase4_server):
    context, page, computer = desk(browser, phase4_server)
    try:
        work_in(page, WEBSITE)
        page.evaluate("() => { window.__dead = true; }")
        write(page, "Wo steht der Rabatt?")
        expect(page.locator(WAITING)).to_contain_text("Wartet auf die Verbindung", timeout=15000)
        work_in(page, HOUSE)
        page.evaluate("() => { window.__dead = false; window.dispatchEvent(new Event('online')); }")
        assert arrives(page, computer) == [("Wo steht der Rabatt?", IN_WEBSITE)]
    finally:
        context.close()


@pytest.mark.parametrize("next_one", ["account-b", None], ids=["another-account", "nobody"])
@pytest.mark.parametrize("where", ["new", "chat"])
def test_what_is_on_its_way_when_the_session_ends_stays_with_its_account(browser, phase4_server, where, next_one):
    # Like Connect's bookmarkMeta, a computer with access levels identifies even its own chat folder.
    chats = [dict(row, project={"id": "", "name": "", "access": "own"}) for row in CHATS]
    context, page, computer = desk(browser, phase4_server, computer=Desk(
        chats=chats, turns={ROW: [turn(7, "Wo steht der Preis?", "In price.js.", plan="claude")]}))
    try:
        if where == "chat":
            read_chat(page, words="In price.js.")
        context.set_offline(True)
        write(page, "Mein Geheimnis")
        expect(page.locator(WAITING)).to_contain_text("Wartet auf die Verbindung")
        page.evaluate("() => { window.__held = new Promise(resolve => { window.__go = resolve; }); }")
        context.set_offline(False)
        assert [words for words, _ in arrives(page, computer)] == ["Mein Geheimnis"]
        # Whoever comes next has a computer of their own.
        computer.chats.clear()
        page.evaluate("uid => window.__switchE2EUser(uid)", next_one)
        page.wait_for_function("uid => App.connect.user() === (uid || '')", arg=next_one)
        page.evaluate("() => window.__go()")
        page.wait_for_timeout(500)
        kept = "() => [sessionStorage, localStorage].flatMap(store => Object.entries(store)).filter(entry => entry.join().includes('Geheimnis')).map(([key]) => key)"
        assert page.evaluate(kept) == []
        assert records(page, "outbox") == []
        assert page.evaluate("() => App.runRegistry.list().length") == 0
        expect(page.locator(WAITING)).to_have_count(0)
        expect(page.locator("body")).not_to_contain_text("Mein Geheimnis")
        assert "Mein Geheimnis" not in page.locator("#questionInput").input_value()
    finally:
        context.close()
