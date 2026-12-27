"""Real built chat: send, stream, reading interruption and view ownership."""
import json
import os
from pathlib import Path
import re
import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server, _real_firebase_page, _json
from test_agent_chat_frontend import CATALOG, _choose_mode, _snapshot


@pytest.mark.parametrize('width,history_open,at_end,reduced', [
    (1440, False, False, False), (1440, True, True, False),
    (390, False, True, False), (390, True, False, False), (320, False, False, True),
])
def test_agent_review_and_completion_keep_visible_answer_still(browser, phase4_server, width, history_open, at_end, reduced):
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({'width': width, 'height': 800})
        page.emulate_media(reduced_motion='reduce' if reduced else 'no-preference')
        page.route('**/user_status', lambda r: _json(r, {'tier': 'pro', 'is_pro': True, 'agent_access': True}))
        page.route('**/agent/models', lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await __switchE2EUser('account-a'); }")
        _choose_mode(page, 'agent')
        page.evaluate("""() => {
          window.__fixedAnswer = Array.from({length:45}, (_, i) =>
            `Paragraph ${i}. This is the completed answer. Its checked text must remain readable while the progress area changes.`).join('\\n\\n');
          window.__stableRun = App.runRegistry.create({question:'Compare the alternatives', config:{executionMode:'agent'}});
          App.runRegistry.update(__stableRun.runId, run => {
            run.status = 'running'; run.phase = 'answers'; run.consensus.status = 'streaming';
            run.consensus.streamText = __fixedAnswer;
            run.metadata.agentActivity = [
              {id:'progress', kind:'progress', text:'I compare the alternatives and examine their different assumptions.'},
              {id:'comparison', kind:'tool', name:'compare_models', status:'succeeded'},
              {id:'writing', kind:'status', status:'responding'},
            ];
          });
          App.composer.collapse({force:true});
        }""")
        expect(page.locator('#agentAnswerBody p')).to_have_count(45)
        if history_open:
            page.locator('#agentAnswerActivity > details > summary').click()
        page.wait_for_timeout(400)
        if at_end:
            # At the end by hand: "Latest message" during a run would follow
            # the answer from here on (chat-scroll.js attach).
            page.evaluate('() => scrollTo({top: document.documentElement.scrollHeight, behavior: "instant"})')
            page.wait_for_function('() => document.documentElement.scrollHeight - innerHeight - scrollY < 3')
        else:
            page.evaluate("""() => {
              dispatchEvent(new WheelEvent('wheel', {deltaY:-100}));
              document.querySelectorAll('#agentAnswerBody p')[20].scrollIntoView({block:'center', behavior:'instant'});
            }""")
        page.wait_for_timeout(500)
        page.evaluate("""atEnd => {
          const paragraphs = document.querySelectorAll('#agentAnswerBody p');
          window.__readingIndex = atEnd ? paragraphs.length - 1 : 20;
          window.__readingText = paragraphs[__readingIndex].textContent;
          window.__readingTop = () => {
            const node = document.querySelectorAll('#agentAnswerBody p')[__readingIndex];
            if (!node || node.textContent !== __readingText) throw new Error('Reading paragraph disappeared or changed');
            return node.getBoundingClientRect().top;
          };
        }""", at_end)
        assert page.locator('#agentAnswerActivity').bounding_box()['y'] + page.locator('#agentAnswerActivity').bounding_box()['height'] < 0
        for stage in ['review', 'checked', 'finished', 'late_usage']:
            samples = page.evaluate("""stage => new Promise(resolve => {
              const samples = [__readingTop()];
              App.runRegistry.update(__stableRun.runId, run => {
                if (stage === 'review') run.metadata.agentActivity.push(
                  {id:'review-progress', kind:'progress', text:'The models disagree on some assumptions. I check the answer against the available comparison results.'},
                  {id:'judge', kind:'tool', name:'judge_answer', status:'running'});
                if (stage === 'checked') run.metadata.agentActivity.find(e => e.id === 'judge').status = 'succeeded';
                if (stage === 'finished') {
                  run.consensus.text = run.consensus.streamText;
                  run.consensus.status = 'complete'; run.phase = 'done';
                }
                if (stage === 'late_usage') run.metadata.agentUsage = {input_tokens:500, output_tokens:100};
              });
              if (stage === 'finished') App.runRegistry.setStatus(__stableRun.runId, 'succeeded');
              const start = performance.now();
              function sample() {
                samples.push(__readingTop());
                if (performance.now() - start < 550) requestAnimationFrame(sample);
                else resolve(samples);
              }
              requestAnimationFrame(sample);
            })""", stage)
            assert max(samples) - min(samples) < 3, (stage, samples)
        expect(page.locator('#agentAnswerActivity > details')).not_to_have_attribute('open', '')
        expect(page.locator('#agentAnswerActivity .agent-progress')).not_to_be_visible()
        assert page.locator('#agentAnswerBody').inner_text() == page.evaluate('__fixedAnswer')
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("width,reduced", [(1280, False), (390, False), (390, True)])
def test_agent_follows_new_messages_until_the_reader_scrolls(browser, phase4_server, width, reduced):
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": 800})
        page.emulate_media(reduced_motion="reduce" if reduced else "no-preference")
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          window.__replyCount = 0;
          window.streamSSERequest = async (_url, body, signal, handlers) => {
            if (window.__replyCount++) {
              window.__streamHandlers = handlers;
              return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {once:true}));
            }
            const text = Array.from({length:45}, (_, i) => `Paragraph ${i}. An earlier answer with enough material to read.`).join('\\n\\n');
            handlers.delta.append(text);
            return {ok:true, data:{chat_id:'a'.repeat(32), turn_id:'b'.repeat(32), response:text,
              turn:{id:'b'.repeat(32), question:body.question, consensus:text, status:'completed', execution_mode:'agent', sources:[], model_answers:{},
                agent_settings:{model_id:body.model_id,label:'DeepSeek V4.1 Flash'}},
              bookmark_meta:{id:body.bookmark_id,title:body.question,query:body.question,mode:'Agent',has_consensus:true}}};
          };
          window.__askTop = () => document.getElementById('threadAsk').getBoundingClientRect().top;
        }""")
        page.locator("#questionInput").fill("First message")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        reached_end = "() => document.documentElement.scrollHeight - innerHeight - scrollY < 3"
        page.wait_for_function("() => scrollY > 500 && document.querySelectorAll('#agentAnswerBody p').length === 45")
        page.wait_for_function(reached_end)
        expect(page.locator(".chat-scroll-latest")).to_be_hidden()

        # Sending from earlier in the history resumes following.
        page.mouse.move(width // 2, 200)
        page.mouse.wheel(0, -900)
        page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY > 500")
        page.evaluate("""() => { const input = document.getElementById('questionInput'); input.value = 'Next message';
          window.__sending = App.agentChat.send(); }""")
        page.wait_for_function("() => !!window.__streamHandlers")
        page.wait_for_function("""() => scrollY > 500 && !document.body.classList.contains('chat-scroll-following')
          && document.documentElement.scrollHeight - innerHeight - scrollY < 3""")
        assert page.evaluate("document.getElementById('threadAskText').textContent").startswith("Next message")
        assert page.evaluate("__askTop()") > 400
        # A pause before the reply lasts until its first words arrive.
        page.mouse.wheel(0, -500)
        page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY > 300")
        page.evaluate("__streamHandlers.delta.append('Short answer.')")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Short answer.")
        page.wait_for_function("() => document.documentElement.scrollHeight - innerHeight - scrollY < 3")
        assert page.evaluate("""() => {
          const gap = document.querySelector('.chat-input-container').getBoundingClientRect().top
            - document.querySelector('#agentAnswerBody').getBoundingClientRect().bottom;
          return gap >= 0 && gap < 180;
        }""")
        # A long answer keeps going past the question without pressing Latest.
        page.evaluate("__streamHandlers.delta.append(Array.from({length:35}, (_, i) => `New answer ${i}. Text for the current turn.`).join('\\n\\n'))")
        page.wait_for_function("() => document.getElementById('agentAnswerBody').textContent.includes('New answer 34')")
        page.wait_for_function(reached_end)
        assert page.evaluate("__askTop()") < 0
        latest = page.locator(".chat-scroll-latest")
        expect(latest).to_be_hidden()
        page.mouse.wheel(0, -500)
        expect(latest).to_be_visible()
        box = latest.bounding_box()
        assert 0 <= box["x"] and box["x"] + box["width"] <= width
        capture = Path("test-results/chat-scroll")
        capture.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(capture / f"paused-{width}-{reduced}.png"))
        # "Latest message" goes to the end as it was when pressed; text that
        # still lands during the jump may leave it within the near-end band.
        # The eased jump enters that band before it ends, so wait for the
        # jump itself to finish before measuring stillness.
        await_bottom = """() => document.documentElement.scrollHeight - innerHeight - scrollY < 81
          && !document.body.classList.contains('chat-scroll-following')"""
        latest.click()
        page.wait_for_function(await_bottom)
        expect(latest).not_to_be_visible()
        if width < 1100:
            assert page.evaluate("document.activeElement.id !== 'questionInput'")
        # Pressed while the answer is still written: from here on the window
        # stays at its end, and the way there is not offered meanwhile.
        expect(page.locator("body")).to_have_class(re.compile(r"\bchat-scroll-attached\b"))
        page.evaluate("__streamHandlers.delta.append('\\n\\n' + 'Additional material.\\n\\n'.repeat(20))")
        page.wait_for_function("() => document.getElementById('agentAnswerBody').textContent.split('Additional material.').length > 20")
        page.wait_for_function(reached_end)
        expect(latest).not_to_be_visible()
        # The reader scrolls up: nothing follows any more, and the way to the
        # end is offered again.
        page.mouse.move(width / 2, 300)
        page.mouse.wheel(0, -400)
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-attached')")
        page.wait_for_timeout(300)
        before = page.evaluate("scrollY")
        page.evaluate("__streamHandlers.delta.append('\\n\\n' + 'Later material.\\n\\n'.repeat(20))")
        page.wait_for_function("() => document.getElementById('agentAnswerBody').textContent.split('Later material.').length > 20")
        page.wait_for_timeout(600)
        assert abs(page.evaluate("scrollY") - before) < 3
        expect(latest).to_be_visible()
        latest.focus()
        latest.press("Enter")
        page.wait_for_function(await_bottom)
        expect(page.locator("#questionInput")).to_be_focused()

        page.evaluate("App.runRegistry.clearVisible()")
        before = page.evaluate("scrollY")
        page.evaluate("__streamHandlers.delta.append('\\n\\nA late background message.')")
        page.wait_for_timeout(500)
        assert abs(page.evaluate("scrollY") - before) < 3
        expect(latest).not_to_be_visible()
        assert not errors
    finally:
        context.close()


# A later question stands at the end of the page. The live lines are 20.8px
# tall and grow in a height motion; with a reserve in whole pixels the end of
# the page followed their fraction, and whenever it rounded a pixel lower the
# browser pulled the chat 1px down, and back with the next line (the chat
# jiggled as reasoning came in).
@pytest.mark.parametrize("width,height,scale", [(1280, 900, 1), (1536, 730, 1.25), (390, 800, 3)])
def test_reasoning_lines_at_the_end_of_the_page_keep_the_chat_still(browser, phase4_server, width, height, scale):
    class Scaled:
        def new_context(self, **options):
            return browser.new_context(device_scale_factor=scale, **options)

    context, page = _real_firebase_page(Scaled(), phase4_server)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(reduced_motion="no-preference")
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        # The production SSE parser: a first answer, then a run that stays open.
        page.evaluate("""() => {
          const original = window.fetch;
          let calls = 0;
          window.fetch = async (url, options) => {
            if (url !== '/agent') return original(url, options);
            const body = JSON.parse(options.body || '{}');
            if (!calls++) {
              const text = Array.from({length:30}, (_, i) => `Paragraph ${i}. An earlier answer with enough material to read.`).join('\\n\\n');
              const final = {response:text, chat_id:'a'.repeat(32), turn_id:'b'.repeat(32),
                turn:{id:'b'.repeat(32), question:body.question, consensus:text, status:'completed', execution_mode:'agent',
                  sources:[], model_answers:{}, agent_settings:{model_id:body.model_id, label:'DeepSeek V4.1 Flash'}}};
              return new Response('event: final\\ndata: ' + JSON.stringify(final) + '\\n\\n', {headers:{'Content-Type':'text/event-stream'}});
            }
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({ start(controller) {
              window.__emitAgent = event => controller.enqueue(encoder.encode('event: activity\\ndata: ' + JSON.stringify(event) + '\\n\\n'));
              options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')));
            }}), {headers:{'Content-Type':'text/event-stream'}});
          };
        }""")
        page.locator("#questionInput").fill("First message")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        page.wait_for_timeout(500)
        page.locator("#questionInput").fill("Is a heat pump worth it in an old building?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => !!window.__emitAgent")
        expect(page.locator("#agentAnswerActivity .agent-progress .agent-current-status")).to_have_text("Analyzing your message…")
        # The page ends right below the live status.
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-following')")
        page.wait_for_timeout(400)
        assert page.evaluate("document.documentElement.scrollHeight - innerHeight - scrollY") < 2
        page.evaluate("""() => {
          window.__frames = [];
          window.__ends = [];
          const tick = () => {
            __frames.push([scrollY, document.getElementById('threadAsk').getBoundingClientRect().top]);
            if (!window.__stop) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }""")
        chunks = ["**Assessing the question**\n\n", "I need to weigh the running costs of a heat pump in an old building",
                  " against the upfront price.", " The insulation matters most here.", "\n\n**Checking the numbers**\n\n",
                  "Typical seasonal performance in older homes is lower,", " around 2.5 to 3.",
                  " That still beats gas at current prices."]
        for chunk in chunks:
            page.evaluate("""chunk => window.__emitAgent({version:1, step_id:'completion:0', kind:'reasoning', id:'r1',
              format:'summary', text:chunk, append:true})""", chunk)
            # Past the height motion and the cross-fade of a changed line.
            page.wait_for_timeout(450)
            page.evaluate("""() => __ends.push(document.querySelector('.chat-scroll-reserve').getBoundingClientRect().bottom + scrollY)""")
        # The calm view has one line: while the agent thinks,
        # the status line is its newest heading, each standing its four
        # seconds. The frames run on until the last one has faded in.
        expect(page.locator("#agentAnswerActivity .agent-progress .agent-current-status")).to_have_text("Checking the numbers")
        page.wait_for_timeout(450)
        page.evaluate("""() => __ends.push(document.querySelector('.chat-scroll-reserve').getBoundingClientRect().bottom + scrollY)""")
        frames = page.evaluate("() => { window.__stop = true; return __frames; }")
        # Not a pixel, in any frame: neither the scroll offset nor the question.
        assert len({scroll for scroll, _ in frames}) == 1, frames
        assert max(top for _, top in frames) - min(top for _, top in frames) < .01, frames
        # The end of the page stays where it was at rest, whatever the lines' fraction.
        ends = page.evaluate("__ends")
        assert max(ends) - min(ends) < 1 / 32, ends
        assert not errors
    finally:
        context.close()


# A long run has taller moments that pass: a command's output open while it
# runs, the activity opened once to look back. Each held its height to the
# end of the run, and under the turn lay a screen of white to scroll into
# (a run with a plan and 39 steps; measured 36px after a
# command's output, 778px after the activity was opened and closed again).
def test_a_taller_moment_of_a_working_run_leaves_no_white_to_scroll_into(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": 1280, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          const original = window.fetch;
          let calls = 0;
          window.fetch = async (url, options) => {
            if (url !== '/agent') return original(url, options);
            const body = JSON.parse(options.body || '{}');
            if (!calls++) {
              const text = Array.from({length:30}, (_, i) => `Paragraph ${i}. An earlier answer with enough material to read.`).join('\\n\\n');
              const final = {response:text, chat_id:'a'.repeat(32), turn_id:'b'.repeat(32),
                turn:{id:'b'.repeat(32), question:body.question, consensus:text, status:'completed', execution_mode:'agent',
                  sources:[], model_answers:{}, agent_settings:{model_id:body.model_id, label:'DeepSeek V4.1 Flash'}}};
              return new Response('event: final\\ndata: ' + JSON.stringify(final) + '\\n\\n', {headers:{'Content-Type':'text/event-stream'}});
            }
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({ start(controller) {
              window.__emitAgent = event => controller.enqueue(encoder.encode('event: activity\\ndata: ' + JSON.stringify(event) + '\\n\\n'));
              options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')));
            }}), {headers:{'Content-Type':'text/event-stream'}});
          };
        }""")
        page.locator("#questionInput").fill("First message")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        page.wait_for_timeout(500)
        page.locator("#questionInput").fill("Good so far, can you add pictures?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => !!window.__emitAgent")
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-following')")
        page.wait_for_timeout(400)
        # What lies below the window: the turn fits it, so nothing.
        below = "() => document.documentElement.scrollHeight - innerHeight - scrollY"
        assert page.evaluate(below) < 2
        output = "\n".join(f"saved slide {n}" for n in range(14))
        note = "I render the charts, check each slide in the PDF and compare the layout with the plan. " * 3
        for i in range(1, 13):
            # The agent's words before each command: whole in the history.
            page.evaluate("event => window.__emitAgent(event)", {
                "version": 1, "step_id": f"completion:{i}", "id": f"completion:{i}/note", "kind": "progress", "text": note})
            command = f"cd /home/agent/chats/slides && python3 make_charts.py # {i}"
            for status in ["running", "succeeded"]:
                page.evaluate("event => window.__emitAgent(event)", {
                    "version": 1, "step_id": f"tool:{i}", "id": f"tool:{i}/tool", "kind": "tool", "name": "vm_exec",
                    "status": status, "command": command, "output": output,
                    **({"exit_code": 0, "duration_ms": 6000} if status == "succeeded" else {})})
                page.wait_for_timeout(450)
            expect(page.locator("#agentAnswerActivity .agent-vm[data-tool='vm_exec']").last).not_to_have_attribute("open", "")
            # A status line can still be gliding into view.
            page.wait_for_function(f"() => ({below})() < 2", timeout=2500)
            assert page.locator(".chat-scroll-reserve").evaluate("el => el.offsetHeight") <= 64, i
        # The head of all that was told stands screens above by now.
        summary = page.locator("#agentAnswerActivity > details > summary")
        summary.scroll_into_view_if_needed()
        page.wait_for_timeout(300)
        top = page.evaluate("scrollY")
        summary.click()
        page.wait_for_timeout(500)
        # The whole history is taller than the window.
        assert page.evaluate(below) > 100
        summary.click()
        page.wait_for_timeout(500)
        # The reader never moved, and the page ends with the window again.
        assert page.evaluate("scrollY") == top
        assert page.locator(".chat-scroll-reserve").evaluate("el => el.offsetHeight") <= 64
        page.evaluate("() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })")
        page.evaluate("""() => window.__emitAgent({version:1, step_id:'completion:5', id:'completion:5/r', kind:'reasoning',
          format:'summary', text:'Checking the slides.', append:true})""")
        page.wait_for_timeout(450)
        assert page.evaluate(below) < 2
        assert not errors
    finally:
        context.close()


# Full-HD windows with a bookmarks bar: the question lands at a fractional
# position (292.625px), where the reserve and the page height used to swap
# 1px every frame and the scrollbar flickered for the whole run.
@pytest.mark.parametrize("height", [929, 1009])
def test_a_live_short_turn_keeps_the_page_height_still(browser, phase4_server, height):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": 1920, "height": height})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          window.streamSSERequest = (_url, _body, signal, handlers) => {
            window.__streamHandlers = handlers;
            return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {once:true}));
          };
        }""")
        page.locator("#questionInput").fill("Is a heat pump worth it in an old building? " * 3)
        page.locator("#sendButton").click()
        page.wait_for_function("() => !!window.__streamHandlers")
        page.wait_for_timeout(800)
        samples = page.evaluate("""() => new Promise(resolve => {
          const out = [];
          const tick = () => { out.push([document.scrollingElement.scrollHeight, document.querySelector('.container').style.minHeight]);
            out.length < 60 ? requestAnimationFrame(tick) : resolve(out); };
          requestAnimationFrame(tick);
        })""")
        assert len({tuple(s) for s in samples}) == 1, samples[:6]
        # A short turn fits the window: nothing to scroll, so no scrollbar.
        assert samples[0][0] == height
    finally:
        context.close()


# Chrome brings the caret of the sticky composer into view as if it stood at
# the page's end, 42px down per key, and reports the move only in the frame.
# Fast keys share a frame; the second one once kept the moved place, and a
# reader further up the chat slid down with every such pair.
def test_typing_fast_in_the_composer_keeps_a_reader_further_up_still(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.set_viewport_size({"width": 1440, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/api/my/memory", lambda r: _json(r, {"memory": {"content": "", "revision": 0}}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          window.streamSSERequest = async (_url, body, _signal, handlers) => {
            const text = Array.from({length:60}, (_, i) => `Paragraph ${i}. An earlier answer with enough material to read.`).join('\\n\\n');
            handlers.delta.append(text);
            return {ok:true, data:{chat_id:'a'.repeat(32), turn_id:'b'.repeat(32), response:text,
              turn:{id:'b'.repeat(32), question:body.question, consensus:text, status:'completed', execution_mode:'agent', sources:[], model_answers:{},
                agent_settings:{model_id:body.model_id,label:'DeepSeek V4.1 Flash'}},
              bookmark_meta:{id:body.bookmark_id,title:body.question,query:body.question,mode:'Agent',has_consensus:true}}};
          };
        }""")
        page.locator("#questionInput").fill("First message")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        page.wait_for_function("() => scrollY > 1200 && document.scrollingElement.scrollHeight - innerHeight - scrollY < 3")
        page.mouse.move(700, 300)
        page.mouse.wheel(0, -900)
        page.wait_for_function("() => document.scrollingElement.scrollHeight - innerHeight - scrollY > 500")
        page.locator("#questionInput").click()
        page.wait_for_timeout(200)
        start = page.evaluate("scrollY")
        assert 0 < start < page.evaluate("document.scrollingElement.scrollHeight - innerHeight - 200")
        page.evaluate("""() => {
          window.__moved = [];
          window.__hintChanges = [];
          const field = document.getElementById('questionInput');
          new MutationObserver(changes => __hintChanges.push(...changes.map(c => c.attributeName)))
            .observe(field, {attributes:true, attributeFilter:['placeholder','aria-disabled','disabled']});
          const tick = () => {
            if (scrollY !== window.__start) __moved.push(scrollY);
            if (!window.__stop) requestAnimationFrame(tick);
          };
          window.__start = scrollY;
          requestAnimationFrame(tick);
        }""")
        page.keyboard.type("kannst du diese aussage mit bildern belegen?")
        page.wait_for_timeout(300)
        page.evaluate("window.__stop = true")
        assert page.evaluate("__moved") == []
        assert page.evaluate("__hintChanges") == []
        assert page.evaluate("scrollY") == start
        assert page.locator("#questionInput").input_value() == "kannst du diese aussage mit bildern belegen?"
        assert not errors
    finally:
        context.close()


# Every picture from Send on: where the page stands and how the message shows.
WATCH = """selector => { const seen = window.__seen = []; let began = null;
  addEventListener('keydown', () => { began ??= performance.now(); }, {capture: true, once: true});
  const look = () => { if (seen !== window.__seen) return;
    if (began !== null) { const node = [...document.querySelectorAll(selector)].at(-1), box = node?.getClientRects().length ? node.getBoundingClientRect() : null;
      seen.push({ at: Math.round(performance.now() - began), y: scrollY, top: box?.top ?? null, bottom: box?.bottom ?? null,
        seen: node ? Number(getComputedStyle(node).opacity) : 0, field: document.querySelector('.chat-input-container').getBoundingClientRect().top }); }
    requestAnimationFrame(look); }; look(); }"""


def _went(page, name, longest):
    """The way to the message: how long, one direction, and in sight at its end."""
    seen = page.evaluate("() => { const seen = window.__seen; window.__seen = null; return seen; }")
    if os.environ.get("AGENT_SCREENSHOTS"):
        target = Path(os.environ["AGENT_SCREENSHOTS"])
        target.mkdir(parents=True, exist_ok=True)
        (target / f"{name}.json").write_text(json.dumps(seen))
    ways = [(before, after) for before, after in zip(seen, seen[1:]) if abs(after["y"] - before["y"]) >= .5]
    assert ways and all(after["y"] > before["y"] for before, after in ways), f"one way down: {[frame['y'] for frame in seen]}"
    # Ways that follow one another without a rest are one motion.
    assert ways[-1][1]["at"] - ways[0][0]["at"] <= longest, [(frame["at"], frame["y"]) for _, frame in ways]
    assert len(ways) == 1 or max(after[0]["at"] - before[1]["at"] for before, after in zip(ways, ways[1:])) <= 100, "no second jerk"
    shows = next(frame["at"] for frame in seen if frame["bottom"] is not None and frame["seen"] > .5
                 and 0 <= frame["top"] and frame["bottom"] <= frame["field"])
    assert shows <= 450, f"in sight after {shows} ms"
    assert seen[-1]["seen"] == 1 and 0 <= seen[-1]["top"] and seen[-1]["bottom"] <= seen[-1]["field"], seen[-1]
    return seen


@pytest.mark.parametrize("width", [1280, 390])
def test_a_message_sent_from_far_up_takes_the_chat_to_it_once(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({"width": width, "height": 800})
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True, "limit": 500}))
        page.route("**/usage", lambda r: _json(r, {"tier": "pro", "is_pro": True, "remaining": 500, "total_limit": 500}))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
        page.route("**/notes", lambda r: _json(r, {"status": "added", "id": r.request.post_data_json["note_id"]}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        page.evaluate("""() => {
          window.__turns = 0;
          window.streamSSERequest = async (_url, body, signal, handlers) => {
            const turn = String(++window.__turns).repeat(32);
            const done = text => ({ok:true, data:{chat_id:'a'.repeat(32), turn_id:turn, response:text,
              turn:{id:turn, question:body.question, consensus:text, status:'completed', execution_mode:'agent', sources:[], model_answers:{},
                agent_settings:{model_id:body.model_id,label:'DeepSeek V4.1 Flash'}},
              bookmark_meta:{id:body.bookmark_id,title:body.question,query:body.question,mode:'Agent',has_consensus:true}}});
            if (window.__turns === 1) {
              const text = Array.from({length:80}, (_, i) => `Paragraph ${i}. An earlier answer with enough material to read.`).join('\\n\\n');
              handlers.delta.append(text);
              return done(text);
            }
            window.__run = handlers;
            handlers.activity.receive({version:1, step_id:'completion:0', id:'completion:0/status', kind:'status', status:'working', text:'Working'});
            handlers.activity.receive({version:1, step_id:'completion:0', id:'completion:0:call/tool', kind:'tool', name:'web_search', status:'running'});
            return new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {once:true}); });
          };
        }""")
        field = page.locator("#questionInput")
        field.fill("First message")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        field.fill("Look at the rates")
        field.press("Enter")
        expect(page.locator("#agentAnswerActivity .agent-progress")).to_be_visible()

        page.wait_for_timeout(600)
        page.mouse.move(width // 2, 200)
        page.mouse.wheel(0, -20000)
        page.wait_for_function("() => scrollY < 3 && !document.body.matches('.chat-scroll-following, .chat-scroll-attached')")
        field.fill("Only the 2026 figures")
        page.wait_for_timeout(300)
        assert page.evaluate("document.documentElement.scrollHeight - innerHeight") > 2400
        page.evaluate(WATCH, ".agent-progress > .agent-user-message")
        field.press("Enter")
        page.wait_for_timeout(1200)
        _went(page, f"send-far-up-{width}", 330)
        expect(page.locator("#agentQueue")).to_be_hidden()
        expect(page.locator(".chat-scroll-latest")).to_be_hidden()
        _snapshot(page, f"send-far-up-{width}")

        # Read, and the run goes on: the chat stays, and so does the message.
        where = "() => [scrollY, document.querySelector('.agent-user-message').getBoundingClientRect().top]"
        stood = page.evaluate(where)
        page.evaluate("""() => { const [note] = App.runRegistry.visible().metadata.queue;
          __run.activity.receive({version:1, step_id:'completion:1', id:`completion:1/note-${note.noteId}`, kind:'progress', text:note.text, from_user:true});
          __run.activity.receive({version:1, step_id:'completion:1', id:'completion:1:call/tool', kind:'tool', name:'web_search', status:'running'}); }""")
        expect(page.locator(".agent-user-message-state")).to_have_count(0)
        page.wait_for_timeout(600)
        assert all(abs(now - before) <= 1 for now, before in zip(page.evaluate(where), stood))
    finally:
        context.close()
