import { expect, it } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const MARKUP = `
  <div id="usageDisplay"><span id="watchUsageDisplay"><strong>3 / 5</strong></span><span id="countdownDisplay"></span></div>
  <input type="checkbox" id="reasoningToggle">
  <section id="sidebarQuota">
    <span id="quotaPlanLabel">Free</span>
    <div id="quotaPrimary" hidden><span id="quotaPercent"></span>
      <div id="quotaTrack"><i></i></div><p id="quotaReset"></p></div>
    <p id="quotaDetail" hidden></p>
    <div id="quotaRowWatch" hidden><span id="quotaWatchValue"></span></div>
    <p id="quotaFoot" hidden></p>
  </section>
  <button id="quotaTrigger" hidden><svg><circle id="quotaRingArc"/></svg></button>`;

// The phone's page in Settings › Account: the card's parts by their classes.
const PAGE = `
  <section id="settingsQuota">
    <div class="quota-primary" hidden><span class="quota-figure-value"></span>
      <div class="quota-track"><i></i></div><p class="quota-reset"></p></div>
    <p class="quota-detail" hidden></p>
    <div class="quota-row" hidden><span class="quota-row-value"></span></div>
    <p class="sidebar-quota-foot" hidden></p>
  </section>`;

function boot({ mode = 'compare', page = false } = {}) {
  const ctx = loadScripts(['static/js/token-budget.js', 'static/js/sidebar-quota.js'], {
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

it('shows one quiet ring for the shared account, the value only in label and panel', () => {
  const { d, w, dom } = boot();
  const trigger = d.getElementById('quotaTrigger');
  // Nothing known yet: no ring, no invented number.
  w.App.sidebarQuota.sync();
  expect(trigger.hidden).toBe(true);

  w.App.tokenBudget.apply({ limit: 1000000, used: 380000, estimated: 0, reserved: 0, remaining: 620000,
    unit: 'micro_eur', revision: 3, day: '2026-10-31', run_estimates: euroEstimates });
  expect(trigger.hidden).toBe(false);
  // No text inside the ring at all.
  expect(trigger.textContent.trim()).toBe('');
  expect(trigger.getAttribute('aria-label')).toMatch(/^62% of today’s allowance left · resets /);
  expect(d.getElementById('quotaRingArc').getAttribute('stroke')).toBe('var(--ink-2)');
  expect(d.getElementById('quotaRingArc').getAttribute('stroke-dashoffset')).toBe('38.00');

  expect(d.getElementById('quotaPrimary').hidden).toBe(false);
  expect(d.getElementById('quotaPercent').textContent).toBe('62%');
  expect(d.getElementById('quotaReset').textContent).toMatch(/^Resets at .+ · in /);
  // The euro figures are the operator's: they stand in an admin-only part
  // (style.css hides .admin-only without body.viewer-is-admin).
  expect(d.getElementById('quotaDetail').textContent).toBe('€0.62 of €1.00 · A Compare run uses about 6%.');
  expect(d.querySelector('#quotaDetail .admin-only').textContent).toBe('€0.62 of €1.00 · ');
  expect(d.querySelector('#quotaDetail .quota-detail-words').textContent).toBe('A Compare run uses about 6%.');
  // The Reasoning switch shows its own (larger) run, under its new name.
  const reasoning = d.getElementById('reasoningToggle');
  reasoning.checked = true;
  w.App.sidebarQuota.sync();
  expect(d.querySelector('#quotaDetail .quota-detail-words').textContent).toBe('A Reasoning run uses about 20%.');
  reasoning.checked = false;
  w.App.sidebarQuota.sync();
  expect(d.getElementById('quotaWatchValue').textContent).toBe('3 / 5');
  expect(d.getElementById('quotaFoot').hidden).toBe(true);
  dom.window.close();
});

it('turns only the arc and the bar amber or red, and explains holds and estimates', () => {
  const { d, w, dom } = boot();
  w.App.tokenBudget.apply({ limit: 660000, used: 500000, estimated: 10000, reserved: 55000, remaining: 95000,
    revision: 4, day: '2026-10-01', run_estimates: estimates });
  expect(d.getElementById('quotaPercent').textContent).toBe('22%');
  expect(d.getElementById('quotaRingArc').getAttribute('stroke')).toBe('var(--partial)');
  expect(d.getElementById('quotaTrack').dataset.state).toBe('low');
  expect(d.getElementById('quotaFoot').textContent).toContain('8% is held for a message still running.');
  expect(d.getElementById('quotaFoot').textContent).toContain('2% is an estimate until the exact use is known.');
  expect(d.getElementById('quotaFoot').textContent).not.toMatch(/\d+k|tokens/);

  // Small remainders are "<1%", an overdrawn account is 0% and red.
  w.App.tokenBudget.apply({ limit: 660000, used: 657700, remaining: 2300, revision: 5, day: '2026-10-01' });
  expect(d.getElementById('quotaPercent').textContent).toBe('<1%');
  w.App.tokenBudget.apply({ limit: 660000, used: 700000, remaining: 0, revision: 6, day: '2026-10-01' });
  expect(d.getElementById('quotaPercent').textContent).toBe('0%');
  expect(d.getElementById('quotaRingArc').getAttribute('stroke')).toBe('var(--dispute)');
  expect(d.getElementById('quotaFoot').textContent).toContain('share this allowance');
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
  expect(d.getElementById('quotaPercent').textContent).toBe('54%');
  observer.disconnect();
  dom.window.close();
});

it('draws the same allowance on the page a phone shows in Settings', () => {
  const { d, w, dom } = boot({ page: true });
  const page = d.getElementById('settingsQuota');
  w.App.sidebarQuota.sync();
  expect(page.querySelector('.quota-primary').hidden).toBe(true);
  expect(page.querySelector('.sidebar-quota-foot').textContent).toBe('Loading your allowance…');
  w.App.tokenBudget.apply({ limit: 660000, used: 500000, estimated: 0, reserved: 55000, remaining: 105000,
    revision: 4, day: '2026-10-01', run_estimates: estimates });
  expect(page.querySelector('.quota-primary').hidden).toBe(false);
  expect(page.querySelector('.quota-figure-value').textContent).toBe(d.getElementById('quotaPercent').textContent);
  expect(page.querySelector('.quota-track').dataset.state).toBe('low');
  expect(page.querySelector('.quota-reset').textContent).toMatch(/^Resets at .+ · in /);
  expect(page.querySelector('.sidebar-quota-foot').textContent).toContain('is held for a message still running.');
  expect(page.querySelector('.quota-row-value').textContent).toBe('3 / 5');
  dom.window.close();
});
