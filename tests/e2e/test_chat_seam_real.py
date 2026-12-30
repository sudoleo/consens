"""A chat at consens and one on the user's own computer beside each other, as one
person uses them: the built page, the app with its Firestore emulator (its agent
runs in full, chat_seam_server.py) and the program with its fake plan
(tests/connect/fake_driver.mjs). No provider is reached.
"""
import json
import re
import subprocess

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import DESKTOP, Computer, ask, empty_account, open_page
from test_connect_real import ROOT, serving
from tests.e2e_worker import port

PORT = port(8048)
# The second word of an answer to "slow", on either side: no answer before it has it.
SLOW = re.compile(r"Hello (0 1|consens-000)")
# What the page knows of its plans stays while the computer is away, so both are asked.
READY = "() => { const one = window.App?.connect?.devices?.()[0]; return one?.online === true && one.providers.claude?.state === 'ready'; }"
PICK = """own => {
  const select = document.querySelector('#agentModelDropdown');
  select.value = [...select.options].find(option => !option.disabled && (own ? option.value.startsWith('plan:claude') : !option.value.startsWith('plan:'))).value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}"""
FIELD = "() => [document.querySelector('#questionInput').value, App.quote.snapshot(), window.pendingAttachments.map(file => file.name)]"


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("seam")
    empty_account()
    try:
        # Independent tabs and reloads in this module share one loopback address.
        # Their combined page loads can exhaust the per-minute /user_status quota.
        with serving(folder, port=PORT, app="chat_seam_server", CONNECT_CHATGPT="all",
                     DISABLE_RATE_LIMIT="1", AGENT_FILES_LOCAL_DIR=str(folder / "files")) as (base, log):
            computer = Computer(base, "")
            try:
                yield base, computer
            finally:
                shown = (computer.home / "log.txt").read_text(encoding="utf-8")
                computer.close()
                print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    finally:
        empty_account()


@pytest.fixture()
def page(browser, world):
    page = open_page(browser, world[0], DESKTOP)
    page.set_default_timeout(15000)
    yield page
    assert page.failures == []
    page.context.close()


def settled(page):
    page.wait_for_function("() => App.runRegistry.visible() && !App.runRegistry.isExecuting(App.runRegistry.visible().runId)", timeout=30000)


def stop(page):
    expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW)
    page.locator("#sendButton").click()
    settled(page)


def attach(page, name):
    page.locator("#attachFileInput").set_input_files({"name": name, "mimeType": "text/plain", "buffer": b"One\nTwo\n"})
    page.wait_for_function("() => window.pendingAttachments.length === 1 && !App.attachments.isImporting()")


def pick(page, own):
    page.wait_for_function("own => [...document.querySelector('#agentModelDropdown').options].some(option => !option.disabled && option.value.startsWith('plan:claude') === own)", arg=own)
    page.evaluate(PICK, own)


def saved(page, chat_id):
    page.evaluate("id => window.openBookmark(id)", chat_id)
    page.wait_for_function("id => !App.runRegistry.opening() && App.runRegistry.getSelectedConversationIdentity()?.bookmarkId === id", arg=chat_id)


def shown_id(page):
    return page.evaluate("() => App.runRegistry.getSelectedConversationIdentity()?.bookmarkId || App.runRegistry.visible()?.bookmark.id")


def off(computer):
    computer.process.terminate()
    computer.process.wait(timeout=15)


def on(computer):
    computer.process = subprocess.Popen(computer.process.args, cwd=ROOT, stdout=computer.log, stderr=computer.log, env=computer.env)


def test_what_stands_in_the_field_goes_along_to_the_other_side(page):
    """The conversation goes too (test_chat_handoff_real.py), here where the chat must stay: a new one begins with the field."""
    pick(page, False)
    ask(page, "How long do eggs take?")
    settled(page)
    first = shown_id(page)
    page.evaluate("() => { App.connect = Object.freeze({ ...App.connect, carries: () => false }); }")
    for own, text, name in ((True, "Write a timer for it", "plan.txt"), (False, "And in general?", "notes.txt")):
        page.locator("#questionInput").fill(text)
        attach(page, name)
        page.evaluate("() => App.quote.set('Hello from')")
        pick(page, own)
        assert page.evaluate(FIELD) == [text, "Hello from", [name]]
        assert not shown_id(page), "a new chat"
        page.locator("#sendButton").click()
        settled(page)
        assert shown_id(page).startswith("pc_") is own
        expect(page.locator("#threadAskAttachments")).to_contain_text(name)
        expect(page.locator("#threadAsk")).to_contain_text("Hello from")
        assert page.evaluate(FIELD) == ["", "", []]
        if own:
            # The list says what was asked, not how a passage is sent.
            expect(page.locator(f'#bookmarksContainer .bookmark[data-id="{shown_id(page)}"] > p')).to_have_text(text)
    saved(page, first)
    assert page.evaluate(FIELD) == ["", "", []], "nothing of it stayed behind"


def test_a_stopped_and_a_failed_answer_read_the_same_after_a_reload(page):
    for own in (False, True):
        page.locator("#newRunButton").click()
        pick(page, own)
        ask(page, "slow one")
        stop(page)
        ask(page, "crash busy")
        settled(page)
        lines = "() => [...document.querySelectorAll('#agentAnswer .agent-activity-title, #threadHistory .agent-activity-title, #threadHistory .agent-review-note')].map(line => line.innerText.replace(/\\d+/g, 'N'))"
        before = page.evaluate(lines)
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function(READY, timeout=30000)
        page.wait_for_function("() => document.querySelectorAll('#threadHistory .thread-history-turn').length === 1 && document.querySelector('#agentAnswer .agent-activity-title')")
        assert page.evaluate(lines) == before
        assert "Response stopped" not in page.locator("#appMain").inner_text()


def test_a_stopped_and_a_failed_message_stand_in_the_chat_opened_again(page):
    for own in (False, True):
        chats = []
        for question in ("The other chat", "The first question"):
            page.locator("#newRunButton").click()
            pick(page, own)
            ask(page, question)
            settled(page)
            chats.append(shown_id(page))
        other, both = chats
        for question in ("slow one", "crash busy"):
            ask(page, question)
            if question == "slow one":
                stop(page)
            settled(page)
            saved(page, other)
            saved(page, both)
            expect(page.locator("#threadAsk")).to_contain_text(question)
        expect(page.locator("#threadHistory .thread-history-question")).to_have_count(2)
        expect(page.locator("#threadHistory")).to_contain_text("slow one")


def test_a_message_stopped_a_moment_ago_stands_in_its_chat(page):
    """The server still counts it as running then: it takes a moment to save its end."""
    for own in (False, True):
        page.locator("#newRunButton").click()
        pick(page, own)
        ask(page, "The other chat")
        settled(page)
        other = shown_id(page)
        page.locator("#newRunButton").click()
        pick(page, own)
        for question in ("slow linger first", "slow second"):
            ask(page, question)
            stop(page)
            chat = shown_id(page)
            saved(page, other)
            saved(page, chat)
            expect(page.locator("#threadAsk")).to_contain_text(question)
            assert not page.evaluate("() => App.runRegistry.visible() && App.runRegistry.isExecuting(App.runRegistry.visible().runId)")
            # And once the server has closed it, with every word it had by then.
            page.wait_for_timeout(2000)
            expect(page.locator("#threadAsk")).to_contain_text(question)
            expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW)
        ask(page, "slow third")
        stop(page)
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function(READY, timeout=30000)
        expect(page.locator("#threadAsk")).to_contain_text("slow third")
        expect(page.locator("#threadHistory .thread-history-question")).to_have_count(2)
        settled_view = "() => { const run = App.runRegistry.visible(); return !run || !App.runRegistry.isExecuting(run.runId); }"
        page.wait_for_function(settled_view)
        expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW)


ENDS = re.compile("from (consens|the fake plan)[.]")
TURNS = """async id => {
  const url = `/bookmarks/${id}/conversation?order=newest&limit=20`, headers = { Authorization: `Bearer ${await auth.currentUser.getIdToken()}` };
  const data = await (await (id.startsWith('pc_') ? App.connect.fetch(url, { headers }) : fetch(url, { headers }))).json();
  return data.turns.map(turn => [turn.question, turn.status]).sort();
}"""


def wait_for_outbox_answer(page, chat, question):
    expect(page.locator("#threadAsk")).to_contain_text(question, timeout=30000)
    expect(page.locator("#agentAnswerBody")).to_contain_text(ENDS, timeout=30000)
    # A fast reply can already be in the saved transcript when the outbox
    # asks for it. In that case there is no live run for this tab to follow.
    page.wait_for_function("""([id, question]) => {
      const reg = App.runRegistry, run = reg.visible(), chat = reg.getSelectedConversationBasis();
      return (!run || !reg.isExecuting(run.runId)) && chat?.bookmarkId === id
        && chat.currentTurn?.question === question && chat.currentTurn.status === "completed";
    }""", arg=[chat, question], timeout=30000)


def wait_for_turns(page, chat, *turns):
    # At consens the reviewers may still be at it: until then the server names it as running.
    page.wait_for_function(f"async ([chat, turns]) => JSON.stringify(await ({TURNS})(chat)) === turns", polling=500, timeout=20000, arg=[
        chat, json.dumps(sorted(turns), separators=(",", ":"))])


def answered_once(page, chat, *stopped):
    """The message after the Stop has its answer, once, and nobody was sent away."""
    wait_for_outbox_answer(page, chat, "And now?")
    wait_for_turns(page, chat, ["And now?", "completed"], *([question, "failed"] for question in stopped))
    expect(page.locator("#agentQueue .is-outbox")).to_have_count(0)
    assert page.locator("#questionInput").input_value() == ""
    expect(page.locator("#appMain")).not_to_contain_text("Nachricht nicht gesendet")


@pytest.mark.parametrize("own", (False, True))
def test_a_message_right_after_a_stop_is_answered(page, own):
    for question in ("slow one", "slow linger"):
        page.locator("#newRunButton").click()
        pick(page, own)
        ask(page, question)
        stop(page)
        ask(page, "And now?")
        assert page.locator("#questionInput").input_value() == ""
        answered_once(page, shown_id(page), question)


def test_a_stop_ends_a_silent_model_at_once(page):
    """At consens. The connection to the provider goes with the Stop, not with its next word."""
    page.locator("#newRunButton").click()
    pick(page, False)
    running = """async id => (await (await fetch(`/bookmarks/${id}/conversation?order=newest&limit=20`,
      { headers: { Authorization: `Bearer ${await auth.currentUser.getIdToken()}` } })).json()).running"""
    for question, words in (("hush", "consens-030"), ("mute", "")):
        ask(page, question)
        page.wait_for_function("() => App.runRegistry.visible()?.metadata.agentTurnId")
        expect(page.locator("#agentAnswerBody")).to_contain_text(words)
        chat = shown_id(page)
        assert page.evaluate(running, chat)["question"] == question
        # Sooner it would be the second click of a double click on Send.
        page.wait_for_timeout(500)
        page.locator("#sendButton").click()
        page.wait_for_function(f"async chat => (await ({running})(chat)) === null", arg=chat, polling=300, timeout=3000)
    ask(page, "And now?")
    answered_once(page, chat, "hush", "mute")


@pytest.mark.parametrize("own", (False, True))
def test_a_message_after_a_stop_that_takes_long_waits_and_can_be_taken_back(page, own):
    page.locator("#newRunButton").click()
    pick(page, own)
    ask(page, "slow stuck")
    stop(page)
    ask(page, "Not this one")
    row = page.locator("#agentQueue .is-outbox")
    expect(row).to_contain_text("Geht raus, sobald der Chat frei ist")
    expect(page.locator("#threadAsk")).to_contain_text("slow stuck")
    expect(page.locator("#agentAnswer")).not_to_contain_text("nicht erfolgreich")
    row.locator(".agent-queue-edit").click()
    expect(row).to_have_count(0)
    expect(page.locator("#questionInput")).to_have_value("Not this one")
    ask(page, "And now?")
    expect(row).to_contain_text("And now?")
    # It is the browser's, not this page's.
    chat = shown_id(page)
    page.reload(wait_until="domcontentloaded")
    expect(row).to_contain_text("And now?", timeout=20000)
    answered_once(page, chat, "slow stuck")


@pytest.mark.parametrize("own", (False, True))
def test_the_first_message_of_a_chat_stopped_and_opened_again_at_once(page, own):
    page.locator("#newRunButton").click()
    pick(page, own)
    ask(page, "slow stuck first")
    stop(page)
    chat = shown_id(page)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(READY, timeout=30000)
    # It is the stopped one from the start, although the server still saves its end.
    expect(page.locator("#threadAsk")).to_contain_text("slow stuck first")
    assert shown_id(page) == chat
    for _ in range(4):
        assert not page.evaluate("() => App.runRegistry.visible() && App.runRegistry.isExecuting(App.runRegistry.visible().runId)")
        page.wait_for_timeout(500)
    expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW, timeout=20000)


def test_one_goes_on_while_the_computer_of_the_other_is_away(page, world):
    _, computer = world
    page.locator("#newRunButton").click()
    pick(page, True)
    ask(page, "Rename the export")
    settled(page)
    desk = shown_id(page)
    page.locator("#newRunButton").click()
    pick(page, False)
    ask(page, "slow everyday question")
    everyday = shown_id(page)
    saved(page, desk)
    page.wait_for_timeout(500)
    ask(page, "slow and test it")
    expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW)
    # The delayed refresh of the first answer can arrive after the next
    # question. Start with an empty copy so an earlier write cannot mask it.
    page.evaluate("""async id => {
      const view = await App.bookmarkUi.latest(id);
      if (view.running?.question !== "slow and test it") throw Error("Expected the follow-up to be running");
      App.connectKept.forget(id);
      App.bookmarkUi.remember(id, view);
    }""", desk)
    for _ in range(50):
        copy = page.evaluate("id => App.connectKept.view(id)", desk)
        if copy:
            break
        page.wait_for_timeout(50)
    assert copy and not copy["running"] and [t["question"] for t in copy["turns"]] == ["Rename the export"]
    assert copy["turns"][0]["status"] == "completed" and copy["turns"][0]["consensus"].strip()
    off(computer)
    try:
        expect(page.locator("#agentAnswerActivity")).to_contain_text("Wartet auf", timeout=20000)
        page.evaluate("id => window.openBookmark(id)", everyday)
        expect(page.locator("#agentAnswerBody")).to_contain_text("from consens.", timeout=25000)
        page.evaluate("id => window.openBookmark(id)", desk)
        ask(page, "And the notes")
        page.wait_for_timeout(1500)
        page.reload(wait_until="domcontentloaded")
        # What was said before stands there although nobody can be asked.
        expect(page.locator("#threadHistory")).to_contain_text("Rename the export", timeout=20000)
        expect(page.locator("#agentAnswerActivity")).to_contain_text("And the notes")
        expect(page.locator("#agentAnswerActivity")).not_to_contain_text("zurückgenommen")
        # Not even when the page comes back on the start screen.
        page.locator("#newRunButton").click()
        page.reload(wait_until="domcontentloaded")
        expect(page.locator("#threadHistory")).to_contain_text("Rename the export", timeout=20000)
    finally:
        on(computer)
    page.wait_for_function(READY, timeout=60000)
    # Interrupted on the computer: the queued question waits for an explicit resume.
    expect(page.locator("#agentPlanCard")).to_be_visible(timeout=30000)
    paused = page.locator('#agentQueue [data-state="paused"]')
    expect(paused).to_have_count(1)
    expect(paused.locator(".agent-queue-text")).to_have_text("And the notes")
    expect(page.locator("#questionInput")).to_have_value("")
    assert all(question != "And the notes" for question, _ in page.evaluate(TURNS, desk))
    paused.locator(".agent-queue-now").click()
    expect(page.locator("#threadAsk")).to_contain_text("And the notes")
    expect(page.locator("#agentAnswerBody")).to_contain_text(ENDS, timeout=30000)
    settled(page)
    assert page.evaluate(TURNS, desk).count(["And the notes", "completed"]) == 1


# One kind of chat per browser: its tabs share six connections to this server
# (HTTP/1.1), and with a chat still open from before they are all taken.
@pytest.mark.parametrize("own", (False, True), ids=("consens", "computer"))
def test_what_a_second_tab_writes_goes_into_the_answer_under_way(page, world, own):
    pick(page, own)
    ask(page, "Two tabs")
    settled(page)
    both = shown_id(page)
    wait_for_turns(page, both, ["Two tabs", "completed"])
    other = page.context.new_page()
    other.goto(f"{world[0]}/app", wait_until="domcontentloaded")
    other.wait_for_function(READY, timeout=30000)
    saved(other, both)
    ask(page, "slow one")
    expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW)
    expect(other.locator("#agentAnswerBody")).to_contain_text(SLOW)
    with other.expect_response(re.compile("/notes$")) as taken:
        ask(other, "And this?")
    assert taken.value.ok
    expect(other.locator("#questionInput")).to_have_value("")
    expect(other.locator("#appMain")).not_to_contain_text("läuft schon eine Antwort")
    # Read in between, or sent as the next message where there was no step to read it.
    where = "#agentAnswerBody" if own else "#threadAsk"
    for tab in (page, other):
        expect(tab.locator(where)).to_contain_text("And this?", timeout=30000)
    for tab in (page, other):
        expect(tab.locator("#agentAnswerBody")).to_contain_text(re.compile(r"from (consens|the fake plan)\."), timeout=30000)
        # The answer of another tab may stand there as the saved chat, without a run of this page.
        tab.wait_for_function("() => { const run = App.runRegistry.visible(); return !(run && App.runRegistry.isExecuting(run.runId)); }")
