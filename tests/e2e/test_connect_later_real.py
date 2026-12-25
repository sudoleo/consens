"""A chat that stopped at its plan's limit goes on once that is free again
(docs/connect.md, "Weitermachen, sobald es wieder geht"): the built page, the
app with its Firestore emulator and the program with its fake plan
(tests/connect/fake_driver.mjs). No provider is reached.
"""
import os
import re
import subprocess

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DARK, DESKTOP, PHONE_DARK
from test_connect_real import ROOT, serving
from tests.e2e_worker import port

PORT = port(8050)


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("later")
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


def stopped(browser, world, view, question):
    page = open_page(browser, world[0], view)
    page.set_default_timeout(15000)
    page.wait_for_function("() => App.later.ready('plan-later')")
    page.evaluate("""() => {
      const select = document.querySelector('#agentModelDropdown');
      select.value = [...select.options].find(option => !option.disabled && option.value.startsWith('plan:claude')).value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }""")
    ask(page, question)
    card = page.locator("#agentPlanCard")
    expect(card).to_contain_text("Nutzungslimit erreicht")
    return page, card


def test_one_click_and_the_answer_goes_on_by_itself(browser, world):
    page, card = stopped(browser, world, DESKTOP, "refill 12 plan the move")
    snap(page, "weitermachen-karte")
    card.get_by_role("button", name=re.compile(r"^Um .* weitermachen$")).click()
    expect(card).to_contain_text(re.compile(r"Geht um .* weiter"))
    row = page.locator("#bookmarksContainer .bookmark[data-task='later']")
    expect(row.locator(".task-time")).to_have_text(re.compile(r"\d\d:\d\d"))
    snap(page, "weitermachen-vorgemerkt")
    page.locator("#sidebarTasks").click()
    listed = page.locator("#tasksPage")
    expect(listed.locator('[data-state="later"] .tasks-words')).to_have_text(re.compile(r"Geht um .* weiter"))
    snap(page, "weitermachen-aufgaben")
    page.go_back()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=30000)
    expect(page.locator("#threadHistory")).to_contain_text("Half of it.")
    expect(card).to_be_hidden()
    assert page.failures == []
    page.context.close()


def test_a_computer_that_was_away_goes_on_when_it_is_back(browser, world):
    _, computer = world
    page, card = stopped(browser, world, DESKTOP, "refill 4 write the letter")
    card.get_by_role("button", name=re.compile(r"^Um .* weitermachen$")).click()
    expect(card).to_contain_text(re.compile(r"Geht um .* weiter"))
    computer.process.terminate()
    computer.process.wait(timeout=15)
    page.wait_for_timeout(5000)
    computer.process = subprocess.Popen(computer.process.args, cwd=ROOT, stdout=computer.log, stderr=computer.log, env=computer.env)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=60000)
    expect(page.locator("#threadHistory")).to_contain_text("Half of it.")
    assert page.failures == []
    page.context.close()


def test_it_can_be_taken_back_in_the_chat_and_in_the_list(browser, world):
    """The last one here: the plan stays used up for an hour."""
    page, card = stopped(browser, world, DESKTOP, "refill 3600 sort the photos")
    offer, coming = re.compile(r"^(Um|Morgen um) .* weitermachen$"), re.compile(r"Geht (um|morgen um) .* weiter")

    def looks(name):
        for width, height, scheme in (DARK, PHONE_DARK, (320, 568, "light")):
            page.set_viewport_size({"width": width, "height": height})
            page.emulate_media(color_scheme=scheme)
            page.wait_for_timeout(300)
            assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), width
            snap(page, f"{name}-{width}-{scheme}")
        page.set_viewport_size({"width": DESKTOP[0], "height": DESKTOP[1]})
        page.emulate_media(color_scheme="light")

    looks("weitermachen-karte")
    card.get_by_role("button", name=offer).click()
    card.get_by_role("button", name="Nicht weitermachen").click()
    card.get_by_role("button", name=offer).click()
    expect(card).to_contain_text(coming)
    looks("weitermachen-vorgemerkt")
    page.reload(wait_until="domcontentloaded")
    expect(card).to_contain_text(coming, timeout=30000)
    page.goto(f"{world[0]}/app/tasks", wait_until="domcontentloaded")
    later = page.locator('#tasksPage [data-state="later"]')
    expect(later).to_have_count(1, timeout=30000)
    looks("weitermachen-aufgaben")
    later.get_by_role("button", name=re.compile("Zurücknehmen")).click()
    expect(later).to_have_count(0)
    assert page.failures == []
    page.context.close()
