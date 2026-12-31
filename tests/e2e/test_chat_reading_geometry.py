"""Geometry in the built chat. The native host and its keyboard events are fixtures."""
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_agent_chat_frontend import CATALOG, _pro_account
from test_agent_inline_pictures_frontend import _png
from test_connect_helpers_frontend import DESKTOP, Team, begin, device
from test_ios_keyboard import open_thread
from test_ios_navigation import phone
from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401


@pytest.mark.parametrize("reduced", [False, True])
def test_folding_above_the_reader_keeps_the_answer_in_place(browser, phase4_server, reduced):
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        page.emulate_media(reduced_motion="reduce" if reduced else "no-preference")
        # No help from Chromium's automatic scroll anchoring on WebKit.
        page.add_style_tag(content="html { overflow-anchor: none; }")
        page.evaluate("""() => {
            App.setThreadQuestion('Which train goes to Rome? '.repeat(60));
            dispatchEvent(new CustomEvent('consens-native:keyboard', {detail: {height: 328, duration: 0}}));
            scrollTo(0, 0);
        }""")
        more = page.locator("#threadAskMore")
        more.tap()
        page.wait_for_function("() => !document.querySelector('#threadAskText[data-disclosing]')")
        page.evaluate("""() => {
            const button = document.querySelector('#threadAskMore');
            scrollBy(0, button.getBoundingClientRect().top - 100);
        }""")
        line = page.locator("#agentAnswerBody p").first
        before = line.bounding_box()["y"]
        assert 100 < before < 400
        start = page.evaluate("scrollY")
        more.tap()
        page.wait_for_function("() => !document.querySelector('#threadAskText[data-disclosing]')")
        expect(more).to_have_attribute("aria-expanded", "false")
        # What a frame shows, not a layout asked for before the page was moved with it.
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        after = line.bounding_box()["y"]
        print("Fold", reduced, "line shift (px)", after - before)
        assert abs(after - before) <= 2, (before, after, start, page.evaluate("scrollY"))


@pytest.mark.parametrize("where", ["middle", "end", "wheel"])
def test_picture_loaded_after_helper_opens(browser, phase4_server, where):
    context, page, rows = begin(browser, phase4_server, DESKTOP, Team(device()))
    try:
        # Without dimensions the skeleton cannot predict the decoded image's height.
        pending, fonts = [], []
        page.route("**/late.png", lambda route: pending.append(route))
        page.route("**/late.woff2", lambda route: fonts.append(route))
        page.add_style_tag(content="html { overflow-anchor: none; }")
        page.evaluate("""async () => {
            await document.fonts.ready;
            const history = document.querySelector('.thread-history');
            history.hidden = false;
            history.innerHTML = '<div class="turn"><div class="md-picture" data-picture="p1"></div>'
                + '<em>' + 'Which train will get us there in time? '.repeat(12) + '</em>'
                + '<p>Take the train to Rome and continue on foot.</p>'.repeat(36) + '</div>';
            const font = new FontFace('DelayedInter', 'url(/late.woff2)', {style: 'italic', display: 'swap'});
            document.fonts.add(font);
            history.querySelector('em').style.fontFamily = 'DelayedInter, monospace';
            App.agentWorkspace.demo(history.firstElementChild, [{id: 'f'.repeat(32), kind: 'vm_file',
                name: 'late.png', mime: 'image/png', origin: {ref: 'p1'}, demo: {file: '/late.png'}}]);
            dispatchEvent(new WheelEvent('wheel', {deltaY: -1}));
            scrollTo(0, 0);
            await new Promise(requestAnimationFrame);
        }""")
        picture = page.locator(".thread-history .agent-vm-picture")
        expect(picture).to_have_class(re.compile('is-loading'))
        line = page.locator(".thread-history p").nth(13)
        page.evaluate("""end => {
            const target = document.querySelectorAll('.thread-history p')[13];
            scrollTo(0, end ? document.scrollingElement.scrollHeight :
                scrollY + target.getBoundingClientRect().top - innerHeight * .3);
        }""", where == "end")
        measure = """el => [el.getBoundingClientRect().top,
            document.scrollingElement.scrollHeight - innerHeight - scrollY, scrollY,
            document.querySelector('.container').clientWidth]"""
        # A locator click can scroll the sticky composer to its in-flow position.
        row = rows.first.bounding_box()
        x, y = row["x"] + row["width"] / 2, row["y"] + row["height"] / 2
        assert page.evaluate("([x, y]) => !!document.elementFromPoint(x, y)?.closest('.helper-row')", [x, y])
        original = line.evaluate(measure)
        page.evaluate("""() => {
            window.clickPositions = [];
            for (const type of ['pointerdown', 'focusin', 'click']) {
                document.addEventListener(type, event => clickPositions.push([type, event.target.className, scrollY]),
                    {capture: true, once: true});
            }
        }""")
        page.mouse.click(x, y)
        clicked = line.evaluate(measure)
        # The first click also loads helper-window.js. Release the font during
        # the panel movement, once the chat has captured its reading position.
        page.wait_for_function("() => document.body.matches('.agent-sidebar-open.chat-scroll-holding')", timeout=4000)
        assert len(fonts) == 1
        inter = next((Path(__file__).resolve().parents[2] / "static/fonts/inter").glob("InterVariable-Italic-latin.*.woff2"))
        fonts[0].fulfill(content_type="font/woff2", path=inter)
        page.evaluate("async () => { await document.fonts.ready; }")
        assert page.evaluate("""document.fonts.check('italic 16px "DelayedInter"')""")
        page.wait_for_function("() => document.body.matches('.agent-sidebar-open:not(.chat-scroll-holding)')", timeout=4000)
        opened = line.evaluate(measure)
        assert opened[3] < original[3], (original, opened)
        index = 1 if where == "end" else 0
        assert abs(opened[index] - original[index]) <= 2, (original, clicked, opened, page.evaluate("clickPositions"))
        if where == "wheel":
            page.mouse.move(500, 300)
            page.mouse.wheel(0, -120)
            page.wait_for_function("y => scrollY < y - 80", arg=opened[2])
        page.wait_for_timeout(2000)
        before = line.evaluate(measure)
        assert picture.bounding_box()["y"] + picture.bounding_box()["height"] < 0
        assert len(pending) == 1
        pending[0].fulfill(content_type="image/png", body=_png("green"))
        page.wait_for_function("() => document.querySelector('.thread-history img')?.naturalWidth === 640"
                               " && !document.querySelector('.thread-history .is-loading')")
        after = line.evaluate(measure)
        print("Panel", where, "shift (px)", opened[index] - original[index], "picture shift (px)", after[index] - before[index])
        assert abs(after[index] - before[index]) <= 2, (original, opened, before, after)
    finally:
        context.close()


def test_picture_loaded_in_distant_turn(browser, phase4_server):
    context, page, _ = begin(browser, phase4_server, DESKTOP, Team(device()))
    try:
        pending = []
        page.route("**/late.png", lambda route: pending.append(route))
        page.add_style_tag(content="html { overflow-anchor: none; }")
        page.evaluate("""async () => {
            await document.fonts.ready;
            const history = document.querySelector('.thread-history');
            history.hidden = false;
            history.innerHTML = '<div class="thread-history-turn"><div class="md-picture" data-picture="p1"></div></div>'
                + '<div>' + '<p>Take the train to Rome and continue on foot.</p>'.repeat(120) + '</div>';
            App.agentWorkspace.demo(history.firstElementChild, [{id: 'f'.repeat(32), kind: 'vm_file',
                name: 'late.png', mime: 'image/png', origin: {ref: 'p1'}, demo: {file: '/late.png'}}]);
            App.farTurns.watch(history);
            dispatchEvent(new WheelEvent('wheel', {deltaY: -1}));
            scrollTo({top: 0, behavior: 'instant'});
        }""")
        expect(page.locator(".thread-history .agent-vm-picture")).to_be_in_viewport()
        line = page.locator(".thread-history p").nth(90)
        line.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
        turn = page.locator(".thread-history-turn").first
        expect(turn).to_have_class(re.compile("is-far"))
        before = line.bounding_box()["y"]
        assert len(pending) == 1
        pending[0].fulfill(content_type="image/png", body=_png("green"))
        page.wait_for_function("() => document.querySelector('.thread-history img')?.naturalWidth === 640"
                               " && !document.querySelector('.thread-history .is-loading')")
        expect(turn).to_have_class(re.compile("is-far"))
        assert abs(line.bounding_box()["y"] - before) <= 2
    finally:
        context.close()


def test_model_choice_at_double_zoom(browser, phase4_server):
    catalog = {**CATALOG, "models": CATALOG["models"] + [
        {**CATALOG["models"][0], "id": f"extra-{i}", "label": f"Additional model {i}"} for i in range(30)]}
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, before_goto=_pro_account(catalog))
    try:
        page.set_viewport_size({"width": 390, "height": 820})
        session = context.new_cdp_session(page)
        session.send("Emulation.setPageScaleFactor", {"pageScaleFactor": 2})
        page.wait_for_function("() => visualViewport.scale === 2")
        field = page.locator("#questionInput")
        field.fill("A draft")
        expect(field).to_be_focused()
        # Playwright's tap coordinates refer to the unscaled layout viewport.
        trigger = page.locator(".agent-model-picker .model-picker-display")
        trigger.press("Enter")
        page.locator('.agent-model-picker [data-picker-level="models"]').press("Enter")
        page.wait_for_function("() => !document.querySelector('.model-picker-menu[data-sheet=ghost]')")
        menu = page.locator(".agent-model-picker .model-picker-menu.is-open")
        assert menu.evaluate("el => el.scrollHeight > el.clientHeight")
        last = menu.locator("button[data-value]").last
        chosen = last.get_attribute("data-value")
        last.scroll_into_view_if_needed()
        last.press("Enter")
        expect(trigger).to_be_focused()
        expect(page.locator("#agentModelDropdown")).to_have_value(chosen)
        assert page.evaluate("visualViewport.scale") == 2
        assert not page.evaluate("document.body.classList.contains('keyboard-open')")
        expect(field).to_have_value("A draft")
    finally:
        context.close()


def test_multiline_send_interrupted_by_app_switch(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        expect(page.locator("#agentModelDropdown")).to_be_enabled()
        page.evaluate(r"""() => {
            window.streamSSERequest = async (_url, body, signal, handlers) => {
                if (body.question !== 'First') return new Promise(() => {});
                const text = 'Take the train to Rome and continue on foot.\n\n'.repeat(40).trim();
                handlers.delta.append(text);
                return {ok:true, data:{chat_id:'a'.repeat(32), turn_id:'b'.repeat(32), response:text,
                    turn:{id:'b'.repeat(32), question:body.question, consensus:text, status:'completed',
                        execution_mode:'agent', sources:[], model_answers:{}, agent_settings:{model_id:body.model_id}},
                    bookmark_meta:{id:body.bookmark_id,title:body.question,query:body.question,mode:'Agent',has_consensus:true}}};
            };
            document.getElementById('questionInput').value = 'First';
            App.agentChat.send();
        }""")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'", timeout=5000)
        expect(page.locator("#agentAnswerBody p")).to_have_count(40)
        # The response can already be complete while the first Send is still moving.
        page.wait_for_function("""() => !document.body.matches(
            '.chat-scroll-following, .composer-gliding, .composer-animating')""", timeout=5000)
        result = page.evaluate(r"""async () => {
            const frame = () => new Promise(requestAnimationFrame);
            const keyboard = (height, duration = 0) => dispatchEvent(new CustomEvent('consens-native:keyboard',
                {detail: {height, duration, easing: 'linear'}}));
            const visibility = hidden => {
                Object.defineProperty(document, 'hidden', {configurable: true, value: hidden});
                document.dispatchEvent(new Event('visibilitychange'));
            };
            await document.fonts.ready;
            keyboard(328);
            dispatchEvent(new TouchEvent('touchstart'));
            scrollTo({top: 900, behavior: 'instant'});
            dispatchEvent(new TouchEvent('touchend'));
            await frame();
            if (scrollY !== 900) throw new Error('The reading position was not reached');
            const p = document.querySelectorAll('#agentAnswerBody p');
            const line = Array.from(p).find(el => el.getBoundingClientRect().top > 100);
            const before = line.getBoundingClientRect().top;
            const input = document.getElementById('questionInput');
            input.value = 'How long?\nHow much?\nWhich train?';
            input.dispatchEvent(new Event('input', {bubbles: true}));
            await frame();
            const typed = line.getBoundingClientRect().top;
            App.agentChat.send();
            for (let i = 0; i < 30 && !document.body.classList.contains('chat-scroll-following'); i++) await frame();
            const moving = document.body.classList.contains('chat-scroll-following');
            visibility(true);
            keyboard(0, 300);
            keyboard(312, 300);
            visibility(false);
            const read = () => {
                const ask = document.getElementById('threadAsk').getBoundingClientRect();
                const dock = document.querySelector('.chat-input-container').getBoundingClientRect();
                return [ask.top, ask.bottom, dock.top, App.composerKeyboard.room(), scrollY];
            };
            await frame(); await frame();
            const back = read();
            keyboard(0);
            await frame();
            const closed = read();
            keyboard(328);
            await frame();
            const again = read();
            dispatchEvent(new TouchEvent('touchstart'));
            scrollBy(0, -240);
            const touched = scrollY;
            await frame(); await frame();
            return {before, typed, moving, back, closed, again, touched, final: scrollY};
        }""")
        print("Typing shift (px)", result["typed"] - result["before"], "after touch (px)", result["final"] - result["touched"])
        assert abs(result["before"] - result["typed"]) <= 2 and result["moving"], result
        for key, room in (("back", 312), ("closed", 0), ("again", 328)):
            top, bottom, field, space, _ = result[key]
            assert space == room and 0 < top < bottom <= field, result
        assert result["again"][-1] - result["touched"] == 240, result
        assert result["touched"] == result["final"], result
