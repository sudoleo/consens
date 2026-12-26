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

async function boot({ providers = {}, plans = { claude: true, chatgpt: true }, check = 3, checks = { claude: [], chatgpt: [] }, budget = 'ok', settings: own = {}, reviewers = ['anthropic', 'gemini'], lineup, saved, answer } = {}) {
  const calls = [], settings = new Map(Object.entries(own));
  ctx = loadScripts(['static/js/connect.js', 'static/js/connect-key.js', 'static/js/plan-checker.js', 'static/js/popover.js', 'static/js/agent-corrections.js', 'static/js/agent-review.js', 'static/js/review-message.js', 'static/js/plan-review.js', 'static/js/plan-check-menu.js'], {
    body: '<p id="answerStatus"></p><div class="agent-answer"><div id="body"></div><div class="agent-watch-pill-row"><button class="agent-copy-pill"></button></div></div>',
    before(w) {
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.crypto.randomUUID ??= () => 'r1';
      w.Response = Response;
      w.DEFAULT_CONSENSUS_PRESET = 'fast';
      w.renderMarkdownFragment = text => w.document.createTextNode(text);
      w.ResizeObserver = class { observe() {} };
      w.App = {
        withRequestDeadline: run => run(new AbortController().signal), activeConsensusPresetId: () => (lineup ? 'custom' : 'fast'), modelPrefs: [],
        aiConsent: { ensure: async () => true, refused: () => false, needed: () => false }, createModelMark: () => w.document.createElement('img'),
        userSettings: { get: name => settings.get(name), set: (name, value) => { settings.set(name, value); }, onChange() {} },
        tokenBudget: { view: () => ({ state: budget }), resetInfo: () => ({ clock: '01:00', ms: 60e3 }), fromResponse() {} },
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
  const press = id => items().find(item => item.querySelector('.reviewer-name').textContent === id).click();
  return { w, d, turn, calls, settings, more, items, press, main: () => d.querySelector('.plan-check-press'),
    rows: () => items().map(item => [item.querySelector('.reviewer-name').textContent, item.querySelector('.reviewer-note').textContent, !item.hasAttribute('aria-disabled')]) };
}

it('names everyone who could check, with what it counts towards', async () => {
  const { more, rows, settings, main, d } = await boot({ settings: { plan_check_explained: true } });
  expect(main().textContent).toBe('Have Claude check this');
  more().click();
  expect(rows()).toEqual([['Claude', 'Your Claude plan', true], ['ChatGPT', 'Your ChatGPT plan', true], ['consens', 'Your daily allowance, 2 AIs', true]]);
  expect(more().getAttribute('aria-expanded')).toBe('true');
  more().click();
  expect(more().getAttribute('aria-expanded')).toBe('false');
  expect(d.querySelectorAll('.reviewer-menu:not(.is-leaving)').length).toBeLessThan(2);
  expect(settings.has('plan_checker')).toBe(false);
});

it.each([
  ['a used-up plan', { providers: { claude: usedUp('opus') } }, 'Claude', /^Used up until /],
  ['an empty allowance', { budget: 'out' }, 'consens', 'Daily allowance used up until 01:00'],
  ['a lineup with nobody in it', { lineup: true }, 'consens', 'No reviewer chosen'],
])('says why it cannot check and starts nothing: %s', async (_, options, name, why) => {
  const { more, rows, press, calls } = await boot(options);
  more().click();
  const [, note, able] = rows().find(row => row[0] === name);
  expect(note).toMatch(why);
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
  ['only the plan that answered is left', { providers: { claude: usedUp('opus') }, budget: 'out' }],
])('has no arrow where %s', async (_, options) => {
  expect((await boot(options)).more()).toBeNull();
});

it('never offers the plan that answered where the program is from before the reviewers', async () => {
  const { more, rows } = await boot({ check: 0 });
  more().click();
  expect(rows().map(([name, , able]) => [name, able])).toEqual([['Claude', true], ['ChatGPT', false], ['consens', true]]);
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

it('says in the row of consens what goes out until that was read', async () => {
  const { more, rows, press, calls } = await boot();
  more().click();
  expect(rows()[2]).toEqual(['consens', 'The chat up to this answer goes to consens for this. The check uses your daily allowance.', true]);
  expect(calls).toEqual([]);
  press('consens');
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].slice(0, 2)).toEqual(['PATCH', REVIEW]);
});

it('does without a number of AIs the server did not name', async () => {
  const { more, rows } = await boot({ reviewers: [], settings: { plan_check_explained: true } });
  more().click();
  expect(rows()[2]).toEqual(['consens', 'Your daily allowance', true]);
});
