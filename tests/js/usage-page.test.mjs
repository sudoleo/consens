import { afterEach, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

afterEach(() => vi.useRealTimers());

const empty = { revision: 'off', plans: [], hours: [], days: [], sessions: [] };
const totals = () => ({
  ...empty, revision: 'on', plans: ['claude'], reading: { done: 1, total: 3 },
  days: [[new Date().toISOString().slice(0, 10), 0, 'claude-test', 0, 0, 0, 123, 0, 0, 0, 0, 1]],
});

function page(ids = ['mac']) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
  const requests = [];
  const store = { get: vi.fn(), remove: vi.fn(), put: vi.fn() };
  const connect = {
    devices: () => ids.map(id => ({ id, name: id, online: true, spends: true })),
    allowed: () => ['claude', 'chatgpt'], status: () => 'ready',
    askUsage: vi.fn(), request: () => new Promise(() => {}),
    ask: (id, method, path, body, options) => new Promise(resolve => requests.push({ id, method, path, body, options, resolve })),
    PROVIDERS: { claude: {}, chatgpt: {} },
  };
  const { window: w, document: d } = loadScripts(['static/js/usage-sums.js', 'static/js/usage-page.js'], {
    body: '<div id="usagePage"><p id="usagePageState"></p><div id="usagePageBody"></div></div>',
    before(win) {
      Object.assign(win, { Date, setTimeout, clearTimeout, auth: { currentUser: { uid: 'one' } } });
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
