// App.connectDesktop (static/js/connect-desktop.js): the address the consens
// app opens in the browser. Anyone can put one behind a link, so what is read
// from it and where the page may go are the whole safety of the hand-over.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const STATE = 'ab'.repeat(32);
const CODE = 'ABCDE-23456';
const call = (more = {}) => ({ connect: ['desktop'], port: ['49152'], state: [STATE], opened: [String(Date.now())], ...more });
const TARGET = `http://127.0.0.1:49152/pair?code=${CODE}&state=${STATE}&check=${STATE}`;
const WAITING = { status: 'waiting' };

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; vi.useRealTimers(); });

function boot(arrived = null, { uid = 'u1', plans = ['claude'], made = { code: CODE, pairing_id: 'p1', number: '1234 5678' }, stored = null, agrees = true, leave = 0, outcome = { status: 'connected', device_id: 'dev_1' } } = {}) {
  const seen = [], display = vi.fn();
  ctx = loadScripts(['static/js/connect-desktop.js', 'static/js/desktop-pairing.js'], { before(w) {
    w.Date = Date;
    if (stored) w.sessionStorage.setItem('consensio.desktopCall.v1', JSON.stringify(stored));
    w.auth = { currentUser: uid ? { uid, email: "person@example.invalid" } : null };
    w.fetch = vi.fn(async () => Response.json({}));
    w.App = { connectKey: { sum: async () => STATE }, takeDesktopCall: () => arrived, planAccess: { uid }, authState: { known: true, uid }, toast: vi.fn(), openAuthModal: vi.fn(),
      connect: { subscribe: vi.fn(), allowed: () => plans, load: vi.fn(async () => true), devices: () => [{ id: 'dev_1' }],
        request: vi.fn(async (method, path) => (method === 'POST' ? made : outcome)) },
      connectSetup: { takeDownload: vi.fn(), cancelCode: vi.fn(), newPairing: body => w.App.connect.request('POST', '/agent/connect/pairings', body),
        handOver: vi.fn(async run => {
          if (!await agrees) return false;
          const error = await run(() => true, display).then(() => null, error => error);
          if (error) seen.push(error.code || error.message);
          // Without a step of its own for it, the dialog offers Try again and stays open.
          return error && !error.code ? new Promise(() => {}) : !error;
        }),
        open: vi.fn(), update: vi.fn(), expiredReturn: vi.fn(), returnIssue: vi.fn() } };
  } });
  const client = ctx.window.App.desktopPairing;
  ctx.window.App.desktopPairing = { ...client, run: options => client.run({ ...options, leave, navigate: target => seen.push(target) }) };
  return { w: ctx.window, App: ctx.window.App, desktop: ctx.window.App.connectDesktop, seen, display };
}

describe('what an address may say', () => {
  it.each([
    ['desktop', call(), { port: 49152, state: STATE }],
    ['the older name', call({ connect: ['mac'] }), { port: 49152, state: STATE }],
    ['the lowest port', call({ port: ['1024'] }), { port: 1024, state: STATE }],
    ['the highest port', call({ port: ['65535'] }), { port: 65535, state: STATE }],
    ['the way back', { connect: ['done'] }, { done: true }],
    ['a new version', { connect: ['desktop-update'] }, { update: true }],
    ['a new version for an older download', { connect: ['desktop-update'], have: ['1.17.21'] }, { update: true, have: '1.17.21' }],
    ['a version that is none', { connect: ['desktop-update'], have: ['1.17.21<b>'] }, { update: true }],
    ['a link the app had already used', { connect: ['done'], state: [STATE], reason: ['used'] }, { done: true, state: STATE, reason: 'used' }],
    ['a reason it does not know', { connect: ['done'], state: [STATE], reason: ['<b>'] }, { done: true, state: STATE }],
  ])('takes %s', (_, raw, expected) => { expect(boot().desktop.read(raw)).toEqual(expected); });

  it.each([
    ['nothing', undefined], ['another call', call({ connect: ['other'] })], ['two calls', call({ connect: ['desktop', 'done'] })],
    ['a system port', call({ port: ['80'] })], ['a port below the range', call({ port: ['1023'] })], ['a port above it', call({ port: ['65536'] })],
    ['a port with a host', call({ port: ['49152@evil.example'] })], ['a port with a path', call({ port: ['49152/x'] })],
    ['a port with a sign', call({ port: ['+4915'] })], ['a port in hex', call({ port: ['0xC000'] })], ['a port with zeros', call({ port: ['049152'] })],
    ['a port with a line end', call({ port: ['49152\n'] })], ['two ports', call({ port: ['49152', '80'] })], ['no port', call({ port: [] })],
    ['a short state', call({ state: ['a'.repeat(31)] })], ['a long state', call({ state: ['a'.repeat(65)] })],
    ['a state with a parameter', call({ state: [`${'a'.repeat(40)}&code=x`] })], ['a state with a line end', call({ state: [`${'a'.repeat(40)}\n`] })],
    ['two states', call({ state: [STATE, STATE] })],
  ])('refuses %s', (_, raw) => { expect(boot().desktop.read(raw)).toBe(null); });

  it("goes to this computer itself, and asks it nothing in the background", async () => {
    const { w, App, seen } = boot(call(), { outcome: WAITING });
    await vi.waitFor(() => expect(seen).toEqual([TARGET]));
    expect(w.fetch).not.toHaveBeenCalled();
    for (const [port, state, code, check] of [["80", STATE, CODE, STATE], ["49152@evil.example", STATE, CODE, STATE], ["49152", "x", CODE, STATE],
      ["49152", STATE, "x&next=//evil.example", STATE], ["49152", STATE, CODE, "x"]]) expect(App.desktopPairing.address({ port, state }, code, check)).toBe("");
  });
});

describe('loading the desktop dialog', () => {
  it('discards a pending call when a mail link lands in an already confirmed session', async () => {
    vi.useFakeTimers();
    const { App, w, seen } = boot(null, { stored: { port: 49152, state: STATE, at: Date.now() } });
    App.ignoredSignInLink = true;
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connectSetup.handOver).not.toHaveBeenCalled();
    expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toBeNull();
    expect(seen).toEqual([]);
  });

  it('needs no setup bundle for an ordinary visit or a guest', async () => {
    vi.useFakeTimers();
    for (const [arrival, uid] of [[null, 'u1'], [call(), '']]) {
      const { App } = boot(arrival, { uid });
      App.later = { load: vi.fn() };
      await vi.advanceTimersByTimeAsync(10);
      expect(App.later.load).not.toHaveBeenCalled();
      expect(App.connect.request).not.toHaveBeenCalled();
      ctx.window.close();
    }
  });

  it('retains the call if setup could not load and hands it over just once on retry', async () => {
    vi.useFakeTimers();
    const { App, desktop, seen } = boot(call());
    App.later = { load: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true) };
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connect.request).not.toHaveBeenCalled();
    await Promise.all([desktop.check(), desktop.check()]);
    expect(App.later.load.mock.calls).toEqual([['connect-setup'], ['connect-setup']]);
    expect(seen).toHaveLength(1);
    expect(App.connect.request.mock.calls.filter(([method]) => method === 'POST')).toHaveLength(1);
  });

  it.each([call(), { connect: ['done'] }, { connect: ['desktop-update'] }])('drops a pending call on account change during setup load (%j)', async arrival => {
    vi.useFakeTimers();
    const { App, w, desktop, seen } = boot(arrival);
    let release;
    App.later = { load: () => new Promise(resolve => { release = resolve; }) };
    await vi.advanceTimersByTimeAsync(10);
    App.connect.subscribe.mock.calls[0][0]({ account: true });
    release(true);
    await vi.advanceTimersByTimeAsync(10);
    await desktop.check();
    expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toBeNull();
    expect(App.connect.request).not.toHaveBeenCalled();
    expect(App.connect.load).not.toHaveBeenCalled();
    expect(App.connectSetup.handOver).not.toHaveBeenCalled();
    expect(App.connectSetup.update).not.toHaveBeenCalled();
    expect(App.connectSetup.open).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });
});

describe('the hand-over', () => {
  it('goes back to the app with a fresh code and keeps only which one it was', async () => {
    const { w, seen } = boot(call(), { outcome: WAITING });
    await vi.waitFor(() => expect(seen).toEqual([TARGET]));
    expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toContain('"pairing":"p1"');
    expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).not.toContain(CODE);
  });

  it('makes no code for an address from elsewhere before the person agrees', async () => {
    let agree;
    const { App, seen } = boot(call(), { agrees: new Promise(resolve => { agree = resolve; }) });
    await vi.waitFor(() => expect(App.connectSetup.handOver).toHaveBeenCalledWith(expect.any(Function), { until: expect.any(Number), restore: expect.any(Function) }));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(App.connect.request).not.toHaveBeenCalled();
    agree(true);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
  });

  it('keeps the original call for Try again after a failed request', async () => {
    vi.useFakeTimers();
    const { App, w, desktop, seen } = boot(call(), { outcome: WAITING });
    App.connect.request.mockRejectedValueOnce(new Error('offline'));
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(['offline']);
    expect(JSON.parse(w.sessionStorage.getItem('consensio.desktopCall.v1'))).toMatchObject({ port: 49152, state: STATE });
    // The dialog retries its own callback. A concurrent auth event must not
    // submit another call or open a second dialog.
    const [retry] = App.connectSetup.handOver.mock.calls[0];
    App.connectSetup.handOver(retry);
    desktop.check();
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connectSetup.handOver).toHaveBeenCalledTimes(2);
    expect(App.connect.request.mock.calls.filter(([method]) => method === 'POST')).toHaveLength(2);
    expect(seen).toEqual(['offline', TARGET]);
    expect(JSON.parse(w.sessionStorage.getItem('consensio.desktopCall.v1'))).toMatchObject({ pairing: 'p1', uid: 'u1', state: STATE, at: expect.any(Number) });
  });

  it('does not send a code if the account changed while awaiting confirmation', async () => {
    vi.useFakeTimers();
    let agree;
    const { App, seen } = boot(call(), { agrees: new Promise(resolve => { agree = resolve; }) });
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connectSetup.handOver).toHaveBeenCalledOnce();
    App.connect.subscribe.mock.calls[0][0]({ account: true });
    agree(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connect.request).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('ignores a late code after an account change', async () => {
    vi.useFakeTimers();
    const { App, w, seen } = boot(call());
    let finish;
    App.connect.request.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(10);
    App.connect.subscribe.mock.calls[0][0]({ account: true });
    finish({ code: CODE, pairing_id: 'p1' });
    await vi.advanceTimersByTimeAsync(10);
    expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toBeNull();
    expect(seen).toEqual([]);
  });

  it('forgets the call when the person does not agree', async () => {
    const { w, App, desktop, seen } = boot(call(), { agrees: false });
    await vi.waitFor(() => expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toBe(null));
    desktop.check();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(App.connectSetup.handOver).toHaveBeenCalledTimes(1);
    expect(App.connect.request).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('waits for confirmation on every visit', async () => {
    vi.useFakeTimers();
    const { App, seen } = boot(call(), { agrees: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connectSetup.handOver).toHaveBeenCalledOnce();
    expect(App.connect.request).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('shows the next step for a malformed desktop request', async () => {
    vi.useFakeTimers();
    const { App } = boot(call({ state: [STATE, STATE] }));
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connectSetup.expiredReturn).toHaveBeenCalledOnce();
    expect(App.connect.request).not.toHaveBeenCalled();
  });

  it('keeps the original start when a request is opened again', async () => {
    vi.useFakeTimers();
    const { App } = boot(call({ opened: [String(Date.now() - 600000)] }));
    await vi.advanceTimersByTimeAsync(10);
    expect(App.connectSetup.expiredReturn).toHaveBeenCalledOnce();
    expect(App.connect.request).not.toHaveBeenCalled();
    expect(App.connectSetup.handOver).not.toHaveBeenCalled();
  });

  it('requires the return to match this tab and account', async () => {
    vi.useFakeTimers();
    const state = "a".repeat(64);
    for (const stored of [{ uid: "u2", state }, { uid: "u1", state: "b".repeat(64) }]) {
      const { App, w } = boot({ connect: ["done"], state: [state] },
        { stored: stored && { ...stored, pairing: "p1", at: Date.now() } });
      await vi.advanceTimersByTimeAsync(10);
      expect(App.connectSetup.open).not.toHaveBeenCalled();
      expect(App.connectSetup.expiredReturn).toHaveBeenCalledOnce();
      expect(App.connect.request).not.toHaveBeenCalled();
      w.close();
    }
  });

  it('binds the code to the program whose secret the state stands for', async () => {
    const state = 'a1'.repeat(32);
    const { App } = boot(call({ state: [state] }));
    await vi.waitFor(() => expect(App.connect.request).toHaveBeenCalledWith('POST', '/agent/connect/pairings', { challenge: state }));
    ctx.window.close();
    const older = boot(call({ connect: ['mac'], state: ['Ab3_-'.repeat(8)] }));
    await vi.waitFor(() => expect(older.App.connectSetup.expiredReturn).toHaveBeenCalledOnce());
    expect(older.App.connect.request).not.toHaveBeenCalled();
  });

  it('goes nowhere with a code of another form', async () => {
    const { seen } = boot(call(), { made: { code: 'x&next=//evil.example', pairing_id: 'p1', number: '1234 5678' } });
    await vi.waitFor(() => expect(seen).toEqual(['That didn’t work. Try again.']));
  });

  it('asks a guest to log in first and asks for no code meanwhile', async () => {
    const { w, App } = boot(call(), { uid: '' });
    await vi.waitFor(() => expect(App.openAuthModal).toHaveBeenCalledTimes(1));
    expect(App.connect.request).not.toHaveBeenCalled();
    expect(JSON.parse(w.sessionStorage.getItem('consensio.desktopCall.v1'))).toMatchObject({ port: 49152, state: STATE });
  });

  it('goes on after the log-in, but not once the app has stopped waiting', async () => {
    const waiting = { port: 49152, state: STATE };
    const { seen } = boot(null, { stored: { ...waiting, at: Date.now() - 60e3 } });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    ctx.window.close();
    const late = boot(null, { stored: { ...waiting, at: Date.now() - 11 * 60e3 } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(late.App.connectSetup.handOver).not.toHaveBeenCalled();
  });

  it('an account without own plans hears it and gets no code', async () => {
    const { App } = boot(call(), { plans: [] });
    await vi.waitFor(() => expect(App.toast).toHaveBeenCalledTimes(1));
    expect(App.connect.request).not.toHaveBeenCalled();
  });

  function returning(age = 0) {
    vi.useFakeTimers();
    return boot({ connect: ['done'] }, { stored: { pairing: 'p1', at: Date.now() - age } });
  }

  it('rechecks the same pairing after a network error and a failed list, even on a late return', async () => {
    const { App } = returning(11 * 60e3);
    App.connect.request.mockRejectedValueOnce(new TypeError('offline'));
    App.connect.load.mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(App.connect.request.mock.calls).toEqual(Array(3).fill(['GET', '/agent/connect/pairings/p1']));
    expect(App.connect.load).toHaveBeenCalledTimes(2);
    expect(App.connectSetup.open).toHaveBeenCalledExactlyOnceWith({ device: 'dev_1', fresh: true });
    expect(App.toast).not.toHaveBeenCalled();
  });

  it('offers a restart on a confirmed expiry even after a transient failure', async () => {
    const { App } = returning();
    App.connect.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 'expired' });
    await vi.advanceTimersByTimeAsync(10000);
    expect(App.connect.request).toHaveBeenCalledTimes(2);
    expect(App.connect.load).not.toHaveBeenCalled();
    expect(App.connectSetup.expiredReturn).toHaveBeenCalledTimes(1);
    expect(App.connectSetup.open).not.toHaveBeenCalled();
    expect(App.toast).not.toHaveBeenCalled();
  });

  it('never substitutes another computer for the one removed during the return from the app', async () => {
    const { App, desktop } = returning();
    App.connect.devices = () => [{ id: 'dev_2' }];
    await vi.advanceTimersByTimeAsync(10000);
    await desktop.check();
    expect(App.connect.request).toHaveBeenCalledTimes(3);
    expect(App.connectSetup.returnIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "uncertain" }));
    expect(App.connectSetup.open).not.toHaveBeenCalled();
  });

  it.each(['account', 'another pairing'])('ignores a delayed retry after a change of %s', async change => {
    const { App, desktop } = returning();
    App.connect.request.mockRejectedValueOnce(new Error('offline'));
    let finish;
    App.connect.load.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(finish).toBeTypeOf('function');
    if (change === 'account') App.connect.subscribe.mock.calls[0][0]({ account: true });
    else desktop.cancelReturn();
    finish(true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(App.connect.request).toHaveBeenCalledTimes(2);
    expect(App.connectSetup.open).not.toHaveBeenCalled();
    expect(App.connectSetup.expiredReturn).toHaveBeenCalledTimes(change === "account" ? 1 : 0);
  });

  it('shows the computer that was just connected, and where a new version is', async () => {
    const back = boot({ connect: ['done'] }, { stored: { pairing: 'p1', at: Date.now() } });
    await vi.waitFor(() => expect(back.App.connectSetup.open).toHaveBeenCalledWith({ device: 'dev_1', fresh: true }));
    ctx.window.close();
    const update = boot({ connect: ['desktop-update'] });
    await vi.waitFor(() => expect(update.App.connectSetup.update).toHaveBeenCalledTimes(1));
  });
});

it("will not keep a future call or start one left open past its deadline", async () => {
  vi.useFakeTimers();
  const waiting = { port: 49152, state: STATE };
  const future = boot(null, { stored: { ...waiting, at: Date.now() + 100000 } });
  await vi.advanceTimersByTimeAsync(10);
  expect(future.App.connect.request).not.toHaveBeenCalled();
  future.w.close();
  const { w, App, desktop } = boot(call(), { uid: "" });
  await vi.advanceTimersByTimeAsync(610000);
  w.auth.currentUser = { uid: "u" };
  App.planAccess.uid = "u";
  await desktop.check();
  expect(App.connect.request).not.toHaveBeenCalled();
});

it('cancels the desktop target when a guest dismisses the login', async () => {
  vi.useFakeTimers();
  const { w, App, desktop } = boot(call(), { uid: '' });
  await desktop.check();
  desktop.cancelPending();
  expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toBeNull();
  w.auth.currentUser = { uid: 'later' };
  App.planAccess.uid = 'later';
  await desktop.check();
  expect(App.connectSetup.handOver).not.toHaveBeenCalled();
});

it('keeps only the live desktop request through a confirmed account switch, without renewing its deadline', async () => {
  vi.useFakeTimers();
  const at = Date.now();
  let resolve;
  const agrees = new Promise(done => { resolve = done; });
  const { w, App, desktop } = boot(call(), { agrees });
  const checking = desktop.check();
  await Promise.resolve();
  expect(App.connectSetup.handOver).toHaveBeenCalled();
  const restore = desktop.afterSwitch();
  App.connect.subscribe.mock.calls[0][0]({ account: true });
  w.auth.currentUser = null;
  resolve(false);
  await checking;
  expect(App.connect.request).not.toHaveBeenCalled();
  expect(w.sessionStorage.getItem('consensio.desktopCall.v1')).toBeNull();
  vi.setSystemTime(at + 120000);
  expect(restore()).toBe(true);
  expect(JSON.parse(w.sessionStorage.getItem('consensio.desktopCall.v1'))).toEqual({ at, port: 49152, state: STATE });
  vi.setSystemTime(at + 600000);
  expect(restore()).toBe(false);
});

describe("desktop return across releases", () => {
  it.each([[false, false], [false, true], [true, false], [true, true]])("checks the saved pairing (current tab %s, current app %s)", async (page, app) => {
    vi.useFakeTimers();
    const stored = { pairing: "p1", at: Date.now(), ...(page && { uid: "u1", state: STATE }) };
    const { App } = boot({ connect: ["done"], ...(app && { state: [STATE] }) }, { stored });
    await vi.advanceTimersByTimeAsync(5000);
    expect(App.connect.request).toHaveBeenCalledWith("GET", "/agent/connect/pairings/p1");
    expect(App.connectSetup.open).toHaveBeenCalledExactlyOnceWith({ device: "dev_1", fresh: true });
  });

  it("resumes a return through sign-in in this tab only", async () => {
    vi.useFakeTimers();
    const stored = { pairing: "p1", at: Date.now(), uid: "u1", state: STATE };
    const { App, w } = boot({ connect: ["done"], state: [STATE] }, { uid: "", stored });
    await vi.advanceTimersByTimeAsync(10);
    expect(App.openAuthModal).toHaveBeenCalledWith("login", null, "connect", { lead: "Log in again to continue setup." });
    const resume = JSON.parse(w.sessionStorage.getItem("consensio.desktopCall.v1"));
    w.close();
    const after = boot(null, { stored: resume });
    await vi.advanceTimersByTimeAsync(10);
    expect(after.App.connectSetup.open).toHaveBeenCalledExactlyOnceWith({ device: "dev_1", fresh: true });
  });
});

it.each(["no number", "page update", "another email"])("does not go to the app when this page cannot finish (%s)", async mode => {
  vi.useFakeTimers();
  const { App, w, seen } = boot(call(), { made: { code: CODE, pairing_id: "p1", number: mode === "no number" ? "" : "1234 5678" } });
  if (mode === "page update") App.appUpdate = { build: "abcdef0" };
  if (mode === "another email") App.connectKey = { sum: async () => { w.auth.currentUser.email = "other@example.invalid"; return STATE; } };
  w.fetch = vi.fn(async () => Response.json({ build: "1234567" }));
  await vi.advanceTimersByTimeAsync(20);
  expect(seen).toEqual([{ "no number": "missing_key", "page update": "update_page", "another email": "mismatch" }[mode]]);
  expect(w.localStorage.getItem("consensio.desktopUsed.v2")).toBeNull();
  if (mode === "page update") expect(App.connect.request).not.toHaveBeenCalled();
  else expect(App.connectSetup.cancelCode).toHaveBeenCalledOnce();
});

it("desktop setup requires a top-level page", async () => {
  vi.useFakeTimers();
  const { App, w } = boot(call());
  ctx.dom.reconfigure({ windowTop: {} });
  await vi.advanceTimersByTimeAsync(10);
  expect(App.connectSetup.expiredReturn).toHaveBeenCalledOnce();
  expect(App.connectSetup.handOver).not.toHaveBeenCalled();
  expect(w.fetch).not.toHaveBeenCalled();
});

it("offers an update for a previous desktop program when starting setup", async () => {
  vi.useFakeTimers();
  const { App, seen } = boot(call({ opened: [] }));
  await vi.advanceTimersByTimeAsync(10);
  expect(App.connectSetup.returnIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "update_app" }));
  expect(seen).toEqual([]);
  expect(App.connect.request).not.toHaveBeenCalled();
});

const savedCall = w => JSON.parse(w.sessionStorage.getItem("consensio.desktopCall.v1"));
const asking = { status: "waiting", step: "window" };
async function comparing() {
  const first = boot(call(), { outcome: asking });
  await vi.advanceTimersByTimeAsync(30);
  expect(first.seen).toEqual([TARGET]);
  expect(first.display).toHaveBeenCalledWith("1234 5678");
  return first;
}

it("compares after the way back from the app, with one pairing, until the app has decided", async () => {
  vi.useFakeTimers();
  const first = await comparing();
  const stored = savedCall(first.w);
  expect(JSON.stringify(stored)).not.toContain(CODE);
  first.w.close();
  const { App, display, seen } = boot({ connect: ["done"], state: [STATE] }, { stored, outcome: WAITING });
  await vi.advanceTimersByTimeAsync(30000);
  expect(display).toHaveBeenCalledWith("1234 5678");
  expect(App.connectSetup.open).not.toHaveBeenCalled();
  App.connect.request.mockRejectedValueOnce(new TypeError("offline"));
  App.connect.request.mockResolvedValue({ status: "connected", device_id: "dev_1" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(App.connect.request.mock.calls.every(([method]) => method === "GET")).toBe(true);
  expect(App.connectSetup.open).toHaveBeenCalledExactlyOnceWith({ device: "dev_1", fresh: true });
  expect(seen).toEqual([]);
  expect(App.connectSetup.cancelCode).not.toHaveBeenCalled();
});

it("says what to do after Back from an app that is no longer there, and takes the code back", async () => {
  vi.useFakeTimers();
  const first = boot(call(), { outcome: WAITING });
  await vi.advanceTimersByTimeAsync(30);
  const stored = savedCall(first.w);
  first.w.close();
  const { App, seen, display } = boot(null, { stored, outcome: WAITING });
  await vi.advanceTimersByTimeAsync(8000);
  expect(seen).toEqual([]);
  await vi.advanceTimersByTimeAsync(8000);
  expect(seen).toEqual(["unreachable"]);
  expect(display).not.toHaveBeenCalled();
  expect(App.connectSetup.cancelCode).toHaveBeenCalledExactlyOnceWith({ pairing_id: "p1" });
});

it("leaves the receipt to the page that comes back, however fast the app decides", async () => {
  vi.useFakeTimers();
  const { App, w, seen } = boot(call(), { leave: 8000 });
  await vi.advanceTimersByTimeAsync(7000);
  expect(seen).toEqual([TARGET]);
  expect(savedCall(w)).toMatchObject({ pairing: "p1" });
  expect(App.connectSetup.open).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(App.connectSetup.open).toHaveBeenCalledOnce();
});

it.each(["declined", "window", "timeout", "mismatch", "network", "cancelled"])("hears from the server why it ended (%s)", async reason => {
  vi.useFakeTimers();
  const first = await comparing();
  first.App.connect.request.mockResolvedValue({ status: "expired", reason });
  await vi.advanceTimersByTimeAsync(3000);
  expect(first.seen).toEqual([TARGET, reason === "cancelled" ? "declined" : reason]);
});

it("takes the code back at once when the person stops waiting", async () => {
  vi.useFakeTimers();
  const { App } = await comparing();
  App.desktopPairing.cancel();
  await vi.advanceTimersByTimeAsync(0);
  expect(App.connectSetup.cancelCode).toHaveBeenCalledExactlyOnceWith({ pairing_id: "p1" });
  const { length } = App.connect.request.mock.calls;
  await vi.advanceTimersByTimeAsync(10000);
  expect(App.connect.request.mock.calls).toHaveLength(length);
});

it("takes the code back with the account it was made for", async () => {
  vi.useFakeTimers();
  const { App, w } = await comparing();
  w.auth.currentUser.getIdToken = async () => "before";
  w.auth.currentUser = { uid: "u2" };
  App.connect.subscribe.mock.calls[0][0]({ account: true });
  await vi.advanceTimersByTimeAsync(3000);
  expect(w.fetch).toHaveBeenCalledExactlyOnceWith("/agent/connect/pairings/p1", { method: "DELETE", headers: { Authorization: "Bearer before" } });
  expect(App.connectSetup.cancelCode).not.toHaveBeenCalled();
});

it.each(["used", "over"])("takes back its own code when the app did not want it (%s)", async reason => {
  vi.useFakeTimers();
  const stored = { pairing: "p2", uid: "u1", state: STATE, number: "1234 5678", at: Date.now() };
  const { App, w } = boot({ connect: ["done"], state: [STATE], reason: [reason] }, { stored });
  await vi.advanceTimersByTimeAsync(100);
  expect(App.connectSetup.cancelCode).toHaveBeenCalledExactlyOnceWith({ pairing_id: "p2" });
  expect(App.connectSetup.returnIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: reason }));
  expect(App.connectSetup.open).not.toHaveBeenCalled();
  expect(savedCall(w)).toBeNull();
});

it("passes on which version runs, and says so when it could not look for a newer one", async () => {
  vi.useFakeTimers();
  const { App, w } = boot({ connect: ["desktop-update"], have: ["1.17.30"] });
  await vi.advanceTimersByTimeAsync(10);
  expect(App.connectSetup.update).toHaveBeenCalledExactlyOnceWith("", "1.17.30");
  w.close();
  const offline = boot(null, { stored: { update: true, have: "1.17.30", at: Date.now() } });
  offline.App.connect.load.mockResolvedValue(false);
  await vi.advanceTimersByTimeAsync(10);
  expect(offline.App.connectSetup.update).not.toHaveBeenCalled();
  expect(offline.App.connectSetup.expiredReturn).toHaveBeenCalledOnce();
});

it("starts afresh after switching accounts during comparison and signing in", async () => {
  vi.useFakeTimers();
  const first = await comparing();
  const restore = first.desktop.afterSwitch();
  first.w.auth.currentUser = null;
  first.App.connect.subscribe.mock.calls[0][0]({ account: true });
  expect(restore()).toBe(true);
  const stored = savedCall(first.w);
  first.w.close();
  const guest = boot(null, { stored, uid: "" });
  await vi.advanceTimersByTimeAsync(10);
  expect(guest.App.openAuthModal).toHaveBeenCalledOnce();
  const after = savedCall(guest.w);
  guest.w.close();
  const { App, w } = boot(null, { stored: after, uid: "u2" });
  await vi.advanceTimersByTimeAsync(100);
  expect(App.connectSetup.expiredReturn).toHaveBeenCalledWith("Your account changed");
  expect(w.fetch).not.toHaveBeenCalled();
  expect(App.connect.request).not.toHaveBeenCalled();
  expect(savedCall(w)).toBeNull();
});

it("offers Connections on a return without the originating tab's receipt", async () => {
  vi.useFakeTimers();
  const { App } = boot({ connect: ["done"], state: [STATE] });
  await vi.advanceTimersByTimeAsync(100);
  expect(App.connectSetup.returnIssue).toHaveBeenCalledWith(expect.objectContaining({ code: "uncertain" }));
  expect(App.connect.request).not.toHaveBeenCalled();
  expect(App.connectSetup.expiredReturn).not.toHaveBeenCalled();
});
