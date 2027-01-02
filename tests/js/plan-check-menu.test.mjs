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

async function boot({ status, providers = {}, extra = [], plans = { claude: true, chatgpt: true }, check = 3, checks = { claude: [], chatgpt: [] }, budget = { state: 'ok' }, settings: own = {}, reviewers = ['anthropic', 'gemini'], lineup, saved, answer } = {}) {
  const calls = [], settings = new Map(Object.entries(own));
  ctx = loadScripts(['static/js/connect.js', 'static/js/connect-details.js', 'static/js/connect-key.js', 'static/js/limits.js', 'static/js/plan-checker.js', 'static/js/popover.js', 'static/js/agent-corrections.js', 'static/js/agent-review.js', 'static/js/review-message.js', 'static/js/plan-review.js', 'static/js/plan-check-menu.js'], {
    body: '<select id="agentModelDropdown"></select><p id="answerStatus"></p><div class="agent-answer"><div id="body"></div><div class="agent-watch-pill-row"><button class="agent-copy-pill"></button></div></div>',
    before(w) {
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.crypto.randomUUID ??= () => 'r1';
      w.Response = Response;
      w.DEFAULT_CONSENSUS_PRESET = 'fast';
      w.renderMarkdownFragment = text => w.document.createTextNode(text);
      w.ResizeObserver = class { observe() {} };
      w.App = {
        withRequestDeadline: run => run(new AbortController().signal), activeConsensusPresetId: () => (lineup ? 'custom' : 'fast'), modelPrefs: (lineup || []).map(provider => ({ provider, checkId: `use-${provider}`, selectId: `model-${provider}`, label: provider })),
        aiConsent: { ensure: async () => true, refused: () => false, needed: () => false }, createModelMark: () => w.document.createElement('img'),
        userSettings: { get: name => settings.get(name), set: (name, value) => { settings.set(name, value); }, onChange() {} },
        tokenBudget: { view: () => budget, resetInfo: () => ({ clock: '01:00', ms: 60e3 }), fromResponse() {} },
        answerCopy: { button() {} }, agentChat: { render() {}, pick: () => null, refreshBudget() {} },
      };
      w.fetch = async (url, options = {}) => {
        const method = options.method || 'GET', path = String(url), body = options.body ? JSON.parse(options.body) : undefined;
        if (path === '/agent/connect') {
          return new Response(JSON.stringify({ review_status: { chatgpt: status }, checks, check_depths: [], reviewers: { chatgpt: reviewers },
            devices: [...extra, { id: DEVICE, name: 'MacBook', platform: 'macos', online: true, ...(check ? { check } : {}), providers: { claude: plan('opus'), chatgpt: plan('sol'), ...providers } }] }));
        }
        calls.push([method, path, body]);
        const given = await (answer ? answer(method, path, body) : new Promise(() => {}));
        return new Response(JSON.stringify(given[1]), { status: given[0] });
      };
    },
  });
  const { window: w, document: d } = ctx;
  for (const provider of lineup || []) {
    const select = Object.assign(d.createElement('select'), { id: `model-${provider}` });
    select.append(new w.Option(provider, provider));
    d.body.append(Object.assign(d.createElement('input'), { type: 'checkbox', id: `use-${provider}`, checked: true }), select);
  }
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
    marks: () => d.querySelectorAll('.reviewer-end .model-picker-preset-mark').length };
}

it('names everyone who could check, and shows which AIs read it at consens', async () => {
  const { more, rows, settings, main, marks, d } = await boot();
  expect(main().textContent).toBe('Have Claude check this');
  more().click();
  expect(rows()).toEqual([['Claude', '', '', true], ['ChatGPT', '', '', true], ['consens', '', '2 independent AIs from different providers', true]]);
  expect(marks()).toBe(2);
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
  expect(d.querySelector('.plan-check-now').textContent).toBe('ChatGPT is checking…Stop');
  expect(d.querySelector('.plan-check-room').textContent).toBe('Have ChatGPT check this');
  expect(d.querySelector('.review-message-body')).toBeNull();
  expect(settings.get('plan_checker')).toBe('other');
});

it('names the one that was asked when it could not check either', async () => {
  const { more, press, main, d } = await boot({ answer: () => [409, { code: 'limit_reached', resets_at: LATER }] });
  more().click();
  press('ChatGPT');
  await vi.waitFor(() => expect(d.querySelector('.plan-check-words')?.textContent).toMatch(/^ChatGPT can check again from /));
  expect(main().textContent).toBe('Have Claude check this');
});

it('names it from the chat as well, whoever is chosen for the account', async () => {
  const { d } = await boot({ settings: { plan_checker: 'other' }, saved: { mode: 'audit', status: 'running', source: 'plan', request_id: 'r1', created_at: new Date().toISOString(),
    audit: { reviewers: [{ provider: 'openai', provider_label: 'OpenAI', model: { model: 'sol', label: 'Sol' }, status: 'running' }] } } });
  expect(d.querySelector('.plan-check-now').textContent).toContain('ChatGPT is checking…');
});

it('chooses who reads at consens one level down, starting from who would have, and checks with them', async () => {
  const { w, d, more, press, calls, marks } = await boot({ settings: { plan_check_explained: true } });
  const { App } = w;
  let own = false;
  App.activeConsensusPresetId = () => (own ? 'custom' : 'fast');
  App.modelPrefs = ['openai', 'anthropic', 'gemini', 'grok'].map(provider => ({ provider, key: provider, label: provider, checkId: `use-${provider}`, selectId: `model-${provider}` }));
  App.runFamilyCap = () => 3;
  for (const { provider, checkId, selectId } of App.modelPrefs) {
    d.body.append(Object.assign(d.createElement('input'), { type: 'checkbox', id: checkId, checked: ['openai', 'grok'].includes(provider) }));
    const select = Object.assign(d.createElement('select'), { id: selectId });
    select.append(Object.assign(d.createElement('option'), { value: `${provider}-1`, textContent: `${provider} 1` }));
    d.body.append(select);
  }
  App.getModelOptionLabel = option => option?.textContent || '';
  App.setModelSelectionState = vi.fn((pref, on) => { d.getElementById(pref.checkId).checked = on; });
  App.markConsensusPresetCustom = () => { own = true; };
  const families = () => [...d.querySelectorAll('.reviewer-family')].map(node => [node.dataset.family, node.getAttribute('aria-checked') === 'true', node.querySelector('.reviewer-value')?.textContent || '']);
  const go = () => d.querySelector('.reviewer-go');
  more().click();
  expect(marks()).toBe(2);
  d.querySelector('.reviewer-set').click();
  expect(families()).toEqual([['openai', false, 'Wrote this answer'], ['anthropic', true, 'anthropic 1'], ['gemini', true, 'gemini 1'], ['grok', false, 'grok 1']]);
  expect(calls).toEqual([]);
  press('grok');
  expect(families().map(([, on]) => on)).toEqual([false, true, true, true]);
  // The maker of this answer keeps its place in the lineup: it checks others'.
  expect(d.getElementById('use-openai').checked).toBe(true);
  expect(d.activeElement.dataset.family).toBe('grok');
  expect(go().textContent).toBe('Check with 3 AIs');
  press('anthropic');
  press('gemini');
  expect(App.setModelSelectionState).not.toHaveBeenCalled();
  expect(own).toBe(false);
  expect(go().textContent).toBe('Check with 1 AI');
  press('grok');
  expect(go()).toBeNull();
  expect(d.querySelector('.reviewer-foot').textContent).toBe('Choose at least one AI to check the answer.');
  // Nobody chosen is no dead end: the way to choose stays.
  d.querySelector('.reviewer-back').click();
  expect(d.querySelector('.reviewer-head').textContent).toBe('This time, check with');
  d.querySelector('.reviewer-set').click();
  press('grok');
  go().click();
  expect(d.querySelector('.reviewer-menu:not(.is-leaving)')).toBeNull();
  await vi.waitFor(() => expect(calls[0]?.slice(0, 2)).toEqual(['PATCH', REVIEW]));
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

it('opens the lineup directly for an unusable choice and discloses the transfer before a check', async () => {
  const { w, d, main, more, calls } = await boot({ plans: { chatgpt: true }, lineup: ['openai', 'gemini'] });
  w.App.getModelOptionLabel = option => option?.textContent || '';
  w.App.setModelSelectionState = (pref, on) => { d.getElementById(pref.checkId).checked = on; };
  w.App.markConsensusPresetCustom = () => {};
  d.getElementById('use-gemini').checked = false;
  w.App.connect.changed();
  expect(main()).toBeNull();
  expect(more().textContent).toBe('Choose a reviewer');
  more().click();
  expect(d.querySelector('.reviewer-go')).toBeNull();
  d.querySelector('[data-family="gemini"]').click();
  expect(d.querySelector('.reviewer-foot').textContent).toContain('consens receives the chat');
  expect(calls).toEqual([]);
  d.querySelector('.reviewer-go').click();
  await vi.waitFor(() => expect(calls[0].slice(0, 2)).toEqual(['PATCH', REVIEW]));
});

it('opens the plan’s model choice when its selected reviewer has disappeared', async () => {
  const { d, main, more, calls, settings } = await boot({ settings: { plan_checker: 'other', plan_checker_claude: 'retired' } });
  expect(main()).toBeNull();
  more().click();
  d.querySelector('[data-model="opus"]').click();
  expect(calls).toEqual([]);
  expect(settings.get('plan_checker_claude')).toBe('retired');
  expect(main().textContent).toBe('Have Claude check this');
});

it('discloses the transfer and daily allowance before sending the chat from the arrow', async () => {
  const { d, more, press, calls } = await boot({ answer: (method, path, body) => method === 'PATCH'
    ? [200, { review: { mode: 'audit', status: 'running', request_id: body.request_id }, request: { answer: 'It opened in 1925.' } }]
    : new Promise(() => {}) });
  more().click();
  const notice = d.querySelector('.reviewer-apart').textContent;
  expect(calls).toEqual([]);
  press('consens');
  await vi.waitFor(() => expect(calls.some(([method, path]) => method === 'POST' && path === '/agent/connect/reviews')).toBe(true));
  expect(calls.at(-1)[2].request.answer).toBe('It opened in 1925.');
  expect(notice).toMatch(/chat up to this answer.*daily allowance/i);
});

it('discloses both terms again beside the start in the lineup reached from the arrow', async () => {
  const { more, d, calls } = await boot({ lineup: ['gemini'] });
  more().click();
  d.querySelector('.reviewer-set').click();
  expect(d.querySelector('.reviewer-foot').textContent).toMatch(/chat up to this answer.*daily allowance/i);
  expect(calls).toEqual([]);
});

it.each(['disabled', 'unavailable', 'busy'])('offers a ready plan by name when the preferred consens is %s', async status => {
  const { main, more, calls, rows, settings } = await boot({ status, settings: { plan_checker: 'consens', plan_checker_known: 'consens', plan_check_confirmed: true } });
  expect(main()?.textContent).toBe('Have Claude check this');
  more().click();
  expect(rows().filter(row => row[3]).map(row => row[0])).toEqual(['Claude', 'ChatGPT']);
  expect(calls).toEqual([]);
  expect(settings.get('plan_checker')).toBe('consens');
});

it('offers the answering plan explicitly if it alone can check', async () => {
  const { main, calls } = await boot({ plans: { chatgpt: true }, status: 'disabled', settings: { plan_checker: 'consens', plan_checker_known: 'consens', plan_check_confirmed: true } });
  expect(main()?.textContent).toBe('Have ChatGPT check this');
  expect(calls).toEqual([]);
});

it('never offers an unsupported self-check as the main action', async () => {
  const { main, calls } = await boot({ check: 0, settings: { plan_checker: 'same' } });
  expect(main().textContent).not.toContain('ChatGPT');
  expect(calls).toEqual([]);
});

it('lets this answer pick another model of its own computer while automatic checks are off', async () => {
  const mac2 = { id: 'mac2', name: 'Other', platform: 'macos', online: true, check: 3, providers: { claude: plan('different'), chatgpt: plan('other') } };
  const { w, d, turn, more, main, calls, settings } = await boot({ extra: [mac2],
    providers: { claude: plan('opus', { models: [{ id: 'opus', label: 'Opus', default: true }, { id: 'mini', label: 'Mini' }] }) },
    answer: () => [422, { code: 'model_unavailable' }] });
  w.App.agentChat.pick = () => 'plan:claude:different#mac2';
  main().click();
  await vi.waitFor(() => expect(main()).toBeNull());
  expect(calls[0][2].model_id).toBe('plan:claude:opus');
  expect(more().textContent).toBe('Choose a reviewer');
  more().click();
  const pick = d.querySelector('.reviewer-menu [data-model="mini"]');
  expect(pick?.textContent).toContain('Mini');
  expect(d.querySelector('[data-model="different"]')).toBeNull();
  pick.click();
  expect(main().textContent).toBe('Have Claude check this');
  expect(calls).toHaveLength(1);
  expect(settings.size).toBe(0);
  const next = { ...turn, id: 'b'.repeat(32) };
  const second = d.createElement('div');
  second.innerHTML = '<div></div><div><button></button></div>';
  d.body.append(second);
  second.firstChild._copyPill = second.querySelector('button');
  w.App.planReview.attach(second.firstChild, next, { eligible: true });
  main().click();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toEqual(['POST', REVIEW, expect.objectContaining({ model_id: 'plan:claude:mini' })]);
  second.querySelector('.plan-check-press').click();
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2][2].model_id).toBe('plan:claude:opus');
});

it('offers a third plan on this computer when the usual other one and consens are away', async () => {
  const { main, calls } = await boot({ plans: { claude: true, chatgpt: true, gemini: true }, check: 0,
    providers: { claude: absent, gemini: plan('flash') }, status: 'disabled' });
  expect(main()?.textContent).toBe('Have Gemini check this');
  expect(calls).toEqual([]);
  main().click();
  await vi.waitFor(() => expect(calls[0]?.[2].model_id).toBe('plan:gemini:flash'));
});

it('does not send a check from a menu after its computer goes offline', async () => {
  const { w, more, press, calls } = await boot();
  more().click();
  w.App.connect.devices()[0].online = false;
  press('consens');
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toEqual([]);
});

it('still offers a plan for this answer from an empty consens selection', async () => {
  const { d, more, calls } = await boot({ lineup: ['openai'], settings: { plan_checker: 'consens', plan_checker_known: 'consens', plan_check_confirmed: true } });
  more().click();
  expect(d.querySelector('.reviewer-menu .reviewer-alternative')?.textContent).toContain('Claude');
  expect(calls).toEqual([]);
});

it('offers no dead-end menu when the computer rejected its only model and consens is off', async () => {
  const { main, more, d, calls } = await boot({ plans: { chatgpt: true }, status: 'disabled',
    answer: () => [422, { code: 'model_unavailable' }] });
  main().click();
  await vi.waitFor(() => expect(d.querySelector('.plan-check-words')?.textContent).toContain('no longer there'));
  expect(main()).toBeNull();
  expect(more()).toBeNull();
  expect(calls).toHaveLength(1);
});

it.each([[false, false], [true, false], [false, true], [true, true]])('describes the consens action before a request (explained: %s, lineup: %s)', async (explained, lineup) => {
  const { d, more, calls, settings } = await boot({ lineup: ['gemini'], settings: { plan_check_explained: explained } });
  more().click();
  if (lineup) d.querySelector('.reviewer-set').click();
  const action = d.querySelector(lineup ? '.reviewer-foot .reviewer-go' : '.reviewer-apart .reviewer-row');
  const hint = d.getElementById(action.getAttribute('aria-describedby'));
  expect(hint?.textContent).toMatch(/chat up to this answer.*daily allowance/i);
  expect(hint.textContent).toContain('consens');
  expect(calls).toEqual([]);
  expect(settings.has('plan_check_confirmed')).toBe(false);
  action.click();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(settings.get('plan_check_read')).toBe(true);
  expect(settings.has('plan_check_confirmed')).toBe(false);
});

it('does not offer an own reviewer when the answering plan is signed out', async () => {
  const { main, more, calls } = await boot({ providers: { chatgpt: plan('sol', { state: 'signed_out' }) } });
  expect(main()?.textContent).toBe('Have consens check this');
  expect(more()).toBeNull();
  expect(calls).toEqual([]);
});

it.each(['signed_out', 'login_expired'])('names the author if it signed out during a request to a different reviewer (%s)', async detail => {
  const providers = {};
  const { d, main, calls } = await boot({ providers, status: 'disabled', answer() {
    providers.chatgpt = plan('sol', { state: 'signed_out', detail });
    return [409, { code: 'signed_out' }];
  } });
  main().click();
  await vi.waitFor(() => expect(d.querySelector('.plan-check-words')?.textContent).toContain('ChatGPT'));
  expect(main()).toBeNull();
  expect(calls).toHaveLength(1);
});

it('does not guess which plan signed out before the computer reports it', async () => {
  const { d, main } = await boot({ answer: () => [409, { code: 'signed_out' }] });
  main().click();
  await vi.waitFor(() => expect(d.querySelector('.plan-check-words')?.textContent).toBeTruthy());
  expect(d.querySelector('.plan-check-words').textContent).not.toContain('Claude is signed out');
});

it('shows the reset time when no model selection could fix the allowance', async () => {
  const { main, more, d, calls } = await boot({ check: 0, plans: { chatgpt: true }, lineup: ['openai'], budget: { state: 'out' } });
  expect(main()).toBeNull();
  expect(more()).toBeNull();
  expect(d.querySelector('.plan-check-words')?.textContent).toContain('01:00');
  expect(calls).toEqual([]);
});

it('returns keyboard focus to the replacement action when choosing a model', async () => {
  const { d, more, main } = await boot({ settings: { plan_checker_claude: 'retired' } });
  more().focus();
  more().click();
  const model = d.querySelector('[data-model="opus"]');
  model.focus();
  model.click();
  expect(d.activeElement === main()).toBe(true);
});

it('describes the main action with its visible terms and drops the reference with the terms', async () => {
  const { w, d, main, settings } = await boot({ plans: { chatgpt: true } });
  const hint = d.querySelector('.plan-check-hint');
  expect(hint).toBeTruthy();
  expect(d.getElementById(main().getAttribute('aria-describedby')) === hint).toBe(true);
  settings.set('plan_check_confirmed', true);
  w.App.planReview.refresh();
  expect(main().hasAttribute('aria-describedby')).toBe(false);
});

it('can ask another plan when the author is only limited', async () => {
  const { main } = await boot({ providers: { chatgpt: usedUp('sol') } });
  expect(main().textContent).toBe('Have Claude check this');
});
