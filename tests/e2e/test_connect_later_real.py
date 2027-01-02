"""A chat that stopped at its plan's limit goes on once that is free again
(docs/connect.md, "Weitermachen, sobald es wieder geht"): the built page, the
app with its Firestore emulator and the program with its fake plan
(tests/connect/fake_driver.mjs). No provider is reached.
"""
import os
import re
import subprocess
import time

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DARK, DESKTOP, PHONE_DARK
from test_connect_real import ROOT, serving
from tests.e2e_worker import port

# Port 8050 maps to the Firestore emulator websocket (9150) on gw0.
PORT = port(8069)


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


def looks(page, name):
    for width, height, scheme in (DARK, PHONE_DARK, (320, 568, "light")):
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme=scheme)
        page.wait_for_timeout(300)
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), width
        snap(page, f"{name}-{width}-{scheme}")
    page.set_viewport_size({"width": DESKTOP[0], "height": DESKTOP[1]})
    page.emulate_media(color_scheme="light")


def stopped(browser, world, view, question):
    page = open_page(browser, world[0], view)
    page.set_default_timeout(15000)
    page.wait_for_function("() => App.later.ready('plan-later')")
    # Connect reports the available models independently of the scheduling module.
    select = page.locator("#agentModelDropdown")
    claude = select.locator('option[value^="plan:claude"]:enabled').first
    select.select_option(value=claude.get_attribute("value"))
    ask(page, question)
    card = page.locator("#agentPlanCard")
    expect(card).to_contain_text(re.compile("aufgebraucht|Geht .* weiter"))
    # Nothing broke.
    expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_have_text(re.compile("^Limit erreicht"))
    expect(page.locator("#appMain")).not_to_contain_text("Fehlgeschlagen")
    return page, card


def test_one_click_and_the_answer_goes_on_by_itself(browser, world):
    page, card = stopped(browser, world, DESKTOP, "refill 12 plan the move")
    snap(page, "weitermachen-karte")
    card.get_by_role("button", name=re.compile(r"^Um .* weitermachen$")).click()
    expect(card).to_contain_text(re.compile(r"Geht um .* weiter"))
    row = page.locator("#bookmarksContainer .bookmark[data-task='later']")
    expect(row.locator(".chat-state")).to_have_text(re.compile(r"\d\d:\d\d"))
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
    restart(computer, pause=5)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=60000)
    expect(page.locator("#threadHistory")).to_contain_text("Half of it.")
    assert page.failures == []
    page.context.close()


def restart(computer, pause=0):
    """The program ends and starts again; it keeps its orders and asks its plans anew."""
    computer.process.terminate()
    computer.process.wait(timeout=15)
    time.sleep(pause)
    computer.process = subprocess.Popen(computer.process.args, cwd=ROOT, stdout=computer.log, stderr=computer.log, env=computer.env)


def settings_row(page):
    page.evaluate("App.openSettings('connectionsSettingsSection')")
    if page.viewport_size["width"] < 700:
        # On a phone the computers have a page of their own.
        page.locator('[data-settings-open-page="ownPlansSettings"]').click()
    switch = page.get_by_role("switch", name="Nach einem Limit weiter")
    expect(switch).to_be_visible(timeout=15000)
    return switch


def test_ordered_ahead_it_goes_on_without_a_click(browser, world):
    page, card = stopped(browser, world, DESKTOP, "refill 3600 build the shed")
    card.get_by_role("button", name=re.compile(r"^(Um|Morgen um) .* weitermachen$")).click()
    # The other ways stay within reach.
    expect(card.locator(".connect-btn:visible")).to_have_count(2)
    card.get_by_role("button", name="Mehr dazu").click()
    expect(card.get_by_role("button", name="Mit einem consens-Modell fragen")).to_be_visible()
    card.get_by_role("button", name="Immer von selbst weitermachen").click()
    expect(page.locator("body")).to_contain_text("machen nach einem Limit jetzt von selbst weiter")
    expect(card.get_by_role("button", name="Immer von selbst weitermachen")).to_have_count(0)
    card.get_by_role("button", name="Nicht weitermachen").click()
    expect(card).to_contain_text("Dein Claude-Abo ist aufgebraucht")
    page.context.close()
    restart(world[1])

    page, card = stopped(browser, world, DESKTOP, "refill 14 paint the fence")
    expect(card).to_contain_text(re.compile(r"Geht um .* weiter"))
    expect(card).to_contain_text("macht von selbst weiter, wie du es für")
    looks(page, "von-selbst-karte")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=40000)
    expect(page.locator("#threadHistory")).to_contain_text("Half of it.")
    expect(page.locator("#appMain")).to_contain_text("Das Limit ist wieder frei. Mach weiter.")
    expect(page.locator("#threadHistory .agent-review-note")).to_have_text(re.compile(r"^Dein Claude-Abo (ist|war) aufgebraucht\."))
    snap(page, "von-selbst-danach")

    switch = settings_row(page)
    expect(switch).to_be_checked()
    snap(page, "von-selbst-einstellung-1280-light")
    switch.click()
    expect(switch).not_to_be_checked()
    assert page.failures == []
    page.context.close()

    for view in (PHONE_DARK, (320, 568, "light")):
        page = open_page(browser, world[0], view)
        switch = settings_row(page)
        expect(switch).not_to_be_checked()
        # The rows are drawn anew with every word of the computer. Playwright would hold on to the old one until the page has come to rest.
        page.evaluate("""() => document.querySelector('#ownPlansSettings [data-focus^="switch-later-"]').scrollIntoView({ block: "nearest" })""")
        # No word of its name breaks in the middle.
        assert page.evaluate("""() => {
          const name = [...document.querySelectorAll('#ownPlansSettings *')].find(one => !one.children.length && one.textContent.trim() === 'Nach einem Limit weiter');
          const word = document.createRange();
          return [...name.firstChild.data.matchAll(/\\S+/g)].every(({ 0: part, index }) => {
            word.setStart(name.firstChild, index);
            word.setEnd(name.firstChild, index + part.length);
            return word.getClientRects().length === 1;
          });
        }"""), view
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), view
        snap(page, f"von-selbst-einstellung-{view[0]}-{view[2]}")
        assert page.failures == []
        page.context.close()
    restart(world[1])


def test_it_can_be_taken_back_in_the_chat_and_in_the_list(browser, world):
    page, card = stopped(browser, world, DESKTOP, "refill 3600 sort the photos")
    offer, coming = re.compile(r"^(Um|Morgen um) .* weitermachen$"), re.compile(r"Geht (um|morgen um) .* weiter")
    looks(page, "weitermachen-karte")
    card.get_by_role("button", name=offer).click()
    card.get_by_role("button", name="Nicht weitermachen").click()
    card.get_by_role("button", name=offer).click()
    expect(card).to_contain_text(coming)
    looks(page, "weitermachen-vorgemerkt")
    page.reload(wait_until="domcontentloaded")
    expect(card).to_contain_text(coming, timeout=30000)
    page.goto(f"{world[0]}/app/tasks", wait_until="domcontentloaded")
    later = page.locator('#tasksPage [data-state="later"]')
    expect(later).to_have_count(1, timeout=30000)
    looks(page, "weitermachen-aufgaben")
    later.get_by_role("button", name=re.compile("Nicht weitermachen")).click()
    expect(later).to_have_count(0)
    assert page.failures == []
    page.context.close()
    restart(world[1])


def test_a_weekly_limit_names_the_day(browser, world):
    """The last one here: the week stays used up, also for a computer that starts anew."""
    page, card = stopped(browser, world, DESKTOP, "refill 259200 write the book")
    offer = card.get_by_role("button", name=re.compile(r"^Am \w+tag um|^Am Mittwoch um"))
    expect(offer).to_be_visible()
    offer.click()
    expect(card).to_contain_text(re.compile(r"Geht am \w+ um .* weiter"))
    expect(page.locator("#bookmarksContainer .bookmark[data-task='later'] .chat-state").first).to_have_text(re.compile(r"^(Mo|Di|Mi|Do|Fr|Sa|So)\.?$"))
    # Known by now whether it is ordered ahead, and that would not hold for a week.
    page.evaluate("() => App.connectAccess.refresh(App.connect.devices()[0].id, { force: true })")
    page.wait_for_function("() => App.connectAccess.of(App.connect.devices()[0].id)?.goesOn === false")
    expect(card.get_by_role("button", name="Immer von selbst weitermachen")).to_have_count(0)
    looks(page, "woche-vorgemerkt")
    page.locator("#sidebarTasks").click()
    expect(page.locator('#tasksPage [data-state="later"] .tasks-words').first).to_have_text(re.compile(r"Geht am \w+ um .* weiter"))
    looks(page, "woche-aufgaben")
    page.go_back()
    card.get_by_role("button", name="Nicht weitermachen").click()
    expect(card).to_contain_text("Dein Claude-Abo ist aufgebraucht")
    assert page.failures == []
    page.context.close()
