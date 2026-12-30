"""The iPhone chat and the keyboard should travel together in both directions."""
from playwright.sync_api import expect

from test_ios_navigation import command, keyboard, phone, surface
from test_phase4_frontend import phase4_server  # noqa: F401


def open_thread(page):
    page.add_style_tag(content=".input-section { --dock-safe: 34px !important; }")
    page.evaluate(r"""() => {
        const run = App.runRegistry.create({question: 'Which route?', config: {executionMode: 'agent'}});
        App.runRegistry.update(run.runId, r => {
            r.status = 'running';
            r.phase = 'answers';
            r.consensus.status = 'streaming';
            r.consensus.streamText = Array.from({length: 40}, (_, i) =>
                'Section ' + i + '. Take the train to Rome and continue on foot.').join('\n\n');
        });
        App.composer.collapse({force: true});
    }""")
    surface(page, "thread")
    expect(page.locator("#agentAnswerBody p")).to_have_count(40)
    page.wait_for_function("() => !document.body.matches('.composer-gliding, .composer-animating')")
    page.evaluate("""async () => {
        await document.fonts.ready;
        dispatchEvent(new WheelEvent('wheel', {deltaY: 100}));
        scrollTo({top: document.scrollingElement.scrollHeight - innerHeight, behavior: 'instant'});
        await new Promise(requestAnimationFrame);
    }""")


def test_native_plan_keeps_its_steps_and_reopening_releases_the_old_space(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        page.evaluate("""() => {
            const key = App.runRegistry.visible().runId;
            const items = Array.from({length: 20}, (_, i) => ({
                content: 'Route ' + i, status: i === 0 ? 'completed' : i === 1 ? 'in_progress' : 'pending'
            }));
            App.planBar.follow({key, running: true, events: [
                {version: 1, kind: 'tool', id: 'p:1/tool', name: 'update_plan', status: 'succeeded', items}
            ]});
            window.togglePlan = index => {
                const {channel, revision, plan} = snapshots.at(-1);
                return App.nativeChat.receive({action: 'plan', channel, revision, key: plan.key, index});
            };
        }""")
        page.wait_for_function("() => snapshots.at(-1)?.plan?.open === false && document.documentElement.matches('.native-plan')")
        assert page.evaluate("() => getComputedStyle(planBar).visibility") == "hidden"
        assert page.evaluate("() => togglePlan(0)")
        assert not page.evaluate("() => togglePlan(0)")
        page.wait_for_function("() => snapshots.at(-1).plan?.open")
        plan = page.evaluate("() => snapshots.at(-1).plan")
        assert plan["summary"] == "Route 1" and plan["count"] == "1 / 20"
        assert plan["height"] > 200 and len(plan["rows"]) == 20
        assert plan["rows"][1]["status"] == "in_progress" and "Route 1" in plan["rows"][1]["label"]

        # WebKit reserves the field's measured height on the next resize frame.
        def reserve_ready():
            page.wait_for_function("""() =>
                parseFloat(document.querySelector('.container').style.getPropertyValue('--thread-composer-height'))
                === Math.ceil(document.querySelector('.input-section').getBoundingClientRect().height)""")

        reserve_ready()
        page.evaluate("""async () => {
            scrollTo({top: document.scrollingElement.scrollHeight, behavior: 'instant'});
            await new Promise(requestAnimationFrame);
            App.chatScroll.changed();
        }""")
        before = page.evaluate("scrollY")
        assert page.evaluate("() => togglePlan(1)")
        page.wait_for_function("() => snapshots.at(-1).plan?.open === false")
        reserve_ready()
        page.evaluate("""y => {
            App.chatScroll.returnTo(() => y);
            App.chatScroll.opened();
        }""", before)
        page.wait_for_function("() => document.querySelector('.chat-scroll-reserve').offsetHeight < 2")
        assert page.evaluate("scrollY") < before - 150, page.evaluate("""() => [
            document.scrollingElement.scrollHeight, innerHeight, scrollY, document.querySelector('.container').style.cssText,
            snapshots.at(-1).plan, document.querySelector('.input-section').getBoundingClientRect().height]""")
        assert abs(page.evaluate("document.scrollingElement.scrollHeight - innerHeight - scrollY")) <= 1
        page.evaluate("() => App.planBar.follow(null)")
        page.wait_for_function("() => !snapshots.at(-1).plan && !document.documentElement.matches('.native-plan')")


def test_native_draft_carries_the_last_line_once_and_keeps_a_reader_in_place(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        opened, closed, reading = page.evaluate("""() => {
            const line = document.querySelector('#agentAnswerBody p:last-of-type');
            const change = height => {
                const before = line.getBoundingClientRect().bottom;
                const {channel, revision} = snapshots.at(-1);
                App.nativeChat.receive({channel, revision, action: 'height', height, draftMotion: true});
                const moves = document.querySelector('.container').getAnimations({subtree: true})
                    .filter(a => a.effect.getKeyframes().some(k => k.translate));
                const frames = [];
                for (const ms of [0, 40, 100, 160, 240, 320]) {
                    for (const move of moves) {
                        move.pause();
                        move.currentTime = ms;
                    }
                    frames.push([line.getBoundingClientRect().bottom - before, scrollY]);
                }
                for (const move of moves) move.finish();
                return frames;
            };
            const opened = change(350), closed = change(50);
            scrollTo({top: 400, behavior: 'instant'});
            return [opened, closed, change(350)];
        }""")
        for frames, sign in ((opened, -1), (closed, 1)):
            assert abs(frames[0][0]) <= 1, frames
            assert abs(frames[-1][0] * sign - 300) <= 1, frames
            assert all(sign * (b[0] - a[0]) > 0 for a, b in zip(frames, frames[1:])), frames
            assert len({y for _, y in frames}) == 1, frames
        assert all(abs(offset) <= 1 and y == 400 for offset, y in reading), reading


def test_native_keyboard_carries_text_without_scrolling_every_frame(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        # Sample the same instants on both animations, independent of CI frame rate.
        up, down = page.evaluate("""() => {
            const line = document.querySelector('#agentAnswerBody p:last-of-type');
            const dock = document.querySelector('.chat-input-container');
            const read = () => [line.getBoundingClientRect().bottom, dock.getBoundingClientRect().top, scrollY];
            const move = height => {
                const frames = [read()];
                dispatchEvent(new CustomEvent('consens-native:keyboard',
                    {detail: {height, duration: 350, easing: 'cubic-bezier(0.38, 0.7, 0.125, 1)'}}));
                const animations = document.querySelector('.container').getAnimations({subtree: true})
                    .filter(a => a.transitionProperty === 'bottom' || a.effect.getKeyframes().some(k => k.translate));
                for (const ms of [0, 70, 140, 210, 280, 350]) {
                    for (const a of animations) {
                        a.pause();
                        a.currentTime = ms;
                    }
                    frames.push(read());
                }
                for (const a of animations) a.finish();
                return frames;
            };
            return [move(328), move(0)];
        }""")
        for frames, sign in ((up, -1), (down, 1)):
            # The field already clears the 34px home indicator at rest.
            assert abs(sign * (frames[-1][0] - frames[0][0]) - 294) <= 1, frames
            assert len({y for _, _, y in frames[1:]}) == 1, frames
            gap = frames[0][1] - frames[0][0]
            assert all(abs(dock - line - gap) <= 2 for line, dock, _ in frames), frames
            assert all(sign * (b[0] - a[0]) > 0 for a, b in zip(frames[1:], frames[2:])), frames
        assert abs(down[-1][0] - up[0][0]) <= 1
        assert down[-1][2] == up[0][2]


def test_native_keyboard_reverses_midway_and_tracks_dragged_heights(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        result = page.evaluate("""() => {
            const line = document.querySelector('#agentAnswerBody p:last-of-type');
            const bottom = () => line.getBoundingClientRect().bottom;
            const dock = document.querySelector('.chat-input-container');
            const move = (height, duration = 0) => dispatchEvent(new CustomEvent('consens-native:keyboard',
                {detail: {height, duration, easing: 'linear'}}));
            const initial = bottom();
            const gap = dock.getBoundingClientRect().top - initial;
            move(328, 350);
            const midpoint = () => {
                for (const a of document.querySelector('.container').getAnimations({subtree: true})) {
                    if (!a.effect.getKeyframes().some(k => k.translate || k.bottom)) continue;
                    a.pause();
                    a.currentTime = 175;
                }
                return bottom();
            };
            const rising = midpoint();
            move(0, 350);
            const turning = bottom();
            const falling = midpoint();
            const reversingGap = dock.getBoundingClientRect().top - falling;
            const gaps = [210, 165, 256, 328, 200, 80, 20, 0].map(height => {
                move(height);
                return dock.getBoundingClientRect().top - bottom();
            });
            const end = bottom();
            // The scroll view has already followed the finger by more than
            // the field's whole travel when UIKit reports dismissal.
            move(328);
            scrollBy(0, -445);
            const dragged = scrollY;
            move(0, 350);
            return {initial, rising, turning, falling, gap, reversingGap, gaps, end, dragged, released: scrollY};
        }""")
        assert abs(result["turning"] - result["rising"]) < 1, result
        assert result["rising"] < result["falling"] < result["initial"], result
        assert abs(result["reversingGap"] - result["gap"]) <= 2, result
        assert all(abs(gap - result["gap"]) <= 2 for gap in result["gaps"]), result
        assert abs(result["initial"] - result["end"]) <= 1, result
        assert result["dragged"] == result["released"], result


def test_tapping_native_editor_while_chat_opens_keeps_the_keyboard_position(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        # A tap on UIKit doesn't deliver a pointer event to the web page.
        start, lifted, settled = page.evaluate("""async () => {
            const start = scrollY;
            App.chatScroll.returnTo(() => start);
            App.chatScroll.opened();
            dispatchEvent(new CustomEvent('consens-native:keyboard',
                {detail: {height: 328, duration: 350, easing: 'ease-out'}}));
            const lifted = scrollY;
            await new Promise(requestAnimationFrame);
            return [start, lifted, scrollY];
        }""")
        assert lifted > start + 250
        assert lifted == settled


def test_the_keyboards_values_end_at_the_chat_and_reach_its_field(browser, phase4_server):
    """Inherited into the turns, each new value restyles the whole chat before
    the keyboard's first frame. What reads them stands outside."""
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        page.evaluate("""() => {
            document.querySelector('.thread-history').hidden = false;
            document.querySelector('.thread-history').innerHTML = '<div class="turn"><p>An earlier answer.</p></div>';
            dispatchEvent(new CustomEvent('consens-native:keyboard',
                {detail: {height: 328, duration: 350, easing: 'ease-out'}}));
        }""")
        names = ["--keyboard-inset", "--dur-keyboard", "--ease-keyboard", "--thread-composer-height"]
        read = """([selector, names]) => { const style = getComputedStyle(document.querySelector(selector));
            return names.map(name => style.getPropertyValue(name).trim()); }"""
        assert page.evaluate(read, [".input-section", names[:1]]) == ["328px"]
        assert page.evaluate(read, [".input-section", names[1:3]]) == ["350ms", "ease-out"]
        assert page.evaluate(read, [".container", names[3:]])[0].endswith("px")
        assert page.evaluate(read, ["#appSidebar .sidebar-content", names[:1]]) == ["328px"]
        for chat in (".thread-history .turn p", "#agentAnswerBody p", "#bookmarksContainer"):
            assert page.evaluate(read, [chat, names]) == [""] * 4, chat
        # The field already clears 34px for the home indicator. Reserving
        # that space again makes a streaming chat follow a second target.
        room = """selector => getComputedStyle(document.querySelector(selector)).getPropertyValue('--keyboard-room').trim()"""
        assert page.evaluate(room, "body") == "294px"
        assert page.evaluate(room, ".container") == ""


def test_a_long_question_of_the_agent_ends_under_the_header_with_the_keyboard_up(browser, phase4_server):
    """In the app the keyboard covers the page, no viewport gets smaller for it."""
    with phone(browser, phase4_server, native_chat=True) as page:
        open_thread(page)
        resting, lifted, down = page.evaluate("""async () => {
            const host = document.getElementById('agentHold');
            host.innerHTML = '<section class="agent-hold-card is-plain" style="animation: none"><h2 class="agent-hold-title">Which one?</h2>'
                + '<p>One of many answers</p>'.repeat(40) + '</section>';
            host.hidden = false;
            const seen = [];
            for (const height of [0, 328, 0]) {
                dispatchEvent(new CustomEvent('consens-native:keyboard', {detail: {height, duration: 0, easing: 'linear'}}));
                for (let i = 0; i < 4; i += 1) await new Promise(requestAnimationFrame);
                const card = host.firstElementChild.getBoundingClientRect();
                seen.push([card.top, card.bottom, card.height]);
            }
            return seen;
        }""")
        header = page.evaluate("Math.max(56, document.querySelector('.app-mobile-header').getBoundingClientRect().bottom)")
        for top, bottom, height in (resting, lifted, down):
            assert header <= top <= header + 60 and height > 160, (resting, lifted, down, header)
        assert down == resting


def test_a_message_sent_into_the_run_from_far_up_arrives_above_the_keyboard(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.add_style_tag(content=".input-section { --dock-safe: 34px !important; }")
        page.evaluate("""() => {
            const run = App.runRegistry.create({question: 'Which route?', config: {executionMode: 'agent'}});
            App.runRegistry.update(run.runId, r => {
                r.status = 'running';
                r.phase = 'answers';
                r.metadata.activity = [{version: 1, step_id: 'completion:0', id: 'completion:0:call/tool', kind: 'tool', name: 'web_search', status: 'running'}];
            });
            App.composer.collapse({force: true});
        }""")
        surface(page, "thread")
        expect(page.locator("#agentAnswerActivity .agent-progress")).to_be_visible()
        page.evaluate("""async () => {
            const history = document.querySelector('.thread-history');
            history.hidden = false;
            history.innerHTML = '<div class="turn">' + '<p>An earlier answer.</p>'.repeat(90) + '</div>';
            await new Promise(requestAnimationFrame);
            dispatchEvent(new CustomEvent('consens-native:keyboard', {detail: {height: 328, duration: 0}}));
            dispatchEvent(new WheelEvent('wheel', {deltaY: -100}));
            scrollTo({top: 0, behavior: 'instant'});
            await new Promise(resolve => setTimeout(resolve, 400));
        }""")
        frames = page.evaluate("""async () => {
            const input = document.getElementById('questionInput'), frames = [];
            input.value = 'By train only';
            input.dispatchEvent(new Event('input', {bubbles: true}));
            const began = performance.now(), from = scrollY;
            App.agentChat.steer();
            while (performance.now() - began < 1200) {
                await new Promise(requestAnimationFrame);
                const box = document.querySelector('.agent-user-message')?.getBoundingClientRect();
                frames.push([Math.round(performance.now() - began), scrollY - from, box?.top, box?.bottom,
                    document.querySelector('.chat-input-container').getBoundingClientRect().top]);
            }
            return frames;
        }""")
        ways = [(a, b) for a, b in zip(frames, frames[1:]) if abs(b[1] - a[1]) >= .5]
        assert frames[-1][1] > 1200 and all(b[1] > a[1] for a, b in ways), frames
        assert ways[-1][1][0] <= 400, "there at once, and still from then on"
        _, _, top, bottom, field = frames[-1]
        assert 0 < top and bottom <= field < page.viewport_size["height"] - 328, frames[-1]
        expect(page.locator("#agentQueue")).to_be_hidden()


def test_native_followup_keeps_the_last_answer_in_view_while_sending(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.route("**/chats", lambda route: route.fulfill(json={"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.add_style_tag(content="html, body { overflow-anchor: none; }")
        page.evaluate(r"""() => {
            window.requests = 0;
            window.streamSSERequest = async (_url, body, signal, handlers) => {
                if (++requests > 1) return new Promise(() => {});
                const text = 'Take the train to Rome and continue on foot.\n\n'.repeat(60);
                handlers.delta.append(text);
                return {ok:true, data:{chat_id:'a'.repeat(32), turn_id:'b'.repeat(32), response:text,
                    turn:{id:'b'.repeat(32), question:body.question, consensus:text, status:'completed',
                        execution_mode:'agent', sources:[], model_answers:{}, agent_settings:{model_id:body.model_id}},
                    bookmark_meta:{id:body.bookmark_id,title:body.question,query:body.question,mode:'Agent',has_consensus:true}}};
            };
        }""")
        assert command(page, "send", text="Which route?")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'", timeout=5000)
        keyboard(page, 328)
        assert command(page, "edit", text="And then?")
        page.wait_for_function("() => scrollY > 1500 && document.scrollingElement.scrollHeight - innerHeight - scrollY < 2", timeout=5000)
        frames = page.evaluate("""async () => {
            const {channel, revision} = snapshots.at(-1), positions = [scrollY];
            // Force a layout pass while WebKit swaps the live answer for its history entry.
            const panel = document.getElementById('agentAnswer');
            panel.replaceWith = function (...nodes) {
                Element.prototype.replaceWith.apply(this, nodes);
                void document.scrollingElement.scrollHeight;
            };
            if (!App.nativeChat.receive({channel, revision, action:'send', text:'And then?'})) throw Error('send');
            const start = performance.now();
            do {
                await new Promise(requestAnimationFrame);
                positions.push(scrollY);
            } while (performance.now() - start < 600);
            return positions;
        }""")
        assert page.evaluate("requests") == 2
        assert min(frames) >= frames[0] - 2, frames
        expect(page.locator("#threadAskText")).to_be_in_viewport()
