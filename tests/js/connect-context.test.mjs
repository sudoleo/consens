// App.connectContext: how full a chat of an own plan is, and having it
// summarized. The menu around it is model-picker.js, the computer connect.js.
import { afterEach, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const ID = `pc_dev_1_${'c'.repeat(32)}`;
const contexts = [];
afterEach(() => { vi.useRealTimers(); contexts.splice(0).forEach(ctx => ctx.window.close()); });
const later = () => new Promise(resolve => setTimeout(resolve));
const settle = async () => { for (let i = 0; i < 8; i++) await later(); };
const frame = (type, data) => `id: 1\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

function boot(answer, { used = 142_000, can = true, ...more } = {}) {
  const turn = { plan_chat: ID, status: 'completed', agent_settings: { model_id: 'plan:claude:opus' }, agent_context: { used, window: 200_000, ...more } };
  const calls = [];
  const ctx = loadScripts(['static/js/connect-context.js'], {
    body: '<div id="host"></div>',
    before(w) {
      w.auth = { currentUser: { getIdToken: async () => 'token' } };
      w.crypto.randomUUID ||= () => 'one';
      w.Response = Response;
      w.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]), toast: vi.fn(), agentChat: { shownTurn: () => turn },
        connect: { room: () => (turn.agent_context ? { id: ID, device: 'dev_1', plan: 'claude', turn, can, share: 0, words: `${turn.agent_context.used / 2000}%` } : null),
          readContext: value => value, deviceName: () => 'Mac', card: ({ code }) => (code === 'limit_reached' ? { title: 'Usage limit reached', tone: 'partial', body: 'Free again at 5.' } : null),
          fetch: vi.fn(async (url, options = {}) => { calls.push([options.method || 'GET', url, options.body]); return answer(url, options); }) } };
    },
  });
  contexts.push(ctx);
  const { App, document } = ctx.window;
  const host = document.getElementById('host');
  App.connectContext.draw(host);
  return { App, host, turn, calls, press: name => [...host.querySelectorAll('button')].find(node => node.textContent === name) };
}

it('costs nothing until the click, shows that it is at work and then how much room there is', async () => {
  let done;
  const { host, turn, calls, press, App } = boot(() => new Promise(resolve => { done = resolve; }));
  expect(host.textContent).toContain('fills 71%');
  expect(calls).toEqual([]);
  press('Summarize chat').click();
  await settle();
  expect(calls.map(call => call.slice(0, 2))).toEqual([['POST', `/agent/chats/${ID}/shorten`]]);
  expect(JSON.parse(calls[0][2])).toEqual({ client_request_id: expect.any(String), model_id: 'plan:claude:opus' });
  expect(host.querySelector('[role=status]').textContent).toBe('Summarizing earlier messages…');
  expect(press('Summarize chat')).toBeUndefined();
  done(new Response(frame('accepted', {}) + ': still here\n\n' + frame('final', { context: { used: 9000, window: 200_000, shortened: true } })));
  await settle();
  expect(turn.agent_context.used).toBe(9000);
  expect(host.textContent).toContain('fills 4.5%');
  expect(host.querySelector('button')).toBe(null);
  expect(App.toast).not.toHaveBeenCalled();
});

it('says so on the page once the menu is closed', async () => {
  let done;
  const { host, press, App } = boot(() => new Promise(resolve => { done = resolve; }));
  press('Summarize chat').click();
  await settle();
  host.remove();
  done(new Response(frame('final', { context: { used: 9000, window: 200_000, shortened: true } })));
  await settle();
  expect(App.toast).toHaveBeenCalledWith({ message: 'Earlier messages summarized' });
});

it('can be stopped, and leaves the chat as it was', async () => {
  let done;
  const { host, calls, press, turn } = boot(url => (url.endsWith('/stop') ? new Response('{}') : new Promise(resolve => { done = resolve; })));
  press('Summarize chat').click();
  await settle();
  press('Stop').click();
  await settle();
  expect(calls.at(-1)[1]).toMatch(/\/requests\/[^/]+\/stop$/);
  expect(press('Stop').getAttribute('aria-disabled')).toBe('true');
  done(new Response(frame('error', { code: 'cancelled' })));
  await settle();
  expect(turn.agent_context.used).toBe(142_000);
  expect(host.querySelectorAll('[role=status]')).toHaveLength(0);
  expect(press('Summarize chat')).toBeTruthy();
});

it.each([
  ['limit_reached', 200, 'Usage limit reached. Free again at 5.'],
  ['not_shortened', 200, 'This chat can’t be summarized right now. It goes on as it was.'],
  ['nothing_to_shorten', 409, 'This chat can’t be summarized right now. It goes on as it was.'],
  ['busy', 409, 'An answer is already running in this chat'],
])('says why it did not work: %s', async (code, status, words) => {
  const { host, press } = boot(() => (status === 200 ? new Response(frame('error', { code })) : new Response(JSON.stringify({ code }), { status })));
  press('Summarize chat').click();
  await settle();
  expect(host.querySelector('[role=status]').textContent).toBe(words);
});

it('asks the chat where the line broke, for the computer goes on', async () => {
  const page = [{ shortening: true }, { turns: [{ agent_context: { used: 9000, window: 200_000, shortened: true } }] }];
  const { host, press, turn } = boot(url => (url.includes('/conversation') ? new Response(JSON.stringify(page.shift())) : new Response(frame('accepted', {}))));
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  press('Summarize chat').click();
  for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(3000);
  expect(turn.agent_context.used).toBe(9000);
  expect(host.textContent).toContain('4.5%');
});

it('offers nothing where the program does not know it, or where it was just done', () => {
  expect(boot(() => {}, { can: false }).host.querySelector('button')).toBe(null);
  expect(boot(() => {}, { shortened: true }).host.querySelector('button')).toBe(null);
});

it('says that this device is not allowed yet as over the field of a message, and offers to allow it there', async () => {
  const { App, host, press, calls } = boot(() => new Response(JSON.stringify({ code: 'device_unknown' }), { status: 403 }));
  const known = { blocker: null };
  App.connectAccess = { blocker: () => known.blocker, ready: vi.fn(async () => true), unproven: () => '' };
  press('Summarize chat').click();
  await settle();
  expect(host.querySelector('[role=status]').textContent).toBe('Allow this device on Mac once.');
  expect(press('Summarize chat')).toBeUndefined();
  press('Allow').click();
  await settle();
  expect(App.connectAccess.ready).toHaveBeenCalledWith('dev_1');
  expect(press('Summarize chat')).toBeTruthy();
  expect(calls).toHaveLength(1);
  // Known before the click: nothing goes out only to be refused.
  known.blocker = { message: 'Allow this device on Mac once.', action: 'approve', label: 'Show number' };
  App.connectContext.draw(host);
  expect(host.textContent).toContain('Allow this device on Mac once.');
  expect(press('Show number')).toBeTruthy();
  expect(press('Summarize chat')).toBeUndefined();
});

it('says what to do where the clocks differ', async () => {
  const { App, host, press } = boot(() => new Response(JSON.stringify({ code: 'proof_expired' }), { status: 403 }));
  App.connectAccess = { blocker: () => null, unproven: () => 'Set the time.' };
  press('Summarize chat').click();
  await settle();
  expect(host.querySelector('[role=status]').textContent).toBe('Set the time.');
});
