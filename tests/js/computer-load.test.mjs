// What is free on the user's own computer (static/js/computer-load.js), in the
// window Limits (sidebar-quota.js) and pinned in the sidebar.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const GB = 1024 ** 3;
const free = (more = {}) => ({ cpu: 0.82, memory: { free: 16.2 * GB, total: 32 * GB, state: 'good' }, disk: { free: 412e9, total: 994e9, low: false }, ...more });
const computer = (id, more = {}) => ({ id, name: `${id} Pro`, platform: 'macos', online: true, load: 1, providers: {}, ...more });
const PIN = 'consensio.computerLoad.v1';
const KEYS = ['cpu', 'memory', 'disk'];
const LINE = KEYS.map(key => `<span class="computer-value" data-load="${key}"><svg data-sign="${key}"></svg><span>–</span></span>`).join('');
const GLYPH = KEYS.map(key => `<span class="computer-gauge" data-load="${key}"><b><i></i></b></span>`).join('');

let ctx;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); });
afterEach(async () => { await vi.advanceTimersByTimeAsync(1); ctx?.dom.window.close(); ctx = null; vi.useRealTimers(); });

async function boot(devices, { answer = () => free(), pin = '', bookmarks = [], front = '', uid = 'u1', narrow = false } = {}) {
  const page = { devices, answer, front, narrow, hidden: false };
  const asked = [];
  ctx = loadScripts(['static/js/connect.js', 'static/js/token-budget.js', 'static/js/sidebar-quota.js', 'static/js/computer-load.js'], {
    body: `<nav id="appSidebar"><div class="sidebar-settings"><button id="computerLoadLine">${LINE}</button><button id="quotaTrigger" hidden><svg><circle id="quotaRingArc"/></svg></button></div></nav>
      <section id="sidebarQuota" tabindex="-1"><div id="quotaSources"></div><div id="quotaComputer"></div></section><button id="computerLoadGlyph">${GLYPH}</button>`,
    before(w) {
      Object.assign(w, { Date, setTimeout, clearTimeout, bookmarksData: bookmarks });
      if (pin) w.localStorage.setItem(PIN, pin);
      w.__consensioAuthState = { known: true };
      w.auth = { currentUser: { uid, getIdToken: async () => 'token' } };
      w.matchMedia = query => ({ get matches() { return page.narrow && query.includes('1099'); }, addEventListener() {} });
      Object.defineProperty(w.document, 'visibilityState', { configurable: true, get: () => (page.hidden ? 'hidden' : 'visible') });
      w.App = { runMode: { effective: () => 'agent' }, withRequestDeadline: run => run(new AbortController().signal), connectTasks: { front: () => page.front, subscribe() {} } };
      w.fetch = async url => {
        const load = /\/connect\/d\/(\w+)\/load$/.exec(String(url));
        if (load) {
          asked.push(load[1]);
          const said = page.answer(load[1]);
          return new Response(JSON.stringify(said || { error: 'offline' }), { status: said ? 200 : 503 });
        }
        return new Response(JSON.stringify({ enabled: true, providers: ['claude'], devices: page.devices }), { status: 200 });
      };
    },
  });
  const { window: w, document: d } = ctx;
  w.App.connect.setAccess(uid, { claude: true });
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  await settle(1);
  return { w, d, asked, page, settle,
    open: async (now = true) => { w.App.sidebarQuota.setOpen(now); await settle(1); },
    relist: async list => { page.devices = list; await w.App.connect.load({ force: true }); await settle(1); },
    look: async hidden => { page.hidden = hidden; d.dispatchEvent(new w.Event('visibilitychange')); await settle(1); },
    block: () => d.querySelector('#quotaComputer > .computer-load'),
    blocks: () => [...d.querySelectorAll('#quotaComputer > .computer-load')].map(group => group.dataset.device),
    words: () => [...d.querySelectorAll('#quotaComputer .computer-load-part:not([hidden])')].map(part => `${part.querySelector('.computer-load-name').textContent} ${part.querySelector('.computer-load-left').textContent}`.replaceAll('\u00a0', ' ')),
    line: () => (d.documentElement.classList.contains('has-computer-load') ? [...d.querySelectorAll('#computerLoadLine [data-load] > span')].map(value => value.textContent.replaceAll('\u00a0', ' ')) : null),
    states: root => [...d.querySelectorAll(`${root} :is(.computer-load-part, .computer-value)`)].map(row => row.dataset.state) };
}

describe('the block in the window Limits', () => {
  it('says what is free, each bar as long as its share', async () => {
    const page = await boot([computer('mac')]);
    await page.open();
    const head = page.block().querySelector('header');
    expect([...head.children].map(part => part.textContent)).toEqual(['', 'mac Pro', '', 'free']);
    expect(head.querySelector('b').title).toBe('mac Pro');
    expect(page.words()).toEqual(['Processor 82%', 'Memory 16 GB', 'Disk 412 GB']);
    // The signs are those of the pinned line.
    expect([...page.block().querySelectorAll('.computer-load-name > svg')].map(sign => sign.dataset.sign)).toEqual(KEYS);
    expect([...page.d.querySelectorAll('#quotaComputer .limit-bar > i')].map(bar => bar.style.getPropertyValue('--p'))).toEqual(['82.0%', '50.6%', '41.4%']);
    expect(page.d.querySelector('.computer-load-part[data-load="memory"]').title.replaceAll('\u00a0', ' ')).toBe('16 GB of 32 GB free');
  });

  it('colours what the computer calls short, never a share', async () => {
    const page = await boot([computer('mac')], { answer: () => free({ cpu: 0.01, memory: { free: 2 * GB, total: 32 * GB, state: 'good' } }) });
    await page.open();
    expect(page.states('#quotaComputer')).toEqual(['ok', 'ok', 'ok']);
    page.page.answer = () => free({ memory: { free: 12 * GB, total: 32 * GB, state: 'tight' }, disk: { free: 4.26e9, total: 994e9, low: true } });
    await page.settle(2100);
    expect(page.states('#quotaComputer')).toEqual(['ok', 'low', 'low']);
    expect(page.words()).toEqual(['Processor 82%', 'Memory low', 'Disk 4.3 GB']);
    expect(page.d.querySelector('[data-load="memory"] [role="meter"]').getAttribute('aria-valuetext').replaceAll('\u00a0', ' ')).toBe('low, 12 GB of 32 GB free');
  });

  it('stands still while a number only trembles, and leaves out what the system does not say', async () => {
    const page = await boot([computer('mac')]);
    await page.open();
    page.page.answer = () => free({ cpu: 0.83, memory: { free: 15.8 * GB, total: 32 * GB, state: 'good' }, disk: null });
    await page.settle(2100);
    expect(page.words()).toEqual(['Processor 82%', 'Memory 16 GB']);
  });

  it.each([
    ['is away', { online: false }],
    ['has a program that cannot tell', { load: undefined }],
  ])('is not there when the computer %s', async (_, more) => {
    const page = await boot([computer('mac', more)], { pin: 'u1' });
    await page.open();
    expect(page.block()).toBeNull();
    expect(page.asked).toEqual([]);
    expect(page.line()).toEqual(['–', '–', '–']);
  });

  it('goes away when the computer does not answer, and is there again with the next look', async () => {
    const page = await boot([computer('mac')], { answer: () => null });
    await page.open();
    expect(page.block()).toBeNull();
    await page.settle(20_000);
    expect(page.asked).toHaveLength(1);
    page.page.answer = () => free();
    await page.open(false);
    await page.open();
    expect(page.words()).toHaveLength(3);
  });

  const chat = (device, at) => ({ id: `pc_${device}_${'a'.repeat(32)}`, timestamp: new Date(at).toISOString() });
  it.each([
    ['the open chat', { front: chat('mini', 1).id, bookmarks: [chat('mac', 9000)] }, 'mini'],
    ['the chat used last', { bookmarks: [chat('mac', 1000), chat('mini', 9000)] }, 'mini'],
    ['the chat used last, where that of the open one is away', { front: chat('away', 1).id, bookmarks: [chat('mini', 1000), chat('mac', 500)] }, 'mini'],
  ])('begins with the computer of %s, which the pin is for', async (_, more, id) => {
    const page = await boot([computer('mac'), computer('mini'), computer('away', { online: false })], more);
    await page.open();
    expect(page.blocks()).toEqual([id, id === 'mini' ? 'mac' : 'mini']);
    expect([...page.asked].sort()).toEqual(['mac', 'mini']);
    expect([...page.d.querySelectorAll('.computer-load-pin')].map(pin => pin.hidden)).toEqual([false, true]);
    page.d.querySelector('.computer-load-pin').click();
    await page.open(false);
    page.asked.length = 0;
    await page.settle(5100);
    expect(page.asked).toEqual([id]);
  });
});

describe('what it costs', () => {
  it('asks every two seconds while the window is open, and never otherwise', async () => {
    const page = await boot([computer('mac')]);
    await page.settle(20_000);
    expect(page.asked).toHaveLength(0);
    await page.open();
    await page.settle(6000);
    expect(page.asked).toHaveLength(4);
    await page.open(false);
    await page.settle(20_000);
    expect(page.asked).toHaveLength(4);
  });

  it('asks every five seconds while pinned, and not behind another tab', async () => {
    const page = await boot([computer('mac')], { pin: 'u1' });
    expect(page.line()).toEqual(['82%', '16 GB', '412 GB']);
    await page.settle(10_000);
    expect(page.asked).toHaveLength(3);
    await page.look(true);
    await page.settle(60_000);
    expect(page.asked).toHaveLength(3);
    await page.look(false);
    expect(page.asked).toHaveLength(4);
  });

  it('asks on a narrow screen only while the drawer is open', async () => {
    const page = await boot([computer('mac')], { pin: 'u1', narrow: true });
    await page.settle(20_000);
    expect(page.asked).toHaveLength(0);
    page.d.getElementById('appSidebar').classList.add('active');
    await page.settle(1);
    expect(page.asked).toHaveLength(1);
  });

  it('is not asked more often because the page draws again', async () => {
    const page = await boot([computer('mac')], { pin: 'u1' });
    for (let i = 0; i < 5; i++) await page.relist([computer('mac')]);
    expect(page.asked).toHaveLength(1);
  });
});

describe('the pinned line', () => {
  it('is off until somebody pins it, in this browser and for this account', async () => {
    const page = await boot([computer('mac')]);
    await page.open();
    const pin = page.d.querySelector('.computer-load-pin');
    expect(page.line()).toBeNull();
    expect(pin.getAttribute('aria-label')).toBe('Keep in view');
    pin.click();
    expect(page.w.localStorage.getItem(PIN)).toBe('u1');
    expect(page.line()).toEqual(['82%', '16 GB', '412 GB']);
    expect(pin.getAttribute('aria-label')).toBe('Unpin');
    pin.click();
    expect(page.w.localStorage.getItem(PIN)).toBeNull();
    expect(page.line()).toBeNull();
  });

  it('asks at once where its file arrives after the computers', async () => {
    const page = await boot([computer('mac')], { pin: 'u1' });
    page.d.documentElement.classList.remove('has-computer-load');
    page.asked.length = 0;
    page.w.eval(readFileSync('static/js/computer-load.js', 'utf8'));
    await page.settle(1);
    expect(page.asked).toEqual(['mac']);
    expect(page.line()).toEqual(['82%', '16 GB', '412 GB']);
  });

  it('is not there for another account', async () => {
    const page = await boot([computer('mac')], { pin: 'someone-else' });
    expect(page.line()).toBeNull();
    expect(page.asked).toHaveLength(0);
  });

  it('keeps its place with dashes while the computer is away, and goes with the last computer', async () => {
    const page = await boot([computer('mac')], { pin: 'u1' });
    await page.relist([computer('mac', { online: false })]);
    expect(page.line()).toEqual(['–', '–', '–']);
    expect(page.d.getElementById('computerLoadLine').title).toBe('Your computer can’t be reached');
    await page.relist([computer('mac')]);
    expect(page.line()).toEqual(['82%', '16 GB', '412 GB']);
    await page.relist([]);
    expect(page.line()).toBeNull();
  });

  it('says in its hint what the signs stand for', async () => {
    const page = await boot([computer('mac')], { pin: 'u1', answer: () => free({ memory: { free: 5.1 * GB, total: 32 * GB, state: 'critical' } }) });
    expect(page.line()).toEqual(['82%', 'low', '412 GB']);
    expect(page.states('#computerLoadLine')).toEqual(['ok', 'low', 'ok']);
    for (const id of ['computerLoadLine', 'computerLoadGlyph']) {
      const line = page.d.getElementById(id);
      expect(line.title.replaceAll('\u00a0', ' ')).toBe('mac Pro: Processor 82% free · Memory low, 5.1 GB of 32 GB free · Disk 412 GB of 994 GB free');
      expect(line.getAttribute('aria-label')).toBe(line.title);
    }
    expect([...page.d.querySelectorAll('#computerLoadGlyph i')].map(bar => bar.style.getPropertyValue('--p'))).toEqual(['82.0%', '15.9%', '41.4%']);
  });

  it('opens Limits with a click and closes it with the next', async () => {
    const page = await boot([computer('mac')], { pin: 'u1' });
    for (const id of ['computerLoadLine', 'computerLoadGlyph']) {
      page.d.getElementById(id).click();
      expect(page.d.getElementById('sidebarQuota').classList.contains('is-open')).toBe(true);
      page.d.getElementById(id).click();
      expect(page.d.getElementById('sidebarQuota').classList.contains('is-open')).toBe(false);
    }
  });
});
