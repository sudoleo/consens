"""An AI that needs the whole computer asks for it in its chat
(static/js/connect-more.js): one click and the same chat goes on."""
import pytest
from playwright.sync_api import expect
from test_connect_access import FILES, FOLDERS, Station, changed, fits, open_saved, picture, start
from test_connect_frontend import DARK, PHONE, VIEWS, chat_row, frame, phase4_server, turn  # noqa: F401 - pytest finds the server here

REASON = "Deine Fotos liegen unter ~/Bilder, also außerhalb des Ordners dieses Chats."


def asked_for(browser, server, view, *, history=False, extra_routes=None, **more):
    project = {**FOLDERS[0], "access": "folder", "keyed": True}
    row = chat_row(1, "Kontaktseite mit Fotos", provider="claude", project=project)
    answer = turn(1, "Nimm meine Urlaubsfotos dafür.", "Die Seite steht. An die Fotos komme ich noch nicht heran.", "claude",
                  changes=changed(), access_wanted={"access": "all", "reason": REASON})
    answer["agent_settings"]["project"] = project
    if history:
        answer["assistant_response"] = answer["consensus"] = ("Ein Abschnitt der Antwort.\n\n" * 36) + answer["consensus"]
    station = Station(chats=[row], turns={row["id"]: [answer]}, **more)
    context, page, _ = start(browser, server, view, station, extra=extra_routes)
    open_saved(page, ".access-wanted")
    return context, page, station


@pytest.mark.parametrize("view,reading", [(DARK, False), (PHONE, False), (DARK, True)])
def test_allowing_access_follows_only_from_the_end(browser, phase4_server, view, reading):
    context, page, station = asked_for(browser, phase4_server, view, history=True, most="folder" if reading else "all")
    try:
        page.locator(".chat-scroll-latest").click()
        page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY <= 1")
        page.locator(".access-wanted").get_by_role("button", name="Erlauben und weitermachen").click()
        if reading:
            expect(page.locator(".access-wanted [role=status]")).to_contain_text("MacBook Pro")
            page.mouse.move(700, 310)
            page.evaluate("document.addEventListener('scrollend', () => window.finishedWheel = true, {once:true})")
            page.mouse.wheel(0, -800)
            page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY > 700", timeout=3000)
            page.wait_for_function("() => window.finishedWheel", timeout=3000)
            # The live answer becomes a history entry. Measure the same line in the viewport.
            before = page.evaluate("""() => {
                window.readingLine = [...document.querySelectorAll('#agentAnswerBody p')].find(p => p.getBoundingClientRect().top > 100);
                return readingLine.getBoundingClientRect().top;
            }""")
            station.most, station.asking = "all", ""
        page.wait_for_function("() => window.__asked?.length", timeout=20_000)
        frame(page, "accepted", chat_id=page.evaluate("window.__asked.at(-1).body.chat_id"), turn_id="d" * 32)
        frame(page, "delta", text="Weiter geht es.\n\n" * 16 + "Letzte Zeile.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Letzte Zeile.")
        if reading:
            expect(page.locator(".chat-scroll-latest")).to_be_visible()
            assert abs(page.evaluate("readingLine.getBoundingClientRect().top") - before) <= 1
        else:
            page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY <= 1", timeout=3000)
            expect(page.locator(".chat-scroll-latest")).to_be_hidden()
    finally:
        context.close()


@VIEWS
def test_sending_a_followup_removes_the_offer_from_history(browser, phase4_server, view):
    context, page, _ = asked_for(browser, phase4_server, view)
    try:
        expect(page.locator(".access-wanted")).to_be_visible()
        page.locator("#questionInput").fill("Bleib für die nächste Frage in diesem Ordner.")
        page.locator("#sendButton").click()
        page.wait_for_function("() => (window.__asked || []).length > 0")
        expect(page.locator(".access-wanted")).to_have_count(0)
        assert page.evaluate("window.__asked.at(-1).body.project.access") == "folder"
    finally:
        context.close()


@VIEWS
def test_one_click_and_the_same_chat_goes_on(browser, phase4_server, view):  # noqa: F811
    context, page, station = asked_for(browser, phase4_server, view)
    try:
        card = page.locator(".access-wanted")
        expect(card).to_contain_text("Claude braucht Zugriff auf den ganzen Computer")
        expect(card).to_contain_text(REASON)
        picture(page, "20-mehr-zugriff", view)
        assert fits(page)
        order = page.evaluate("""() => { const all = [...document.querySelectorAll('#agentAnswer *')];
          return ['.changed-files', '.access-wanted', '.agent-watch-pill-row, .agent-evidence-links'].map(one => all.findIndex(node => node.matches(one))); }""")
        assert -1 not in order and order == sorted(order), order
        chat = page.evaluate("() => App.agentChat.openChat()")
        asked = page.evaluate("() => (window.__asked || []).length")
        card.get_by_role("button", name="Erlauben und weitermachen").click()
        page.wait_for_function("before => (window.__asked || []).length > before", arg=asked)
        body = page.evaluate("() => window.__asked.at(-1).body")
        assert chat.endswith(body["chat_id"])
        assert body["project"]["access"] == "all" and body["raises"] is True and "proof" in body, body
        expect(page.locator(".access-wanted:visible")).to_have_count(0)
        assert '"all"' not in page.evaluate("() => JSON.stringify({ ...localStorage })"), "the yes is for this chat, not for the next new ones"
    finally:
        context.close()


@VIEWS
def test_the_computer_is_asked_where_it_never_said_yes(browser, phase4_server, view):  # noqa: F811
    context, page, station = asked_for(browser, phase4_server, view, most="folder")
    try:
        card = page.locator(".access-wanted")
        card.get_by_role("button", name="Erlauben und weitermachen").click()
        expect(card.get_by_role("status")).to_contain_text("MacBook Pro")
        page.wait_for_timeout(300)
        picture(page, "20b-mehr-zugriff-am-computer", view)
        assert station.asking == "access" and fits(page)
        expect(card.get_by_role("button", name="Erlauben und weitermachen")).to_be_disabled()
        asked = page.evaluate("() => (window.__asked || []).length")
        station.most, station.asking = "all", ""
        page.wait_for_function("before => (window.__asked || []).length > before", arg=asked, timeout=20_000)
        assert page.evaluate("() => window.__asked.at(-1).body.project.access") == "all"
    finally:
        context.close()
