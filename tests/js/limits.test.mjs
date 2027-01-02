// The arithmetic of the page Limits and words (static/js/limits.js) over the
// computers as connect.js reads them, and its cards (quota-panel.js).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 22, 12, 0).getTime(); // a Tuesday
const iso = ms => new Date(ms).toISOString();
const windows = (five, week) => [
  ...(five == null ? [] : [{ window: 'five_hour', used: five, resets_at: iso(NOW + 3 * HOUR) }]),
  ...(week == null ? [] : [{ window: 'seven_day', used: week, resets_at: iso(NOW + 3 * DAY) }])];
const subscription = 'a'.repeat(24);
const plan = (more = {}) => ({ state: 'ready', account: 'm…k@g…l.com', plan: 'plus', models: [{ id: 'm', label: 'M' }],
  usage: windows(0.38, 0.61), usage_at: iso(NOW - 60e3), ...more });
const computer = (id, name, providers, more = {}) => ({ id, name, platform: 'macos', online: true, last_seen_at: iso(NOW), providers, ...more });

let ctx;
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { ctx?.dom.window.close(); ctx = null; vi.useRealTimers(); });

async function boot(devices = [], { plans = { claude: true, chatgpt: true }, answer = () => 200 } = {}) {
  const calls = [];
  ctx = loadScripts(['static/js/connect.js', 'static/js/limits.js', 'static/js/token-budget.js', 'static/js/sidebar-quota.js', 'static/js/quota-panel.js'], {
    body: `<button id="settingsLimitsCard"><span id="settingsLimitsRings"></span></button><div id="settingsQuotaSources"></div><div class="sidebar-settings"><button id="quotaTrigger" hidden><span id="quotaLeft"></span></button></div>
      <section id="sidebarQuota" tabindex="-1"><div id="quotaSources"></div></section>`,
    before(w) {
      w.Date = Date;
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.App = { runMode: { effective: () => 'agent' }, withRequestDeadline: run => run(new AbortController().signal) };
      w.fetch = async (url, options = {}) => {
        calls.push([options.method || 'GET', String(url)]);
        const status = String(url).endsWith('/usage') ? answer(String(url)) : 200;
        return new Response(JSON.stringify({ enabled: true, providers: Object.keys(plans), devices }), { status });
      };
    },
  });
  const { window: w } = ctx;
  w.App.connect.setAccess('u1', plans);
  await vi.waitFor(() => expect(w.App.connect.status()).toBe('ready'));
  return { w, d: ctx.document, calls, limits: w.App.limits };
}

describe('whether a window lasts', () => {
  const week = { at: NOW, resetsAt: NOW + 3 * DAY, length: 7 * DAY }; // four days in
  it.each([['half in four of seven days', { left: 0.5 }, true], ['80 % in four days', { left: 0.2 }, false], ['too little used to say', { left: 0.9 }, false],
    ['too early to say', { left: 0.8, resetsAt: NOW + 6.5 * DAY }, false], ['nothing left', { left: 0 }, false], ['the time is unknown', { left: 0.5, resetsAt: NaN }, false]])('%s', async (_, more, lasts) => {
    const { limits } = await boot();
    expect(limits.lasts({ ...week, ...more })).toBe(lasts);
    if (lasts) expect(limits.pace({ ...week, ...more })).toBe(0);
  });
});

describe('the pace of a window', () => {
  const week = { at: NOW, resetsAt: NOW + 3 * DAY, length: 7 * DAY }; // four days in

  it('says when it runs empty before it fills up again', async () => {
    const { limits } = await boot();
    // 80 % in four days: empty after five.
    expect(limits.pace({ ...week, left: 0.2 })).toBeCloseTo(NOW + DAY, -3);
  });

  it.each([
    ['the use fits the window', { left: 0.5 }],
    ['it would end only shortly before the refill', { left: 1 - 4 / 7 / 0.93 }],
    ['less than 15 % was used', { left: 0.86, resetsAt: NOW + 6 * DAY }],
    ['less than 15 % of the time has passed', { left: 0.2, resetsAt: NOW + 6.1 * DAY }],
    ['nothing is left', { left: 0 }],
    ['the window is over', { left: 0.2, resetsAt: NOW - 1 }],
    ['the refill lies further ahead than the window is long', { left: 0.2, resetsAt: NOW + 8 * DAY }],
    ['the time is unknown', { left: 0.2, resetsAt: NaN }],
  ])('says nothing when %s', async (_why, more) => {
    const { limits } = await boot();
    expect(limits.pace({ ...week, ...more })).toBe(0);
  });

  it('says it as roughly as it is known', async () => {
    const { limits } = await boot();
    const { five_hour: five, seven_day: seven } = limits.LENGTH;
    const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
    expect(limits.paceWords(at(22, 14, 52), five)).toBe('Runs out around 14:45');
    expect(limits.paceWords(at(22, 14, 53), five)).toBe('Runs out around 15:00');
    expect(limits.paceWords(at(23, 14, 53), seven)).toBe('Runs out around Wednesday');
    expect(limits.paceWords(at(22, 16, 10), seven)).toBe('Runs out around 16:15');
    expect(limits.paceWords(at(22, 19), seven)).toBe('Runs out this evening');
    expect(limits.paceWords(0, seven)).toBe('');
    expect(limits.paceWords(NOW - 1, seven)).toBe('');
  });
});

describe('the sources', () => {
  it('keeps ChatGPT before Claude and names what is not connected', async () => {
    const { limits } = await boot([computer('a', 'MacBook', { claude: plan({ plan: 'max' }), chatgpt: { state: 'signed_out' } })]);
    const { sources, joins } = limits.plans();
    expect(sources.map(item => [item.name, item.about])).toEqual([['Claude', 'Max']]);
    expect(joins).toEqual([{ plan: 'chatgpt', label: 'Connect a ChatGPT plan' }]);
    expect(sources[0].rows.map(row => [row.name, row.left, row.state])).toEqual([['5 hours', '62%', 'ok'], ['Week', '39%', 'ok']]);
    expect(sources[0].rows[0].full).toBe('Full again at 15:00');
    expect(sources[0].rows[1].full).toBe('Full again Friday, 12:00');
  });

  it('retains a measurement when a second computer only reports a heartbeat', async () => {
    const { limits } = await boot([
      computer('a', 'MacBook', { chatgpt: plan({ subscription }) }),
      computer('b', 'Studio', { chatgpt: plan({ subscription, usage: [], usage_at: '' }) })]);
    expect(limits.plans().sources.map(source => source.rows[0].left)).toEqual(['62%']);
  });

  it('shows one account of two computers once, with the newer state', async () => {
    const { limits } = await boot([
      computer('a', 'MacBook', { chatgpt: plan({ subscription, usage: windows(0.1, 0.1), usage_at: iso(NOW - 5 * 60e3) }) }),
      computer('b', 'Studio', { chatgpt: plan({ subscription, usage: windows(0.5, 0.5) }) })], { plans: { chatgpt: true } });
    const { sources } = limits.plans();
    expect(sources).toHaveLength(1);
    expect(sources[0].rows[0].left).toBe('50%');
    expect(sources[0].about).toBe('Plus · as of 11:59');
  });

  it('matches even without an address, including the ring on a computer that only sent a heartbeat', async () => {
    const one = { subscription, account: '' };
    const { limits } = await boot([
      computer('a', 'MacBook', { chatgpt: plan({ ...one, usage: [], usage_at: iso(NOW) }) }),
      computer('b', 'Studio', { chatgpt: plan({ ...one, usage: windows(0.5, 0.5) }) }),
      computer('c', 'Air', { chatgpt: plan({ ...one, subscription: 'b'.repeat(24) }) }),
      computer('d', 'Mini', { chatgpt: plan({ ...one, usage_at: iso(NOW - HOUR) }) }),
    ]);
    expect(limits.plans().sources.map(source => [source.where, source.rows[0].left])).toEqual([['Studio', '50%'], ['Air', '62%']]);
    expect(limits.ring('auto', 'a')).toMatchObject({ share: null, label: 'Limits' });
    expect(limits.ring('chatgpt', 'a').share).toBe(0.5);
    expect(limits.ring('chatgpt', 'd').pot).toBe(limits.ring('chatgpt', 'b').pot);
    expect(limits.ring('chatgpt', 'c').pot).not.toBe(limits.ring('chatgpt', 'b').pot);
  });

  it('reads a third plan like the first two, also before its computer has said anything', async () => {
    const plans = { claude: true, chatgpt: true, gemini: true };
    const { limits } = await boot([computer('a', 'MacBook', { gemini: plan({ usage: windows(0.25, 0.5) }) }), computer('b', 'Studio', { gemini: plan({ usage: [], usage_at: '' }) })], { plans });
    expect(limits.ring('gemini', 'a')).toMatchObject({ share: 0.5 });
    expect(limits.ring('gemini', 'b')).toEqual({ share: null, state: 'old', label: 'Nothing is known yet about the limits of your Gemini plan.' });
    expect(limits.plans().sources.map(({ name, rows }) => [name, rows.map(row => row.left)])).toEqual([['Gemini', ['75%', '50%']], ['Gemini', []]]);
  });

  it('never infers identity from the same mask or an invalid or missing tag', async () => {
    const { limits } = await boot([subscription, 'b'.repeat(24), '', '', 'invalid', 'invalid'].map((tag, i) =>
      computer(String(i), 'Computer ' + i, { claude: plan({ subscription: tag }) })));
    expect(limits.plans().sources.map(source => source.device)).toEqual(['0', '1', '2', '3', '4', '5']);
  });

  it('warns of a pace that empties the week before it fills up again', async () => {
    const { limits } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: windows(0.1, 0.8) }) })], { plans: { chatgpt: true } });
    expect(limits.plans().sources[0].rows.map(row => row.pace)).toEqual(['', 'Runs out around Wednesday']);
  });

  it('says briefly when it is full again, with the time where the day alone is not enough', async () => {
    const at = ms => [{ window: 'seven_day', used: 0.8, resets_at: iso(NOW + ms) }];
    const { limits } = await boot(['a', 'b', 'c', 'd'].map((id, n) => computer(id, id, {
      chatgpt: plan({ account: id, usage: at([5 * HOUR, DAY, 3 * DAY, 6.5 * DAY][n]) }) })), { plans: { chatgpt: true } });
    const rows = limits.plans().sources.map(source => source.rows[0]);
    expect(rows.map(row => row.brief === row.full)).toEqual([true, true, false, true]);
    expect(rows[2].brief).toBe('Full again on Friday');
  });

  it('keeps two accounts apart by their computers', async () => {
    const { limits } = await boot([computer('a', 'MacBook', { chatgpt: plan() }),
      computer('b', 'Studio', { chatgpt: plan({ account: 'w…k@f…a.com' }) })], { plans: { chatgpt: true } });
    expect(limits.plans().sources.map(item => item.about)).toEqual(['Plus · MacBook · as of 11:59', 'Plus · Studio · as of 11:59']);
  });

  it.each([
    ['its state is older than 15 minutes', { usage_at: iso(NOW - 40 * 60e3) }, {}],
    ['the computer is away', { usage_at: iso(NOW - 40 * 60e3) }, { online: false }],
    ['only the last contact is known', { usage_at: undefined }, { last_seen_at: iso(NOW - 40 * 60e3) }],
  ])('draws a plan in grey with its time when %s', async (_why, provider, device) => {
    const { limits } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: windows(0.8, 0.8), ...provider }) }, device)], { plans: { chatgpt: true } });
    const [source] = limits.plans().sources;
    expect(source.about).toBe('Plus · as of 11:20');
    expect(source.rows.map(row => [row.state, row.pace])).toEqual([['old', ''], ['old', '']]);
  });

  it('never shows the number of a window that has filled up since', async () => {
    const { limits } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: [{ window: 'five_hour', used: 1, resets_at: iso(NOW - HOUR) },
      ...windows(null, 0.61)] }) })], { plans: { chatgpt: true } });
    const [five, week] = limits.plans().sources[0].rows;
    expect(five).toEqual({ id: 'five_hour', name: '5 hours', full: '', state: 'none', lapsed: true });
    expect(week.left).toBe('39%');
    expect(limits.ring('chatgpt', 'a').share).toBeCloseTo(0.39);
  });

  it('calls a window of Claude that has ended full again, for its numbers come by themselves', async () => {
    const { limits } = await boot([computer('a', 'MacBook', { claude: plan({ usage: [{ window: 'five_hour', used: 1, resets_at: iso(NOW - HOUR) }, ...windows(null, 0.61)] }) })], { plans: { claude: true } });
    expect(limits.plans().sources[0].rows[0]).toEqual({ id: 'five_hour', name: '5 hours', full: '', over: true });
  });

  it('leaves a window out that the plan does not have', async () => {
    const { limits } = await boot([computer('a', 'MacBook', { chatgpt: plan({ plan: 'pro', usage: windows(null, 0.2) }) })], { plans: { chatgpt: true } });
    expect(limits.plans().sources[0].rows.map(row => row.name)).toEqual(['Week']);
    expect(limits.ring('chatgpt', 'a')).toMatchObject({ state: 'ok', label: 'Your ChatGPT plan has 80% of its weekly limit left.' });
  });
});

describe('the cards', () => {
  const budget = { limit: 1000, used: 220, remaining: 780, revision: 1, day: '2026-12-22' };

  it('shows unknown ChatGPT usage after the last window ends, including the phone and its spoken label', async () => {
    const { w, d, limits } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: windows(0.54, null) }) })]);
    w.App.tokenBudget.apply(budget);
    const ring = () => d.querySelector('#settingsLimitsRings [data-source="chatgpt:a"] b').textContent;
    expect(ring()).toBe('46%');
    vi.setSystemTime(NOW + 3 * HOUR);
    w.App.quotaPanel.draw(null);
    expect(w.App.connect.leftOf(w.App.connect.devices()[0], 'chatgpt')).toBeNull();
    expect(limits.ring('chatgpt', 'a').share).toBeNull();
    expect(ring()).toBe('–');
    expect(d.querySelector('#settingsLimitsCard').getAttribute('aria-label')).toContain('ChatGPT: Usage unknown');
    for (const host of ['quotaSources', 'settingsQuotaSources']) {
      const group = d.querySelector(`#${host} [data-source="chatgpt:a"]`);
      expect(group.textContent).toContain('Usage unknown');
      expect(group.textContent).not.toContain('Full again');
    }
  });

  it('shows unknown usage for the one ChatGPT window that has ended, beside the week that still counts', async () => {
    const { w, d, limits } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: windows(0.54, 0.61) }) })]);
    w.App.tokenBudget.apply(budget);
    vi.setSystemTime(NOW + 3 * HOUR);
    w.App.quotaPanel.draw(null);
    for (const host of ['quotaSources', 'settingsQuotaSources']) {
      const [five, week] = d.querySelectorAll(`#${host} [data-source="chatgpt:a"] .limit`);
      expect([five.querySelector('.limit-word').textContent, five.querySelector('.limit-value').hidden, five.querySelector('[role="meter"]')]).toEqual(['Usage unknown', true, null]);
      expect(week.textContent).toContain('39');
      expect(five.textContent).not.toContain('Full again');
    }
    expect(d.querySelector('#settingsLimitsRings [data-source="chatgpt:a"] b').textContent).toBe('39%');
    expect(limits.ring('chatgpt', 'a').share).toBeCloseTo(0.39);
  });

  it('shows a dated ChatGPT refusal only until its reset, then lets the chat continue without a new reading', async () => {
    const chatgpt = plan({ state: 'limited', detail: 'limit_reached', resets_at: NOW + HOUR, usage: windows(1, null) });
    chatgpt.usage[0].resets_at = iso(NOW + HOUR);
    const { w, d } = await boot([computer('a', 'MacBook', { chatgpt })]);
    w.App.tokenBudget.apply(budget);
    const card = d.querySelector('#settingsLimitsCard');
    expect(card.getAttribute('aria-label')).toContain('ChatGPT: 0% left');
    vi.setSystemTime(NOW + HOUR);
    w.App.quotaPanel.draw(null);
    expect(w.App.connect.freeAgain(iso(NOW + HOUR), 'chatgpt', 'a')).toBe(true);
    expect(card.getAttribute('aria-label')).toContain('ChatGPT: Usage unknown');
  });

  it('keeps a refusal without a reset visible after an old window expired', async () => {
    const chatgpt = plan({ state: 'limited', detail: 'limit_reached',
      usage: [{ window: 'five_hour', used: 1, resets_at: iso(NOW - HOUR) }] });
    const { w, d, limits } = await boot([computer('a', 'MacBook', { chatgpt })]);
    expect(limits.ring('chatgpt', 'a')).toMatchObject({ share: null, label: 'Usage limit reached' });
    w.App.tokenBudget.apply(budget);
    for (const host of ['quotaSources', 'settingsQuotaSources']) {
      const group = d.querySelector(`#${host} [data-source="chatgpt:a"]`);
      expect(group.textContent).toContain('Usage limit reached');
      expect(group.textContent).not.toContain('Usage unknown');
      expect(group.querySelector('[role="meter"]')).toBeNull();
    }
  });

  it('links to ChatGPT usage when no percentage was reported', async () => {
    const { w, d } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: [] }), claude: plan() })]);
    w.App.tokenBudget.apply(budget);
    expect([...d.querySelectorAll('#quotaSources .limits-who > b')].map(item => item.textContent)).toEqual(['consens', 'ChatGPT', 'Claude']);
    const group = host => d.querySelector(`#${host} [data-source="chatgpt:a"]`);
    for (const host of ['quotaSources', 'settingsQuotaSources']) {
      expect(group(host).querySelector('.limits-manage').href).toBe('https://chatgpt.com/settings/usage');
      expect(group(host).querySelector('.limits-manage').getAttribute('aria-label')).toBe('ChatGPT: View usage');
      expect(group(host).querySelector('[role="meter"]')).toBeNull();
      expect([...group(host).querySelectorAll('.limit-value')].map(value => value.textContent)).toEqual(['–', '–']);
      expect(group(host).textContent).toContain('Usage unknown');
    }
    expect(group('quotaSources').querySelector('.limits-reason').textContent).toBe('Usage unknown. ChatGPT sends new numbers with its next answer.');
  });

  it('says under every limit when it is full again and whether it lasts until then', async () => {
    const { w, d } = await boot([computer('a', 'MacBook', { chatgpt: plan({ usage: windows(0.1, 0.8) }), claude: plan({ usage: windows(1, 0.5) }) })]);
    w.App.tokenBudget.apply(budget);
    const cells = [...d.querySelectorAll('#quotaSources .limits-source:not([data-source="consens"]) .limit')];
    expect(cells.map(cell => ['.limit-sub', '.limit-pace'].map(part => cell.querySelector(part).textContent))).toEqual([
      ['Full again at 15:00', ''], ['Full again on Friday', 'Runs out around Wednesday'], ['Full again at 15:00', ''], ['Full again on Friday', 'Lasts until then']]);
    // Amber is for the one that ends too early.
    expect(cells.map(cell => cell.querySelector('.limit-pace').classList.contains('is-short'))).toEqual([false, true, false, false]);
    expect(cells[1].querySelector('.limit-sub').title).toBe('Full again Friday, 12:00');
    expect(d.querySelector('#quotaSources .limits-manage').getAttribute('aria-label')).toBe('ChatGPT: Manage usage');
  });

  it('keeps every card and bar for a new number, and says where an old one comes from', async () => {
    const list = [computer('a', 'MacBook', { claude: plan({ plan: 'max' }) })];
    const { w, d } = await boot(list, { plans: { claude: true } });
    w.App.tokenBudget.apply(budget);
    const card = () => d.querySelector('#quotaSources [data-source="claude:a"]');
    const before = [card(), card().querySelector('.limit-bar > i')];
    expect(before[1].style.getPropertyValue('--p')).toBe('62.0%');
    list[0] = computer('a', 'MacBook', { claude: plan({ plan: 'max', usage: windows(0.9, 0.61) }) }, { online: false });
    await w.App.connect.load({ force: true });
    await vi.waitFor(() => expect(card().querySelector('.limit-value').textContent).toBe('10%'));
    expect([card(), card().querySelector('.limit-bar > i')]).toEqual(before);
    expect(before[1].style.getPropertyValue('--p')).toBe('10.0%');
    expect(card().querySelector('.limit').dataset.state).toBe('old');
    expect(card().querySelector('.limits-about').textContent).toBe('Max · as of 11:59');
    expect(card().querySelector('.limits-reason').textContent).toBe('MacBook isn’t reachable.');
  });

  it('shows an account without an open provider its consens limit alone', async () => {
    const { w, d, calls } = await boot([], { plans: {} }).catch(() => ({ w: ctx.window, d: ctx.document, calls: [] }));
    w.App.tokenBudget.apply(budget);
    w.App.sidebarQuota.setOpen(true);
    expect(d.querySelectorAll('#quotaSources .limits-source')).toHaveLength(1);
    expect(d.querySelector('.limits-join')).toBe(null);
    expect(calls).toEqual([]);
  });

  it('shows the tightest limit of each source in the row of the sidebar, two at most', async () => {
    const list = [computer('a', 'MacBook', { chatgpt: plan({ usage: windows(0.1, 0.9) }), claude: plan({ usage: [] }) })];
    const { w, d } = await boot(list);
    w.App.tokenBudget.apply(budget);
    const row = d.getElementById('quotaTrigger'), parts = () => [...d.querySelectorAll('#quotaLeft > span')].map(part => [part.textContent, part.dataset.state]);
    expect(parts()).toEqual([['78%', 'ok'], ['10%', 'low']]);
    // Nothing is known of Claude: it is left out, never shown as empty or full.
    expect(row.getAttribute('aria-label')).toBe('Limits, consens: 78% left, ChatGPT: 10% left');
    list[0].providers.claude = plan({ usage: windows(1, 0.5) });
    await w.App.connect.load({ force: true });
    await vi.waitFor(() => expect(parts()).toEqual([['10%', 'low'], ['0%', 'out']]));
  });

  it('asks each reachable computer for a fresh state at most once a minute', async () => {
    const { w, calls } = await boot([computer('a', 'MacBook', { chatgpt: plan() }), computer('b', 'Studio', { chatgpt: plan() }, { online: false })]);
    const asked = () => calls.filter(([method, url]) => method === 'POST' && url === '/connect/d/a/usage').length;
    w.App.tokenBudget.apply(budget);
    for (const later of [0, 30e3, 61e3]) {
      vi.setSystemTime(NOW + later);
      w.App.sidebarQuota.setOpen(true);
      await vi.waitFor(() => expect(asked()).toBe(later > 60e3 ? 2 : 1));
      w.App.sidebarQuota.setOpen(false);
    }
    expect(calls.some(([, url]) => url.includes('/connect/d/b/'))).toBe(false);
  });

  it('keeps the last state when the program does not know the question', async () => {
    const { w } = await boot([computer('a', 'MacBook', { chatgpt: plan() })], { answer: () => 404 });
    expect(await w.App.connect.askUsage()).toEqual([{ id: 'a', ok: false, status: 404, before: { chatgpt: iso(NOW - 60e3) } }]);
    expect(w.App.limits.plans().sources[0].rows).toHaveLength(2);
  });
});

it('removes a closed provider from the ring, the list and invitations while user status is still old', async () => {
  const devices = [computer('a', 'MacBook', { claude: plan({ subscription }), chatgpt: plan() })];
  const { w, limits } = await boot(devices);
  expect(limits.ring('claude', 'a').share).toBe(0.39);
  for (const providers of [['chatgpt'], [], ['claude']]) {
    w.fetch = async () => new Response(JSON.stringify({ providers, devices }));
    await w.App.connect.load({ force: true });
    expect(limits.plans().sources.map(item => item.plan)).toEqual(providers);
    expect(limits.plans().joins).toEqual([]);
    expect(limits.ring('claude', 'a').share).toBe(providers.includes('claude') ? 0.39 : null);
  }
});

it.each(['claude', 'chatgpt'])('can announce %s before the saved computer is known', async plan => {
  const { limits } = await boot();
  expect(limits.ring(plan, '')).toMatchObject({ share: null, state: 'old' });
});
