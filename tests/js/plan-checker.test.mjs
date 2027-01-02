// Who checks an own plan's answers (static/js/plan-checker.js) and what the
// page does of it (plan-review.js), over the real connect.js. In the built page:
// tests/e2e/test_plan_reviewers_frontend.py, with the program itself
// test_connect_checks_real.py.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const CHAT = '1'.repeat(32), TURN = 'a'.repeat(32), DEVICE = 'mac1';
const REVIEW = `/connect/d/${DEVICE}/agent/chats/${CHAT}/turns/${TURN}/review`;
const START = '/agent/connect/reviews';
const ANSWER = 'The tower opened in 1925.', BETTER = 'The tower opened in 1889.';
const OPEN = { claude: ['other', 'same', 'consens'], chatgpt: ['other', 'same', 'consens'] };
const plan = id => ({ state: 'ready', usage: [], models: [{ id: `${id}-big`, label: `${id} Big`, default: true }, { id: `${id}-small`, label: `${id} Small` }] });
const found = { reviewers: [{ provider: 'gemini', provider_label: 'Gemini', model: { model: 'g', label: 'Gemini' }, status: 'completed' }],
  claims: [{ anchor: ANSWER, kind: 'wrong', dissent: [{ model: 'Gemini', kind: 'wrong', note: 'It was 1889.', mark: 1, finding: 's1' }] }], unplaced: [], process: [] };
const review = (more = {}) => ({ mode: 'audit', status: 'running', source: 'consens', request_id: 'r1', answer_hash: 'h', created_at: new Date().toISOString(), audit: { reviewers: [] }, ...more });
const finding = (state, more = {}) => ({ id: 's1', kind: 'wrong', voices: 1, state, delivered: 'final', notes: [{ model: 'Gemini', kind: 'wrong', note: 'It was 1889.' }], ...more });

let ctx;
afterEach(() => { ctx?.dom.window.close(); ctx = null; });

async function boot({ status, choice = 'consens', check = 1, checks = OPEN, depths = ['work', 'along'], consent = false, refine = true, lineup = ['anthropic', 'openai'], preset = 'fast',
  answer = () => new Promise(() => {}), online = true, saved, seen = true, budget = 'ok', settings: more = {}, access = { claude: true, chatgpt: true }, writer = 'plan:chatgpt:gpt-big' } = {}) {
  const calls = [], state = { answer, checks, check, status };
  const settings = new Map(Object.entries({ plan_checker: choice, plan_checker_known: choice, plan_check_confirmed: choice === 'consens', findings_to_agent: refine, ...more }));
  ctx = loadScripts(['static/js/connect.js', 'static/js/connect-key.js', 'static/js/plan-checker.js', 'static/js/agent-corrections.js', 'static/js/agent-review.js', 'static/js/review-message.js', 'static/js/plan-review.js'], {
    body: `${['anthropic', 'openai', 'gemini', 'glm'].map(id => `<input type="checkbox" id="on-${id}" ${lineup.includes(id) ? 'checked' : ''}><select id="of-${id}"><option value="m-${id}"></option></select>`).join('')}
      <p id="answerStatus"></p><div class="agent-answer"><div id="body"></div><div class="agent-watch-pill-row"><button class="agent-copy-pill"></button></div></div>`,
    before(w) {
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.crypto.randomUUID ??= () => 'r1';
      w.Response = Response;
      w.DEFAULT_CONSENSUS_PRESET = 'fast';
      w.renderMarkdownFragment = text => w.document.createTextNode(text);
      w.ResizeObserver = class { observe() {} };
      w.App = {
        withRequestDeadline: run => run(new AbortController().signal), activeConsensusPresetId: () => preset,
        modelPrefs: ['anthropic', 'openai', 'gemini', 'glm'].map(id => ({ provider: id, checkId: `on-${id}`, selectId: `of-${id}` })),
        aiConsent: { ensure: async () => true, refused: () => false, needed: () => consent },
        userSettings: { get: name => settings.get(name), set: (name, value) => { settings.set(name, value); }, onChange() {} },
        tokenBudget: { view: () => ({ state: budget }), resetInfo: () => ({ clock: '01:00', ms: 60e3 }), fromResponse() {} },
        answerCopy: { button() {} },
        agentChat: { render() {}, pick: () => `${writer}#${DEVICE}`, refreshBudget() {}, checkMoved: vi.fn() },
      };
      w.fetch = async (url, options = {}) => {
        const method = options.method || 'GET', path = String(url), body = options.body ? JSON.parse(options.body) : undefined;
        if (path === '/agent/connect') {
          return new Response(JSON.stringify({ review_status: { chatgpt: state.status }, checks: state.checks, check_depths: depths, reviewers: { claude: ['openai', 'gemini'], chatgpt: ['anthropic', 'gemini'], gemini: ['anthropic', 'openai'] },
            devices: [{ id: DEVICE, name: 'MacBook', platform: 'macos', online, ...(state.check ? { check: state.check } : {}), providers: { claude: plan('claude'), chatgpt: plan('gpt'), ...(access.gemini ? { gemini: plan('gemini') } : {}) } }] }));
        }
        calls.push([method, path, body]);
        const given = await state.answer(method, path, body);
        return new Response(given[0] === 204 ? null : JSON.stringify(given[1]), { status: given[0] });
      };
    },
  });
  const { window: w, document: d } = ctx;
  w.App.agentReview.render = vi.fn();
  w.App.connect.setAccess('u1', access);
  await vi.waitFor(() => expect(w.App.connect.status()).toBe('ready'));
  const body = d.getElementById('body');
  body._copyPill = d.querySelector('.agent-copy-pill');
  const turn = { id: TURN, status: 'completed', completed_at: new Date(Date.now() - (seen ? 0 : 600e3)).toISOString(), consensus: ANSWER, question: 'When?',
    plan_chat: `pc_${DEVICE}_${CHAT}`, agent_settings: { model_id: writer, check: 'consens' }, ...(saved ? { agent_review: w.App.planReview.read(saved, ANSWER) } : {}) };
  const draw = () => { w.App.planReview.sync(turn); w.App.planReview.attach(body, turn, { eligible: true }); };
  const row = d.querySelector('.agent-watch-pill-row');
  const starts = () => calls.filter(([method, path]) => method === 'POST' && path === START);
  return { w, d, turn, draw, calls, state, settings, starts, button: () => row.querySelector('.plan-check-press'), stop: () => row.querySelector('.plan-check-stop') };
}
const rest = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));

describe('what a message carries', () => {
  it.each([
    ['the other plan', { choice: 'other' }, { source: 'other', model_id: 'plan:claude:claude-big', findings_to_agent: true }],
    ['its chosen model', { choice: 'other', settings: { plan_checker_claude: 'claude-small' } }, { source: 'other', model_id: 'plan:claude:claude-small', findings_to_agent: true }],
    ['the same plan, nothing sent back', { choice: 'same', refine: false }, { source: 'same', model_id: 'plan:chatgpt:gpt-big' }],
    ['consens, with the own words to the reviewers', { settings: { reviewer_instructions: 'Be strict.' } }, { source: 'consens', findings_to_agent: true, reviewer_instructions: 'Be strict.' }],
    ['nobody', { choice: 'off' }, null],
    ['a model that is gone: nobody takes its place', { choice: 'other', settings: { plan_checker_claude: 'claude-old' } }, null],
    ['a program from before', { choice: 'other', check: false }, null],
    ['a source the operator closed', { choice: 'other', checks: { ...OPEN, chatgpt: ['same', 'consens'] } }, null],
  ])('%s', async (_, options, wish) => {
    const { w } = await boot(options);
    expect(w.App.planChecker.wish('chatgpt', DEVICE)).toEqual(wish);
  });

  it('goes along for both plans when one of several answers is taken', async () => {
    const { w } = await boot({ choice: 'other' });
    expect(w.App.planChecker.wishes(DEVICE)).toEqual({ claude: { source: 'other', model_id: 'plan:chatgpt:gpt-big', findings_to_agent: true },
      chatgpt: { source: 'other', model_id: 'plan:claude:claude-big', findings_to_agent: true } });
    ctx.dom.window.close();
    expect((await boot({ choice: 'off' })).w.App.planChecker.wishes(DEVICE)).toBeUndefined();
  });
});

describe('how far a reviewer of the own plans looks', () => {
  it.each([
    ['usually also at the work', { check: 3 }, ['answer', 'work', 'along'], 'work'],
    ['along with it, once picked', { check: 3, settings: { plan_checker_depth: 'along' } }, ['answer', 'work', 'along'], 'along'],
    ['only at the answer, once picked', { check: 3, settings: { plan_checker_depth: 'answer' } }, ['answer', 'work', 'along'], undefined],
    ['at less, never at more, where the program cannot', { check: 2, settings: { plan_checker_depth: 'along' } }, ['answer', 'work'], 'work'],
    ['at the answer with the first program that checks', {}, ['answer'], undefined],
    ['at the answer where the operator closed the rest', { check: 3, depths: [] }, ['answer'], undefined],
  ])('%s', async (_, options, depths, depth) => {
    const { w } = await boot({ choice: 'other', ...options });
    expect(w.App.planChecker.sources().find(source => source.id === 'other').depths).toEqual(depths);
    const words = { answer: 'checks the answer', work: 'checks the work', along: 'Live review' };
    expect(w.App.planChecker.view().words).toContain(words[depth || 'answer']);
    expect(w.App.planChecker.wish('chatgpt', DEVICE).depth).toBe(depth);
  });

  it('is kept for both plans, and consens has none', async () => {
    const { w, settings } = await boot({ check: 3 });
    w.App.planChecker.pickDepth('along');
    expect(settings.get('plan_checker_depth')).toBe('along');
    const by = Object.fromEntries(w.App.planChecker.sources().map(source => [source.id, source]));
    expect([by.other.depth, by.same.depth, by.consens.depths]).toEqual(['along', 'along', undefined]);
    expect(w.App.planChecker.wish('chatgpt', DEVICE)).toEqual({ source: 'consens', findings_to_agent: true });
  });
});

it('asks of a plan only what its program can, and says of two that they turn only where they do', async () => {
  const all = { claude: true, chatgpt: true, gemini: true }, checks = { ...OPEN, gemini: OPEN.claude };
  for (const [writer, carries, turns] of [['chatgpt:gpt-big', { findings_to_agent: true }, true], ['gemini:gemini-big', {}, false]]) {
    const { w, calls, turn, settings } = await boot({ choice: 'other', access: all, checks, writer: `plan:${writer}`, answer: async () => [409, { code: 'busy' }] });
    const { planChecker, planReview } = w.App, plan = writer.split(':')[0];
    expect([planChecker.refines(), planChecker.view().turns]).toEqual([plan !== 'gemini', turns]);
    expect(planChecker.wish(plan, DEVICE)).toEqual({ source: 'other', model_id: 'plan:claude:claude-big', ...carries });
    planChecker.start('consens');
    planReview.finished(turn);
    await vi.waitFor(() => expect(calls[0]?.slice(0, 2)).toEqual(['PATCH', REVIEW]));
    expect(calls[0][2].findings_to_agent).toBe(carries.findings_to_agent);
    ctx.dom.window.close();
  }
});

it('asks for one kind of feedback on a saved Claude answer after choosing ChatGPT in another chat', async () => {
  const { w, turn, draw, calls, button, settings } = await boot({ choice: 'off', seen: false, writer: 'plan:claude:claude-big' });
  delete turn.agent_settings.check;
  draw();
  settings.set('plan_checker', 'other');
  settings.set('plan_checker_chatgpt', 'gpt-small');
  w.App.planReview.sync({ ...turn, plan_chat: `pc_${DEVICE}_${'9'.repeat(32)}` });
  draw();
  button().click();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual(['POST', REVIEW, expect.objectContaining({ model_id: 'plan:chatgpt:gpt-small', findings_to_agent: true })]);
  expect(calls[0][2]).not.toHaveProperty('tell_agent');
});

it('names who really reads: never a model of the maker that answered', async () => {
  const { w } = await boot();
  const who = (preset = null) => w.App.planChecker.consensFamilies(preset);
  expect(who()).toEqual(['anthropic', 'gemini']);
  expect(who({ id: 'open', models: { openai: 'x', glm: 'y', qwen: '' } })).toEqual(['glm']);
  // Nobody stands in for a choice of one's own.
  expect(who({ id: 'only', models: { openai: 'x' } })).toEqual([]);
  ctx.dom.window.close();
  const own = await boot({ preset: 'custom', lineup: ['openai', 'glm'] });
  expect(own.w.App.planChecker.consensFamilies()).toEqual(['glm']);
  expect(own.w.App.planChecker.view()).toMatchObject({ on: true, words: '1 AI checks the answer' });
});

describe('a lineup of nobody', () => {
  for (const lineup of [[], ['openai']]) {
    it(`asks for no check and nobody checks: ${lineup.join() || 'empty'}`, async () => {
      const { w, turn, draw, calls, button } = await boot({ preset: 'custom', lineup });
      expect(w.App.planChecker.view()).toMatchObject({ state: 'gone', title: 'No reviewer chosen' });
      expect(w.App.planChecker.wish('chatgpt', DEVICE)).toBe(null);
      // The computer knew of another choice when the message went out.
      w.App.planReview.finished(turn);
      draw();
      await rest();
      expect(calls).toEqual([]);
      expect(button()).toBeNull();
      expect(w.document.querySelector('.plan-check-more').textContent).toBe('Choose a reviewer');
      expect(w.document.querySelector('.plan-check-words').textContent).toContain('selected models');
    });
  }
});

describe('consens as the chosen reviewer', () => {
  it('begins when the page sees the answer end, once', async () => {
    const { w, turn, draw, starts, calls, button, stop } = await boot({ answer: (method, path, body) => (method === 'PATCH'
      ? [200, { review: review({ request_id: body.request_id, audit: { reviewers: [], feedback: { status: 'live', findings: [] } } }), request: { question: 'When?', answer: ANSWER } }]
      : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {})) });
    w.App.planReview.finished(turn);
    draw();
    expect([button(), Boolean(stop())]).toEqual([null, true]);
    w.App.planReview.finished(turn);
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    w.App.planReview.finished(turn);
    await rest();
    expect(starts()).toHaveLength(1);
    expect(starts()[0][2]).toMatchObject({ automatic: true, written_by: 'chatgpt' });
    expect(calls[0]).toEqual(['PATCH', REVIEW, expect.objectContaining({ findings_to_agent: true })]);
    expect(calls[0][2]).not.toHaveProperty('tell_agent');
  });

  it('follows the window that was first and pays for no second check', async () => {
    const { w, turn, draw, starts, calls } = await boot({ answer: method => (method === 'PATCH' ? [200, { review: review({ request_id: 'theirs' }) }] : new Promise(() => {})) });
    w.App.planReview.finished(turn);
    draw();
    await vi.waitFor(() => expect(calls.some(([method, path]) => method === 'GET' && path === `${START}/theirs`)).toBe(true));
    expect(starts()).toHaveLength(0);
  });

  it.each([
    ['an answer that ended long ago', { seen: false }],
    ['an empty allowance', { budget: 'out' }],
    ['a missing consent: nothing asks for it here', { consent: true }],
    ['a source closed meanwhile', { checks: { ...OPEN, chatgpt: ['other'] } }],
    ['a reviewer switched off meanwhile', { choice: 'off' }],
  ])('leaves %s to the button', async (_, options) => {
    const { w, turn, draw, calls } = await boot(options);
    w.App.planReview.finished(turn);
    draw();
    await rest();
    expect(calls).toEqual([]);
  });

  it('begins with the answer that was taken from several, however old it is', async () => {
    const { w, turn, starts } = await boot({ seen: false, answer: (method, path, body) => (method === 'PATCH'
      ? [200, { review: review({ request_id: body.request_id }), request: { question: 'When?', answer: ANSWER } }]
      : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {})) });
    delete turn.agent_settings.check;
    w.App.planReview.finished(turn);
    await rest();
    expect(starts()).toHaveLength(0);
    w.App.planReview.finished(turn, { chosen: true });
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
  });

  describe('for a scheduled task', () => {
    const answer = (method, path, body) => (method === 'PATCH' ? [200, { review: review({ request_id: body.request_id }), request: { question: 'When?', answer: ANSWER } }]
      : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {}));
    const planned = async (options, id = 'agentAnswerBody') => {
      const it = await boot({ seen: false, choice: 'other', settings: { plan_check_confirmed: true }, answer, ...options });
      it.d.getElementById('body').id = id;
      it.turn.agent_settings.watch_run = { once: true, plan: true };
      it.draw();
      it.draw();
      return it;
    };

    it.each([false, true])('starts a planned check with feedback on the final answer (subtasks: %s)', async subtasks => {
      const { turn, draw, starts, calls, d } = await boot({ seen: false, choice: 'off', settings: { plan_check_confirmed: true }, answer });
      d.getElementById('body').id = 'agentAnswerBody';
      turn.agent_settings.watch_run = { once: true, plan: true };
      if (subtasks) turn.tasks = [{ task: { state: 'done' } }];
      draw();
      await vi.waitFor(() => expect(starts()).toHaveLength(1));
      expect(calls[0][2]).toMatchObject({ automatic: true, findings_to_agent: true });
    });

    it('begins once as its chat is opened, whoever checks the chats of the account', async () => {
      const { starts, draw } = await planned();
      await vi.waitFor(() => expect(starts()).toHaveLength(1));
      draw();
      await rest();
      expect(starts()).toHaveLength(1);
      expect(starts()[0][2]).toMatchObject({ automatic: true });
    });

    it.each([
      ['an earlier run', {}, 'other'],
      ['an empty allowance', { budget: 'out' }],
      ['a computer that is away', { online: false }],
    ])('never begins with %s', async (_, options, id) => {
      const { calls } = await planned(options, id);
      await rest();
      expect(calls).toEqual([]);
    });

    it('is asked for once, also when it is refused', async () => {
      const { calls, draw } = await planned({ answer: () => [409, { code: 'cancelled' }] });
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      await rest();
      draw();
      await rest();
      expect(calls).toHaveLength(1);
    });

    it('has a reviewer of its own', async () => {
      const { w } = await boot({ choice: 'off' });
      const device = w.App.connect.devices()[0], { sources, wish } = w.App.planChecker;
      expect(sources({ plan: 'claude', device }, 'other').map(({ id, name, hint }) => [id, name, hint]))
        .toEqual([['other', 'ChatGPT', 'Your ChatGPT plan'], ['same', 'Claude', 'Your Claude plan'], ['consens', 'consens', 'Your daily allowance']]);
      expect(wish('claude', DEVICE)).toBeNull();
      expect(wish('claude', DEVICE, 'other')).toMatchObject({ source: 'other', model_id: 'plan:chatgpt:gpt-big' });
    });
  });

  it('starts nothing for an answer that is only opened again', async () => {
    const { draw, calls, button } = await boot();
    draw();
    await rest();
    expect(calls).toEqual([]);
    expect(button()).not.toBeNull();
  });
});

describe('the answer refined afterwards', () => {
  const both = { choice: 'other' };
  const live = audit => ({ source: 'plan', status: 'succeeded', audit: { ...found, ...audit } });

  it('is followed until the notes are answered, then its new sentence is the answer', async () => {
    let now = review(live({ feedback: { status: 'checking', findings: [finding('checking')] } }));
    const { w, turn, draw, stop } = await boot({ ...both, saved: now, answer: () => [200, { known: true, events: [{ seq: 1, data: { review: now } }] }] });
    draw();
    expect(turn.agent_review.going).toBe(true);
    expect(stop()).not.toBeNull();
    now = review({ ...live({ claims: [], feedback: { status: 'done', findings: [finding('corrected', { before: ANSWER, after: BETTER })], counts: { corrected: 1 } } }),
      versions: [{ text: ANSWER, hash: 'h' }, { text: BETTER, hash: 'i' }] });
    await vi.waitFor(() => expect(turn.consensus).toBe(BETTER), { timeout: 4000 });
    expect(turn.agent_review).not.toHaveProperty('going');
    expect(turn.agent_review.versions).toMatchObject([{ text: ANSWER }, { text: BETTER, corrects: 1 }]);
    expect(stop()).toBeNull();
    expect(w.App.agentChat.checkMoved).toHaveBeenCalledWith(turn);
  }, 8000);

  it('can be stopped: the computer is told, not consens', async () => {
    const saved = review({ ...live({ feedback: { status: 'checking', findings: [finding('checking')] } }), source: 'consens' });
    const { draw, stop, calls } = await boot({ ...both, saved, answer: (method, path) => (path.endsWith('/stop') ? [202, {}] : [200, { known: true, events: [{ seq: 1, data: { review: saved } }] }]) });
    draw();
    stop().click();
    await vi.waitFor(() => expect(calls.filter(([method]) => method === 'POST').map(([, path]) => path)).toEqual([`/connect/d/${DEVICE}/agent/chats/${CHAT}/requests/r1/stop`]));
  });

  it('shows what was found at once when the computer is away and cannot refine', async () => {
    let id;
    const { w, turn, draw } = await boot({ answer: (method, path, body) => {
      if (method === 'PATCH' && body.review) return [503, { code: 'device_offline' }];
      if (method === 'PATCH') { id = body.request_id; return [200, { review: review({ request_id: id, audit: { reviewers: [], feedback: { status: 'live', findings: [] } } }), request: { answer: ANSWER } }]; }
      return [method === 'POST' ? 202 : 200, { review: review({ request_id: id, status: 'succeeded', audit: found }) }];
    } });
    w.App.planReview.finished(turn);
    draw();
    await vi.waitFor(() => expect(turn.agent_review?.audit.feedback).toMatchObject({ status: 'done', skipped: 'unavailable' }), { timeout: 4000 });
    expect(turn.agent_review.audit.claims).toHaveLength(1);
    expect(turn.consensus).toBe(ANSWER);
  }, 8000);

  it('is not waited for with a program that keeps the notes and refines nothing', async () => {
    const { w, turn, draw } = await boot({ answer: (method, path, body) => (method === 'PATCH' ? [200, { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }] : new Promise(() => {})) });
    w.App.planReview.finished(turn);
    draw();
    await vi.waitFor(() => expect(turn.agent_review).toBeUndefined());
  });
});

it('resumes with the target chat’s source, model and depth even while another chat is open', async () => {
  const { w } = await boot({ choice: 'same', check: 3 });
  const choice = { plan_checker: 'other', plan_checker_claude: 'claude-small', plan_checker_depth: 'along' };
  w.App.userSettings.chatReviewers = { forChat: id => id === CHAT ? choice : null };
  const wish = () => w.App.planChecker.wish('chatgpt', DEVICE, undefined, CHAT);
  expect(wish()).toMatchObject({ source: 'other', model_id: 'plan:claude:claude-small', depth: 'along' });
  choice.plan_checker = null;
  expect(wish()).toBeNull();
  expect(w.App.planChecker.wish('chatgpt', DEVICE).source).toBe('same');
});

it('uses the reviewers of the question that ended in the background', async () => {
  const { w, turn, starts, calls, settings } = await boot({ preset: 'custom', lineup: ['gemini'],
    answer: (method, path, body) => method === 'PATCH'
      ? [200, { review: review({ request_id: body.request_id }), request: { question: 'When?', answer: ANSWER } }]
      : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {}) });
  const lineup = w.App.planReview.lineup();
  settings.set('plan_checker', 'off');
  w.document.getElementById('on-gemini').checked = false;
  w.App.planReview.finished(turn, { lineup });
  await vi.waitFor(() => expect(starts()).toHaveLength(1));
  expect(calls[0][2].findings_to_agent).toBe(true);
  expect(starts()[0][2].comparison_models).toEqual({ gemini: 'm-gemini' });
});

it.each(['busy', 'unavailable', 'disabled'])('does not announce or request a %s automatic check', async status => {
  const { w, turn, calls, draw } = await boot({ status });
  const { planChecker, planReview } = w.App;
  expect(planChecker.view().state).toBe('away');
  expect(planChecker.wish('chatgpt', DEVICE)).toBeNull();
  planReview.finished(turn);
  draw();
  await rest();
  expect(calls).toEqual([]);
});

it('does not ask for automatic checks when the daily allowance is empty', async () => {
  const { w } = await boot({ budget: 'out' });
  expect(w.App.planChecker.wish('chatgpt', DEVICE)).toBeNull();
});

it.each([false, true])('shows the terms before an unconfirmed automatic check (scheduled: %s)', async scheduled => {
  const { w, turn, calls, draw, d, button } = await boot({ choice: scheduled ? 'other' : 'consens', settings: { plan_checker_known: '', plan_check_confirmed: false } });
  d.getElementById('body').id = 'agentAnswerBody';
  if (scheduled) turn.agent_settings.watch_run = { plan: true, task_id: 'f'.repeat(32) };
  else w.App.planReview.finished(turn);
  draw();
  await rest();
  expect(calls).toEqual([]);
  expect(button().textContent).toMatch(scheduled ? /this task/ : /consens/);
  expect(d.querySelector('.plan-check-hint')?.textContent).toMatch(/chat up to this answer.*daily allowance/i);
});

describe('a task with consens as its reviewer', () => {
  const TASK = 'f'.repeat(32), OTHER = 'e'.repeat(32);
  const answer = (method, path, body) => (method === 'PATCH' ? [200, { review: review({ request_id: body.request_id }), request: { question: 'When?', answer: ANSWER } }]
    : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {}));
  // The newest answer came from a run of `task`, and nobody saw it end.
  const ran = async (task = TASK, { settings = {}, ...options } = {}) => {
    const it = await boot({ seen: false, choice: 'other', answer, settings: { plan_check_confirmed: false, ...settings }, ...options });
    it.d.getElementById('body').id = 'agentAnswerBody';
    it.turn.agent_settings.watch_run = { plan: true, ...(task ? { task_id: task } : {}) };
    const body = it.d.getElementById('agentAnswerBody');
    const next = (id, fields) => {
      const turn = { ...it.turn, agent_review: undefined, id: id.repeat(32), ...fields };
      it.w.App.planReview.attach(body, turn, { eligible: true });
      return turn;
    };
    return { ...it, next, hint: () => it.d.querySelector('.plan-check-hint')?.textContent || '' };
  };

  it('is checked by itself once it was confirmed, and no other task is', async () => {
    const mine = await ran(TASK, { settings: { plan_check_tasks: `${OTHER},${TASK}` } });
    mine.draw();
    await vi.waitFor(() => expect(mine.starts()).toHaveLength(1));
    ctx.dom.window.close();
    const other = await ran('d'.repeat(32), { settings: { plan_check_tasks: `${OTHER},${TASK}` } });
    other.draw();
    await rest();
    expect(other.calls).toEqual([]);
    expect(other.button().textContent).toBe('Enable checks for this task');
  });

  it('confirms only itself with its button: no other task and no ordinary answer', async () => {
    const { w, draw, calls, starts, button, settings, hint, next, turn } = await ran();
    draw();
    await rest();
    expect(calls).toEqual([]);
    expect(button().textContent).toBe('Enable checks for this task');
    expect(hint()).toMatch(/chat up to this answer.*daily allowance.*this task/i);
    button().click();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect([settings.get('plan_check_tasks'), settings.get('plan_check_confirmed')]).toEqual([TASK, false]);
    next('b');
    await vi.waitFor(() => expect(starts()).toHaveLength(2));
    next('c', { agent_settings: { ...turn.agent_settings, watch_run: { plan: true, task_id: OTHER } } });
    await rest();
    expect(button().textContent).toBe('Enable checks for this task');
    // consens was chosen for the account before there was a confirmation.
    settings.set('plan_checker', 'consens');
    expect([w.App.planChecker.source(), w.App.planChecker.wish('chatgpt', DEVICE)]).toEqual(['', null]);
    const plain = { ...turn, agent_review: undefined, id: 'd'.repeat(32), completed_at: new Date().toISOString(), agent_settings: { model_id: turn.agent_settings.model_id } };
    w.App.planReview.finished(plain, { lineup: w.App.planReview.lineup() });
    await rest();
    expect(starts()).toHaveLength(2);
  });

  it.each([['this task', { plan_check_tasks: TASK }], ['automatic checks', { plan_check_confirmed: true }]])('begins once the account\'s settings are here, %s confirmed in them, and only once', async (_, values) => {
    const { w, draw, calls, starts, settings } = await ran();
    const arrive = () => w.dispatchEvent(new w.Event('consensio:settings-loaded'));
    draw();
    arrive();
    await rest();
    expect(calls).toEqual([]);
    for (const [name, value] of Object.entries(values)) settings.set(name, value);
    arrive();
    arrive();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    arrive();
    await rest();
    expect(starts()).toHaveLength(1);
  });

  it('does not begin twice when the settings arrive during its own press', async () => {
    const { w, draw, starts, button } = await ran();
    draw();
    button().click();
    w.dispatchEvent(new w.Event('consensio:settings-loaded'));
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    w.dispatchEvent(new w.Event('consensio:settings-loaded'));
    await rest();
    expect(starts()).toHaveLength(1);
  });

  it('begins nothing by itself as the settings arrive: an ordinary answer, one without a reviewer, one nobody confirmed', async () => {
    for (const settings of [{ plan_check_confirmed: true }, { plan_check_tasks: OTHER }]) {
      const { w, turn, draw, calls } = await ran(TASK, { settings });
      if (settings.plan_check_confirmed) turn.agent_settings = { model_id: turn.agent_settings.model_id };
      draw();
      w.dispatchEvent(new w.Event('consensio:settings-loaded'));
      await rest();
      expect(calls).toEqual([]);
      ctx.dom.window.close();
    }
  });

  it('needs no confirmation of its own where automatic checks have one', async () => {
    const { draw, starts, settings } = await ran(TASK, { settings: { plan_check_confirmed: true } });
    draw();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect(settings.has('plan_check_tasks')).toBe(false);
  });

  it('switches everything on only where the account chose consens, and says so', async () => {
    const { draw, button, hint, settings, starts } = await ran(TASK, { choice: 'consens' });
    draw();
    expect(button().textContent).toBe('Enable automatic consens checks');
    expect(hint()).toMatch(/future answers.*automatically/i);
    button().click();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect([settings.get('plan_check_confirmed'), settings.has('plan_check_tasks')]).toEqual([true, false]);
  });

  it('asks each time for a run that names no task', async () => {
    const { draw, calls, starts, button, settings, next } = await ran('');
    draw();
    await rest();
    expect(calls).toEqual([]);
    expect(button().textContent).toBe('Have consens check this');
    button().click();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect([settings.get('plan_check_confirmed'), settings.has('plan_check_tasks')]).toEqual([false, false]);
    next('b');
    await rest();
    expect(starts()).toHaveLength(1);
  });

  it('keeps the newest hundred: one that fell out is asked about again', async () => {
    const full = Array.from({ length: 100 }, (_, index) => index.toString(16).padStart(32, '0'));
    const { w, settings } = await ran(TASK, { settings: { plan_check_tasks: full.join(',') } });
    w.App.planReview.allow(TASK);
    expect(settings.get('plan_check_tasks').split(',')).toEqual([TASK, ...full.slice(0, 99)]);
    w.App.planReview.allow(full[3]);
    expect(settings.get('plan_check_tasks').split(',')).toEqual([full[3], TASK, ...full.slice(0, 3), ...full.slice(4, 99)]);
  });

  it('offers to switch nothing on for a task without a reviewer', async () => {
    const { turn, draw, calls, button, hint } = await ran(TASK, { choice: 'consens', seen: true });
    delete turn.agent_settings.check;
    draw();
    await rest();
    expect(calls).toEqual([]);
    expect(button()?.textContent || '').not.toMatch(/enable/i);
    expect(hint()).not.toMatch(/waiting/i);
  });
});

it('makes no automatic promise for an offline computer', async () => {
  const { w } = await boot({ online: false });
  expect(w.App.planChecker.view().state).toBe('away');
  expect(w.App.planChecker.wish('chatgpt', DEVICE)).toBeNull();
});

it('offers to enable planned checks for an earlier task before sending anything', async () => {
  const { w, turn, d, calls, draw, button, settings } = await boot({ choice: 'other', seen: false });
  d.getElementById('body').id = 'agentAnswerBody';
  turn.agent_settings.watch_run = { plan: true, task_id: 'f'.repeat(32) };
  draw();
  await rest();
  expect(calls).toEqual([]);
  expect(button().textContent).toMatch(/enable.*this task/i);
  expect(d.querySelector('.plan-check-hint')?.textContent).toMatch(/chat up to this answer.*daily allowance/i);
  button().click();
  await vi.waitFor(() => expect(calls[0]?.slice(0, 2)).toEqual(['PATCH', REVIEW]));
  expect([settings.get('plan_check_tasks'), settings.get('plan_check_confirmed')]).toEqual(['f'.repeat(32), false]);
  expect(settings.get('plan_checker')).toBe('other');
  w.App.planReview.finished(turn);
  await rest();
  expect(calls).toHaveLength(1);
});

it('offers only a manual check if scheduled checks are switched off for this plan', async () => {
  const { turn, calls, draw, d, button } = await boot({ choice: 'other', checks: { ...OPEN, chatgpt: ['other'] } });
  d.getElementById('body').id = 'agentAnswerBody';
  turn.agent_settings.watch_run = { plan: true };
  draw();
  await rest();
  expect(calls).toEqual([]);
  expect(button().textContent).not.toMatch(/enable/i);
});

it('preserves the chosen plan model when its allowance is exhausted at scheduling time', async () => {
  const { w } = await boot({ choice: 'other', settings: { plan_checker_claude: 'claude-small' } });
  w.App.connect.devices()[0].providers.claude.state = 'limited';
  expect(w.App.planChecker.wish('chatgpt', DEVICE)).toBeNull();
  expect(w.App.planChecker.wish('chatgpt', DEVICE, 'other', null, { scheduled: true }))
    .toMatchObject({ source: 'other', model_id: 'plan:claude:claude-small' });
});

it.each([false, true])('keeps the planned feedback when enabled by hand (subtasks: %s)', async subtasks => {
  const { turn, draw, calls, d, button, settings } = await boot({ seen: false, choice: 'off' });
  d.getElementById('body').id = 'agentAnswerBody';
  turn.agent_settings.watch_run = { plan: true, task_id: 'f'.repeat(32) };
  if (subtasks) turn.tasks = [{ task: { state: 'done' } }];
  draw();
  await rest();
  expect(calls).toEqual([]);
  expect(button()?.textContent).toMatch(/enable.*this task/i);
  expect(d.querySelector('.plan-check-hint')?.textContent).toMatch(/chat up to this answer.*daily allowance/i);
  button().click();
  await vi.waitFor(() => expect(calls[0]?.[2]).toMatchObject({ automatic: false, findings_to_agent: true }));
  expect(calls[0][2]).not.toHaveProperty('tell_agent');
  expect(settings.get('plan_checker')).toBe('off');
});

it('says beside the switched-off checks that scheduled tasks keep their reviewer, and only there', async () => {
  const words = 'Scheduled tasks keep their own reviewer.';
  const { w } = await boot({ choice: 'other' });
  const { planChecker } = w.App;
  expect(planChecker.view().apart).toBeFalsy();
  planChecker.turn(false);
  expect(planChecker.view().apart).toBe(words);
  planChecker.turn(true);
  expect(planChecker.view().apart).toBeFalsy();
  ctx.dom.window.close();
  // Nothing was ever switched on: there is nothing to switch off.
  expect((await boot({ choice: 'off', settings: { plan_checker_known: '' } })).w.App.planChecker.view().apart).toBeFalsy();
  ctx.dom.window.close();
  // Chosen for the account and not confirmed: that is said instead.
  const open = (await boot({ settings: { plan_check_confirmed: false, plan_checker_known: 'other' } })).w.App.planChecker.view();
  expect([open.waiting, open.apart]).toEqual(['Automatic checking is waiting for your confirmation.', false]);
});

it.each([true, false])('does not infer confirmation from account history (scheduled: %s)', async scheduled => {
  const { w, turn, d, draw, calls, button, settings } = await boot({ settings: { plan_check_explained: true, plan_check_confirmed: false } });
  const { planChecker, planReview } = w.App;
  d.getElementById('body').id = 'agentAnswerBody';
  if (scheduled) turn.agent_settings.watch_run = { plan: true };
  else planReview.finished(turn);
  draw();
  await rest();
  expect(calls).toEqual([]);
  expect(button()?.textContent).toBe('Enable automatic consens checks');
  expect(d.querySelector('.plan-check-hint')?.textContent).toMatch(/chat up to this answer.*daily allowance/i);
  expect(planChecker.agreed('consens')).toBe(false);
  planChecker.turn(true);
  expect(planChecker.source()).toBe('');
  planChecker.start('consens');
  expect(settings.get('plan_check_confirmed')).toBe(true);
  expect(planChecker.source()).toBe('consens');
});

it.each([
  ['busy', { status: 'busy' }, /busy/i],
  ['allowance', { budget: 'out' }, /01:00/],
  ['off', { status: 'disabled' }, /checking by consens is off/i],
  ['offline', { online: false }, /reachable|offline/i],
])('explains a planned check with completed tasks while waiting (%s)', async (_, options, words) => {
  const { turn, d, draw, calls, button, w, state } = await boot({ ...options, choice: 'off', settings: { plan_check_confirmed: true } });
  d.getElementById('body').id = 'agentAnswerBody';
  turn.agent_settings.watch_run = { plan: true };
  turn.tasks = [{ state: 'done' }];
  draw();
  expect(d.querySelector('.plan-check-words')?.textContent).toMatch(words);
  expect(calls).toEqual([]);
  if (options.status !== 'busy') return;
  expect(button()?.textContent).toContain('Claude');
  state.status = 'ready';
  await w.App.connect.load({ force: true });
  draw();
  draw();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0][2]).toMatchObject({ automatic: true, findings_to_agent: true });
});

it('keeps a refused scheduled check actionable after the order folds, with one manual retry', async () => {
  const { w, turn, d, draw, calls, starts, button } = await boot({ choice: 'off', settings: { plan_check_confirmed: true, plan_check_explained: true },
    answer: (method, path, body) => method === 'POST' ? [429, { code: 'busy' }] : [200, body.code
      ? { review: null } : { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }] });
  d.getElementById('body').id = 'agentAnswerBody';
  turn.agent_settings.watch_run = { plan: true };
  turn.tasks = [{ state: 'done' }];
  const timer = vi.spyOn(w, 'setTimeout');
  draw();
  await vi.waitFor(() => expect(starts()).toHaveLength(1));
  await vi.waitFor(() => expect(d.querySelector('.plan-check-words')?.textContent).toMatch(/busy/i));
  expect(button()?.textContent).toContain('Claude');
  for (const [wake, ms] of timer.mock.calls) if (ms === 30000) wake();
  await w.App.connect.load({ force: true });
  draw();
  expect(starts()).toHaveLength(1);
  expect(button()?.textContent).toMatch(/retry.*consens/i);
  expect(d.querySelector('.plan-check-words')?.textContent).toMatch(/were busy/i);
  button().click();
  draw();
  await vi.waitFor(() => expect(starts()).toHaveLength(2));
  expect(calls.filter(([method,, body]) => method === 'PATCH' && !body.code).map(([, , body]) => [body.automatic, body.findings_to_agent]))
    .toEqual([[true, true], [false, true]]);
});

it('keeps the reason when the scheduled computer is missing', async () => {
  const { turn, d, draw, calls, w } = await boot({ choice: 'off', settings: { plan_check_confirmed: true } });
  d.getElementById('body').id = 'agentAnswerBody';
  turn.agent_settings.watch_run = { plan: true };
  turn.tasks = [{ state: 'done' }];
  w.App.connect.devices = () => [];
  draw();
  expect(d.querySelector('.plan-check-words')?.textContent).toMatch(/no longer connected/i);
  expect(calls).toEqual([]);
});

describe('an automatic check that cannot begin', () => {
  const answer = (method, path, body) => (method === 'PATCH' ? [200, { review: review({ request_id: body.request_id }), request: { question: 'When?', answer: ANSWER } }]
    : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {}));
  // The message said nothing of a check: it could not run as it was sent.
  const ended = async (options = {}, latest = true) => {
    const it = await boot({ answer, ...options });
    if (latest) it.d.getElementById('body').id = 'agentAnswerBody';
    const lineup = it.w.App.planReview.lineup();
    delete it.turn.agent_settings.check;
    return { ...it, lineup, hint: () => it.d.querySelector('.plan-check-hint')?.textContent || '', words: () => it.d.querySelector('.plan-check-words')?.textContent || '' };
  };
  const old = { settings: { plan_check_confirmed: false, plan_check_explained: true } };

  it.each([true, false])('waits visibly for the confirmation of an account from before (sent on this page: %s)', async here => {
    const { w, turn, draw, calls, button, settings, hint, lineup } = await ended(old);
    expect(w.App.planChecker.wish('chatgpt', DEVICE)).toBeNull();
    w.App.planReview.finished(turn, here ? { lineup } : {});
    draw();
    await rest();
    expect(calls).toEqual([]);
    expect(button().textContent).toMatch(/enable automatic consens/i);
    expect(hint()).toMatch(/waiting for your confirmation.*chat up to this answer.*daily allowance.*future answers.*automatically/i);
    const view = w.App.planChecker.view();
    expect([view.on, view.words, view.value]).toEqual([false, expect.stringMatching(/confirm/i), expect.stringMatching(/confirm/i)]);
    button().click();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(settings.get('plan_check_confirmed')).toBe(true);
    const next = { ...turn, id: 'b'.repeat(32), agent_review: undefined };
    w.App.planReview.finished(next, { lineup: w.App.planReview.lineup() });
    await vi.waitFor(() => expect(calls.filter(([method, path]) => method === 'PATCH' && path.includes('b'.repeat(32)))).toHaveLength(1));
  });

  it('keeps one single check apart from the automatic ones', async () => {
    const { w, turn, draw, starts, button, settings, hint } = await ended({ ...old, access: { chatgpt: true } });
    draw();
    expect(button().textContent).toBe('Have consens check this');
    button().click();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect(settings.get('plan_check_confirmed')).toBe(false);
    const next = { ...turn, id: 'b'.repeat(32), agent_review: undefined };
    w.App.planReview.finished(next, { lineup: w.App.planReview.lineup() });
    w.App.planReview.attach(ctx.document.getElementById('agentAnswerBody'), next, { eligible: true });
    await rest();
    expect(starts()).toHaveLength(1);
    expect(button().textContent).toMatch(/enable automatic consens/i);
    expect(hint()).toMatch(/future answers/i);
  });

  it.each([
    ['busy', { status: 'busy' }, /busy/i],
    ['unavailable', { status: 'unavailable', preset: 'fast' }, /no reviewer is available/i],
    ['allowance', { budget: 'out' }, /01:00/],
  ])('says why and offers the next try: %s', async (_, options, said) => {
    const { w, turn, draw, calls, starts, state, button, words, lineup } = await ended(options);
    w.App.planReview.finished(turn, { lineup });
    draw();
    await rest();
    expect(calls).toEqual([]);
    expect(words()).toMatch(said);
    if (options.budget) return;
    state.status = 'ready';
    await w.App.connect.load({ force: true });
    draw();
    await rest();
    expect(starts()).toHaveLength(0);
    expect(button().textContent).toMatch(/check.*consens|consens check/i);
    button().click();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
  });

  it('begins by itself once if the reviewers are free as the answer ends, never again after a refusal', async () => {
    const { w, turn, draw, starts, state, button, words, lineup } = await ended({ status: 'busy',
      answer: (method, path, body) => (method === 'POST' ? [429, { code: 'busy' }] : body.code ? [200, { review: null }] : answer(method, path, body)) });
    state.status = 'ready';
    await w.App.connect.load({ force: true });
    w.App.planReview.finished(turn, { lineup });
    w.App.planReview.finished(turn, { lineup });
    draw();
    await vi.waitFor(() => expect(words()).toMatch(/busy/i));
    w.App.planReview.finished(turn, { lineup });
    draw();
    await rest();
    expect(starts()).toHaveLength(1);
    expect(button()).not.toBeNull();
  });

  it('takes the offer back once the account turns out to have no reviewer', async () => {
    const { w, turn, draw, calls, button, hint, settings, lineup } = await ended(old);
    w.App.planReview.finished(turn, { lineup });
    draw();
    expect(button().textContent).toMatch(/enable automatic consens/i);
    settings.set('plan_checker', 'off');
    w.App.planReview.refresh();
    expect(button().textContent).not.toMatch(/enable/i);
    expect(hint()).not.toMatch(/future answers/i);
    expect(calls).toEqual([]);
  });

  it('says nothing where no check was meant to run, also if consens is chosen meanwhile', async () => {
    const { w, turn, draw, calls, button, hint, words, lineup } = await ended({ choice: 'off' });
    expect(lineup).toBeNull();
    w.App.planChecker.start('consens');
    w.App.planReview.finished(turn, { lineup });
    draw();
    await rest();
    expect([calls, hint(), words()]).toEqual([[], '', '']);
    expect(button().textContent).not.toMatch(/enable|retry/i);
  });
});
