// Where the app mentions the user's own plan before one is connected
// (static/js/plan-offer.js), over the computers as connect.js reads them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const at = (day, hour = 12) => new Date(2026, 11, day, hour).getTime();
const EMPTY = 'agent_tokens_exhausted';
const plan = (more = {}) => ({ state: 'ready', models: [{ id: 'sol', label: 'Sol', default: true }], usage: [], ...more });
const computer = (providers, more = {}) => ({ id: 'd1', name: 'MacBook Pro', platform: 'macos', online: true, providers, ...more });

let ctx;
beforeEach(() => { vi.useFakeTimers({ now: at(22), toFake: ['Date'] }); });
afterEach(() => { ctx?.dom.window.close(); ctx = null; vi.useRealTimers(); });

async function boot({ devices = [], plans = { chatgpt: true }, storage = {}, hash = '', user = { uid: 'u1', getIdToken: async () => 'token' },
  handheld = false, settings = {} } = {}) {
  const opened = [], logins = [], toasts = [];
  ctx = loadScripts(['static/js/user-settings.js', 'static/js/connect.js', 'static/js/plan-offer.js'], {
    before(w) {
      if (handheld) Object.defineProperty(w.navigator, 'userAgent', { value: 'iPhone', configurable: true });
      w.Date = Date;
      w.localStorage.setItem('consensio.settingsReset', '2026-10-12');
      Object.entries(storage).forEach(([key, value]) => w.localStorage.setItem(key, JSON.stringify(value)));
      w.location.hash = hash;
      w.auth = { currentUser: user };
      w.App = { withRequestDeadline: run => run(new AbortController().signal), authState: { known: true, uid: user?.uid || '' },
        planAccess: user && { uid: user.uid, plans }, toast: item => toasts.push(item.message),
        openAuthModal: (...args) => logins.push(args), connectSetup: { open: () => opened.push(true) } };
      w.fetch = async url => new Response(JSON.stringify(String(url).endsWith('/settings')
        ? { settings, revision: 1, field_revisions: {} } : { devices, apps: {}, mail: true }), { status: 200 });
    },
  });
  const { App } = ctx.window;
  if (user) {
    await App.userSettings.start({ uid: user.uid, getToken: async () => 'token' });
    if (Object.keys(plans).length) await vi.waitFor(() => expect(App.connect.status()).toBe('ready'));
  }
  await new Promise(done => setTimeout(done, 20));
  return { App, opened, logins, toasts, w: ctx.window };
}

// The card as the thread draws it, and what drawing it leaves behind.
async function show(App) {
  const card = App.planOffer.card(EMPTY, { clock: '01:00' });
  if (card.offer) App.planOffer.draw(card.offer);
  await new Promise(done => setTimeout(done, 5));
  return card.offer;
}

describe('the card of a used-up allowance', () => {
  it('says when it goes on, and that the message is kept only when it is', async () => {
    const { App } = await boot();
    const card = App.planOffer.card(EMPTY, { clock: '01:00', kept: true });
    expect(card).toMatchObject({ title: 'Today’s allowance is used up', body: 'It is full again at 01:00.', now: 'Your message is back in the field.', actions: [] });
    expect(App.planOffer.card(EMPTY, { clock: '01:00' }).now).toBe('');
    expect(App.planOffer.card('provider_unavailable', { clock: '01:00' })).toBeNull();
  });

  it('is none for an account without plans', async () => {
    const { App } = await boot({ plans: {} });
    expect(App.planOffer.card(EMPTY, { clock: '01:00' })).toBeNull();
    expect(App.planOffer.row()).toBeNull();
  });

  it('offers the way that is open: connect, ask, or wait for the computer', async () => {
    expect(await show((await boot()).App)).toMatchObject({ family: 'openai', action: ['connect:chatgpt', 'Connect a ChatGPT plan'] });
    ctx.dom.window.close();
    expect(await show((await boot({ devices: [computer({ chatgpt: plan() })] })).App)).toMatchObject({
      words: 'Your ChatGPT plan can answer now in a new chat.', action: ['ask-plan:plan:chatgpt:sol#d1', 'Ask with your ChatGPT plan'] });
    ctx.dom.window.close();
    const away = await show((await boot({ devices: [computer({ chatgpt: plan() }, { online: false })] })).App);
    expect(away.words).toBe('Your ChatGPT plan can answer as soon as MacBook Pro is on.');
    expect(away.action).toBeUndefined();
  });

  it('names both plans where both are open, and the ready one alone', async () => {
    const plans = { claude: true, chatgpt: true };
    const { App } = await boot({ plans });
    const both = await show(App);
    expect(both).toMatchObject({ words: 'Claude requires a paid plan with Claude Code. You can use ChatGPT Free if OpenAI grants access to your account.', action: ['connect:', 'Connect Claude or ChatGPT'] });
    const drawn = App.planOffer.draw(both);
    expect(drawn.querySelector('.connect-mark')).toBeNull();
    expect(drawn.querySelector('button').dataset.action).toBe('connect:');
    ctx.dom.window.close();
    expect((await show((await boot({ plans, devices: [computer({ chatgpt: plan(), claude: { state: 'signed_out', models: [] } })] })).App)).words)
      .toBe('Your ChatGPT plan can answer now in a new chat.');
    ctx.dom.window.close();
    expect(await show((await boot({ plans: { claude: true } })).App)).toMatchObject({
      words: 'Claude requires a paid plan with Claude Code.', action: ['connect:claude', 'Connect a Claude plan'] });
  });

  it('offers to connect on three days, then never again', async () => {
    const { App } = await boot();
    for (const [day, hour] of [[22, 9], [22, 20], [23, 9], [27, 9], [27, 23]]) {
      vi.setSystemTime(at(day, hour));
      expect(await show(App), `${day}., ${hour}:00`).toBeTruthy();
    }
    expect(App.userSettings.get('plan_offer')).toEqual({ days: 3, last: '2026-12-27' });
    vi.setSystemTime(at(28, 9));
    expect(await show(App)).toBeNull();
  });

  it('counts anew after a click', async () => {
    const { App } = await boot({ settings: { plan_offer: { days: 3, last: '2026-12-22' } } });
    App.planOffer.draw(App.planOffer.card(EMPTY, { clock: '01:00' }).offer).querySelector('button').click();
    expect(App.userSettings.get('plan_offer')).toBeUndefined();
  });
});

describe('the menu’s row', () => {
  it('stands until a plan is in use', async () => {
    const { App } = await boot({ devices: [computer({ chatgpt: { state: 'signed_out', models: [] } })] });
    expect(App.planOffer.row()).toMatchObject({ label: 'Connect a ChatGPT plan', families: ['openai'] });
    ctx.dom.window.close();
    expect((await boot({ devices: [computer({ chatgpt: plan() })] })).App.planOffer.row()).toBeNull();
  });
});

describe('the wish made on a phone', () => {
  const wished = (day, opened = false) => ({ plan_wish: { day, opened } });

  it('opens the set-up on the computer, once', async () => {
    const { App, opened } = await boot({ settings: wished('2026-12-20') });
    expect(opened).toHaveLength(1);
    expect(App.userSettings.get('plan_wish')).toEqual({ day: '2026-12-20', opened: true });
    await App.connect.load({ force: true });
    await new Promise(done => setTimeout(done, 5));
    expect(opened).toHaveLength(1);
  });

  it.each([
    ['it was opened already', { settings: wished('2026-12-20', true) }],
    ['it is older than two weeks', { settings: wished('2026-12-01') }],
    ['this is the phone', { settings: wished('2026-12-20'), handheld: true }],
    ['a plan is connected', { settings: wished('2026-12-20'), devices: [computer({ chatgpt: plan() })] }],
    ['the account has no plans', { settings: wished('2026-12-20'), plans: {} }],
  ])('opens nothing when %s', async (_why, options) => {
    expect((await boot(options)).opened).toHaveLength(0);
  });
});

describe('/app#connect', () => {
  it('asks a guest to log in once, and keeps the address for after it', async () => {
    const { App, logins, w } = await boot({ user: null, hash: '#connect' });
    w.dispatchEvent(new w.CustomEvent('consensio:auth-state'));
    await new Promise(done => setTimeout(done, 5));
    expect(logins).toHaveLength(1);
    expect(logins[0][3]).toEqual({ lead: 'Log in to connect your computer.' });
    expect(w.location.hash).toBe('#connect');
    expect(App.userSettings.get('plan_wish')).toBeUndefined();
  });

  it('says so to an account without plans', async () => {
    const { toasts, w } = await boot({ plans: {}, hash: '#connect' });
    expect(toasts).toEqual(['Your own plans aren’t available for this account yet.']);
    expect(w.location.hash).toBe('');
  });
});

it('retains the plan with the account wish and offers unfinished setup beside a ready plan', async () => {
  const { App, w } = await boot({ devices: [computer({ chatgpt: plan() })], handheld: true });
  App.planOffer.want('both');
  expect(App.planOffer.wish().scope).toBe('both');
  const key = 'consensio.connectSetup.v1';
  w.sessionStorage.setItem(key, JSON.stringify({ uid: 'other', scope: 'chatgpt' }));
  expect(App.planOffer.row()).toBeNull();
  w.sessionStorage.setItem(key, JSON.stringify({ uid: 'u1', scope: 'chatgpt' }));
  expect(App.planOffer.row()?.label).toBe('Continue setup');
});

it('drops all local setup markers on logout even before the dialog has loaded', async () => {
  const { App, w } = await boot();
  const keys = ['consensio.connectSetup.v1', 'consensio.desktopCall.v1'];
  for (const key of keys) w.sessionStorage.setItem(key, 'saved');
  w.localStorage.setItem('consensio.connectStart.v1', 'saved');
  App.connect.setAccess('', {});
  expect(keys.map(key => w.sessionStorage.getItem(key))).toEqual([null, null]);
  expect(w.localStorage.getItem('consensio.connectStart.v1')).toBeNull();
});

it('retires only the matching waiting tab even before setup loads', async () => {
  const { App, w } = await boot({ devices: [computer({ chatgpt: plan() })] });
  const key = 'consensio.connectSetup.v1';
  const consumed = (uid, at) => w.dispatchEvent(new w.StorageEvent('storage',
    { key: 'consensio.connectStart.v1', oldValue: JSON.stringify({uid, at}) }));
  w.sessionStorage.setItem(key, JSON.stringify({ uid:'u1', scope:'chatgpt', view:'wait', loadedAt:42 }));
  consumed('u2', 42);
  consumed('u1', 41);
  expect(App.planOffer.row()?.label).toBe('Continue setup');
  consumed('u1', 42);
  expect(App.planOffer.row()).toBeNull();
  expect(w.sessionStorage.getItem(key)).toBeNull();
});
