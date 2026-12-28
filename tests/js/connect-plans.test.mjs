// Which plans there are stands once in the page: App.connect.PROVIDERS.
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const FOLDER = new URL('../../static/js/', import.meta.url);
let ctx;
afterEach(() => ctx?.window.close());

async function boot(access) {
  ctx = loadScripts(['static/js/connect.js'], { before(w) {
    w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
    w.App = { withRequestDeadline: run => run(new AbortController().signal), readJson: response => response.json() };
    w.fetch = vi.fn(async () => new Response(JSON.stringify({ enabled: true, providers: Object.keys(access), devices: [] })));
  } });
  const { connect } = ctx.window.App;
  connect.setAccess('u1', access);
  if (connect.allowed().length) await vi.waitFor(() => expect(connect.status()).toBe('ready'));
  return connect;
}
const on = (claude, chatgpt) => ({ providers: { claude: { state: claude }, chatgpt: { state: chatgpt } } });

describe('the plans', () => {
  it('say all of themselves, each with a family and a maker of its own', async () => {
    const plans = Object.entries((await boot({})).PROVIDERS);
    for (const [id, plan] of plans) {
      expect(Object.keys(plan)).toEqual(Object.keys(plans[0][1]));
      expect(plan.id).toBe(id);
      expect(Object.values(plan).every(Boolean)).toBe(true);
    }
    for (const field of ['name', 'family', 'maker']) expect(new Set(plans.map(([, plan]) => plan[field])).size).toBe(plans.length);
  });

  it('are found by a model or by the family of who checked, and nothing else is one', async () => {
    const connect = await boot({});
    for (const [id, { family }] of Object.entries(connect.PROVIDERS)) {
      expect([connect.planOf(`plan:${id}:some-model[1m]`), connect.planOf(`plan:${id}:some-model#dev_1`), connect.planOfFamily(family)]).toEqual([id, id, id]);
    }
    for (const other of [undefined, null, '', 'plan:claude', 'plan:claude:', 'plan:unknown:model', 'plan:constructor:model', 'claude']) expect(connect.planOf(other)).toBe('');
    for (const other of [undefined, null, '', 'gemini', 'claude']) expect(connect.planOfFamily(other)).toBe('');
  });

  it('read each other’s answers, whether the other one is open, signed in or used up', async () => {
    const both = await boot({ claude: true, chatgpt: true });
    for (const device of [undefined, on('ready', 'ready'), on('signed_out', 'signed_out'), on('limited', 'limited')]) {
      expect([both.otherPlan('claude', device), both.otherPlan('chatgpt', device)]).toEqual(['chatgpt', 'claude']);
    }
    ctx.window.close();
    const one = await boot({ claude: true, chatgpt: false });
    expect([one.otherPlan('claude'), one.otherPlan('chatgpt')]).toEqual(['chatgpt', 'claude']);
  });

  it('are listed in one place', () => {
    const pairs = /claude\|chatgpt|chatgpt\|claude|\[\s*["']claude["'],\s*["']chatgpt["']\s*\]|\bclaude: ?["'](?:chatgpt|Claude)["'],\s*chatgpt:|\banthropic: ?["']claude["']/;
    // The computers write this order into what a plan has used (connect/spent.mjs).
    const own = { 'usage-sums.js': 1 };
    for (const name of readdirSync(FOLDER).filter(file => file.endsWith('.js'))) {
      const found = readFileSync(new URL(name, FOLDER), 'utf8').split('\n').filter(line => pairs.test(line)).length;
      expect([name, found]).toEqual([name, own[name] || 0]);
    }
  });
});
