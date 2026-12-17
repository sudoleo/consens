"""Built app without providers: the user's own instructions for the reviewers
(account setting reviewer_instructions). The field in Settings > Agent keeps
itself without a Save button and moves nothing while it does, a reviewed
message carries the words to the server, and the review's details say that
the reviewers had them."""
import copy

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server  # noqa: F401  (fixture)
from test_agent_chat_frontend import _snapshot
from test_agent_audit_frontend import finished_events, open_audit_page

WORDS = "Check every figure against a primary source."
LONG = "\n".join(f"Line {index}: mark advice that only holds outside Germany." for index in range(1, 7))


def instructed_events():
    events = copy.deepcopy(finished_events())
    for name, data in events:
        if name == "review":
            data["review"]["audit"]["instructed"] = True
        if name == "final":
            data["turn"]["agent_review"]["audit"]["instructed"] = True
    return events


def open_settings(page):
    page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
    expect(page.locator("#systemPromptModal")).to_be_visible()


# On a phone Settings is a stack of pages (settings-phone.js): Agent is a
# row of the overview, the field a page of its own behind its row.
INSTRUCTIONS_ROW = "[data-settings-open-page='reviewerInstructionsSetting']"


def open_agent(page, phone):
    if phone:
        page.locator("#settingsTabAgent").click()
        expect(page.locator(INSTRUCTIONS_ROW)).to_be_visible()


def open_field(page, phone):
    if phone:
        page.locator(INSTRUCTIONS_ROW).click()
        expect(page.locator("#settingsPageTitle")).to_have_text(
            page.locator("#reviewerInstructionsSetting label").inner_text())


def choose_reviewers(page, phone, value):
    if not phone:
        page.locator("#reviewersSetting").select_option(value)
        return
    page.locator("[data-settings-choice='reviewersSetting']").click()
    page.locator(f".settings-choice-option[data-value='{value}']").click()
    expect(page.locator(".settings-choice-menu")).to_have_count(0)


@pytest.mark.parametrize("width,dark,lang", [(1280, False, "en"), (390, True, "de")])
def test_the_field_keeps_itself_and_moves_nothing(browser, phase4_server, width, dark, lang):
    sent = []

    def before_send(page):
        page.evaluate("words => App.userSettings.set('reviewer_instructions', words)", WORDS)
        page.on("request", lambda request: sent.append(request.post_data_json)
                if request.method == "POST" and request.url.endswith("/agent") else None)

    context, page, errors = open_audit_page(browser, phase4_server, width, dark, instructed_events(),
                                            before_send=before_send, lang=lang)
    try:
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        # The message went with the words the account held.
        assert sent and sent[0]["reviewer_instructions"] == WORDS, sent
        if width >= 1200:
            page.locator("#agentAnswer .agent-activity-title").click()
            expect(page.locator("#agentAnswer .agent-activity-instructed")).to_be_visible()
            expect(page.locator("#agentAnswer .agent-activity-instructed")).to_have_text(
                "The reviewers had your instructions.")
            page.wait_for_timeout(400)
            _snapshot(page, f"reviewer-instructions-details-{width}")

        phone = width <= 640
        open_settings(page)
        open_agent(page, phone)
        row = page.locator("#reviewerInstructionsSetting")
        field = page.locator("#reviewerInstructionsInput")
        state = page.locator("#reviewerInstructionsState")
        expect(row).to_be_visible()
        expect(row.locator("label")).to_have_text(
            "Instructions for the reviewers" if lang == "en" else "Anweisung an die Prüfer")
        expect(field).to_have_value(WORDS)
        # Under "Reviewers", above "Pass notes to the agent" (on a phone their rows).
        controls = ("[data-settings-choice='reviewersSetting']", INSTRUCTIONS_ROW, "#findingsToAgentSwitch") if phone \
            else ("#reviewersSetting", "#reviewerInstructionsInput", "#findingsToAgentSwitch")
        order = page.evaluate("""selectors => selectors
            .map(selector => document.querySelector(selector).getBoundingClientRect().top)""", list(controls))
        assert order == sorted(order) and order[0] > 0, order
        # No Save button of its own (a phone's row only opens its page).
        assert row.locator("button:not(.settings-row)").count() == 0
        if phone:
            # The words of the account as the row's value, cut short at the line's end.
            expect(page.locator(f"{INSTRUCTIONS_ROW} .settings-row-value")).to_have_text(WORDS)
            open_field(page, phone)
            expect(field).to_be_focused()
            # Saving there is a word in the bar, there once something changed.
            expect(page.locator("#settingsPageAction")).to_be_disabled()

        page.wait_for_timeout(300)
        _snapshot(page, f"reviewer-instructions-open-{width}-{lang}-{'dark' if dark else 'light'}")
        # What stands under the field: the next setting, on a phone the end
        # of the field's own page.
        tops = ("() => document.querySelector('#reviewerInstructionsSetting .settings-field-foot')"
                ".getBoundingClientRect().bottom") if phone \
            else "() => document.getElementById('findingsToAgentSetting').getBoundingClientRect().top"
        short = field.evaluate("el => el.getBoundingClientRect().height")
        # Half a pixel of slack: the phone sheet's transform leaves float noise far below one.
        before = page.evaluate(tops)
        field.click()
        # Not the End key: on a Mac it scrolls Settings instead of moving the caret.
        field.evaluate("el => el.setSelectionRange(el.value.length, el.value.length)")
        field.type(" Then the dates.")
        expect(state).to_have_text("Saved" if lang == "en" else "Gespeichert")
        _snapshot(page, f"reviewer-instructions-saved-{width}-{lang}-{'dark' if dark else 'light'}")
        # "Saved" came and nothing below it moved.
        assert page.evaluate(tops) == pytest.approx(before, abs=0.5)
        assert page.evaluate("() => App.userSettings.get('reviewer_instructions')") == WORDS + " Then the dates."
        # The word goes again, and its line stays.
        expect(state).to_have_text("", timeout=5000)
        assert page.evaluate(tops) == pytest.approx(before, abs=0.5)

        # As tall as its text, up to its limit; then it scrolls inside.
        field.fill(LONG)
        tall = field.evaluate("el => el.getBoundingClientRect().height")
        assert tall > short + 40, (short, tall)
        # All of it shows without a scrollbar, unless the phone's wrapped
        # lines already reach the limit.
        inner = field.evaluate("el => [el.scrollHeight, el.clientHeight, el.offsetHeight]")
        assert inner[0] <= inner[1] + 1 or inner[2] >= 279, inner
        field.fill(LONG * 6)
        capped = field.evaluate("el => [el.getBoundingClientRect().height, el.scrollHeight > el.clientHeight]")
        assert capped[0] <= 281 and capped[1], capped
        fits = page.evaluate("""() => { const body = document.getElementById('settingsBody');
            return body.scrollWidth <= body.clientWidth + 1; }""")
        assert fits
        page.wait_for_timeout(200)
        _snapshot(page, f"reviewer-instructions-long-{width}-{lang}-{'dark' if dark else 'light'}")

        # Closing Settings before the typing rested keeps the words.
        field.fill("Mark advice that only holds in the US.")
        page.keyboard.press("Escape")
        expect(page.locator("#systemPromptModal")).to_be_hidden()
        assert page.evaluate("() => App.userSettings.get('reviewer_instructions')") == \
            "Mark advice that only holds in the US."
        open_settings(page)
        open_agent(page, phone)
        open_field(page, phone)
        expect(field).to_have_value("Mark advice that only holds in the US.")
        # Settings opens with a short scale: measure once it rests.
        page.wait_for_timeout(400)
        short_again = field.evaluate("el => el.getBoundingClientRect().height")
        assert abs(short_again - short) <= 1, (short, short_again)

        # Without reviewers nobody reads them: the row goes, the words stay.
        if phone:
            page.locator("#settingsBackButton").click()
        choose_reviewers(page, phone, "off")
        expect(row).to_be_hidden()
        choose_reviewers(page, phone, "always")
        expect(row).to_be_visible()
        expect(field).to_have_value("Mark advice that only holds in the US.")

        # Emptied, the account has none.
        open_field(page, phone)
        field.fill("")
        field.blur()
        expect(state).to_have_text("Removed" if lang == "en" else "Entfernt")
        assert page.evaluate("() => App.userSettings.get('reviewer_instructions')") is None
        page.wait_for_timeout(300)
        _snapshot(page, f"reviewer-instructions-empty-{width}-{lang}-{'dark' if dark else 'light'}")
        assert errors == []
    finally:
        context.close()


def test_the_settings_search_finds_the_field(browser, phase4_server):
    context, page, errors = open_audit_page(browser, phase4_server, 1280, False, finished_events())
    try:
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        open_settings(page)
        page.locator("#settingsSearch").fill("instructions reviewers")
        expect(page.locator("#reviewerInstructionsSetting")).to_be_visible()
        expect(page.locator("#runModeSetting")).to_be_hidden()
        assert errors == []
    finally:
        context.close()
