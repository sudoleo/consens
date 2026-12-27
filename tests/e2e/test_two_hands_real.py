"""One chat served on two devices in the same moment. One request is held back on
its way until the other device has had its say: the one that comes late counts
nothing, says so, and what was typed is never lost and never goes out twice.
"""
import re
from contextlib import contextmanager

import pytest
from playwright.sync_api import expect
from test_chat_seam_real import SLOW, settled
from test_connect_checks_real import ask
from test_two_devices_real import answered, begin, desk, phone, running, show, world  # noqa: F401 (fixtures)

BOTH = pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
QUESTIONS = """() => [...[...document.querySelectorAll('#threadHistory .thread-history-turn')].map(turn => turn.innerText),
  document.querySelector('#threadAsk').innerText]"""


@contextmanager
def held(page, what):
    """The next POST to an address that ends with `what` leaves when the block is over."""
    waiting = []
    address = re.compile(what + r"(\?.*)?$")

    def hold(route):
        if route.request.method == "POST" and not waiting:
            waiting.append(route)
        else:
            route.continue_()

    def there():
        for _ in range(100):
            if waiting:
                return
            page.wait_for_timeout(50)
        raise AssertionError(f"nothing was sent to {what}")

    page.route(address, hold)
    yield there
    with page.expect_response(address):
        waiting[0].continue_()
    page.unroute(address)


def told(page):
    return page.evaluate("() => [...document.querySelectorAll('.toast-text')].map(toast => toast.innerText)")


def times(page, words):
    return sum(turn.count(words) for turn in page.evaluate(QUESTIONS))


def field(page):
    return page.locator("#questionInput").input_value()


def paused(page, words):
    """After a stop a message nobody has read waits above the field, once, until the person lets it go on."""
    assert page.locator("#agentQueue").inner_text().count(words) == 1


@BOTH
def test_the_same_question_answered_on_both(desk, phone, world, own):  # noqa: F811
    chat = begin(desk, "A question comes", own)
    show(phone, chat)
    ask(desk, "slow allow" if own else "slow one")
    if not own:
        # The previous answer may still be under review and count as running.
        expect(phone.locator("#threadAsk")).to_contain_text("slow one", timeout=10000)
        expect(phone.locator("#agentAnswerBody")).to_contain_text(SLOW, timeout=10000)
        assert world.do("hold")["held"] is True
    cards = [page.locator("#agentHold .agent-hold-card") for page in (desk, phone)]
    for card in cards:
        expect(card).to_be_visible()
    with held(phone, "/hold") as there:
        cards[1].locator(".agent-hold-deny").click()
        there()
        cards[0].locator(".agent-hold-deny" if own else ".agent-hold-continue").click()
        expect(cards[0]).to_have_count(0)
    expect(cards[1]).to_have_count(0)
    if own:
        # Both said the same, and it counted once.
        assert told(phone) == []
    else:
        expect(phone.locator(".toast-text")).to_have_text("Zu spät: Diese Frage war schon erledigt.")
    assert told(desk) == []
    for page in (desk, phone):
        answered(page, "slow", 1)


@BOTH
def test_both_send_in_the_same_moment(desk, phone, own):  # noqa: F811
    chat = begin(desk, "Two at once", own)
    show(phone, chat)
    phone.wait_for_timeout(500)
    with held(phone, "/(agent|chats)") as there:
        ask(phone, "And mine?")
        there()
        ask(desk, "slow one")
        expect(desk.locator("#agentAnswerBody")).to_contain_text(SLOW)
    expect(phone.locator("#agentAnswerBody")).to_contain_text(SLOW)
    expect(phone.locator(".toast-text")).to_have_text("In diesem Chat läuft schon eine Antwort. Deine Nachricht steht wieder im Eingabefeld.")
    assert field(phone) == "And mine?"
    for page in (desk, phone):
        answered(page, "slow one", 1)
        assert times(page, "And mine?") == 0
    # Its words are still there, and now they go out.
    assert field(phone) == "And mine?"
    phone.locator("#sendButton").click()
    for page in (desk, phone):
        answered(page, "And mine?", 2)


@BOTH
def test_a_message_that_meets_a_stop(desk, phone, own):  # noqa: F811
    chat = begin(desk, "Stopped meanwhile", own)
    show(phone, chat)
    ask(desk, "slow one")
    expect(phone.locator("#agentAnswerBody")).to_contain_text(SLOW)
    running(phone)
    with held(phone, "/notes") as there:
        ask(phone, "Soft ones too")
        there()
        desk.locator("#sendButton").click()
        settled(desk)
        phone.wait_for_timeout(1000)
    phone.wait_for_timeout(1500)
    paused(phone, "Soft ones too")
    assert field(phone) == field(desk) == ""
    expect(desk.locator("#agentQueue")).not_to_contain_text("Soft ones too")
    for page in (desk, phone):
        answered(page, "slow one", 1)
        assert times(page, "Soft ones too") == 0


@BOTH
def test_a_message_nobody_had_read_when_the_answer_was_stopped(desk, phone, own):  # noqa: F811
    chat = begin(desk, "Stopped with a message", own)
    show(phone, chat)
    ask(desk, "slow deaf")
    expect(phone.locator("#agentAnswerBody")).to_contain_text(SLOW)
    running(phone)
    with phone.expect_response(re.compile("/notes")) as taken:
        ask(phone, "Soft ones too")
    assert taken.value.ok
    phone.wait_for_timeout(700)
    desk.locator("#sendButton").click()
    settled(desk)
    phone.wait_for_timeout(1500)
    paused(phone, "Soft ones too")
    assert field(phone) == field(desk) == ""
    expect(desk.locator("#agentQueue")).not_to_contain_text("Soft ones too")
    for page in (desk, phone):
        answered(page, "slow", 1)
        assert times(page, "Soft ones too") == 0


CHOSEN = "() => document.querySelector('#agentModelDropdown').value"
ANOTHER = """own => {
  const select = document.querySelector('#agentModelDropdown');
  select.value = [...select.options].find(option => !option.disabled && option.value !== select.value
    && (own ? option.value.startsWith('plan:claude') : !option.value.startsWith('plan:'))).value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
}"""


@BOTH
def test_the_model_changes_on_one_device(desk, phone, own):  # noqa: F811
    """It counts where it was chosen. The other device keeps its own until the
    chat goes on with the new one."""
    chat = begin(desk, "Which one answers?", own)
    show(phone, chat)
    before = desk.evaluate(CHOSEN)
    ask(desk, "slow one")
    expect(phone.locator("#threadAsk")).to_contain_text("slow one", timeout=10000)
    expect(phone.locator("#agentAnswerBody")).to_contain_text(SLOW, timeout=10000)
    chosen = phone.evaluate(ANOTHER, own)
    for page in (desk, phone):
        answered(page, "slow one", 1)
    assert [desk.evaluate(CHOSEN), phone.evaluate(CHOSEN)] == [before, chosen]
    phone.wait_for_timeout(500)
    with phone.expect_request(lambda request: request.method == "POST" and "And now?" in (request.post_data or "")) as sent:
        ask(phone, "And now?")
    assert sent.value.post_data_json["model_id"] == chosen.split("#")[0]
    for page in (desk, phone):
        answered(page, "And now?", 2)
    assert [desk.evaluate(CHOSEN), phone.evaluate(CHOSEN)] == [chosen, chosen]
