// The menu beside "Have … check this" (static/js/plan-check-menu.js) over the real
// plan-review.js, plan-checker.js and connect.js: who stands in it, why somebody
// cannot check, and what a press on a row sends. In the built page:
// tests/e2e/test_plan_review_frontend.py.
import { afterEach, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const CHAT = '1'.repeat(32), TURN = 'a'.repeat(32), DEVICE = 'mac1';
const REVIEW = `/connect/d/${DEVICE}/agent/chats/${CHAT}/turns/${TURN}/review`;
const LATER = new Date(Date.now() + 90 * 60e3).toISOString();
const plan = (id, more = {}) => ({ state: 'ready', usage: [], models: [{ id, label: id, default: true }], ...more });
const usedUp = id => plan(id, { state: 'limited', usage: [{ window: 'five_hour', used: 1, resets_at: LATER }] });
const absent = { state: 'absent', models: [], usage: [] };

let ctx;
afterEach(() => { ctx?.dom.window.close(); ctx = null; });

async function boot({ providers = {}, plans = { claude: true, chatgpt: true }, check = 3, checks = { claude: [], chatgpt: [] }, budget = { state: 'ok' }, settings: own = {}, reviewers = ['anthropic', 'gemini'], lineup, saved, answer } = {}) {
  const calls = [], settings = new Map(Object.entries(own));
  ctx = loadScripts(['static/js/connect.js', 'static/js/connect-key.js', 'static/js/limits.js', 'static/js/plan-checker.js', 'static/js/popover.js', 'static/js/agent-corrections.js', 'static/js/agent-review.js', 'static/js/review-message.js', 'static/js/plan-review.js', 'static/js/plan-check-menu.js'], {
    body: '<p id="answerStatus"></p><div class="agent-answer"><div id="body"></div><div class="agent-watch-pill-row"><button class="agent-copy-pill"></button></div></div>',
    before(w) {
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.crypto.randomUUID ??= () => 'r1';
      w.Response = Response;
      w.DEFAULT_CONSENSUS_PRESET = 'fast';
      w.renderMarkdownFragment = text => w.document.createTextNode(text);
      w.ResizeObserver = class { observe() {} };
      w.App = {
        withRequestDeadline: run => run(new AbortController().signal), activeConsensusPresetId: () => (lineup ? 'custom' : 'fast'), modelPrefs: (lineup || []).map(provider => ({ provider, checkId: `use-${provider}`, label: provider })),
        aiConsent: { ensure: async () => true, refused: () => false, needed: () => false }, createModelMark: () => w.document.createElement('img'),
        userSettings: { get: name => settings.get(name), set: (name, value) => { settings.set(name, value); }, onChange() {} },
        tokenBudget: { view: () => budget, resetInfo: () => ({ clock: '01:00', ms: 60e3 }), fromResponse() {} },
        answerCopy: { button() {} }, agentChat: { render() {}, pick: () => null, refreshBudget() {} },
      };
      w.fetch = async (url, options = {}) => {
        const method = options.method || 'GET', path = String(url), body = options.body ? JSON.parse(options.body) : undefined;
        if (path === '/agent/connect') {
          return new Response(JSON.stringify({ checks, check_depths: [], reviewers: { chatgpt: reviewers },
            devices: [{ id: DEVICE, name: 'MacBook', platform: 'macos', online: true, ...(check ? { check } : {}), providers: { claude: plan('opus'), chatgpt: plan('sol'), ...providers } }] }));
        }
        calls.push([method, path, body]);
        const given = await (answer ? answer(method, path, body) : new Promise(() => {}));
        return new Response(JSON.stringify(given[1]), { status: given[0] });
      };
    },
  });
  const { window: w, document: d } = ctx;
  for (const provider of lineup || []) d.body.append(Object.assign(d.createElement('input'), { type: 'checkbox', id: `use-${provider}`, checked: true }));
  w.App.agentReview.render = vi.fn();
  w.App.connect.setAccess('u1', plans);
  await vi.waitFor(() => expect(w.App.connect.status()).toBe('ready'));
  const body = d.getElementById('body');
  body._copyPill = d.querySelector('.agent-copy-pill');
  const turn = { id: TURN, status: 'completed', consensus: 'It opened in 1925.', question: 'When?', plan_chat: `pc_${DEVICE}_${CHAT}`, agent_settings: { model_id: 'plan:chatgpt:sol' } };
  if (saved) turn.agent_review = w.App.planReview.read(saved, turn.consensus);
  w.App.planReview.sync(turn);
  w.App.planReview.attach(body, turn, { eligible: true });
  const more = () => d.querySelector('.plan-check-more');
  const items = () => [...d.querySelectorAll('.reviewer-row')];
  const words = (item, part) => item.querySelector(`.reviewer-${part}`)?.textContent || '';
  const press = id => items().find(item => item.querySelector('.reviewer-name').textContent === id).click();
  return { w, d, turn, calls, settings, more, items, press, main: () => d.querySelector('.plan-check-press'),
    // Name, what stands at the right, what stands below, and whether it can be pressed.
    rows: () => items().map(item => [words(item, 'name'), words(item, 'value'), words(item, 'note'), !item.hasAttribute('aria-disabled')]),
    marks: () => d.querySelectorAll('.reviewer-end .model-picker-preset-mark').length, out: () => d.querySelector('.reviewer-out')?.textContent || '' };
}

it('names everyone who could check, and shows which AIs read it at consens', async () => {
  const { more, rows, settings, main, marks, out, d } = await boot({ settings: { plan_check_explained: true } });
  expect(main().textContent).toBe('Have Claude check this');
  more().click();
  expect(rows()).toEqual([['Claude', '', '', true], ['ChatGPT', '', '', true], ['consens', '', '2 independent AIs from different providers', true]]);
  expect(marks()).toBe(2);
  expect(out()).toBe('');
  expect(d.querySelector('.reviewer-head').textContent).toBe('This time, check with');
  expect(more().getAttribute('aria-expanded')).toBe('true');
  more().click();
  expect(more().getAttribute('aria-expanded')).toBe('false');
  expect(d.querySelectorAll('.reviewer-menu:not(.is-leaving)').length).toBeLessThan(2);
  expect(settings.has('plan_checker')).toBe(false);
});

it.each([
  ['a used-up plan', { providers: { claude: usedUp('opus') } }, 'Claude', /^Used up until .+\|$/],
  ['an empty allowance', { budget: { state: 'out' } }, 'consens', 'Used up until 01:00|'],
  ['a lineup with nobody in it', { lineup: [] }, 'consens', '|No reviewer chosen'],
  ['a program from before the reviewers', { check: 0 }, 'ChatGPT', '|The consens app on MacBook is out of date.'],
])('says why it cannot check and starts nothing: %s', async (_, options, name, why) => {
  const { more, rows, press, calls } = await boot(options);
  more().click();
  const [, value, note, able] = rows().find(row => row[0] === name);
  expect(`${value}|${note}`)[typeof why === 'string' ? 'toBe' : 'toMatch'](why);
  expect(able).toBe(false);
  press(name);
  expect(calls).toEqual([]);
});

it.each([
  ['a plan that was never connected', { providers: { claude: absent } }, ['ChatGPT', 'consens']],
  ['a plan consens has closed', { plans: { chatgpt: true } }, ['ChatGPT', 'consens']],
])('leaves out %s', async (_, options, names) => {
  const { more, rows } = await boot(options);
  more().click();
  expect(rows().map(([name]) => name)).toEqual(names);
});

it.each([
  ['only consens is left', { providers: { claude: absent }, check: 0 }],
  ['only the plan that answered is left', { providers: { claude: usedUp('opus') }, budget: { state: 'out' } }],
])('has no arrow where %s', async (_, options) => {
  expect((await boot(options)).more()).toBeNull();
});

it('never offers the plan that answered where the program is from before the reviewers', async () => {
  const { more, rows } = await boot({ check: 0 });
  more().click();
  expect(rows().map(([name, , , able]) => [name, able])).toEqual([['Claude', true], ['ChatGPT', false], ['consens', true]]);
});

it('has the plan that answered read it once more, under its own name, and chooses nothing for the next one', async () => {
  const { more, press, calls, settings, d } = await boot({ settings: { plan_checker: 'other', findings_to_agent: false } });
  more().click();
  press('ChatGPT');
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual(['POST', REVIEW, expect.objectContaining({ model_id: 'plan:chatgpt:sol' })]);
  expect(d.querySelector('.review-message-body').textContent).toContain('ChatGPT is checking the answer…');
  expect(d.querySelector('.plan-check-press').textContent).toBe('Have ChatGPT check this');
  expect(more().classList.contains('is-away')).toBe(true);
  expect(settings.get('plan_checker')).toBe('other');
});

it('names the one that was asked when it could not check either', async () => {
  const { more, press, main, d } = await boot({ answer: () => [409, { code: 'limit_reached', resets_at: LATER }] });
  more().click();
  press('ChatGPT');
  await vi.waitFor(() => expect(d.querySelector('.review-message-body[data-state="words"]')?.textContent).toMatch(/^ChatGPT can check again from /));
  expect(main().textContent).toBe('Have Claude check this');
});

it('names it from the chat as well, whoever is chosen for the account', async () => {
  const { d } = await boot({ settings: { plan_checker: 'other' }, saved: { mode: 'audit', status: 'running', source: 'plan', request_id: 'r1', created_at: new Date().toISOString(),
    audit: { reviewers: [{ provider: 'openai', provider_label: 'OpenAI', model: { model: 'sol', label: 'Sol' }, status: 'running' }] } } });
  expect(d.querySelector('.review-message-body').textContent).toContain('ChatGPT is checking the answer…');
});

it('says at consens what goes out until that was read', async () => {
  const { more, out, items, press, calls } = await boot();
  more().click();
  expect(out()).toBe('The chat up to here goes to consens.');
  expect(items()[2].getAttribute('aria-describedby')).toBe('reviewerOut');
  expect(calls).toEqual([]);
  press('consens');
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].slice(0, 2)).toEqual(['PATCH', REVIEW]);
});

it('does without a number of AIs the server did not name', async () => {
  const { more, rows } = await boot({ reviewers: [], settings: { plan_check_explained: true } });
  more().click();
  expect(rows()[2]).toEqual(['consens', '', 'AIs from other providers', true]);
});

it.each([
  [['gemini'], 'An AI from another provider', 1],
  [['gemini', 'openai'], 'An AI from another provider', 1],
  [['anthropic', 'gemini', 'mistral', 'deepseek', 'grok', 'kimi'], '6 independent AIs from different providers', 4],
])('says who reads it with the lineup %j', async (lineup, words, shown) => {
  const { more, rows, marks } = await boot({ lineup });
  more().click();
  expect(rows()[2][2]).toBe(words);
  expect(marks()).toBe(shown);
});

it.each([
  ['low', { state: 'low', percent: '12%' }, '12% left'],
  ['low, but not up to date', { state: 'low', percent: '12%', stale: true }, ''],
  ['ample', { state: 'ok', percent: '60%' }, ''],
])('names the allowance of consens only when it runs low: %s', async (_, budget, words) => {
  const { more, rows } = await boot({ budget });
  more().click();
  expect(rows()[2][1]).toBe(words);
});

it('says what is left of a plan, of ChatGPT only while that is known', async () => {
  const some = (id, minutes) => plan(id, { usage: [{ window: 'five_hour', used: 0.4, resets_at: LATER }], usage_at: new Date(Date.now() - minutes * 60e3).toISOString() });
  for (const [minutes, words] of [[1, '60% left'], [90, '']]) {
    const { more, rows } = await boot({ providers: { claude: some('opus', 1), chatgpt: some('sol', minutes) } });
    more().click();
    expect(rows().slice(0, 2).map(row => row[1])).toEqual(['60% left', words]);
    ctx.dom.window.close();
  }
});
