// The start screen's line about own plans and its row in the account menu
// (static/js/plan-hint.js), over the computers as connect.js reads them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const plan = { state: 'ready', models: [{ id: 'sol', label: 'Sol', default: true }], usage: [] };
const computer = (more = {}) => ({ id: 'd1', name: 'MacBook Pro', platform: 'macos', online: true, providers: { chatgpt: plan }, ...more });
const MENU = '<div id="emailPopup"><button role="menuitem" id="watchedLinksButton"></button><a role="menuitem" id="websiteLink"></a></div>';

let ctx;
afterEach(() => { ctx?.dom.window.close(); ctx = null; });

// plan-hint queues its sync after the settings and computer listeners.
const afterSync = () => new Promise(done => ctx.window.setTimeout(done, 0));

async function boot({ devices = [], plans = { claude: true, chatgpt: true }, settings = {}, user = true, native = false, answer = null, stored = null } = {}) {
  const opened = [], loads = [], patches = [];
  const account = { devices };
  let release, ready;
  const held = new Promise(done => { release = done; });
  ctx = loadScripts(['static/js/user-settings.js', 'static/js/connect.js', 'static/js/plan-offer.js', 'static/js/plan-hint.js'], {
    body: `<textarea id="questionInput"></textarea><div id="composerStarters"></div><footer></footer>${MENU}`,
    before(w) {
      w.localStorage.setItem('consensio.settingsReset', '2026-10-12');
      if (stored) w.localStorage.setItem('consensio.planPick.v1', JSON.stringify(stored));
      w.auth = { currentUser: user ? { uid: 'u1', getIdToken: async () => 'token' } : null };
      w.App = { withRequestDeadline: run => run(new AbortController().signal), authState: { known: true, uid: user ? 'u1' : '' },
        planAccess: user && { uid: 'u1', plans }, connectSetup: { open: options => opened.push(options) },
        later: { load: (...given) => loads.push(given) }, ...(native ? { native: {} } : {}),
        createModelMark: family => Object.assign(w.document.createElement('i'), { className: family }) };
      w.fetch = async (url, options = {}) => {
        const own = String(url).endsWith('/settings');
        if (own && options.method === 'PATCH') patches.push(JSON.parse(options.body).settings);
        if (answer === (own ? 'settings' : 'computers')) await held;
        return new Response(JSON.stringify(own ? { settings, revision: 1, field_revisions: {} } : { devices: account.devices, apps: {} }), { status: 200 });
      };
    },
  });
  const w = ctx.window;
  if (user) {
    const loaded = w.App.userSettings.start({ uid: 'u1', getToken: async () => 'token' });
    w.App.connect.setAccess('u1', plans);
    const computers = w.App.connect.load();
    if (answer !== 'settings') await loaded;
    if (answer !== 'computers') await computers;
    ready = Promise.all([loaded, computers]);
  }
  await afterSync();
  const hint = () => { const line = w.document.getElementById('planHint'); return line && !line.hidden ? line : null; };
  const menu = () => { const opener = {}, close = vi.fn(); w.App.planHint.menuRow(w.document.getElementById('emailPopup'), opener, close);
    return { opener, close, row: w.document.querySelector('.start-plans-row') }; };
  return { App: w.App, w, hint, menu, opened, loads, patches, account, release, ready };
}

describe('the line on the start screen', () => {
  it('stands under the examples, names both plans and opens the set-up', async () => {
    const { w, hint, opened, loads } = await boot();
    expect(hint().previousElementSibling.id).toBe('composerStarters');
    expect(hint().querySelector('.start-plans-title').textContent).toBe('Use your Claude and ChatGPT plans in consens');
    expect([...hint().querySelectorAll('.start-plans-marks > *')].map(mark => mark.className)).toEqual(['anthropic', 'openai']);
    const way = hint().querySelector('.start-plans-connect');
    expect(way.getAttribute('aria-label')).toBe('Connect Claude or ChatGPT');
    way.click();
    expect(opened).toEqual([{ opener: way }]);
    expect(loads).toContainEqual(['plan-hint', { quiet: true }]);
    expect(w.document.querySelectorAll('.start-plans')).toHaveLength(1);
  });

  it.each([['claude', 'anthropic', 'Use your Claude plan in consens', 'Connect Claude'],
    ['chatgpt', 'openai', 'Use your ChatGPT plan in consens', 'Connect ChatGPT']])('names %s alone where only that is open', async (id, family, title, label) => {
    const { hint } = await boot({ plans: { [id]: true } });
    expect(hint().querySelector('.start-plans-title').textContent).toBe(title);
    expect(hint().querySelector('.start-plans-marks').children).toHaveLength(1);
    expect(hint().querySelector(`.${family}`)).not.toBeNull();
    expect(hint().querySelector('.start-plans-connect').getAttribute('aria-label')).toBe(label);
  });

  it.each([
    ['a guest', { user: false }],
    ['an account without plans', { plans: {} }],
    ['a connected plan', { devices: [computer()] }],
    ['a computer that is off', { devices: [computer({ online: false })] }],
    ['a computer whose plans are signed out', { devices: [computer({ providers: { chatgpt: { state: 'signed_out', models: [] } } })] }],
    ['who put it away', { settings: { plan_hint_hidden: true } }],
    ['the start screen of the iPhone app', { native: true }],
  ])('is not for %s', async (_who, options) => {
    expect((await boot(options)).hint()).toBeNull();
  });

  it.each(['settings', 'computers'])('waits for the %s before it says anything', async answer => {
    const { hint, release, ready } = await boot({ answer });
    expect(hint()).toBeNull();
    release();
    await ready;
    await afterSync();
    expect(hint()).not.toBeNull();
  });

  it('goes for good with its ×, in the account', async () => {
    const { App, w, hint, menu, patches } = await boot();
    hint().querySelector('.start-plans-close').click();
    await afterSync();
    expect(hint()).toBeNull();
    expect(App.userSettings.get('plan_hint_hidden')).toBe(true);
    await App.userSettings.flush();
    expect(patches).toContainEqual({ plan_hint_hidden: true });
    // A press of a key, as this click counts as one, leaves the focus in the field.
    expect(w.document.activeElement.id).toBe('questionInput');
    expect(menu().row).not.toBeNull();
  });

  it('goes once a computer is there', async () => {
    const { App, hint, account } = await boot();
    account.devices = [computer()];
    await App.connect.load({ force: true });
    await afterSync();
    expect(hint()).toBeNull();
  });

  it('goes with the account', async () => {
    const { App, hint } = await boot();
    App.connect.setAccess('', null);
    App.userSettings.stop();
    await afterSync();
    expect(hint()).toBeNull();
  });
});

describe('the row in the account menu', () => {
  it('stands above the website while nothing is connected, once', async () => {
    const { menu, opened } = await boot();
    menu();
    const { row, close, opener } = menu();
    expect(row.parentElement.querySelectorAll('.start-plans-row')).toHaveLength(1);
    expect(row.nextElementSibling.id).toBe('websiteLink');
    expect(row.getAttribute('role')).toBe('menuitem');
    expect(row.textContent).toBe('Connect Claude or ChatGPT');
    row.click();
    expect(close).toHaveBeenCalledOnce();
    expect(opened).toEqual([{ opener }]);
  });

  it('goes once a computer is known, on or off', async () => {
    const { App, menu, account } = await boot();
    expect(menu().row).not.toBeNull();
    account.devices = [computer({ online: false })];
    await App.connect.load({ force: true });
    expect(menu().row).toBeNull();
  });
});
