import { afterEach, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

afterEach(() => vi.useRealTimers());

const empty = { revision: 'off', plans: [], hours: [], days: [], sessions: [] };
const totals = () => ({
  ...empty, revision: 'on', plans: ['claude'], reading: { done: 1, total: 3 },
  days: [[new Date().toISOString().slice(0, 10), 0, 'claude-test', 0, 0, 0, 123, 0, 0, 0, 0, 1]],
});

function page(ids = ['mac'], ready = true) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
  const requests = [];
  const store = { get: vi.fn(), remove: vi.fn(), put: vi.fn() };
  const connect = {
    subscribe: listener => { connect.changed = listener; },
    devices: () => ids.map(id => ({ id, name: id, online: true, spends: true })),
    allowed: () => ['claude', 'chatgpt'], status: () => 'ready',
    askUsage: vi.fn(), request: vi.fn(() => new Promise(() => {})),
    ask: (id, method, path, body, options) => new Promise(resolve => requests.push({ id, method, path, body, options, resolve })),
    PROVIDERS: { claude: { name: "Claude" }, chatgpt: { name: "ChatGPT" } },
  };
  const { window: w, document: d } = loadScripts(['static/js/usage-sums.js', 'static/js/usage-page.js'], {
    body: '<div id="usagePage"><p id="usagePageState"></p><div id="usagePageBody"></div></div>',
    before(win) {
      Object.assign(win, { Date, setTimeout, clearTimeout, auth: { currentUser: { uid: 'one' } } });
      connect.user = () => ready ? win.auth.currentUser?.uid : "";
      win.App = {
        connect, connectAccess: { ready: async () => true }, deviceStore: { area: () => store },
        limits: { plans: () => ({ sources: [] }) }, createModelMark: () => win.document.createElement('span'),
      };
    },
  });
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const reply = async (index, answer) => { requests[index].resolve(answer); await settle(); };
  return { w, d, requests, connect, store, settle, reply, claude: d.querySelector('input[value=claude]') };
}

it('waits for the account before fetching prices and loads them as soon as access arrives', () => {
  const { connect, requests } = page(['mac'], false);
  expect(connect.request).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
  connect.user = () => 'one';
  connect.changed({ account: true });
  expect(connect.request).toHaveBeenCalledExactlyOnceWith('GET', '/api/my/usage');
  expect(requests).toHaveLength(1);
});

it('offers a signed choice before prices arrive, revokes during a poll and drops the stale reply', async () => {
  const { d, requests, connect, store, settle, reply, claude } = page();
  expect(connect.askUsage).toHaveBeenCalledOnce();
  expect(requests[0].path).toBe('/usage/history');
  expect(requests[0].body).not.toHaveProperty('on');
  await reply(0, empty);
  expect(store.remove.mock.calls[0][0]('mac')).toBe(true);
  expect(claude.checked).toBe(false);
  expect(d.querySelector('.usage-main').hidden).toBe(true);
  claude.click();
  await settle();
  expect(requests[1]).toMatchObject({ body: { plan: 'claude', on: true, revision: 'off' }, options: { sign: true } });
  await reply(1, totals());
  expect(d.querySelector('.usage-big').textContent).toBe('123');
  await settle(1201);
  expect(requests).toHaveLength(3);
  claude.click();
  expect(requests[3]).toMatchObject({ body: { plan: 'claude', on: false, revision: 'on' }, options: { sign: false } });
  expect(d.querySelector('.usage-big').textContent).toBe('–');
  await reply(3, empty);
  await reply(2, totals());
  expect(claude.checked).toBe(false);
  expect(d.querySelector('.usage-main').hidden).toBe(true);
  expect(d.querySelector('.usage-table tbody').textContent).toBe('');
  expect(store.put).not.toHaveBeenCalled();
});

it('forgets a pending history reply and the numbers on screen on an account change', async () => {
  const { w, d, reply, settle, claude } = page();
  await reply(0, totals());
  await settle(1201);
  w.auth.currentUser = { uid: 'two' };
  w.dispatchEvent(new w.Event('consensio:auth-state'));
  expect(d.querySelector('.usage-main').hidden).toBe(true);
  await reply(2, empty);
  await reply(1, totals());
  expect(claude.checked).toBe(false);
  expect(d.querySelector('.usage-big').textContent).toBe('–');
});

it('does not send a grant when the browser approval is cancelled', async () => {
  const { w, requests, reply, settle, claude } = page();
  await reply(0, empty);
  w.App.connectAccess.ready = async () => false;
  claude.click();
  await settle();
  expect(requests).toHaveLength(2);
  expect(requests[1].body).not.toHaveProperty('on');
  await reply(1, empty);
  expect(claude.checked).toBe(false);
  expect(claude.disabled).toBe(false);
});

it('waits for the selected computer after a tab switch, even when another answers first', async () => {
  const { w, d, connect, reply } = page(['mac', 'studio']);
  const studio = totals();
  studio.days[0][6] = 456;
  await reply(0, totals());
  await reply(1, studio);
  const selector = d.querySelector('.usage-computer');
  const big = d.querySelector('.usage-big');
  selector.value = 'studio';
  selector.dispatchEvent(new w.Event('change'));
  expect(big.textContent).toBe('456');
  for (const hidden of [true, false]) {
    Object.defineProperty(d, 'hidden', { configurable: true, value: hidden });
    d.dispatchEvent(new w.Event('visibilitychange'));
  }
  await reply(2, totals());
  expect(selector.value).toBe('studio');
  expect(big.textContent).toBe('–');
  await reply(3, studio);
  expect(big.textContent).toBe('456');
  connect.devices = () => [{ id: 'mac', online: true, spends: true }];
  w.App.usagePage.render();
  expect(big.textContent).toBe('123');
});

it('keeps current Gemini limits separate from historical totals and drops expired readings', async () => {
  const { w, d, connect, requests, reply } = page();
  await reply(0, totals());
  connect.PROVIDERS.gemini = { name: 'Gemini', family: 'gemini' };
  connect.allowed = () => ['claude', 'chatgpt', 'gemini'];
  const source = { id: 'gemini:mac', plan: 'gemini', name: 'Gemini', about: '', where: 'Mac', old: '', rows: [
    { id: 'five_hour', name: '5 hours', share: 0.75, left: '75%' },
    { id: 'seven_day', name: 'Week', share: 0.9792, left: '97%' },
  ] };
  const sources = [source];
  w.App.limits.plans = () => ({ sources, joins: [] });
  const render = () => w.App.usagePage.render();
  render();
  const live = d.querySelector('.usage-live');
  expect(live.textContent).toContain('Gemini · Mac');
  expect(live.textContent).toContain('25% of five-hour limit used');
  expect(live.textContent).toContain('2.08% of weekly limit used');
  expect(d.querySelector('input[value=gemini]')).toBeNull();
  expect(d.querySelector('.usage-big').textContent).toBe('123');
  source.rows[0].over = true;
  source.old = 'as of yesterday';
  render();
  expect(live.textContent).not.toContain('25%');
  expect(live.textContent).toContain('as of yesterday');
  const asked = requests.length;
  connect.allowed = () => ['gemini'];
  connect.changed({ account: true });
  expect(requests).toHaveLength(asked);
  expect(live.closest('section').hidden).toBe(false);
  expect(d.querySelector('.usage-main').hidden).toBe(true);
  source.rows = [];
  source.old = '';
  render();
  expect(live.textContent).toContain('No details yet');
  expect(live.textContent).not.toContain('%');
  sources.pop();
  render();
  expect(live.hidden).toBe(true);
  expect(live.textContent).toBe('');
});

it('promises and asks nothing for a plan whose use nobody writes down', async () => {
  const { w, d, connect, requests, reply } = page();
  await reply(0, totals());
  const asked = requests.length;
  connect.allowed = () => ['gemini'];
  connect.changed({ account: true });
  expect(requests).toHaveLength(asked);
  for (const part of ['.usage-invite', '.usage-main']) expect(d.querySelector(part).hidden).toBe(true);
  expect(d.querySelector('.usage-source')).toBeNull();
  connect.devices = () => [];
  connect.allowed = () => ['claude', 'gemini'];
  w.App.connect.PROVIDERS.gemini = { name: 'Gemini' };
  connect.changed({ account: true });
  expect(d.querySelector('.usage-invite').textContent).toContain('Connect Claude, and this page shows');
});

it('allows withdrawing a suspended source but counts only the available plan', async () => {
  const { d, connect, requests, reply, claude } = page();
  connect.allowed = () => ['chatgpt'];
  const mixed = totals();
  const codex = [...mixed.days[0]];
  [codex[1], codex[2], codex[6]] = [1, 'gpt-test', 45];
  mixed.days.push(codex);
  await reply(0, { ...mixed, plans: ['chatgpt'], suspended: ['claude'] });
  expect(claude.checked).toBe(true);
  expect(claude.disabled).toBe(false);
  expect(claude.parentElement.hidden).toBe(false);
  expect(d.querySelector('.usage-source [role=status]').textContent).toContain('Claude');
  expect(d.querySelector('.usage-big').textContent).toBe('45');
  claude.click();
  expect(requests[1]).toMatchObject({ body: { plan: 'claude', on: false, revision: 'on' }, options: { sign: false } });
  await reply(1, { ...empty, plans: ['chatgpt'], days: [codex] });
  expect(claude.parentElement.hidden).toBe(true);
  expect(d.querySelector('.usage-big').textContent).toBe('45');
});

it('ignores a delayed server measurement after leaving and returning to the same account', async () => {
  const { w, d, connect, settle } = page();
  const polls = [];
  connect.request = () => new Promise(resolve => polls.push(resolve));
  for (const uid of ['two', 'one', 'two']) {
    w.auth.currentUser = { uid };
    w.dispatchEvent(new w.Event('consensio:auth-state'));
  }
  const answer = requests => ({ consens: [{ day: '2026-12-26', requests, tokens: [123] }] });
  polls[2](answer(42));
  await settle();
  polls[0](answer(99));
  await settle();
  expect(d.querySelector('.usage-own-line').textContent).toContain('42');
});

it('immediately hides a lost plan and drops its pending poll even when access returns', async () => {
  const { d, connect, reply, settle, claude } = page();
  await reply(0, totals());
  await settle(1201);
  connect.allowed = () => ['chatgpt'];
  connect.changed();
  expect(d.querySelector('.usage-main').hidden).toBe(true);
  expect(d.querySelector('.usage-table tbody').textContent).toBe('');
  await reply(2, { ...empty, suspended: ['claude'] });
  expect(claude.checked).toBe(true);
  connect.allowed = () => ['claude', 'chatgpt'];
  connect.changed();
  await reply(3, empty);
  await reply(1, totals());
  expect(claude.checked).toBe(false);
  expect(d.querySelector('.usage-big').textContent).toBe('–');
});

it('refreshes incomplete totals on range changes, new replies and withdrawal, excluding suspended sources', async () => {
  const { d, reply, settle, claude } = page();
  const warning = d.querySelector('.usage-incomplete');
  const mixed = { ...totals(), suspended: ['chatgpt'], skipped: [
    [Date.now(), 0, 1], [Date.now() - 3 * 86400e3, 0, 2], [null, 0, 1], [Date.now(), 1, 99], [null, 1, 99],
  ] };
  await reply(0, mixed);
  expect(warning.textContent).toBe('Totals are incomplete. Connect skipped 3 entries in this period. Connect skipped 1 entry with no readable date.');
  d.querySelector('button[data-value="1"]').click();
  expect(warning.textContent).toBe('Totals are incomplete. Connect skipped 1 entry in this period. Connect skipped 1 entry with no readable date.');
  await settle(1201);
  await reply(1, { ...mixed, reading: undefined, skipped: [[Date.now() - 3 * 86400e3, 0, 2]] });
  expect(warning.textContent).toBe('');
  d.querySelector('button[data-value="30"]').click();
  expect(warning.textContent).toBe('Totals are incomplete. Connect skipped 2 entries in this period.');
  claude.click();
  expect(warning.textContent).toBe('');
});

it('does not claim no usage when every record was unreadable', async () => {
  const { d, reply } = page();
  await reply(0, { ...totals(), days: [], reading: undefined, skipped: [[Date.now(), 0, 1]] });
  expect(d.querySelector('.usage-incomplete').textContent).toContain('Totals are incomplete');
  expect(d.querySelector('.usage-big').textContent).toBe('–');
  expect(d.querySelector('.usage-sum-small').textContent).toBe('');
});

it.each([
  [[{ requests: 1, tokens: null }], 'Tokens unavailable'],
  [[{ requests: 2, tokens: [10, 5], incomplete: true }], '15 measured tokens · usage incomplete'],
  [[{ requests: 1, tokens: null }, { requests: 1, tokens: [10] }], '10 measured tokens · usage incomplete'],
])('distinguishes missing measurements from zero for %j', async (days, expected) => {
  const { w, d, connect, settle } = page();
  w.auth.currentUser = { uid: 'two' };
  connect.request = async () => ({ consens: days.map((row, i) => ({ day: '2026-12-2' + (6 - i), ...row })) });
  w.dispatchEvent(new w.Event('consensio:auth-state'));
  await settle();
  expect(d.querySelector('.usage-own-line').textContent).toContain(expected);
});

it('refreshes the usage query across UTC midnight even within the five-minute cache', async () => {
  const { w, connect, settle } = page();
  vi.setSystemTime(new Date('2026-12-26T23:59:30Z'));
  connect.request = vi.fn(async () => ({ consens: [] }));
  w.auth.currentUser = { uid: 'two' };
  w.dispatchEvent(new w.Event('consensio:auth-state'));
  await settle(60001);
  expect(connect.request).toHaveBeenCalledTimes(2);
});

it('labels the UTC day separately from the rolling 24 hours on the computer', async () => {
  const { w, d, connect, settle, reply } = page();
  w.auth.currentUser = { uid: 'two' };
  connect.request = async () => ({ consens: [
    { day: '2026-12-25', requests: 9, tokens: [90] },
    { day: '2026-12-26', requests: 1, tokens: [10] },
  ] });
  w.dispatchEvent(new w.Event('consensio:auth-state'));
  await reply(1, totals());
  d.querySelector('button[data-value="1"]').click();
  await settle();
  expect(d.querySelector('.usage-own-line').textContent).toBe('Today so far (UTC) · 1 request · 10 tokens');
});

it('keeps the retry delay if the usage server fails just after midnight', async () => {
  const { w, connect, settle } = page();
  vi.setSystemTime(new Date('2026-12-27T00:00:30Z'));
  connect.request = vi.fn(async () => { throw new Error('offline'); });
  w.auth.currentUser = { uid: 'two' };
  w.dispatchEvent(new w.Event('consensio:auth-state'));
  await settle();
  connect.changed();
  expect(connect.request).toHaveBeenCalledTimes(1);
});
