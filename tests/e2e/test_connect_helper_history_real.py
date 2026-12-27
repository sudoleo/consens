"""Follow the messages of two helpers through the page, the local app and
a restarted Connect program. Both plans use the simulated drivers.
"""
import json

from playwright.sync_api import expect
from test_chat_seam_real import READY, ask, off, on, page, pick, settled, shown_id, world  # noqa: F401
from test_connect_frontend import at_rest, reading, shot


def test_a_missed_message_and_a_partial_result_survive_restarting_connect(page, world):
    _, computer = world
    pick(page, True)
    tasks = [{"title": "Monate prüfen", "task": "finish-on-note"},
             {"title": "Beträge prüfen", "task": "refill 9000", "model": "plan:chatgpt:gpt-test"}]
    ask(page, "delegate " + json.dumps(tasks, ensure_ascii=False))
    page.locator("#helperBar .helper-bar-line").click()
    page.locator("#helperBar .helper-row", has_text="Monate prüfen").click()
    panel = reading(page, "Monate prüfen")
    field = panel.get_by_role("textbox", name="Dem Helfer schreiben")
    note = "Bitte auch Dezember berücksichtigen."
    field.fill(note)
    with page.expect_response("**/requests/*/notes") as post:
        field.press("Enter")
    assert post.value.status == 200
    settled(page)
    expect(panel.locator(".helper-unread")).to_contain_text(note, timeout=5000)
    page.keyboard.press("Escape")
    expect(panel).to_be_hidden()
    chat = shown_id(page)
    assert chat.startswith("pc_")
    off(computer)
    page.locator("#newRunButton").click()
    on(computer)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(READY, timeout=30000)
    page.locator(f'#bookmarksContainer .bookmark[data-id="{chat}"] > p').click()
    answer = page.locator("#agentAnswerBody")
    expect(answer).to_contain_text("finished before reading a message from the person", timeout=15000)
    expect(answer).to_contain_text("Incomplete helper response")
    assert answer.inner_text().count("Half of it.") == 1
    assert shown_id(page) == chat
    page.locator("#agentAnswerActivity > details > summary").first.click()
    rows = page.locator(".agent-activity-content .helper-row")
    expect(rows).to_have_count(2)
    rows.filter(has_text="Monate prüfen").click()
    expect(panel.locator(".helper-unread")).to_contain_text(note)
    assert panel.locator(".helper-unread").text_content().count(note) == 1
    at_rest(panel)
    shot(page, "neustart-ungelesen")
    page.keyboard.press("Escape")
    expect(panel).to_be_hidden()
    rows.filter(has_text="Beträge prüfen").click()
    second = reading(page, "Beträge prüfen")
    expect(second.locator(".helper-answer")).to_contain_text("Half of it.")
    expect(second.locator(".helper-note").first).to_contain_text("aufgebraucht")
    at_rest(second)
    shot(page, "neustart-teilergebnis")
