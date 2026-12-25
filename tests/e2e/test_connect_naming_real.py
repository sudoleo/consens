"""A chat on a person's plan gets a name of its topic from that plan
(docs/connect.md, "Wie ein Chat zu seinem Namen kommt"): the built page, the
app with its Firestore emulator and the program with its fake plan
(tests/connect/fake_driver.mjs). No provider is reached.
"""
import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DESKTOP
from test_connect_real import serving
from tests.e2e_worker import port

PORT = port(8060)
QUESTION = "hush, zeig mir mal kurz wie consens.io aussieht auf nem screenshot"
NAME = "The fake topic"


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("naming")
    empty_account()
    try:
        with serving(folder, port=PORT, app="chat_seam_server", CONNECT_CHATGPT="all") as (base, log):
            computer = Computer(base, "", CONSENS_TEST_NAMES="1")
            try:
                yield base
            finally:
                computer.close()
                print(log.read_text(encoding="utf-8")[-3000:])
    finally:
        empty_account()


def test_the_name_replaces_the_question_on_every_page_while_the_answer_is_written(browser, world):
    page, other = open_page(browser, world, DESKTOP), open_page(browser, world, DESKTOP)
    named_by_consens = []
    for one in (page, other):
        one.set_default_timeout(15000)
        one.on("request", lambda request: named_by_consens.append(request.url) if request.url.endswith("/title") else None)
    page.evaluate("""() => {
      const select = document.querySelector('#agentModelDropdown');
      select.value = [...select.options].find(option => !option.disabled && option.value.startsWith('plan:claude')).value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }""")
    page.locator("#questionInput").fill(QUESTION)
    page.locator("#sendButton").click()
    for one in (page, other):
        expect(one.locator("#bookmarksContainer .bookmark > p").first).to_have_text(NAME)
    snap(page, "chat-name-while-running")
    assert page.evaluate("() => App.runRegistry.list().some(run => run.status === 'running')")
    page.evaluate("() => App.agentChat?.stop?.() ?? document.querySelector('#sendButton').click()")
    page.wait_for_function("() => !App.runRegistry.list().some(run => run.status === 'running')")
    # What the chat saves later keeps it, and so does a page that begins anew.
    ask(page, "and now?")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello from the fake plan.")
    expect(page.locator("#bookmarksContainer .bookmark > p").first).to_have_text(NAME)
    page.reload()
    expect(page.locator("#bookmarksContainer .bookmark > p").first).to_have_text(NAME)
    assert named_by_consens == []
    assert page.failures == other.failures == []
    for one in (page, other):
        one.context.close()
