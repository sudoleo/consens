"""The demo behind the landing's hero (/app?demo=1) plays the Agent's one mode.

The Agent has one mode for every account: one AI does the
work, the AIs of the Daily lineup follow it and review its answer. The demo
(static/demo.js) plays that turn on the live surfaces, locally, without a
request: the reviewers beside the clock, the agent's plan, its search and its
workspace, the agent asking the AIs once, the review of the
written answer ("Reviewing the answer…", Notes waiting), then their marks,
Notes and Answers, with the chart it shared in the text and its spreadsheet
under it, opening beside the chat. No score, no judge.
"""
import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401


@pytest.mark.parametrize("width", [1440, 390])
def test_the_demo_plays_a_reviewed_agent_turn(browser, phase4_server, width):
    requests = []
    context, page = _real_firebase_page(browser, phase4_server, initial_uid=None, path="/app?demo=1",
        init_script="localStorage.setItem('theme', 'dark')" if width == 390 else None,
        before_goto=lambda page: page.on("request", lambda request: requests.append(request.url)))
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": 900})
        expect(page.locator("#threadAskText")).to_contain_text("buy the flat", timeout=30000)
        # The reviewers follow from the first step: their marks stand beside
        # the clock while the agent works (Daily's two).
        page.wait_for_function("""() => document.querySelectorAll(
            '#agentAnswerActivity .agent-inline-models .agent-inline-model').length === 2""", timeout=15000)
        # It works where the reader sees it: its plan, its search with the
        # pages it found, a command in its workspace and that command's output.
        page.wait_for_function("""() => {
            const activity = document.getElementById('agentAnswerActivity');
            return /Plan · \\d of 4 done/.test(activity?.textContent || '')
              && /python buy_vs_rent\\.py/.test(activity.textContent);
        }""", timeout=15000)
        plan = page.locator("#agentAnswerActivity .agent-progress > .agent-plan")
        expect(plan.locator("summary")).to_have_accessible_name("Plan · 2 of 4 done", timeout=15000)
        expect(plan.locator('[aria-current="step"]')).to_have_text("Ask the other AIs for their view")
        assert plan.locator("summary").bounding_box()["height"] >= 44
        assert plan.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.locator("#agentAnswerActivity").screenshot(path=Path(folder) / f"plan-{width}.png")
        # The agent asks them once; then it writes, and they review exactly
        # that text: the row under it waits with Notes, the head says so.
        page.wait_for_function("""() => {
            const body = document.getElementById('agentAnswerBody');
            const status = document.querySelector('.agent-review > .agent-review-status');
            const notes = document.querySelector('.agent-review .agent-evidence-link[data-section="differences"]');
            const head = document.querySelector('#agentAnswerActivity .agent-activity-title');
            return body?.classList.contains('is-answer-checking') && status?.textContent === 'Reviewing the answer…'
              && notes?.disabled && /^Reviewing/.test(head?.textContent || '');
        }""", polling=50, timeout=30000)
        # The end: the reviewers' marks in the answer, their Notes and the
        # Answers of the AIs the agent asked, and the offer to sign up.
        expect(page.locator("#postDemoLoginPrompt")).to_be_visible(timeout=30000)
        if width == 390:
            expect(page.locator(".post-demo-login-icon")).to_be_hidden()
            action = page.locator("#postDemoLoginButton").bounding_box()
            assert action["height"] >= 48 and action["y"] + action["height"] <= 900
            # A pointer tap inside the collapsed dock must reach the button,
            # even though its hidden textarea can accept a guest's draft.
            page.locator("#postDemoLoginButton").click()
            expect(page.locator("#loginModal")).to_be_visible()
            expect(page.locator("#authTabRegister")).to_have_attribute("aria-selected", "true")
            page.keyboard.press("Escape")
            expect(page.locator("#loginModal")).to_be_hidden()
        marks = page.locator("#agentAnswerBody .cx-claim.is-audit")
        expect(marks).to_have_count(3)
        kinds = marks.evaluate_all("""marks => marks.map(mark =>
            ['is-major', 'is-split', 'is-minor'].find(kind => mark.classList.contains(kind)))""")
        assert kinds == ["is-major", "is-split", "is-minor"], kinds
        links = page.locator(".agent-review .agent-evidence-link")
        assert links.evaluate_all("links => links.map(link => link.getAttribute('aria-label'))") == ["3 notes", "2 answers"]
        expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_contain_text("Thought for")
        # What it made: its chart in its place in the text, its spreadsheet
        # under the answer with its first page, opening beside the chat.
        expect(page.locator("#agentAnswerBody .md-picture .agent-vm-picture img")).to_have_attribute(
            "src", re.compile(r"^data:image/png"))
        sheet = page.locator(".agent-answer-documents .agent-file-open")
        expect(sheet).to_contain_text("buy-vs-rent.xlsx")
        # Its first page loads once the row comes near the screen.
        sheet.scroll_into_view_if_needed()
        expect(sheet).to_contain_text("2 sheets", timeout=15000)
        sheet.click()
        expect(page.locator("#fileViewer")).to_be_visible()
        expect(page.locator("#fileViewer")).to_contain_text("buy-vs-rent.xlsx")
        page.keyboard.press("Escape")
        expect(page.locator("#fileViewer")).to_be_hidden()
        # No score and no judge.
        expect(page.locator(".agent-agreement")).to_have_count(0)
        expect(page.locator("#agentAnswer")).not_to_contain_text("/100")
        expect(page.locator("#agentAnswerActivity")).not_to_contain_text("Answer check")
        # Notes open the reviewers' notes in the reader, with the wrong one; on
        # a phone first as a sheet over the answer, the reader behind "All
        # details".
        links.first.click()
        if width <= 640:
            notes = page.get_by_role("dialog", name="Notes")
            expect(notes).to_be_visible()
            # The verdict is the row's spoken name; the row shows the passage.
            expect(notes.get_by_role("button", name="3.5% property transfer tax. Wrong")).to_be_visible()
            notes.get_by_role("button", name="All details").click()
        expect(page.locator("#modelAnswerReader")).to_be_visible()
        expect(page.locator("#answerReaderInspector")).to_contain_text(
            "Saxony has charged 5.5% since January 2023.")
        expect(page.locator("#answerReaderInspector")).to_contain_text("1 wrong")
        page.keyboard.press("Escape")
        expect(page.locator("#modelAnswerReader")).not_to_be_visible()
        # Answers open what the two AIs answered when the agent asked. The
        # demo's answer has no actions and so no "…": on a phone too the
        # cell stands in the row (agent-chat.css).
        expect(page.locator("#agentAnswer .agent-more-pill")).to_have_count(0)
        links.nth(1).click()
        expect(page.locator("#modelAnswerReader")).to_be_visible()
        expect(page.locator("#modelAnswerReader")).to_contain_text("Every repayment is money you keep.")
        page.keyboard.press("Escape")
        # Local only: the demo asks no model and saves nothing.
        assert not [url for url in requests if "/agent" in url and "/agent/models" not in url], requests
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert errors == []
    finally:
        context.close()
