// The check of an own plan's answer (static/js/plan-review.js) over the real
// connect.js: who is offered, what one click sends, and how a check is found
// again and kept. The page as a whole is in tests/e2e/test_plan_review_frontend.py.
import { afterEach, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const CHAT = '1'.repeat(32);
const TURN = 'a'.repeat(32);
const DEVICE = 'mac1';
const REVIEW = `/connect/d/${DEVICE}/agent/chats/${CHAT}/turns/${TURN}/review`;
const LATER = new Date(Date.now() + 90 * 60e3).toISOString();
const ANSWER = 'The tower opened in 1925.';

const plan = (more = {}) => ({ state: 'ready', models: [{ id: 'm', label: 'M', default: true }], usage: [], ...more });
const usedUp = plan({ state: 'limited', usage: [{ window: 'five_hour', used: 1, resets_at: LATER }] });
const review = (more = {}) => ({ mode: 'audit', status: 'running', source: 'consens', request_id: 'r1', answer_hash: 'h', created_at: new Date().toISOString(),
  comparisons: [], audit: { reviewers: [] }, ...more });
const found = { reviewers: [{ provider: 'gemini', provider_label: 'Gemini', model: { model: 'g', label: 'Gemini' }, status: 'completed' }],
  claims: [{ anchor: ANSWER, audit: true, kind: 'wrong', agree: [], dissent: [{ model: 'Gemini', kind: 'wrong', note: 'It was 1889.', mark: 1 }] }], unplaced: [], process: [] };

let ctx;
const resized = [];
afterEach(() => { ctx?.dom.window.close(); ctx = null; resized.length = 0; });

/** `answer(method, path, body)` plays the computer and consens: [status, data], or a Response. */
async function boot({ providers = { claude: plan(), chatgpt: plan() }, online = true, plans = { claude: true, chatgpt: true },
  answer = () => [404, { code: 'interrupted' }], budget = 'ok', explained, consent = true, saved, history = false, pass, check = 0 } = {}) {
  const calls = [];
  const state = { answer, providers, online, status: 'ready' };
  const settings = new Map([['plan_check_confirmed', explained], ['findings_to_agent', pass]]);
  ctx = loadScripts(['static/js/connect.js', 'static/js/connect-key.js', 'static/js/composer-quote.js', 'static/js/agent-corrections.js', 'static/js/agent-review.js', 'static/js/review-message.js', 'static/js/plan-review.js', 'static/js/plan-checker.js'], {
    body: `<p id="answerStatus"></p><div class="agent-answer"><div id="body" class="${history ? 'thread-history-answer-body' : ''}"></div><div class="agent-watch-pill-row"><button class="agent-copy-pill"></button></div></div>`,
    before(w) {
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.crypto.randomUUID ??= () => 'r1';
      w.Response = Response;
      w.renderMarkdownFragment = vi.fn(text => {
        const drawn = w.document.createDocumentFragment();
        for (const line of text.split(/\n+/)) drawn.append(Object.assign(w.document.createElement('p'), { textContent: line }));
        return drawn;
      });
      w.ResizeObserver = class { constructor(seen) { this.seen = seen; } observe(node) { resized.push([node, this.seen]); } };
      w.DEFAULT_CONSENSUS_PRESET = 'fast';
      w.App = {
        activeConsensusPresetId: () => 'fast',
        withRequestDeadline: run => run(new AbortController().signal),
        aiConsent: { ensure: vi.fn(async () => consent), refused: data => data?.error_code === 'ai_consent_required' },
        userSettings: { get: name => settings.get(name), set: vi.fn((name, value) => { settings.set(name, value); }), onChange() {} },
        tokenBudget: { view: () => ({ state: budget }), resetInfo: () => ({ clock: '01:00', ms: 60e3 }), fromResponse: vi.fn() },
        chatScroll: { latest: vi.fn() }, copyText: vi.fn(async () => true), connectKept: { renew: vi.fn() }, answerCopy: { button: vi.fn() }, agentChat: { render: vi.fn(), pick: () => null, refreshBudget: vi.fn(), bringOver: vi.fn() },
      };
      w.fetch = async (url, options = {}) => {
        const method = options.method || 'GET', path = String(url), body = options.body ? JSON.parse(options.body) : undefined;
        if (path === '/agent/connect') {
          return new Response(JSON.stringify({ review_status: { chatgpt: state.status }, devices: [{ id: DEVICE, name: 'MacBook', platform: 'macos', online: state.online, providers: state.providers, check }] }));
        }
        calls.push([method, path, body]);
        const given = await state.answer(method, path, body);
        return given instanceof Response ? given : new Response(given[0] === 204 ? null : JSON.stringify(given[1]), { status: given[0] });
      };
    },
  });
  const { window: w, document: d } = ctx;
  // How the places are counted is its own; what it draws is not looked at here.
  w.App.agentReview.render = vi.fn();
  w.App.connect.setAccess('u1', plans);
  await vi.waitFor(() => expect(w.App.connect.status()).toBe('ready'));
  const body = d.getElementById('body');
  body._copyPill = d.querySelector('.agent-copy-pill');
  const turn = { id: TURN, status: 'completed', consensus: ANSWER, question: 'When?', plan_chat: `pc_${DEVICE}_${CHAT}`,
    agent_settings: { model_id: 'plan:chatgpt:m' }, ...(saved ? { agent_review: w.App.planReview.read(saved, ANSWER) } : {}) };
  const draw = () => { w.App.planReview.sync(turn); w.App.planReview.attach(body, turn, { eligible: true }); };
  draw();
  const row = d.querySelector('.agent-watch-pill-row');
  return { w, d, body, turn, draw, calls, state, settings, row, button: () => row.querySelector('.plan-check-ask:not(.is-running) > .plan-check-press'),
    words: () => d.querySelector('.plan-check-words')?.textContent || '',
    said: () => [...d.querySelectorAll('.review-message-voice')].map(voice => [voice.dataset.name, voice.querySelector('.review-message-text').textContent]), hint: () => d.querySelector('.plan-check-hint')?.textContent || '',
    stop: () => d.querySelector('.plan-check-stop'), running: () => Boolean(d.querySelector('.plan-check-now')) };
}

const sent = (calls, method, path) => calls.filter(([m, p]) => m === method && p === path);

it.each([
  ['the other plan, ready on the same computer', {}, 'Have Claude check this', ''],
  ['consens, when there is no other plan', { providers: { claude: plan({ state: 'absent', models: [] }), chatgpt: plan() } }, 'Have consens check this', ''],
  ['consens by name, when the other plan is used up', { providers: { claude: usedUp, chatgpt: plan() } }, 'Have consens check this', /^Claude can check again from /],
  ['nobody, when the allowance is empty too', { providers: { claude: usedUp, chatgpt: plan() }, budget: 'out' }, undefined, 'Daily allowance used up. Try again at 01:00.'],
  ['nobody, while the computer is away', { online: false }, undefined, ''],
  ['nobody, once the plan of the answer is closed', { plans: { claude: true } }, undefined, ''],
])('offers %s', async (_, options, label, words) => {
  const { button, words: said, calls } = await boot(options);
  expect(button()?.textContent).toBe(label);
  if (words) expect(said()).toMatch(words);
  else expect(said()).toBe('');
  expect(calls).toEqual([]);
});

it('is not offered below an answer that only gave tasks to other chats', async () => {
  const { w, button, turn, draw } = await boot();
  w.bookmarksData = [{ id: 'x', task: { by: turn.plan_chat, serves: ['another'] } }, { id: 'y' }];
  draw();
  expect(button()).not.toBeNull();
  w.bookmarksData[0].task.serves.push(TURN);
  draw();
  expect(button()).toBeNull();
  w.bookmarksData = [];
  turn.tasks = [{ id: 'x' }];
  draw();
  expect(button()).toBeNull();
});

it.each([
  ['the chosen plan', 'other', { providers: { claude: usedUp, chatgpt: plan() } }, /^Claude can check again from /],
  ['consens', 'consens', { budget: 'out' }, 'Daily allowance used up. Try again at 01:00.'],
])('says that nobody checked where %s had nothing left for it', async (_, source, options, words) => {
  const { w, draw, words: said } = await boot(options);
  w.App.planChecker.source = () => source;
  draw();
  w.App.connect.changed();
  await vi.waitFor(() => expect(said()).toMatch(words));
});

it('reads what was said about the work, and takes nothing else from it', async () => {
  const { w } = await boot();
  const mark = { model: 'Claude', kind: 'wrong', note: 'This deletes the original.', source: 'https://example.org/a', entry: 3, entry_kind: 'tool', entry_name: 'vm_exec', live: true };
  const { audit } = w.App.planReview.read(review({ status: 'partial', source: 'plan', audit: { reviewers: [], claims: [], unplaced: [],
    process: [{ ...mark, html: '<b>' }, { ...mark, entry: 'x', entry_kind: 'odd', live: 'yes' }],
    feedback: { status: 'done', counts: { delivered: 1 }, findings: [{ id: 'e3', on: 'work', kind: 'wrong', voices: 1, hard: true, state: 'open', delivered: 'live', notes: [mark] }, { id: 's1', on: 'x' }] } } }), ANSWER);
  const { entry, entry_kind, live, ...plain } = mark;
  expect(audit.process).toEqual([{ ...plain, entry, entry_kind, live }, plain]);
  expect(audit.feedback.findings.map(finding => finding.on)).toEqual(['work', 'answer']);
});

it('leaves an answer of consens and an unfinished one alone', async () => {
  const { w, body, turn, button } = await boot();
  w.App.planReview.attach(body, { ...turn, plan_chat: undefined }, { eligible: true });
  expect(button()).toBeNull();
  w.App.planReview.attach(body, { ...turn, status: 'failed' }, { eligible: true });
  expect(button()).toBeNull();
});

it('keeps the first notice’s space only under the latest answer that lost it', async () => {
  const { w, d, turn, body, settings, draw, hint } = await boot({ plans: { chatgpt: true } });
  body.id = 'agentAnswerBody';
  expect(hint()).toContain('consens receives the chat up to this answer');
  settings.set('plan_check_confirmed', true);
  draw();
  const space = d.querySelector('.plan-check-space');
  expect(space.inert).toBe(true);
  expect(hint()).toBe('');
  expect(w.sessionStorage.getItem('plan-check-hint-turn')).toBe(turn.id);

  w.App.planReview.attach(body, { ...turn, id: 'b'.repeat(32) }, { eligible: true });
  expect(d.querySelector('.plan-check-space')).toBeNull();
  draw();
  expect(d.querySelector('.plan-check-space').inert).toBe(true);
  body.removeAttribute('id');
  body.classList.add('thread-history-answer-body');
  draw();
  expect(d.querySelector('.plan-check-space')).toBeNull();
});

it('writes a check by consens down first, keeps the result with the chat and then clears it there', async () => {
  let ended = false;
  const { w, d, turn, calls, state, button, hint, running, settings } = await boot({ providers: { claude: plan({ state: 'absent', models: [] }), chatgpt: plan() } });
  let id;
  state.answer = (method, path, body) => {
    if (method === 'PATCH' && body.review) return [200, { review: { ...body.review, versions: [{ text: ANSWER, hash: 'h' }] } }];
    if (method === 'PATCH') { id = body.request_id; return [200, { review: review({ request_id: id }), request: { question: 'When?', answer: ANSWER } }]; }
    if (method === 'DELETE') return [204];
    return [method === 'POST' ? 202 : 200, { review: review({ request_id: id, ...(ended ? { status: 'succeeded', audit: found } : {}) }) }];
  };
  expect(hint()).toContain('consens receives the chat up to this answer');
  button().click();
  button()?.click();
  await vi.waitFor(() => expect(sent(calls, 'GET', `/agent/connect/reviews/${id}`)).not.toHaveLength(0));
  expect(calls.slice(0, 2).map(([method, path]) => [method, path])).toEqual([['PATCH', REVIEW], ['POST', '/agent/connect/reviews']]);
  expect(calls[1][2]).toMatchObject({ review_id: id, written_by: 'chatgpt', request: { answer: ANSWER } });
  expect([running(), hint(), button()]).toEqual([true, '', null]);
  expect(turn.agent_review).toBeUndefined();
  expect([settings.get('plan_check_read'), settings.get('plan_check_confirmed')]).toEqual([true, undefined]);
  ended = true;
  await vi.waitFor(() => expect(sent(calls, 'DELETE', `/agent/connect/reviews/${id}`)).toHaveLength(1), { timeout: 5000 });
  const stored = calls.findIndex(([method, , body]) => method === 'PATCH' && body.review);
  expect(calls[stored][2].review).not.toHaveProperty('versions');
  expect(stored).toBeLessThan(calls.findIndex(([method]) => method === 'DELETE'));
  expect(turn.agent_review).toMatchObject({ status: 'succeeded', versions: [{ text: ANSWER }], audit: { claims: [{ anchor: ANSWER }] } });
  expect(w.App.agentReview.render).toHaveBeenLastCalledWith(d.getElementById('body'), turn.agent_review, expect.objectContaining({ reveal: true }));
  expect([running(), hint(), settings.get('plan_check_confirmed')]).toEqual([false, '', undefined]);
  expect(sent(calls, 'POST', '/agent/connect/reviews')).toHaveLength(1);
  await vi.waitFor(() => expect(w.App.connectKept.renew.mock.calls).toEqual([[turn.plan_chat]]));
}, 10000);

it.each([
  ['too many at once', 429, { code: 'busy' }, 'The reviewers are busy. Try again later.', false],
  ['an empty allowance', 403, { error_code: 'token_budget_exhausted' }, 'Daily allowance used up. Try again at 01:00.', false],
  ['a storage that is busy', 503, { error_code: 'usage_storage_busy' }, 'The check didn’t work.', true],
  ['a missing consent', 403, { error_code: 'ai_consent_required' }, '', true],
])('takes the note back when consens refuses: %s', async (_, status, data, words, again) => {
  const { button, words: said, state, calls, running } = await boot({ plans: { chatgpt: true } });
  state.answer = (method, path, body) => (method === 'POST' ? [status, data]
    : [200, body.code ? { review: null } : { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }]);
  button().click();
  await vi.waitFor(() => expect(sent(calls, 'PATCH', REVIEW)).toHaveLength(2));
  await vi.waitFor(() => expect(running()).toBe(false));
  expect(calls.at(-1)[2]).toMatchObject({ code: 'not_started' });
  expect([said(), Boolean(button())]).toEqual([words, again]);
});

it('lets go of the answer to the click and follows the other plan like any page', async () => {
  const { button, state, calls, turn } = await boot();
  const cancel = vi.fn();
  let id;
  state.answer = (method, path, body) => {
    if (method === 'POST') {
      id = body.client_request_id;
      return new Response(new ReadableStream({ cancel }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    expect(path).toBe(`/connect/d/${DEVICE}/agent/chats/${CHAT}/live?request_id=${id}&after=0`);
    return [200, { known: true, done: true, events: [{ seq: 2, type: 'final', data: { review: review({ source: 'plan', request_id: id, status: 'succeeded', audit: found }) } }] }];
  };
  button().click();
  await vi.waitFor(() => expect(turn.agent_review?.status).toBe('succeeded'));
  expect(cancel).toHaveBeenCalled();
  expect(sent(calls, 'POST', REVIEW)[0][2]).toEqual({ sign_in: '.', model_id: 'plan:claude:m', reasoning_effort: 'default', client_request_id: id, tell_agent: true });
});

it('starts the check by an own plan with the account shown at the click, whatever shows while the notice is read', async () => {
  const [clicked, later] = ['a'.repeat(24), 'b'.repeat(24)];
  const { w, button, state, calls, turn } = await boot({ providers: { claude: plan({ subscription: clicked }), chatgpt: plan() },
    answer: (_method, _path, request) => [200, { review: review({ status: 'succeeded', source: 'plan', request_id: request.client_request_id, audit: found }) }] });
  let agree;
  w.App.aiConsent.ensure.mockImplementation(() => new Promise(resolve => { agree = resolve; }));
  button().click();
  await vi.waitFor(() => expect(agree).toBeTypeOf('function'));
  state.providers = { claude: plan({ subscription: later }), chatgpt: plan() };
  await w.App.connect.load({ force: true });
  expect(w.App.connect.signIn(DEVICE)).toBe(`.${later}`);
  agree(true);
  await vi.waitFor(() => expect(turn.agent_review?.status).toBe('succeeded'));
  expect(calls).toEqual([['POST', REVIEW, expect.objectContaining({ sign_in: `.${clicked}`, model_id: 'plan:claude:m' })]]);
});

it.each([
  ['the other plan', {}, ['POST']],
  ['consens', { plans: { chatgpt: true } }, ['PATCH', 'PATCH']],
])('signs what it asks of the computer where a message is signed: %s', async (_, options, methods) => {
  for (const state of ['allowed', 'unknown']) {
    const { w, button, turn, calls } = await boot({ ...options, answer: (method, path, body) => {
      if (path === REVIEW && method === 'PATCH') return [200, { review: body.review || review(), ...(body.review ? {} : { request: {} }) }];
      if (path.includes('/live')) return [200, { known: true, done: true, events: [{ seq: 1, type: 'final', data: { review: review({ source: 'plan', status: 'succeeded', audit: found }) } }] }];
      return [200, { review: review({ status: 'succeeded', audit: found }) }];
    } });
    const lines = [];
    const { connectKey } = w.App;
    w.App.connectKey = { ...connectKey, sent: (asked, send) => { if (asked.sign) lines.push([asked.uid, asked.device, asked.line]); return send(JSON.stringify(asked.body)); } };
    w.App.connectAccess = { of: () => ({ key: { state } }) };
    button().click();
    await vi.waitFor(() => expect(turn.agent_review?.status).toBe('succeeded'));
    await vi.waitFor(() => expect(calls.filter(([, path]) => path === REVIEW).map(([method]) => method)).toEqual(methods));
    expect(lines).toEqual(state === 'allowed' ? methods.map(method => ['u1', DEVICE, `${method} /agent/chats/${CHAT}/turns/${TURN}/review`]) : []);
    ctx.dom.window.close();
  }
});

it('never clicks for the user: a check the program no longer knows is read from the chat', async () => {
  const { state, calls, words, button } = await boot({ saved: review({ source: 'plan' }), answer: (method, path) => (path.includes('/live')
    ? [200, { known: false, events: [] }]
    : [200, { turns: [{ id: TURN, agent_review: review({ source: 'plan', status: 'failed', audit: { reviewers: [{ status: 'failed', failure: { code: 'interrupted' } }] } }) }] }]) });
  await vi.waitFor(() => expect(words()).toBe('The check was interrupted.'));
  expect(button().textContent).toBe('Retry check with Claude');
  expect(calls.every(([method]) => method === 'GET')).toBe(true);
  expect(state.online).toBe(true);
});

const unreadable = () => review({ source: 'plan', status: 'failed', request_id: 'failed-check', audit: {
  reviewers: [{ provider: 'anthropic', model: { model: 'opus' }, status: 'failed', failure: { code: 'review_unreadable' } }],
  feedback: { status: 'done' },
} });

it('keeps a failed check visible in a folded project and retries only that review, once', async () => {
  const { w, body, turn, draw, calls, words, button } = await boot({ saved: unreadable(), check: 3, pass: true,
    providers: { claude: plan({ models: [{ id: 'm', default: true }, { id: 'opus' }] }), chatgpt: plan() },
    answer: (_method, _path, request) => [200, { review: review({ status: 'succeeded', source: 'plan', request_id: request.client_request_id,
      audit: { reviewers: [{ provider: 'anthropic', status: 'completed', summary: 'Checked.' }], claims: [], unplaced: [] } }) }] });
  body.closest('.agent-answer').id = 'agentAnswer';
  body.id = 'agentAnswerBody';
  turn.tasks = [{ id: 'one' }];
  w.App.chatProjects = { handsOut: () => true };
  w.App.planChecker.source = () => 'same';
  draw();
  w.App.planReview.finished(turn);
  expect(words()).toBe('The review from Claude couldn’t be read. The answer is unchanged.');
  expect(calls).toEqual([]);
  const retry = button();
  expect(retry.textContent).toBe('Retry check with Claude');
  retry.click();
  retry.click();
  await vi.waitFor(() => expect(turn.agent_review?.status).toBe('succeeded'));
  expect(calls).toEqual([['POST', REVIEW, { sign_in: '.', model_id: 'plan:claude:opus', reasoning_effort: 'default', client_request_id: expect.any(String) }]]);
  expect(calls[0][2].client_request_id).not.toBe('failed-check');
  expect(turn.consensus).toBe(ANSWER);
  expect(button()).toBeNull();
  expect(words()).toBe('');
  expect(w.App.agentChat.bringOver).not.toHaveBeenCalled();
});

it('keeps the failed review available after a refusal and while its computer is offline', async () => {
  const { w, state, draw, words, button, turn, calls } = await boot({ saved: unreadable(), history: true, online: false,
    answer: () => [409, { code: 'busy' }] });
  w.App.chatProjects = { handsOut: () => true };
  draw();
  expect(words()).toContain('review from Claude');
  expect(button()).toBeNull();
  state.online = true;
  await w.App.connect.load({ force: true });
  button().click();
  await vi.waitFor(() => expect(words()).toContain('Try again in a moment.'));
  expect(button().textContent).toBe('Retry check with Claude');
  expect(turn.consensus).toBe(ANSWER);
  expect(calls.map(([method, path]) => [method, path])).toEqual([['POST', REVIEW]]);
});

it('recovers a lost retry by reading its progress, never by sending the question or another review', async () => {
  const saved = unreadable();
  saved.audit.feedback.status = 'live';
  const { w, draw, turn, button, words, calls } = await boot({ saved, answer: (method, path) => {
    if (method === 'POST') return new Response('bad gateway', { status: 502 });
    if (path.includes('/live?')) return [200, { known: false, events: [] }];
    return [200, { turns: [{ id: TURN }] }];
  } });
  expect(words()).toContain('review from Claude');
  button().click();
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  draw();
  w.App.planReview.finished(turn);
  expect(calls.map(([method]) => method)).toEqual(['POST', 'GET', 'GET']);
  expect(calls[0][1]).toBe(REVIEW);
  expect(calls[1][1]).toContain('/live?request_id=' + calls[0][2].client_request_id);
  expect(calls[2][1]).toContain('/conversation?');
  expect(words()).toContain('review from Claude');
  expect(button().textContent).toBe('Retry check with Claude');
  expect(turn.consensus).toBe(ANSWER);
});

it.each([
  ['fetched by another device', 0, review({ status: 'succeeded', audit: found }), 'succeeded', 0],
  ['lost with a restart', 61e3, review(), undefined, 1],
])('asks the computer about a check consens does not have: %s', async (_, age, kept, status, patches) => {
  const since = new Date(Date.now() - age).toISOString();
  const { calls, turn, words } = await boot({ saved: review({ created_at: since }), answer: (method, path, body) => {
    if (path.includes('/conversation')) return [200, { turns: [{ id: TURN, agent_review: { ...kept, created_at: since } }] }];
    if (method === 'GET') return [404, { code: 'interrupted' }];
    return [200, { review: body.code ? review({ status: 'failed', audit: { reviewers: [{ provider: 'consens', status: 'failed', failure: { code: 'interrupted' } }] } }) : kept }];
  } });
  await vi.waitFor(() => expect(sent(calls, 'PATCH', REVIEW)).toHaveLength(patches));
  await vi.waitFor(() => expect(turn.agent_review?.status).toBe(status));
  if (!status) await vi.waitFor(() => expect(words()).toBe('The check was interrupted.'));
});

it('waits a minute before it calls a check lost that another page may just begin', async () => {
  const { calls, running } = await boot({ saved: review(), answer: (method, path) => (path.includes('/conversation')
    ? [200, { turns: [{ id: TURN, agent_review: review() }] }] : [404, { code: 'interrupted' }]) });
  await vi.waitFor(() => expect(calls.some(([, path]) => path.includes('/conversation'))).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(calls.every(([method]) => method === 'GET')).toBe(true);
  expect(running()).toBe(true);
});

it('stops at consens, and asks for nothing without a yes to the providers', async () => {
  const stopped = await boot({ saved: review(), answer: () => [200, { review: review() }] });
  stopped.stop().click();
  await vi.waitFor(() => expect(sent(stopped.calls, 'POST', '/agent/connect/reviews/r1/stop')).toHaveLength(1));
  ctx.dom.window.close();
  const refused = await boot({ consent: false });
  refused.button().click();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect([refused.calls, refused.running()]).toEqual([[], false]);
});

it.each([
  ['the default lineup', 'fast', undefined],
  ['another preset', 'balanced', { gemini: 'g1' }],
  ['a lineup of one’s own', 'custom', { gemini: 'g1' }],
])('names reviewers only when somebody chose them: %s', async (_, preset, expected) => {
  const { w, d, button, state, calls } = await boot({ plans: { chatgpt: true } });
  d.body.insertAdjacentHTML('beforeend', '<input type="checkbox" id="c1" checked><select id="s1"><option>g1</option></select><input type="checkbox" id="c2"><select id="s2"><option>q1</option></select>');
  w.App.modelPrefs = [{ provider: 'gemini', checkId: 'c1', selectId: 's1' }, { provider: 'qwen', checkId: 'c2', selectId: 's2' }];
  w.App.activeConsensusPresetId = () => preset;
  state.answer = (method, path, body) => (method === 'POST' ? [429, { code: 'busy' }]
    : [200, body.code ? { review: null } : { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }]);
  button().click();
  await vi.waitFor(() => expect(sent(calls, 'POST', '/agent/connect/reviews')).toHaveLength(1));
  expect(sent(calls, 'POST', '/agent/connect/reviews')[0][2].comparison_models).toEqual(expected);
});

/** A lineup of the person's own over `families`; the first one can be taken out. */
function lineup({ w, d }, families) {
  d.body.insertAdjacentHTML('beforeend', families.map(family => `<input type="checkbox" id="c-${family}" checked><select id="s-${family}"><option>${family}-1</option></select>`).join(''));
  w.App.modelPrefs = families.map(provider => ({ provider, checkId: `c-${provider}`, selectId: `s-${provider}` }));
  w.App.activeConsensusPresetId = () => 'custom';
  return d.getElementById(`c-${families[0]}`);
}

it('asks whom the lineup had when the check began, whatever is chosen while the computer answers', async () => {
  const page = await boot({ plans: { chatgpt: true } });
  const { state, calls, button } = page;
  const chosen = lineup(page, ['gemini']);
  let go;
  state.answer = async (method, path, body) => {
    if (method === 'PATCH' && !body.code) await new Promise(resolve => { go = resolve; });
    return method === 'POST' ? [429, { code: 'busy' }] : [200, body.code ? { review: null } : { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }];
  };
  button().click();
  await vi.waitFor(() => expect(go).toBeDefined());
  expect(calls[0][2]).toMatchObject({ automatic: false });
  chosen.checked = false;
  go();
  await vi.waitFor(() => expect(sent(calls, 'POST', '/agent/connect/reviews')).toHaveLength(1));
  expect(sent(calls, 'POST', '/agent/connect/reviews')[0][2].comparison_models).toEqual({ gemini: 'gemini-1' });
});

it('says to the computer whether somebody clicked', async () => {
  const { w, turn, calls, settings } = await boot({ plans: { chatgpt: true }, check: 1, explained: true, answer: () => [409, { code: 'cancelled' }] });
  settings.set('plan_checker', 'consens');
  w.App.connect.checks = () => ['consens'];
  w.App.aiConsent.needed = () => false;
  w.App.planReview.finished(turn, { chosen: true });
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual(['PATCH', REVIEW, expect.objectContaining({ automatic: true })]);
  await new Promise(resolve => setTimeout(resolve, 20));
  // Refused there, nothing goes to consens and nothing is said.
  expect([calls.length, turn.agent_review, w.document.querySelector('.plan-check-words')]).toEqual([1, undefined, null]);
});

it.each([
  ['nobody', ['gemini'], (chosen) => { chosen.checked = false; }],
  ['a family without a model', ['gemini'], (chosen, d) => d.getElementById('s-gemini').replaceChildren()],
  ['only the maker of the answer', ['openai'], () => {}],
])('sends nothing and stands still with a lineup of %s', async (_, families, change) => {
  const page = await boot({ plans: { chatgpt: true } });
  change(lineup(page, families), page.d);
  page.button().click();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect([page.calls, page.running(), page.turn.agent_review]).toEqual([[], false, undefined]);
  expect(page.button()).toBeNull();
  expect(page.words()).toContain('selected models');
});

it('tells the computer of a stop as well, for a result that is on its way already', async () => {
  const done = review({ status: 'succeeded', audit: { ...found, feedback: { status: 'live' } } });
  const { stop, calls, turn } = await boot({ saved: review({ audit: { reviewers: [], feedback: { status: 'live' } } }), answer: (method, path) => (method === 'POST' ? [200, {}]
    : method === 'DELETE' ? [204] : [200, { review: method === 'GET' && !sent(calls, 'POST', '/agent/connect/reviews/r1/stop').length ? review({ audit: { reviewers: [], feedback: { status: 'live' } } })
      : method === 'GET' ? done : review({ status: 'succeeded', audit: { ...found, feedback: { status: 'done', skipped: 'stopped' } } }) }]) });
  stop().click();
  await vi.waitFor(() => expect(sent(calls, 'POST', `/connect/d/${DEVICE}/agent/chats/${CHAT}/requests/r1/stop`)).toHaveLength(1));
  await vi.waitFor(() => expect(sent(calls, 'PATCH', REVIEW)).toHaveLength(1), { timeout: 4000 });
  expect(sent(calls, 'PATCH', REVIEW)[0][2]).toMatchObject({ review: { status: 'succeeded' }, stopped: true });
  await vi.waitFor(() => expect(turn.agent_review).toMatchObject({ status: 'succeeded', audit: { feedback: { skipped: 'stopped' } } }));
});

it('shows and keeps what one reviewer found when the other failed', async () => {
  const half = review({ status: 'partial', audit: { ...found, reviewers: [...found.reviewers,
    { provider: 'anthropic', provider_label: 'Claude', model: { model: 'h', label: 'Haiku' }, status: 'failed', failure: { code: 'provider_error' } }] } });
  const { calls, turn, words, button } = await boot({ saved: review(), answer: method => (method === 'GET' ? [200, { review: half }]
    : method === 'DELETE' ? [204] : [200, { review: half }]) });
  await vi.waitFor(() => expect(sent(calls, 'DELETE', '/agent/connect/reviews/r1')).toHaveLength(1), { timeout: 5000 });
  expect(turn.agent_review).toMatchObject({ status: 'partial', audit: { claims: [{ anchor: ANSWER }], reviewers: [{ status: 'completed' }, { status: 'failed' }] } });
  expect([words(), button()]).toEqual(['', null]);
});

it('lets a stop wait for the start it belongs to', async () => {
  const { button, state, calls, stop, words } = await boot();
  let begin, id;
  state.answer = (method, path, body) => {
    if (path === REVIEW) { id = body.client_request_id; return new Promise(resolve => { begin = resolve; }); }
    if (method === 'POST') return [202, {}];
    return [200, { known: true, done: true, events: [{ seq: 2, data: { review: review({ source: 'plan', request_id: id, status: 'cancelled' }) } }] }];
  };
  button().click();
  await vi.waitFor(() => expect(begin).toBeDefined());
  stop().click();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toHaveLength(1);
  begin(new Response(new ReadableStream({}), { headers: { 'Content-Type': 'text/event-stream' } }));
  await vi.waitFor(() => expect(button()?.hasAttribute('aria-disabled')).toBe(false));
  expect(button().textContent).toBe('Have Claude check this');
  expect(calls[1].slice(0, 2)).toEqual(['POST', `/connect/d/${DEVICE}/agent/chats/${CHAT}/requests/${id}/stop`]);
  expect(words()).toBe('');
});

it('believes the computer no more than a model: known fields, no other address than the web', async () => {
  const { w } = await boot();
  const read = w.App.planReview.read(review({ status: 'succeeded', html: '<b>', audit: { ...found, feedback: { status: 'running' },
    claims: [{ ...found.claims[0], kind: 'x', dissent: [{ ...found.claims[0].dissent[0], source: 'javascript:alert(1)', unheard: 'f' }] }] } }), ANSWER);
  expect(read).not.toHaveProperty('html');
  expect(read.audit).not.toHaveProperty('feedback');
  expect(read.audit.claims[0].kind).toBe('doubtful');
  expect(read.audit.claims[0].dissent[0]).not.toHaveProperty('source');
  expect(read.audit.claims[0].dissent[0]).not.toHaveProperty('unheard');
  for (const wrong of [null, [], { mode: 'x' }, review({ status: 'direct' }), review({ request_id: '' })]) expect(w.App.planReview.read(wrong)).toBeNull();
});

it('says the sentence at an older answer with the first click, and sends nothing before the second', async () => {
  const { w, d, hint, button, state, running, calls } = await boot({ history: true, plans: { chatgpt: true } });
  expect(hint()).toBe('');
  state.answer = () => new Promise(() => {});
  const press = button();
  press.focus();
  press.click();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(hint()).toContain('consens receives');
  expect(d.getElementById('answerStatus').textContent).toContain('consens receives');
  expect([calls, running(), button() === press, d.activeElement === press]).toEqual([[], false, true, true]);
  // The second half of a double click has read nothing.
  press.dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 2 }));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toEqual([]);
  press.click();
  await vi.waitFor(() => expect(running()).toBe(true));
  expect(hint()).toBe('');
});

it('starts at an older answer with one click once the account knows the sentence', async () => {
  const { hint, button, state, running } = await boot({ history: true, plans: { chatgpt: true }, explained: true });
  state.answer = () => new Promise(() => {});
  button().click();
  await vi.waitFor(() => expect(running()).toBe(true));
  expect(hint()).toBe('');
});

/** The computer and consens, with `start` as the answer to the click. */
const both = start => {
  const kept = { id: '', stored: null };
  const answer = (method, path, body) => {
    if (method === 'PATCH' && body.review) { kept.stored = body.review; return [200, { review: { ...body.review, versions: [{ text: ANSWER, hash: 'h' }] } }]; }
    if (method === 'PATCH' && body.code) return [200, { review: null }];
    if (method === 'PATCH') { kept.id = body.request_id; return [200, { review: review({ request_id: kept.id }), request: { answer: ANSWER } }]; }
    if (method === 'DELETE') return [204];
    const done = review({ request_id: kept.id, status: 'succeeded', audit: found });
    return method === 'POST' ? start(done) : [200, { review: done }];
  };
  return { kept, answer };
};

it.each([
  ['a proxy that gave up', () => new Response('<html>Bad gateway</html>', { status: 502 })],
  ['a proxy that waited too long', () => new Response('', { status: 504 })],
  ['an error nobody expected', () => [500, { error: 'Internal server error' }]],
  ['a start that cannot be read', () => new Response('<html>', { status: 202 })],
  ['a start without a word', () => new Response('', { status: 202 })],
])('follows the same check after an unclear answer to the start: %s', async (_, start) => {
  const { kept, answer } = both(start);
  const { button, calls, turn } = await boot({ plans: { chatgpt: true }, answer });
  button().click();
  await vi.waitFor(() => expect(turn.agent_review?.status).toBe('succeeded'), { timeout: 5000 });
  expect(turn.agent_review.request_id).toBe(kept.id);
  expect(calls.some(([, , body]) => body?.code)).toBe(false);
  expect(sent(calls, 'POST', '/agent/connect/reviews')).toHaveLength(1);
});

it('says at once that the disk is full, and lets a new click go past a result that could not be kept', async () => {
  const full = await boot({ answer: () => [500, { code: 'disk_full', error: 'x' }] });
  full.w.App.connect.card = () => ({ title: 'No room' });
  full.button().click();
  await vi.waitFor(() => expect(full.words()).toBe('No room.'));
  expect(full.calls).toHaveLength(1);
  ctx.dom.window.close();

  const failed = done => ({ ...done, status: 'failed', audit: { reviewers: [{ provider: 'g', status: 'failed', failure: { code: 'provider_error' } }] } });
  const { answer } = both(done => [202, { review: failed(done) }]);
  let release, stores = 0;
  const { button, running, state } = await boot({ plans: { chatgpt: true }, answer: (method, path, body) => {
    if (!body?.review) return answer(method, path, body);
    stores += 1;
    return new Promise(resolve => { release = () => resolve([409, { code: 'answer_unavailable' }]); });
  } });
  button().click();
  await vi.waitFor(() => expect(stores).toBe(1));
  state.answer = (method, path, body) => (method === 'PATCH' && !body.code ? [200, { review: review({ request_id: body.request_id }), request: {} }]
    : method === 'POST' ? [202, { review: review({ request_id: body.review_id }) }] : new Promise(() => {}));
  button().click();
  await vi.waitFor(() => expect(running()).toBe(true));
  release();
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(running()).toBe(true);
}, 10000);

it('keeps a result with the chat that was there with the answer to the start', async () => {
  const { kept, answer } = both(done => [202, { review: done }]);
  const { button, calls, turn, settings } = await boot({ plans: { chatgpt: true }, answer });
  button().click();
  await vi.waitFor(() => expect(sent(calls, 'DELETE', `/agent/connect/reviews/${kept.id}`)).toHaveLength(1), { timeout: 5000 });
  expect(kept.stored).toMatchObject({ status: 'succeeded', request_id: kept.id });
  expect([turn.agent_review.status, settings.get('plan_check_read')]).toEqual(['succeeded', true]);
  expect(sent(calls, 'GET', `/agent/connect/reviews/${kept.id}`)).toHaveLength(0);
});

it('never writes a check down again that another device took back', async () => {
  const { calls, button, words, running } = await boot({ saved: review(), plans: { chatgpt: true }, answer: (method, path) => (path.includes('/conversation')
    ? [200, { turns: [{ id: TURN }] }] : method === 'GET' ? [404, { code: 'interrupted' }] : [200, { review: review(), request: {} }]) });
  await vi.waitFor(() => expect(running()).toBe(false));
  expect(calls.every(([method]) => method === 'GET')).toBe(true);
  expect([button().textContent, words()]).toEqual(['Have consens check this', '']);
});

it('offers no check of an answer on the side', async () => {
  const { w, turn, draw, body, button } = await boot();
  expect(button()).not.toBeNull();
  w.App.connect.aside(`pc_${DEVICE}_${'2'.repeat(32)}`, turn.plan_chat);
  w.App.planReview.attach(body, null);
  draw();
  expect(button()).toBeNull();
});

it('lets go of the answers of a chat that left the page', async () => {
  const { w, d, body, turn, draw } = await boot();
  const old = [1, 2, 3].map(n => {
    const node = d.createElement('div');
    node._copyPill = d.createElement('button');
    d.createElement('div').append(node._copyPill);
    w.App.planReview.attach(node, { ...turn, id: String(n).repeat(32) }, { eligible: true });
    return node;
  });
  // Built before they stand in the page, as a saved chat is.
  d.body.append(...old);
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(w.App.planReview.held).toBe(4);
  old.forEach(node => node.remove());
  draw();
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(w.App.planReview.held).toBe(1);
  expect(body.isConnected).toBe(true);
});

const SAID = 'The year is wrong: it opened in 1889.\n\nThe `rest` holds.';
const reviewer = (more = {}) => ({ provider: 'anthropic', provider_label: 'Claude', model: { model: 'm', label: 'M' }, status: 'completed', ...more });
const mark = (more = {}) => ({ model: 'Claude', kind: 'wrong', note: 'It was 1889.', source: 'https://example.org/a', mark: 1, ...more });
const checked = (more = {}) => review({ source: 'plan', status: 'succeeded', audit: { reviewers: [reviewer({ summary: SAID })],
  claims: [{ anchor: ANSWER, kind: 'wrong', dissent: [mark()] }], unplaced: [], process: [], ...more } });

it('says what the reviewer says as its own message below the answer, and hands it to the AI with one press', async () => {
  const { w, d, row, said, button } = await boot({ saved: checked() });
  const message = d.querySelector('.review-message');
  expect(row.nextElementSibling).toBe(message);
  expect([said(), button()]).toEqual([[['Claude', 'The year is wrong: it opened in 1889.The `rest` holds.']], null]);
  // The answer's own renderer, with its sanitizer.
  expect(w.renderMarkdownFragment).toHaveBeenCalledWith(SAID);
  expect([...message.querySelectorAll('.review-message-tool')].map(tool => tool.getAttribute('aria-label'))).toEqual(['Ask about this', 'Copy']);
  message.querySelector('[data-tool="copy"]').click();
  expect(w.App.copyText).toHaveBeenCalledWith(`Claude: ${SAID}`);
});

it('offers to improve only the newest answer, with the words, the open notes and their sources', async () => {
  const { w, d, body, turn, draw } = await boot({ saved: checked() });
  const act = () => d.querySelector('.review-message-act');
  expect(act()).toBeNull();
  body.id = 'agentAnswerBody';
  draw();
  expect(act().textContent).toBe('Give the feedback to ChatGPT');
  act().click();
  const [[words, id]] = w.App.agentChat.bringOver.mock.calls;
  expect(id).toBe(turn.id);
  for (const part of ['Claude checked your last answer.', `Claude: The year is wrong`, `“${ANSWER}”: It was 1889. (https://example.org/a)`]) expect(words).toContain(part);
});

it('says no note twice: where the reviewer lists all it found, its own words are enough', async () => {
  const handed = async summary => {
    const { w, d, body, draw } = await boot({ saved: checked({ reviewers: [reviewer({ summary })] }) });
    body.id = 'agentAnswerBody';
    draw();
    d.querySelector('.review-message-act').click();
    return w.App.agentChat.bringOver.mock.calls[0][0];
  };
  expect(await handed('Not yet.\n\n1. **The year** is wrong.\n   - It was in 1889.')).not.toContain('It was 1889.');
  expect(await handed('Not yet, the year is wrong.')).toContain('It was 1889.');
});

it('passes on what a reviewer objects to in words alone', async () => {
  const { w, d, body, draw } = await boot({ saved: checked({ claims: [] }) });
  body.id = 'agentAnswerBody';
  draw();
  d.querySelector('.review-message-act').click();
  expect(w.App.agentChat.bringOver.mock.calls[0][0]).toContain('Claude: The year is wrong');
});

it('has nothing to pass on where the reviewer said nothing itself, or everything was mended', async () => {
  const mended = { status: 'done', counts: { corrected: 1 }, findings: [{ id: 's1', on: 'answer', kind: 'wrong', state: 'corrected', before: ANSWER, after: 'The tower opened in 1889.', notes: [mark()] }] };
  for (const [audit, since] of [[{ claims: [], reviewers: [reviewer()] }, null], [{ claims: [], feedback: mended }, 'ChatGPT has improved 1 sentence since.']]) {
    const { d, body, draw } = await boot({ saved: checked(audit) });
    body.id = 'agentAnswerBody';
    draw();
    expect([d.querySelector('.review-message-act'), d.querySelector('.review-message-since')?.textContent ?? null]).toEqual([null, since]);
    ctx.dom.window.close();
  }
});

it('counts the notes where a reviewer said nothing itself, and gives each reviewer its own words', async () => {
  const { said } = await boot({ saved: review({ status: 'succeeded', audit: { claims: [{ anchor: ANSWER, kind: 'wrong', dissent: [mark({ model: 'Gemini' })] }], unplaced: [], process: [],
    reviewers: [reviewer({ provider: 'gemini', provider_label: 'Gemini', model: { model: 'g', label: 'Gemini 3' } }), reviewer({ provider: 'qwen', provider_label: 'Qwen', model: { model: 'q', label: 'Qwen 4' } }),
      reviewer({ summary: 'Holds.', model: { model: 'h', label: 'Haiku' } }), reviewer({ provider: 'x', status: 'failed', summary: 'Never shown.' })] } }) });
  expect(said()).toEqual([['Gemini 3', '1 note on this answer.'], ['Qwen 4', 'No objections to this answer.'], ['Haiku', 'Holds.']]);
});

it('shows the beginning of a long text and all of it on a press', async () => {
  const { d } = await boot({ saved: checked() });
  const words = d.querySelector('.review-message-text'), long = () => d.querySelector('.review-message-more');
  expect(long()).toBeNull();
  Object.defineProperties(words, { scrollHeight: { value: 900 }, clientHeight: { value: 200 } });
  resized.find(([node]) => node === words)[1]();
  const more = long();
  expect([more.textContent, more.getAttribute('aria-expanded')]).toEqual(['Show all', 'false']);
  more.click();
  expect([words.classList.contains('is-folded'), more.textContent, more.getAttribute('aria-expanded')]).toEqual([false, 'Show less', 'true']);
});

it('quotes the words with the name of whoever said them', async () => {
  const { w, d } = await boot({ saved: checked() });
  expect(w.App.reviewMessage.quoted(d.querySelector('.review-message-text p'), 'The year is wrong')).toBe('Claude: The year is wrong');
  expect(w.App.reviewMessage.quoted(d.getElementById('body'), 'x')).toBe('x');
});

it('keeps the check available and explains an expired confirmation', async () => {
  const { button, words } = await boot({ answer: () => [403, { code: 'proof_expired' }] });
  button().click();
  await vi.waitFor(() => expect(words()).toContain('The confirmation for this check expired.'));
  expect(button()).not.toBeNull();
});

it('tells the AI of the chat nothing where the notes stay with the user', async () => {
  for (const options of [{}, { plans: { chatgpt: true } }]) {
    const { button, state, calls } = await boot({ ...options, pass: false });
    state.answer = () => new Promise(() => {});
    button().click();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0][2]).not.toHaveProperty('tell_agent');
    expect(calls[0][2]).not.toHaveProperty('findings_to_agent');
    ctx.dom.window.close();
  }
});

it('brings the place of the message into view after the program accepts the check', async () => {
  const { w, body, draw, button, state, running, d } = await boot();
  body.id = 'agentAnswerBody';
  draw();
  state.answer = method => method === 'POST' ? new Response('', { headers: { 'Content-Type': 'text/event-stream' } }) : new Promise(() => {});
  expect(w.App.chatScroll.latest).not.toHaveBeenCalled();
  button().click();
  await vi.waitFor(() => expect(running()).toBe(true));
  expect(w.App.chatScroll.latest).toHaveBeenCalledTimes(1);
  expect(d.querySelector('.review-message').classList.contains('has-room')).toBe(true);
  expect(d.querySelector('.plan-check').textContent).toContain('Claude is checking…');
  expect(d.querySelector('.review-message').textContent).toBe('');
});

it('keeps the room of an older answer as well, and leaves the page where it is', async () => {
  const { w, d, button, state, running } = await boot({ history: true, explained: true });
  state.answer = method => method === 'POST' ? new Response('', { headers: { 'Content-Type': 'text/event-stream' } }) : new Promise(() => {});
  button().click();
  await vi.waitFor(() => expect(running()).toBe(true));
  expect(d.querySelector('.review-message').className).toBe('review-message keeps-room');
  expect(w.App.chatScroll.latest).not.toHaveBeenCalled();
});

it('leaves the word of the reviewer to the line above the answer in a project chat, where the person opens it', async () => {
  const saved = review({ status: 'succeeded', audit: found });
  const it = await boot({ saved });
  const holder = it.body.closest('.agent-answer'), line = Object.assign(it.d.createElement('details'), { className: 'agent-activity' });
  const said = () => it.body.closest('body').querySelector('.review-message') !== null;
  expect(said()).toBe(true);
  holder.id = 'agentAnswer';
  holder.prepend(line);
  it.w.App.chatProjects = { handsOut: id => id === it.turn.plan_chat };
  it.draw();
  expect(said()).toBe(false);
  line.open = true;
  await vi.waitFor(() => expect(said()).toBe(true));
  line.open = false;
  await vi.waitFor(() => expect(said()).toBe(false));
});

it('offers no check of what a project chat says while its tasks work', async () => {
  const it = await boot({ saved: undefined });
  expect(it.button()).not.toBeNull();
  it.turn.interim = true;
  it.draw();
  expect(it.button()).toBeNull();
});

it("a completed plan review cannot borrow the version chosen on an older computer", async () => {
  const { w } = await boot();
  const read = answered_model => w.App.planReview.read(review({ status: "succeeded", source: "plan",
    audit: { reviewers: [{ provider: "anthropic", status: "completed", model: { model: "opus", label: "Claude Opus 5.7", answered_model } }] } }), ANSWER);
  expect(read().audit.reviewers[0].model.label).toBe("Claude Opus");
  expect(read("claude-opus-5-7").audit.reviewers[0].model.label).toBe("Claude Opus 5.7");
});

it('suppresses an unavailable check before sending anything and recovers on the next computer list', async () => {
  const { w, state, calls, hint, button, words } = await boot({ plans: { chatgpt: true } });
  for (const status of ['disabled', 'busy', 'unavailable', 'ready']) {
    state.status = status;
    await w.App.connect.load({ force: true });
    expect(Boolean(button())).toBe(status === 'ready');
    expect(Boolean(hint())).toBe(status === 'ready');
    if (['busy', 'unavailable'].includes(status)) expect(words()).toContain('Try again later');
    else expect(words()).toBe('');
  }
  expect(calls).toEqual([]);
});

it('a missing server credential does not hide a second ready plan', async () => {
  const { w, state, button, hint } = await boot();
  state.status = 'disabled';
  await w.App.connect.load({ force: true });
  expect(button().textContent).toBe('Have Claude check this');
  expect(hint()).toBe('');
});

it.each(['disabled', 'review_disabled', 'model_unavailable', 'review_unavailable', 'busy'])('replaces the first notice and the empty result space on %s', async code => {
  const { body, draw, button, hint, state, running, d, words } = await boot({ plans: { chatgpt: true } });
  body.id = 'agentAnswerBody';
  draw();
  state.answer = (method, path, body) => method === 'POST' ? [422, { code }]
    : [200, body.code ? { review: null } : { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }];
  button().click();
  await vi.waitFor(() => expect(words()).not.toBe(''));
  expect([running(), hint(), button(), d.querySelector('.review-message, .plan-check-space')]).toEqual([false, '', null, null]);
});

it('does not scroll the answer to an empty verdict before consens accepts a check', async () => {
  const { w, body, draw, state, button, running, d } = await boot({ plans: { chatgpt: true } });
  body.id = 'agentAnswerBody';
  draw();
  state.answer = () => new Promise(() => {});
  button().click();
  await vi.waitFor(() => expect(running()).toBe(true));
  expect(w.App.chatScroll.latest).not.toHaveBeenCalled();
  expect(d.querySelector('.review-message')).toBeNull();
});

it('a provider outage after admission has its own notice and no second disclosure', async () => {
  const saved = review({ status: 'failed', audit: { reviewers: [
    { provider: 'gemini', status: 'failed', failure: { code: 'provider_unavailable', error: 'private' } }] } });
  const { hint, words, d, calls } = await boot({ plans: { chatgpt: true }, saved });
  expect(words()).toBe('The provider couldn’t complete the check. Try again later.');
  expect(hint()).toBe('');
  expect(d.querySelector('.review-message')).toBeNull();
  expect(calls).toEqual([]);
});

it('a rejected model of the other plan cannot be retried under the same name', async () => {
  const { button, words, calls } = await boot({ answer: () => [422, { code: 'model_unavailable' }] });
  button().click();
  await vi.waitFor(() => expect(words()).toContain('no longer there'));
  expect(button()).toBeNull();
  expect(calls).toHaveLength(1);
});

it('an older server may lack credentials: its ambiguous refusal never recommends changing model', async () => {
  const { w, state, button, words } = await boot({ plans: { chatgpt: true } });
  const timer = vi.spyOn(w, 'setTimeout');
  state.status = undefined;
  await w.App.connect.load({ force: true });
  state.answer = (method, path, body) => method === 'POST' ? [422, { code: 'model_unavailable' }]
    : [200, body.code ? { review: null } : { review: review({ request_id: body.request_id }), request: { answer: ANSWER } }];
  button().click();
  await vi.waitFor(() => expect(words()).toContain('Try again later'));
  expect(button()).toBeNull();
  for (const [wake, ms] of timer.mock.calls) if (ms === 30000) wake();
  await w.App.connect.load({ force: true });
  expect(button()).toBeNull();
  state.status = 'ready';
  await w.App.connect.load({ force: true });
  expect(button()).toBeTruthy();
});

it.each(['unavailable', 'disabled'])('refreshes shared availability without another click when %s', async status => {
  const { w, state, button } = await boot({ plans: { chatgpt: true } });
  const timer = vi.spyOn(w, 'setTimeout');
  state.status = status;
  await w.App.connect.load({ force: true });
  expect(button()).toBeNull();
  const next = timer.mock.calls.filter(([, ms]) => ms >= 20000);
  expect(next.length).toBe(1);
  state.status = 'ready';
  next[0][0]();
  await vi.waitFor(() => expect(button()).toBeTruthy());
});

it('does not scroll or reserve the verdict until the own plan accepts', async () => {
  const { w, body, draw, state, button, running, d } = await boot();
  body.id = 'agentAnswerBody';
  draw();
  let refuse;
  state.answer = () => new Promise(resolve => { refuse = resolve; });
  button().click();
  await vi.waitFor(() => expect(running()).toBe(true));
  expect(w.App.chatScroll.latest).not.toHaveBeenCalled();
  expect(d.querySelector('.review-message')).toBeNull();
  refuse([409, { code: 'busy' }]);
  await vi.waitFor(() => expect(running()).toBe(false));
  expect(w.App.chatScroll.latest).not.toHaveBeenCalled();
  expect(d.querySelector('.review-message')).toBeNull();
});

it('explains until the first informed press, across answers and despite a previous completion', async () => {
  const { w, d, body, button, hint, turn, draw, calls, settings } = await boot({ plans: { chatgpt: true } });
  settings.set('plan_check_explained', true);
  w.App.planReview.attach(body, { ...turn, id: 'c'.repeat(32) }, { eligible: true });
  expect(hint()).toMatch(/daily allowance/);
  expect(settings.has('plan_check_confirmed') && settings.get('plan_check_confirmed')).toBeFalsy();
  body.id = 'agentAnswerBody';
  draw();
  draw();
  expect(hint()).toMatch(/chat up to this answer.*daily allowance/i);
  expect(d.getElementById(button().getAttribute('aria-describedby'))?.textContent).toBe(hint());
  button().click();
  await vi.waitFor(() => expect(calls[0]?.slice(0, 2)).toEqual(['PATCH', REVIEW]));
  w.App.planReview.attach(body, { ...turn, id: 'b'.repeat(32) }, { eligible: true });
  expect(hint()).toBe('');
});

it('requires the notice on an older answer even after a previous completion', async () => {
  const { button, calls, settings, draw, hint } = await boot({ history: true, plans: { chatgpt: true } });
  settings.set('plan_check_explained', true);
  draw();
  button().click();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toEqual([]);
  expect(hint()).toMatch(/chat up to this answer.*daily allowance/i);
  expect(settings.get('plan_check_confirmed')).toBeUndefined();
});

it('does not confirm on behalf of the page that started a check', async () => {
  const { settings, turn } = await boot({ saved: review(), answer: (method) => method === 'GET'
    ? [200, { review: review({ status: 'succeeded', audit: found }) }] : [200, {}] });
  await vi.waitFor(() => expect(turn.agent_review?.status).toBe('succeeded'));
  expect(settings.get('plan_check_confirmed')).toBeUndefined();
  expect(settings.get('plan_check_explained')).toBeUndefined();
});
