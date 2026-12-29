"""The first frame of /app is the settled app, and the start field stays put.

Per animation frame the
composer's visible state is sampled after the frame (a message posted from
requestAnimationFrame), from the reload until the app has settled. What the
reader sees in the first frame must be what the app ends on.
"""
import json
import re
import urllib.request

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB, _json, _route_account_settings, phase4_server  # noqa: F401
from test_agent_chat_frontend import CATALOG

# The composer's face, one string per part (agent-chat.js, agent-mode.js,
# demo.js, model-picker.js draw these; app-bootstrap.js seeds them).
SAMPLER = r"""
(() => {
  if (window.__frames) return;
  const rows = window.__frames = [];
  let last = '';
  const shown = el => {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || +style.opacity === 0) return false;
    }
    return true;
  };
  const text = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const chip = selector => {
    const host = document.querySelector(selector);
    if (!shown(host)) return 'hidden';
    const display = host.querySelector('.model-picker-display');
    // The chip's words; the level beside the chat model is sampled apart.
    if (shown(display)) return 'chip:' + text(display.querySelector('.model-picker-display-text') || display);
    const select = host.querySelector('select');
    return shown(select) ? 'native:' + text(select.selectedOptions[0]) : 'empty';
  };
  function sample() {
    if (!document.body) return;
    const send = document.getElementById('sendButton');
    const header = document.querySelector('.app-mobile-header');
    const greeting = document.querySelector('.hero-greeting');
    const row = {
      send: shown(send) ? (send.disabled ? 'disabled' : 'enabled') : 'hidden',
      demo: shown(document.querySelector('.demo-chip')) ? 'demo' : '-',
      agent: chip('#agentModelControls'),
      consensus: chip('.consensus-model'),
      // Written out on a desktop start screen, in the (+) menu on a phone:
      // the word is painted from the first frame either way.
      // The chat model's reasoning level, quiet beside its name in the chip
      // (since 2026-10-31); a phone keeps it in the chip's menu.
      level: (el => shown(el) ? text(el) : '')(document.querySelector('#agentModelControls .model-picker-display-level')),
      marks: document.querySelectorAll('#composerModelIcons .composer-model-icon').length,
      greeting: shown(greeting) ? [...greeting.querySelectorAll(':scope > span, :scope > strong')].filter(shown).map(text).join(' ') : '-',
      reviewers: shown(greeting?.querySelector('#composerModelPicker')),
      tab: text(document.getElementById('viewSwitchConsensus')),
      switchInHeader: Boolean(header && shown(header.querySelector('.view-switch'))),
      newChat: text(document.getElementById('newRunButton')),
      guestButtons: shown(document.getElementById('authTopActions')),
    };
    const key = JSON.stringify(row);
    if (key !== last) { rows.push(row); last = key; }
  }
  const channel = new MessageChannel();
  channel.port1.onmessage = sample;
  const tick = () => { channel.port2.postMessage(0); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();
"""


def _context(browser, width, height, *, uid="account-a", mobile=False, init_script=None):
    context = browser.new_context(viewport={"width": width, "height": height}, is_mobile=mobile, has_touch=mobile,
                                  device_scale_factor=2 if mobile else 1)
    context.add_init_script(f"window.__E2E_INITIAL_UID = {json.dumps(uid)};")
    if init_script:
        context.add_init_script(init_script)
    context.add_init_script(SAMPLER)
    context.route("https://www.gstatic.com/firebasejs/9.22.0/firebase-app.js",
                  lambda route: route.fulfill(content_type="application/javascript", body=FIREBASE_APP_STUB))
    context.route("https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js",
                  lambda route: route.fulfill(content_type="application/javascript", body=FIREBASE_AUTH_STUB))
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(content_type="application/javascript", body="/* e2e */"))
    return context


def _routes(page, status=None):
    page.route("**/confirm-registration", lambda route: _json(route, {"status": "ok"}))
    page.route("**/auth/session", lambda route: _json(route, {"status": "ok"}))
    _route_account_settings(page)
    page.route("**/user_status", status or (lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True})))
    page.route("**/usage", lambda route: _json(route, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
    page.route("**/api/my/memory", lambda route: _json(route, {"memory": {"content": "", "revision": 0}}))
    page.route("**/agent/models", lambda route: _json(route, CATALOG))
    page.route("**/agent/budget", lambda route: _json(route, {"token_budget": {"limit": 5000000, "used": 0, "remaining": 5000000}}))
    page.route("**/bookmarks?*", lambda route: _json(route, {"bookmarks": [], "next_cursor": None}))
    page.route("**/api/my/starter-questions", lambda route: _json(route, {"questions": []}))


def _settled(page):
    page.wait_for_function("() => window.__consensioAuthState?.known === true && typeof window.openShareDialog === 'function'")
    page.wait_for_function("() => !document.documentElement.classList.contains('agent-shell-expected')")
    page.wait_for_timeout(600)


def _frames(page):
    return page.evaluate("() => window.__frames")


@pytest.mark.parametrize("width,height,mobile", [(1400, 900, False), (390, 844, True)], ids=["desktop", "mobile"])
def test_a_reload_paints_the_composer_it_settles_on(browser, phase4_server, width, height, mobile):
    context = _context(browser, width, height, mobile=mobile)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        expect(page.locator("#agentModelControls .model-picker-display-text")).to_have_text("DeepSeek V4.1 Flash")
        expect(page.locator("#composerModelLabel")).to_have_text("2 AIs cross-check")
        expect(page.locator("#agentModelControls .model-picker-display")).to_have_attribute("title", re.compile(r"^DeepSeek V4\.1 Flash writes the answer"))
        page.reload()
        _settled(page)
        frames = _frames(page)
        # One face from the first frame to the end: Agent's chip with the
        # chat model and its level "Auto" (from 701px), no demo, no Consensus
        # chip, a quiet Send; "Chat" and "New chat". On a phone the empty
        # field rests as the chat's pill from the first frame (composer.css),
        # the reviewers are already beside the heading.
        assert len(frames) == 1, frames
        first = frames[0]
        assert first["agent"] == ("hidden" if mobile else "chip:DeepSeek V4.1 Flash"), first
        assert first["consensus"] == "hidden" and first["demo"] == "-" and first["send"] == "disabled", first
        # Daily's two reviewers (Haiku and Luna).
        assert first["level"] == ("" if mobile else "Auto") and first["marks"] == 2, first
        assert first["reviewers"] is mobile, first
        assert first["tab"] == "Chat" and first["newChat"] == "New chat", first
        # No flash of the floating switch before the sidebar takes it.
        assert not first["switchInHeader"]
        slot = "#mobileSidebarViews" if mobile else "#desktopSidebarViews"
        expect(page.locator(f"{slot} #viewSwitch")).to_have_count(1)
        if mobile:
            page.locator("#questionInput").tap()
            expect(page.locator("#agentModelControls .model-picker-display-text")).to_be_visible()
            expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
            assert page.evaluate("document.body.classList.contains('composer-collapsed')") is False
    finally:
        context.close()


@pytest.mark.parametrize("uid", [None, "account-a"], ids=["guest", "account"])
def test_native_first_tap_types_before_firebase_and_survives_its_arrival(browser, phase4_server, uid):
    """Stop the SDK download indefinitely, so this is a dependency test, not a stopwatch."""
    context = _context(browser, 390, 844, mobile=True, uid=uid, init_script="""
        window.__ready = [];
        window.consensNative = {version: 1, capabilities: ["ready", "keyboard", "appearance"]};
        window.webkit = {messageHandlers: {consens: {postMessage(request) {
          if (request.type === "ready") __ready.push(document.readyState);
          return Promise.resolve({ok: true});
        }}}};
    """)
    page = context.new_page()
    pending, errors = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    _routes(page)
    page.route("**/firebase-auth.js", lambda route: pending.append(route))
    try:
        page.goto(phase4_server + "/app", wait_until="commit")
        page.wait_for_function("() => __ready.length === 1", timeout=5000)
        assert page.evaluate("() => !window.auth && !!App.composer && !!App.composerKeyboard")
        field = page.locator("#questionInput")
        field.tap()
        expect(field).to_be_focused()
        page.keyboard.type("Ein erster Entwurf ", delay=10)
        field.evaluate("el => el.setSelectionRange(4, 10)")
        assert pending
        pending[0].fulfill(content_type="application/javascript", body=FIREBASE_AUTH_STUB)
        _settled(page)
        expect(field).to_be_focused()
        expect(field).to_have_value("Ein erster Entwurf ")
        assert field.evaluate("el => [el.selectionStart, el.selectionEnd]") == [4, 10]
        assert page.evaluate("() => __ready.length") == 1
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("uid,typing", [("account-a", False), (None, False), ("account-a", True)],
                         ids=["models", "login", "typing"])
def test_mobile_reviewers_accept_an_early_tap_without_interrupting_a_draft(browser, phase4_server, uid, typing):
    context = _context(browser, 390, 844, mobile=True, uid=uid)
    page = context.new_page()
    pending = []
    _routes(page)
    page.route("**/firebase-auth.js", lambda route: pending.append(route))
    try:
        page.goto(phase4_server + "/app", wait_until="commit")
        page.wait_for_function("() => !!window.App?.composer && !window.auth")
        page.locator(".hero-greeting #composerModelPicker").tap()
        field = page.locator("#questionInput")
        if typing:
            field.tap()
            page.keyboard.type("An early draft")
        pending[0].fulfill(content_type="application/javascript", body=FIREBASE_AUTH_STUB)
        _settled(page)
        if typing:
            expect(field).to_be_focused()
            expect(field).to_have_value("An early draft")
            expect(page.locator("dialog[open], [data-sheet=in]")).to_have_count(0)
        elif uid:
            expect(page.locator("[data-sheet=in] [data-focus-key=reviewers-switch]")).to_be_visible()
        else:
            expect(page.locator("#loginModal")).to_be_visible()
    finally:
        context.close()


def test_german_phone_heading_keeps_its_reviewers_when_the_keyboard_reverses_and_resumes(browser, phase4_server):
    context = _context(browser, 393, 852, mobile=True, init_script="""
        window.consensNative = {version: 1, capabilities: ["ready", "keyboard", "appearance"]};
        window.webkit = {messageHandlers: {consens: {postMessage: async () => ({ok:true})}}};
    """)
    context.set_extra_http_headers({"Accept-Language": "de"})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    _routes(page)
    try:
        page.goto(phase4_server + "/app")
        _settled(page)
        page.add_style_tag(content=".input-section { --dock-safe: 34px !important; }")
        greeting = page.locator(".hero-greeting").first
        expect(greeting).to_contain_text("Hol dir eine zweite Meinung.")
        expect(greeting).to_be_visible()
        samples = page.evaluate("""async () => {
          await document.fonts.ready;
          const heading = document.querySelector(".hero-greeting");
          const reviewers = heading.querySelector("#composerModelPicker");
          const header = document.querySelector(".app-mobile-header");
          const field = document.querySelector(".chat-input-container");
          const input = document.getElementById("questionInput");
          const keyboard = (height, duration = 320) => dispatchEvent(new CustomEvent(
            "consens-native:keyboard", {detail: {height, duration, easing: "ease-out"}}));
          const visibility = hidden => {
            Object.defineProperty(document, "hidden", {configurable: true, value: hidden});
            document.dispatchEvent(new Event("visibilitychange"));
          };
          const samples = [];
          async function frames(stage, count) {
            for (let i = 0; i < count; i++) {
              await new Promise(requestAnimationFrame);
              const rect = heading.getBoundingClientRect();
              samples.push({stage, top: rect.top, left: rect.left, height: field.offsetHeight,
                header: header.getBoundingClientRect().bottom,
                reviewers: heading.contains(reviewers) && reviewers.getBoundingClientRect().height >= 44,
                bottom: field.getBoundingClientRect().bottom, visible: getComputedStyle(heading).visibility,
                moving: document.body.classList.contains("keyboard-moving")});
            }
          }
          await frames("rest", 2);
          input.focus();
          await frames("focus", 2);
          keyboard(336);
          await frames("up", 5);
          input.blur();
          keyboard(0);
          await frames("reverse", 4);
          input.focus();
          keyboard(336);
          await frames("again", 3);
          visibility(true);
          keyboard(0);
          keyboard(336);
          visibility(false);
          await frames("resume", 3);
          input.value = "Eins\\nZwei\\nDrei\\nVier\\nFünf";
          input.dispatchEvent(new Event("input", {bubbles: true}));
          await frames("growing", 3);
          return samples;
        }""")
        assert all(s["header"] <= s["top"] <= samples[0]["top"] + 1 for s in samples), samples
        assert all(s["visible"] == "visible" and s["reviewers"] for s in samples), samples
        assert max(s["left"] for s in samples) - min(s["left"] for s in samples) <= 1, samples
        assert len({s["height"] for s in samples if s["stage"] in ("focus", "up", "again")}) == 1, samples
        for sample in samples:
            if sample["stage"] == "resume":
                assert not sample["moving"] and abs(sample["bottom"] - 508) <= 1, sample
        expect(greeting.locator("#composerModelPicker")).to_be_visible()
        picker = greeting.locator("#composerModelPicker").bounding_box()
        assert picker["y"] + picker["height"] < page.locator(".chat-input-container").bounding_box()["y"]
        page.locator("#questionInput").fill("Test")
        expect(greeting).to_be_visible()
        expect(page.locator("#questionInput")).to_be_focused()
        assert not errors
    finally:
        context.close()


def test_a_session_firebase_keeps_paints_the_account_before_firebase_answers(browser, phase4_server):
    """No guest page first after a sign-in that stored only Firebase's own user."""
    html = urllib.request.urlopen(phase4_server + "/app").read().decode("utf-8")
    api_key = re.search(r'data-firebase-api-key="([^"]*)"', html).group(1)
    stored = json.dumps({"uid": "account-a", "emailVerified": True})
    context = _context(browser, 1400, 900, init_script=(
        f"if (!sessionStorage.getItem('seeded')) {{ sessionStorage.setItem('seeded', '1');"
        f" localStorage.setItem({json.dumps(f'firebase:authUser:{api_key}:[DEFAULT]')}, {json.dumps(stored)}); }}"))
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        frames = _frames(page)
        assert all(not frame["guestButtons"] and frame["demo"] == "-" for frame in frames), frames
        assert all(frame["agent"].startswith("chip:") and frame["greeting"] == "What should we look into?" for frame in frames), frames
    finally:
        context.close()


def test_model_access_arrives_while_session_cookie_is_still_pending(browser, phase4_server):
    context = _context(browser, 390, 844, mobile=True, init_script="localStorage.setItem('id_token', 'cached');")
    page = context.new_page()
    pending = []
    _routes(page)
    page.route("**/confirm-registration", lambda route: pending.append(route))
    try:
        page.goto(phase4_server + "/app", wait_until="domcontentloaded")
        page.wait_for_function("() => App.agentAccess?.allowed === true", timeout=5000)
        assert len(pending) == 1
        field = page.locator("#questionInput")
        field.tap()
        page.keyboard.type("Hallo")
        _json(pending[0], {"status": "ok"})
        _settled(page)
        expect(field).to_be_focused()
        expect(field).to_have_value("Hallo")
    finally:
        context.close()


def test_a_failed_status_check_keeps_agent_says_so_and_asks_again(browser, phase4_server):
    """No silent switch to the old comparison view on one failed request."""
    calls = []

    def status(route):
        calls.append(1)
        if len(calls) == 1:
            route.fulfill(status=503, content_type="application/json", body='{"error": "busy"}')
        else:
            _json(route, {"tier": "pro", "is_pro": True, "agent_access": True})

    context = _context(browser, 1400, 900, init_script="localStorage.setItem('id_token', 'cached');")
    page = context.new_page()
    try:
        _routes(page, status=status)
        page.goto(phase4_server + "/app")
        expect(page.locator("#agentComposerMessage")).to_have_text("Your account could not be reached. Trying again…")
        page.locator("#agentComposerAction").click()
        _settled(page)
        assert len(calls) == 2
        expect(page.locator("#agentComposerNotice")).to_be_hidden()
        frames = _frames(page)
        assert all(frame["consensus"] == "hidden" and frame["demo"] == "-" and frame["greeting"] == "What should we look into?"
                   for frame in frames), frames
        assert page.evaluate("App.agentChat.isSelected()")
    finally:
        context.close()


@pytest.mark.parametrize("width,height,mobile", [(1400, 900, False), (390, 844, True)], ids=["desktop", "mobile"])
def test_an_ended_session_becomes_the_guest_page_with_a_field_that_types(browser, phase4_server, width, height, mobile):
    """This browser remembers an account, but
    Firebase answers that the session has ended (password changed elsewhere,
    account disabled, a Google sign-in that came back without a user). The
    page turns into the guest page: the field takes typing, the guest buttons
    stand, and neither the account's model nor a Watches dot waits for an
    account that is not coming. A guest has Agent's chip with the default
    model."""
    look = json.dumps({"uid": "account-a", "agentModel": "GPT-5.6 Sol", "agentEffort": "High"})
    context = _context(browser, width, height, uid=None, mobile=mobile,
                       init_script=f"localStorage.setItem('id_token', 'cached'); localStorage.setItem('consensio.firstFrame.v1', {json.dumps(look)});")
    # Firebase answers once every module is ready, as on a real network:
    # nothing else draws the field after that answer (the later route wins).
    slow = FIREBASE_AUTH_STUB.replace("queueMicrotask(() => window.__switchE2EUser(window.__E2E_INITIAL_UID));",
                                      "setTimeout(() => window.__switchE2EUser(window.__E2E_INITIAL_UID), 1500);")
    assert slow != FIREBASE_AUTH_STUB
    context.route("https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js",
                  lambda route: route.fulfill(content_type="application/javascript", body=slow))
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        page.wait_for_function("() => window.__consensioAuthState?.known === true && typeof window.openShareDialog === 'function'")
        page.wait_for_timeout(600)
        field = page.locator("#questionInput")
        expect(field).to_be_enabled()
        expect(field).to_have_attribute("aria-disabled", "false")
        expect(field).to_have_attribute("placeholder", "Ask anything")
        assert not page.evaluate("document.documentElement.classList.contains('agent-shell-expected')")
        assert page.evaluate("document.body.classList.contains('is-guest')")
        frames = _frames(page)
        # The chat model a guest's chip names: the deployment's default (pages.py).
        default = page.evaluate("document.querySelector('[data-agent-default-label]').dataset.agentDefaultLabel")
        # The chip names the chat model, for the remembered account and the
        # guest alike; the guest's buttons in the end. A phone's empty field
        # rests as the pill, without its chips.
        assert frames[0]["agent"] == "hidden" if mobile else frames[0]["agent"].startswith("chip:"), frames
        last = frames[-1]
        assert last["guestButtons"] and last["agent"] == ("hidden" if mobile else f"chip:{default}"), last
        # A guest's model list never loads: no level beside the model.
        assert last["level"] == "" and last["consensus"] == "hidden", last
        field.type("Still here")
        expect(field).to_have_value("Still here")
    finally:
        context.close()


@pytest.mark.parametrize("width,height,mobile", [(1400, 900, False), (390, 844, True)], ids=["desktop", "mobile"])
def test_a_guest_sees_agent_and_the_demo_offer_from_the_first_frame_and_it_fades_once(browser, phase4_server, width, height, mobile):
    """A guest sees Agent's composer of a new chat as an account
    does by default, from the first frame to the end: the chip with the
    default chat model (no level: a guest's model list never loads),
    Agent's greeting; the demo offer stays a guest's. One face, also
    on reload."""
    context = _context(browser, width, height, uid=None, mobile=mobile)
    page = context.new_page()
    agent_calls = []
    page.on("request", lambda request: agent_calls.append(request.url) if "/agent/" in request.url else None)
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        page.wait_for_function("() => window.__consensioAuthState?.known === true && typeof window.openShareDialog === 'function'")
        page.wait_for_timeout(600)
        page.reload()
        page.wait_for_function("() => window.__consensioAuthState?.known === true && typeof window.openShareDialog === 'function'")
        page.wait_for_timeout(600)
        frames = _frames(page)
        assert len(frames) == 1, frames
        first = frames[0]
        assert first["demo"] == "demo" and first["send"] == "hidden" and first["guestButtons"], first
        # The chat model a guest's chip names: the deployment's default (pages.py).
        default = page.evaluate("document.querySelector('[data-agent-default-label]').dataset.agentDefaultLabel")
        assert first["agent"] == ("hidden" if mobile else f"chip:{default}"), first
        assert first["consensus"] == "hidden", first
        assert first["level"] == "" and first["marks"] == 2, first
        assert first["reviewers"] is mobile, first
        assert first["greeting"] == ("Get a second opinion. And a third." if mobile else "What should we look into?"), first
        assert first["tab"] == "Chat" and first["switchInHeader"] is not mobile
        # Nothing a guest cannot have is asked for (the model list needs an account).
        assert agent_calls == [], agent_calls
        expect(page.locator("#agentComposerNotice")).to_be_hidden()
        # The first keystroke retires the offer for good: it fades where it
        # stood while Send comes in, then it is gone.
        page.evaluate("""() => { window.__leaving = false; const chip = document.querySelector('.demo-chip');
          new MutationObserver(() => { if (chip.classList.contains('is-leaving')) window.__leaving = true; })
            .observe(chip, { attributes: true, attributeFilter: ['class'] }); }""")
        page.locator("#questionInput").type("I")
        expect(page.locator("#sendButton")).to_be_visible()
        assert page.evaluate("() => window.__leaving") is True
        expect(page.locator(".demo-chip")).to_have_count(0)
        assert page.evaluate("localStorage.getItem('demoChipDismissed')") == "1"
    finally:
        context.close()


TRACK_FIELD = r"""() => {
  const rows = window.__field = [];
  const box = document.querySelector('.chat-input-container');
  // A click can run before a posted message from the preceding frame.
  // Observe after all frame callbacks, before paint. A separate box ticks
  // even when the field only moves and its own size stays the same.
  const clock = document.createElement('span');
  clock.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;contain:strict;height:1px';
  document.body.append(clock);
  const observer = new ResizeObserver(() => {
    const r = box.getBoundingClientRect();
    rows.push([Math.round(r.top), Math.round(r.height)]);
  });
  observer.observe(clock);
  const tick = () => {
    if (window.__stopField) {
      observer.disconnect();
      clock.remove();
      return;
    }
    clock.style.width = clock.style.width === '1px' ? '2px' : '1px';
    requestAnimationFrame(tick);
  };
  tick();
}"""


@pytest.mark.parametrize("width,height", [(390, 844), (320, 568)])
def test_a_phone_shows_the_whole_mail_strip_above_the_field(browser, phase4_server, width, height):
    """The phone's field is docked and its greeting pinned: the strip lay
    under both, cut off before its buttons."""
    context = _context(browser, width, height)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        page.evaluate("() => { document.getElementById('verifyBannerEmail').textContent = 'someone.with.a.name@example.com';"
                      " document.getElementById('verifyBanner').hidden = false; document.body.classList.add('is-unverified'); }")
        page.wait_for_timeout(200)
        # Every word and button of it is what a finger meets there.
        covered = page.evaluate("""() => [...document.querySelectorAll('#verifyBanner :is(strong, p, button):not([hidden])')]
          .filter(part => { const box = part.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + 6, (box.top + box.bottom) / 2);
            return !hit || !document.getElementById('verifyBanner').contains(hit); })
          .map(part => part.id || part.className)""")
        assert covered == []
        header = page.locator(".app-mobile-header").bounding_box()
        assert page.locator("#verifyBanner").bounding_box()["y"] >= header["y"] + header["height"]
        expect(page.locator(".hero-greeting-main")).to_be_hidden()
    finally:
        context.close()


def test_the_start_field_stays_put_and_grows_downward(browser, phase4_server):
    """Notices, the mail strip and new lines never move the field's top."""
    context = _context(browser, 1400, 900)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        expect(page.locator(".chat-input-container")).to_have_css("height", "124px")
        page.evaluate(TRACK_FIELD)
        page.locator("#questionInput").click()
        page.keyboard.type("A first line")
        for line in range(4):
            page.keyboard.press("Shift+Enter")
            page.keyboard.type(f"line {line + 2}")
        page.wait_for_timeout(300)
        page.evaluate("() => { document.getElementById('verifyBanner').hidden = false; }")
        page.evaluate("() => { const notice = document.getElementById('agentComposerNotice'); notice.hidden = false;"
                      " document.getElementById('agentComposerMessage').textContent = 'Loading chat models…'; }")
        page.wait_for_timeout(200)
        page.evaluate("() => { window.__stopField = true; }")
        rows = page.evaluate("() => window.__field")
        assert len({top for top, _ in rows}) == 1, rows
        heights = [height for _, height in rows]
        assert heights[-1] > heights[0]
        # Softly: the field's height glides (frames in between, not only whole
        # lines); a loaded machine may skip frames, so the transition itself
        # is checked as well.
        assert len(set(heights)) >= 4, heights
        assert page.evaluate("getComputedStyle(document.getElementById('questionInput')).transitionProperty") == "height"
        # The strip stands under the composer, the notice in the examples' place.
        banner = page.locator("#verifyBanner").bounding_box()
        section = page.locator(".input-section").bounding_box()
        assert banner["y"] >= section["y"] + section["height"] - 1
        expect(page.locator("#composerStarters")).to_have_css("visibility", "hidden")
    finally:
        context.close()


def test_the_empty_start_screen_fits_a_phone_on_its_side(browser, phase4_server):
    """Nothing to scroll on the empty start screen."""
    context = _context(browser, 667, 375, mobile=True)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        assert page.evaluate("document.scrollingElement.scrollHeight <= innerHeight"), page.evaluate(
            "[document.scrollingElement.scrollHeight, innerHeight]")
        assert page.evaluate("getComputedStyle(document.documentElement).overscrollBehaviorY") == "none"
    finally:
        context.close()


NEVER_ENDING_AGENT = r"""() => {
  const realFetch = window.fetch;
  window.fetch = (url, options) => String(url) !== '/agent' ? realFetch(url, options)
    : Promise.resolve(new Response(new ReadableStream({ start() {} }), { headers: { 'Content-Type': 'text/event-stream' } }));
}"""


@pytest.mark.parametrize("width,height,mobile", [(1400, 900, False), (390, 844, True)], ids=["desktop", "mobile"])
def test_the_first_send_moves_the_field_in_one_movement(browser, phase4_server, width, height, mobile):
    """The box glides and changes its shape together; it never stands at
    its end first, and nothing in it jumps before it moves."""
    context = _context(browser, width, height, mobile=mobile)
    page = context.new_page()
    try:
        _routes(page)
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/agent/chats/*/files*", lambda route: _json(route, {"files": [], "documents": []}))
        page.route("**/agent/chats/*/actions*", lambda route: _json(route, {"actions": []}))
        page.goto(phase4_server + "/app")
        _settled(page)
        page.evaluate(NEVER_ENDING_AGENT)
        page.locator("#questionInput").fill("Is a heat pump worth it in a 1970s house?")
        # A phone's start field rests as the pill and opens with the first
        # letter (composer.css); the send starts from the open field.
        page.wait_for_function("() => !document.body.classList.contains('composer-collapsed')"
                               " && !document.body.classList.contains('composer-animating')")
        start = page.locator(".chat-input-container").bounding_box()
        page.evaluate(TRACK_FIELD)
        page.locator("#sendButton").tap() if mobile else page.locator("#sendButton").click()
        page.wait_for_timeout(800)
        page.evaluate("() => { window.__stopField = true; }")
        rows = [row for row in page.evaluate("() => window.__field")]
        end = page.locator(".chat-input-container").bounding_box()
        assert start["height"] - end["height"] >= 40
        moving = [row for row in rows if (row[0], row[1]) != (round(start["y"]), round(start["height"]))]
        # Top goes down and height shrinks, frame by frame, never back.
        tops = [top for top, _ in moving]
        heights = [height for _, height in moving]
        assert tops == sorted(tops) and heights == sorted(heights, reverse=True), rows
        # More than a handful of frames between start and end: a glide.
        assert len(moving) >= 6, rows
        # No first frame that already stands at the end.
        assert abs(moving[0][0] - round(end["y"])) > 20, rows
    finally:
        context.close()
