"""A finger is not a mouse: on a touch phone every control
of the composer, the drawer, an answer and the login dialog takes a 44 x 44 px
tap, measured with elementFromPoint, while what is drawn keeps its size."""
import json

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401
from test_agent_chat_frontend import CATALOG
from test_mobile_navigation import with_agent_access
from test_model_answer_reader import reader_screenshot

# The tappable extent of an element along its centre row and column: how far
# from the middle a tap still lands on the element (or inside it).
HIT_AREA = r"""el => {
  const r = el.getBoundingClientRect();
  const cx = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
  const cy = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
  const owns = (x, y) => { const t = document.elementFromPoint(x, y); return Boolean(t && (t === el || el.contains(t))); };
  if (!owns(cx, cy)) return {covered: true, box: [r.width, r.height]};
  const reach = (dx, dy) => { let n = 0; while (n < 30 && owns(cx + dx * (n + 1), cy + dy * (n + 1))) n++; return n; };
  return {hit: [reach(-1, 0) + reach(1, 0) + 1, reach(0, -1) + reach(0, 1) + 1], box: [r.width, r.height]};
}"""


def assert_tappable(page, selector, drawn=None, at_least=44):
    element = page.locator(selector).first
    expect(element).to_be_visible()
    # On a phone a dialog is a sheet whose content scrolls inside it: a
    # finger reaches what lies further down once it is scrolled there.
    element.scroll_into_view_if_needed()
    area = element.evaluate(HIT_AREA)
    assert not area.get("covered"), (selector, area)
    # Sampling at whole pixels from a fractional centre: 44 px reads 43 or 44.
    assert min(area["hit"]) >= at_least - 1, (selector, area)
    if drawn:
        assert [round(v) for v in area["box"]] == drawn, (selector, area)
    return area


def _pro_account(page):
    page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500, "deep_limit": 50}))
    page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 100, "deep_remaining": 10,
                                               "total_limit": 500, "deep_total_limit": 50}))
    page.route("**/agent/models", lambda r: _json(r, CATALOG))
    page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
    page.wait_for_function("() => document.getElementById('runModeControl').hidden === false")


def _agent_answer_with_sources(page):
    page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32}}))
    page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
    sources = [{"url": "https://www.uci.org/rules", "title": "UCI regulations for road races"},
               {"url": "https://example.org/analysis", "title": "Analysis and methodology"},
               {"url": "https://news.example.com/report", "title": "Race report"}]
    text = ("The race starts in Monaco and climbs La Turbie [S1][S2][S3]. The route follows the coast. "
            "Riders should watch the traffic near Menton [S2].\n\nA second paragraph keeps the answer long enough to read.")
    turn = {"id": "b" * 32, "turn_id": "b" * 32, "status": "completed", "execution_mode": "agent",
            "question": "Where does the race start?", "consensus": text, "sources": sources, "agent_activity": [],
            "agent_settings": {"model_id": "deepseek/deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash", "reasoning_effort": "default"}}

    def respond(route):
        final = {"response": text, "chat_id": "a" * 32, "turn_id": turn["id"], "turn": turn, "sources": sources}
        body = "event: delta\ndata: " + json.dumps({"text": text}) + "\n\n"
        body += "event: final\ndata: " + json.dumps(final) + "\n\n"
        route.fulfill(content_type="text/event-stream", body=body)
    page.route("**/agent", respond)
    page.locator("#attachTrigger").click()
    page.locator('#runModeControl [data-value="agent"]').click()
    page.keyboard.press("Escape")
    page.locator("#questionInput").fill(turn["question"])
    page.locator("#sendButton").click()
    page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
    expect(page.locator("#agentAnswerBody .src-ref")).to_have_count(2)


@pytest.mark.parametrize("width", [320, 390])
def test_composer_drawer_and_answer_take_a_finger(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, before_goto=with_agent_access)
    try:
        page.set_viewport_size({"width": width, "height": 780})
        assert page.evaluate("matchMedia('(pointer: coarse)').matches")
        page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": [
            {"id": "first", "title": "Where does the race start?", "query": "Where does the race start?", "mode": "Agent"}],
            "next_cursor": None}))
        _pro_account(page)
        page.evaluate("() => window.loadBookmarks()")
        # The start screen: the field rests at the foot as the chat's pill,
        # (+) and Send (composer.css); a tap opens it.
        page.wait_for_function("() => document.body.classList.contains('composer-collapsed')"
                               " && !document.body.classList.contains('composer-animating')")
        assert_tappable(page, "#attachTrigger", drawn=[38, 38])
        assert_tappable(page, "#sendButton:visible, .demo-chip:visible")
        page.locator("#questionInput").tap()
        page.wait_for_function("() => !document.body.classList.contains('composer-collapsed')"
                               " && !document.body.classList.contains('composer-animating')")
        # With the field open, the reviewers keep both their words and
        # their marks below the heading, even at the narrowest width.
        reviewers = page.locator(".hero-greeting #composerModelPicker")
        expect(reviewers.locator(".composer-tool-label")).to_be_visible()
        expect(reviewers.locator(".composer-model-icons")).to_be_visible()
        expect(reviewers.locator(".composer-model-icons img").first).to_be_visible()
        for selector in ("#attachTrigger", "#composerModelPicker", ".composer-models .model-picker-display:visible",
                         ".composer-starter:not([hidden])"):
            assert_tappable(page, selector)
        assert_tappable(page, "#attachTrigger", drawn=[38, 38])
        send = "#sendButton:visible, .demo-chip:visible"
        assert_tappable(page, send)
        # Send draws its 38px circle in the middle of the 44px box.
        if page.locator("#sendButton").is_visible():
            assert page.locator("#sendButton").evaluate("el => getComputedStyle(el).backgroundClip") == "content-box"

        # The (+) sheet: its tiles, the two halves of the mode and its rows.
        page.locator("#attachTrigger").tap()
        expect(page.locator("#attachMenu")).to_have_attribute("data-sheet", "in")
        page.wait_for_function("() => !document.getElementById('attachMenu').getAnimations().length")
        for selector in ("#attachUploadOption", '#runModeControl [data-value="agent"]',
                         '#runModeControl [data-value="compare"]', "#agentReasoningMenuOption",
                         "#agentComparisonMenuOption"):
            assert_tappable(page, selector)
        page.keyboard.press("Escape")
        expect(page.locator("#attachMenu")).to_be_hidden()

        # The drawer keeps the search on top and the main actions below the list.
        page.locator("#toggleSidebarButton").tap()
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().left >= -.5")
        for selector in ("#chatSearch", "#newRunButton", "#viewSwitchWatches", "#editSystemPromptBtn"):
            assert_tappable(page, selector)
        expect(page.locator("#accountIdentity")).to_be_hidden()
        page.keyboard.press("Escape")
        expect(page.locator("#appSidebar")).to_have_attribute("inert", "")

        # An answer: the source pill is a 19px mark in the line. It takes a
        # finger 44 px across and its own line up and down, no further: a
        # 44 px area reached over the words, links and pills of the lines
        # above and below. The quoted passage's cross is 24px.
        _agent_answer_with_sources(page)
        pill = page.locator("#agentAnswerBody .src-ref").first
        area = pill.evaluate(HIT_AREA)
        line = pill.evaluate("el => parseFloat(getComputedStyle(el.parentElement).lineHeight)")
        assert not area.get("covered"), area
        assert area["box"][1] < 24
        assert area["hit"][0] >= 43, area
        # Whole-pixel steps from a fractional centre read a 28.9 px line as 29 or 30.
        assert line - 2 <= area["hit"][1] <= line + 2, (area, line)
        # The row under it: 18px glyphs, each a finger's 44px square, side by
        # side without covering the next (agent-chat.css).
        page.evaluate("() => document.querySelector('#agentAnswer .agent-copy-pill').scrollIntoView({block: 'center'})")
        assert_tappable(page, "#agentAnswer .agent-copy-pill", drawn=[44, 44])
        assert_tappable(page, '#agentAnswer .agent-evidence-link[data-section="sources"]')
        page.evaluate("() => App.quote.set('The race starts in Monaco and climbs La Turbie.')")
        page.wait_for_function("""() => !document.body.classList.contains('composer-animating')
          && !document.body.classList.contains('composer-gliding')
          && !document.querySelector('.input-section').getAnimations({subtree: true})
            .some(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)""")
        assert_tappable(page, "#composerQuoteRemove", drawn=[24, 24])
        assert_tappable(page, "#sendButton")

        # The activity is a page on a phone: the cross in its bar is 44px.
        page.evaluate("""() => App.agentDelegation.demo({turnId: 'demo-1', running: false, agents: [
          {id: 'demo-OpenAI', kind: 'comparison', title: 'OpenAI', status: 'completed', text: 'Send it.',
           model: {label: 'OpenAI', model: ''}, usage: {input_tokens: 10, output_tokens: 5, complete: true}}]})""")
        page.locator(".agent-sidebar-toggle").first.tap()
        expect(page.locator("#agentSidebar")).to_be_visible()
        page.wait_for_function("""() => !document.getElementById('agentSidebar')
          .getAnimations({subtree: true}).some(a => a.playState === 'running')""")
        assert_tappable(page, ".agent-sidebar-close", drawn=[44, 44])

        page.evaluate("() => App.modalDialog.open(document.getElementById('helpModal'))")
        questions = page.locator("#helpModal .faq-question")
        expect(questions.first).to_be_visible()
        # The laid out height: the box on the screen is a hair smaller while the dialog still comes in.
        # The question about own plans is hidden from an account that cannot connect one.
        heights = questions.evaluate_all("all => all.filter(question => !question.closest('.plans-only')).map(question => question.offsetHeight)")
        assert len(heights) > 3 and min(heights) >= 44, heights
    finally:
        context.close()


def test_login_dialog_and_public_bar_take_a_finger(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, initial_uid=None, has_touch=True)
    try:
        page.set_viewport_size({"width": 320, "height": 700})
        menu = page.locator("#toggleSidebarButton .nav-menu-icon")
        expect(menu).to_be_visible()
        app_mark = menu.evaluate("svg => svg.outerHTML")
        assert page.locator("#sidebarToggleInner .nav-menu-icon").evaluate("svg => svg.outerHTML") == app_mark
        page.locator("#authTopLoginBtn").tap()
        expect(page.locator("#loginModal")).to_be_visible()
        # The sheet rises from below the screen; the dialog itself never
        # scrolls (overlays.css), so its controls are measured where it stands.
        page.wait_for_function("""() => !document.getElementById('loginModal')
          .getAnimations({subtree: true}).some(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)""")
        for selector in ("#authTabLogin", "#authTabRegister", "#loginPasswordReveal", "#loginModal .auth-footer-links a"):
            assert_tappable(page, selector)
        # The two alternative ways in have their own finger-sized targets.
        assert_tappable(page, "#forgotPasswordButton")
        # Show does not take the left side of the password field.
        field = page.locator("#loginPassword").bounding_box()
        assert page.evaluate("([x, y]) => document.elementFromPoint(x, y).id", [field["x"] + 20, field["y"] + field["height"] - 2]) == "loginPassword"
        # The link under "Log in" takes a finger, and the button keeps its bottom edge.
        assert_tappable(page, "#emailLinkButton")
        button = page.locator("#loginButton").bounding_box()
        assert page.evaluate("([x, y]) => document.elementFromPoint(x, y).id",
                             [button["x"] + button["width"] / 2, button["y"] + button["height"] - 1]) == "loginButton"

        page.goto(phase4_server + "/", wait_until="domcontentloaded")
        page.set_viewport_size({"width": 390, "height": 780})
        for selector in (".site-nav .brand", ".nav-menu > summary", ".site-nav .nav-cta"):
            assert_tappable(page, selector)

        # The lower stroke extends to match the upper one as they cross.
        summary = page.locator(".nav-menu > summary")
        assert summary.locator("svg").evaluate("svg => svg.outerHTML") == app_mark
        lower = summary.locator("line").last
        expect(lower).to_have_css("stroke-dashoffset", "5.5px")
        reader_screenshot(page, "public-menu")
        summary.tap()
        expect(page.locator(".nav-menu-panel")).to_be_visible()
        expect(lower).to_have_css("stroke-dashoffset", "0px")
        reader_screenshot(page, "public-menu-open")
        summary.tap()
        expect(page.locator(".nav-menu-panel")).to_be_hidden()
        expect(lower).to_have_css("stroke-dashoffset", "5.5px")
    finally:
        context.close()
