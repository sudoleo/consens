"""Built /app and real Firebase UI with isolated HTTP fixtures; no paid calls.

Uses the same writer-free server as the Phase-4 suite. Backend authorization,
receipts and real streaming parsing are covered separately in test_agent_runs.
"""
import json
import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, expect
from test_phase4_frontend import phase4_server, _real_firebase_page, _json

INCOMPLETE_NOTE = "This answer may be incomplete because it ended early. Everything received has been saved, and you can ask again at any time."

CATALOG = {"default_model_id": "deepseek/deepseek-v4.1-flash", "models": [
    {"id": "deepseek/deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash", "reasoning_efforts": ["default", "low", "high", "max"], "reasoning_available": True},
    {"id": "gpt-5.6-sol", "label": "GPT-5.6 Sol", "reasoning_efforts": ["default", "low", "medium", "high"], "reasoning_available": True},
    {"id": "plain", "label": "Model without reasoning", "reasoning_efforts": ["default"], "reasoning_available": False},
    {"id": "long", "label": "A model with a particularly long display name", "reasoning_efforts": ["default", "high"], "reasoning_available": True},
    {"id": "claude-haiku-4-5", "label": "Claude Haiku 4.5", "reasoning_efforts": ["default"], "reasoning_available": True,
     "tools_by_effort": {"default": ["web_search"]}},
]}


def _pro_account(catalog=CATALOG):
    """An account that has Agent from its first request on, as the server
    gives it to everyone. Without access the page opens in Compare."""
    def routes(page):
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda route: _json(route, catalog))
    return routes


def _choose_mode(page, mode):
    # The desktop-to-phone resize can still be folding the field when both
    # modes appear. A sheet opened mid-fold loses its anchor before the tap.
    page.wait_for_function("""() => document.getElementById('runModeControl')?.hidden === false
        && !document.body.classList.contains('composer-animating')
        && (innerWidth >= 1100 || document.body.classList.contains('is-sidebar-collapsed'))""")
    page.locator("#attachTrigger").click()
    page.locator(f'#runModeControl [data-value="{mode}"]').click()
    expect(page.locator("#runModeSelect")).to_have_value(mode)


def _snapshot(page, name):
    if not os.environ.get("AGENT_SCREENSHOTS"):
        return
    target = Path(os.environ["AGENT_SCREENSHOTS"])
    target.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(target / f"{name}.png"))


def _detailed_progress(page):
    """The live lines in full (Display switch "Detailed progress"), for cases
    that look at the trace line by line: every account
    starts with the calm line (agent-activity.js)."""
    page.evaluate("() => App.userSettings.set('detailed_progress', true)")


def _open_agent_level(page, level, tap=False):
    """Open the one Agent chip and enter a section of its menu.

    The chip carries the chat model and the comparison models; its menu opens
    on an overview ("Agent" and "Reviewers"). ``level`` is ``models`` (the
    provider overview or flat model list), ``secondary`` (reasoning) or
    ``companion`` (the comparison models).
    """
    chip = page.locator(".agent-model-picker .model-picker-display")
    row = page.locator(f'.agent-model-picker [data-picker-level="{level}"]')
    # A phone's empty start rests as the chat's pill (composer.css): the chip
    # is in the opened field. A tap that took the focus out of the field folds
    # it only afterwards (composer-collapse.js), on a busy machine under this
    # very click: a folded field is opened again, any other miss is a failure.
    folded = "() => document.body.classList.contains('composer-collapsed')"
    for last in (False, True):
        if page.evaluate(folded):
            field = page.locator("#questionInput")
            field.tap() if tap else field.click()
            page.wait_for_function("() => !document.body.classList.contains('composer-collapsed')"
                                   " && !document.body.classList.contains('composer-animating')")
        try:
            chip.tap(timeout=5000) if tap else chip.click(timeout=5000)
            break
        except PlaywrightTimeoutError:
            if last or not page.evaluate(folded):
                raise
    row.tap() if tap else row.click()
    # On a phone the level before slides away as an inert copy of the menu
    # for one motion (popover.js turn()); the tests mean the menu itself.
    page.wait_for_function("() => !document.querySelector('.model-picker-menu[data-sheet=\"ghost\"]')")


def _choose_effort(page, effort):
    _open_agent_level(page, "secondary")
    menu = page.locator(".agent-model-picker .model-picker-menu").bounding_box()
    assert menu["x"] >= 0 and menu["x"] + menu["width"] <= page.viewport_size["width"]
    assert menu["y"] >= 0 and menu["y"] + menu["height"] <= page.viewport_size["height"]
    theme = page.evaluate("() => document.body.classList.contains('dark-mode') ? 'dark' : 'light'")
    position = page.evaluate("() => document.body.classList.contains('is-hero') ? 'hero' : 'thread'")
    _snapshot(page, f"agent-effort-{position}-{page.viewport_size['width']}-{theme}")
    page.locator(f'.agent-model-picker [data-setting-value="{effort}"]').click()


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True), (320, False)])
def test_all_pro_chat_models_are_grouped_by_provider(browser, phase4_server, width, dark):
    from app.core import config as cfg
    from app.services.llm.agent_client import agent_model_options

    fixture = os.environ.get('AGENT_CATALOG_FIXTURE')
    catalog = json.loads(Path(fixture).read_text(encoding='utf-8')) if fixture else agent_model_options()
    assert cfg.PREMIUM_MODELS <= {model['id'] for model in catalog['models']}
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    try:
        page.set_viewport_size({'width': width, 'height': 900})
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        # /usage re-asserts the tier; premium chat models unlock only for Pro.
        page.route('**/usage', lambda r: _json(r, {'tier': 'pro', 'is_pro': True}))
        page.route('**/agent/models', lambda r: _json(r, catalog))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.body.classList.toggle('dark-mode', dark); document.documentElement.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, 'agent')
        expect(page.locator('#agentModelDropdown')).to_be_enabled()
        expect(page.locator('#agentModelDropdown option')).to_have_count(len(catalog['models']))
        for provider in cfg.PROVIDERS.values():
            _open_agent_level(page, 'models')
            menu = page.locator('.agent-model-picker .model-picker-menu').bounding_box()
            assert menu['x'] >= 0 and menu['x'] + menu['width'] <= width
            assert menu['y'] >= 0 and menu['y'] + menu['height'] <= 900
            expect(page.locator('.agent-model-picker button[data-model-group]')).to_have_count(len(cfg.PROVIDERS))
            expect(page.locator('.agent-model-picker button[data-model-group] > .model-picker-family-mark > img')).to_have_count(len(cfg.PROVIDERS))
            page.wait_for_function("() => [...document.querySelectorAll('.agent-model-picker .model-picker-family-mark > img')]"
                                   ".every(img => img.complete && img.naturalWidth > 0)")
            expect(page.locator('.agent-model-picker button[data-value]')).to_have_count(0)
            first = page.locator('.agent-model-picker button[data-model-group]').first
            first.scroll_into_view_if_needed()
            assert first.evaluate('el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }')
            _snapshot(page, f'agent-provider-picker-{width}')
            group = page.locator(f'.agent-model-picker button[data-model-group="{provider.key}"]')
            group.tap() if width < 700 else group.click()
            options = page.locator('.agent-model-picker button[data-value]')
            provider_models = [model for model in catalog['models'] if model['provider'] == provider.key]
            assert options.evaluate_all('items => items.map(item => item.dataset.value)') == [model['id'] for model in provider_models]
            for model in provider_models:
                if model.get('available') is False:
                    unavailable = page.locator(f'#agentModelControls [data-value="{model["id"]}"]')
                    expect(unavailable).to_be_disabled()
                    expect(unavailable).to_contain_text(model['unavailable_reason'])
                    unavailable.scroll_into_view_if_needed()
                    _snapshot(page, f'agent-unavailable-{provider.key}-{width}')
            model = next(model for model in reversed(provider_models) if model.get('available') is not False)
            selected = page.locator(f'#agentModelControls [data-value="{model["id"]}"]')
            selected.scroll_into_view_if_needed()
            _snapshot(page, f'agent-provider-models-{provider.key}-{width}')
            selected.click()
            expect(page.locator('#agentModelDropdown')).to_have_value(model['id'])
            if 'high' in model['reasoning_efforts']:
                _choose_effort(page, 'high')
                expect(page.locator('#agentReasoningEffort')).to_have_value('high')
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
    finally:
        context.close()


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True)])
def test_saved_interruption_keeps_reason_and_partial_answer_visible(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server)
    errors, paid = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: paid.append(request.url) if request.url.endswith("/agent") else None)
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/agent/budget", lambda r: _json(r, {"token_budget": {"limit": 250000, "used": 30842, "remaining": 219158}}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        reason = "The model provider stopped responding. Your available answer has been saved."
        turn = {"id": "b" * 32, "question": "Compare the available options.", "status": "failed", "error_code": "agent_failed",
            "execution_mode": "agent", "consensus": "## Available result\n\nThe independent answers identify two useful options. The review is incomplete.",
            "agent_settings": {"model_id": CATALOG["default_model_id"], "label": "DeepSeek V4.1 Flash"},
            "agent_failure": {"code": "provider_timeout", "error": reason},
            "agent_usage": {"input_tokens": 28000, "output_tokens": 2842, "complete": True}}
        bookmark = {"id": "interruption", "chat_id": "a" * 32, "mode": "Agent", "execution_mode": "agent",
            "query": turn["question"], "responses": {"consensus": turn["consensus"]}}
        page.route("**/bookmarks/interruption/conversation*", lambda r: _json(r, {"chat_id": "a" * 32, "turns": [turn], "has_more": False}))
        page.route("**/bookmarks/interruption", lambda r: _json(r, {"bookmark": bookmark}))
        page.evaluate("async () => { await window.openBookmark('interruption'); }")
        expect(page.locator("#agentAnswerError")).to_have_text(INCOMPLETE_NOTE)
        expect(page.locator("#agentAnswerError")).to_be_visible()
        expect(page.locator("#agentAnswerBody h2")).to_have_text("Available result")
        expect(page.locator("#agentAnswerActivity > details > summary")).to_contain_text("Broke off")
        expect(page.locator("#agentRecover")).not_to_be_visible()
        page.locator("#agentAnswerError").scroll_into_view_if_needed()
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        _snapshot(page, f"agent-saved-interruption-{width}")
        assert not paid and not errors
    finally:
        context.close()


@pytest.mark.parametrize("width", [1280, 390])
@pytest.mark.parametrize("content", ["partial", "comparison", "empty"])
def test_failed_stream_adopts_saved_bookmark_and_survives_reload(browser, phase4_server, width, content):
    context, page = _real_firebase_page(browser, phase4_server)
    errors, calls, bookmarks, turns = [], [], [], []
    chat_id = "a" * 32
    reason = "The model provider stopped responding. Your available answer has been saved."
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/agent/budget", lambda r: _json(r, {"token_budget": {"limit": 250000, "used": 1000, "remaining": 249000}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": chat_id, "execution_mode": "agent"}}))
        page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": bookmarks, "next_cursor": None}))
        page.route("**/bookmarks/*/conversation*", lambda r: _json(r, {"chat_id": chat_id, "turns": turns, "has_more": False}))
        page.route("**/bookmarks/*", lambda r: _json(r, {"bookmark": bookmarks[0]}))

        def answer(route):
            body = route.request.post_data_json
            calls.append(body)
            turn = {"id": "b" * 32, "question": body["question"], "status": "failed", "execution_mode": "agent",
                "consensus": "## Available result\n\nThe independent answers are preserved." if content == 'partial' else '',
                "agent_settings": {"model_id": body["model_id"], "label": "DeepSeek V4.1 Flash"},
                "agent_failure": {"code": "provider_timeout", "error": reason},
                "agent_review": {"status": "failed", "comparisons": []}}
            if content == 'comparison':
                turn['agent_review']['comparisons'] = [{"id": "comparison-1", "question": "Compare options", "answers": [{
                    "provider": "openai", "provider_label": "OpenAI", "model": {"label": "GPT", "model": "gpt"},
                    "text": "Independent evidence remains available.", "sources": []}]}]
            turns.append(turn)
            bookmark = {"id": body["bookmark_id"], "chat_id": chat_id, "turn_id": turn["id"], "title": body["question"],
                "query": body["question"], "mode": "Agent", "execution_mode": "agent", "has_consensus": True,
                "responses": {"consensus": turn["consensus"]}}
            bookmarks.append(bookmark)
            failure = {"error": reason, "recoverable": True, "recovery_state": "saved",
                "saved_answer": {"chat_id": chat_id, "turn_id": turn["id"], "turn": turn,
                    "response": turn["consensus"], "bookmark_meta": bookmark}}
            route.fulfill(content_type="text/event-stream", body="event: error\ndata: " + json.dumps(failure) + "\n\n")

        page.route("**/agent", answer)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill("Preserve this interrupted answer")
        page.locator("#sendButton").click()
        if content == 'partial':
            expect(page.locator("#agentAnswerBody h2")).to_have_text("Available result")
        else:
            expect(page.locator("#agentAnswerBody")).to_be_empty()
        expect(page.locator("#agentAnswerError")).to_have_text(INCOMPLETE_NOTE if content == "partial" else reason)
        expect(page.locator("#agentRecover")).not_to_be_visible()
        page.wait_for_function("() => App.runRegistry.visible()?.bookmark.uiReady === true")
        bookmark_id = bookmarks[0]["id"]
        expect(page.locator(f'.bookmark[data-id="{bookmark_id}"]')).to_have_count(1)

        page.reload(wait_until="domcontentloaded")
        row = page.locator(f'.bookmark[data-id="{bookmark_id}"]')
        expect(row).to_have_count(1)
        if width < 1100 and page.locator("#toggleSidebarButton").get_attribute("aria-expanded") != "true":
            page.locator("#toggleSidebarButton").click()
        row.click()
        if content == 'partial':
            expect(page.locator("#agentAnswerBody h2")).to_have_text("Available result")
        else:
            expect(page.locator("#agentAnswerBody")).to_be_empty()
        expect(page.locator("#agentAnswerError")).to_have_text(INCOMPLETE_NOTE if content == "partial" else reason)
        expect(page.locator("#agentRecover")).not_to_be_visible()
        if content == 'comparison':
            # A phone keeps Answers behind "…" (answer-copy.js).
            if width <= 640:
                page.locator('#agentAnswer .agent-more-pill').click()
                page.locator('.answer-more-menu .bookmark-menu-item').click()
            else:
                page.locator('.agent-evidence-link[data-section="answers"]').click()
            expect(page.locator('#modelAnswerReader')).to_contain_text('Independent evidence remains available.')
        if content == 'empty':
            turns.append({**turns[0], "id": "c" * 32, "position": 2, "status": "completed",
                          "question": "Next message", "consensus": "A later successful answer.", "agent_failure": None})
            page.reload(wait_until='domcontentloaded')
            page.evaluate("id => window.openBookmark(id)", bookmark_id)
            expect(page.locator('#threadHistory')).to_contain_text(reason)
            expect(page.locator('#agentAnswerBody')).to_contain_text('A later successful answer.')
        assert len(calls) == 1 and not errors
    finally:
        context.close()


@pytest.mark.parametrize("width,dark", [(1280, False), (390, False), (390, True), (320, False)])
def test_single_agent_send_followup_restore_and_layout(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, requested, calls = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requested.append(request.url.split("?")[0]))
    chat_id = "a" * 32
    turns = []
    bookmark = {}
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True,
            "agent_access": True, "limit": 500, "deep_limit": 50}))
        # Even an exhausted consensus allowance must not block shadow billing.
        page.route("**/usage", lambda route: _json(route, {"tier": "pro", "is_pro": True,
            "remaining": 0, "deep_remaining": 0, "total_limit": 500, "deep_total_limit": 50}))
        page.route("**/api/my/memory", lambda route: _json(route, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": chat_id, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda route: _json(route, {**CATALOG, "new_chat": True}))
        def answer(route):
            nonlocal chat_id
            body = route.request.post_data_json
            if not calls:
                chat_id = body["chat_id"]
            calls.append(body)
            turn_id = f"{len(turns) + 1:032x}"
            text = f"A **single model** answers: {body['question']}\n\nNo comparison was requested."
            model = next(item for item in CATALOG["models"] if item["id"] == body["model_id"])
            activity = [{"version": 1, "step_id": "completion:0", "id": "r1", "kind": "reasoning", "format": "summary", "text": "I am considering the question carefully."}]
            turn = {"id": turn_id, "turn_id": turn_id, "question": body["question"],
                "status": "completed", "position": len(turns) + 1, "mode": "Agent", "execution_mode": "agent",
                "consensus": text, "differences": "", "differences_data": None, "model_answers": {}, "sources": []}
            turn.update(agent_settings={"model_id": model["id"], "label": model["label"], "reasoning_effort": body["reasoning_effort"]},
                agent_activity=activity, agent_usage={"input_tokens": 1000, "output_tokens": 100, "estimated_cost_nano_usd": 180600})
            turns.append(turn)
            bookmark.update(id=body["bookmark_id"], query=body["question"], title="Explain the first step",
                mode="Agent", execution_mode="agent", chat_id=chat_id, turn_id=turn_id,
                responses={"consensus": text, "differences": ""}, sources=[])
            meta = {"id": body["bookmark_id"], "title": bookmark["title"], "query": body["question"],
                    "mode": "Agent", "has_consensus": True}
            final = {"chat_id": chat_id, "turn_id": turn_id, "response": text, "turn": turn, "bookmark_meta": meta}
            stream = "event: activity\ndata: " + json.dumps(activity[0]) + "\n\n"
            stream += "event: delta\ndata: " + json.dumps({"text": text}) + "\n\n"
            stream += "event: final\ndata: " + json.dumps(final) + "\n\n"
            route.fulfill(content_type="text/event-stream", body=stream)
        page.route("**/agent", answer)
        page.route("**/bookmarks/*/conversation*", lambda route: _json(route, {"chat_id": chat_id, "turns": turns, "next_cursor": None, "has_more": False}))
        page.route("**/bookmarks/*", lambda route: _json(route, {"bookmark": bookmark}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        assert not errors
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        greeting = page.locator(".hero-greeting-main")
        expect(greeting).to_be_visible()
        if width >= 641:
            expect(greeting.locator(".hero-invite:visible")).to_have_text("What should we look into?")
        else:
            expect(greeting.locator(":scope > span:visible")).to_have_text(["Get a second opinion.", "And a third."])
        expect(page.locator("#viewSwitchConsensus")).to_have_text("Chat")
        expect(page.locator(".demo-chip")).not_to_be_visible()
        _open_agent_level(page, "models")
        expect(page.locator(".agent-model-picker .model-picker-menu")).to_be_visible()
        menu = page.locator(".agent-model-picker .model-picker-menu").bounding_box()
        assert menu["x"] >= 0 and menu["x"] + menu["width"] <= width
        if os.environ.get("AGENT_SCREENSHOTS"):
            target = Path(os.environ["AGENT_SCREENSHOTS"])
            target.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(target / f"agent-picker-{width}-{'dark' if dark else 'light'}.png"))
        if width == 1280:
            page.locator('#agentModelControls [data-value="deepseek/deepseek-v4.1-flash"]').focus()
            page.keyboard.press("ArrowDown")
            page.keyboard.press("Enter")
        else:
            page.locator('#agentModelControls [data-value="gpt-5.6-sol"]').click()
        _choose_effort(page, "medium")
        _snapshot(page, f"agent-composer-{width}-{'dark' if dark else 'light'}")
        expect(page.locator("#runModeSelect")).to_have_value("agent")
        page.locator("#questionInput").fill("Explain the first step")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Explain the first step")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        expect(page.locator('#questionInput')).to_have_attribute('placeholder', 'Ask a follow-up')
        expect(page.locator('#sendButton')).to_be_disabled()
        # The answer actions live in the shared footer.
        expect(page.locator('#agentAnswer .agent-answer-actions')).to_have_count(0)
        expect(page.locator('#agentAnswer').get_by_role('button', name='Follow up')).to_have_count(0)
        page.locator('#questionInput').click()
        expect(page.locator('#questionInput')).to_be_focused()
        expect(page.locator("#agentAnswer")).to_be_visible()
        expect(page.locator("#consensusOutput")).not_to_be_visible()
        # An open Agent chat keeps its family; Compare needs a new chat.
        expect(page.locator('#runModeSelect option[value="consensus"]')).to_have_count(0)
        expect(page.locator('#runModeSelect option[value="compare"]')).to_be_disabled()
        expect(page.locator("#agentAnswerLabel")).to_have_count(0)
        assert page.locator("#threadAsk").evaluate("el => getComputedStyle(el).display") == "flex"
        expect(page.locator("#threadAsk .thread-ask-label")).to_have_count(0)
        expect(page.locator("#agentAnswerActivity .agent-activity-marker")).to_have_count(0)
        page.locator("#questionInput").fill("Now explain the next step")
        expect(page.locator('#questionInput')).to_have_value('Now explain the next step')
        expect(page.locator('#questionInput')).to_be_focused()
        _open_agent_level(page, "models")
        page.locator('#agentModelControls [data-value="deepseek/deepseek-v4.1-flash"]').click()
        _choose_effort(page, "low")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded' && App.runRegistry.visible().question.includes('next')")
        expect(page.locator("#threadHistory")).to_contain_text("Explain the first step")
        expect(page.locator("#threadHistory .thread-history-answer-label")).to_have_count(0)
        expect(page.locator('#threadHistory .thread-ask-label')).to_have_count(0)
        expect(page.locator("#agentAnswerLabel")).to_have_count(0)
        expect(page.locator("#agentAnswerActivity")).to_contain_text("I am considering")
        expect(page.locator("#agentAnswerActivity > details")).not_to_have_attribute("open", "")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Now explain the next step")
        assert len(calls) == 2
        if width == 390:
            previous = page.locator("#threadHistory .thread-history-answer").first
            summary = previous.locator(".agent-activity > summary")
            copy = previous.locator(".agent-copy-pill")
            expect(copy).to_be_visible()
            left, right = copy.bounding_box(), summary.bounding_box()
            assert abs(left["y"] - right["y"]) <= 2
            assert left["x"] + left["width"] <= right["x"]
            summary.tap()
            expect(previous.locator(".agent-activity-content")).to_be_visible()
            summary.tap()
        assert calls[0]["chat_id"] == calls[1]["chat_id"]
        assert calls[0]["new_chat"]["title"] == "Explain the first step" and "new_chat" not in calls[1]
        assert not any(url.endswith("/chats") for url in requested)
        assert calls[0]["model_id"] == "gpt-5.6-sol" and calls[0]["reasoning_effort"] == "medium"
        assert calls[1]["model_id"] == "deepseek/deepseek-v4.1-flash"
        assert not any(url.endswith(("/prepare", "/consensus", "/context")) or "/ask_" in url for url in requested)
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        screenshot_dir = os.environ.get("AGENT_SCREENSHOTS")
        if screenshot_dir:
            target = Path(screenshot_dir)
            target.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(target / f"agent-{width}-{'dark' if dark else 'light'}.png"), full_page=True)
        # Exercise real bookmark materialization after throwing away run state.
        page.evaluate("() => App.runRegistry.clearAll('test-reload')")
        # The real bookmark row already routes through the public load path.
        if width < 1100 and page.locator("#toggleSidebarButton").get_attribute("aria-expanded") != "true":
            page.locator("#toggleSidebarButton").click()
        page.locator(f'.bookmark[data-id="{bookmark["id"]}"]').click()
        expect(page.locator("#agentAnswer")).to_be_visible()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Now explain the next step")
        expect(page.locator("#agentAnswerActivity")).to_contain_text("I am considering")
        expect(page.locator("#threadHistory .thread-history-answer-label, #agentAnswerLabel")).to_have_count(0)
        expect(page.locator("#agentReasoningEffort")).to_have_value("low")
        if width < 1100 and page.locator("#toggleSidebarButton").get_attribute("aria-expanded") == "true":
            page.locator("#sidebarToggleInner").click()
        page.locator("#agentAnswerActivity > details > summary").click()
        expect(page.locator("#agentAnswerActivity .agent-activity-reasoning")).to_be_visible()
        expect(page.locator("#agentAnswerActivity .agent-usage")).to_contain_text("tokens")
        assert page.evaluate("App.agentChat.isSelected()")
        if width < 1100 and page.locator("#toggleSidebarButton").get_attribute("aria-expanded") != "true":
            page.locator("#toggleSidebarButton").click()
        page.locator("#newRunButton").click()
        if width < 1100 and page.locator("#toggleSidebarButton").get_attribute("aria-expanded") == "true":
            page.locator("#sidebarToggleInner").click()
        expect(page.locator('#runModeSelect option[value="compare"]')).to_be_enabled()
        _choose_mode(page, "compare")
        expect(page.locator("#agentAnswer")).not_to_be_visible()
        # One name in every mode: the pill keeps its word.
        expect(page.locator("#viewSwitchConsensus")).to_have_text("Chat")
        expect(page.locator("#newRunButton")).to_have_text("New chat")
        assert not errors
    finally:
        context.close()


def _agent_frames(events):
    """The server's wire format: 2 KiB padding, then numbered frames (agent.py pack)."""
    from app.services.llm.streaming import SSE_PADDING
    return SSE_PADDING + "".join(f"id: {seq}\nevent: {kind}\ndata: {json.dumps(data)}\n\n"
                                 for seq, (kind, data) in enumerate(events, start=1))


@pytest.mark.parametrize("width", [1280, 390])
def test_buffering_proxy_shows_polled_progress_before_the_answer(browser, phase4_server, width):
    """A proxy that releases the Agent stream only at its end (company networks).

    The POST /agent route plays that proxy: it holds the request and delivers
    the whole body at once, after the test has seen the progress the browser
    fetched from GET /agent/chats/{chat}/live in the meantime.
    """
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, held, polls = [], [], []
    available = [2]  # frames the run has produced so far
    page.on("pageerror", lambda error: errors.append(str(error)))
    chat_id, turn_id = "a" * 32, "1".rjust(32, "0")
    text = "Partial answer arrives in full."
    reasoning = {"version": 1, "step_id": "completion:0", "kind": "reasoning", "id": "r1", "format": "summary",
                 "text": "Checking the sources behind the proxy."}
    events = [("accepted", {"chat_id": chat_id, "turn_id": turn_id}), ("activity", reasoning),
              ("delta", {"type": "delta", "text": "Partial answer "}), ("delta", {"type": "delta", "text": "arrives in full."})]
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda route: _json(route, CATALOG))
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": chat_id, "execution_mode": "agent"}}))
        page.route("**/bookmarks/**", lambda route: _json(route, {"bookmark": {}}))
        page.route("**/agent", lambda route: held.append(route))

        def live(route):
            polls.append(route.request.url)
            after = int(re.search(r"after=(\d+)", route.request.url).group(1))
            # The run is still going: only the first frames exist so far.
            count = available[0]
            sent = [{"seq": seq, "type": kind, "data": data} for seq, (kind, data) in enumerate(events[:count], start=1) if seq > after]
            _json(route, {"events": sent, "last_seq": max(after, count), "done": False, "known": True, "more": False})
        page.route("**/agent/chats/*/live*", live)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        page.evaluate("""() => { window.__tracked = []; const track = window.trackUmamiEvent;
          window.trackUmamiEvent = (name, data) => { window.__tracked.push(name); return track?.(name, data); }; }""")
        # This proxy holds back the headers too (a held route sends nothing):
        # polling starts after the wait for them (agent-live.js UNANSWERED_MS,
        # 10 s), shortened here; the silence after headers is unit-tested.
        page.evaluate("() => { App.agentLive.UNANSWERED_MS = 2000; }")
        page.locator("#questionInput").fill("Answer behind a buffering proxy")
        page.locator("#sendButton").click()

        # Nothing arrives over the stream, yet the progress shows up.
        progress = page.locator("#agentAnswerActivity .agent-progress")
        expect(progress).to_contain_text(reasoning["text"], timeout=15000)
        # The writing phase uses the header once the answer starts.
        available[0] = 3
        expect(page.locator("#agentAnswerBody")).to_contain_text("Partial answer")
        expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_contain_text("Writing")
        expect(progress).to_be_hidden()
        expect(progress).not_to_contain_text(reasoning["text"])
        assert page.evaluate("() => App.runRegistry.visible().status") == "running"
        request = held[0].request.post_data_json
        assert f"request_id={request['client_request_id']}" in polls[0] and polls[0].endswith("after=0")
        page.wait_for_function("() => window.__tracked.includes('app_stream_buffered')")

        # The proxy releases everything at once: frames 1-3 again, then the rest.
        turn = {"id": turn_id, "turn_id": turn_id, "question": request["question"], "status": "completed",
                "position": 1, "mode": "Agent", "execution_mode": "agent", "consensus": text, "differences": "",
                "differences_data": None, "model_answers": {}, "sources": [], "agent_activity": [reasoning]}
        meta = {"id": request["bookmark_id"], "title": request["question"], "query": request["question"],
                "mode": "Agent", "has_consensus": True}
        final = {"chat_id": chat_id, "turn_id": turn_id, "response": text, "turn": turn, "bookmark_meta": meta}
        held[0].fulfill(status=200, headers={"Content-Type": "text/event-stream", "Cache-Control": "private, no-store, no-transform"},
                        body=_agent_frames([*events, ("final", final)]))
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        body = page.locator("#agentAnswerBody")
        expect(body).to_contain_text(text)
        assert body.inner_text().count("Partial answer") == 1
        assert page.evaluate("() => window.__tracked.filter(name => name === 'app_stream_buffered').length") == 1
        settled = len(polls)
        page.wait_for_timeout(2000)
        assert len(polls) == settled  # polling ended with the run
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True), (320, False)])
def test_live_reasoning_disclosure_and_stop(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda route: _json(route, CATALOG))
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        # Exercise the production SSE parser with a stream that remains open.
        # Mock fetch honors AbortSignal just as the real network request does.
        page.evaluate("""() => {
          const original = window.fetch;
          window.fetch = async (url, options) => {
            if (url !== '/agent') return original(url, options);
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({ start(controller) {
              window.__emitAgent = event => controller.enqueue(encoder.encode('event: activity\\ndata: ' + JSON.stringify(event) + '\\n\\n'));
              window.__emitAgent({version:1, step_id:'completion:0', kind:'reasoning', id:'r1', format:'summary', text:'Checking the assumptions.', append:true});
              options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')));
            }}), {headers:{'Content-Type':'text/event-stream'}});
          };
        }""")
        page.locator("#questionInput").fill("Think about this question")
        send = page.locator("#sendButton")
        expect(send.locator(".send-arrow")).to_be_visible()
        expect(send.locator(".send-stop")).to_be_hidden()
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerActivity .agent-progress .agent-current-status")).to_have_text("Thinking…")
        expect(send.locator(".send-stop")).to_be_visible()
        expect(send.locator(".send-arrow")).to_be_hidden()
        expect(send).to_have_attribute("aria-label", "Stop answer")
        expect(page.locator("#agentAnswerActivity .agent-progress")).to_be_visible()
        expect(page.locator("#agentAnswerActivity > details")).not_to_have_attribute('open', '')
        expect(page.locator("#agentAnswerBody")).to_be_empty()
        # Model and reasoning stay open while it answers: the pick
        # is for the next message, which the menu says once.
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        expect(page.locator("#agentModelDropdown")).to_have_attribute("data-running", "true")
        chip = page.locator(".agent-model-picker .model-picker-display")
        expect(chip).to_be_enabled()
        if width < 700:
            # Sending collapses mobile controls; focus opens the actual composer.
            page.locator("#questionInput").click()
        expect(chip).to_be_visible()
        chip.click()
        expect(page.locator('.agent-model-picker [data-picker-level="models"]')).to_be_enabled()
        expect(page.locator('.agent-model-picker [data-picker-level="companion"]')).to_be_enabled()
        expect(page.locator('.agent-model-picker .model-picker-note')).to_have_text(
            "The running response keeps its settings. Changes apply to your next message.")
        page.keyboard.press("Escape")
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:0', kind:'status', id:'allowance',
          status:'waiting', text:'Waiting for active model calls to finish and release their unused allowance.'})""")
        expect(page.locator('#agentAnswerActivity .agent-progress .agent-current-status')).to_have_text('Waiting for available tokens…')
        expect(page.locator('#agentAnswerActivity .agent-progress')).to_contain_text('release their unused allowance')
        expect(page.locator('#agentAnswerActivity > details')).not_to_have_attribute('open', '')
        if width == 1280:
            # The chat list says what the head says (UX audit E2): the run
            # works on by itself; the line above names the wait.
            expect(page.locator('.bookmark.run-entry')).to_have_attribute('title', re.compile('^Working '))
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        _snapshot(page, f"agent-allowance-wait-{width}-{'dark' if dark else 'light'}")
        page.evaluate("() => window.__emitAgent({version:1, step_id:'completion:0', kind:'status', id:'resumed', status:'working'})")
        title = page.locator("#agentAnswerActivity .agent-activity-title")
        assert title.evaluate("el => getComputedStyle(el).animationName") == "none"
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:0', kind:'reasoning', id:'r1',
          format:'summary', text:'I am considering compare_models to check independent perspectives, then judge_answer.'})""")
        expect(page.locator('.agent-progress .agent-tool-mention')).to_have_count(0)
        expect(page.locator('.agent-progress')).to_contain_text('compare_models')
        expect(page.locator('.agent-progress-action')).to_have_count(0)
        _snapshot(page, f"agent-tool-mentioned-{width}-{'dark' if dark else 'light'}")
        page.locator('#agentAnswerActivity > details > summary').click()
        expect(page.locator('#agentAnswerActivity .agent-activity-reasoning')).to_be_visible()
        if width == 1280:
            expect(page.locator(".bookmark.run-entry")).to_have_attribute("title", re.compile("^Working "))
            expect(page.locator("#newRunButton")).to_have_text("New chat")
        page.locator('#agentAnswerActivity > details > summary').click()
        page.evaluate("() => window.__emitAgent({version:1, step_id:'completion:0', kind:'tool', id:'tool1', name:'compare_models', status:'running'})")
        expect(page.locator('.agent-progress .agent-current-status')).to_have_text('Comparing perspectives…')
        expect(title).to_contain_text('Working for')
        expect(title).to_be_visible()
        expect(page.locator('.agent-progress-action')).to_have_count(0)
        expect(page.locator('.agent-progress .agent-current-status')).to_have_count(1)
        _snapshot(page, f"agent-tool-active-{width}-{'dark' if dark else 'light'}")
        page.evaluate("() => window.__emitAgent({version:1, step_id:'completion:0', kind:'tool', id:'tool1', name:'compare_models', status:'succeeded'})")
        page.locator('#agentAnswerActivity > details > summary').click()
        # Long legacy traces become short highlights, not a scrolling wall.
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:0', kind:'reasoning', id:'r2',
          format:'text', text:'A measured reasoning step.\\n'.repeat(100), append:true})""")
        content = page.locator("#agentAnswerActivity .agent-activity-content")
        expect(content).to_contain_text("A measured reasoning step.")
        assert len(content.inner_text()) < 600
        # Expanded history flows with the conversation, without a tiny nested scroller.
        page.evaluate("""() => { for (let i = 3; i < 7; i++) window.__emitAgent({version:1, step_id:'completion:' + i,
          kind:'reasoning', id:'r' + i, format:'summary', text:'Comparing the supporting evidence.\\nChecking whether sources agree.\\nIdentifying remaining uncertainty.'}); }""")
        expect(content).to_contain_text('Identifying remaining uncertainty.')
        assert content.evaluate('el => el.scrollHeight - el.clientHeight') <= 1
        content.evaluate("el => { el.scrollTop = 0; }")
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:0', kind:'reasoning', id:'r2',
          format:'text', text:'End of reasoning.', append:true})""")
        expect(content).to_contain_text("End of reasoning.")
        assert content.evaluate("el => el.scrollTop") == 0
        page.emulate_media(reduced_motion="reduce")
        assert title.evaluate("el => getComputedStyle(el).animationName") == "none"
        page.locator("#agentAnswerActivity > details > summary").click()
        page.evaluate("() => window.__emitAgent({version:1, step_id:'completion:0', kind:'reasoning', id:'r1', format:'summary', text:' Still checking.', append:true})")
        expect(page.locator("#agentAnswerActivity > details")).not_to_have_attribute("open", "")
        # The send button's existing duplicate-gesture guard elapses naturally
        # while opening and closing the disclosure.
        page.wait_for_function("() => Date.now() - App.runRegistry.visible().startedAt > 800")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")
        expect(send.locator(".send-arrow")).to_be_visible()
        expect(send.locator(".send-stop")).to_be_hidden()
        expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_have_text(re.compile(r"^Stopped after \d+(?:m \d+)?s$"))
        expect(page.locator("#agentAnswerError")).not_to_be_visible()
        assert title.evaluate("el => getComputedStyle(el).animationName") == "none"
    finally:
        context.close()


def test_a_stopped_message_stays_one_chat_that_can_be_deleted(browser, phase4_server):
    """Stop, the pencil, Send again: one chat in the sidebar, which its menu
    deletes without a reload (agent-chat.js keepStoppedChat)."""
    context, page = _real_firebase_page(browser, phase4_server)
    created, deleted = [], []
    try:
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/agent/models", lambda route: _json(route, CATALOG))

        def chats(route):
            if route.request.method == "POST":
                created.append(route.request.post_data_json)
            _json(route, {"chat": {"id": "a" * 32}})
        page.route("**/chats", chats)
        page.route("**/agent/chats/*/requests/*/stop", lambda route: _json(route, {"status": "stopping"}))

        def bookmark(route):
            assert route.request.method == "DELETE", route.request.method
            deleted.append(route.request.post_data_json)
            _json(route, {"status": "success", "message": "Bookmark deleted."})
        page.route("**/bookmark", bookmark)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        # Each message works until it is stopped.
        page.evaluate("""() => {
          const original = window.fetch;
          window.__agentBodies = [];
          window.fetch = async (url, options) => {
            if (url !== '/agent') return original(url, options);
            const body = JSON.parse(options.body);
            window.__agentBodies.push(body);
            const encoder = new TextEncoder();
            const frame = (type, data) => encoder.encode('event: ' + type + '\\ndata: ' + JSON.stringify(data) + '\\n\\n');
            return new Response(new ReadableStream({ start(controller) {
              controller.enqueue(frame('accepted', { chat_id: body.chat_id, turn_id: String(window.__agentBodies.length).repeat(32) }));
              controller.enqueue(frame('delta', { text: 'Half of an SVG' }));
              options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')));
            }}), {headers: {'Content-Type': 'text/event-stream'}});
          };
        }""")
        page.locator("#questionInput").fill("Gemini Neon please: Generate an SVG of a pelican riding a bicycle")
        page.locator("#sendButton").click()
        expect(page.locator(".bookmark.run-entry")).to_have_attribute("title", re.compile("^Working "))
        page.wait_for_function("() => App.runRegistry.visible()?.metadata.agentTurnId")
        # The send button's duplicate-gesture guard.
        page.wait_for_function("() => Date.now() - App.runRegistry.visible().startedAt > 800")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")
        rows = page.locator("#bookmarksContainer .bookmark")
        expect(rows).to_have_count(1)
        expect(page.locator(".bookmark.run-entry")).to_have_count(0)
        expect(rows.first.locator(".bookmark-menu-button")).to_have_count(1)

        page.locator("#threadAsk .thread-ask-edit").click()
        field = page.locator("#questionInput")
        expect(field).to_have_value("Gemini Neon please: Generate an SVG of a pelican riding a bicycle")
        field.fill("Qwen4 please: Generate an SVG of a pelican riding a bicycle")
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__agentBodies.length === 2")
        first, second = page.evaluate("() => window.__agentBodies")
        assert len(created) == 1, created
        assert second["chat_id"] == first["chat_id"] == "a" * 32
        assert second["bookmark_id"] == first["bookmark_id"]
        expect(rows).to_have_count(1)
        expect(page.locator(".bookmark.run-entry")).to_have_attribute("title", re.compile("^Working "))
        # The stopped message stands above the new one, as a reload shows it.
        expect(page.locator("#threadHistory .thread-history-question-text")).to_have_text(
            "Gemini Neon please: Generate an SVG of a pelican riding a bicycle")
        page.wait_for_function("() => Date.now() - App.runRegistry.visible().startedAt > 800")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")

        row = rows.first
        row.hover()
        row.locator(".bookmark-menu-button").click()
        page.locator('.bookmark-menu-item[data-action="delete"]').click()
        expect(page.locator("#bookmarksContainer .bookmark:not(.is-undo-pending)")).to_have_count(0)
        # Undo's few seconds pass; the deletion names the chat, whose entry
        # the stop may not have saved yet.
        page.wait_for_function("() => document.querySelectorAll('#bookmarksContainer .bookmark').length === 0", timeout=15000)
        assert deleted == [{"id_token": deleted[0]["id_token"], "bookmarkId": first["bookmark_id"], "chatId": "a" * 32}], deleted
    finally:
        context.close()


def test_small_viewport_long_model_and_missing_reasoning(browser, phase4_server):
    # Enough options to require an internally scrolling picker.
    catalog = {**CATALOG, "models": CATALOG["models"] + [
        {**CATALOG["models"][0], "id": f"extra-{i}", "label": f"Additional model {i}"} for i in range(30)]}
    context, page = _real_firebase_page(browser, phase4_server, before_goto=_pro_account(catalog))
    try:
        page.set_viewport_size({"width": 320, "height": 568})
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        trigger = page.locator(".agent-model-picker .model-picker-display")
        _open_agent_level(page, "models")
        menu = page.locator(".agent-model-picker .model-picker-menu")
        bounds = menu.bounding_box()
        assert bounds["y"] >= 0 and bounds["y"] + bounds["height"] <= 568
        assert menu.evaluate("el => el.scrollHeight > el.clientHeight")
        page.locator('.agent-model-picker [data-value="long"]').click()
        expect(trigger).to_have_attribute("title", re.compile(r"^A model with a particularly long display name writes the answer, \d+ AIs cross-check it\.$"))
        # A long model name on the chip ends in an ellipsis inside the
        # screen; the tooltip holds it whole.
        assert page.locator(".agent-model-picker .model-picker-display-text").evaluate(
            "el => el.offsetWidth > 0 && getComputedStyle(el).textOverflow === 'ellipsis' && el.getBoundingClientRect().right <= innerWidth")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        _choose_effort(page, "high")
        _snapshot(page, "agent-long-name-320")
        _open_agent_level(page, "models")
        page.locator('.agent-model-picker [data-value="plain"]').click()
        expect(page.locator(".agent-effort-control")).not_to_be_visible()
        page.route("**/agent", lambda route: _json(route, {
            "response": "A concise answer.", "chat_id": "a" * 32, "turn_id": "b" * 32,
            "turn": {"id": "b" * 32, "execution_mode": "agent", "status": "completed", "consensus": "A concise answer.",
                "agent_settings": {"label": "Model without reasoning", "model_id": "plain"},
                "agent_activity": [], "agent_usage": None, "agent_finish_reason": "length"}}))
        page.locator("#questionInput").fill("A simple question")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerBody")).to_have_text("A concise answer.")
        expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_contain_text("Thought for")
        page.locator("#agentAnswerActivity > details > summary").click()
        expect(page.locator(".agent-activity-note")).to_contain_text("No detailed progress updates were saved")
        expect(page.locator(".agent-activity-note")).to_contain_text("output limit")
        expect(page.locator(".agent-usage")).to_be_hidden()
        _snapshot(page, "agent-no-reasoning-320")
    finally:
        context.close()


def test_model_catalog_retry_and_failed_stream(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
        attempts = []
        def models(route):
            attempts.append(True)
            if len(attempts) == 1:
                route.fulfill(status=503, content_type="application/json", body='{"detail":"Unavailable"}')
            else:
                _json(route, CATALOG)
        page.route("**/agent/models", models)
        page.route('**/agent/budget', lambda route: _json(route, {'token_budget': {'remaining': 250000, 'limit': 250000}}))
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        expect(page.locator("#agentModelsRetry")).to_be_visible()
        expect(page.locator('#agentComposerNotice')).to_contain_text('could not be loaded')
        expect(page.locator('#sendButton')).to_be_disabled()
        expect(page.locator("#agentModelDropdown")).to_be_disabled()
        expect(page.locator(".agent-model-picker .model-picker-display-text")).to_have_text("Models unavailable")
        page.locator("#agentModelsRetry").click()
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        expect(page.locator(".agent-model-picker .model-picker-display")).to_be_enabled()
        expect(page.locator('#agentComposerNotice')).not_to_be_visible()
        calls = []
        def agent_response(route):
            request = route.request.post_data_json
            calls.append(request)
            if not request["recover_only"]:
                route.fulfill(content_type="text/event-stream",
                    body='event: error\ndata: {"error":"The model is temporarily unavailable."}\n\n')
            else:
                _json(route, {"response": "Recovered saved answer.", "chat_id": "a" * 32, "turn_id": "b" * 32,
                    "turn": {"id": "b" * 32, "status": "completed", "execution_mode": "agent", "consensus": "Recovered saved answer."}})
        page.route("**/agent", agent_response)
        page.locator("#questionInput").fill("A question")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerError")).to_have_text("The model is temporarily unavailable.")
        expect(page.locator("#agentRecover")).to_be_visible()
        expect(page.locator("#agentAnswerActivity .agent-activity-title")).to_contain_text("Failed")
        assert page.locator(".agent-activity-title").evaluate("el => getComputedStyle(el).animationName") == "none"
        page.wait_for_function("() => !App.runRegistry.visible()?.controllers.query")
        assert len(attempts) == 2
        _snapshot(page, "agent-error-390")
        page.locator("#agentRecover").click()
        expect(page.locator("#agentAnswerBody")).to_have_text("Recovered saved answer.")
        expect(page.locator("#agentAnswerError")).not_to_be_visible()
        expect(page.locator("#agentRecover")).not_to_be_visible()
        assert page.evaluate('App.runRegistry.list().length') == 1
        assert len(calls) == 2
        assert calls[1]["recover_only"] is True
        for key in ("client_request_id", "chat_id", "model_id", "reasoning_effort"):
            assert calls[1][key] == calls[0][key]
    finally:
        context.close()


@pytest.mark.parametrize("width", [1280, 390])
def test_failure_actions_still_work_after_a_follow_up(browser, phase4_server, width):
    """Once a follow-up moved the first turn into the history, the
    live answer is a fresh copy of its surface. Retry, "Choose another model"
    and "Check saved answer" under a failed follow-up still act; the turn in
    the history keeps its look and no buttons of the live surface."""
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, calls, turns = [], [], []
    bookmark = {}
    chat_id = "a" * 32
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/agent/budget", lambda r: _json(r, {"token_budget": {"limit": 250000, "used": 1000, "remaining": 249000}}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": chat_id, "execution_mode": "agent"}}))
        page.route("**/bookmarks/*/conversation*", lambda r: _json(r, {"chat_id": chat_id, "turns": turns, "next_cursor": None, "has_more": False}))
        page.route("**/bookmarks/*", lambda r: _json(r, {"bookmark": bookmark}))

        def answer(route):
            body = route.request.post_data_json
            calls.append(body)
            if body["recover_only"]:
                turn_id = "e" * 32
                _json(route, {"response": "Recovered saved answer.", "chat_id": chat_id, "turn_id": turn_id,
                    "turn": {"id": turn_id, "question": body["question"], "status": "completed", "execution_mode": "agent",
                             "consensus": "Recovered saved answer."}})
                return
            if len(calls) > 1:
                busy = {"error": "This model is busy right now.", "code": "provider_unavailable"}
                route.fulfill(content_type="text/event-stream", body="event: error\ndata: " + json.dumps(busy) + "\n\n")
                return
            turn_id = "b" * 32
            text = f"First answer to: {body['question']}"
            turn = {"id": turn_id, "turn_id": turn_id, "question": body["question"], "status": "completed", "position": 1,
                "mode": "Agent", "execution_mode": "agent", "consensus": text, "differences": "", "model_answers": {}, "sources": [],
                "agent_settings": {"model_id": body["model_id"], "label": "DeepSeek V4.1 Flash"}, "agent_activity": []}
            turns.append(turn)
            bookmark.update(id=body["bookmark_id"], query=body["question"], title=body["question"], mode="Agent",
                execution_mode="agent", chat_id=chat_id, turn_id=turn_id, responses={"consensus": text, "differences": ""}, sources=[])
            meta = {"id": body["bookmark_id"], "title": body["question"], "query": body["question"], "mode": "Agent", "has_consensus": True}
            final = {"chat_id": chat_id, "turn_id": turn_id, "response": text, "turn": turn, "bookmark_meta": meta}
            route.fulfill(content_type="text/event-stream", body="event: delta\ndata: " + json.dumps({"text": text}) + "\n\n"
                + "event: final\ndata: " + json.dumps(final) + "\n\n")

        page.route("**/agent", answer)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.locator("#questionInput").fill("The first question")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        expect(page.locator("#sendButton")).to_be_disabled()
        page.locator("#questionInput").fill("The follow-up")
        expect(page.locator("#sendButton")).to_be_enabled()
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.question === 'The follow-up'")
        retry = page.locator("#agentAnswerErrorActions button[data-action='retry']")
        expect(retry).to_be_visible()
        expect(page.locator("#threadHistory")).to_contain_text("First answer to: The first question")

        page.locator("#agentAnswerErrorActions button[data-action='choose-model']").click()
        expect(page.locator(".agent-model-picker .model-picker-menu")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.locator(".agent-model-picker .model-picker-menu")).not_to_be_visible()

        retry.click()
        page.wait_for_function("() => document.querySelectorAll('#threadHistory .thread-history-turn').length >= 1")
        expect(page.locator("#agentAnswerErrorActions button[data-action='retry']")).to_be_visible()
        assert len(calls) == 3 and calls[2]["question"] == "The follow-up" and not calls[2]["recover_only"]
        assert calls[2]["chat_id"] == calls[0]["chat_id"]

        recover = page.locator("#agentRecover")
        expect(recover).to_be_visible()
        page.wait_for_function("() => !App.runRegistry.visible()?.controllers.query")
        recover.click()
        expect(page.locator("#agentAnswerBody")).to_have_text("Recovered saved answer.")
        expect(recover).not_to_be_visible()
        assert len(calls) == 4 and calls[3]["recover_only"] is True
        assert calls[3]["client_request_id"] == calls[2]["client_request_id"]
        # The turns in the history carry none of the live surface's buttons.
        expect(page.locator("#threadHistory :is(.agent-answer-error-actions, #agentRecover, .thread-history-answer > .thread-ask-more)")).to_have_count(0)
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize('width,dark', [(1280, False), (390, True), (320, False)])
def test_model_loading_and_unsent_draft_recovery(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=width < 700)
    errors, pending, calls = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': width, 'height': 900})
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: pending.append(r))
        page.route('**/agent', lambda r: (calls.append(r.request.url), _json(r, {'error': 'Unexpected request'}, 500)))
        page.route('**/chats', lambda r: _json(r, {'detail': 'Could not start your chat. Please try again.'}, 503))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, 'agent')
        page.locator('#questionInput').fill('Please explain this passage.\nKeep the two-line draft.')
        expect(page.locator('#agentComposerNotice')).to_contain_text('Loading chat models')
        expect(page.locator('#questionInput')).to_be_enabled()
        # Send takes a press by now and keeps it until the models are there.
        expect(page.locator('#sendButton')).to_be_enabled()
        _snapshot(page, f'agent-models-loading-{width}')
        assert len(pending) == 1
        _json(pending[0], CATALOG)
        expect(page.locator('#agentModelDropdown')).to_be_enabled()
        expect(page.locator('#agentComposerNotice')).not_to_be_visible()
        page.evaluate("() => App.quote.set('The passage that matters.')")
        expect(page.locator('#sendButton')).to_be_enabled()
        page.locator('#sendButton').click()
        expect(page.locator('#agentAnswerError')).to_contain_text('Could not start your chat')
        expect(page.locator('#questionInput')).to_have_value('Please explain this passage.\nKeep the two-line draft.')
        expect(page.locator('#composerQuoteText')).to_have_text('The passage that matters.')
        expect(page.locator('#composerQuote')).to_be_visible()
        expect(page.locator('#agentRecover')).not_to_be_visible()
        expect(page.locator('#sendButton')).to_be_enabled()
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        _snapshot(page, f'agent-unsent-draft-{width}')
        page.locator('#questionInput').fill('')
        page.evaluate("() => App.quote.clear()")
        expect(page.locator('#sendButton')).to_be_disabled()
        page.evaluate("() => App.quote.set('Send this quotation on its own.')")
        expect(page.locator('#sendButton')).to_be_enabled()
        page.evaluate("() => App.quote.clear()")
        expect(page.locator('#sendButton')).to_be_disabled()
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        assert not calls and not errors
    finally:
        context.close()


@pytest.mark.parametrize('width', [1280, 390])
def test_quota_stream_and_failure_update_existing_percentage(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({'width': width, 'height': 900})
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: _json(r, {**CATALOG, 'token_budget': {'remaining': 188878, 'limit': 250000, 'observed_at': 1}}))
        page.route('**/chats', lambda r: _json(r, {'chat': {'id': 'a' * 32}}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, 'agent')
        expect(page.locator('#quotaTrigger')).to_have_attribute('aria-label', re.compile(r'^75% of today'))
        page.evaluate("""() => {
          const original = window.fetch;
          window.fetch = async (url, options) => {
            if (url !== '/agent') return original(url, options);
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({start(controller) {
              window.__quotaEvent = (type, data) => controller.enqueue(encoder.encode('event: ' + type + '\\ndata: ' + JSON.stringify(data) + '\\n\\n'));
              window.__quotaEvent('quota', {token_budget:{used:61122, remaining:88878, reserved:100000, limit:250000, observed_at:2}});
            }}), {headers:{'Content-Type':'text/event-stream'}});
          };
        }""")
        page.locator('#questionInput').fill('Compare the options')
        page.locator('#sendButton').click()
        # The send creates the chat before it opens the stream.
        page.wait_for_function("() => typeof window.__quotaEvent === 'function'")
        expect(page.locator('#quotaTrigger')).to_have_attribute('aria-label', re.compile(r'^75% of today'))
        page.evaluate("""() => window.__quotaEvent('error', {
          error:'The next model call needed a reservation of 50,000 tokens; 40,000 were available at that point. Completed calls release their reservations.',
          code:'agent_token_reservation', required_tokens:50000, available_tokens:40000, recoverable:false,
          token_budget:{used:61122, remaining:188878, reserved:0, unknown:100000, limit:250000, observed_at:3}})""")
        # Plain copy with a next step instead of the ledger wording.
        expect(page.locator('#agentAnswerError')).to_contain_text('Not enough of today’s allowance is left for this step.')
        expect(page.locator('#agentAnswerError')).not_to_contain_text('reservation')
        expect(page.locator('#agentAnswerErrorActions button')).to_have_text(['Try a smaller model', 'Choose models'])
        # Nothing was answered, so the question returns to the composer.
        expect(page.locator('#questionInput')).to_have_value('Compare the options')
        expect(page.locator('#quotaTrigger')).to_have_attribute('aria-label', re.compile(r'^75% of today'))
        expect(page.locator('#agentRecover')).to_be_hidden()
        # Nothing broke: a used-up allowance is no failed run (plan-offer.js `spent`).
        expect(page.locator('.run-status-failed')).to_have_count(0)
        expect(page.locator('.thread-ask-label')).to_have_count(0)
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')
        _snapshot(page, f'agent-budget-failure-{width}')
    finally:
        context.close()


def test_shared_compare_picker_still_navigates_submenus(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
        page.route("**/usage", lambda route: _json(route, {"tier": "pro", "is_pro": True}))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        # Agent is the default mode; this checks Compare's preset chip. Its
        # Custom level lists the answering models; a model opens its list
        # and returns to the overview (the engine row left with Consensus).
        page.evaluate("App.runMode.set('compare')")
        first = page.evaluate("() => ({ label: App.modelPrefs[0].label, selectId: App.modelPrefs[0].selectId })")
        picker = page.locator(".consensus-model-inline")
        picker.locator(".model-picker-display").click()
        picker.locator(".model-picker-custom-option").click()
        menu = picker.locator(".model-picker-menu")
        expect(menu).to_contain_text("Answering models")
        expect(menu).not_to_contain_text("Writes the consensus")
        menu.locator(".model-picker-row-open").filter(has_text=first["label"]).click()
        option = menu.locator('[role="option"]:not(:disabled)').last
        chosen = option.locator(".model-picker-option-label").inner_text()
        option.click()
        expect(menu).to_be_visible()
        expect(menu).to_contain_text("Answering models")
        selected = page.evaluate("id => { const s = document.getElementById(id); return App.getModelOptionLabel(s.options[s.selectedIndex]); }", first["selectId"])
        assert selected == chosen
        assert page.evaluate("() => localStorage.getItem('pref_consensus_preset')") == "custom"
        page.keyboard.press("Escape")
        expect(menu).not_to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True), (320, False)])
def test_native_search_sources_in_chat_and_saved_activity(browser, phase4_server, width, dark):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=_pro_account())
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        activity = [{"version": 1, "step_id": "completion:0:web_search", "id": "completion:0:web_search/tool",
                     "kind": "tool", "name": "web_search", "status": "succeeded", "count": 2, "provider_native": True,
                     "sources": [{"url": "https://example.com/report", "title": "Research report with a long descriptive source title"},
                                 {"url": "https://example.org/analysis", "title": "Analysis and methodology"}]}]
        turn = {"id": "b" * 32, "status": "completed", "execution_mode": "agent", "question": "Research the topic",
                "created_at": "2026-09-20T10:00:00Z", "completed_at": "2026-09-20T10:00:18Z",
                "consensus": "The current sources support this answer.", "agent_activity": activity,
                "agent_settings": {"model_id": "claude-haiku-4-5", "label": "Claude Haiku 4.5", "reasoning_effort": "default"},
                "agent_usage": {"input_tokens": 1200, "output_tokens": 200, "estimated_cost_nano_usd": 22200000, "complete": True}}
        def respond(route):
            assert route.request.post_data_json["model_id"] == "claude-haiku-4-5"
            final = {"response": turn["consensus"], "chat_id": "a" * 32, "turn_id": turn["id"], "turn": turn}
            body = "event: activity\ndata: " + json.dumps(activity[0]) + "\n\n"
            body += "event: final\ndata: " + json.dumps(final) + "\n\n"
            route.fulfill(content_type="text/event-stream", body=body)
        page.route("**/agent", respond)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
        _choose_mode(page, "agent")
        _open_agent_level(page, "models")
        page.locator('#agentModelControls [data-value="claude-haiku-4-5"]').click()
        expect(page.locator("#agentModelDropdown")).to_have_value("claude-haiku-4-5")
        expect(page.locator("#agentModelNotice")).to_have_count(0)
        page.locator("#questionInput").fill(turn["question"])
        expect(page.locator("#agentModelDropdown")).to_have_value("claude-haiku-4-5")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        details = page.locator("#agentAnswerActivity > details")
        expect(details.locator("summary")).to_have_text("Thought for 18s")
        details.locator("summary").click()
        # The live run's words; the sources are the answer's pills, by domain.
        expect(details.locator(".agent-activity-tool strong")).to_have_text("Searched the web")
        expect(details.locator(".agent-activity-sources .src-ref")).to_have_text(["example.com", "example.org"])
        expect(details.locator("a")).to_have_count(2)
        expect(details.locator("a").first).to_have_attribute("rel", "noopener noreferrer")
        details.scroll_into_view_if_needed()
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        box = details.bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= width
        _snapshot(page, f"agent-native-search-{width}-{'dark' if dark else 'light'}")
        sources = page.locator('.agent-evidence-link[data-section="sources"]')
        expect(sources).to_have_accessible_name('2 sources')
        sources.click()
        if width <= 640:
            # On a phone Sources is a sheet of the answer's sources (sources.js).
            expect(page.locator('#sourceSheet a.source-sheet-link')).to_have_count(2)
        else:
            expect(page.locator('#answerReaderInspector a')).to_have_count(2)
            expect(page.locator('#answerReaderSections [data-section="answers"]')).not_to_be_visible()
            expect(page.locator('#answerReaderSections [data-section="differences"]')).not_to_be_visible()
        page.keyboard.press('Escape')
        expect(sources).to_be_focused()
        # The shared history renderer receives the same authoritative activity.
        page.evaluate("turn => { App.agentActivity.renderTurn(document.getElementById('agentAnswerActivity'), turn); }", turn)
        expect(details.locator('.agent-activity-title')).to_have_text('Thought for 18s')
        expect(details.locator("a")).to_have_count(2)
        # One locale whatever the browser's (App.format); the figure is the
        # operator's and hidden from a reader.
        expect(details.locator(".agent-usage")).to_contain_text("1,400 tokens")
        expect(details.locator(".agent-usage")).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize("width", [1280, 320])
def test_removed_preference_and_legacy_phantom_search(browser, phase4_server, width):
    # The stale preference is saved before the app starts, as on an earlier
    # visit. Planting it later raced the model catalog: Agent is the default
    # mode, so the catalog may already be checked before the write, and
    # App.agentChat.render() skips a shell whose inputs did not change.
    stale = json.dumps({"model_id": "removed-model", "reasoning_effort": "ultra"})
    context, page = _real_firebase_page(
        browser, phase4_server, before_goto=_pro_account(),
        init_script=f"localStorage.setItem('consensio.agentModel.v1', {json.dumps(stale)});")
    try:
        page.set_viewport_size({"width": width, "height": 900})
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))
        turn = {"id": "b" * 32, "status": "completed", "execution_mode": "agent", "question": "was geht ab",
                "consensus": "Hey! Wie kann ich dir helfen?",
                "created_at": "2026-10-12T12:00:00Z", "completed_at": "2026-10-12T12:00:02Z",
                "agent_settings": {"model_id": CATALOG["default_model_id"], "label": "DeepSeek V4.1 Flash", "reasoning_effort": "default"},
                "agent_activity": [
                    {"version": 1, "id": "r1", "kind": "reasoning", "format": "text", "text": "A casual greeting. No tool needed."},
                    {"version": 1, "id": "s1", "kind": "tool", "name": "web_search", "status": "unknown", "server_tool": True}],
                "agent_usage": {"input_tokens": 800, "output_tokens": 62, "estimated_cost_nano_usd": 400000, "cost_source": "provider", "complete": True}}
        def respond(route):
            assert route.request.post_data_json["model_id"] == CATALOG["default_model_id"]
            final = {"response": turn["consensus"], "chat_id": "a" * 32, "turn_id": turn["id"], "turn": turn}
            route.fulfill(content_type="text/event-stream", body="event: final\ndata: " + json.dumps(final) + "\n\n")
        page.route("**/agent", respond)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        expect(page.locator("#agentModelDropdown")).to_have_value(CATALOG["default_model_id"])
        page.evaluate("() => { App.agentChat.render(); App.agentChat.render(); }")
        assert page.evaluate("() => App.userSettings.get('agent_model').model_id") == CATALOG["default_model_id"]
        # One line in the app's notice system (App.toast), gone once read.
        expect(page.locator("#appToasts .toast")).to_have_count(1)
        if width <= 640:
            # On a phone's docked start the line stands over the field, never
            # on its (+) and Send (notices.js).
            gap = page.evaluate("""async () => {
              const toast = document.querySelector('#appToasts .toast');
              await Promise.all(toast.getAnimations({subtree: true}).map(a => a.finished.catch(() => null)));
              return document.querySelector('.chat-input-container').getBoundingClientRect().top
                - toast.getBoundingClientRect().bottom;
            }""")
            assert gap >= 0, gap
        expect(page.locator("#agentModelNotice")).to_have_count(0)
        label = page.locator(".agent-model-picker .model-picker-display-text")
        expect(label).to_have_text("DeepSeek V4.1 Flash")
        expect(page.locator(".agent-model-picker .model-picker-display")).to_have_attribute(
            "title", re.compile(r"^DeepSeek V4\.1 Flash writes the answer"))
        if width <= 640:
            # A phone's empty start rests as the chat's pill (composer.css):
            # the chip is measured in the opened field.
            page.locator("#questionInput").click()
            page.wait_for_function("() => !document.body.classList.contains('composer-collapsed')"
                                   " && !document.body.classList.contains('composer-animating')")
        if width > 360:
            assert label.evaluate("el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1")
        else:
            # Beside the reviewers' "3 AIs" a name this long may end in an
            # ellipsis at 320px (composer.css); the tooltip names it whole.
            assert label.evaluate("el => el.clientWidth >= 80 && getComputedStyle(el).textOverflow === 'ellipsis'")
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        expect(page.locator("#appToasts .toast")).to_have_count(0, timeout=12000)
        _snapshot(page, f"agent-repaired-selection-{width}")
        page.locator("#questionInput").fill(turn["question"])
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerBody")).to_have_text(turn["consensus"])
        details = page.locator("#agentAnswerActivity > details")
        expect(details.locator("summary")).to_contain_text("Thought for 2s")
        details.locator("summary").click()
        expect(details.locator(".agent-activity-reasoning")).to_have_text("A casual greeting.")
        expect(details.locator(".agent-activity-tool")).to_have_count(0)
        # Tokens and cost are the operator's figures: in the DOM, hidden for a reader.
        expect(details.locator(".agent-usage")).to_have_text("862 tokens · $0.0004 provider cost")
        expect(details.locator(".agent-usage")).to_be_hidden()
        _snapshot(page, f"agent-greeting-without-search-{width}")
    finally:
        context.close()
