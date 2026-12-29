"""The field's geometry while switching chats, folding rows and resizing the input."""
import pytest

from test_first_frame import _context, _routes, _settled, phase4_server  # noqa: F401
from test_model_answer_reader import seed_insights


def test_empty_phone_field_reverses_at_the_painted_position(browser, phase4_server):
    context = _context(browser, 390, 844, mobile=True)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        samples = page.evaluate("""() => {
          const box = document.querySelector('.chat-input-container');
          const starters = document.querySelector('.composer-starters');
          function position() {
            const text = questionInput.getBoundingClientRect();
            return [box.getBoundingClientRect().top, starters.getBoundingClientRect().top,
                    text.left + parseFloat(getComputedStyle(questionInput).paddingLeft),
                    text.top + text.height / 2, attachTrigger.getBoundingClientRect().top,
                    sendButton.getBoundingClientRect().top];
          }
          const samples = [position()];
          for (let i = 0; i < 4; i++) {
            if (i % 2) App.composer.collapse({force: true});
            else App.composer.expand();
            for (const fraction of [0, .3]) {
              for (const node of [box, questionInput]) for (const a of node.getAnimations()) {
                if (a.transitionProperty || a.animationName) continue;
                a.pause();
                a.currentTime = a.effect.getTiming().duration * fraction;
              }
              samples.push(position());
            }
          }
          return samples;
        }""")
        for i in range(1, len(samples), 2):
            before, start, part = samples[i - 1:i + 2]
            assert start == pytest.approx(before, abs=.1)
            assert part[4:] == pytest.approx(samples[0][4:], abs=.1)
            assert part[1] - start[1] == pytest.approx(part[0] - start[0], abs=.1)
            assert 1 < samples[0][0] - part[0] < 39
    finally:
        context.close()


def test_phone_input_and_incoming_plan_can_move_at_the_same_time(browser, phase4_server):
    context = _context(browser, 390, 844, mobile=True)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        samples = page.evaluate("""async () => {
          const box = document.querySelector('.chat-input-container');
          const frame = () => new Promise(requestAnimationFrame);
          const moving = () => box.getAnimations({subtree: true}).filter(a => !a.transitionProperty && !a.animationName);
          const at = (animation, fraction) => {
            animation.pause();
            animation.currentTime = animation.effect.getTiming().duration * fraction;
          };
          const position = () => [box.getBoundingClientRect().top, sendButton.getBoundingClientRect().top];
          exitHeroMode();
          await frame();
          for (const a of moving()) a.finish();
          await frame();
          App.planBar.follow({key: 'turn', running: true, events: []});
          const samples = [];
          for (const opening of [true, false]) {
            const start = position();
            if (opening) App.composer.expand();
            else App.composer.collapse({force: true});
            const field = moving();
            for (const a of field) at(a, .3);
            App.planBar.follow({key: 'turn', running: opening,
              events: [{kind: 'tool', version: 1, name: 'update_plan', id: 'list', status: 'succeeded',
                items: [{content: 'Measure', status: 'in_progress'}]}]});
            const rows = moving().filter(a => a.effect.target === planBar);
            for (const a of rows) at(a, .5);
            for (const a of field) at(a, .999);
            const edge = position();
            for (const a of field) a.finish();
            await frame();
            const landed = position();
            for (const a of rows) a.finish();
            await frame();
            samples.push({start, edge, landed, end: position()});
          }
          return samples;
        }""")
        for sample in samples:
            assert abs(sample["start"][0] - sample["end"][0]) > 75
            assert sample["edge"] == pytest.approx(sample["landed"], abs=.2)
            assert sample["start"][1] == pytest.approx(sample["landed"][1], abs=.2)
    finally:
        context.close()


@pytest.mark.parametrize("mobile", [False, True], ids=["desktop", "phone"])
def test_plan_and_helpers_join_and_leave_the_field_without_a_last_frame_step(browser, phase4_server, mobile):
    context = _context(browser, 390 if mobile else 1440, 844 if mobile else 900, mobile=mobile)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        result = page.evaluate("""async () => {
          const box = document.querySelector('.chat-input-container');
          const top = () => box.getBoundingClientRect().top;
          const motions = node => node.getAnimations().filter(a => !a.transitionProperty && !a.animationName);
          const at = (animations, fraction) => {
            for (const a of animations) {
              a.pause();
              a.currentTime = a.effect.getTiming().duration * fraction;
            }
          };
          const frame = () => new Promise(requestAnimationFrame);
          const finish = async animations => {
            for (const a of animations) a.finish();
            await frame();
          };
          const plan = running => App.planBar.follow({key: 'turn', running,
            events: [{kind: 'tool', version: 1, name: 'update_plan', id: 'list', status: 'succeeded',
              items: [{content: 'Measure', status: 'in_progress'}]}]});
          window.exitHeroMode();
          await frame();
          const moving = [...motions(box.parentElement), ...motions(box), ...motions(questionInput)];
          at(moving, .98);
          const empty = top();
          plan(true);
          const standing = top();
          await finish(moving);
          const landed = top();
          const toggle = planBar.querySelector('.helper-bar-line');
          toggle.click();
          await finish(motions(planBar));
          toggle.click();
          const folding = motions(planBar);
          at(folding, .2);
          const list = planBar.querySelector('.helper-bar-list');
          const clipped = !list.hidden && list.inert;
          await finish(folding);
          const helpers = running => App.helperBar.follow({key: 'turn', device: 'd'.repeat(16), running,
            events: [{kind: 'tool', name: 'delegate', id: 'help', status: 'running',
              helpers: [{id: 'a'.repeat(32), state: 'running', provider: 'claude', title: 'Review', label: 'Claude',
                since: new Date().toISOString()}]}]});
          helpers(true);
          const both = top();
          plan(false);
          helpers(false);
          const away = [...motions(helperBar), ...motions(planBar)];
          at(away, .999);
          const last = top();
          await finish(away);
          return {empty, standing, landed, clipped, both, last, closed: top(), hidden: planBar.hidden && helperBar.hidden};
        }""")
        assert result["empty"] - result["standing"] > 30
        assert result["standing"] == pytest.approx(result["landed"], abs=.2)
        assert result["clipped"]
        assert result["landed"] - result["both"] > 30
        assert result["hidden"]
        assert result["last"] == pytest.approx(result["closed"], abs=.2)
    finally:
        context.close()


@pytest.mark.parametrize("width", [820, 1920], ids=["tablet", "wide"])
def test_first_send_leaves_the_buttons_at_their_drawn_insets(browser, phase4_server, width):
    context = _context(browser, width, 900, mobile=width < 1100)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        page.locator("#questionInput").fill("Which path should I take?")
        rows = page.evaluate("""async () => {
          const box = questionInput.closest('.chat-input-container');
          const read = () => {
            const b = box.getBoundingClientRect();
            const lead = box.querySelector('.composer-lead').getBoundingClientRect();
            const actions = box.querySelector('.input-actions-container').getBoundingClientRect();
            return [lead.left - b.left, b.bottom - lead.bottom, b.right - actions.right, b.bottom - actions.bottom];
          };
          const rows = [read()];
          App.anchorGlide();
          questionInput.value = '';
          questionInput.blur();
          exitHeroMode();
          await new Promise(requestAnimationFrame);
          const moves = box.closest('.input-section').getAnimations({subtree: true})
            .filter(a => !a.animationName && !a.transitionProperty && a.effect.getTiming().iterations === 1);
          for (const fraction of [0, .13, .99]) {
            for (const a of moves) {
              a.pause();
              a.currentTime = a.effect.getTiming().duration * fraction;
            }
            rows.push(read());
          }
          for (const a of moves) a.finish();
          await new Promise(requestAnimationFrame);
          rows.push(read());
          return rows;
        }""")
        assert rows[1] == pytest.approx(rows[0], abs=.6)
        assert rows[-2] == pytest.approx(rows[-1], abs=.6)
        for i in [0, 2]:
            assert rows[0][i] > rows[2][i] > rows[-1][i], rows
    finally:
        context.close()


@pytest.mark.parametrize("width,draft", [
    (390, ""), (820, ""), (1440, ""), (1920, ""), (1920, "Draft " * 76),
], ids=["phone", "tablet", "desktop", "wide", "restored"])
def test_new_chat_grows_from_the_line_the_reader_saw(browser, phase4_server, width, draft):
    """A saved chat can have a different model row from the new chat."""
    context = _context(browser, width, 900, mobile=width < 1100)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        if draft:
            page.locator("#questionInput").fill(draft)
        seed_insights(page, consensus="\n\n".join(["A long paragraph in the saved chat. " * 8] * 24))
        page.wait_for_function("() => !document.body.classList.contains('composer-gliding')")
        rows, restored = page.evaluate("""async () => {
          const box = questionInput.closest('.chat-input-container');
          const section = box.closest('.input-section');
          // The actions change with the chat. Their right edge stays
          // anchored even when the buttons have different widths.
          const controls = [box, questionInput, box.querySelector('.composer-lead'),
            box.querySelector('.input-actions-container')];
          const read = () => controls.flatMap(el => {
            const rect = el.getBoundingClientRect();
            return [el === controls.at(-1) ? rect.right : rect.left, rect.top, rect.height];
          });
          const frame = () => new Promise(requestAnimationFrame);
          const before = read();
          (mobileNewRunButton.offsetWidth ? mobileNewRunButton : newRunButton).click();
          const restored = [questionInput.value, document.activeElement === questionInput,
            questionInput.selectionStart, questionInput.scrollHeight <= questionInput.clientHeight];
          await frame();
          const moves = section.getAnimations({subtree: true}).filter(a =>
            !a.transitionProperty && !a.animationName && a.effect.getTiming().iterations === 1);
          // Seek the same instants even if the runner has missed a paint.
          const rows = [before];
          for (const t of [0, .08, .2, .5, .99]) {
            for (const a of moves) {
              a.pause();
              a.currentTime = t * a.effect.getTiming().duration;
            }
            rows.push(read());
          }
          for (const a of moves) a.finish();
          await frame();
          rows.push(read());
          return [rows, restored];
        }""")
        assert restored == [draft, True, len(draft), True]
        assert rows[1][:3] + rows[1][6:] == pytest.approx(rows[0][:3] + rows[0][6:], abs=0.6)
        if draft:
            # The text must fit the first time the browser sees its caret.
            assert rows[1][5] == pytest.approx(rows[-1][5], abs=0.6)
            assert rows[-1][5] > 100
        else:
            assert rows[1][3:6] == pytest.approx(rows[0][3:6], abs=0.6)
        assert rows[-2] == pytest.approx(rows[-1], abs=0.6)
        if width <= 640:
            assert [r[1] + r[2] for r in rows] == pytest.approx([rows[0][1] + rows[0][2]] * len(rows), abs=.6)
        for index in ([2] if draft or width < 1100 else [2, 5]):
            heights = [row[index] for row in rows]
            assert heights[0] + 20 <= heights[-1], heights
            assert heights[1] < heights[2] < heights[3] < heights[4] <= heights[-1], heights
        assert all(b[1] <= a[1] + .1 for a, b in zip(rows, rows[1:])), rows
    finally:
        context.close()


@pytest.mark.parametrize("width", [390, 820, 1920], ids=["phone", "tablet", "wide"])
def test_paste_near_the_end_of_new_chat_keeps_the_frame_around_the_text(browser, phase4_server, width):
    context = _context(browser, width, 900, mobile=width < 1100)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        seed_insights(page, consensus="A saved conversation.")
        page.wait_for_function("() => !document.body.matches('.composer-gliding, .composer-animating')")
        result = page.evaluate("""async () => {
          const box = questionInput.closest('.chat-input-container');
          const section = box.closest('.input-section');
          const frame = () => new Promise(requestAnimationFrame);
          const moves = () => section.getAnimations({subtree: true}).filter(a =>
            !a.transitionProperty && !a.animationName && a.effect.getTiming().iterations === 1);
          const read = () => [box.getBoundingClientRect().height, questionInput.getBoundingClientRect().height];
          const seek = (t, animations) => {
            for (const a of animations) {
              a.pause();
              a.currentTime = t * a.effect.getTiming().duration;
            }
            return read();
          };
          (mobileNewRunButton.offsetWidth ? mobileNewRunButton : newRunButton).click();
          await frame();
          const flight = moves();
          const before = seek(.88, flight);
          const draft = 'A few additional lines of text. '.repeat(14);
          questionInput.value = draft;
          questionInput.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertFromPaste'}));
          await frame();
          const growth = moves().filter(a => !flight.includes(a));
          const first = seek(0, growth);
          for (const a of flight) a.finish();
          await frame();
          const mid = seek(.3, growth);
          const stillMoving = document.body.classList.contains('composer-gliding');
          const last = seek(.99, growth);
          for (const a of growth) a.finish();
          await frame();
          await frame();
          return {before, first, mid, last, end: read(), stillMoving,
            done: !document.body.classList.contains('composer-gliding') && questionInput.value === draft};
        }""")
        assert result["first"] == pytest.approx(result["before"], abs=.6)
        assert result["stillMoving"] and result["done"]
        for i in (0, 1):
            assert result["first"][i] < result["mid"][i] < result["last"][i]
            assert result["end"][i] > result["before"][i] + 30
        assert result["last"] == pytest.approx(result["end"], abs=.6)
    finally:
        context.close()


@pytest.mark.parametrize("width", [390, 820], ids=["phone", "tablet"])
def test_paste_while_opening_a_reply_keeps_send_above_the_edge(browser, phase4_server, width):
    context = _context(browser, width, 900, mobile=True)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        seed_insights(page, consensus="A saved conversation.")
        page.wait_for_function("""() => App.composer.isCollapsed() &&
          !document.body.matches('.composer-gliding, .composer-animating')""")
        page.evaluate("""() => {
          const box = questionInput.closest('.chat-input-container');
          const section = box.closest('.input-section');
          window.readAt = fraction => {
            for (const a of section.getAnimations({subtree:true})) {
              if (a.animationName || a.effect.getTiming().iterations !== 1) continue;
              if (fraction === 1) a.finish();
              else {
                a.pause();
                a.currentTime = fraction * a.effect.getTiming().duration;
              }
            }
            const r = box.getBoundingClientRect();
            // Demo and Send have different heights. Both stand on the row's centre.
            const actions = box.querySelector('.input-actions-container').getBoundingClientRect();
            return [r.top, r.height, actions.top + actions.height / 2, actions.bottom];
          };
          questionInput.focus({preventScroll: true});
        }""")
        before = page.evaluate("readAt(.42)")
        draft = "A quick reply with several paragraphs. " * 12
        page.keyboard.insert_text(draft)
        first, mid, last, end = page.evaluate("""async () => {
          const rows = [readAt(0), readAt(.3), readAt(.99)];
          readAt(1);
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          rows.push(readAt(1));
          return rows;
        }""")
        assert first[:3] == pytest.approx(before[:3], abs=.8)
        assert first[1] < mid[1] < end[1] and end[1] > first[1] + 60
        assert last == pytest.approx(end, abs=.8)
        assert max(row[3] for row in [first, mid, last, end]) <= 900
        assert page.locator("#questionInput").input_value() == draft
    finally:
        context.close()


@pytest.mark.parametrize("width", [390, 820], ids=["phone", "tablet"])
def test_folding_at_the_end_moves_the_last_line_with_the_field(browser, phase4_server, width):
    context = _context(browser, width, 900, mobile=True)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        seed_insights(page, consensus="\n\n".join(["An answer long enough to scroll. " * 6] * 26))
        page.locator("#questionInput").focus()
        page.wait_for_function("""() => !document.body.matches(
          '.composer-collapsed, .composer-gliding, .composer-animating')""")
        rows = page.evaluate("""async () => {
          const field = questionInput.closest('.chat-input-container');
          const section = field.closest('.input-section');
          const column = section.closest('.container');
          const last = document.querySelector('#consensusAnswerBody p:last-child');
          const frame = () => new Promise(requestAnimationFrame);
          const read = () => {
            const b = field.getBoundingClientRect(), t = questionInput.getBoundingClientRect();
            // The pill and the open field have different padding. Track the first glyph.
            const x = t.left + parseFloat(getComputedStyle(questionInput).paddingLeft);
            return [b.top, b.height, t.top + t.height / 2, x, last.getBoundingClientRect().top];
          };
          scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'});
          await frame();
          await frame();
          const rows = [read()];
          questionInput.blur();
          App.composer.collapse();
          const moves = [column, section, field, questionInput].flatMap(el => el.getAnimations())
            .filter(a => !a.animationName && a.effect.getTiming().iterations === 1);
          for (const t of [0, .12, .3, .99]) {
            for (const a of moves) {
              a.pause();
              a.currentTime = t * a.effect.getTiming().duration;
            }
            // WebKit applies the scroll clamp to fixed descendants during
            // rendering. Reading in the seek itself sees the old scroll offset.
            await frame();
            rows.push(read());
          }
          for (const a of moves) a.finish();
          await frame();
          await frame();
          rows.push(read());
          return rows;
        }""")
        assert rows[1] == pytest.approx(rows[0], abs=.6)
        assert rows[-2] == pytest.approx(rows[-1], abs=.6)
        for index in (0, 2, 4):
            positions = [row[index] for row in rows]
            assert positions[0] + 30 < positions[-1], positions
            assert positions[1] < positions[2] < positions[3] < positions[-1], positions
    finally:
        context.close()


@pytest.mark.parametrize("width", [1100, 1920], ids=["compact", "wide"])
def test_sidebar_can_move_during_the_return_to_a_new_chat(browser, phase4_server, width):
    context = _context(browser, width, 900)
    page = context.new_page()
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        seed_insights(page, consensus="A saved conversation.")
        page.wait_for_function("() => !document.body.classList.contains('composer-gliding')")
        before, first, mid, last = page.evaluate("""async () => {
          const box = questionInput.closest('.chat-input-container');
          const column = box.closest('.container');
          const x = () => box.getBoundingClientRect().left;
          const frame = () => new Promise(requestAnimationFrame);
          newRunButton.click();
          await frame();
          for (const a of box.closest('.input-section').getAnimations({subtree:true})) {
            if (a.animationName || a.transitionProperty) continue;
            a.pause();
            a.currentTime = a.effect.getTiming().duration * .4;
          }
          const before = x();
          (document.body.classList.contains('is-sidebar-open') ? sidebarToggleInner : toggleSidebarButton).click();
          const moves = column.getAnimations().filter(a => a.transitionProperty);
          const seek = t => {
            for (const a of moves) {
              a.pause();
              a.currentTime = t * a.effect.getTiming().duration;
            }
            return x();
          };
          return [before, seek(0), seek(.2), seek(1)];
        }""")
        assert first == pytest.approx(before, abs=.6)
        assert abs(last - first) >= 100
        assert min(first, last) < mid < max(first, last)
    finally:
        context.close()


def test_reduced_motion_returns_and_resizes_the_field_without_a_transition(browser, phase4_server):
    context = _context(browser, 1440, 900)
    page = context.new_page()
    page.emulate_media(reduced_motion="reduce")
    try:
        _routes(page)
        page.goto(phase4_server + "/app")
        _settled(page)
        seed_insights(page, consensus="A saved conversation.")
        gliding, before, after, changing = page.evaluate("""async () => {
          const frame = () => new Promise(requestAnimationFrame);
          newRunButton.click();
          const gliding = document.body.classList.contains('composer-gliding');
          await frame();
          const before = questionInput.getBoundingClientRect().height;
          questionInput.value = 'Extra line\\n'.repeat(6) + 'Last line';
          questionInput.dispatchEvent(new Event('input', {bubbles: true}));
          await frame();
          return [gliding, before, questionInput.getBoundingClientRect().height,
                  questionInput.getAnimations().some(a => a.transitionProperty === 'height')];
        }""")
        assert not gliding
        assert not changing
        assert after > before + 50
    finally:
        context.close()
