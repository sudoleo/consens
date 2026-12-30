"""A run told while it works (agent-activity.js tale): what the agent says stays,
one line counts the steps after it, and all of it folds away with the answer.
Built /app and real Firebase UI with isolated HTTP fixtures; no paid calls. The
order of the lines over whole pieces of work is tested in
tests/js/agent-live-flows.test.mjs, here what a reader sees move.
"""
import pytest
from playwright.sync_api import expect
from test_agent_chat_frontend import CATALOG, _choose_mode, _snapshot
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401  (fixture)

STREAM = """() => {
  const original = window.fetch, events = new Map(), encoder = new TextEncoder();
  let controller;
  const emit = (type, data) => controller.enqueue(encoder.encode('event: ' + type + '\\ndata: ' + JSON.stringify(data) + '\\n\\n'));
  const activity = (step, own, kind, data) => { const event = { version: 1, step_id: 'completion:' + step, id: 'completion:' + step + (own[0] === ':' ? '' : '/') + own, kind, ...data };
    events.set(event.id, event); emit('activity', event); };
  window.__run = {
    think: step => activity(step, 'thinks', 'status', { status: 'working', thinking: true }),
    say: (step, text, noted_at) => activity(step, 'note', 'progress', { text, noted_at }),
    letter: step => activity(step, 'note-abc', 'progress', { text: 'Ready.', from_agent: true,
        from_chat: { id: 'pc_x_1', title: 'Fehleranalyse' } }),
    reason: (step, text) => activity(step, 'thinking', 'progress', { text, summary_source: 'provider_summary' }),
    // Words on their way to be the answer, until a step follows them.
    write: text => emit('delta', { text }),
    aside: (step, text) => { activity(step, 'retract', 'status', { status: 'working', clear_response: true }); activity(step, 'note', 'progress', { text }); },
    step: (step, name, status, data = {}) => activity(step, ':call/tool', 'tool', { name, status, ...data }),
    read: (step, note) => activity(step, 'note-' + note.note_id, 'progress', { text: note.text, from_user: true }),
    end: response => { emit('final', { response, chat_id: 'a'.repeat(32), turn_id: 'b'.repeat(32), turn: { id: 'b'.repeat(32), question: 'Bau mir ein Snake-Spiel', status: 'completed',
      execution_mode: 'agent', consensus: response, created_at: '2026-09-20T10:00:00Z', completed_at: '2026-09-20T10:01:13Z',
      agent_activity: [...events.values()], agent_usage: { input_tokens: 500, output_tokens: 100 } } }); controller.close(); },
  };
  window.__notes = [];
  window.fetch = async (url, options) => {
    if (String(url).endsWith('/notes')) { const note = JSON.parse(options.body); window.__notes.push(note);
      return new Response(JSON.stringify({ status: 'added', id: note.note_id }), { headers: { 'Content-Type': 'application/json' } }); }
    if (url !== '/agent') return original(url, options);
    return new Response(new ReadableStream({ start(given) { controller = given;
      options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError'))); } }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
}"""

# In every picture: where each line stands in the window, by its words.
WATCH = """() => { const seen = window.__seen = []; const began = performance.now();
  const look = () => { if (seen !== window.__seen) return;
    const at = {}; const put = (name, node) => { if (node?.getClientRects().length) at[name] = node.getBoundingClientRect().top; };
    for (const node of document.querySelectorAll('.agent-progress:not(.agent-tale-gone *) > :is(.agent-progress-update, .agent-user-message)')) put(node.textContent.slice(0, 12), node);
    document.querySelectorAll('.agent-progress:not(.agent-tale-gone *) > .agent-progress-steps').forEach((node, index) => put('steps' + index, node));
    put('question', document.querySelector('.thread-ask-bubble')); put('answer', document.querySelector('#agentAnswerBody > *'));
    seen.push({ ms: performance.now() - began, y: scrollY, at }); requestAnimationFrame(look); }; look(); }"""
SEEN = "() => { const seen = window.__seen; window.__seen = null; return seen; }"

PLAN = "Ich baue ein kleines **Snake-Spiel** als eine einzige Seite."
FOUND = "Das Spiel läuft. Die Schlange kann noch in sich selbst wenden, das behebe ich jetzt."
REPLY = "Grün passt gut. Ich ändere die Farben, bevor ich weitermache."


def _start(browser, server, width, dark, reduced=False, height=900):
    context, page = _real_firebase_page(browser, server)
    page.set_viewport_size({"width": width, "height": height})
    page.emulate_media(reduced_motion="reduce" if reduced else "no-preference")
    page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
    page.route("**/agent/models", lambda route: _json(route, CATALOG))
    page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32, "execution_mode": "agent"}}))
    page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
    page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark); document.body.classList.toggle('dark-mode', dark); }", dark)
    page.evaluate("() => App.userSettings.set('findings_to_agent', false)")
    _choose_mode(page, "agent")
    page.evaluate(STREAM)
    page.locator("#questionInput").fill("Bau mir ein Snake-Spiel")
    page.locator("#sendButton").click()
    page.wait_for_function("() => { try { window.__run.think(0); return true; } catch { return false; } }")
    return context, page


def _run(page, call, *args):
    page.evaluate(f"args => window.__run.{call}(...args)", list(args))


def _lines(page):
    return page.locator("#agentAnswerActivity .agent-progress > :not(.agent-progress-ghost)").evaluate_all(
        """nodes => nodes.map(node => node.matches('details') ? '[' + node.querySelector('summary').textContent + ']'
          : node.querySelector('.agent-user-message-text')?.textContent || node.textContent.trim())""")


def _still(frames, names):
    """What stood in the first picture keeps its place on the page, which may scroll with the newest line."""
    for name in names:
        tops = [frame["at"][name] + frame["y"] if name in frame["at"] else None for frame in frames]
        assert None not in tops, f"{name} left: {tops}"
        assert max(tops) - min(tops) < 1, f"{name} moved: {tops}"


@pytest.mark.parametrize("width", [390, 1280])
def test_the_first_word_takes_the_place_of_a_single_status(browser, phase4_server, width):
    context, page = _start(browser, phase4_server, width, False)
    try:
        status = page.locator("#agentAnswerActivity > .agent-progress .agent-current-status")
        expect(status).to_be_visible()
        page.wait_for_function("""() => document.querySelector('#agentAnswerActivity .agent-current-status')
          .getAnimations().every(a => a instanceof CSSAnimation || a.playState !== 'running')""")
        top = status.bounding_box()["y"]
        _run(page, "write", "**")
        page.wait_for_function("() => document.getElementById('agentAnswerBody').dataset.markdown === '**'")
        expect(status).to_be_visible()
        _run(page, "write", "Monday** is best. ")
        first = page.locator("#agentAnswerBody p")
        expect(first.locator("strong")).to_have_text("Monday")
        expect(status).not_to_be_visible()
        assert abs(first.bounding_box()["y"] - top) < 1
        _run(page, "end", "**Monday** is best.")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        assert abs(first.bounding_box()["y"] - top) < 1
    finally:
        context.close()


@pytest.mark.parametrize("width,detail,steps", [(1280, False, 32), (1280, True, 1), (1280, True, 32), (390, True, 32), (390, False, 1)])
def test_streamed_note_keeps_its_paragraph_and_last_words(browser, phase4_server, width, detail, steps):
    context, page = _start(browser, phase4_server, width, False, height=844)
    try:
        page.evaluate("""([phone, detail, steps]) => {
          if (phone) document.documentElement.classList.add('native-app', 'native-chat');
          App.userSettings.set('detailed_progress', detail);
          for (let i=0; i<steps; i++) {
            __run.say(i, 'Der vorherige Bericht zu Schritt ' + i + '.');
            __run.step(i, 'vm_exec', 'succeeded', {command:'test ' + i});
          }
          return document.fonts.ready.then(() => {});
        }""", [width == 390, detail, steps])
        text = ("Ich prüfe die **Formatierung**.\n\n" if steps > 1 else "") + (
            "Ich prüfe noch einmal die **letzte Zeile** beim Wechsel von der laufenden Ausgabe zur fertigen Meldung "
            "und messe, ob die Wörter dabei an ihrem Platz bleiben.")
        _run(page, "write", text)
        body = page.locator("#agentAnswerBody")
        expect(body.locator("p").last).to_have_text(text.split("\n\n")[-1].replace("**", ""))
        page.evaluate("""() => {
          const body = document.querySelector('#agentAnswerBody');
          window.__paragraph = body.lastElementChild;
          window.__position = node => {
            const p = node.lastElementChild, word = p.lastChild, range = document.createRange();
            range.setStart(word, word.data.lastIndexOf('Platz bleiben.'));
            range.setEnd(word, word.length);
            const line = range.getBoundingClientRect(), box = p.getBoundingClientRect();
            return [line.x, line.y + scrollY, box.width, box.height, box.y + scrollY];
          };
          window.__before = __position(body);
        }""")
        _run(page, "aside", steps, text)
        expect(body).to_be_empty()
        note = page.locator("#agentAnswerActivity > .agent-progress > .agent-progress-update").last
        expect(note.locator("strong").last).to_have_text("letzte Zeile")
        page.wait_for_function("() => !__paragraph.parentElement?._streamReveal")
        expect(note.locator("p")).to_have_count(text.count("\n\n") + 1)
        assert note.evaluate("node => node.lastElementChild === __paragraph")
        before = page.evaluate("() => __before")
        assert note.evaluate("node => __position(node)") == pytest.approx(before, abs=0.5)
        _run(page, "step", steps, "vm_exec", "running", {"command": "next"})
        expect(page.locator("#agentAnswerActivity .agent-activity-content")).to_contain_text("next")
        assert note.evaluate("node => __position(node)") == pytest.approx(before, abs=0.5)
    finally:
        context.close()


def test_detailed_lines_hold_for_a_split_word_and_yield_to_an_early_tap(browser, phase4_server):
    context, page = _start(browser, phase4_server, 390, False)
    try:
        page.evaluate("""() => {
          App.userSettings.set('detailed_progress', true);
          for (let i=0; i<4; i++) __run.say(i, 'Comparing the alternatives for section ' + (i+1) + '.');
        }""")
        page.wait_for_function("""() => {
          const live = document.querySelector('#agentAnswerActivity > .agent-progress');
          return live?.querySelectorAll('p').length === 4 && live.querySelector('.agent-current-status')
              && live.getAnimations({subtree:true}).every(a => a instanceof CSSAnimation || a.playState !== 'running');
        }""")
        _run(page, "write", "**")
        page.wait_for_function("() => document.getElementById('agentAnswerBody').dataset.markdown === '**'")
        expect(page.locator("#agentAnswerBody")).to_be_empty()
        expect(page.locator("#agentAnswerActivity > .agent-progress .agent-current-status")).to_be_visible()
        # Stop on the first frame even if Playwright's next command is late.
        page.evaluate("""() => {
          const host = document.getElementById('agentAnswerActivity');
          window.__statusTop = host.querySelector('.agent-current-status').getBoundingClientRect().top;
          const animate = Element.prototype.animate;
          Element.prototype.animate = function(frames, options) {
            const motion = animate.call(this, frames, options);
            if (this === host || this.classList.contains('agent-tale-gone')) {
              motion.pause();
              motion.currentTime = 0;
            }
            return motion;
          };
          window.__restoreMotion = () => { Element.prototype.animate = animate; };
        }""")
        _run(page, "write", "Monday** is best. ")
        expect(page.locator("#agentAnswerBody strong")).to_have_text("Monday")
        result = page.evaluate("""() => {
          const host = document.getElementById('agentAnswerActivity');
          const answer = document.getElementById('agentAnswerBody');
          const top = () => answer.getBoundingClientRect().top;
          const first = top();
          const fold = host.getAnimations().find(a => a.effect.getKeyframes().some(f => f.marginBottom));
          if (!fold) return {missing:true};
          fold.currentTime = 16;
          const early = top();
          fold.currentTime = fold.effect.getTiming().duration * .4;
          const before = top();
          host.querySelector('summary').click();
          const after = top();
          __restoreMotion();
          host.getAnimations().forEach(a => a.finish());
          return {status:__statusTop, first, early, before, after, ghost:!!host.querySelector('.agent-tale-gone')};
        }""")
        assert not result.get("missing"), result
        assert abs(result["first"] - result["status"]) < 1, result
        assert 0 < result["first"] - result["early"] < 10, result
        assert result["early"] - result["before"] > 20, result
        assert abs(result["before"] - result["after"]) < 1, result
        assert not result["ghost"], result
        _run(page, "end", "**Monday** is best.")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        expect(page.locator("#agentAnswerActivity > details")).to_have_attribute("open", "")
    finally:
        context.close()


@pytest.mark.parametrize("width,dark,reduced", [(1280, False, False), (390, True, False), (320, False, True)])
def test_a_working_run_tells_what_it_does_and_folds_away_with_its_answer(browser, phase4_server, width, dark, reduced):
    context, page = _start(browser, phase4_server, width, dark, reduced)
    name = f"{width}-{'dark' if dark else 'light'}"
    try:
        _run(page, "say", 0, PLAN)
        _run(page, "step", 0, "vm_write_file", "running", {"path": "snake.html"})
        _run(page, "step", 0, "vm_write_file", "succeeded", {"path": "snake.html"})
        _run(page, "step", 1, "vm_exec", "succeeded", {"command": "npm test"})
        page.wait_for_timeout(1500)
        plain = PLAN.replace("**", "")
        assert _lines(page)[:2] == [plain, "[1 file changed, 1 command]"]
        said = page.locator("#agentAnswerActivity .agent-progress-update")
        expect(said.first.locator("strong")).to_have_text("Snake-Spiel")
        _snapshot(page, f"agent-told-first-{name}")

        # The next words begin as the answer and turn out to be said on the way.
        page.evaluate(WATCH)
        for word in FOUND.split(" "):
            _run(page, "write", word + " ")
            page.wait_for_timeout(25)
        page.wait_for_timeout(500)
        _snapshot(page, f"agent-told-writing-{name}")
        _run(page, "aside", 2, FOUND)
        _run(page, "step", 2, "vm_edit_file", "running", {"path": "snake.html"})
        page.wait_for_timeout(700)
        frames = page.evaluate(SEEN)
        _still(frames, [plain[:12], "steps0", "question"])
        written = [frame["at"]["answer"] for frame in frames if "answer" in frame["at"]]
        stands = [frame["at"][FOUND[:12]] for frame in frames if FOUND[:12] in frame["at"]]
        assert written and max(abs(top - written[-1]) for top in stands) < 1, (written[-1], stands[:3], stands[-1])

        # A message comes in under what stands there; the agent's next words under it.
        field = page.locator("#questionInput")
        if width < 700:
            field.click()
        field.fill("Mach es grün, bitte")
        field.press("Enter")
        expect(page.locator(".agent-user-message-state")).to_be_visible()
        page.wait_for_timeout(900)
        _snapshot(page, f"agent-told-waits-{name}")
        page.evaluate(WATCH)
        _run(page, "write", REPLY)
        page.wait_for_timeout(500)
        state, words = page.locator(".agent-user-message-state").bounding_box(), page.locator("#agentAnswerBody > *").first.bounding_box()
        assert words["y"] - state["y"] - state["height"] >= 12, "the words keep clear of the line under the message"
        _snapshot(page, f"agent-told-waits-writing-{name}")
        _run(page, "step", 2, "vm_edit_file", "succeeded", {"path": "snake.html"})
        page.evaluate("text => window.__run.aside(3, text)", REPLY)
        page.evaluate("() => window.__run.read(3, window.__notes[0])")
        _run(page, "say", 4, "Der Hintergrund ist grün.")
        _run(page, "step", 4, "vm_exec", "running", {"command": "npm run build"})
        page.wait_for_timeout(700)
        _still(page.evaluate(SEEN), [plain[:12], "steps0", FOUND[:12], "Mach es grün"])
        _snapshot(page, f"agent-told-read-{name}")
        assert _lines(page) == [plain, "[1 file changed, 1 command]", FOUND, "Mach es grün, bitte", "[1 file changed]",
                                REPLY, "Der Hintergrund ist grün.", "Building the project…"]
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")

        # The counted line opens to its steps.
        fold = page.locator("#agentAnswerActivity .agent-progress-steps").first
        fold.locator("summary").first.click()
        expect(fold.locator(".agent-vm")).to_have_count(2)
        page.wait_for_timeout(400)
        _snapshot(page, f"agent-told-open-{name}")
        fold.locator("summary").first.click()

        _run(page, "step", 4, "vm_exec", "succeeded", {"command": "npm run build"})
        for index in range(12):
            _run(page, "write", f"Satz {index} der fertigen Antwort. ")
        page.wait_for_timeout(600)
        page.evaluate(WATCH)
        _run(page, "end", "".join(f"Satz {index} der fertigen Antwort. " for index in range(12)))
        page.wait_for_timeout(120)
        _snapshot(page, f"agent-told-folding-{name}")
        page.wait_for_timeout(1200)
        frames = page.evaluate(SEEN)
        tops = [frame["at"]["answer"] for frame in frames if "answer" in frame["at"]]
        steps = [before - after for before, after in zip(tops, tops[1:])]
        assert min(steps) > -1, "the answer only ever rises"
        if not reduced:
            assert max(steps) < (tops[0] - tops[-1]) / 2, f"it glides: {tops}"
        expect(page.locator("#agentAnswerActivity .agent-progress")).to_be_hidden()
        expect(page.locator(".agent-tale-gone")).to_have_count(0)
        _snapshot(page, f"agent-told-done-{name}")
    finally:
        context.close()


@pytest.mark.parametrize("width,at_end", [(1280, True), (1280, False), (390, False)])
def test_many_screens_of_told_work_fold_away_over_an_answer_that_stays_where_it_is_read(browser, phase4_server, width, at_end):
    context, page = _start(browser, phase4_server, width, False)
    try:
        for index in range(24):
            _run(page, "say", index, f"Teil {index} ist fertig. Der nächste baut darauf auf und braucht dieselben Daten.")
            _run(page, "step", index, "vm_exec", "succeeded", {"command": "npm test"})
        page.wait_for_timeout(600)
        page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(300)
        answer = "".join(f"Satz {index} der fertigen Antwort. " for index in range(160))
        _run(page, "write", answer)
        page.wait_for_timeout(1500)
        page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(400)
        if not at_end:
            page.mouse.move(width / 2, 400)
            page.mouse.wheel(0, -260)
            page.wait_for_timeout(500)
        _snapshot(page, f"agent-told-long-{width}")
        page.evaluate(WATCH)
        _run(page, "end", answer)
        page.wait_for_timeout(1200)
        frames = page.evaluate(SEEN)
        _snapshot(page, f"agent-told-long-done-{width}")
        tops = [frame["at"]["answer"] for frame in frames if "answer" in frame["at"]]
        assert len(tops) == len(frames)
        # A reader at the very end follows what comes under the finished answer: its row of buttons.
        row = page.evaluate("""() => { const text = document.querySelector('#agentAnswerBody').getBoundingClientRect().bottom;
          return Math.max(...[...document.querySelectorAll('#agentAnswer *')].map(node => node.getBoundingClientRect().bottom)) - text; }""")
        assert max(tops) - min(tops) < (row + 24 if at_end else 2), (row, tops[0], tops[-1])
        assert frames[0]["y"] - frames[-1]["y"] > 900, "the page went back by what was folded away"
        # Nothing was left behind: the question is a normal scroll away.
        page.evaluate("() => window.scrollTo(0, 0)")
        expect(page.locator(".thread-ask-bubble").first).to_be_in_viewport()
    finally:
        context.close()


@pytest.mark.parametrize("width,dark", [(1280, False), (390, True)])
def test_a_stopped_run_keeps_what_was_said(browser, phase4_server, width, dark):
    context, page = _start(browser, phase4_server, width, dark)
    name = f"{width}-{'dark' if dark else 'light'}"
    try:
        _run(page, "say", 0, PLAN)
        _run(page, "step", 0, "vm_write_file", "succeeded", {"path": "snake.html"})
        _run(page, "step", 1, "vm_exec", "succeeded", {"command": "npm test"})
        _run(page, "say", 2, FOUND)
        _run(page, "step", 2, "vm_exec", "running", {"command": "npm run build"})
        page.wait_for_timeout(900)
        _snapshot(page, f"agent-told-before-stop-{name}")
        page.locator("#sendButton").click()
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")
        page.wait_for_timeout(700)
        _snapshot(page, f"agent-told-stopped-{name}")
        # The way there folds away; what the agent said last stands in the answer's place.
        history = page.locator("#agentAnswer .agent-activity").first
        expect(history).not_to_have_attribute("open", "")
        expect(page.locator("#agentAnswer .agent-user-messages > :visible")).to_have_text([FOUND])
        # Opened, everything that was said is there, each once.
        history.locator("summary").first.click()
        said = history.locator(".agent-activity-content > .is-said:visible")
        expect(said).to_have_text([PLAN.replace("**", ""), FOUND])
        expect(page.locator("#agentAnswer .agent-user-messages > :visible")).to_have_count(0)
        _snapshot(page, f"agent-told-stopped-open-{name}")
    finally:
        context.close()
