"""Two chats of one project write to each other: the built page, the app with
its Firestore emulator and the program (docs/connect.md, "Chats schreiben
sich"). Only the words of the two plans (tests/connect/scripted.mjs) are
written down here.
"""
import json

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DARK, DESKTOP, PHONE, suffix
from test_connect_git_real import begin, ended
from test_connect_real import serving, until

from tests.e2e_worker import port

PORT = port(8048)
RELEASE = "Bereite das Release 2.4 vor."
RELEASED = "Das Release 2.4 ist vorbereitet. Es fehlt noch das Ergebnis der Tests."
TESTS = "Lass alle Tests laufen und sag dem Release Bescheid."
TESTED = "Alle 214 Tests sind grün. Der Chat mit dem Release weiß Bescheid."
GREEN = "Alle 214 Tests sind grün, auch die für den neuen Preis. Von mir aus kann das Release raus."
GOES_ON = "Damit fehlt nichts mehr. Ich habe das Ergebnis in die Notizen zum Release geschrieben."
BUILD = "Bau die App für das Release."
BUILT = "Die App ist gebaut, mit der neuen Versionsnummer."
NUMBER = "Sag dem anderen Chat die neue Versionsnummer."
NUMBERED = "Der andere Chat kennt jetzt die Versionsnummer."
IS_NOW = "Die Version heißt jetzt 2.4.1."
READ = "Schau nach, woran die anderen Chats arbeiten."
HAS_READ = "Im anderen Chat wird gerade das Release vorbereitet."
# A chat at work belongs to its run, one that is over to the selection.
AT = "() => App.runRegistry.visible()?.bookmark?.id || App.runRegistry.getSelectedConversationIdentity()?.bookmarkId"


def at(page, chat=None):
    if chat:
        page.wait_for_function(f"id => !App.runRegistry.opening() && ({AT})() === id", arg=chat)
    return page.evaluate(AT)


@pytest.fixture()
def served(tmp_path):
    empty_account()
    script, shop = tmp_path / "script", tmp_path / "shop"
    script.mkdir()
    shop.mkdir()
    (shop / "README.md").write_text("# Rösterei\n", encoding="utf-8")

    def says(chat=""):
        """The words, once the other chat has an id to write to."""
        own = chat.split("_", 2)[-1]
        (script / "script.json").write_text(json.dumps({"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
            {"ask": RELEASE, "answer": RELEASED}, {"ask": GREEN, "answer": GOES_ON},
            {"ask": TESTS, "answer": TESTED, "uses": [["message_chat", {"chat_id": own, "message": GREEN}]]},
            {"ask": BUILD, "answer": BUILT, "steps": [{"command": "npm run build", "prints": "vite building…\n", "output": "✓ built\n"}]},
            {"ask": NUMBER, "answer": NUMBERED, "uses": [["message_chat", {"chat_id": own, "message": IS_NOW}]]},
            {"ask": READ, "answer": HAS_READ, "uses": [["list_chats", {}], ["read_chat", {"chat_id": own}]]},
        ]}), encoding="utf-8")

    says()
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all") as (base, log):
        computer = Computer(base, script, CONSENS_TEST_FOLDER=str(shop))
        try:
            yield base, computer, says
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def another(page, words):
    """A new chat in the same folder."""
    page.evaluate("() => document.querySelector('#newRunButton').click()")
    page.wait_for_function("() => !App.runRegistry.getSelectedConversationIdentity()?.bookmarkId")
    page.evaluate("() => { const id = App.connect.devices()[0].id; App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0], id); }")
    ask(page, words)


def steps(page):
    """The steps of the answer, open."""
    activity = page.locator("#agentAnswer .agent-activity").first
    if not activity.evaluate("node => node.open ?? node.querySelector('details')?.open ?? false"):
        activity.locator("summary").first.click()
    return activity


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_a_chat_that_is_over_goes_on_with_what_another_one_writes(browser, served, view):
    base, computer, says = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, RELEASE)
    ended(page, "Es fehlt noch das Ergebnis der Tests")
    release = at(page)
    says(release)

    another(page, TESTS)
    ended(page, "weiß Bescheid")
    tests = at(page)
    assert tests != release
    until(lambda: [turn for turn in computer.turns() if turn.get("consensus") == GOES_ON or turn.get("assistant_response") == GOES_ON])

    # What went out stands where it was written, behind one line.
    wrote = steps(page).locator("details", has_text=f"Hat an „{RELEASE}“ geschrieben").last
    wrote.locator("summary").last.click()
    expect(wrote).to_contain_text(GREEN)
    snap(page, f"chats-1-geschrieben-{tag}")
    wrote.get_by_role("button", name=f"„{RELEASE}“ öffnen").click()

    # There one line says whose message it is, no bubble: nobody could take it for the person's.
    at(page, release)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Damit fehlt nichts mehr", timeout=10_000)
    letter = page.locator("#threadAsk .chat-letter:visible", has_text=f"Aus dem Chat „{TESTS}“")
    expect(letter).to_have_count(1)
    expect(page.locator("#threadAsk .thread-ask-bubble")).to_be_hidden()
    letter.locator("summary").click()
    expect(letter).to_contain_text(GREEN)
    expect(page.locator("#threadAsk")).not_to_contain_text("Message from another chat")
    snap(page, f"chats-2-angekommen-{tag}")

    # The same after a reload, from what the computer kept.
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("() => window.App?.connect?.devices?.()[0]?.providers.claude?.state === 'ready'", timeout=30_000)
    page.evaluate("id => window.openBookmark(id)", release)
    at(page, release)
    expect(letter).to_have_count(1)
    letter.locator("summary").click()
    letter.get_by_role("button", name=f"„{TESTS}“ öffnen").click()
    at(page, tests)
    expect(page.locator("#agentAnswerBody")).to_contain_text("weiß Bescheid")
    assert page.failures == []
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_running_answer_reads_it_and_says_whose_it_is(browser, served, view):
    base, computer, says = served
    page, tag = begin(browser, base, view, None), suffix(view)
    ask(page, BUILD)
    expect(page.locator("#agentAnswer")).to_contain_text("npm run build", timeout=20_000)
    build = at(page)
    says(build)
    another(page, NUMBER)
    page.get_by_role("button", name="In eigener Kopie").click()
    ended(page, "kennt jetzt die Versionsnummer")

    used = [json.loads(line) for line in (computer.folder / "used").read_text(encoding="utf-8").splitlines()]
    assert [(one["failed"], "at work and reads your message" in one["text"]) for one in used] == [(False, True)]

    if view is PHONE:
        page.evaluate("id => window.openBookmark(id)", build)
    else:
        page.locator(f'#bookmarksContainer .bookmark[data-id="{build}"]').click()
    at(page, build)
    snap(page, f"chats-3-waehrend-{tag}")
    computer.let("step")
    ended(page, "Die App ist gebaut")
    letter = page.locator(".chat-letter:visible", has_text=f"Aus dem Chat „{NUMBER}“")
    expect(letter).to_have_count(1)
    letter.locator("summary").click()
    expect(letter).to_contain_text(IS_NOW)
    snap(page, f"chats-4-gelesen-{tag}")
    # Read within that answer, so nothing begins afterwards.
    page.wait_for_timeout(1500)
    assert len(computer.turns()) == 2
    assert page.failures == []
    page.context.close()


def test_what_a_chat_looked_up_in_the_others(browser, served):
    base, _computer, says = served
    page = begin(browser, base, DESKTOP, None)
    ask(page, RELEASE)
    ended(page, "Es fehlt noch das Ergebnis der Tests")
    says(at(page))
    another(page, READ)
    ended(page, "wird gerade das Release vorbereitet")
    activity = steps(page)
    expect(activity).to_contain_text("Hat sich die anderen Chats im Projekt angesehen")
    expect(activity).to_contain_text(f"Hat den Chat „{RELEASE}“ gelesen")
    snap(page, "chats-5-nachgelesen")
    page.context.close()
