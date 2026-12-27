"""The local demo uses the real reviewer, correction controls and file viewer."""
import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_kept_start_frontend import Account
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
        # It works where the reader sees it: its plan over the field, its search
        # with the pages it found, a command in its workspace and that command's output.
        page.wait_for_function("""() => /python buy_vs_rent\\.py/.test(
            document.getElementById('agentAnswerActivity')?.textContent || '')""", timeout=15000)
        plan = page.locator("#planBar")
        line = plan.locator(".helper-bar-line")
        expect(line).to_have_accessible_name(
            "Plan · 2 of 4 done. Ask the other AIs for their view", timeout=15000)
        line.click()
        expect(plan.locator('[aria-current="step"]')).to_have_text("Ask the other AIs for their view")
        assert plan.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / f"plan-{width}.png")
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
        draft = page.locator("#agentAnswerBody")
        apply = page.locator(".agent-corrections-apply")
        undo = page.locator(".agent-corrections-undo")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / f"draft-{width}.png")
        expect(apply).to_be_in_viewport()
        expect(draft).to_contain_text("€9,200")
        expect(page.locator(".demo-finding")).to_contain_text("€6,200")
        expect(page.locator(".demo-byline a")).to_have_attribute("href", "https://www.revosax.sachsen.de/vorschrift/19800")
        expect(page.locator("#demoYears")).to_be_hidden()
        expect(page.locator(".agent-answer-documents .agent-file-open")).to_have_count(0)
        passage = draft.locator(".agent-correction[role=button]").first
        expect(passage).to_be_visible()
        passage.click()
        expect(draft).to_contain_text("renting comes out about €745 ahead")
        expect(undo).to_be_visible()
        expect(page.locator(".demo-outcome")).to_have_text("Renting leads by €745")
        undo.click()
        expect(apply).to_be_visible()
        expect(draft).to_contain_text("€9,200")
        expect(page.locator(".agent-answer-documents .agent-file-open")).to_have_count(0)
        apply.click()
        expect(draft).to_contain_text("5.5% property transfer tax")
        expect(draft.locator(".agent-correction")).to_have_count(0)
        expect(page.locator(".demo-finding")).to_be_hidden()
        page.locator("#demoYears").press("ArrowRight")
        expect(page.locator(".demo-outcome")).to_have_text("Buying leads by €1,951")
        # Both in one look: the page still glides, and two looks are two places.
        assert page.evaluate("""() => document.querySelector('.demo-scale').getBoundingClientRect().top
            >= document.getElementById('demoYears').getBoundingClientRect().bottom""")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / f"checked-{width}.png")
        marks = page.locator("#agentAnswerBody .cx-claim.is-audit")
        expect(marks).to_have_count(2)
        kinds = marks.evaluate_all("""marks => marks.map(mark =>
            ['is-major', 'is-split', 'is-minor'].find(kind => mark.classList.contains(kind)))""")
        assert kinds == ["is-split", "is-minor"], kinds
        links = page.locator(".agent-review .agent-evidence-link")
        assert links.evaluate_all("links => links.map(link => link.getAttribute('aria-label'))") == ["3 notes", "2 answers", "3 sources"]
        expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_contain_text("2 notes open")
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
        # Notes include the original finding and its change. On
        # a phone first as a sheet over the answer, the reader behind the note count.
        links.first.click()
        if width <= 640:
            notes = page.get_by_role("dialog", name="Notes")
            expect(notes).to_be_visible()
            # The verdict is the row's spoken name; the row shows the passage.
            expect(notes.get_by_role("button", name="1.5% a year. Doubtful")).to_be_visible()
            notes.get_by_role("button", name="All 3 notes").click()
        expect(page.locator("#modelAnswerReader")).to_be_visible()
        expect(page.locator("#answerReaderInspector")).to_contain_text(
            "Saxony charges 5.5%")
        expect(page.locator("#answerReaderInspector")).to_contain_text("Corrected by the agent")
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
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        assert errors == []
    finally:
        context.close()


@pytest.mark.parametrize("automatic,width", [(False, 320), (False, 390), (True, 1280)])
def test_german_demo_preserves_preferences_and_leaves_on_new_chat(browser, phase4_server, automatic, width):
    def language(page):
        page.context.add_cookies([{"name": "consens_lang", "value": "de", "url": phase4_server}])
        page.set_viewport_size({"width": width, "height": 640 if width == 320 else 844})
        page.emulate_media(reduced_motion="reduce")

    context, page = _real_firebase_page(
        browser, phase4_server, initial_uid=None, path="/app?demo=1", has_touch=width <= 390,
        init_script=f"localStorage.setItem('consensio.autoApplyCorrections.v1', '{str(automatic).lower()}')",
        before_goto=language)
    try:
        expect(page.locator(".demo-decision")).to_be_visible(timeout=20000)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / f"demo-de-{width}.png")
        if not automatic:
            expect(page.locator(".demo-finding")).to_contain_text("6.200 €")
            expect(page.locator("#agentAnswerBody")).to_contain_text("9.200 €")
            expect(page.locator(".agent-corrections-apply")).to_be_in_viewport()
            if width == 320:
                page.wait_for_function("""() => document.querySelector('.demo-finding').getBoundingClientRect().bottom
                    <= document.querySelector('#postDemoLoginPrompt').getBoundingClientRect().top""")
            page.locator(".agent-corrections-apply").tap()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Mieten nach 12 Jahren rund 745 €")
        expect(page.locator(".demo-outcome")).to_have_text("Mieten liegt 745 € vorn")
        expect(page.locator(".demo-assumptions")).to_contain_text("von 3,5 auf 5,5 % korrigiert")
        expect(page.locator(".demo-assumptions")).to_contain_text("6.200 €")
        if width == 320:
            expect(page.locator(".agent-corrections-undo")).to_be_in_viewport()
            slider = page.locator("#demoYears").bounding_box()
            assert slider["y"] + slider["height"] <= page.locator("#postDemoLoginPrompt").bounding_box()["y"]
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / f"demo-de-checked-{width}.png")
        expect(page.locator(".agent-corrections-apply")).to_be_hidden()
        page.locator(".demo-compare").click()
        expect(page.locator("#modelAnswerReader")).to_be_visible()
        layout = "is-pages" if width <= 390 else "is-pair"
        expect(page.locator(f"#answerReaderColumns.{layout} .answer-reader-answer")).to_have_count(2)
        reader = page.locator("#modelAnswerReader")
        assert reader.evaluate("""el => {
            const dialog = el.closest('dialog');
            return getComputedStyle(dialog).opacity === '1' &&
                !dialog.getAnimations().some(animation => animation.transitionProperty === 'opacity');
        }""")
        reader.locator('button[data-section="sources"]').click()
        sources = reader.locator(".answer-reader-sources a")
        expect(sources).to_have_count(3)
        expect(sources.last).to_have_attribute("href", "https://www.revosax.sachsen.de/vorschrift/19800")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            sources.last.click(trial=True)
            page.screenshot(path=Path(folder) / f"demo-quellen-{width}.png")
        page.keyboard.press("Escape")
        expect(page.locator(".demo-compare")).to_be_focused()
        page.locator("#toggleSidebarButton").click()
        page.locator("#newRunButton").click(timeout=5000)
        expect(page.locator(".demo-decision")).to_have_count(0)
        expect(page.locator("#postDemoLoginPrompt")).to_be_hidden()
        expect(page.locator(".agent-corrections")).to_have_count(0)
        assert page.evaluate("localStorage.getItem('consensio.autoApplyCorrections.v1')") == str(automatic).lower()
    finally:
        context.close()


def test_sample_chat_keeps_the_visitors_question(browser, phase4_server):
    question = "Wie wird das Wetter morgen in Leipzig?"
    context, page = _real_firebase_page(
        browser, phase4_server, initial_uid=None, path="/app?demo=1",
        init_script=f"localStorage.setItem('consensio.questionDraft.v1', '{question}')",
        before_goto=lambda page: page.set_viewport_size({"width": 390, "height": 844}))
    try:
        expect(page.locator("#threadAskText")).to_contain_text("buy the flat", timeout=30000)
        expect(page.locator("#questionInput")).to_have_value(question)
        page.wait_for_function("() => App.demoPlaying?.() === false", timeout=60000)
        expect(page.locator("#questionInput")).to_have_value(question)
        page.locator("#toggleSidebarButton").click()
        page.locator("#newRunButton").click()
        expect(page.locator("#questionInput")).to_have_value(question)
        expect(page.locator("#sendButton")).to_be_enabled()
        page.locator("#questionInput").click(trial=True)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / "demo-draft.png")
    finally:
        context.close()


def test_the_demo_leaves_the_comparison_clear_of_an_accounts_saved_question(browser, phase4_server):
    account = Account(browser, phase4_server, width=390)
    page = account.page
    question = "Wie wird das Wetter morgen in Leipzig?"
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.emulate_media(reduced_motion="reduce")
        page.goto(phase4_server + "/app?lang=de")
        page.wait_for_function("() => window.__consensioAuthState?.known === true")
        field = page.locator("#questionInput")
        field.fill(question)
        # A returning account restores the draft before Firebase answers.
        page.goto(phase4_server + "/app?demo=1")
        page.wait_for_function("() => window.App?.demoPlaying?.() === false", timeout=30000)
        expect(field).to_have_value(question)
        # A Playwright click alone would scroll the comparison into view.
        page.wait_for_function("""() => {
            const field = document.querySelector('.input-section');
            const fade = parseFloat(getComputedStyle(field, '::before').top);
            const compare = document.querySelector('.demo-compare');
            return compare && compare.getBoundingClientRect().bottom <= field.getBoundingClientRect().top + fade;
        }""")
        expect(page.locator(".agent-corrections-apply")).to_be_in_viewport()
        page.locator(".demo-compare").click()
        expect(page.locator("#modelAnswerReader")).to_be_visible()
        page.keyboard.press("Escape")
        page.locator("#toggleSidebarButton").click()
        page.locator("#newRunButton").click()
        expect(page.locator(".demo-decision")).to_have_count(0)
        expect(field).to_have_value(question)
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.__consensioAuthState?.known === true")
        expect(field).to_have_value(question)
    finally:
        account.context.close()
