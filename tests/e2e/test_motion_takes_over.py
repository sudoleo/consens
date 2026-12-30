"""What moves in the iPhone app and is tapped again goes on from the frame it
stands in. The frames are set by seeking the animations, so a busy machine
sees the same ones."""
import json

import pytest
from playwright.sync_api import expect

from test_agent_audit_frontend import finished_events, reviewer_sessions
from test_ios_navigation import NAVIGATION, phone, state, tap
from test_phase4_frontend import _json, phase4_server  # noqa: F401
from test_touch_layers import lift, swipe

HELPERS = """() => {
window.frame = () => new Promise(resolve => requestAnimationFrame(resolve));
// Holds the moves of these elements at a share of their way.
window.holdAt = (share, ...nodes) => {
  const motions = nodes.flatMap(node => node.getAnimations());
  for (const motion of motions) {
    motion.pause();
    motion.currentTime = motion.effect.getTiming().duration * share;
    held.push(motion);
  }
  return motions.length;
};
// A page of Settings waits at its start until it is painted.
window.begun = async node => { while (!node.getAnimations().length) await frame(); };
window.held = [];
window.letGo = () => held.splice(0).forEach(motion => { if (motion.playState === 'paused') motion.play(); });
window.settled = node => Promise.allSettled(node.getAnimations({subtree: true}).map(motion => motion.finished));
window.xOf = node => node.getBoundingClientRect().left;
window.yOf = node => node.getBoundingClientRect().top;
}"""


@pytest.fixture()
def app(browser, phase4_server):
    with phone(browser, phase4_server) as page:
        page.evaluate("""() => document.documentElement.classList.contains('native-tabs-ready')
          || new Promise(done => new MutationObserver(() => {
            if (document.documentElement.classList.contains('native-tabs-ready')) done();
          }).observe(document.documentElement, {attributes: true}))""")
        page.evaluate(HELPERS)
        yield page


def answered(page):
    events = finished_events()
    final = events[-1][1]
    page.route("**/chats", lambda r: _json(r, {"chat": {"id": final["chat_id"], "execution_mode": "agent"}}))
    page.route("**/agent/chats/*/turns/*/agents", lambda r: _json(r, {
        "agents": reviewer_sessions(), "status": "succeeded"}))
    page.route("**/agent", lambda r: r.fulfill(content_type="text/event-stream", body="".join(
        f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events)))
    page.locator("#questionInput").fill(final["turn"]["question"])
    page.locator("#sendButton").click()
    page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
    # A reviewed answer names what is open in its head; the way to the activity lies below it.
    page.locator("#agentAnswerActivity .agent-activity > summary").first.click()
    expect(page.locator("#agentAnswerActivity .agent-sidebar-toggle")).to_be_visible()


def test_the_activity_page_turns_round_and_follows_the_finger(app):
    answered(app)
    frames = app.evaluate("""async () => {
      const open = () => document.querySelector('#agentAnswerActivity .agent-sidebar-toggle').click();
      const page = document.getElementById('agentSidebar');
      const scrim = document.querySelector('.agent-sidebar-scrim');
      const seen = {};
      open();
      await frame();
      seen.moves = holdAt(.3, page, scrim);
      seen.coming = [yOf(page), +getComputedStyle(scrim).opacity];
      page.querySelector('.agent-sidebar-close').click();
      seen.turned = [yOf(page), +getComputedStyle(scrim).opacity];
      holdAt(.3, page, scrim);
      seen.leaving = yOf(page);
      open();
      seen.back = yOf(page);
      seen.inert = page.inert;
      await settled(page);
      seen.open = [yOf(page), !page.hidden];
      return seen;
    }""")
    assert frames["moves"] >= 2, frames
    assert .32 < frames["coming"][0] / 844 < .48
    assert frames["coming"][1] == pytest.approx(1 - frames["coming"][0] / 844, abs=.02)
    assert frames["turned"][0] == pytest.approx(frames["coming"][0], abs=2)
    assert frames["turned"][1] == pytest.approx(frames["coming"][1], abs=.02)
    assert frames["leaving"] > frames["turned"][0]
    assert frames["back"] == pytest.approx(frames["leaving"], abs=2)
    assert frames["open"] == [0, True] and not frames["inert"], frames

    page = app.locator("#agentSidebar")
    cdp = app.context.new_cdp_session(app)
    swipe(cdp, app, (195, 40), (195, 140))
    held = app.evaluate("""() => [yOf(agentSidebar), +getComputedStyle(document.querySelector('.agent-sidebar-scrim')).opacity]""")
    assert held[0] == pytest.approx(100, abs=12)
    assert held[1] == pytest.approx(1 - held[0] / 844, abs=.02)
    lift(cdp)
    app.wait_for_function("() => yOf(agentSidebar) === 0")
    # Past a third it goes, from the hand down and not from the top again.
    app.evaluate("""() => { window.tops = []; (function look() {
      tops.push(agentSidebar.hidden ? null : yOf(agentSidebar)); requestAnimationFrame(look); })(); }""")
    swipe(cdp, app, (195, 40), (195, 440))
    lift(cdp)
    expect(page).to_be_hidden()
    tops = [top for top in app.evaluate("tops") if top is not None]
    assert max(tops) > 380
    assert all(after >= before - 1 for before, after in zip(tops, tops[1:])), tops
    assert page.evaluate("el => el.style.translate") == ""


def profile(page):
    tap(page, "profile")
    state(page, "profile")
    # The tab is marked before the code of Settings is there.
    page.wait_for_function("() => systemPromptModal.open")
    page.evaluate("settled(systemPromptModal)")
    # A section asked for together with Settings is there at once
    # (settings-phone.js follow); later it slides in.
    page.wait_for_timeout(500)


def test_settings_pages_turn_round_where_they_are(app):
    profile(app)
    frames = app.evaluate("""async () => {
      const pane = settingsBody, side = document.querySelector('.settings-side');
      const seen = {};
      document.querySelector('[data-settings-tab=displaySettingsSection]').click();
      seen.start = xOf(pane);
      await begun(pane);
      seen.moves = holdAt(.3, pane, side);
      seen.coming = [xOf(pane), xOf(side)];
      settingsBackButton.click();
      seen.turned = [xOf(pane), xOf(side)];
      seen.level = App.settingsPhone.level();
      await begun(pane);
      holdAt(.3, pane, side);
      seen.leaving = xOf(pane);
      document.querySelector('[data-settings-tab=displaySettingsSection]').click();
      seen.again = xOf(pane);
      await begun(pane);
      await settled(pane);
      await frame();
      seen.end = [xOf(pane), App.settingsPhone.level(), !!document.querySelector('[data-settings-moving]')];
      return seen;
    }""")
    assert frames["start"] == 390
    assert frames["moves"] == 2
    assert 0 < frames["coming"][0] < 390 and -117 < frames["coming"][1] < 0
    assert frames["turned"] == pytest.approx(frames["coming"], abs=1)
    assert frames["level"] == 0
    assert frames["again"] == pytest.approx(frames["leaving"], abs=1)
    assert frames["end"] == [0, 1, False]


def test_a_finger_catches_a_settings_page_on_its_way(app):
    profile(app)
    caught = app.evaluate("""async () => {
      document.querySelector('[data-settings-tab=accountSettingsSection], #settingsAccountRow').click();
      await begun(settingsBody);
      holdAt(.3, settingsBody, document.querySelector('.settings-side'));
      return xOf(settingsBody);
    }""")
    assert 40 < caught < 300
    cdp = app.context.new_cdp_session(app)
    swipe(cdp, app, (8, 400), (48, 400))
    assert app.evaluate("xOf(settingsBody)") == pytest.approx(caught + 30, abs=2)
    lift(cdp)
    app.evaluate("letGo()")
    app.wait_for_function("() => !document.querySelector('[data-settings-moving]')")


def test_back_during_the_last_of_a_swipe_goes_one_level_up(app):
    profile(app)
    app.evaluate("""async () => {
      App.settingsTabs.activate(document.querySelector('[data-settings-open-page]').closest('.settings-category').id, {via: 'nav'});
      await settled(systemPromptModal);
      await frame();
      document.querySelector('.settings-category:not([hidden]) [data-settings-open-page]').click();
      await settled(systemPromptModal);
      await frame();
    }""")
    assert app.evaluate("App.settingsPhone.level()") == 2
    cdp = app.context.new_cdp_session(app)
    swipe(cdp, app, (8, 400), (260, 400))
    # Back is tapped while the page the finger let go still flies out.
    app.evaluate("""() => window.addEventListener('pointerup', () => {
      queueMicrotask(() => {
        window.during = [App.settingsPhone.level(), xOf(document.querySelector('.is-settings-ghost'))];
        App.settingsPhone.back();
        during.push(App.settingsPhone.level(), xOf(document.querySelector('.is-settings-ghost')));
      });
    }, {once: true})""")
    lift(cdp)
    app.wait_for_function("() => window.during")
    before, x, after, ghost = app.evaluate("during")
    assert (before, after) == (1, 0)
    assert ghost == pytest.approx(x, abs=2) and x > 200
    app.wait_for_function("() => !document.querySelector('[data-settings-moving], .is-settings-ghost')")
    assert app.evaluate("xOf(document.querySelector('.settings-side'))") == 0


def test_a_sheet_that_turns_twice_goes_on_from_where_it_is(app):
    frames = app.evaluate("""async () => {
      const menu = document.createElement('div');
      menu.className = 'claim-popover';
      menu.id = 'turning';
      menu.hidden = true;
      document.body.append(menu);
      const level = (name, height) => () => {
        menu.querySelector('.level')?.remove();
        menu.insertAdjacentHTML('beforeend', `<div class="level" data-name="${name}" style="height:${height}px">${name}</div>`);
      };
      level('first', 300)();
      App.popover.register(menu, {close: () => { menu.hidden = true; App.popover.closed(menu); }});
      menu.hidden = false;
      App.popover.opened(menu);
      await frame();
      await settled(menu);
      const body = () => menu.querySelector('.level');
      const ghosts = () => [...document.querySelectorAll('[data-sheet=ghost]')];
      const seen = {};
      App.popover.turn(menu, level('second', 150));
      holdAt(.3, menu, body(), ...ghosts());
      seen.first = {x: xOf(body()), top: yOf(menu)};
      App.popover.turn(menu, level('third', 400));
      const ghost = ghosts().find(node => node.textContent.includes('second'));
      seen.second = {leaves: xOf(ghost.querySelector('.level')), comes: xOf(body()), top: yOf(menu), ghostTop: yOf(ghost)};
      holdAt(.3, menu, body(), ghost);
      seen.half = xOf(body());
      seen.other = xOf(ghost.querySelector('.level'));
      App.popover.turn(menu, level('second', 150), {back: true});
      seen.back = {comes: xOf(body()), leaves: xOf(ghosts().find(node => node.textContent.includes('third')).querySelector('.level'))};
      letGo();
      await Promise.all([menu, body(), ...ghosts()].map(settled));
      await frame();
      seen.end = [ghosts().length, menu.hasAttribute('data-sheet-turning'), xOf(body()), menu.querySelectorAll('.sheet-grip').length];
      return seen;
    }""")
    first, second = frames["first"], frames["second"]
    assert first["x"] > 60
    assert second["leaves"] == pytest.approx(first["x"], abs=1)
    assert second["comes"] > second["leaves"] + 300
    assert second["top"] == pytest.approx(first["top"], abs=1)
    assert second["ghostTop"] == pytest.approx(first["top"], abs=2)
    assert frames["back"]["leaves"] == pytest.approx(frames["half"], abs=1)
    assert frames["back"]["comes"] == pytest.approx(frames["other"], abs=1)
    assert frames["end"][:2] == [0, False] and frames["end"][3] == 1


def test_history_continues_from_the_last_painted_edge_at_the_fingers_speed(app):
    seen = app.evaluate("""async () => {
      function touch(type, x, time) {
        const event = new PointerEvent('pointer' + type, {pointerType: 'touch', isPrimary: true,
          pointerId: 7, clientX: x, clientY: 400, bubbles: true});
        Object.defineProperty(event, 'timeStamp', {value: time});
        document.body.dispatchEvent(event);
      }
      async function pull(held) {
        touch('down', 5, 0);
        touch('move', 200, 200);
        await frame();
        const start = appSidebar.getBoundingClientRect().right;
        // The last sample hasn't reached the screen when the finger lifts.
        touch('move', 210, 208);
        touch('up', 210, held ? 500 : 210);
        const slide = appSidebar.getAnimations().find(m => m.transitionProperty === 'transform');
        // Handed down, it would style every row of the list anew.
        const inherited = getComputedStyle(appSidebar.firstElementChild).getPropertyValue('--history-open');
        slide.pause();
        slide.currentTime = 0;
        const origin = appSidebar.getBoundingClientRect().right;
        slide.currentTime = 1000 / 120;
        const step = appSidebar.getBoundingClientRect().right - origin;
        const duration = slide.effect.getTiming().duration;
        slide.finish();
        await frame();
        await frame();
        return {start, origin, step, duration, inherited};
      }
      const slow = await pull(true);
      sidebarToggleInner.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, isPrimary: true}));
      sidebarToggleInner.click();
      await settled(appSidebar);
      const fast = await pull(false);
      return {slow, fast, clean: !appSidebar.style.getPropertyValue('--history-open')};
    }""")
    for move in (seen["slow"], seen["fast"]):
        assert move["origin"] == pytest.approx(move["start"], abs=1)
        assert 200 < move["duration"] < 260
        assert move["inherited"] == ""
    assert 0 < seen["slow"]["step"] < 6
    assert 8 < seen["fast"]["step"] < 20
    assert seen["clean"]


# A finger at given times: how fast it was does not hang on the machine.
FINGER = """() => {
window.finger = async (target, points, up) => {
  const send = (type, x, time) => {
    const event = new PointerEvent('pointer' + type, {pointerType: 'touch', isPrimary: true,
      pointerId: 7, clientX: x, clientY: 400, bubbles: true, cancelable: true});
    Object.defineProperty(event, 'timeStamp', {value: time});
    target.dispatchEvent(event);
  };
  points.forEach(([x, time], i) => send(i ? 'move' : 'down', x, time));
  await frame();
  send('up', points.at(-1)[0], up);
};
}"""
AWAY_AND_BACK = [[5, 0], [100, 100], [300, 300], [270, 330], [230, 370]]
# The thumb leaves the glass on one tiny step.
SHORT_FLICK = [[5, 0], [15, 10], [35, 30], [55, 50], [56, 58]]
SHORT_AND_HELD = [[5, 0], [15, 10], [35, 30], [65, 60]]


@pytest.mark.parametrize("points, up, there", [
    (AWAY_AND_BACK, 372, False), (SHORT_FLICK, 60, True), (SHORT_AND_HELD, 400, False)])
def test_the_last_move_of_the_finger_decides(app, points, up, there):
    app.evaluate(FINGER)
    app.evaluate("([points, up]) => finger(document.body, points, up)", [points, up])
    assert app.evaluate("appSidebar.classList.contains('active')") is there
    app.evaluate("settled(appSidebar)")
    profile(app)
    level = app.evaluate("""async ([points, up]) => {
      document.querySelector('[data-settings-tab=displaySettingsSection]').click();
      await begun(settingsBody);
      await settled(systemPromptModal);
      await frame();
      await finger(settingsBody, points, up);
      return App.settingsPhone.level();
    }""", [points, up])
    assert level == (0 if there else 1)


def test_a_tab_opens_right_after_a_swipe_that_opened_nothing(app):
    app.evaluate(FINGER)
    app.evaluate("async () => { await App.later.before(editSystemPromptBtn); }")
    # The app's bar sends no pointerdown, and its tap can come within the time
    # in which the browser's own click of the swipe is still kept away.
    assert app.evaluate("""async ([points, event]) => {
      await finger(document.body, points, 372);
      dispatchEvent(new CustomEvent(event, {detail: {tab: 'profile'}}));
      return systemPromptModal.open;
    }""", [AWAY_AND_BACK, NAVIGATION["event"]])


def test_a_settings_page_goes_on_at_the_fingers_speed(app):
    profile(app)
    app.evaluate(FINGER)
    steps = app.evaluate("""async () => {
      const steps = [];
      for (const up of [500, 202]) {
        document.querySelector('[data-settings-tab=displaySettingsSection]').click();
        await begun(settingsBody);
        await settled(systemPromptModal);
        await frame();
        await finger(settingsBody, [[5, 0], [105, 100], [205, 200]], up);
        const [slide] = settingsBody.getAnimations();
        slide.pause();
        slide.currentTime = 0;
        const from = xOf(settingsBody);
        slide.currentTime = 1000 / 120;
        steps.push(xOf(settingsBody) - from);
        slide.finish();
        // The click of the lifted finger is swallowed for 80 ms.
        await new Promise(done => setTimeout(done, 100));
      }
      return steps;
    }""")
    # One frame at 120 Hz: a held page starts from rest, the other at 1 px/ms.
    assert 0 < steps[0] < 3
    assert 7 < steps[1] < 13


def test_history_slides_off_the_chat_only(app):
    # Measure the actual switch. Until the files are ready History covers
    # the chat, as test_history_stays_in_front_until_the_next_tab_is_ready checks.
    app.evaluate("""async () => {
      for (const id of ["viewSwitchWatches", "editSystemPromptBtn"]) {
        await App.later.before(document.getElementById(id));
      }
    }""")
    look = """tab => {
      dispatchEvent(new CustomEvent('consens-native:navigate', {detail: {tab}}));
      const slides = appSidebar.getAnimations().filter(motion => motion.transitionProperty === 'transform');
      const right = appSidebar.getBoundingClientRect().right;
      let step;
      if (tab === 'chat' && slides.length) {
        const [slide] = slides;
        slide.pause();
        slide.currentTime = slide.effect.getTiming().delay + 1000 / 60;
        step = right - appSidebar.getBoundingClientRect().right;
        slide.play();
      }
      return {right, step, slides: slides.map(motion => motion.effect.getTiming().duration)};
    }"""
    for target, right, slides in (("watches", -2, []), ("profile", 390, [0]), ("chat", 390, [320])):
        tap(app, "history")
        state(app, "history")
        app.evaluate("settled(appSidebar)")
        frame = app.evaluate(look, target)
        assert frame["right"] == pytest.approx(right, abs=1), target
        assert frame["slides"] == slides, target
        if target == "chat":
            # At 60 Hz the first frame must move without skipping half the screen.
            assert 15 < frame["step"] < 120, frame
        if target == "profile":
            # It is still behind the page that fades in, and gone after.
            assert float(app.evaluate("getComputedStyle(systemPromptModal).opacity")) < 1
        app.wait_for_function("() => appSidebar.getBoundingClientRect().right <= 0")
        # A finger or another tab finds the drawer as it always was.
        app.wait_for_function("() => !appSidebar.dataset.goesTo")
        app.evaluate("settled(document.body)")


def test_back_on_chat_it_is_simply_there(app):
    tap(app, "watches")
    state(app, "watches")
    app.wait_for_function("() => !document.body.className.includes('is-view')")
    assert app.evaluate("""() => {
      dispatchEvent(new CustomEvent('consens-native:navigate', {detail: {tab: 'chat'}}));
      const chat = document.querySelector('.container');
      return getComputedStyle(chat).display !== 'none' && getComputedStyle(chat).opacity === '1'
        && !document.body.className.includes('is-view');
    }""")


def test_the_shared_links_rise_from_the_share_sheet(app):
    app.route("**/api/my/shares", lambda r: _json(r, {"shares": []}))
    app.wait_for_function("() => typeof window.openShareDialog === 'function' && window.auth?.currentUser")
    app.evaluate("""async () => {
      await openShareDialog('confirm', {prepare: async () => 'result', title: 'Berlin?'});
      await frame();
      await settled(shareModal);
    }""")
    frames = app.evaluate("""async () => {
      const surface = shareModal.querySelector('.share-modal-content');
      const dim = () => +getComputedStyle(shareModal, '::before').opacity;
      const seen = {sheet: yOf(surface)};
      shareListLink.click();
      seen.tap = [yOf(surface), shareModal.open, shareModal.dataset.presentation, dim(), shareModalTitle.textContent];
      seen.grip = surface.querySelector('.sheet-grip').getClientRects().length > 0;
      seen.moves = holdAt(.3, surface);
      seen.rising = yOf(surface);
      closeShareModal.click();
      await frame();
      seen.turned = yOf(surface);
      return seen;
    }""")
    assert frames["sheet"] > 200
    assert not frames["grip"]
    assert frames["tap"] == [pytest.approx(frames["sheet"], abs=1), True, "page", 1, "Shared links"]
    assert 0 < frames["rising"] < frames["sheet"]
    assert frames["rising"] - 1 <= frames["turned"] < frames["rising"] + 260
    expect(app.locator("#shareModal")).to_be_hidden()
    app.evaluate("openShareDialog('list')")
    expect(app.locator("#shareModalBody")).to_contain_text("You have no active shared links.")
    app.wait_for_function("() => yOf(shareModal.querySelector('.share-modal-content')) === 0")


def test_a_sheet_starts_evenly_and_slows_to_a_stop(app):
    steps = app.evaluate("""async () => {
      App.confirm({title: 'Keep this file?'});
      await frame();
      const panel = appConfirmDialog.querySelector('.modal-content');
      const slide = panel.getAnimations().find(a => a.transitionProperty === 'translate');
      slide.pause();
      const length = slide.effect.getTiming().duration;
      const at = ms => { slide.currentTime = ms; return yOf(panel); };
      const height = panel.getBoundingClientRect().height;
      const result = [];
      let previous = at(0);
      for (let time = 1000 / 60; time < length; time += 1000 / 60) {
        const next = at(time);
        result.push((previous - next) / height);
        previous = next;
      }
      slide.finish();
      return result;
    }""")
    assert .1 < steps[0] < .18
    assert all(0 <= step < .18 for step in steps)
    assert steps[-1] < .01


def test_a_closing_sheet_moves_with_the_tap_and_its_dim_only_fades(app):
    close = """async () => {
      App.confirm({title: 'Keep this file?'});
      await frame();
      await settled(appConfirmDialog);
      const surface = appConfirmDialog.querySelector('.modal-content');
      const height = surface.getBoundingClientRect().height, top = yOf(surface);
      surface.querySelector('.confirm-cancel').click();
      await frame();
      const motions = appConfirmDialog.getAnimations({subtree: true}).filter(motion => motion.transitionProperty
        && [appConfirmDialog, surface].includes(motion.effect.target));
      const kinds = motions.map(motion => (motion.effect.pseudoElement || '') + motion.transitionProperty);
      const share = {};
      for (const motion of motions) { motion.pause(); motion.currentTime = 32; }
      const position = yOf(surface);
      share.dim = +getComputedStyle(appConfirmDialog, '::before').opacity;
      // The floating surface travels beyond its own height. Keep the dialog
      // displayed while seeking just the slide to its actual destination.
      const slide = motions.find(motion => motion.transitionProperty === 'translate');
      slide.currentTime = slide.effect.getTiming().duration;
      share.clears = yOf(surface) >= top + height && yOf(surface) >= innerHeight;
      share.moved = (position - top) / (yOf(surface) - top);
      motions.forEach(motion => motion.finish());
      await frame();
      return {kinds, ...share, clear: getComputedStyle(appConfirmDialog).backgroundColor};
    }"""
    frame = app.evaluate(close)
    assert "::beforeopacity" in frame["kinds"] and "translate" in frame["kinds"], frame
    assert not any("background" in kind for kind in frame["kinds"])
    assert frame["clear"] == "rgba(0, 0, 0, 0)"
    assert frame["clears"], frame
    # Two frames after the tap a good part of the way is behind it.
    assert .4 < frame["moved"] < .5, frame
    assert frame["dim"] == pytest.approx(1 - frame["moved"], abs=.02), frame
    expect(app.locator("#appConfirmDialog")).to_be_hidden()
    # The website keeps its calm start.
    app.evaluate("document.documentElement.classList.remove('native-tabs', 'native-tabs-ready')")
    frame = app.evaluate(close)
    assert frame["moved"] < .15, frame


def test_a_pulled_dialog_takes_its_dim_along(app):
    app.evaluate("() => { window.answer = App.confirm({title: 'Keep this file?'}); }")
    app.evaluate("async () => { await frame(); await settled(appConfirmDialog); }")
    grip = app.locator("#appConfirmDialog .sheet-grip").bounding_box()
    height = app.locator("#appConfirmDialog > .modal-content").bounding_box()["height"]
    cdp = app.context.new_cdp_session(app)
    dim = "+getComputedStyle(appConfirmDialog, '::before').opacity"
    x, y = grip["x"] + grip["width"] / 2, grip["y"] + 10
    pulled = height * .6
    swipe(cdp, app, (x, y), (x, y + pulled))
    held = app.evaluate(dim)
    assert held == pytest.approx(.4, abs=.05)
    app.evaluate("""() => { window.dims = []; (function look() {
      if (appConfirmDialog.getClientRects().length) dims.push(+getComputedStyle(appConfirmDialog, '::before').opacity);
      requestAnimationFrame(look); })(); }""")
    lift(cdp)
    expect(app.locator("#appConfirmDialog")).to_be_hidden()
    dims = app.evaluate("dims")
    assert max(dims) <= held + .02 and all(b <= a + .001 for a, b in zip(dims, dims[1:])), dims
    assert app.evaluate("[appConfirmDialog.style.cssText, appConfirmDialog.hasAttribute('data-dimmed')]") == ["", False]


def test_reduced_motion_stands_still(app):
    app.emulate_media(reduced_motion="reduce")
    tap(app, "profile")
    state(app, "profile")
    assert app.evaluate("""() => {
      document.querySelector('[data-settings-tab=displaySettingsSection]').click();
      const still = !settingsBody.getAnimations().length && xOf(settingsBody) === 0;
      settingsBackButton.click();
      return still && App.settingsPhone.level() === 0;
    }""")
