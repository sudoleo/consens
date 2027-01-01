import { expect, it } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const MARKUP = `
  <div id="usageDisplay"><span id="watchUsageDisplay"><strong>3 / 5</strong></span><span id="countdownDisplay"></span></div>
  <input type="checkbox" id="reasoningToggle"><input type="checkbox" id="useOwnKeysSwitch">
  <section id="sidebarQuota" tabindex="-1"><h2 id="quotaHeading">Limits</h2><div class="limits-state"><span id="quotaState"></span><button id="quotaRefresh"></button></div><div id="quotaSources"></div><button id="limitsBack"><span></span></button></section>
  <div class="sidebar-settings"><button id="quotaTrigger" hidden><span id="quotaLeft"></span></button></div>`;

// The page in Settings › Account on a phone: the same cards.
const PAGE = '<section id="settingsQuota"><div id="settingsQuotaSources"></div></section>';
const row = (d, host = 'quotaSources') => d.querySelector(`#${host} [data-source="consens"] .limit`);
const notes = (d, host = 'quotaSources') => d.querySelector(`#${host} .limits-notes`);

function boot({ mode = 'compare', page = false } = {}) {
  const ctx = loadScripts(['static/js/token-budget.js', 'static/js/limits.js', 'static/js/sidebar-quota.js', 'static/js/quota-panel.js'], {
    body: MARKUP + (page ? PAGE : ''),
    before(w) {
      w.auth = { currentUser: { uid: 'u1' } };
      w.App = { runMode: { effective: () => mode } };
    }
  });
  return { ...ctx, d: ctx.document, w: ctx.window };
}

const estimates = { compare: 32000, consensus: 55000, deep_think: 150000 };
// The account in micro-euros: Free 1 EUR a day.
const euroEstimates = { compare: 60000, consensus: 100000, deep_think: 200000 };

it('shows one row for the shared account, and the same card on the page and in Settings', () => {
  const { d, w, dom } = boot({ page: true });
  const trigger = d.getElementById('quotaTrigger'), left = d.getElementById('quotaLeft');
  // Nothing known yet: the row is there, without an invented number.
  w.App.sidebarQuota.sync();
  expect([trigger.hidden, left.textContent]).toEqual([false, '']);

  w.App.tokenBudget.apply({ limit: 1000000, used: 380000, estimated: 0, reserved: 0, remaining: 620000,
    unit: 'micro_eur', revision: 3, day: '2026-10-31', run_estimates: euroEstimates });
  expect(left.textContent).toBe('62% left');
  expect(trigger.getAttribute('aria-label')).toBe('Limits, consens: 62% left');

  for (const host of ['quotaSources', 'settingsQuotaSources']) {
    expect(row(d, host).querySelector('.limit-name').textContent).toBe('Today');
    expect(row(d, host).querySelector('.limit-left').textContent).toBe('62%left');
    expect(row(d, host).querySelector('.limit-bar').getAttribute('aria-valuetext')).toBe('62% left');
    expect(row(d, host).querySelector('.limit-sub').textContent).toMatch(/^Full again at \d\d:\d\d$/);
    // The euro figures are the operator's: they stand in an admin-only part
    // (style.css hides .admin-only without body.viewer-is-admin).
    expect(notes(d, host).querySelector('.admin-only').textContent).toBe('€0.62 of €1.00');
    expect([...notes(d, host).children].map(line => line.textContent)).toEqual(['Watches: 3 of 5', 'A Compare run uses about 6%.', '€0.62 of €1.00']);
  }
  // The Reasoning switch shows its own (larger) run, under its new name.
  const reasoning = d.getElementById('reasoningToggle');
  reasoning.checked = true;
  w.App.sidebarQuota.sync();
  expect(notes(d).textContent).toContain('A Reasoning run uses about 20%.');
  dom.window.close();
});

it('keeps the row immediate and draws the latest account when Limits arrives', async () => {
  const { w, d, dom } = boot({ page: true });
  const first = Promise.withResolvers(), draws = { ...w.App.quotaPanel, read() {} };
  const calls = [];
  w.App.quotaPanel = { draw() {} };
  w.App.later = { ready: () => w.App.quotaPanel === draws, load(name, { quiet }) {
    calls.push([name, quiet]);
    return first.promise;
  } };
  const show = used => w.App.tokenBudget.apply({ limit: 1000000, used, remaining: 1000000 - used, revision: 1 });
  show(300000);
  expect(d.getElementById('quotaLeft').textContent).toBe('70% left');
  expect(row(d)).toBeNull();
  w.App.sidebarQuota.setOpen(true);
  w.auth.currentUser = { uid: 'u2' };
  show(800000);
  w.App.quotaPanel = draws;
  first.resolve(true);
  await first.promise;
  expect(calls).toEqual([['quota-panel', true], ['quota-panel', false]]);
  expect(row(d).querySelector('.limit-value').textContent).toBe('20%');
  expect(row(d, 'settingsQuotaSources').querySelector('.limit-value').textContent).toBe('20%');
  dom.window.close();
});

it('writes every share as the reader’s language does', () => {
  const { d, w, dom } = boot({ page: true });
  w.App.t = (text, vars = {}) => text.replace('{share}%', '{share} %').replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '');
  w.App.tokenBudget.apply({ limit: 1000000, used: 500000, estimated: 120000, reserved: 20000, remaining: 360000, unit: 'micro_eur', revision: 1, day: '2026-10-31', run_estimates: euroEstimates });
  expect(w.App.tokenBudget.view().percent).toBe('38 %');
  const words = d.getElementById('settingsQuotaSources').textContent;
  expect(words).toContain('12 % is an estimate');
  expect(words).not.toMatch(/\d%/);
  dom.window.close();
});

it('turns only the number and the bar amber or red, and explains holds and estimates', () => {
  const { d, w, dom } = boot({ page: true });
  const page = 'settingsQuotaSources';
  w.App.tokenBudget.apply({ limit: 660000, used: 500000, estimated: 10000, reserved: 55000, remaining: 95000,
    revision: 4, day: '2026-10-01', run_estimates: estimates });
  expect(row(d).querySelector('b').textContent).toBe('22%');
  expect(d.querySelector('#quotaLeft > span').dataset.state).toBe('low');
  expect(row(d).dataset.state).toBe('low');
  expect(row(d).querySelector('.limit-sub').textContent).toMatch(/^Full again at /);
  expect(notes(d, page).textContent).toContain('8% is held for a message still running.');
  expect(notes(d, page).textContent).toContain('2% is an estimate until the exact use is known.');
  // Whoever is no admin reads shares, never amounts.
  expect([...notes(d, page).children].filter(line => !line.matches('.admin-only')).map(line => line.textContent).join(' ')).not.toMatch(/\d+k|tokens/);

  // Small remainders are "<1%", an overdrawn account is 0% and red.
  w.App.tokenBudget.apply({ limit: 660000, used: 657700, remaining: 2300, revision: 5, day: '2026-10-01' });
  expect(row(d).querySelector('b').textContent).toBe('<1%');
  w.App.tokenBudget.apply({ limit: 660000, used: 700000, remaining: 0, revision: 6, day: '2026-10-01' });
  expect(row(d).querySelector('b').textContent).toBe('0%');
  expect(d.querySelector('#quotaLeft > span').dataset.state).toBe('out');
  expect(notes(d, page).textContent).toContain('share this allowance');
  dom.window.close();
});

it('orders concurrent snapshots and fences other accounts', () => {
  const { w, dom } = boot();
  const api = w.App.tokenBudget;
  expect(api.apply({ limit: 1000, used: 100, revision: 5, day: '2026-10-01' })).toBe(true);
  // An older revision of the same day never overwrites a newer one.
  expect(api.apply({ limit: 1000, used: 50, revision: 4, day: '2026-10-01' })).toBe(false);
  expect(api.current().used).toBe(100);
  // A new UTC day or an authoritative read wins.
  expect(api.apply({ limit: 1000, used: 0, revision: 1, day: '2026-10-02' })).toBe(true);
  expect(api.apply({ limit: 1000, used: 10, revision: 0, day: '2026-10-02' }, { authoritative: true })).toBe(true);
  // A late answer of another login is ignored; invalid snapshots too.
  expect(api.apply({ limit: 1000, used: 999, revision: 9, day: '2026-10-02' }, { uid: 'someone-else' })).toBe(false);
  expect(api.apply({ limit: 0, used: 1 })).toBe(false);
  expect(api.fromResponse({ detail: { token_budget: { limit: 1000, used: 20, revision: 2, day: '2026-10-02' } } })).toBe(true);
  expect(api.current().used).toBe(20);
  // The account in euros is a new account: its revisions start
  // again, and its first snapshot replaces the token one of the same day.
  expect(api.apply({ limit: 1000000, used: 5, revision: 1, day: '2026-10-02', unit: 'micro_eur' })).toBe(true);
  expect(api.current().unit).toBe('micro_eur');
  dom.window.close();
});

it('shows no daily Compare estimate for an active personal key, with or without Reasoning', () => {
  const { w, d, dom } = boot({ page: true });
  d.dispatchEvent(new w.Event('DOMContentLoaded'));
  w.App.tokenBudget.apply({ limit: 1000000, used: 400000, remaining: 600000, revision: 1, unit: 'micro_eur', run_estimates: euroEstimates });
  const details = () => notes(d, 'settingsQuotaSources').textContent;
  expect(details()).toContain('6%');
  d.getElementById('useOwnKeysSwitch').click();
  expect(details()).toContain('OpenRouter');
  expect(details()).not.toContain('6%');
  d.getElementById('reasoningToggle').click();
  expect(details()).not.toContain('20%');
  d.getElementById('useOwnKeysSwitch').click();
  expect(details()).toContain('20%');
  dom.window.close();
});

it('lets the server decide when only a reservation or an outdated balance would block Compare', () => {
  const { w, dom } = boot();
  const api = w.App.tokenBudget;
  api.apply({ limit: 1000000, used: 900000, reserved: 60000, remaining: 40000, revision: 1, run_estimates: euroEstimates });
  expect(api.canStart('compare')).toBeNull();
  api.apply({ limit: 1000000, used: 970000, reserved: 10000, remaining: 20000, revision: 2, run_estimates: euroEstimates });
  expect(api.canStart('compare')).toBe(false);
  api.markStale();
  expect(api.canStart('compare')).toBeNull();
  dom.window.close();
});

it('admits a run like the server: available tokens against the mode estimate', () => {
  const { w, dom } = boot({ mode: 'compare' });
  const api = w.App.tokenBudget;
  expect(api.canStart('compare')).toBe(null);
  api.apply({ limit: 660000, used: 600000, reserved: 10000, remaining: 50000, revision: 1, day: '2026-10-01',
    run_estimates: estimates });
  expect(api.canStart('compare')).toBe(true);
  expect(api.canStart('deep_think')).toBe(false);
  expect(api.runShare('deep_think')).toBe('23%');
  expect(api.formatTokens(1650000)).toBe('1.7M');
  expect(api.formatTokens(5000000)).toBe('5M');
  expect(api.formatAmount(2500000, 'micro_eur')).toBe('€2.50');
  expect(api.formatAmount(4200, 'micro_eur')).toBe('€0.00');
  expect(api.formatAmount(1650000)).toBe('1.7M tokens');
  dom.window.close();
});

it('writes nothing when the account has not changed', () => {
  // sync() follows every tick of the hidden reset countdown; rewriting the
  // same values invalidated style and layout each time.
  const { d, w, dom } = boot();
  w.App.tokenBudget.apply({ limit: 660000, used: 250800, estimated: 10000, reserved: 55000, remaining: 344200,
    revision: 3, day: '2026-10-01', run_estimates: estimates });
  const observer = new w.MutationObserver(() => {});
  for (const id of ['sidebarQuota', 'quotaTrigger']) {
    observer.observe(d.getElementById(id), { attributes: true, childList: true, characterData: true, subtree: true });
  }
  w.App.sidebarQuota.sync();
  w.App.sidebarQuota.sync();
  expect(observer.takeRecords()).toEqual([]);
  // A real change still lands.
  w.App.tokenBudget.apply({ limit: 660000, used: 300000, estimated: 0, reserved: 0, remaining: 360000,
    revision: 4, day: '2026-10-01', run_estimates: estimates });
  expect(observer.takeRecords().length).toBeGreaterThan(0);
  expect(row(d).querySelector('b').textContent).toBe('54%');
  observer.disconnect();
  dom.window.close();
});

it('draws the same allowance on the page in Settings', () => {
  const { d, w, dom } = boot({ page: true });
  const page = d.getElementById('settingsQuota');
  w.App.sidebarQuota.sync();
  expect(row(d, 'settingsQuotaSources').querySelector('.limit-value').textContent).toBe('–');
  expect(d.querySelector('#settingsQuotaSources .limits-reason').textContent).toBe('Loading your allowance…');
  w.App.tokenBudget.apply({ limit: 660000, used: 500000, estimated: 0, reserved: 55000, remaining: 105000,
    revision: 4, day: '2026-10-01', run_estimates: estimates });
  expect(row(d).querySelector('b').textContent).toBe(row(d, 'settingsQuotaSources').querySelector('b').textContent);
  expect(row(d, 'settingsQuotaSources').dataset.state).toBe('low');
  expect(notes(d, 'settingsQuotaSources').textContent).toContain('is held for a message still running.');
  dom.window.close();
});

it('shows a value nobody could confirm in grey, without a warning', () => {
  const { d, w, dom } = boot({ page: true });
  w.App.tokenBudget.apply({ limit: 1000, used: 900, revision: 1, day: '2026-10-01' });
  w.App.tokenBudget.markStale();
  expect(row(d).dataset.state).toBe('old');
  expect(d.querySelector('#quotaLeft > span').dataset.state).toBe('old');
  expect(notes(d, 'settingsQuotaSources').textContent).toContain('Last confirmed value');
  dom.window.close();
});

it('draws a number and a bar per source on the phone\'s overview, and nothing before there is one', () => {
  const { w, d, dom } = boot({ page: true });
  d.body.insertAdjacentHTML('beforeend', '<button id="settingsLimitsCard" hidden><span id="settingsLimitsRings"></span></button>');
  const card = d.getElementById('settingsLimitsCard');
  const cell = () => card.querySelector('.limits-mini[data-source="consens"]');
  const use = used => w.App.tokenBudget.apply({ limit: 1000000, used, estimated: 0, reserved: 0, remaining: 1000000 - used,
    unit: 'micro_eur', revision: used, day: '2026-10-31', run_estimates: euroEstimates });
  use(380000);
  expect(card.hidden).toBe(false);
  expect(cell().querySelector('b').textContent).toBe('62%');
  expect(cell().dataset.state).toBe('ok');
  expect(cell().querySelector('.limit-bar > i').style.getPropertyValue('--p')).toBe('62.0%');
  expect(card.getAttribute('aria-label')).toBe('Limits, consens: 62% left');
  use(900000);
  expect(cell().dataset.state).toBe('low');
  use(1000000);
  expect(cell().dataset.state).toBe('out');
  expect(cell().querySelector('b').textContent).toBe('0%');
  expect(cell().querySelector('.limit-bar > i').style.getPropertyValue('--p')).toBe('0.0%');
  dom.window.close();
});
