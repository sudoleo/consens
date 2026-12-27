"""One account on two devices at once: the desk asks, the phone has the same chat
open and goes along, and the other way round. The built page, the app with its
Firestore emulator (two_devices_server.py) and the program with its fake plan.
Every scenario also counts what the other device costs in database reads.
"""
import re

import httpx
import pytest
from playwright.sync_api import expect
from test_chat_seam_real import SLOW, pick, settled, shown_id
from test_connect_checks_real import DESKTOP, Computer, ask, empty_account, open_page
from test_connect_real import serving
from tests.e2e_worker import port

PORT = port(8048)
PHONE = (390, 844, "light")
ROW = '#bookmarksContainer .bookmark[data-id="{}"]'
# Another device's chat is opened by its address, never by this page's own list.
OPEN = "id => window.openBookmark(id)"


class World:
    def __init__(self, base):
        self.base = base

    def do(self, what):
        return httpx.post(f"{self.base}/_test/{what}", timeout=20).json()

    def reads(self):
        return self.do("reads")

    def rest(self, page):
        """Until nothing is left to do for an answer of before: its review, the
        copy the asking browser keeps (kept-chats.js, once after 4 s) and the
        look whether its helpers are done (agent-delegation.js, 10 s apart until
        they are). Whether a window longer than each of these stayed empty: a
        page that asks at an interval never gets there."""
        for _ in range(120):
            if not self.do("running"):
                break
            page.wait_for_timeout(500)
        self.reads()
        for _ in range(4):
            page.wait_for_timeout(14000)
            reads = self.reads()
            if not reads:
                return True
            print("STILL READ", reads)
        return False


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("two")
    empty_account()
    try:
        with serving(folder, port=PORT, app="two_devices_server", CONNECT_CHATGPT="all", DISABLE_RATE_LIMIT="1",
                     AGENT_FILES_LOCAL_DIR=str(folder / "files")) as (base, log):
            computer = Computer(base, "")
            try:
                yield World(base)
            finally:
                shown = (computer.home / "log.txt").read_text(encoding="utf-8")
                computer.close()
                print(shown[-3000:], log.read_text(encoding="utf-8")[-4000:])
    finally:
        empty_account()


def device(browser, world, view):
    page = open_page(browser, world.base, view)
    page.set_default_timeout(15000)
    page.wait_for_function("() => App.later.ready('account-line') && App.accountLineFrom")
    page.wait_for_timeout(300)
    return page


@pytest.fixture()
def desk(browser, world):
    page = device(browser, world, DESKTOP)
    yield page
    assert page.failures == []
    page.context.close()


@pytest.fixture()
def phone(browser, world):
    page = device(browser, world, PHONE)
    yield page
    assert page.failures == []
    page.context.close()


def begin(page, question, own=False):
    page.locator("#newRunButton").click()
    pick(page, own)
    ask(page, question)
    settled(page)
    return shown_id(page)


def show(page, chat):
    page.evaluate(OPEN, chat)
    page.wait_for_function("id => !App.runRegistry.opening() && App.runRegistry.getSelectedConversationIdentity()?.bookmarkId === id", arg=chat)


def running(page):
    page.wait_for_function("() => App.runRegistry.visible() && App.runRegistry.isExecuting(App.runRegistry.visible().runId)")


def following(page, question="slow one"):
    # The account stream switches the question first. The live stream then
    # supplies the first words. A review of the previous turn may still run.
    expect(page.locator("#threadAsk")).to_contain_text(question, timeout=10000)
    expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW, timeout=10000)


def answered(page, question, turns):
    page.wait_for_function("([question, turns]) => { const run = App.runRegistry.visible(); return !(run && App.runRegistry.isExecuting(run.runId))"
                           " && document.querySelector('#threadAsk')?.innerText.includes(question)"
                           " && document.querySelectorAll('#threadHistory .thread-history-turn').length === turns; }", arg=[question, turns], timeout=30000)


def test_the_helper_entries_of_a_message_cost_the_page_no_reads(desk, world):
    """The page asks for them every few seconds, until the reviewers are done.
    What the run itself reads of them is each entry's first save."""
    begin(desk, "How long do eggs take?")
    world.rest(desk)
    asked = []
    desk.on("response", lambda answer: asked.append(answer.status) if answer.url.endswith("/agents") else None)
    ask(desk, "slow one")
    answered(desk, "slow one", 1)
    reads = world.reads()
    helpers = reads.pop("agents", 0)
    desk.wait_for_timeout(12000)
    after = world.reads()
    print("READS one device", {**reads, "agents": helpers}, "then", after, "looks", asked)
    assert asked and set(asked) == {200}
    assert helpers + after.get("agents", 0) <= 12


@pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
def test_the_open_chat_goes_along_with_the_other_device(desk, phone, world, own):
    chat = begin(desk, "How long do eggs take?", own)
    # The other device hears of the new chat, without a reload.
    expect(phone.locator(ROW.format(chat))).to_have_count(1)
    show(phone, chat)
    phone.locator("#questionInput").fill("half a thought")
    world.reads()
    ask(desk, "slow one")
    following(phone)
    running(desk)
    assert phone.locator("#questionInput").input_value() == "half a thought"
    for page in (desk, phone):
        answered(page, "slow one", 1)
    expect(phone.locator("#agentAnswerBody")).to_have_text(desk.locator("#agentAnswerBody").inner_text())
    assert phone.locator("#questionInput").input_value() == "half a thought"
    print("READS question followed", own, world.reads())
    # And back: the phone asks on, the desk goes along.
    ask(phone, "And hard ones?")
    answered(desk, "And hard ones?", 2)
    answered(phone, "And hard ones?", 2)


@pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
def test_a_chat_left_open_elsewhere_and_continued_there_is_up_to_date_when_opened_again(desk, phone, own):
    """The desk has an answer of its own in that chat, which was the last one when it left."""
    chat = begin(desk, "How long do eggs take?", own)
    show(phone, chat)
    desk.locator("#newRunButton").click()
    ask(phone, "And hard ones?")
    answered(phone, "And hard ones?", 1)
    desk.wait_for_timeout(1500)
    desk.evaluate("id => { window.openBookmark(id); }", chat)
    answered(desk, "And hard ones?", 1)


def test_a_chat_opened_while_its_answer_is_reviewed_has_it_once(desk, phone):
    chat = begin(desk, "How long do eggs take?")
    show(phone, chat)
    desk.reload(wait_until="domcontentloaded")
    desk.wait_for_function("() => window.__consensioAuthState?.known === true && window.openBookmark && App.connect?.devices?.().length")
    show(desk, chat)
    for page in (phone, desk):
        answered(page, "How long do eggs take?", 0)
        # Also once the review is over and the saved chat takes its place.
        page.wait_for_timeout(2000)
        answered(page, "How long do eggs take?", 0)


@pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
def test_stop_on_one_device_ends_it_on_the_other(desk, phone, own):
    chat = begin(desk, "Stop me later", own)
    show(phone, chat)
    ask(desk, "slow one")
    following(phone)
    phone.locator("#sendButton").click()
    answered(desk, "slow one", 1)
    answered(phone, "slow one", 1)


def test_a_question_answered_on_one_device_is_over_on_the_other(desk, phone, world):
    chat = begin(desk, "A question comes")
    show(phone, chat)
    ask(desk, "slow one")
    following(phone)
    assert world.do("hold")["held"] is True
    cards = [page.locator(".agent-hold:visible, .agent-pause:visible").first for page in (desk, phone)]
    for card in cards:
        expect(card).to_be_visible()
    phone.locator("#agentHold .agent-hold-actions button").filter(visible=True).first.click()
    for card in cards:
        expect(card).to_have_count(0)
    answered(desk, "slow one", 1)
    answered(phone, "slow one", 1)


def test_the_list_follows_and_a_deleted_chat_is_left(desk, phone, world):
    chat, other = begin(desk, "The first of two"), begin(desk, "The second of two")
    show(phone, chat)
    world.reads()
    token = {"Authorization": "Bearer token-connect-real"}
    path = f"{world.base}/bookmarks/{chat}"
    assert httpx.patch(f"{path}/title", headers=token, json={"title": "Eggs"}).is_success
    for page in (desk, phone):
        expect(page.locator(f"{ROW.format(chat)} > p")).to_have_text("Eggs")
    assert httpx.patch(f"{path}/pin", headers=token, json={"pinned": True}).is_success
    for page in (desk, phone):
        page.wait_for_function("id => bookmarksData.find(item => item.id === id)?.pinned === true", arg=chat)
    changed = world.reads()
    assert httpx.patch(f"{world.base}/bookmarks/{other}/archive", headers=token, json={"archived": True}).is_success
    for page in (desk, phone):
        expect(page.locator(ROW.format(other))).to_have_count(0)
    # Whoever reads a settled chat goes on reading it.
    assert shown_id(desk) == other
    phone.locator("#questionInput").fill("not lost")
    assert httpx.request("DELETE", f"{world.base}/bookmark", json={"id_token": "token-connect-real", "bookmarkId": chat}).is_success
    for page in (desk, phone):
        expect(page.locator(ROW.format(chat))).to_have_count(0)
    phone.wait_for_function("() => document.body.classList.contains('is-hero')")
    assert phone.locator("#questionInput").input_value() == "not lost"
    print("READS rename and pin, both heard twice", changed)


def test_a_device_that_was_away_catches_up_and_an_idle_one_reads_nothing(desk, phone, world):
    chat = begin(desk, "Before the tunnel")
    show(phone, chat)
    phone.wait_for_timeout(500)
    phone.context.set_offline(True)
    ask(desk, "In the tunnel")
    settled(desk)
    world.reads()
    phone.context.set_offline(False)
    answered(phone, "In the tunnel", 1)
    print("READS caught up after offline", world.reads())
    assert world.rest(phone), "two open pages, nothing to say, nothing read"


def test_after_a_restart_the_list_is_compared_once(desk, phone, world):
    chat = begin(desk, "Before the deploy")
    show(phone, chat)
    assert world.rest(phone)
    assert world.do("restart")["lines"] == 2
    phone.wait_for_timeout(5000)
    compared = world.reads()
    print("READS after a restart, two pages", compared)
    assert compared.get("bookmarks"), "neither page can know what it missed"
    phone.wait_for_timeout(3000)
    assert world.reads() == {}
    ask(desk, "After the deploy")
    answered(phone, "After the deploy", 1)


def test_a_network_that_holds_streams_back_still_hears(browser, desk, world):
    page = device(browser, world, PHONE)
    try:
        held = []
        page.context.route(re.compile(r"/api/my/changes\?after=[^&]*$"), lambda route: held.append(route))
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => App.later?.ready('account-line') && App.accountLineFrom")
        with page.expect_request(re.compile(r"/api/my/changes\?.*wait=1"), timeout=15000):
            pass
        assert held
        chat = begin(desk, "Through the proxy")
        # One answer after the other, each of them asked for anew.
        expect(page.locator(ROW.format(chat))).to_have_count(1, timeout=15000)
        assert page.failures == []
    finally:
        page.context.close()


def test_nobody_is_told_twice_and_what_was_read_goes_everywhere(desk, phone, world):
    def told(chat):
        return [kind for name, kind in world.do("told") if name == chat]

    chat = begin(desk, "Who hears of it?")
    ask(desk, "slow one")
    running(desk)
    settled(desk)
    phone.wait_for_timeout(3500)
    assert told(chat) == [], "read on the desk, the phone stays silent"
    # The desk is left: its window stands behind another one.
    desk.evaluate("() => { document.hasFocus = () => false; }")
    phone.evaluate("() => { document.hasFocus = () => false; }")
    desk.locator("#questionInput").fill("And this one?")
    desk.locator("#sendButton").click()
    settled(desk)
    phone.wait_for_timeout(3500)
    assert told(chat) == ["done"]
    phone.evaluate("() => { delete document.hasFocus; }")
    show(phone, chat)
    phone.mouse.move(5, 5)
    phone.wait_for_timeout(1000)
    assert told(chat) == ["done", "over"]


@pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])
def test_a_long_answer_stands_still_while_the_other_device_asks_on(desk, phone, own):
    chat = begin(desk, "slow one", own)
    show(phone, chat)
    for _ in range(2):
        ask(desk, "slow one")
        settled(desk)
    phone.wait_for_function("() => document.querySelectorAll('#threadHistory .thread-history-turn').length === 2")
    # Reading further up; the anchor is the first message.
    first = "() => Math.round(document.querySelector('#threadHistory .thread-history-turn').getBoundingClientRect().top)"
    phone.evaluate("() => document.querySelector('#threadHistory .thread-history-turn').scrollIntoView({ block: 'start' })")
    phone.wait_for_timeout(600)
    before = phone.evaluate(first)
    ask(desk, "slow one")
    settled(desk)
    phone.wait_for_function("() => document.querySelectorAll('#threadHistory .thread-history-turn').length === 3")
    phone.wait_for_timeout(1000)
    assert abs(phone.evaluate(first) - before) <= 1


def test_the_list_of_the_computers_chats_follows_too(desk, phone, world):
    chat, other = begin(desk, "On my computer", own=True), begin(desk, "Another one there", own=True)
    expect(phone.locator(ROW.format(other))).to_have_count(1)

    def change(what, id, body):
        assert desk.evaluate("""async ([id, what, body]) => (await App.connect.fetch(`/bookmarks/${id}/${what}`, { method: "PATCH", body: JSON.stringify(body),
            headers: { Authorization: `Bearer ${await auth.currentUser.getIdToken()}`, "Content-Type": "application/json" } })).ok""", [id, what, body])

    change("title", chat, {"title": "Eggs again"})
    expect(phone.locator(f"{ROW.format(chat)} > p")).to_have_text("Eggs again")
    change("pin", chat, {"pinned": True})
    phone.wait_for_function("id => bookmarksData.find(item => item.id === id)?.pinned === true", arg=chat)
    change("archive", other, {"archived": True})
    expect(phone.locator(ROW.format(other))).to_have_count(0)


def test_typed_words_survive_a_session_that_ended_elsewhere(phone, desk):
    chat = begin(desk, "Where was I?")
    show(phone, chat)
    phone.locator("#questionInput").fill("nearly done with this thought")
    phone.evaluate("() => window.__switchE2EUser(null)")
    expect(phone.locator("#questionInput")).to_have_value("")
    expect(phone.locator(".toast-text").first).to_contain_text("dein Entwurf")
    phone.evaluate("uid => window.__switchE2EUser(uid)", desk.evaluate("() => auth.currentUser.uid"))
    phone.wait_for_function("id => App.runRegistry.getSelectedConversationIdentity()?.bookmarkId === id", arg=chat)
    expect(phone.locator("#questionInput")).to_have_value("nearly done with this thought")
    expect(phone.locator(".toast-text")).to_have_count(0)


@pytest.mark.parametrize("iphone", [False, True], ids=["browser", "iphone"])
def test_the_chat_of_a_notification_opens_after_the_sign_in(phone, desk, world, iphone):
    if iphone:
        from test_ios_navigation import host

        phone.add_init_script(host())
        phone.reload()
        phone.wait_for_function("() => window.App?.nativeEntry && window.__consensioAuthState?.uid && bar.length")
    chat = begin(desk, "Where does the tap lead?")
    uid = desk.evaluate("() => auth.currentUser.uid")
    phone.evaluate("() => window.__switchE2EUser(null)")
    phone.wait_for_function("() => document.body.classList.contains('is-hero') && !window.__consensioAuthState.uid")
    if iphone:
        assert phone.evaluate("""chat => !window.dispatchEvent(new CustomEvent("consens-native:enter", {
            cancelable: true, detail: { view: "chat", chat }
        }))""", chat)
    else:
        phone.evaluate("chat => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'consens-open-chat', chat } }))", chat)
    assert phone.evaluate("JSON.parse(sessionStorage.getItem('consensio.chatAfterSignIn'))?.id") == chat
    phone.evaluate("uid => window.__switchE2EUser(uid)", uid)
    phone.wait_for_function("id => App.runRegistry.getSelectedConversationIdentity()?.bookmarkId === id", arg=chat)
