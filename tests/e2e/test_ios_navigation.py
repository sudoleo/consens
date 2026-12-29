"""The iPhone holds the tabs. Only the real page can accept a destination,
decide when the keyboard or a sheet needs the space, and keep the draft."""
import json
from contextlib import contextmanager
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_agent_audit_frontend import (PLAIN_ACTIVITY, PLAIN_ANSWER, STAND_FIRST, early_review, feedback_events,
                                      feedback_review, finished_events, reviewer_sessions, stand_first_at, unreviewed)
from test_agent_chat_frontend import _snapshot
from test_direct_comparison_preview import settle
from test_first_frame import _context, _routes
from test_mobile_navigation import with_agent_access
from test_phase4_frontend import FIREBASE_AUTH_STUB, _json, _real_firebase_page, phase4_server  # noqa: F401
from test_run_mode_selector import choose
from test_touch_layers import lift, swipe
from test_watch_review_fixes_frontend import _watch, _watch_routes


BRIDGE = Path(__file__).resolve().parents[2] / "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge"
MANIFEST = json.loads((BRIDGE / "manifest.json").read_text())
NAVIGATION = json.loads((BRIDGE / "navigation.json").read_text())


def host(refusal=False, native_chat=False):
    return (f"window.consensNative = {json.dumps(MANIFEST)};"
            f"window.nativeChatHost = {json.dumps(native_chat)};"
            f"window.refusal = {json.dumps(refusal)};" + """
        window.bar = [];
        window.snapshots = [];
        window.webkit = {messageHandlers: {consens: {postMessage: async message => {
          if (message.type === "chat-controls" && window.nativeChatHost) {
            snapshots.push(message.payload);
            return {ok:true, completed:true};
          }
          if (message.type === "navigation") {
            window.bar.push(message.payload);
            if (window.refusal) return {ok:false, error:"unsupported"};
          }
          if (message.type === "ready") window.firstTab = bar.at(-1)?.tab;
          return {ok:true};
        }}}};
    """)


@contextmanager
def phone(browser, server, *, width=390, height=844, guest=False, refusal=False, lang="en", native_chat=False):
    errors = []

    def setup(page):
        page.set_viewport_size({"width": width, "height": height})
        page.context.add_cookies([{"name": "consens_lang", "value": lang, "url": server}])
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script(host(refusal, native_chat))
        with_agent_access(page)
        page.route("**/agent/watches", lambda r: _json(r, {
            "watches": [], "intervals": ["daily", "weekly"], "active_count": 0, "active_limit": 2}))
        page.route("**/api/my/watches*", lambda r: _json(r, {"watches": []}))
        page.route("**/api/my/telegram", lambda r: _json(r, {"telegram": {"configured": False}}))
        page.route("**/api/my/starter-questions", lambda r: _json(r, {"questions": []}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))

    context, page = _real_firebase_page(browser, server, initial_uid=None if guest else "account-a",
                                        has_touch=True, before_goto=setup)
    try:
        page.wait_for_function("() => bar.length && !document.documentElement.classList.contains('agent-shell-expected')")
        if native_chat:
            page.wait_for_function("() => snapshots.at(-1)?.surface === 'start' && document.documentElement.classList.contains('native-chat')")
        yield page
        assert not errors
    finally:
        context.close()


def tap(page, *tabs):
    page.evaluate("""({event, tabs}) => {
        for (const tab of tabs) dispatchEvent(new CustomEvent(event, {detail: {tab}}));
    }""", {"event": NAVIGATION["event"], "tabs": tabs})


def state(page, tab, visible=True):
    page.wait_for_function("""([tab, visible]) => bar.at(-1)?.tab === tab && bar.at(-1).visible === visible""",
                           arg=[tab, visible], timeout=4000)


def keyboard(page, height):
    page.evaluate("""height => dispatchEvent(new CustomEvent("consens-native:keyboard",
        {detail:{height, duration:0, easing:"ease-out"}}))""", height)


def command(page, action, **payload):
    return page.evaluate("""command => {
        const {channel, revision} = snapshots.at(-1);
        return App.nativeChat.receive({channel, revision, ...command});
    }""", {"action": action, **payload})


def native_menu(page, kind):
    reply = page.evaluate("""kind => App.nativeChat.menu({...snapshots.at(-1), kind})""", kind)
    return reply["key"], json.loads(reply["json"])


def menu_items(rows):
    for row in rows:
        yield row
        yield from menu_items(row.get("children", []))


def titled(rows, title):
    return next(row for row in menu_items(rows) if row.get("title") == title)


def test_helpers_follow_the_native_field_and_only_open_current_rows(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, lang="de") as page:
        page.evaluate("""() => {
            window.exitHeroMode();
            App.setThreadQuestion('Test');
            const helpers = ['claude', 'chatgpt'].map((provider, i) => ({
              id: (i ? 'b' : 'a').repeat(32), title: i ? 'Astra' : 'Claude', provider,
              state: i ? 'done' : 'running', gist: i ? 'Geprüft' : ''
            }));
            window.team = helpers => App.helperBar.follow({key:'test', running:true, device:'test',
                events:[{kind:'tool', name:'delegate', helpers}]});
            window.two = helpers;
            team(helpers);
        }""")
        surface(page, "thread")
        page.wait_for_function("() => snapshots.at(-1)?.helpers?.rows.length === 2")
        body = page.locator("#helperBar")
        expect(body).to_have_css("visibility", "hidden")
        tray = page.evaluate("snapshots.at(-1).helpers")
        assert not tray["open"] and tray["gap"] == 8
        assert [row["provider"] for row in tray["rows"]] == ["anthropic", "openai"]
        assert not command(page, "helper", key="b" * 32, index=1)
        assert not command(page, "helper", key="b" * 32, index=-1)
        assert command(page, "helper", key="a" * 32, index=-1)
        page.wait_for_function("() => snapshots.at(-1).helpers.open")
        for height in [326, 202, 170, 321, 0]:
            keyboard(page, height)
            page.wait_for_function("() => snapshots.at(-1).helpers.height > 135")
            state_now = page.evaluate("snapshots.at(-1)")
            assert state_now["helpers"]["gap"] == 8
            assert state_now["trayHeight"] >= state_now["helpers"]["height"] + 8
        page.evaluate("""() => {
            window.presses = [];
            document.querySelectorAll('#helperBar .helper-row').forEach((row, i) => {
              row.addEventListener('click', e => { e.stopImmediatePropagation(); presses.push(i); }, true);
            });
        }""")
        assert command(page, "helper", key="b" * 32, index=1)
        page.evaluate("team(two.slice().reverse())")
        assert not command(page, "helper", key="b" * 32, index=1)
        assert page.evaluate("presses") == [1]
        page.evaluate("App.helperBar.follow(null)")
        page.wait_for_function("() => !snapshots.at(-1).helpers")
        assert not command(page, "helper", key="b" * 32, index=0)
        expect(body).to_be_hidden()


def test_native_menus_keep_the_start_clear_and_choose_only_current_actions(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.wait_for_function("() => snapshots.at(-1).menus && snapshots.at(-1).mark && snapshots.at(-1).model")
        expect(page.locator(".hero-greeting-main")).to_be_hidden()
        expect(page.locator("#composerStarters")).to_be_hidden()
        page.wait_for_function("() => snapshots.at(-1).reviewers === '2 AIs cross-check'", timeout=4000)
        assert page.evaluate("snapshots.at(-1).providers") == "openai,anthropic"
        key, rows = native_menu(page, "model")
        assert [row["title"] for row in rows[1]["children"]] == ["Reasoning", "Reviewers"]
        models = rows[0]["children"]
        assert models[-1]["title"] == "All models" and len(models) <= 6
        assert models[0]["checked"]
        efforts = {row["title"]: row for row in titled(rows, "Reasoning")["children"]}
        assert efforts["High"]["disabled"] and "run" not in efforts["High"]
        assert command(page, "choice", key=key, index=efforts["Low"]["run"])
        expect(page.locator("#agentReasoningEffort")).to_have_value("low")
        assert not command(page, "choice", key=key, index=efforts["Low"]["run"])
        key, rows = native_menu(page, "model")
        choice = next(row for row in menu_items(titled(rows, "All models")["children"]) if "GPT-5.6" in row["title"])
        assert command(page, "choice", key=key, index=choice["run"])
        expect(page.locator("#agentModelDropdown")).to_have_value("gpt-5.6-sol")
        expect(page.locator("[data-sheet=in]")).to_have_count(0)
        key, rows = native_menu(page, "model")
        assert "GPT-5.6" in rows[0]["children"][0]["title"], "what was chosen last leads"
        reviewers = titled(rows, "Reviewers")
        key, rows = native_menu(page, "reviewers")
        assert rows[0]["title"] == reviewers["children"][0]["title"]
        before = rows[0]
        assert before["checked"]
        assert command(page, "choice", key=key, index=before["run"])
        page.wait_for_function("() => snapshots.at(-1).reviewers === 'Reviewers off'", timeout=4000)
        assert page.evaluate("snapshots.at(-1).providers") == ""
        key, rows = native_menu(page, "model")
        assert not titled(rows, "Reviewers")["children"][0]["checked"]
        key, rows = native_menu(page, "options")
        assert {"Camera", "Photos", "Files"} <= {row.get("title") for row in menu_items(rows)}
        ahead = page.evaluate("App.nativeChat.menusAhead(snapshots.at(-1)).options")
        assert (ahead["key"], json.loads(ahead["json"])) == (key, rows)
        example = next(row for row in rows if row.get("title") == "Example questions")["children"][0]
        assert command(page, "choice", key=key, index=example["run"])
        assert not command(page, "choice", key=key, index=example["run"])
        page.wait_for_function("() => snapshots.at(-1).text && !snapshots.at(-1).mark")
        assert page.evaluate("questionInput.value === composerStarters.querySelector('button').dataset.question")
        assert all(row.get("title") != "Example questions" for row in native_menu(page, "options")[1])


def test_the_app_knows_the_button_before_the_first_letter(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        def says(submit, blank, written):
            page.wait_for_function("said => ['submit', 'blank', 'written'].map(key => snapshots.at(-1)[key]).join() === said",
                                   arg=f"{submit},{blank},{written}", timeout=4000)

        says("disabled", "disabled", "send")
        assert command(page, "edit", text="Why?")
        says("send", "disabled", "send")
        assert command(page, "edit", text="")
        says("disabled", "disabled", "send")


def test_native_menu_does_not_replace_a_new_draft_or_reactivate_a_locked_choice(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.wait_for_function("() => snapshots.at(-1).menus && snapshots.at(-1).model")
        key, rows = native_menu(page, "model")
        choice = next(row for row in menu_items(rows) if "GPT-5.6" in row.get("title", ""))
        page.evaluate("agentModelDropdown.disabled = true")
        assert not command(page, "choice", key=key, index=choice["run"])
        expect(page.locator("#agentModelDropdown")).not_to_have_value("gpt-5.6-sol")
        key, rows = native_menu(page, "options")
        example = next(row for row in rows if row.get("title") == "Example questions")["children"][0]
        assert command(page, "edit", text="My own words")
        assert not command(page, "choice", key=key, index=example["run"])
        expect(page.locator("#questionInput")).to_have_value("My own words")


def test_native_examples_only_offer_the_current_starters(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.wait_for_function("() => snapshots.at(-1).menus")
        key, rows = native_menu(page, "options")
        example = next(row for row in rows if row.get("title") == "Example questions")["children"][0]
        # A prediction can arrive while the user is still in the system menu.
        page.evaluate("""() => {
            composerStarters.querySelectorAll("button").forEach(button => button.hidden = true);
            const next = document.createElement("button");
            next.className = "composer-starter";
            next.dataset.question = "What else can we see in Vienna?";
            next.textContent = "One more day in Vienna?";
            composerStarters.append(next);
        }""")
        assert not command(page, "choice", key=key, index=example["run"])
        expect(page.locator("#questionInput")).to_have_value("")
        _, rows = native_menu(page, "options")
        examples = next(row for row in rows if row.get("title") == "Example questions")["children"]
        assert [row["title"] for row in examples] == ["One more day in Vienna?"]


def surface(page, value):
    page.wait_for_function("view => snapshots.at(-1).surface === view", arg=value, timeout=5000)


def expect_docked_editor(page, keyboard_height):
    # WebKit includes the translated icon twice in the accessibility bounds
    # of Send. The visual location alone cannot detect this regression.
    page.wait_for_function("""height => Math.abs(
        document.querySelector('.chat-input-container').getBoundingClientRect().bottom
        - (innerHeight - height - 8)) < 1""", arg=keyboard_height)
    dock = page.locator(".input-section")
    expect(dock).to_have_css("transform", "none")
    expect(dock).to_have_css("translate", "none")
    box = page.locator(".chat-input-container").bounding_box()
    assert box["x"] == 16 and box["width"] == page.viewport_size["width"] - 32
    button = page.locator("#sendButton")
    expect(button).to_be_visible()
    # On a first comparison, Send scales in as the demo gives up its slot.
    settle(page)
    send = button.bounding_box()
    assert send["width"] == 44 and send["height"] == 44


@pytest.mark.parametrize("last_action", ["history", "typing", "models"])
def test_first_tap_while_sign_in_loads(browser, phase4_server, last_action):
    context = _context(browser, 390, 844, mobile=True, init_script=host())
    page = context.new_page()
    errors, pending = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    _routes(page)
    page.route("**/firebase-auth.js", lambda route: pending.append(route))
    try:
        page.goto(phase4_server + "/app", wait_until="commit")
        page.wait_for_function("() => 'firstTab' in window", timeout=6000)
        assert page.evaluate("!window.auth && firstTab === 'chat'")
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
        tap(page, "profile", "history")
        field = page.locator("#questionInput")
        if last_action == "typing":
            field.tap()
            page.keyboard.type("An early draft")
        elif last_action == "models":
            page.locator(".hero-greeting #composerModelPicker").tap()
        pending[0].fulfill(content_type="application/javascript", body=FIREBASE_AUTH_STUB)
        page.wait_for_load_state("domcontentloaded")
        if last_action == "typing":
            state(page, "chat")
            expect(field).to_be_focused()
            expect(field).to_have_value("An early draft")
        elif last_action == "models":
            state(page, "chat", False)
            expect(page.locator("[data-sheet=in] [data-focus-key=reviewers-switch]")).to_be_visible()
        else:
            state(page, "history")
            expect(page.locator("#nativeHistoryHeader")).to_be_visible()
        assert not errors
    finally:
        context.close()


def test_history_rearms_pagination_on_open_and_keeps_retry_reachable(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, width=369, height=800) as page:
        pages = []
        now = page.evaluate("Date.now()")

        def bookmarks(route):
            more = "cursor=" in route.request.url
            pages.append(more)
            if more and pages.count(True) == 1:
                _json(route, {}, 503)
                return
            rows = [{"id": f"chat{i}", "title": f"Chat {i}", "query": "Q", "mode": "Agent",
                     "timestamp": now - (i + 2) * 86400000} for i in (range(8, 24) if more else range(8))]
            _json(route, {"bookmarks": rows, "next_cursor": None if more else "next",
                          **({} if more else {"projects": [{"id": "p_aaaaaaaaaaaa", "name": "Projekt"}]})})

        page.route("**/bookmarks?*", bookmarks)
        assert page.evaluate("() => window.loadBookmarks()")
        expect(page.locator("#bookmarksLoadMore")).to_have_text("Load more")
        assert pages == [False]
        tap(page, "history")
        state(page, "history")
        retry = page.get_by_role("button", name="Try again", exact=True)
        expect(retry).to_be_visible()
        assert retry.bounding_box()["height"] >= 44
        assert pages == [False, True]
        retry.tap()
        expect(page.locator("#bookmarksLoadMore")).to_have_count(0)
        assert pages == [False, True, True]
        projects = page.locator("#sidebarProjects")
        expect(projects).to_be_visible()
        assert projects.bounding_box()["height"] >= 44
        # Both headings have passed the top. With sticky siblings the
        # earlier one remains painted over the next section.
        assert page.locator(".sidebar-content").evaluate("""el => {
          const week = el.querySelector('[data-group="week"]'), month = el.querySelector('[data-group="month"]');
          const top = el.getBoundingClientRect().top;
          el.scrollTop += month.getBoundingClientRect().top - top + 8;
          return week.getBoundingClientRect().bottom < top && month.getBoundingClientRect().top < top;
        }""")


def test_tabs_keep_the_draft_and_leave_a_settings_page_to_its_own_back_button(browser, phase4_server):
    with phone(browser, phase4_server, lang="de") as page:
        state(page, "chat")
        expect(page.locator("#toggleSidebarButton")).to_be_hidden()
        field = page.locator("#questionInput")
        field.fill("Vier Tage in Lissabon")
        field.blur()
        tap(page, "history")
        state(page, "history")
        assert page.evaluate("bar.at(-1)") == NAVIGATION["request"]["payload"]
        expect(page.locator("#nativeHistoryHeader h2")).to_be_focused()
        expect(page.locator("#nativeHistoryHeader #newRunButton")).to_be_visible()
        expect(page.locator(".native-history-empty")).to_be_visible()
        assert page.locator("#appSidebar").evaluate("el => el.offsetWidth === document.documentElement.clientWidth")
        tap(page, "profile")
        state(page, "profile")
        page.locator("#settingsTabDisplay").tap()
        state(page, "profile", False)
        tap(page, "chat")
        expect(page.locator("#settingsBackButton")).to_be_visible()
        page.locator("#settingsBackButton").tap()
        state(page, "profile")
        tap(page, "watches")
        state(page, "watches")
        expect(page.locator("#watchDashboard")).to_be_visible()
        expect(page.locator("#systemPromptModal")).to_be_hidden()
        expect(page.locator("#toggleSidebarButton")).to_have_attribute("aria-expanded", "false")
        tap(page, "chat")
        state(page, "chat")
        expect(page.locator("#watchDashboard")).to_be_hidden()
        expect(field).to_have_value("Vier Tage in Lissabon")
        picker = page.locator(".hero-greeting #composerModelPicker")
        expect(picker).to_be_visible()
        expect(picker.locator("img").first).to_be_visible()
        field.tap()
        keyboard(page, 330)
        expect_docked_editor(page, 330)
        expect(picker).to_be_visible()
        before = picker.bounding_box()
        field.fill("Vier Tage in Lissabon\nWas kann ich bei Regen unternehmen?")
        settle(page)
        assert picker.bounding_box() == before
        assert before["y"] + before["height"] < page.locator(".chat-input-container").bounding_box()["y"]


@pytest.mark.parametrize("width,height", [(320, 568), (393, 852)])
def test_reviewers_and_composer_share_the_picker_and_make_room_for_the_keyboard(browser, phase4_server, width, height):
    with phone(browser, phase4_server, width=width, height=height) as page:
        state(page, "chat")
        picker = page.locator(".hero-greeting #composerModelPicker")
        expect(picker).to_be_visible()
        expect(picker.locator("img").first).to_be_visible()
        assert picker.bounding_box()["height"] >= 44
        assert picker.bounding_box()["y"] + picker.bounding_box()["height"] <= page.locator("#composerStarters").bounding_box()["y"]
        dock = page.locator(".chat-input-container")
        assert dock.bounding_box()["y"] + dock.bounding_box()["height"] == height - MANIFEST["tabBarHeight"] - 8
        picker.tap()
        state(page, "chat", False)
        expect(page.locator("[data-sheet=in] [data-focus-key=reviewers-switch]")).to_be_visible()
        tap(page, "history")
        expect(page.locator("[data-sheet=in]")).to_be_visible()
        # A tap on the dim belongs to the old page while the sheet rises.
        page.evaluate("() => new Promise(resolve => setTimeout(resolve, App.motion.ms('sheet')))")
        page.locator(".sheet-scrim").tap(position={"x": 20, "y": 45})
        state(page, "chat")
        expect(picker).to_be_visible()
        field = page.locator("#questionInput")
        field.tap()
        keyboard(page, 300)
        state(page, "chat", False)
        expect_docked_editor(page, 300)
        if width == 320:
            expect(page.locator(".composer-models #composerModelPicker")).to_be_visible()
        else:
            expect(picker).to_be_visible()
            expect(picker.locator("img").first).to_be_visible()
            assert picker.bounding_box()["y"] + picker.bounding_box()["height"] < dock.bounding_box()["y"]
        done = page.get_by_role("button", name="Done, hide keyboard")
        expect(done).to_be_visible()
        expect(page.locator("#mobileNewRunButton")).to_be_hidden()
        done.tap()
        expect(field).not_to_be_focused()
        keyboard(page, 0)
        state(page, "chat")
        expect(done).to_be_hidden()
        expect(picker).to_be_visible()
        if width == 320:
            # Rotated, this phone still has the compact layout. Returning
            # the reviewers to the closed field would make them unreachable.
            page.set_viewport_size({"width": height, "height": width})
            settle(page)
            expect(picker).to_be_in_viewport(ratio=1)
            examples = page.locator("#composerStarters")
            assert picker.bounding_box()["y"] + picker.bounding_box()["height"] <= examples.bounding_box()["y"]
            buttons = examples.locator("button:visible")
            expect(buttons).to_have_count(3)
            assert buttons.evaluate_all("""items => items.every(button =>
                button.clientHeight >= 44 && button.clientWidth >= 44 && button.offsetTop === items[0].offsetTop)""")
        page.set_viewport_size({"width": 852, "height": 393})
        state(page, "chat", False)
        expect(page.locator("#toggleSidebarButton")).to_be_visible()
        expect(page.locator(".composer-models #composerModelPicker")).to_be_attached()
        page.set_viewport_size({"width": width, "height": height})
        state(page, "chat")
        expect(picker).to_be_visible()


def test_a_first_keystroke_does_not_finish_the_keyboard_motion_in_one_frame(browser, phase4_server):
    with phone(browser, phase4_server) as page:
        field = page.locator("#questionInput")
        box = page.locator(".chat-input-container")
        rest = box.bounding_box()["height"]
        # Stop just the height animation at a known position. A real key
        # arriving before the next frame must leave the caret on that line.
        midway = field.evaluate("""input => {
            const box = input.closest('.chat-input-container');
            input.focus();
            const focused = box.getBoundingClientRect().height;
            dispatchEvent(new CustomEvent("consens-native:keyboard",
                {detail:{height:328, duration:380, easing:"ease-out"}}));
            return new Promise(resolve => queueMicrotask(() => {
                for (const animation of box.getAnimations({subtree:true})) {
                    if (animation instanceof CSSAnimation || animation instanceof CSSTransition) continue;
                    animation.pause();
                    animation.currentTime = animation.effect.getTiming().duration * .2;
                }
                const resizing = box.getAnimations().find(a => a.effect.getKeyframes().some(k => k.height));
                resolve([focused, box.getBoundingClientRect().height, resizing?.effect.getTiming().duration]);
            }));
        }""")
        assert midway[0] == rest < midway[1]
        assert midway[2] == 380
        page.keyboard.type("Test")
        expect(field).to_be_focused()
        expect(field).to_have_value("Test")
        assert box.bounding_box()["height"] == midway[1]
        box.evaluate("""el => el.getAnimations({subtree:true}).forEach(a => {
            if (a.playState === 'paused') a.finish();
        })""")
        assert box.bounding_box()["height"] > midway[1]
        expect_docked_editor(page, 328)
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
        field.blur()
        # Native chrome slides in behind the departing keyboard.
        assert page.evaluate("""async () => {
            dispatchEvent(new CustomEvent("consens-native:keyboard",
                {detail:{height:0, duration:380, easing:"ease-out"}}));
            await Promise.resolve();
            return document.body.classList.contains('keyboard-moving') && bar.at(-1).visible;
        }""")


@pytest.mark.parametrize("reduced", [False, True])
def test_hardware_keyboard_can_type_without_a_software_keyboard_report(browser, phase4_server, reduced):
    with phone(browser, phase4_server) as page:
        page.emulate_media(reduced_motion="reduce" if reduced else "no-preference")
        field = page.locator("#questionInput")
        field.tap()
        page.keyboard.type("First words")
        expect(field).to_be_focused()
        expect(field).to_have_value("First words")
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
        expect(page.locator("#agentModelControls .model-picker-display")).to_be_visible()
        if reduced:
            assert page.locator(".chat-input-container").evaluate("el => !el.getAnimations().length")
        state(page, "chat")


def test_wrapping_a_question_never_hides_the_line_above_the_caret(browser, phase4_server):
    with phone(browser, phase4_server, width=402, height=874, lang="de") as page:
        field = page.locator("#questionInput")
        field.tap()
        keyboard(page, 330)
        state(page, "chat", False)
        # A draft that wraps even in the narrower system font. A single
        # line already at minimum height needs no measurement in the twin.
        question = "Was kann ich in zwei Tagen in Wien sehen und erleben?"
        twin = page.locator(".input-field-twin")
        for draft in (question, question + " Und in Prag?", question, "Wien?"):
            field.fill(draft)
            expect(twin).to_have_value(draft)
            settle(page)
            expect(twin).to_have_css("font-size", field.evaluate("e => getComputedStyle(e).fontSize"))
            assert field.evaluate("e => e.scrollHeight <= e.clientHeight && e.scrollTop === 0")
            if draft == question:
                assert field.evaluate("e => e.offsetHeight > parseFloat(getComputedStyle(e).minHeight)")
            expect(field).to_have_value(draft)
        expect_docked_editor(page, 330)


def test_a_starter_keeps_its_draft_and_leaves_room_when_the_keyboard_closes(browser, phase4_server):
    with phone(browser, phase4_server, width=375, height=667, lang="de") as page:
        page.locator("#composerStarters .composer-starter:visible").first.tap()
        field = page.locator("#questionInput")
        expect(field).to_be_focused()
        draft = field.input_value()
        assert draft
        keyboard(page, 300)
        state(page, "chat", False)
        page.locator("#nativeKeyboardDone").tap()
        keyboard(page, 0)
        state(page, "chat")
        expect(page.locator("#composerStarters")).to_be_hidden()
        heading = page.locator(".hero-greeting").first
        expect(heading).to_be_visible()
        assert heading.bounding_box()["y"] + heading.bounding_box()["height"] < field.bounding_box()["y"]
        expect(field).to_have_value(draft)
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
        field.fill("")
        field.blur()
        expect(page.locator("#composerStarters .composer-starter").first).to_be_visible()
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()


def test_picking_reviewers_from_the_start_does_not_open_an_editor(browser, phase4_server):
    with phone(browser, phase4_server, width=375, height=667, lang="de") as page:
        picker = page.locator(".hero-greeting #composerModelPicker")
        presets = page.locator("[data-sheet=in] .model-picker-preset-option[data-preset]")
        editor = page.locator(".chat-input-container")
        resting = editor.bounding_box()
        before = picker.inner_text()
        picker.tap()
        state(page, "chat", False)
        expect(presets.first).to_be_visible()
        assert page.evaluate("() => App.composer.isCollapsed()")
        assert editor.bounding_box() == resting
        options = presets.evaluate_all("""list => list.map(el => {
            const label = el.querySelector('.model-picker-preset-name');
            return { reads: label.scrollWidth <= label.clientWidth, height: el.clientHeight };
        })""")
        assert all(option["reads"] and option["height"] >= 44 for option in options)
        page.locator('[data-sheet=in] [data-preset][aria-disabled=false][aria-selected=false]').first.tap()
        state(page, "chat")
        expect(picker).to_be_visible()
        expect(picker).not_to_have_text(before)
        expect(page.locator("#questionInput")).not_to_be_focused()
        assert page.evaluate("() => App.composer.isCollapsed()")
        assert editor.bounding_box() == resting


def test_full_reviewer_list_fits_the_smallest_phone_even_in_dark_mode(browser, phase4_server):
    with phone(browser, phase4_server, width=320, height=568, lang="de") as page:
        page.emulate_media(reduced_motion="reduce")
        page.evaluate("document.body.classList.add('dark-mode')")
        picker = page.locator(".hero-greeting #composerModelPicker")
        picker.tap()
        sheet = page.locator(".model-picker-menu[data-sheet=in]")
        sheet.locator("[data-focus-key=custom]").tap()
        checks = sheet.get_by_role("checkbox", checked=True)
        limit = page.evaluate("App.runFamilyCap()")
        for count in range(checks.count(), limit):
            sheet.get_by_role("checkbox", checked=False, disabled=False).first.tap()
            expect(checks).to_have_count(count + 1)
        marks = picker.locator(".composer-model-icon img")
        expect(marks).to_have_count(limit)
        label = picker.locator("#composerModelLabel")
        assert label.evaluate("el => el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))")
        assert picker.bounding_box()["x"] + picker.bounding_box()["width"] <= 320
        sheet.locator("[data-focus-key=reviewers-switch]").tap()
        page.keyboard.press("Escape")
        state(page, "chat")
        expect(label).to_have_text("Prüfer aus")
        # Grayscale alone leaves black marks black on the dark surface.
        assert marks.evaluate_all("""marks => marks.every(m => {
            const style = getComputedStyle(m);
            return m.naturalWidth && style.filter.includes('invert(1)') && Number(style.opacity) >= .5;
        })""")


def test_reviewers_keep_the_same_rows_under_the_finger(browser, phase4_server):
    with phone(browser, phase4_server, lang="de") as page:
        page.locator(".hero-greeting #composerModelPicker").tap()
        sheet = page.locator(".model-picker-menu[data-sheet=in]")
        sheet.locator("[data-focus-key=custom]").tap()
        head = sheet.locator(".model-picker-custom-head")
        expect(head).to_be_visible()
        settle(page)
        rows = sheet.locator(".model-picker-row")
        expect(head.get_by_role("button", name="Zurück zu den Presets")).to_be_visible()
        assert sheet.evaluate("el => el.scrollHeight > el.clientHeight")
        assert rows.evaluate_all("""rows => rows.filter(row => {
            const r = row.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= innerHeight;
        }).length""") == 5
        assert rows.evaluate_all("""rows => rows.every(row => {
            const icon = row.querySelector('img');
            return icon?.naturalWidth && icon.clientWidth >= 18;
        })""")
        header = head.bounding_box()
        sheet.evaluate("el => el.scrollTop = 201")
        row = rows.nth(7)
        before = row.bounding_box()
        assert head.bounding_box() == header
        toggle = row.locator(".model-picker-row-toggle")
        included = toggle.get_attribute("aria-checked")
        toggle.tap()
        expect(toggle).not_to_have_attribute("aria-checked", included)
        assert row.bounding_box() == before
        row.locator(".model-picker-row-open").tap()
        expect(head).to_have_count(0)
        settle(page)
        sheet.locator(".model-picker-back-option").tap()
        expect(head).to_be_visible()
        settle(page)
        assert head.bounding_box() == header
        assert row.bounding_box() == before
        expect(row.locator(".model-picker-row-open")).to_be_focused()
        assert page.evaluate("() => App.composer.isCollapsed()")


@pytest.mark.parametrize("language", ["en", "de"])
def test_reminder_accompanies_the_providers_and_dismissal_keeps_the_question(browser, phase4_server, language):
    with phone(browser, phase4_server, width=375, height=667, lang=language) as page:
        page.route("**/user_status", lambda r: _json(r, {
            "tier": "free", "agent_access": True, "limit": 3, "ai_consent": False}))
        submitted = []

        def capture(route):
            submitted.append(route.request.url)
            route.abort()

        for path in ["agent", "prepare", "api/my/ai-consent"]:
            page.route("**/" + path, capture)
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => App.aiConsent.needed()")
        state(page, "chat")
        field = page.locator("#questionInput")
        field.fill("Berlin – Wien")
        page.locator("#sendButton").tap()
        sheet = page.locator('#firstRunDialog .first-run-content:not([data-sheet="ghost"])')
        state(page, "chat", False)
        sheet.locator(".first-run-next").tap()
        reminder = sheet.locator(".first-run-reminder")
        expect(reminder).to_be_visible()
        expect(reminder).to_contain_text("KI-Modelle" if language == "de" else "AI models")
        expect(sheet.locator('a[href="/privacy#providers"]')).to_be_visible()
        expect(sheet.locator(".confirm-accept")).to_be_in_viewport()
        sheet.locator(".first-run-providers summary").tap()
        expect(sheet.locator(".first-run-providers li").first).to_be_visible()
        sheet.locator(".close-button").tap()
        state(page, "chat")
        expect(field).to_have_value("Berlin – Wien")
        assert page.evaluate("App.aiConsent.needed()") and not submitted


@pytest.mark.parametrize("draft", ["", "What is the best way to get to Vienna?"])
def test_compare_stays_a_start_screen_until_the_question_is_sent(browser, phase4_server, draft):
    with phone(browser, phase4_server, width=375, height=667) as page:
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
        choose(page, "compare")
        expect(page.locator("#answerReaderPreviewIntro")).to_be_visible()
        settle(page)
        state(page, "chat")
        expect(page.locator("#toggleSidebarButton")).to_be_hidden()
        expect(page.locator("#mobileNewRunButton")).to_be_hidden()
        field = page.locator("#questionInput")
        editor = page.locator(".chat-input-container")
        box = editor.bounding_box()
        assert box["x"] == 16 and box["width"] == 375 - 32
        assert box["y"] + box["height"] == 667 - MANIFEST["tabBarHeight"] - 8
        field.tap()
        keyboard(page, 300)
        state(page, "chat", False)
        if draft:
            field.fill(draft)
            expect_docked_editor(page, 300)
        page.get_by_role("button", name="Done, hide keyboard").tap()
        keyboard(page, 0)
        state(page, "chat")
        tap(page, "profile")
        state(page, "profile")
        tap(page, "chat")
        state(page, "chat")
        expect(page.locator("#answerReaderPreviewIntro")).to_be_visible()
        expect(field).to_have_value(draft)
        choose(page, "agent")
        expect(page.locator(".hero-greeting #composerModelPicker")).to_be_visible()
        expect(field).to_have_value(draft)
        expect(field).not_to_be_focused()


def test_a_guest_sees_sign_in_and_the_modal_owns_the_screen(browser, phase4_server):
    with phone(browser, phase4_server, guest=True) as page:
        tap(page, "history")
        state(page, "history")
        expect(page.locator(".native-history-login")).to_be_visible()
        expect(page.locator(".native-history-empty")).to_be_hidden()
        page.locator("#drawerLoginButton").tap()
        state(page, "history", False)
        expect(page.locator("dialog[open]")).to_be_visible()
        tap(page, "watches")
        expect(page.locator("#watchDashboard")).to_be_hidden()


@pytest.mark.parametrize("width", [320, 390])
def test_profile_uses_its_tab_and_search_cancel_stays_in_profile(browser, phase4_server, width):
    with phone(browser, phase4_server, width=width, lang="de", native_chat=True) as page:
        tap(page, "profile")
        state(page, "profile")
        title = page.locator("#settingsTitle")
        expect(title).to_have_text("Profil")
        expect(page.locator("#closeSystemPromptModal")).to_be_hidden()
        search = page.locator("#settingsSearch")
        cancel = page.locator("#settingsSearchCancel")
        expect(search).to_have_attribute("placeholder", "Einstellungen durchsuchen")
        expect(cancel).to_be_hidden()
        for query in ["", "Prüfer"]:
            search.tap()
            keyboard(page, 290)
            state(page, "profile", False)
            if query:
                search.fill(query)
                expect(page.locator("#settingsHits")).to_be_visible()
            expect(cancel).to_have_accessible_name("Abbrechen")
            cancel.tap()
            keyboard(page, 0)
            state(page, "profile")
            expect(search).to_have_value("")
            expect(search).not_to_be_focused()
            expect(cancel).to_be_hidden()
            expect(page.locator("#settingsTabMemory")).to_be_visible()
        page.locator("#settingsTabMemory").tap()
        state(page, "profile", False)
        back = page.locator("#settingsBackButton")
        expect(back).to_have_accessible_name("Zurück zu Profil")
        expect(back.locator(".settings-back-label")).to_be_hidden()
        expect(page.locator("#settingsPageTitle")).to_have_text("Gedächtnis")
        box = back.bounding_box()
        assert box["height"] >= 44 and box["width"] == 44
        assert box["x"] + box["width"] + 8 <= page.locator("#settingsPageTitle").bounding_box()["x"]
        back.tap()
        state(page, "profile")
        tap(page, "chat")
        surface(page, "start")


def test_profile_shows_only_a_fresh_allowance_and_restores_web_settings(browser, phase4_server):
    with phone(browser, phase4_server, width=375) as page:
        tap(page, "profile")
        state(page, "profile")
        account = page.locator("#settingsAccountRow")
        quota = account.locator(".settings-account-quota")
        expect(account).to_be_visible()
        page.evaluate("App.tokenBudget.clear()")
        expect(quota).to_be_hidden()
        initial = account.bounding_box()["height"]
        page.evaluate("App.tokenBudget.apply({limit: 100, used: 38}, {authoritative: true})")
        expect(quota).to_have_text("Daily allowance · 62% left")
        expect(quota).to_be_visible()
        assert account.bounding_box()["height"] == initial
        assert quota.bounding_box()["x"] + quota.bounding_box()["width"] <= account.locator(".settings-account-plan").bounding_box()["x"]
        page.evaluate("App.tokenBudget.markStale()")
        expect(quota).to_be_hidden()
        page.evaluate("App.tokenBudget.apply({limit: 100, used: 100}, {authoritative: true})")
        expect(quota).to_have_text("Daily allowance · 0% left")
        page.set_viewport_size({"width": 844, "height": 390})
        expect(page.locator("#settingsTitle")).to_have_text("Settings")
        expect(page.locator("#settingsSearch")).to_have_attribute("placeholder", "Search")
        expect(page.locator("#closeSystemPromptModal")).to_be_visible()
        page.set_viewport_size({"width": 375, "height": 812})
        expect(page.locator("#settingsTitle")).to_have_text("Profile")
        expect(quota).to_be_visible()


def test_unsupported_host_keeps_the_web_controls(browser, phase4_server):
    with phone(browser, phase4_server, refusal=True) as page:
        expect(page.locator("#toggleSidebarButton")).to_be_visible()
        page.locator("#toggleSidebarButton").tap()
        expect(page.locator("#mobileSidebarViews")).to_be_visible()
        expect(page.locator("#editSystemPromptBtn")).to_be_visible()
        expect(page.locator("#nativeHistoryHeader")).to_be_hidden()
        page.locator("#editSystemPromptBtn").tap()
        expect(page.locator("#settingsTitle")).to_have_text("Settings")
        expect(page.locator("#closeSystemPromptModal")).to_be_visible()
        page.locator("#settingsSearch").tap()
        expect(page.locator("#settingsSearchCancel")).to_be_hidden()


@pytest.mark.parametrize("target", ["profile", "watches"])
def test_history_stays_in_front_until_the_next_tab_is_ready(browser, phase4_server, target):
    with phone(browser, phase4_server, native_chat=True) as page:
        tap(page, "history")
        surface(page, "covered")
        page.wait_for_function("""() => {
            const list = document.getElementById('appSidebar');
            return !list.inert && Math.abs(list.getBoundingClientRect().left) < .1;
        }""")
        page.evaluate("""() => {
            const later = App.later;
            const wait = new Promise(resolve => window.loaded = resolve);
            App.later = {...later, before: async button => {
                const ready = later.before(button);
                await wait;
                return ready ?? true;
            }};
            window.fromHistory = snapshots.length;
        }""")
        tap(page, target)
        state(page, target)
        drawer = page.locator("#appSidebar")
        assert drawer.evaluate("""async list => {
            for (let frame = 0; frame < 4; frame++) {
                await new Promise(requestAnimationFrame);
                if (!list.classList.contains("active") || Math.abs(list.getBoundingClientRect().left) > .1) return false;
            }
            return snapshots.slice(fromHistory).every(item => item.surface === "covered");
        }""")
        page.evaluate("loaded()")
        expect(page.locator("#systemPromptModal" if target == "profile" else "#watchDashboard")).to_be_visible()
        expect(page.locator("#toggleSidebarButton")).to_have_attribute("aria-expanded", "false")


def test_history_covers_the_chat_for_the_entire_profile_fade(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        tap(page, "profile")
        profile = page.locator("#systemPromptModal")
        expect(profile).to_have_css("opacity", "1")
        # Examine the start in the very same task, even on a busy machine.
        left = page.evaluate("""event => {
            dispatchEvent(new CustomEvent(event, {detail: {tab: "history"}}));
            const list = document.getElementById("appSidebar");
            return list.getBoundingClientRect().left;
        }""", NAVIGATION["event"])
        state(page, "history")
        assert abs(left) < .1
        expect(profile).to_be_hidden()


def test_native_tabs_return_to_chat_without_a_sheet_or_scrim(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        assert command(page, "edit", text="Berlin", start=6, end=6)
        tap(page, "profile")
        surface(page, "covered")
        profile = page.locator("#systemPromptModal")
        expect(profile).to_have_css("opacity", "1")
        expect(profile).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        tap(page, "chat")
        surface(page, "start")
        expect(profile).to_be_hidden()
        expect(profile.locator(".settings-modal-content")).to_have_css("translate", "none")
        tap(page, "history")
        surface(page, "covered")
        assert page.evaluate("getComputedStyle(document.body, '::after').backgroundColor") == "rgba(0, 0, 0, 0)"
        tap(page, "chat")
        surface(page, "start")
        expect(page.locator("#questionInput")).to_have_value("Berlin")


REACH = """() => {
    const list = document.getElementById("appSidebar"), page = document.querySelector(".container");
    return {open: list.classList.contains("active"), list: !list.inert, page: !page.inert,
            hidden: list.getAttribute("aria-hidden"), focus: list.contains(document.activeElement),
            touch: getComputedStyle(document.body).touchAction};
}"""


def test_the_slide_starts_before_history_takes_the_page_over(browser, phase4_server):
    """`inert` and focus style the whole chat and list: they follow the first
    frame, and the last tap decides who can be reached."""
    in_front = {"open": True, "list": True, "page": False, "hidden": None, "focus": True}
    behind = {"open": False, "list": False, "page": True, "hidden": "true", "focus": False}

    def reach(page):
        now = page.evaluate(REACH)
        now.pop("touch")
        return now

    def settled(page, open):
        page.wait_for_function("open => document.getElementById('appSidebar').inert === !open", arg=open)
        page.evaluate("() => new Promise(done => setTimeout(done, 150))")
        return reach(page)

    with phone(browser, phase4_server, native_chat=True) as page:
        touch = page.evaluate(REACH)["touch"]
        at_once = page.evaluate("""([event, reach]) => {
            dispatchEvent(new CustomEvent(event, {detail: {tab: "history"}}));
            return eval(reach)();
        }""", [NAVIGATION["event"], REACH])
        assert at_once["open"] and not at_once["list"] and at_once["page"]
        assert at_once["touch"] == touch
        assert settled(page, True) == in_front
        tap(page, "chat")
        assert settled(page, False) == behind
        tap(page, "history", "chat")
        assert settled(page, False) == behind
        tap(page, "history", "chat", "history")
        assert settled(page, True) == in_front
        # "New chat" goes on with the field behind it in the same tap.
        assert page.evaluate("""reach => {
            document.getElementById("newRunButton").click();
            return eval(reach)();
        }""", REACH)["page"]
        assert settled(page, False) == behind


def test_native_tab_slide_does_not_repeat_the_selection_haptic(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.evaluate("""event => {
            window.ticks = [];
            App.haptic = kind => ticks.push(kind);
            dispatchEvent(new CustomEvent(event, {detail: {tab: "history", previewed: true}}));
        }""", NAVIGATION["event"])
        state(page, "history")
        assert page.evaluate("ticks") == []
        tap(page, "chat")
        state(page, "chat")
        assert page.evaluate("ticks") == ["selection"]


def test_native_editor_respects_sheets_tab_switches_and_width_changes(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        field = page.locator("#questionInput")
        expect(field).to_be_hidden()
        expect(page.locator("#attachTrigger")).to_be_hidden()
        page.wait_for_function("() => snapshots.at(-1).model && snapshots.at(-1).editable")
        assert page.evaluate("localStorage.getItem('demoChipDismissed')") is None
        assert command(page, "edit", text="Hello 🌍", start=5, end=5)
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        assert page.evaluate("localStorage.getItem('demoChipDismissed')") == "1"
        assert command(page, "height", height=83.2)
        expect(page.locator(".chat-input-container")).to_have_css("padding-bottom", "84px")
        assert command(page, "options")
        surface(page, "covered")
        assert not command(page, "send", text="lost")
        expect(field).to_have_value("Hello 🌍")
        page.keyboard.press("Escape")
        surface(page, "start")
        assert command(page, "model")
        surface(page, "covered")
        expect(page.locator("[data-sheet=in]").first).to_be_visible()
        page.keyboard.press("Escape")
        surface(page, "start")
        tap(page, "history")
        surface(page, "covered")
        tap(page, "chat")
        surface(page, "start")
        page.set_viewport_size({"width": 844, "height": 390})
        surface(page, "web")
        expect(field).to_be_visible()
        expect(field).to_have_value("Hello 🌍")
        field.fill("Landscape")
        field.blur()
        page.set_viewport_size({"width": 390, "height": 844})
        surface(page, "start")
        expect(field).to_be_hidden()
        assert page.evaluate("snapshots.at(-1).text") == "Landscape"


def test_native_login_keeps_the_dialog_in_front(browser, phase4_server):
    with phone(browser, phase4_server, guest=True, native_chat=True) as page:
        page.wait_for_function("() => snapshots.at(-1).guest")
        assert command(page, "login")
        surface(page, "covered")
        expect(page.locator("dialog[open]")).to_be_visible()
        assert not command(page, "new")


def test_native_demo_hands_the_field_to_login_and_returns_it_on_new_chat(browser, phase4_server):
    with phone(browser, phase4_server, guest=True, native_chat=True) as page:
        page.wait_for_function("() => snapshots.at(-1).submit === 'demo'")
        assert command(page, "demo")
        page.wait_for_function("() => snapshots.at(-1).demoPreview === true")
        assert not command(page, "edit", text="late")
        assert not command(page, "send", text="late")
        skip = page.locator("#demoAnswerButton")
        expect(skip).to_be_visible(timeout=10000)
        surface(page, "header")
        expect(page.locator(".chat-input-container")).to_be_hidden()
        skip.tap()
        expect(skip).to_be_hidden()
        expect(page.locator(".demo-finding")).to_be_visible()
        page.locator(".agent-corrections-apply").tap()
        expect(page.locator("#agentAnswerBody .cx-claim.is-audit")).to_have_count(2)
        expect(page.locator(".demo-outcome")).to_have_text("Renting leads by €745")
        expect(page.locator(".agent-answer-documents .agent-file-open")).to_contain_text("buy-vs-rent.xlsx")
        assert page.evaluate("""() => {
            const s = snapshots.at(-1);
            return s.guest && s.demoPreview && s.newChat && !s.editable && !s.dictate && !s.attach && s.submit === 'disabled';
        }""")
        assert not command(page, "edit", text="late")
        assert not command(page, "send", text="late")
        prompt = page.locator("#postDemoLoginButton")
        expect(prompt).to_be_visible()
        expect(page.locator(".chat-input-container")).to_be_hidden()
        prompt.tap()
        surface(page, "covered")
        expect(page.locator("#authTabRegister")).to_have_attribute("aria-selected", "true")
        page.locator("#closeLoginModal").tap()
        surface(page, "header")
        expect(prompt).to_be_visible()
        assert command(page, "new")
        surface(page, "start")
        expect(prompt).to_be_hidden()
        assert command(page, "edit", text="My own question")
        expect(page.locator("#questionInput")).to_have_value("My own question")


def test_native_submission_review_and_quoted_follow_up(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        events = finished_events()
        final = events[-1][1]
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": final["chat_id"], "execution_mode": "agent"}}))
        page.route("**/agent/chats/*/turns/*/agents", lambda r: _json(r, {
            "agents": reviewer_sessions(), "status": "succeeded"}))
        submitted = []

        def answer(route):
            submitted.append(route.request.post_data_json)
            route.fulfill(content_type="text/event-stream",
                          body="".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events))

        page.route("**/agent", answer)
        page.wait_for_function("() => snapshots.at(-1).model && snapshots.at(-1).editable")
        question = final["turn"]["question"]
        assert command(page, "edit", text=question[:-1])
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        sent = page.evaluate("snapshots.at(-1).revision")
        assert command(page, "send", text=question)
        surface(page, "thread")
        expect(page.locator("#agentAnswerBody")).to_contain_text("The arena floor")
        assert len(submitted) == 1 and question in submitted[0].values()
        assert not command(page, "edit", text="late edit", revision=sent)
        expect(page.locator("#questionInput")).to_have_value("")
        expect(page.locator("#mobileNewRunButton")).to_be_hidden()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        summary = page.locator("#agentAnswerActivity .agent-activity > summary")
        # What the check left open takes the icons' place; the opened activity leads to the panel.
        expect(summary.locator(".is-open")).to_have_text("4 notes open")
        expect(summary.locator(".agent-model-stack")).to_be_hidden()
        summary.tap()
        link = page.locator("#agentAnswerActivity .agent-activity-link")
        expect(link).to_be_visible()
        page.wait_for_timeout(400)
        assert link.bounding_box()["height"] >= 44
        link.tap()
        surface(page, "covered")
        page.locator("#agentSidebar .agent-sidebar-close").tap()
        surface(page, "thread")
        summary.tap()
        expect(link).to_be_hidden()
        more = page.locator("#agentAnswer .agent-more-pill")
        expect(more).to_be_visible()
        expect(page.locator("#agentAnswer .agent-evidence-link:visible")).to_have_count(1)
        expect(page.locator("#agentAnswer .consensus-share-pill:not(.agent-more-pill):visible")).to_have_count(0)
        assert min(more.bounding_box()[dim] for dim in ("width", "height")) >= 44
        sources = page.locator("#agentAnswer").get_by_role("button", name="1 source", exact=True)
        expect(sources.locator(".consensus-tab-label")).to_be_visible()
        expect(sources.locator(".consensus-tab-count")).to_be_hidden()
        expect(sources.locator(".answer-source-sites > span")).to_have_count(1)
        assert sources.bounding_box()["height"] >= 44
        assert more.bounding_box()["x"] + more.bounding_box()["width"] <= sources.bounding_box()["x"]
        more.tap()
        surface(page, "covered")
        menu = page.get_by_role("menu", name="More actions")
        expect(menu).to_be_visible()
        expect(menu.get_by_role("menuitem")).to_have_text([
            "Copy answer", "Read aloud", "Share publicly", "Notes 4", "Start Watch", "Continue in a new chat",
            "Ask on the side",
        ])
        menu.get_by_role("menuitem", name="4 notes").tap()
        expect(page.locator("#claimPopover .cx-sheet-title")).to_have_text("Notes")
        page.keyboard.press("Escape")
        surface(page, "thread")
        expect(more).to_be_focused()
        sources.locator(".answer-source-sites").tap()
        surface(page, "covered")
        expect(page.locator("#sourceSheet a.source-sheet-link")).to_have_count(1)
        page.keyboard.press("Escape")
        surface(page, "thread")
        expect(sources).to_be_focused()
        assert command(page, "edit", text="Can you explain?")
        focus = page.evaluate("snapshots.at(-1).focus")
        page.locator("#agentAnswerBody .cx-claim.is-major").first.tap()
        surface(page, "covered")
        page.locator("#claimPopover").get_by_role("button", name="Ask about this").tap()
        surface(page, "thread")
        page.wait_for_function("before => snapshots.at(-1).focus > before", arg=focus)
        expect(page.locator("#composerQuoteText")).to_contain_text("18 euros")
        expect(page.locator("#questionInput")).to_have_value("Can you explain?")
        assert command(page, "history")
        surface(page, "covered")
        tap(page, "chat")
        surface(page, "thread")
        expect(page.locator("#questionInput")).to_have_value("Can you explain?")


def test_native_review_keeps_the_paragraph_in_place_on_update_and_undo(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, lang="de", width=320) as page:
        events = feedback_events("checking", "done", final=True)
        final = events[-1][1]
        question = final["turn"]["question"]
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": final["chat_id"], "execution_mode": "agent"}}))
        page.route("**/agent/chats/*/turns/*/agents", lambda r: _json(r, {
            "agents": reviewer_sessions(), "status": "succeeded"}))
        page.evaluate(STAND_FIRST, {"events": events, "at": stand_first_at(events), "keepOpen": False})
        page.wait_for_function("() => snapshots.at(-1).model && snapshots.at(-1).editable")
        assert command(page, "edit", text=question)
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        assert command(page, "send", text=question)
        surface(page, "thread")
        body = page.locator("#agentAnswerBody")
        bar = page.locator("#agentAnswer .agent-corrections")
        update = bar.get_by_role("button", name="Korrektur übernehmen")
        expect(update).to_be_visible()
        expect(body).to_contain_text("18 euros")
        body.evaluate("""el => {
            window.__positions = [];
            const sample = () => {
                const paragraph = el.querySelector('p');
                __positions.push(paragraph?.getBoundingClientRect().top ?? -1);
                if (__positions.length < 120) requestAnimationFrame(sample);
            };
            sample();
        }""")
        update.tap()
        expect(body).to_contain_text("24 euros")
        bar.get_by_role("button", name="Korrektur rückgängig machen").tap()
        expect(body).to_contain_text("18 euros")
        page.wait_for_function("() => __positions.length >= 20")
        tops = page.evaluate("window.__positions")
        assert min(tops) > 0 and max(tops) - min(tops) <= 1, tops
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")


def test_native_activity_keeps_the_update_above_the_step_and_review_in_one_line(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, width=320, lang="de") as page:
        final = finished_events()[-1][1]
        final["turn"].update(consensus=PLAIN_ANSWER, agent_review=unreviewed("off"), agent_activity=PLAIN_ACTIVITY)
        page.route("**/agent/chats/*/turns/*/agents", lambda r: _json(r, {
            "agents": reviewer_sessions()[:1], "status": "succeeded"}))
        page.evaluate("""({chat_id, turn}) => {
            App.runRegistry.showSavedView({type:'bookmark'}, {
              chatId:chat_id, turnId:turn.id, executionMode:'agent', question:turn.question,
              consensus:turn.consensus, currentTurn:turn
            });
            window.exitHeroMode();
            App.setThreadQuestion(turn.question);
        }""", final)
        surface(page, "thread")
        host = page.locator("#agentAnswerActivity")
        row = page.locator("#agentAnswer .agent-review")
        expect(row.locator('.agent-review-status[data-state="off"]')).to_have_count(1)
        expect(row.locator(".agent-review-status")).to_be_hidden()
        expect(row.locator(".agent-copy-pill")).to_be_visible()
        expect(row.locator(".agent-share-pill")).to_be_visible()
        expect(row.locator(".agent-more-pill")).to_be_visible()
        stack = host.locator("summary .agent-model-stack")
        expect(stack.locator(".agent-inline-model")).to_be_visible()
        assert min(stack.bounding_box()[dim] for dim in ("width", "height")) >= 44
        assert abs(stack.locator(".agent-inline-model").bounding_box()["x"] -
                   page.locator("#agentAnswerBody").bounding_box()["x"]) < 1
        _snapshot(page, "native-actions-off")
        host.locator("summary").first.tap()
        expect(host.locator(".agent-activity-check")).to_contain_text("Nicht geprüft")
        host.locator("summary").first.tap()
        expect(host.locator(".agent-activity")).not_to_have_attribute("open", "")
        page.evaluate("""() => {
          const host = document.querySelector('#agentAnswerActivity');
          const events = [
            {kind:'progress', id:'completion:0/note', text:'Ich prüfe die Zahl.'},
            {kind:'tool', id:'tool', name:'web_search', status:'running', queries:['Umsatz 2024']}];
          App.agentActivity.render(host, {events, running:true, status:'running', elapsedMs:7200});
        }""")
        update = host.locator(".agent-progress-update")
        expect(update).to_have_count(0)
        host.evaluate("""host => App.agentActivity.render(host, {
          events:[{kind:'progress', id:'completion:0/note', text:'Ich vergleiche die Zahlen mit dem Vorjahr.'},
                  {kind:'tool', id:'research', name:'web_search', status:'running',
                   queries:['Umsatz 2024','Umsatz 2023','Bilanzierungsregeln']}],
          running:true, status:'running', elapsedMs:480
        })""")
        expect(update).to_have_text("Ich vergleiche die Zahlen mit dem Vorjahr.")
        step = host.locator(".agent-current-status")
        expect(step).to_be_visible()
        assert update.bounding_box()["y"] + update.bounding_box()["height"] <= step.bounding_box()["y"]
        # A long press on it or in the empty page marked the nearest block grey.
        for quiet in (step, page.locator("#agentAnswer"), page.locator("#appMain")):
            expect(quiet).to_have_css("user-select", "none")
        expect(page.locator("#agentAnswerBody")).to_have_css("user-select", "text")
        expect(update).to_have_css("user-select", "text")
        assert host.locator(".agent-progress").evaluate("""el =>
          getComputedStyle(el).overflow === 'visible' && !el.getAnimations().some(animation =>
            animation.effect.getKeyframes().some(frame => 'height' in frame))""")
        _snapshot(page, "native-progress")
        # How many reviewers are through is said by the review alone (agent-review.js
        # `liveProgress`); the head speaks up once the agent has their notes.
        for review, words, progress in [
                (early_review(), "Antwort in 14 Sek.", "1 von 2 Prüfungen fertig"),
                (feedback_review("checking"), "Antwort in 14 Sek. · Prüft 2 Anmerkungen…", "Prüft 2 Anmerkungen…")]:
            host.evaluate("""(host, review) => App.agentActivity.render(host, {
              events:[], running:true, elapsedMs:14300, review, refines:true, answerText:review.versions[0].text
            })""", review)
            expect(update).to_have_count(0)
            title = host.locator(".agent-activity-title")
            expect(title).to_have_text(words)
            assert page.evaluate("review => App.agentReview.liveProgress(review)", review) == progress
            title.evaluate("el => Promise.allSettled(el.getAnimations().map(animation => animation.finished))")
            assert title.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            _snapshot(page, f"native-review-{review['status']}")


def test_native_actions_copy_the_selected_history_turn_without_an_evidence_row(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, lang="de") as page:
        final = finished_events()[-1][1]
        page.evaluate("""({chat_id, turn}) => {
            window.copies = [];
            Object.defineProperty(navigator, "clipboard", {value: {write: items => copies.push(...items)}});
            App.runRegistry.showSavedView({type:'bookmark'}, {
              chatId:chat_id, turnId:turn.id, executionMode:'agent', question:turn.question,
              consensus:turn.consensus, currentTurn:turn
            });
            window.exitHeroMode();
            App.setThreadQuestion(turn.question);
            App.followup.renderStoredTurns([{
              id:'e'.repeat(32), turn_id:'e'.repeat(32), chat_id, execution_mode:'agent',
              status:'completed', question:'Was war die erste Frage?', consensus:'Die erste Antwort.'
            }]);
        }""", final)
        surface(page, "thread")
        more = page.locator("#threadHistory .agent-watch-pill-row .agent-more-pill")
        expect(more).to_have_accessible_name("Weitere Aktionen")
        more.tap()
        surface(page, "covered")
        menu = page.get_by_role("menu", name="Weitere Aktionen")
        expect(menu.get_by_role("menuitem", name="Quellen")).to_have_count(0)
        menu.get_by_role("menuitem", name="Antwort kopieren").tap()
        surface(page, "thread")
        expect(page.locator("#threadHistory .agent-copy-pill.is-copied")).to_have_count(1)
        assert page.evaluate("async () => (await copies[0].getType('text/plain')).text()") == "Die erste Antwort."
        expect(page.locator("#agentAnswer .agent-copy-pill.is-copied")).to_have_count(0)
        expect(page.locator("#agentAnswer .agent-more-pill")).to_be_visible()


def test_native_source_stack_keeps_distinct_pages_and_works_without_favicons(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, lang="de", width=320) as page:
        page.route("**/api/topics/favicon?*", lambda r: r.fulfill(status=404))
        final = finished_events()[-1][1]
        links = ["https://example.org/a", "https://www.example.org/b", "https://example.net/",
                 "https://example.com/", "https://another.example.org/"]
        final["turn"].update(consensus="Fünf Belege.", agent_review=None, agent_activity=[],
                             sources=[{"url": url, "title": f"Link {i}"} for i, url in enumerate(links)])
        page.evaluate("""({chat_id, turn}) => {
            App.runRegistry.showSavedView({type:'bookmark'}, {
              chatId:chat_id, turnId:turn.id, executionMode:'agent', question:turn.question,
              consensus:turn.consensus, currentTurn:turn
            });
            window.exitHeroMode();
            App.setThreadQuestion(turn.question);
        }""", final)
        surface(page, "thread")
        sources = page.locator("#agentAnswer").get_by_role("button", name="5 Quellen")
        expect(sources.locator(".consensus-tab-label")).to_have_text("Quellen")
        expect(sources.locator(".answer-source-sites .src-ref-glyph")).to_have_count(3)
        more = page.locator("#agentAnswer .agent-more-pill")
        assert sources.bounding_box()["y"] == more.bounding_box()["y"]
        sources.tap()
        surface(page, "covered")
        sheet = page.locator("#sourceSheet")
        expect(sheet.locator("a.source-sheet-link")).to_have_count(len(links))
        assert sheet.locator("a.source-sheet-link").evaluate_all("els => els.map(el => el.href)") == links
        page.keyboard.press("Escape")
        surface(page, "thread")
        expect(sources).to_be_focused()


def test_last_tap_wins_even_during_a_view_transition(browser, phase4_server):
    with phone(browser, phase4_server) as page:
        tap(page, "watches", "chat", "watches")
        state(page, "watches")
        expect(page.locator("#watchDashTitle")).to_be_visible()
        expect(page.locator(".aw-hero-compose .wc-task")).to_be_visible()
        expect(page).to_have_url(phase4_server + "/app/watches")
        tap(page, "history", "chat")
        state(page, "chat")
        expect(page.locator("#watchDashboard")).to_be_hidden()
        expect(page).to_have_url(phase4_server + "/app")


def test_search_can_be_cancelled_and_watch_draft_survives_tab_change(browser, phase4_server):
    with phone(browser, phase4_server, lang="de") as page:
        tap(page, "history")
        search = page.locator("#chatSearch")
        search.tap()
        keyboard(page, 330)
        state(page, "history", False)
        search.fill("Lissabon")
        expect(page.locator("#nativeHistoryHeader")).to_be_hidden()
        tap(page, "profile")
        expect(search).to_be_focused()
        page.locator("#chatSearchCancel").tap()
        keyboard(page, 0)
        state(page, "history")
        expect(search).to_have_value("")
        expect(page.locator("#nativeHistoryHeader")).to_be_visible()
        tap(page, "watches")
        page.locator(".aw-starter[data-starter=price]").tap()
        task = page.locator(".aw-hero-compose .wc-task")
        expect(task).to_be_focused()
        expect(task).to_have_value("Melde mir Preissenkungen für ")
        keyboard(page, 330)
        state(page, "watches", False)
        page.keyboard.type("die Zugfahrt nach Wien")
        page.get_by_role("button", name="Fertig, Tastatur ausblenden").tap()
        expect(task).not_to_be_focused()
        keyboard(page, 0)
        state(page, "watches")
        tap(page, "chat")
        expect(page.locator("#watchDashboard")).to_be_hidden()
        tap(page, "watches")
        expect(task).to_be_visible()
        expect(task).to_have_value("Melde mir Preissenkungen für die Zugfahrt nach Wien")


@pytest.mark.parametrize("width,height,top,bottom,guest", [
    (320, 568, 20, 0, False), (375, 667, 20, 0, False), (390, 844, 47, 34, True)])
def test_watch_field_leaves_room_for_the_last_line_and_tab_bar(browser, phase4_server, width, height, top, bottom, guest):
    with phone(browser, phase4_server, lang="de", width=width, height=height, guest=guest) as page:
        page.context.new_cdp_session(page).send("Emulation.setSafeAreaInsetsOverride", {
            "insets": {"top": top, "bottom": bottom, "left": 0, "right": 0}})
        page.emulate_media(reduced_motion="reduce")
        tap(page, "watches")
        state(page, "watches")
        note = page.locator(".aw-hero-note")
        expect(note).to_be_visible()
        task = page.locator(".aw-hero-compose")
        expect(task.locator(".wc-task")).to_be_visible()
        assert note.bounding_box()["y"] + note.bounding_box()["height"] <= task.bounding_box()["y"]
        # Same gap to the tab bar as the native chat field (ChatComposer.swift).
        gap = height - bottom - MANIFEST["tabBarHeight"] - task.bounding_box()["y"] - task.bounding_box()["height"]
        assert gap == pytest.approx(8, abs=1) if height > 600 else gap >= 0
        examples = page.locator(".aw-starter")
        expect(examples).to_have_count(4)
        assert examples.evaluate_all("""list => list.every(el => el.clientHeight >= 44
          && el.scrollWidth <= el.clientWidth + 1
          && getComputedStyle(el, '::before').content === 'none'
          && getComputedStyle(el, '::after').content !== 'none'
          && !el.querySelector('.aw-starter-icon').getClientRects().length)""")
        if guest:
            page.locator(".aw-hero-login").tap()
            state(page, "watches", False)
            expect(page.locator("dialog[open]")).to_be_visible()


def test_watch_examples_keep_the_goal_until_replacement_is_confirmed(browser, phase4_server):
    with phone(browser, phase4_server, lang="de", width=375, height=667) as page:
        page.emulate_media(reduced_motion="reduce")
        tap(page, "watches")
        page.locator(".aw-starter[data-starter=price]").tap()
        task = page.locator(".aw-hero-compose .wc-task")
        text = "Melde mir Preissenkungen für die Zugfahrt nach Wien"
        task.fill(text)
        page.locator(".wc-goal-add").tap()
        goal = page.locator(".wc-goal-input")
        expect(goal).to_be_focused()
        expect(goal).to_have_attribute("placeholder", "Der Preis sinkt unter 50 €")
        condition = "Die Direktfahrt kostet weniger als 50 € und es sind Plätze für zwei Personen frei."
        goal.fill(condition)
        assert goal.bounding_box()["height"] > 40
        goal.press("Enter")
        expect(goal).not_to_be_focused()
        expect(goal).to_have_value(condition)
        release = page.locator(".aw-starter[data-starter=release]")
        release.tap()
        dialog = page.locator("#appConfirmDialog")
        dialog.locator(".confirm-cancel").tap()
        expect(task).to_have_value(text)
        expect(goal).to_have_value(condition)
        release.tap()
        dialog.locator(".confirm-accept").tap()
        expect(task).to_be_focused()
        expect(goal).to_be_hidden()
        expect(goal).to_have_value("")
        expect(page.locator(".wc-send")).to_be_disabled()
        when = page.locator(".wc-when")
        when.tap()
        days = page.locator(".wc-day")
        expect(days).to_have_text(["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"])
        page.locator(".wc-day[data-weekday=thursday]").tap()
        expect(when).to_have_accessible_name("Jeden Donnerstag um 08:00")
        expect(when).to_have_text("Do · 08:00")


@pytest.mark.parametrize("width,height,keyboard_height", [(375, 667, 315), (390, 844, 330)])
def test_watch_detail_keeps_the_editor_above_the_keyboard_and_retries(browser, phase4_server, width, height, keyboard_height):
    with phone(browser, phase4_server, lang="de", width=width, height=height) as page:
        page.emulate_media(reduced_motion="reduce")
        watch = _watch("run", "Wann öffnet die Anmeldung für den Stadtlauf in Hamburg?")
        data = {"watches": [watch, _watch("paused", "Podcast", status="paused")], "calls": []}
        _watch_routes(page, data)
        patches = []

        def patch(route):
            patches.append(route.request.post_data_json)
            if len(patches) == 1:
                return _json(route, {}, status=503)
            watch.update(patches[-1])
            return _json(route, {"watch": watch})

        page.route("**/agent/watches/run", patch)
        tap(page, "watches")
        # Its group says that it is paused.
        expect(page.locator(".aw-row.is-paused")).to_have_text("Podcast")
        page.locator(".aw-row[data-watch-id=run] .aw-open").tap()
        panel = page.locator("dialog.wd-detail")
        back = panel.get_by_role("button", name="Zurück zu Geplant")
        expect(back).to_be_visible()
        goal = panel.locator(".wd-setting[data-key=goal]")
        # Hit the words, well away from the chevron.
        goal.tap(position={"x": 60, "y": 23})
        field = panel.locator("#wdGoalInput")
        expect(field).to_be_focused()
        keyboard(page, keyboard_height)
        expect(panel.locator(".wd-detail-actions")).to_be_hidden()
        expect(back).to_be_hidden()
        value = "Sobald ich mich für den Stadtlauf anmelden kann."
        field.fill(value)
        save = panel.get_by_role("button", name="Speichern")
        for item in (field, save):
            expect(item).to_be_in_viewport(ratio=1)
            box = item.bounding_box()
            assert box["y"] + box["height"] <= height - keyboard_height
        field.press("Enter")
        expect(field).not_to_be_focused()
        keyboard(page, 0)
        assert patches == []
        save.tap()
        expect(panel.locator(".toast-text")).to_be_visible()
        expect(field).to_have_value(value)
        save.tap()
        expect(goal.locator(".wd-setting-value")).to_have_text(value)
        expect(goal.locator(".wd-pill")).to_be_focused()
        assert patches == [{"goal": value}, {"goal": value}]
        panel.locator(".wd-setting[data-key=schedule]").tap(position={"x": 55, "y": 24})
        panel.locator(".wc-segment[data-interval=weekly]").tap()
        panel.locator(".wc-day[data-weekday=thursday]").tap()
        save.tap()
        expect(panel.locator(".wd-setting[data-key=schedule] .wd-setting-value")).to_have_text("Jeden Donnerstag um 08:00")
        expect(back).to_be_visible()
        back.tap()
        state(page, "watches")
        expect(panel).to_be_hidden()


def load_review(page, final=None):
    final = final or finished_events()[-1][1]
    page.route("**/agent/chats/*/turns/*/agents", lambda r: _json(r, {"agents": [], "status": "succeeded"}))
    page.evaluate("""({chat_id, turn}) => {
        App.runRegistry.showSavedView({type:'bookmark'}, {
          chatId:chat_id, turnId:turn.id, executionMode:'agent', question:turn.question,
          consensus:turn.consensus, currentTurn:turn
        });
        window.exitHeroMode();
        App.setThreadQuestion(turn.question);
    }""", final)
    state(page, "chat", False)
    expect(page.locator("#agentAnswerBody")).to_be_visible()


def open_review(page, final=None):
    load_review(page, final)
    expect(page.locator("#toggleSidebarButton")).to_be_visible()


@pytest.mark.parametrize("only_corrections", [False, True])
def test_what_changed_in_the_answer_is_in_notes_without_marking_it_wrong_again(browser, phase4_server, only_corrections):
    final = feedback_events("done", final=True)[-1][1]
    if only_corrections:
        audit = final["turn"]["agent_review"]["audit"]
        audit.update(claims=[], unplaced=[], process=[])
        audit["feedback"]["findings"] = audit["feedback"]["findings"][:1]
    with phone(browser, phase4_server) as page:
        open_review(page, final)
        answer = page.locator("#agentAnswerBody")
        expect(answer).to_contain_text("24 euros since 2025")
        expect(answer).not_to_contain_text("18 euros")
        expect(answer.locator(".cx-claim").filter(has_text="24 euros")).to_have_count(0)
        page.locator("#agentAnswer .agent-evidence-link[data-section=differences]").tap()
        pop = page.locator("#claimPopover")
        change = pop.locator(".agent-audit-corrected")
        if only_corrections:
            expect(pop.locator(".cx-sheet-title")).to_have_text("1 correction")
            expect(pop.locator(".cx-sheet-empty")).to_have_count(0)
        else:
            expect(change).to_be_hidden()
            pop.get_by_role("button", name="1 correction").tap()
        expect(change).to_be_visible()
        expect(change.locator(".agent-audit-diff del")).to_have_text("18")
        expect(change.locator(".agent-audit-diff ins")).to_have_text(["24", "since 2025"])
        expect(change.locator(".agent-audit-text")).to_contain_text("Since 2025 the standard ticket costs 24 euros")
        expect(change.locator(".agent-audit-source")).to_be_visible()
        assert pop.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        pop.locator(".cx-sheet-secondary").tap()
        expect(pop).to_be_hidden()
        expect(page.locator(".answer-reader-inspector .agent-audit-corrected")).to_be_visible()


def test_swiping_a_note_and_asking_about_the_passage_preserves_the_draft(browser, phase4_server):
    with phone(browser, phase4_server) as page:
        open_review(page)
        field = page.locator("#questionInput")
        field.fill("What is your source?")
        field.blur()
        page.locator("#agentAnswerBody .cx-claim.is-major").first.tap()
        pop = page.locator("#claimPopover")
        count = pop.locator(".cx-sheet-count")
        expect(count).to_have_text("2 / 3")
        cdp = page.context.new_cdp_session(page)

        def drag(left, right):
            page.wait_for_function("""() => {
                const pop = document.querySelector('#claimPopover');
                return pop.dataset.sheet === "in" && !pop.hasAttribute('data-sheet-turning')
                  && !pop.getAnimations().some(a => a.playState === 'running');
            }""")
            y = pop.locator(".cx-sheet-quote").bounding_box()["y"] + 12
            swipe(cdp, page, (left, y), (right, y + 3))
            lift(cdp)

        drag(320, 63)
        expect(count).to_have_text("3 / 3")
        expect(pop.locator("[data-step=next]")).to_be_disabled()
        drag(310, 80)
        expect(count).to_have_text("3 / 3")
        drag(50, 300)
        expect(count).to_have_text("2 / 3")
        quote = pop.locator(".cx-sheet-words").inner_text()
        assert "18 euros" in quote
        pop.get_by_role("button", name="Ask about this").tap()
        expect(pop).to_be_hidden()
        expect(field).to_be_focused()
        expect(field).to_have_value("What is your source?")
        expect(page.locator("#composerQuoteText")).to_have_text(quote)
        assert page.evaluate("() => App.quote.text()") == quote
        keyboard(page, 300)
        expect_docked_editor(page, 300)
        field.blur()
        keyboard(page, 0)
        page.locator("#agentAnswerBody .cx-claim.is-major").first.tap()
        expect(count).to_be_visible()
        expect(pop.get_by_role("button", name="Ask about this")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(pop).to_be_hidden()
        expect(page.locator("#composerQuoteText")).to_have_text(quote)


def test_history_opens_from_a_thread_and_returns_to_the_same_answer(browser, phase4_server):
    with phone(browser, phase4_server) as page:
        open_review(page)
        page.locator("#toggleSidebarButton").tap()
        state(page, "history")
        tap(page, "chat")
        state(page, "chat", False)
        expect(page.locator("#agentAnswerBody")).to_contain_text("The arena floor")
        page.locator("#mobileNewRunButton").tap()
        state(page, "chat")
        expect(page.locator("#questionInput")).to_have_value("")


def test_the_chat_behind_watches_comes_back_where_it_was_read(browser, phase4_server):
    """From a chat to Watches, to History, and a tap on the same chat's row."""
    turns = [{"id": f"a{n}" * 16, "question": f"Question {n}", "consensus": "A long answer. " * 200, "status": "completed",
              "mode": "Agent", "execution_mode": "agent", "position": n} for n in (1, 2, 3)]
    chat = {"id": "alpha", "query": "Question 3", "title": "Alpha", "mode": "Agent", "has_consensus": True}
    detail = {**chat, "chat_id": "a" * 32, "turn_id": turns[-1]["id"], "responses": {"consensus": turns[-1]["consensus"]}}
    with phone(browser, phase4_server) as page:
        page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": [chat], "next_cursor": None}))
        page.route("**/agent/chats/*/files*", lambda r: _json(r, {"files": [], "documents": []}))
        page.route("**/bookmarks/alpha", lambda r: _json(r, {"bookmark": detail}))
        page.route("**/bookmarks/alpha/conversation*", lambda r: _json(r, {
            "chat_id": "a" * 32, "turns": turns, "has_more": False}))
        page.wait_for_function("() => document.documentElement.classList.contains('native-tabs-ready')")
        page.evaluate("loadBookmarks()")
        row = page.locator('.bookmark[data-id="alpha"] p')

        def history():
            page.evaluate("toggleSidebarButton.click()")
            state(page, "history")

        history()
        row.tap()
        expect(page.locator("#agentAnswerBody")).to_contain_text("A long answer.")
        page.wait_for_function("() => scrollY > 1000 && !document.body.classList.contains('chat-scroll-following')")
        page.evaluate("scrollTo({top: 900, behavior: 'instant'})")
        history()
        tap(page, "watches")
        state(page, "watches")
        tap(page, "history")
        state(page, "history")
        row.tap()
        expect(page.locator("#watchDashboard")).to_be_hidden()
        page.wait_for_function("() => !appSidebar.classList.contains('active')")
        assert page.evaluate("scrollY") == 900


def _swipe_history(page):
    now = page.evaluate("Date.now()")
    rows = [{"id": f"chat{i}", "title": f"Chat {i}", "query": "Q", "mode": "Agent", "timestamp": now - i * 60000} for i in range(30)]
    page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": rows, "next_cursor": None}))
    assert page.evaluate("() => window.loadBookmarks()")
    tap(page, "history")
    state(page, "history")
    settle(page)
    return rows


@pytest.mark.parametrize("action", ["pull", "settle", "delete", "pin"])
def test_history_actions_start_where_the_finger_left_the_chat(browser, phase4_server, action):
    with phone(browser, phase4_server, native_chat=True, lang="de") as page:
        rows = _swipe_history(page)
        page.route("**/bookmarks/chat3/archive", lambda r: _json(r, {"bookmark": {**rows[3], "archived": True}}))
        page.route("**/bookmarks/chat3/pin", lambda r: _json(r, {"bookmark": {**rows[3], "pinned": True}}))
        by_tap = action != "pull"
        row = page.locator('.bookmark[data-id="chat3"]')
        below = page.locator('.bookmark[data-id="chat4"]')
        page.wait_for_function("""() => appSidebar.getBoundingClientRect().x === 0
          && !bookmarksContainer.getAnimations({subtree: true}).length""")
        box = row.bounding_box()
        x, y = box["x"] + box["width"] - 60, box["y"] + box["height"] / 2
        cdp = page.context.new_cdp_session(page)
        swipe(cdp, page, (x, y), (x - (150 if by_tap else 250), y + 6))
        if by_tap:
            lift(cdp)
            page.wait_for_function("""row => row.dataset.swipe === 'rest'
              && parseFloat(getComputedStyle(row).translate) === parseFloat(row.style.translate)""",
                                   arg=row.element_handle())
        else:
            expect(row.locator(".bookmark-swipe")).to_have_attribute("data-armed", "")
        # Read both ends of the actual transition in the event that starts it.
        # The next test command may already be a whole flight later.
        row.evaluate("""(row, action) => {
          const tray = row.querySelector('.bookmark-swipe');
          const before = row.getBoundingClientRect();
          window.__exiting = null;
          const sample = () => {
            const slide = row.getAnimations().find(a => a.transitionProperty === "translate");
            if (!slide) return;
            slide.pause();
            slide.currentTime = 0;
            const start = row.getBoundingClientRect();
            slide.currentTime = slide.effect.getTiming().duration;
            window.__exiting = [start.x - before.x, start.y - before.y, tray.lastElementChild.getBoundingClientRect().right];
            slide.finish();
          };
          if (action === "pull") document.addEventListener("pointerup", sample, {capture: true, once: true});
          else tray.querySelector('[data-action="' + action + '"]').addEventListener("click", sample, {once: true});
        }""", action)
        if by_tap:
            row.locator(f'.bookmark-swipe [data-action="{action}"]').tap()
        else:
            lift(cdp)
        edge = page.evaluate("window.__exiting")
        assert edge and abs(edge[0]) < 1 and abs(edge[1]) < 1, edge
        if action == "pin":
            expect(row.locator(".bookmark-swipe")).to_have_count(0)
            page.wait_for_function("() => !bookmarksContainer.getAnimations({subtree: true}).length")
            pinned = row.bounding_box()
            assert abs(pinned["x"] - box["x"]) < 1 and pinned["y"] < box["y"]
            return
        assert abs(edge[2]) < 1, edge
        expect(row).to_be_hidden()
        page.wait_for_function("() => !bookmarksContainer.getAnimations({subtree: true}).length")
        assert abs(below.bounding_box()["y"] - box["y"]) < 1


def test_a_row_pulled_to_the_left_shows_its_actions_and_far_enough_settles(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, lang="de") as page:
        rows = _swipe_history(page)
        cdp = page.context.new_cdp_session(page)
        row, tray = page.locator('.bookmark[data-id="chat3"]'), page.locator(".bookmark-swipe")
        # Measured where it stays, not on the way in.
        page.wait_for_function("""el => { const x = el.getBoundingClientRect().x, still = window.__x === x;
          window.__x = x; return still && document.getElementById('appSidebar').getBoundingClientRect().x === 0; }""", arg=row.element_handle())
        box = row.bounding_box()
        x, y = box["x"] + box["width"] - 60, box["y"] + box["height"] / 2
        drawer = page.locator("#appSidebar")

        # A finger that goes up scrolls the list, whatever it does later.
        swipe(cdp, page, (x, y + 200), (x - 40, y + 60))
        lift(cdp)
        assert page.locator(".sidebar-content").evaluate("el => el.scrollTop") > 60
        expect(tray).to_have_count(0)
        page.locator(".sidebar-content").evaluate("el => { el.scrollTop = 0; }")

        swipe(cdp, page, (x, y), (x - 150, y + 6))
        # The row follows the finger with the next frames.
        page.wait_for_function("([el, x]) => el.getBoundingClientRect().x < x", arg=[row.element_handle(), box["x"] - 80])
        content = page.locator(".sidebar-content")
        # Part of the tray is still beyond the right edge.
        assert content.evaluate("el => el.scrollWidth === el.clientWidth && el.scrollLeft === 0")
        lift(cdp)
        # On its way to its place the tray stands past the edge, and a tap meets
        # the button beside. Under load that way starts frames after the finger.
        rests = """el => el.dataset.swipe === 'rest' && parseFloat(getComputedStyle(el).translate)
          === parseFloat(el.style.translate)"""
        page.wait_for_function(rests, arg=row.element_handle())
        expect(tray).to_be_visible()
        expect(tray.locator(".swipe-dial .swipe-charge")).to_have_count(1)
        assert drawer.bounding_box()["x"] == 0
        for name in ("Anheften", "Löschen", "Erledigt"):
            button = tray.get_by_role("button", name=name)
            place = button.bounding_box()
            assert min(place["width"], place["height"]) >= 44 and place["x"] + place["width"] <= 390
            assert abs(place["y"] + place["height"] / 2 - y) < 1
            assert button.evaluate("""el => { const r = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }""")
        assert content.evaluate("el => [getComputedStyle(el).overflowX, el.scrollLeft]") == ["hidden", 0]
        _snapshot(page, "native-row-swipe")
        # A tap elsewhere puts it back and opens nothing.
        page.locator('.bookmark[data-id="chat5"]').tap()
        expect(tray).to_have_count(0)
        settle(page)
        page.wait_for_function("([el, x]) => Math.abs(el.getBoundingClientRect().x - x) < 1", arg=[row.element_handle(), box["x"]])
        state(page, "history")

        swipe(cdp, page, (x, y), (x - 150, y))
        lift(cdp)
        page.wait_for_function(rests, arg=row.element_handle())
        tray.get_by_role("button", name="Löschen").tap()
        undo = page.locator("#appToasts .toast.is-shown")
        expect(undo).to_contain_text("Rückgängig")
        expect(row).to_be_hidden()
        undo.get_by_role("button", name="Rückgängig").tap()
        expect(row).to_be_visible()
        expect(tray).to_have_count(0)

        # Far to the left only Settle is left, and letting go does it.
        sent = []
        def archive(route):
            sent.append(json.loads(route.request.post_data))
            _json(route, {"bookmark": {**rows[3], **sent[-1]}})
        page.route("**/bookmarks/chat3/archive", archive)
        # It opens its place from the frame after the tap on, and the chat below
        # stands there until it is open.
        page.wait_for_function("""([el, y]) => { const still = Math.abs(el.getBoundingClientRect().y - y) < 1
            && !bookmarksContainer.getAnimations({subtree: true}).length;
          window.__still = still ? (window.__still || 0) + 1 : 0; return window.__still > 3; }""", arg=[row.element_handle(), box["y"]])
        swipe(cdp, page, (x, y), (x - 250, y + 40))
        expect(tray).to_have_attribute("data-armed", "")
        # UIKit can take over even after the action is armed. Only a
        # deliberate lift may mark the chat as done.
        cdp.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
        expect(tray).to_have_count(0)
        page.wait_for_function("([el, x]) => Math.abs(el.getBoundingClientRect().x - x) < 1", arg=[row.element_handle(), box["x"]])
        expect(row).to_be_visible()
        assert sent == []
        swipe(cdp, page, (x, y), (x - 250, y + 40))
        expect(tray).to_have_attribute("data-armed", "")
        page.wait_for_timeout(300)
        _snapshot(page, "native-row-swipe-far")
        assert sent == []
        lift(cdp)
        expect(row).to_have_count(0)
        expect(undo).to_contain_text("erledigt")
        assert sent == [{"archived": True}]
        undo.get_by_role("button", name="Rückgängig").tap()
        expect(row).to_be_visible()
        assert sent == [{"archived": True}, {"archived": False}]


@pytest.mark.parametrize(("width", "height", "covers"), [(402, 874, 402), (320, 568, 253)])
@pytest.mark.parametrize("projects", [2, 14])
def test_the_name_of_a_new_project_stays_above_the_keyboard(browser, phase4_server, projects, width, height, covers):
    """The app keeps the page at full height under its keyboard, so a sheet of the
    whole screen's height, lifted onto the keyboard, left the screen at the top."""
    with phone(browser, phase4_server, width=width, height=height, native_chat=True, lang="de") as page:
        now = page.evaluate("Date.now()")
        page.route("**/bookmarks?*", lambda r: _json(r, {"next_cursor": None, "bookmarks": [
            {"id": "chat0", "title": "Vier Tage Lissabon", "query": "Q", "mode": "Agent", "timestamp": now}],
            "projects": [{"id": f"p_{i:012d}", "name": f"Projekt {i}", "created_at": None} for i in range(projects)]}))
        assert page.evaluate("() => window.loadBookmarks()")
        tap(page, "history")
        state(page, "history")
        settle(page)
        page.locator('.bookmark[data-id="chat0"] .bookmark-menu-button').evaluate("el => App.chatProjects.pickFor(el, ['chat0'])")
        sheet = page.locator(".bookmark-menu.is-project-picker")
        expect(sheet).to_have_attribute("data-sheet", "in")
        settle(page)
        sheet.get_by_text("Neues Projekt").click()
        field = sheet.get_by_role("textbox", name="Projektname")
        expect(field).to_be_focused()
        for cover in (covers, 0, covers):
            keyboard(page, cover)
            # The sheet glides to its height, and the field stays in it on the way.
            page.wait_for_function("""([el, foot]) => {
              const sheet = el.closest('.bookmark-menu'), box = sheet.getBoundingClientRect(), r = el.getBoundingClientRect();
              return !sheet.getAnimations().length && box.top >= 12 && Math.abs(box.bottom - foot) <= 1 && r.top >= box.top + 24 && r.bottom <= foot
                && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }""", arg=[field.element_handle(), height - cover], timeout=5000)


def test_nothing_but_copy_keeps_its_own_button(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, lang="de") as page:
        final = finished_events()[-1][1]
        page.evaluate("""({chat_id, turn}) => {
            window.exitHeroMode();
            App.runRegistry.showSavedView({type:'bookmark'}, {
              chatId:chat_id, turnId:turn.id, executionMode:'agent', question:turn.question,
              consensus:turn.consensus, currentTurn:turn
            });
            const row = document.createElement('div');
            row.className = 'agent-watch-pill-row';
            row.innerHTML = '<button class="consensus-share-pill agent-copy-pill">K</button><button class="consensus-share-pill agent-more-pill">…</button>';
            document.getElementById('agentAnswer').append(row);
        }""", final)
        surface(page, "thread")
        row = page.locator("#agentAnswer > .agent-watch-pill-row").last
        expect(row.locator(".agent-copy-pill")).to_be_visible()
        expect(row.locator(".agent-more-pill")).to_be_hidden()
        row.evaluate("""el => el.insertAdjacentHTML('beforeend', '<button class="consensus-share-pill agent-share-pill">T</button>')""")
        expect(row.locator(".agent-more-pill")).to_be_visible()
        expect(row.locator(".agent-copy-pill")).to_be_hidden()
