"""A conversation that changes sides (docs/connect.md "Ein Gespräch wechselt die
Seite"), both ways, as one person sees it: the built page, the app with its
Firestore emulator and the program with its fake plan (chat_seam_server.py). To
"recall" both sides answer with what they were told. No provider is reached.
"""
import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_chat_seam_real import PICK, READY, SLOW, attach, off, on, page, pick, saved, settled as at_rest, shown_id, world  # noqa: F401
from test_connect_checks_real import ask

SHOTS = os.environ.get("HANDOFF_SHOTS", "")
SEAM = "#threadHistory .thread-seam"
NOTICE = "#agentComposerNotice"
LAST = f"""() => {{ const seam = document.querySelector('{SEAM}'), turn = seam.parentElement;
  const answer = turn.querySelector('.thread-history-answer').getBoundingClientRect();
  return seam === turn.lastElementChild && !turn.nextElementSibling && answer.bottom <= seam.getBoundingClientRect().top; }}"""
QUESTIONS = "#threadHistory .thread-history-question"
# The fake refuses at once. The same words sent again within this time are the second click of a double click (run-registry.js claimStartAction).
SAME_GESTURE = 500


def snap(page, name):
    if SHOTS:
        page.screenshot(path=str(Path(SHOTS) / f"{name}.png"))


def settled(page):
    """A message that changes sides begins a moment after its click, with the last answer still on the page; and
    the same words sent again right after a failure count as the second click of a double click (claimStartAction)."""
    at_rest(page)
    page.wait_for_timeout(500)
    at_rest(page)


def begin(page, own, *questions):
    page.locator("#newRunButton").click()
    pick(page, own)
    for question in questions:
        ask(page, question)
        settled(page)
    return shown_id(page)


def answer(page):
    return page.locator("#agentAnswerBody")


@pytest.mark.parametrize("own", [False, True], ids=["from consens", "from the computer"])
def test_the_other_side_knows_what_was_said_and_the_way_back_stands_there(page, own):
    page.locator("#newRunButton").click()
    pick(page, own)
    attach(page, "eggs.txt")
    ask(page, "How long do eggs take?")
    settled(page)
    ask(page, "And with a file soft ones?")
    settled(page)
    first = shown_id(page)

    page.locator("#questionInput").fill("Please recall")
    pick(page, not own)
    # The conversation stays, the words too, and it says what Send does.
    expect(page.locator(QUESTIONS)).to_have_count(1)
    expect(page.locator("#questionInput")).to_have_value("Please recall")
    expect(page.locator(NOTICE)).to_contain_text("geht dieses Gespräch mit und wird bei consens.io gespeichert" if own else "geht dieses Gespräch mit zu MacBook Pro und Claude")
    snap(page, f"vor-dem-senden-{'computer' if own else 'consens'}")
    page.locator("#agentComposerAction").click()
    dialog = page.locator("#appConfirmDialog[open]")
    expect(dialog).to_contain_text("Diese Dateien kommen mit")
    expect(dialog).to_contain_text("eggs.txt")
    expect(dialog.locator(".confirm-cancel")).to_be_hidden()
    dialog.locator(".confirm-accept").click()
    assert shown_id(page) == first
    expect(page.locator("#questionInput")).to_have_value("Please recall")
    page.locator("#sendButton").click()
    settled(page)
    expect(answer(page)).to_contain_text("Told: How long do eggs take? / And with a file soft ones?")
    second = shown_id(page)
    assert second != first and second.startswith("pc_") is not own
    expect(page.locator(QUESTIONS)).to_have_count(2)
    expect(page.locator(SEAM)).to_have_count(1)
    assert page.evaluate(LAST) is True, "under the last answer from there"
    expect(page.locator(SEAM)).to_contain_text("Weitergeführt von MacBook Pro" if own else "Weitergeführt von consens.io")
    expect(page.locator(NOTICE)).to_be_hidden()
    expect(page.locator(QUESTIONS).first).to_contain_text("eggs.txt")
    if not own:
        expect(answer(page)).to_contain_text("Files: eggs-")
    snap(page, f"danach-{'computer' if own else 'consens'}")

    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(READY, timeout=30000)
    expect(page.locator(QUESTIONS)).to_have_count(2, timeout=20000)
    expect(page.locator(SEAM)).to_have_count(1)
    page.locator(f"{SEAM} button").click()
    page.wait_for_function("id => App.runRegistry.getSelectedConversationIdentity()?.bookmarkId === id", arg=first)
    expect(page.locator(QUESTIONS)).to_have_count(1)
    expect(page.locator(SEAM)).to_have_count(0)


def test_confirm_the_original_request_and_the_gap_before_sending_a_long_history(page):
    begin(page, True, "Starting point")
    page.evaluate("""() => {
      const historyTurns = Array.from({length: 120}, (_, i) => ({
        turn_id: String(i + 1).padStart(32, "0"), question: "Question " + (i + 1),
        consensus: "Answer " + (i + 1), status: "completed", agent_settings: {label: "Test"}
      }));
      historyTurns[0].question = 'Only quote "make". Do not edit.';
      historyTurns[119].consensus = "a".repeat(220000) + "End of report";
      window.plannedTransfer = App.chatHandoff.prepare({basis: {chatId: App.agentChat.openChat()}, historyTurns},
        {to: "", current: () => true});
    }""")
    dialog = page.locator("#appConfirmDialog[open]")
    expect(dialog).to_contain_text("Prüfe den ursprünglichen Auftrag")
    expect(dialog).to_contain_text('Only quote "make". Do not edit.')
    expect(dialog).to_contain_text("Ältere Nachrichten bleiben")
    dialog.locator(".confirm-accept").click()
    assert page.evaluate("""async () => {
      const {full} = await window.plannedTransfer;
      return [full.sent.length, full.more, full.sent[0].question, full.sent.at(-1).question,
              full.sent.at(-1).answer.endsWith("End of report")];
    }""") == [100, True, 'Only quote "make". Do not edit.', "Question 120", True]


def test_back_again_goes_on_in_the_chat_it_came_from(page):
    first = begin(page, False, "Plan a garden")
    pick(page, True)
    ask(page, "Which soil?")
    settled(page)
    second = shown_id(page)
    pick(page, False)
    ask(page, "Please recall")
    settled(page)
    assert shown_id(page) == first
    expect(answer(page)).to_contain_text("Told: Plan a garden / Which soil?")
    expect(page.locator(QUESTIONS)).to_have_count(2)
    # Only what came from the computer has its line, now and after a reload.
    expect(page.locator(SEAM)).to_have_count(1)
    expect(page.locator(SEAM)).to_contain_text("MacBook Pro")
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(READY, timeout=30000)
    expect(page.locator(QUESTIONS)).to_have_count(2, timeout=20000)
    expect(page.locator(SEAM)).to_have_count(1)
    # Something happened there meanwhile: it goes on in a new chat, with all of it.
    saved(page, second)
    page.wait_for_timeout(500)
    pick(page, False)
    ask(page, "recall it all")
    settled(page)
    assert shown_id(page) not in (first, second)
    expect(answer(page)).to_contain_text("Told: Plan a garden / Which soil?")


def test_a_message_written_while_an_answer_runs_takes_the_whole_of_it_along(page):
    first = begin(page, False, "Start here")
    ask(page, "slow one")
    expect(answer(page)).to_contain_text(SLOW)
    pick(page, True)
    page.locator("#questionInput").fill("Please recall")
    page.locator("#sendButton").click()
    expect(answer(page)).to_contain_text("Told: Start here / slow one", timeout=40000)
    settled(page)
    assert shown_id(page) != first
    expect(page.locator(QUESTIONS)).to_have_count(2)


@pytest.mark.parametrize("permanent", [False, True], ids=["retry", "omit after confirmation"])
def test_only_the_unconfirmed_file_is_sent_again_before_the_first_question(page, permanent):
    page.locator("#newRunButton").click()
    pick(page, False)
    for name in ("left.txt", "right.txt"):
        attach(page, name)
        ask(page, f"Keep {name}")
        settled(page)
    source = shown_id(page)
    pick(page, True)
    attempts = []

    def upload(route):
        if route.request.method != "PUT":
            return route.continue_()
        attempts.append((route.request.url, route.request.headers["x-file-name"]))
        if attempts[-1][1] == "right.txt" and (permanent or len(attempts) <= 2):
            return route.fulfill(status=409, json={"code": "refused"})
        return route.continue_()

    page.route("**/connect/d/*/files/*/*", upload)
    page.locator("#questionInput").fill("Please recall")
    page.locator("#sendButton").click()
    settled(page)
    expect(page.locator("#questionInput")).to_have_value("Please recall")
    assert shown_id(page) == source
    expect(page.locator("body")).to_contain_text("fehlt noch die Bestätigung")
    assert sorted(name for _, name in attempts) == ["left.txt", "right.txt"]
    page.wait_for_timeout(SAME_GESTURE)
    page.locator("#sendButton").click()
    if permanent:
        dialog = page.locator("#appConfirmDialog[open]")
        expect(dialog).to_contain_text("Ohne diese Dateien senden?")
        expect(dialog).to_contain_text("right.txt")
        expect(dialog).not_to_contain_text("left.txt")
        dialog.locator(".confirm-accept").click()
    settled(page)
    expect(answer(page)).to_contain_text("Told: Keep left.txt / Keep right.txt")
    assert shown_id(page).startswith("pc_")
    assert len(attempts) == 3 and attempts[-1][1] == "right.txt" and attempts[-1] in attempts[:2]
    assert len({url.rsplit("/", 1)[0] for url, _ in attempts}) == 1


def test_two_presses_and_a_computer_that_goes_away_make_one_chat_or_none(page, world):
    first = begin(page, False, "Buy a bike")
    chats = "() => document.querySelectorAll('#bookmarksContainer .bookmark').length"
    before = page.evaluate(chats)
    pick(page, True)
    page.locator("#questionInput").fill("Which one?")
    page.evaluate("() => { const send = document.querySelector('#sendButton'); send.click(); send.click(); }")
    settled(page)
    assert page.evaluate(chats) == before + 1
    saved(page, first)
    page.wait_for_timeout(500)
    pick(page, True)
    page.locator("#questionInput").fill("And a helmet?")
    off(world[1])
    try:
        page.locator("#sendButton").click()
        settled(page)
        expect(page.locator("#questionInput")).to_have_value("And a helmet?")
        assert shown_id(page) == first
        expect(page.locator(SEAM)).to_have_count(0)
        assert page.evaluate(chats) == before + 1
        snap(page, "computer-weg")
        # Its own model goes on right here.
        pick(page, False)
        page.wait_for_timeout(SAME_GESTURE)
        page.locator("#sendButton").click()
        settled(page)
        assert shown_id(page) == first
        expect(answer(page)).to_contain_text("from consens.")
    finally:
        on(world[1])
        page.wait_for_function(READY, timeout=60000)


PLACE = "/Users/erika/kunde-mueller/src/pay.js on 192.168.0.12"
SHARE = """async ([chat, turn, body]) => { const token = await window.auth.currentUser.getIdToken();
  const response = await fetch(`/agent/chats/${chat}/turns/${turn}/share-result`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}) }); return response.status; }"""


def test_an_answer_from_the_computer_is_shared_the_same_way_after_the_move(page):
    begin(page, False, f"Look at {PLACE}")
    pick(page, True)
    ask(page, "Please recall")
    settled(page)
    expect(answer(page)).to_contain_text("kunde-mueller")
    pick(page, False)
    ask(page, "Thanks")
    settled(page)
    pill = page.locator("#threadHistory .thread-history-turn").nth(1).locator(".agent-share-pill")
    dialog = page.locator("#shareModal[open]")
    # Right after the move and when the chat is opened again: the same words, the same link.
    links = []
    for again in (False, True):
        if again:
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function(READY, timeout=30000)
            expect(page.locator(QUESTIONS)).to_have_count(2, timeout=20000)
        for width, height in ((390, 844), (1440, 900)) if again else ((1440, 900),):
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(300)
            pill.scroll_into_view_if_needed()
            pill.click()
            expect(dialog.locator(".plan-share-question")).to_have_text("Please recall")
            shown = dialog.locator(".plan-share-answer")
            expect(shown).to_contain_text("Told: Look at …/pay.js on ….")
            assert not re.search("erika|mueller|192.168", dialog.inner_text(), re.I)
            page.wait_for_timeout(400)
            if again:
                snap(page, f"teilen-nach-umzug-{width}")
            if (width, again) == (390, True):
                page.keyboard.press("Escape")
                expect(dialog).to_have_count(0)
        dialog.locator("#shareConfirmBtn").click()
        expect(dialog.locator("#shareUrlInput")).to_have_value(re.compile("/s/"))
        links.append(dialog.locator("#shareUrlInput").input_value())
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
    assert links[0] == links[1]
    text = page.evaluate("path => fetch(path).then(response => response.text())", "/s/" + links[0].split("/s/")[1])
    assert "not by consens.io" in text or "nicht bei consens.io" in text
    assert "/pay.js" in text and not re.search("erika|mueller|192.168", text, re.I) and '"author"' not in text
    # A page that shows nothing first gets no link.
    chat, turn = page.evaluate("() => { const run = App.runRegistry.getSelectedConversationBasis(); return [run.chatId, run.historyTurns[1].turn_id || run.historyTurns[1].id]; }")
    assert page.evaluate(SHARE, [chat, turn, None]) == 409


def test_an_answer_of_consens_stays_one_right_after_the_move(page):
    begin(page, False, "How long do eggs take?")
    pick(page, True)
    ask(page, "Thanks")
    settled(page)
    page.locator("#threadHistory .agent-share-pill").first.click()
    dialog = page.locator("#shareModal[open]")
    expect(dialog.locator("#shareConfirmBtn")).to_be_enabled()
    expect(dialog.locator("#shareDialogError")).to_be_hidden()
    expect(dialog.locator(".plan-share-page")).to_have_count(0)
    dialog.locator("#shareConfirmBtn").click()
    expect(dialog.locator("#shareUrlInput")).to_have_value(re.compile("/s/"))


def accept_missing_files(page):
    dialog = page.locator("#appConfirmDialog[open]")
    expect(dialog).to_contain_text("Die Dateiliste ist nicht verfügbar")
    dialog.locator(".confirm-accept").click()


def test_a_chat_of_a_computer_that_is_away_goes_on_at_consens(page, world):
    first = begin(page, True, "Name the cat")
    off(world[1])
    try:
        page.wait_for_function("() => App.connect.devices()[0].online === false", timeout=30000)
        pick(page, False)
        ask(page, "Please recall")
        page.locator("#appConfirmDialog[open] .confirm-cancel").click()
        assert shown_id(page) == first
        expect(page.locator("#questionInput")).to_have_value("Please recall")
        expect(page.locator(SEAM)).to_have_count(0)
        page.wait_for_timeout(SAME_GESTURE)
        page.locator("#sendButton").click()
        accept_missing_files(page)
        settled(page)
        expect(answer(page)).to_contain_text("Told: Name the cat")
        assert not shown_id(page).startswith("pc_")
    finally:
        on(world[1])
        page.wait_for_function(READY, timeout=60000)


@pytest.mark.parametrize("own", [False, True], ids=["from consens", "from the computer"])
def test_a_temporary_chat_stays_temporary(page, own):
    page.locator("#newRunButton").click()
    page.evaluate("() => App.temporaryChat.arm(true)")
    pick(page, own)
    ask(page, "A secret")
    settled(page)
    chats = "() => document.querySelectorAll('#bookmarksContainer .bookmark').length"
    before = page.evaluate(chats)
    pick(page, not own)
    if own:
        expect(page.locator(NOTICE)).to_contain_text("Es bleibt dort temporär")
    ask(page, "Please recall")
    settled(page)
    expect(answer(page)).to_contain_text("Told: A secret")
    assert page.evaluate("() => [Boolean(App.temporaryChat.current()?.chatId), document.body.classList.contains('temporary-chat')]") == [True, True]
    assert page.evaluate(chats) == before
    expect(page.locator(f"{SEAM} button")).to_have_count(0)


def test_an_older_program_gets_a_new_chat_as_before(page):
    first = begin(page, False, "Older one")
    page.evaluate("""() => { const { connect } = App, own = connect.carries;
      App.connect = Object.freeze({ ...connect, carries: id => !id && own(id) }); }""")
    page.locator("#questionInput").fill("On my plan")
    pick(page, True)
    assert not shown_id(page), "a new chat"
    expect(page.locator("#questionInput")).to_have_value("On my plan")
    page.locator("#sendButton").click()
    settled(page)
    assert shown_id(page) != first
    expect(page.locator(QUESTIONS)).to_have_count(0)


def ask_consens(page):
    card = page.locator("#agentPlanCard")
    # Two ways stand open; with both plans connected this one is behind the word.
    card.get_by_role("button", name="Mehr dazu").click()
    card.get_by_role("button", name=re.compile("consens-Modell")).click()


def test_the_card_of_a_used_up_plan_takes_the_conversation_along(page):
    begin(page, True, "Compare two phones")
    ask(page, "limit reached now")
    settled(page)
    ask_consens(page)
    expect(page.locator("#questionInput")).to_have_value("limit reached now")
    expect(page.locator(NOTICE)).to_contain_text("gespeichert")
    snap(page, "limit-karte")
    page.locator("#questionInput").fill("Please recall")
    page.locator("#sendButton").click()
    settled(page)
    expect(answer(page)).to_contain_text("Told: Compare two phones / limit reached now")

    # Used up before it answered at all: the conversation goes on where it was.
    first = begin(page, False, "Where to in May?")
    page.evaluate(PICK.replace("plan:claude", "plan:chatgpt"), True)
    ask(page, "limit reached now")
    settled(page)
    assert shown_id(page).startswith("pc_")
    ask_consens(page)
    page.wait_for_timeout(SAME_GESTURE)
    page.locator("#sendButton").click()
    settled(page)
    assert shown_id(page) == first
    expect(page.locator(QUESTIONS)).to_have_count(1)
    expect(page.locator(SEAM)).to_have_count(0)
