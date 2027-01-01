// How busy the user's own computer is (static/js/computer-load.js), in the
// page Limits (sidebar-quota.js) and pinned in the sidebar.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const GB = 1024 ** 3;
const free = (more = {}) => ({ cpu: 0.82, memory: { free: 16.2 * GB, total: 32 * GB, state: 'good' }, disk: { free: 412e9, total: 994e9, low: false }, ...more });
const computer = (id, more = {}) => ({ id, name: `${id} Pro`, platform: 'macos', online: true, load: 1, providers: {}, ...more });
const PIN = 'consensio.computerLoad.v1';
const UNFOLDED = 'consensio.computerLoad.unfolded.v1';
const KEYS = ['cpu', 'memory', 'disk'];
const LINE = KEYS.map(key => `<span class="computer-value" data-load="${key}"><svg data-sign="${key}"></svg><span>–</span></span>`).join('');
const GLYPH = KEYS.map(key => `<span class="computer-gauge" data-load="${key}"><b><i></i></b></span>`).join('');

let ctx;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); });
afterEach(async () => { await vi.advanceTimersByTimeAsync(1); ctx?.dom.window.close(); ctx = null; vi.useRealTimers(); });

async function boot(devices, { answer = () => free(), pin = '', bookmarks = [], front = '', uid = 'u1', narrow = false, unfolded = devices.map(({ id }) => id) } = {}) {
  const page = { devices, answer, front, narrow, hidden: false, press: on => ({ easy: { on, times: 0, ms: 0 } }) };
  const pressed = [];
  const asked = [];
  ctx = loadScripts(['static/js/connect.js', 'static/js/limits.js', 'static/js/token-budget.js', 'static/js/sidebar-quota.js', 'static/js/quota-panel.js', 'static/js/computer-load.js'], {
    body: `<nav id="appSidebar"><div class="sidebar-settings"><button id="computerLoadLine">${LINE}</button><button id="quotaTrigger" hidden><span id="quotaLeft"></span></button></div></nav>
      <section id="sidebarQuota" tabindex="-1"><div id="quotaSources"></div><div id="quotaComputer"></div></section><button id="computerLoadGlyph">${GLYPH}</button>`,
    before(w) {
      Object.assign(w, { Date, setTimeout, clearTimeout, bookmarksData: bookmarks });
      if (pin) w.localStorage.setItem(PIN, pin);
      if (unfolded.length) w.localStorage.setItem(UNFOLDED, JSON.stringify(unfolded));
      w.__consensioAuthState = { known: true };
      w.auth = { currentUser: { uid, getIdToken: async () => 'token' } };
      w.matchMedia = query => ({ get matches() { return page.narrow && query.includes('1099'); }, addEventListener() {} });
      Object.defineProperty(w.document, 'visibilityState', { configurable: true, get: () => (page.hidden ? 'hidden' : 'visible') });
      w.App = { runMode: { effective: () => 'agent' }, withRequestDeadline: run => run(new AbortController().signal), connectTasks: { front: () => page.front, subscribe() {} } };
      w.fetch = async (url, options) => {
        if (String(url).endsWith('/load/easy')) {
          const { on } = JSON.parse(options.body);
          pressed.push(on);
          const said = await page.press(on);
          return new Response(JSON.stringify(said.easy ? said : { error: 'x', ...said }), { status: said.easy ? 200 : 403 });
        }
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
  return { w, d, asked, pressed, page, settle,
    open: async (now = true) => { w.App.sidebarQuota.setOpen(now); await settle(1); },
    relist: async list => { page.devices = list; await w.App.connect.load({ force: true }); await settle(1); },
    look: async hidden => { page.hidden = hidden; d.dispatchEvent(new w.Event('visibilitychange')); await settle(1); },
    block: () => d.querySelector('#quotaComputer > .computer-load'),
    blocks: () => [...d.querySelectorAll('#quotaComputer > .computer-load')].map(group => group.dataset.device),
    words: () => [...d.querySelectorAll('#quotaComputer .computer-load-part:not([hidden])')].map(part => `${part.querySelector('.computer-load-name').textContent} ${part.querySelector('.computer-load-share').textContent}`.replaceAll('\u00a0', ' ')),
    line: () => (d.documentElement.classList.contains('has-computer-load') ? [...d.querySelectorAll('#computerLoadLine [data-load] > span')].map(value => value.textContent.replaceAll('\u00a0', ' ')) : null),
    states: root => [...d.querySelectorAll(`${root} :is(.computer-load-part, .computer-value)`)].map(row => row.dataset.state) };
}

describe('the block in the page Limits', () => {
  it('says how much is in use, each bar as long as its share', async () => {
    const page = await boot([computer('mac')]);
    await page.open();
    const head = page.block().querySelector('header');
    expect([...head.children].map(part => part.textContent)).toEqual(['', 'mac Pro', '', 'in use']);
    expect(head.querySelector('b').title).toBe('mac Pro');
    expect(page.words()).toEqual(['Processor 18%', 'Memory 49%', 'Disk 59%']);
    // The signs are those of the pinned line.
    expect([...page.block().querySelectorAll('.computer-load-name > svg')].map(sign => sign.dataset.sign)).toEqual(KEYS);
    expect([...page.d.querySelectorAll('#quotaComputer .limit-bar > i')].map(bar => bar.style.getPropertyValue('--p'))).toEqual(['18.0%', '49.4%', '58.6%']);
    expect(page.d.querySelector('.computer-load-part[data-load="memory"]').title.replaceAll('\u00a0', ' ')).toBe('16 GB of 32 GB in use');
  });

  it('colours what the computer calls short, never a share', async () => {
    const page = await boot([computer('mac')], { answer: () => free({ cpu: 0.01, memory: { free: 2 * GB, total: 32 * GB, state: 'good' } }) });
    await page.open();
    expect(page.states('#quotaComputer')).toEqual(['ok', 'ok', 'ok']);
    page.page.answer = () => free({ memory: { free: 12 * GB, total: 32 * GB, state: 'tight' }, disk: { free: 4.26e9, total: 994e9, low: true } });
    await page.settle(2100);
    expect(page.states('#quotaComputer')).toEqual(['ok', 'low', 'low']);
    expect(page.words()).toEqual(['Processor 18%', 'Memory low', 'Disk 100%']);
    expect(page.d.querySelector('[data-load="memory"] [role="meter"]').getAttribute('aria-valuetext').replaceAll('\u00a0', ' ')).toBe('low, 20 GB of 32 GB in use');
  });

  it('colours the processor once it has been full for a while, and until it has room again', async () => {
    const page = await boot([computer('mac')]);
    const cpu = () => page.states('#quotaComputer')[0];
    const says = async (share, ms) => { page.page.answer = () => free({ cpu: share }); await page.settle(ms); };
    page.page.answer = () => free({ cpu: 0 });
    await page.open();
    expect(cpu()).toBe('ok');
    await says(0.3, 2000);
    await says(0.02, 8000);
    expect(cpu()).toBe('ok');
    await says(0.02, 2000);
    expect(cpu()).toBe('low');
    expect(page.words()[0]).toBe('Processor 98%');
    expect(page.d.querySelector('[data-load="cpu"] [role="meter"]').getAttribute('aria-valuetext')).toBe('low, 98% in use');
    await says(0.12, 2000);
    expect(cpu()).toBe('low');
    await says(0.2, 2000);
    expect(cpu()).toBe('ok');
    await says(0.12, 12_000);
    expect(cpu()).toBe('ok');
  });

  it('begins anew where nobody looked for a while', async () => {
    const page = await boot([computer('mac')], { answer: () => free({ cpu: 0 }), pin: 'u1' });
    await page.settle(5000);
    await page.look(true);
    await page.settle(60_000);
    await page.look(false);
    expect(page.states('#computerLoadLine')[0]).toBe('ok');
    await page.settle(10_000);
    expect(page.states('#computerLoadLine')[0]).toBe('low');
  });

  it('stands still while a number only trembles, and leaves out what the system does not say', async () => {
    const page = await boot([computer('mac')]);
    await page.open();
    page.page.answer = () => free({ cpu: 0.83, memory: { free: 15.8 * GB, total: 32 * GB, state: 'good' }, disk: null });
    await page.settle(2100);
    expect(page.words()).toEqual(['Processor 18%', 'Memory 49%']);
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

  it('is only a name until somebody unfolds it, measures nothing until then, and stays as it was left', async () => {
    const page = await boot([computer('mac'), computer('mini')], { unfolded: [] });
    const fold = id => page.d.querySelector(`[data-device="${id}"] .computer-load-fold`);
    const seen = id => [fold(id).getAttribute('aria-expanded'), ...['.computer-load-body', '.computer-load-caption', '.computer-load-pin'].map(part => !page.d.querySelector(`[data-device="${id}"] ${part}`).hidden)];
    await page.open();
    await page.settle(6000);
    expect(page.blocks()).toEqual(['mac', 'mini']);
    expect([seen('mac'), seen('mini'), page.asked]).toEqual([['false', false, false, false], ['false', false, false, false], []]);
    fold('mac').click();
    await page.settle(1);
    expect([seen('mac'), seen('mini'), page.asked]).toEqual([['true', true, true, true], ['false', false, false, false], ['mac']]);
    expect(page.words().slice(0, 3)).toEqual(['Processor 18%', 'Memory 49%', 'Disk 59%']);
    await page.open(false);
    await page.open();
    expect(seen('mac')[0]).toBe('true');
    fold('mac').click();
    page.asked.length = 0;
    await page.settle(6000);
    expect([seen('mac')[0], page.asked, page.w.localStorage.getItem(UNFOLDED)]).toEqual(['false', [], '[]']);
  });

  it('is unfolded for whoever comes from the pinned line, and only then', async () => {
    const page = await boot([computer('mac'), computer('mini')], { unfolded: [], pin: 'u1' });
    const unfolded = () => [...page.d.querySelectorAll('.computer-load-fold')].map(part => part.getAttribute('aria-expanded'));
    page.d.getElementById('computerLoadLine').click();
    await page.settle(1);
    expect(unfolded()).toEqual(['true', 'false']);
    page.d.getElementById('computerLoadLine').click();
    await page.open();
    expect(unfolded()).toEqual(['false', 'false']);
    await page.open(false);
    page.d.getElementById('computerLoadLine').click();
    page.d.querySelector('.computer-load-fold').click();
    await page.settle(1);
    expect(unfolded()).toEqual(['false', 'false']);
  });

  it('has no numbers while the computer does not answer, and has them again with the next look', async () => {
    const page = await boot([computer('mac')], { answer: () => null });
    await page.open();
    expect(page.words()).toEqual(['Processor –', 'Memory –', 'Disk –']);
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
    expect(page.line()).toEqual(['18%', '49%', '59%']);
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
    expect(page.line()).toEqual(['18%', '49%', '59%']);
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
    expect(page.line()).toEqual(['18%', '49%', '59%']);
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
    expect(page.line()).toEqual(['18%', '49%', '59%']);
    await page.relist([]);
    expect(page.line()).toBeNull();
  });

  it('says in its hint what the signs stand for', async () => {
    const page = await boot([computer('mac')], { pin: 'u1', answer: () => free({ memory: { free: 5.1 * GB, total: 32 * GB, state: 'critical' } }) });
    expect(page.line()).toEqual(['18%', 'low', '59%']);
    expect(page.states('#computerLoadLine')).toEqual(['ok', 'low', 'ok']);
    for (const id of ['computerLoadLine', 'computerLoadGlyph']) {
      const line = page.d.getElementById(id);
      expect(line.title.replaceAll('\u00a0', ' ')).toBe('mac Pro: Processor 18% in use · Memory low, 27 GB of 32 GB in use · Disk 582 GB of 994 GB in use');
      expect(line.getAttribute('aria-label')).toBe(line.title);
    }
    expect([...page.d.querySelectorAll('#computerLoadGlyph i')].map(bar => bar.style.getPropertyValue('--p'))).toEqual(['18.0%', '84.1%', '58.6%']);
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

describe('going easy on it', () => {
  const NOTE = 'Leaves your programs more room. Several tasks at once take turns and finish later.';
  const spared = (on = false, times = 0, ms = 0) => free({ easy: { on, times, ms } });
  async function opened(answer = () => spared()) {
    const page = await boot([computer('mac', { load: 2 })], { pin: 'u1', answer });
    await page.open();
    const at = name => page.d.querySelector(`#quotaComputer .computer-easy${name}`);
    return { ...page, at, on: () => at('-switch').getAttribute('aria-checked'), note: () => at('-note').textContent, facts: () => [...at('-why').children].map(line => line.textContent) };
  }

  it('has no switch where the program knows none', async () => {
    const page = await opened(() => free());
    expect(page.at('').hidden).toBe(true);
  });

  it('is a switch with its name and what it does, and turns at once', async () => {
    const page = await opened();
    expect([page.on(), page.note()]).toEqual(['false', NOTE]);
    expect(page.d.getElementById(page.at('-switch').getAttribute('aria-labelledby')).textContent).toBe('Go easy on this computer');
    let answer;
    page.page.press = () => new Promise(resolve => { answer = resolve; });
    page.at('-switch').click();
    expect(page.on()).toBe('true');
    page.at('-switch').click();
    // What the computer said before it heard of it does not turn it back.
    await page.settle(2100);
    expect([page.on(), page.pressed]).toEqual(['true', [true]]);
    page.page.answer = () => spared(true);
    answer({ easy: { on: true, times: 0, ms: 0 } });
    await page.settle(2100);
    expect(page.on()).toBe('true');
    expect(page.d.getElementById('computerLoadLine').title).toMatch(/ · going easy on it$/);
    page.at('-name').click();
    await page.settle(1);
    expect(page.pressed).toEqual([true, false]);
  });

  it('follows another device', async () => {
    const page = await opened();
    page.page.answer = () => spared(true);
    await page.settle(2100);
    expect(page.on()).toBe('true');
  });

  it('turns back and says why where it did not work, until the next try', async () => {
    const page = await opened();
    page.page.press = () => ({ code: 'busy' });
    page.at('-switch').click();
    await page.settle(1);
    expect([page.on(), page.note()]).toEqual(['false', 'mac Pro didn’t answer. Try again.']);
    page.page.press = () => ({ code: 'disk_full' });
    page.at('-switch').click();
    expect(page.note()).toBe(NOTE);
    await page.settle(1);
    expect(page.note()).toBe('mac Pro couldn’t save this, because it has no storage space left.');
  });

  it('tells what it costs in three lines, the last one from this computer', async () => {
    const page = await opened();
    expect(page.facts()).toHaveLength(3);
    expect(page.facts()[2]).toBe('Here today: nothing has waited yet.');
    page.page.answer = () => spared(true, 1, 12_000);
    await page.settle(2100);
    expect(page.facts()[2]).toBe('Here today: waited once, 12s.');
    page.page.answer = () => spared(true, 3, 40_000);
    await page.settle(2100);
    expect(page.facts()[2]).toBe('Here today: waited 3 times, 40s in all.');
  });

  it('stands in the settings of the computer as well, once it is known there', async () => {
    const page = await opened();
    const switchRow = (_, name, label, note, on, run) => ({ label, on, run });
    const known = { easy: null, key: { state: 'unknown' } };
    page.w.App.connectAccess = { of: () => known, refresh: vi.fn(async () => {}) };
    const [device] = page.w.App.connect.devices();
    const row = () => page.w.App.computerLoad.row(device, { switchRow });
    expect(row()).toBeNull();
    known.easy = false;
    expect(row()).toMatchObject({ label: 'Go easy on this computer', on: false });
    row().run(true);
    await page.settle(1);
    expect(page.pressed).toEqual([true]);
    known.easy = true;
    expect(row().on).toBe(true);
  });

  it('opens them for a pointer that rests there, a key and a finger, and Escape takes only them away', async () => {
    const page = await opened();
    const mark = page.at('-mark'), card = page.at('-why');
    const shown = () => card.classList.contains('is-open');
    const point = (node, type, pointerType) => { const event = new page.w.Event(type, { bubbles: true }); Object.defineProperty(event, 'pointerType', { value: pointerType }); node.dispatchEvent(event); };
    expect(mark.getAttribute('aria-describedby')).toBe(card.id);
    point(mark.parentNode, 'pointerenter', 'mouse');
    await page.settle(200);
    expect(shown()).toBe(true);
    point(mark.parentNode, 'pointerleave', 'mouse');
    await page.settle(200);
    expect(shown()).toBe(false);
    for (const now of [true, false]) {
      point(mark, 'pointerdown', 'touch');
      mark.click();
      expect(shown()).toBe(now);
    }
    mark.click();
    const escape = () => page.d.activeElement.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    escape();
    expect([shown(), page.d.getElementById('sidebarQuota').classList.contains('is-open')]).toEqual([false, true]);
    mark.click();
    point(page.at('-note'), 'pointerdown', 'touch');
    expect(shown()).toBe(false);
  });
});
