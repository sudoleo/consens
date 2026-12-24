"""A pasted AI answer the Agent checked: a result card above the answer, built frontend, no providers.

Only turns of the former comparison mode have one: it checked a pasted text
(check_text); the one mode has no such check."""
import hashlib
import re

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401  (fixture)
from test_agent_chat_frontend import CATALOG, _choose_mode, _snapshot


CHAT, TURN = "a" * 32, "b" * 32
PASTED = ("Heat pumps work in old buildings when the flow temperature stays below 55 degrees.\n\n"
          "- You always need **underfloor heating** for that.\n"
          "- The state pays up to 70 percent of the costs.")
QUESTION = "Is this right?\n\n" + PASTED
ANSWER = "Mostly, but not the underfloor heating: larger radiators are often enough."
MODELS = [("openai", "OpenAI", "openai/gpt-5.4-mini", "GPT-5.4 Mini"),
          ("deepseek", "DeepSeek", "deepseek/deepseek-v4-flash", "DeepSeek V4 Flash"),
          ("gemini", "Gemini", "google/gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite")]


def _claim(sentence, agree, dissent=()):
    start = PASTED.index(sentence)
    return {"anchor": sentence, "start": start, "end": start + len(sentence), "agree": list(agree),
            "dissent": [{"model": m, "quote": "Larger radiators are often enough."} for m in dissent],
            "coverage": "split" if dissent else "supported" if len(agree) >= 2 else "thin"}


def _review():
    digest = hashlib.sha256(ANSWER.encode()).hexdigest()
    answers = [{"provider": p, "provider_label": label, "model": {"model": model, "label": name},
                "text": "Heat pumps work with low flow temperatures. Larger radiators are often enough.", "sources": []}
               for p, label, model, name in MODELS]
    passage = {"version": 1, "status": "succeeded", "comparison_id": "c1", "text": PASTED, "hash": "h",
               "answer_to": "Do heat pumps make sense in old buildings?",
               "models_compared": [m[1] for m in MODELS], "issues": [], "claims": [
                   _claim("Heat pumps work in old buildings when the flow temperature stays below 55 degrees.",
                          ["OpenAI", "DeepSeek", "Gemini"]),
                   _claim("You always need **underfloor heating** for that.", ["Gemini"], ["OpenAI", "DeepSeek"]),
                   _claim("The state pays up to 70 percent of the costs.", ["OpenAI"])]}
    return {"status": "succeeded", "answer_version": 1, "answer_hash": digest, "passage_check": passage,
            "versions": [{"id": 1, "text": ANSWER, "hash": digest, "status": "succeeded"}],
            "comparisons": [{"id": "c1", "basis_hash": "basis", "question": "Do heat pumps make sense in old buildings?",
                             "reason": "Check the pasted answer", "context": "", "status": "succeeded", "answers": answers}],
            "checks": [{"comparison_id": "c1", "basis_hash": "basis", "answer_hash": digest, "status": "succeeded",
                        # The answer's own statement, judged like any answer's.
                        "differences_data": {"claims": [{"anchor": ANSWER, "agree": ["OpenAI"], "coverage": "split",
                                                         "dissent": [{"model": "Gemini", "quote": "Underfloor heating is needed."}]}],
                                             "differences": [], "models_compared": [m[1] for m in MODELS]}}]}


SAVED = {"id": TURN, "turn_id": TURN, "question": QUESTION, "status": "completed", "execution_mode": "agent", "mode": "Agent",
         "consensus": ANSWER, "sources": [], "model_answers": {}, "agent_review": _review(),
         "agent_settings": {"model_id": "claude-haiku-4-5", "label": "Claude Haiku 4.5"}}


def _setup(page, requests):
    page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
    page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 0, "total_limit": 500}))
    page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
    page.route("**/chats", lambda r: _json(r, {"chat": {"id": CHAT, "execution_mode": "agent"}}))
    page.route("**/agent/models", lambda r: _json(r, CATALOG))
    # Nothing is sent: the chat is a saved one.
    page.route("**/agent", lambda r: (requests.append(r.request.post_data_json), _json(r, {"error": "Unexpected request"}, 500)))


# A colour-mix comes back as color(srgb 0..1), a plain colour as rgb(0..255).
# The ink itself is a slightly cool grey (34/36/40); the agree green is 20+ apart.
GREY = r"""el => { const value = getComputedStyle(el).backgroundColor;
    const scale = value.startsWith('color(') ? 255 : 1;
    const [r, g, b] = value.match(/[\d.]+/g).slice(0, 3).map(n => Number(n) * scale);
    return Math.max(r, g, b) - Math.min(r, g, b) <= 10; }"""


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True)])
def test_pasted_answer_check_is_a_card_above_the_answer(browser, phase4_server, width, dark):
    # The card starts folded under every Highlights setting; "Disagreements &
    # issues" is the default.
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700,
        init_script="localStorage.setItem('consensio.consensusHighlightMode.v1','concerns')")
    requests, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": 960})
        _setup(page, requests)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        # No hint at the feature: a new chat just asks.
        expect(page.locator("#questionInput")).to_have_attribute("placeholder", "Ask anything")

        # The saved chat, opened (bookmark path), the thread question set again
        # afterwards; the composer leaves the start screen as for any open chat.
        page.evaluate("""turn => {
            App.runRegistry.showSavedView({type: 'bookmark'}, {chatId: 'a'.repeat(32), turnId: turn.id, executionMode: 'agent',
                question: turn.question, consensus: turn.consensus, currentTurn: turn});
            App.setThreadQuestion(turn.question);
            window.exitHeroMode();
        }""", SAVED)
        page.wait_for_function("() => !document.body.classList.contains('is-hero') && "
                               "!document.body.classList.contains('composer-animating') && "
                               "!document.body.classList.contains('composer-gliding')")
        expect(page.locator("#agentAnswerBody")).to_contain_text(ANSWER)

        # The message stays as it was sent: plain text with its paragraphs, no marks.
        ask = page.locator("#threadAsk")
        expect(ask.locator(".pc-claim")).to_have_count(0)
        expect(ask.locator(".passage-check")).to_have_count(0)
        assert ask.locator("#threadAskText").evaluate("el => getComputedStyle(el).whiteSpace") == "pre-wrap"
        expect(ask.locator("#threadAskMore")).to_have_text("Show more")

        # The result is one card right above the answer.
        card = page.locator("#agentAnswer > .passage-check")
        expect(card).to_be_visible()
        assert card.evaluate("el => el.nextElementSibling.id") == "agentAnswerBody"
        # The result as one sentence, its number in the verdict colour; no label above it.
        headline = card.locator(".passage-check-headline")
        expect(headline).to_have_text("Models disagree with 1 of 3 statements in your text")
        figure = headline.locator(".passage-check-figure")
        assert figure.evaluate("el => getComputedStyle(el).color") != headline.evaluate("el => getComputedStyle(el).color")
        expect(card.locator(".passage-check-strip i")).to_have_count(3)
        # No box around it: no surface, no border; the text sits on a rail.
        assert card.evaluate("el => getComputedStyle(el).backgroundColor") == "rgba(0, 0, 0, 0)"
        assert card.evaluate("el => getComputedStyle(el).borderTopWidth") == "0px"
        assert card.locator(".passage-check-body").evaluate("el => getComputedStyle(el).borderLeftWidth") == "3px"
        expect(card.locator("button.passage-check-count")).to_have_count(3)
        quotes = card.locator(".passage-check-quote .pc-claim")
        expect(quotes).to_have_count(1)
        expect(quotes).to_have_text("You always need underfloor heating for that.")
        assert quotes.evaluate("el => getComputedStyle(el).backgroundColor") != "rgba(0, 0, 0, 0)"
        # Under the sentence: who disagrees and what one of them says instead,
        # readable, not a footnote; no grey rows between the quotes. There is
        # one grey for text: the verdict stands
        # out from the note by its size and the name in ink.
        verdict = card.locator(".passage-check-verdict")
        expect(verdict).to_have_text("2 of 3 models disagree – OpenAI: “Larger radiators are often enough.”")
        note = card.locator(".passage-check-note")
        size = "el => parseFloat(getComputedStyle(el).fontSize)"
        assert verdict.evaluate(size) > note.evaluate(size)
        assert verdict.locator(".passage-check-who").first.evaluate("el => getComputedStyle(el).color") != note.evaluate(
            "el => getComputedStyle(el).color")
        expect(card.locator(".passage-check-quotes > *")).to_have_count(1)
        expect(card).to_contain_text("Checked against 3 models that answered “Do heat pumps make sense in old buildings?” "
                                     "without seeing your text.")
        # On a phone the counts wrap as whole units, never as a lone dot.
        assert card.locator(".passage-check-count").evaluate_all("els => els.every(el => el.getClientRects().length === 1)")
        # The answer's own statements are checked and marked like any answer's.
        expect(page.locator("#agentAnswerBody .cx-claim")).to_have_count(1)
        _snapshot(page, f"passage-check-{width}")

        popover = page.locator("#claimPopover")
        if width >= 700:
            # With a mouse a quoted sentence previews like a sentence of the
            # answer; the click swaps the preview for the card, and closing
            # the card brings no preview back.
            quotes.hover()
            hover_card = page.locator(".insight-preview")
            expect(hover_card).to_be_visible()
            expect(hover_card.locator(".cx-card-tag")).to_have_text("In your text")
            quotes.click()
            expect(hover_card).to_be_hidden()
            expect(popover).to_be_visible()
            page.keyboard.press("Escape")
            expect(popover).to_be_hidden()
            page.wait_for_timeout(300)
            expect(hover_card).to_be_hidden()
            page.mouse.move(0, 0)

        # A count opens the same card as a checked answer sentence, with a
        # way to the model's own answer.
        card.locator('.passage-check-count[data-verdict="disputed"]').click()
        expect(popover).to_be_visible()
        expect(popover.locator(".cx-card-vs").first).to_be_visible()
        expect(popover).to_contain_text("Larger radiators are often enough.")
        _snapshot(page, f"passage-check-popover-{width}")
        page.keyboard.press("Escape")
        expect(popover).to_be_hidden()
        quotes.click()
        expect(popover).to_be_visible()
        popover.get_by_role("button", name=re.compile(r"^Open the full answer from ")).first.click()
        expect(page.locator(".answer-reader-dialog, .answer-reader")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.locator(".answer-reader-dialog, .answer-reader")).to_be_hidden()

        # The full text marks every sentence; what the Highlights setting does
        # not paint stays uncoloured, also under the pointer (no green).
        card.locator(".passage-check-toggle").click()
        marks = card.locator(".passage-check-text .pc-claim")
        expect(marks).to_have_count(3)
        assert marks.evaluate_all("els => els.map(el => el.dataset.verdict)") == ["holds", "disputed", "unconfirmed"]
        assert card.locator(".passage-check-text").evaluate("el => getComputedStyle(el).whiteSpace") == "pre-line"
        assert marks.nth(0).evaluate("el => el.classList.contains('is-quiet')")
        assert marks.nth(0).evaluate("el => getComputedStyle(el).backgroundColor") == "rgba(0, 0, 0, 0)"
        if width >= 700:
            marks.nth(0).hover()
            page.wait_for_timeout(250)
            hovered = marks.nth(0).evaluate("el => getComputedStyle(el).backgroundColor")
            assert marks.nth(0).evaluate(GREY), hovered
            assert hovered != "rgba(0, 0, 0, 0)"
        _snapshot(page, f"passage-check-full-{width}")
        expect(card.locator(".passage-check-toggle")).to_have_text("Show less")

        # As an earlier turn of the chat, the card stays with its answer.
        page.evaluate("turn => App.followup.renderStoredTurns([turn])", SAVED)
        history = page.locator("#threadHistory .thread-history-turn").first
        expect(history.locator(".thread-history-question .pc-claim")).to_have_count(0)
        history_card = history.locator(".thread-history-answer > .passage-check")
        expect(history_card).to_contain_text("Models disagree with 1 of 3 statements in your text")
        assert history_card.evaluate("el => el.nextElementSibling.classList.contains('thread-history-answer-body')")
        expect(history.locator(".thread-history-answer-body .cx-claim")).to_have_count(1)
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        assert requests == []
        assert errors == []
    finally:
        context.close()


def test_overlong_agent_message_is_stopped_with_a_clear_reason(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    requests, dialogs = [], []
    try:
        _setup(page, requests)
        page.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.dismiss()))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        # 600 words pass in Agent (it counts characters, like its server) ...
        page.locator("#questionInput").fill("word " * 600)
        assert page.evaluate("validateInputText()") is True
        # ... 8,001 characters do not.
        page.locator("#questionInput").fill("x" * 8001)
        page.evaluate("""() => {
          window.__composerNotices = 0;
          const show = App.composerNotice.show;
          App.composerNotice.show = (...args) => { window.__composerNotices += 1; return show(...args); };
        }""")
        page.locator("#sendButton").click()
        page.wait_for_timeout(300)
        # Said under the field, not in a browser window, and exactly once:
        # the click and the send path do not both check.
        expect(page.locator("#composerInputNotice")).to_contain_text("longer than 8,000 characters (it has 8,001)")
        assert page.evaluate("window.__composerNotices") == 1
        assert dialogs == []
        assert requests == []
        expect(page.locator("#questionInput")).to_have_value("x" * 8001)
    finally:
        context.close()


def test_a_paste_over_the_agent_limit_goes_along_as_a_text_file(browser, phase4_server):
    """A phone user pasted 8,678 characters and Send refused them: the paste
    itself becomes a text file, the words typed before it stay."""
    context, page = _real_firebase_page(browser, phase4_server)
    requests = []
    try:
        _setup(page, requests)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill("Build this app:")
        page.evaluate("""() => {
          const field = document.getElementById('questionInput');
          field.setSelectionRange(field.value.length, field.value.length);
          const data = new DataTransfer();
          data.setData('text/plain', 'Spec line. '.repeat(790));
          field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        }""")
        expect(page.locator("#attachmentBar .attachment-chip-name")).to_have_text("Pasted text.txt")
        expect(page.locator("#composerInputNotice")).to_contain_text(
            "would be over 8,000 characters, so it is attached as a text file")
        expect(page.locator("#questionInput")).to_have_value("Build this app:")
        assert page.evaluate("validateInputText()") is True
        assert requests == []
    finally:
        context.close()
