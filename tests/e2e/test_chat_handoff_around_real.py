"""What stands around a conversation when it changes sides (docs/connect.md "Ein
Gespräch wechselt die Seite"): its project, what was to go on by itself, a
message that waits, another device. The world of test_chat_handoff_real.py; the
plan's limit fills up again in an hour. No provider is reached.
"""
import json
import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_chat_handoff_real import NOTICE, QUESTIONS, SAME_GESTURE, SEAM, accept_missing_files, answer, begin, settled
from test_chat_seam_real import READY, TURNS, off, on, page, pick, saved, shown_id, stop, wait_for_outbox_answer  # noqa: F401
from test_connect_checks_real import DESKTOP, Computer, ask, empty_account, open_page
from test_connect_frontend import DARK, PHONE_DARK
from test_connect_real import serving
from test_no_network_real import STORED
from tests.e2e_worker import port

PORT = port(8058)
SHOTS = os.environ.get("HANDOFF_SHOTS", "")
VIEWS = (DESKTOP, DARK, PHONE_DARK, (390, 844, "light"), (320, 568, "light"))


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("around")
    empty_account()
    os.environ["CONSENS_TEST_LATER"] = "1"
    try:
        with serving(folder, port=PORT, app="chat_seam_server", CONNECT_CHATGPT="all") as (base, log):
            computer = Computer(base, "")
            try:
                yield base, computer
            finally:
                shown = (computer.home / "log.txt").read_text(encoding="utf-8")
                computer.close()
                print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    finally:
        del os.environ["CONSENS_TEST_LATER"]
        empty_account()


def looks(page, name):
    """In every width nothing sticks out; with HANDOFF_SHOTS also a picture of each."""
    for width, height, scheme in VIEWS:
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme=scheme)
        page.wait_for_timeout(400)
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), width
        if SHOTS:
            page.screenshot(path=str(Path(SHOTS) / f"{name}-{width}-{scheme}.png"))
    page.set_viewport_size({"width": DESKTOP[0], "height": DESKTOP[1]})
    page.emulate_media(color_scheme="light")


def project(page, name, words):
    made = page.evaluate("""async ([name, instructions]) => {
      const { project } = await App.chatProjects.request('POST', '/projects', { name });
      await App.chatProjects.request('PUT', `/projects/${project.id}/instructions`, { instructions });
      return project.id; }""", [name, words])
    page.wait_for_function("id => App.chatProjects.known(id) && App.chatProjects.hasInstructions(id)", arg=made)
    return made


def place(page, chat):
    return page.evaluate("id => App.chatProjects.standsIn(id)", chat)


def beside(browser, world, chat):
    """Another device with this chat open."""
    other = open_page(browser, world[0], DESKTOP)
    other.set_default_timeout(15000)
    saved(other, chat)
    return other


def test_the_new_chat_stands_in_the_same_project_with_its_instructions(page, browser, world):
    italy = project(page, "Italy", "Answer in three sentences.")
    page.evaluate("id => App.chatProjects.newChat(id)", italy)
    pick(page, False)
    ask(page, "Where to in May?")
    settled(page)
    first = shown_id(page)
    other = beside(browser, world, first)
    sent = []
    page.on("request", lambda request: sent.append(json.loads(request.post_data)) if request.method == "POST" and re.search(r"/connect/d/[^/]+/agent$", request.url) else None)
    pick(page, True)
    ask(page, "And with children?")
    # The first message in a project loads what looks after its instructions; until then the answer before is on the page.
    page.wait_for_function("() => App.runRegistry.visible()?.question === 'And with children?'")
    settled(page)
    second = shown_id(page)
    assert second.startswith("pc_") and place(page, second) == italy
    assert (sent[0].get("body") or sent[0])["project_instructions"] == "Answer in three sentences."
    # On the other device both are there, in the project, and the open one is as it was.
    other.wait_for_function("([id, project]) => App.chatProjects.placeOf(id) === project", arg=[second, italy])
    expect(other.locator(f"#bookmarksContainer .bookmark[data-id='{second}']")).to_have_count(1)
    expect(other.locator(SEAM)).to_have_count(0)

    pick(page, False)
    ask(page, "Please recall")
    settled(page)
    assert shown_id(page) == first and place(page, first) == italy
    expect(answer(other)).to_contain_text("Told: Where to in May? / And with children?", timeout=20000)
    expect(other.locator(QUESTIONS)).to_have_count(2)
    expect(other.locator(SEAM)).to_contain_text("MacBook Pro")
    assert other.failures == []
    other.context.close()


def test_a_message_that_waits_for_the_computer_comes_along_and_is_answered_once(page, world):
    first = begin(page, True, "Name the dog")
    off(world[1])
    try:
        page.wait_for_function("() => App.connect.devices()[0].online === false", timeout=30000)
        ask(page, "And the parrot?")
        waits = page.locator("#agentQueue")
        expect(waits).to_contain_text("And the parrot?")
        pick(page, False)
        expect(page.locator(NOTICE)).to_contain_text("gespeichert")
        looks(page, "wartet-und-zieht-um")
        ask(page, "Please recall")
        accept_missing_files(page)
        settled(page)
        expect(answer(page)).to_contain_text("Told: Name the dog")
        expect(page.locator("#questionInput")).to_have_value("And the parrot?")
        expect(waits).to_be_hidden()
    finally:
        on(world[1])
        page.wait_for_function(READY, timeout=60000)
    page.wait_for_timeout(3000)
    saved(page, first)
    expect(page.locator(QUESTIONS)).to_have_count(0)


@pytest.mark.parametrize("away", [False, True])
def test_ordered_ahead_for_the_computer_and_moved_it_is_answered_once(page, world, away):
    """Without a click: the computer goes on by itself. Switched off, it hears of the move when it is back, before it begins."""
    page.wait_for_function("() => App.later.ready('plan-later') && App.connectAccess.of(App.connect.devices()[0].id)?.goesOn !== null")
    always = "on => App.planLater.always(App.connect.devices()[0].id, on)"
    page.evaluate(always, True)
    try:
        first = begin(page, True, "Name the boat")
        ask(page, "refill 10 paint it")
        settled(page)
        expect(page.locator("#agentPlanCard")).to_contain_text(re.compile("Geht um .* weiter"))
        if away:
            off(world[1])
            page.wait_for_function("() => App.connect.devices()[0].online === false", timeout=30000)
        pick(page, False)
        ask(page, "Please recall")
        if away:
            accept_missing_files(page)
        settled(page)
        expect(answer(page)).to_contain_text("Told: Name the boat / refill 10 paint it")
        told = page.get_by_text("Der vorige Chat macht")
        expect(told).to_have_count(1 if away else 0)
        page.wait_for_timeout(11000)
    finally:
        if away:
            on(world[1])
            page.wait_for_function(READY, timeout=60000)
        page.wait_for_timeout(8000)
        page.evaluate(always, False)
    saved(page, first)
    expect(page.locator(QUESTIONS)).to_have_count(1)
    expect(page.locator("#threadAsk")).to_contain_text("refill 10 paint it")
    assert page.failures == []


@pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
@pytest.mark.parametrize("at_once", [False, True], ids=["later", "at-once"])
def test_a_message_without_network_is_asked_once_also_when_the_conversation_changes_sides(page, own, at_once):
    """Without network the conversation stays: what waits goes out where it was written, what was to change sides stays in the field."""
    first = begin(page, own, "Name the cat")
    waits, field, send = page.locator("#agentQueue .is-outbox"), page.locator("#questionInput"), page.locator("#sendButton")
    page.context.set_offline(True)
    ask(page, "And the horse?")
    expect(waits).to_contain_text("And the horse?")
    pick(page, not own)
    field.fill("Please recall")
    page.wait_for_timeout(1000)
    # Closed where this page has not read yet what this browser may do on the computer.
    if own or send.is_enabled():
        send.click()
        expect(page.get_by_text("Das Gespräch konnte nicht mitgenommen werden")).to_be_visible()
        # Two gestures (claimStartAction). Reconnect and the second click still race the outbox.
        page.wait_for_timeout(SAME_GESTURE)
    expect(field).to_have_value("Please recall")
    expect(waits).to_have_count(1)
    page.context.set_offline(False)
    if not at_once:
        wait_for_outbox_answer(page, first, "And the horse?")
        expect(field).to_have_value("Please recall")
    expect(send).to_be_enabled(timeout=30000)
    send.click()
    expect(answer(page)).to_contain_text("Told: Name the cat", timeout=40000)
    settled(page)
    page.wait_for_function(f"async () => !(await ({STORED})()).length", timeout=70000)
    # A receipt can race the switch. It either reached the original chat
    # or came back to the field after the outbox transaction completed.
    page.wait_for_function(f"""async id => document.querySelector('#questionInput').value.includes('And the horse?')
      || document.querySelector('#agentQueue').innerText.includes('And the horse?')
      || (await ({TURNS})(id)).some(([question]) => question === 'And the horse?')""", arg=first, polling=500)
    left = [field.input_value(), page.locator("#agentQueue").inner_text()]
    assert shown_id(page) != first
    stored = [question for question, _ in page.evaluate(TURNS, first)]
    assert sum("And the horse?" in words for words in [*stored, *left]) == 1, (stored, left)
    saved(page, first)
    if "And the horse?" in stored:
        expect(page.locator("#threadAsk")).to_contain_text("And the horse?", timeout=20000)
    asked = [*page.locator(QUESTIONS).all_inner_texts(), page.locator("#threadAsk").inner_text()]
    assert sum("And the horse?" in words for words in [*asked, *left]) == 1, (asked, left)
    assert not any("Please recall" in words for words in [*asked, *left])


@pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
def test_a_message_that_waits_for_a_stopped_answer_comes_along_and_is_answered_once(page, own):
    """The stopped answer takes ten seconds to end. After that nothing begins in the chat it was written in."""
    first = begin(page, own, "Name the horse")
    ask(page, "slow stuck")
    stop(page)
    ask(page, "And the goat?")
    waits, field = page.locator("#agentQueue .is-outbox"), page.locator("#questionInput")
    expect(waits).to_contain_text("And the goat?")
    pick(page, not own)
    ask(page, "Please recall")
    settled(page)
    expect(answer(page)).to_contain_text("Told: Name the horse")
    expect(field).to_have_value("And the goat?")
    expect(waits).to_have_count(0)
    assert shown_id(page) != first
    page.locator("#sendButton").click()
    settled(page)
    expect(page.locator("#threadAsk")).to_contain_text("And the goat?")
    page.wait_for_timeout(10000)
    assert page.evaluate(f"async () => (await ({STORED})()).length") == 0
    saved(page, first)
    expect(page.locator("#threadAsk")).to_contain_text("slow stuck")
    expect(page.locator(QUESTIONS)).to_have_count(1)


def test_what_was_to_go_on_by_itself_does_not_once_the_question_is_asked_elsewhere(page, browser, world):
    """The last one here: the plan stays used up for an hour."""
    offer, coming = re.compile(r"^(Um|Morgen um) .* weitermachen$"), re.compile(r"Geht (um|morgen um) .* weiter")
    first = begin(page, True, "Plan the move")
    other = beside(browser, world, first)
    ask(page, "refill 3600 pack the kitchen")
    card = page.locator("#agentPlanCard")
    card.get_by_role("button", name=offer).click()
    expect(card).to_contain_text(coming)
    expect(other.locator("#agentPlanCard")).to_contain_text(coming)
    pick(page, False)
    # Until Send nothing is taken back.
    expect(card).to_contain_text(coming)
    looks(page, "vorgemerkt-und-zieht-um")
    ask(page, "Please recall")
    settled(page)
    expect(answer(page)).to_contain_text("Told: Plan the move / refill 3600 pack the kitchen")
    expect(other.locator("#agentPlanCard").get_by_role("button", name=offer)).to_be_visible()
    # Above the new message nothing says any more that it goes on by itself.
    expect(page.locator("#threadHistory .plan-card:visible")).to_have_count(0)
    expect(page.locator("#threadHistory")).not_to_contain_text(coming)
    # Why the plan stopped is said where the other model goes on (model-switch.js).
    page.locator("#threadAsk .thread-switch").click()
    expect(page.locator("#threadAsk .thread-switch-detail")).to_contain_text("Dein Claude-Abo ist aufgebraucht")
    expect(page.locator("#threadAsk")).not_to_contain_text(coming)
    looks(page, "umgezogen")
    saved(page, first)
    expect(card.get_by_role("button", name=offer)).to_be_visible()
    assert other.failures == []
    other.context.close()
