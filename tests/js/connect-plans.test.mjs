// Which plans there are stands once in the page: App.connect.PROVIDERS.
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG } from '../../connect/providers/catalog.mjs';
import { loadScripts } from './helpers/appWindow.mjs';

const FOLDER = new URL('../../static/js/', import.meta.url);
let ctx;
afterEach(() => ctx?.window.close());

async function boot(access, devices = []) {
  ctx = loadScripts(['static/js/connect.js', 'static/js/usage-sums.js'], { before(w) {
    w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
    w.App = { withRequestDeadline: run => run(new AbortController().signal), readJson: response => response.json() };
    w.fetch = vi.fn(async () => new Response(JSON.stringify({ enabled: true, help: true, providers: Object.keys(access), devices })));
  } });
  const { connect } = ctx.window.App;
  connect.setAccess('u1', access);
  if (connect.allowed().length) await vi.waitFor(() => expect(connect.status()).toBe('ready'));
  return connect;
}

describe('the plans', () => {
  it('explains free access only for the providers offered to this account', async () => {
    const connect = await boot({ gemini: true, claude: true, chatgpt: false });
    expect(connect.requirements()).toContain('weekly limit');
    expect(connect.requirements()).toContain('paid plan with Claude Code');
    expect(connect.requirements()).not.toContain('ChatGPT');
    expect(connect.side('gemini').connect.hint).toBe(connect.PROVIDERS.gemini.requirement);
    expect(connect.side('claude').connect.hint).not.toContain('Gemini');
  });

  it('say all of themselves, each with a family and a maker of its own', async () => {
    const plans = Object.entries((await boot({})).PROVIDERS);
    for (const [id, { program, installs, signsIn, setup, signIn, lacks, ...plan }] of plans) {
      expect(Object.keys(plan)).toEqual(Object.keys(plans.find(([, one]) => !one.program)[1]));
      expect(plan.id).toBe(id);
      expect(Object.values(plan).every(Boolean)).toBe(true);
      // Whoever has to install something hears where, and where to sign in.
      expect([setup, signIn].map(Boolean)).toEqual([Boolean(program), Boolean(program)]);
    }
    for (const field of ['name', 'family', 'maker']) expect(new Set(plans.map(([, plan]) => plan[field])).size).toBe(plans.length);
  });

  it('are found by a model or by the family of who checked, and nothing else is one', async () => {
    const connect = await boot({});
    for (const [id, { family }] of Object.entries(connect.PROVIDERS)) {
      expect([connect.planOf(`plan:${id}:some-model[1m]`), connect.planOf(`plan:${id}:some-model#dev_1`), connect.planOfFamily(family)]).toEqual([id, id, id]);
    }
    for (const other of [undefined, null, '', 'plan:claude', 'plan:claude:', 'plan:unknown:model', 'plan:constructor:model', 'claude']) expect(connect.planOf(other)).toBe('');
    for (const other of [undefined, null, '', 'qwen', 'claude']) expect(connect.planOfFamily(other)).toBe('');
  });

  it('read each other’s answers, whether the other one is open or not', async () => {
    const both = await boot({ claude: true, chatgpt: true });
    expect([both.otherPlan('claude'), both.otherPlan('chatgpt')]).toEqual(['chatgpt', 'claude']);
    ctx.window.close();
    const one = await boot({ claude: true, chatgpt: false });
    expect([one.otherPlan('claude'), one.otherPlan('chatgpt')]).toEqual(['chatgpt', 'claude']);
    ctx.window.close();
    // A third one changes nothing for the first two and is read by the first that is open.
    const three = await boot({ claude: true, chatgpt: true, gemini: true });
    expect(['claude', 'chatgpt', 'gemini'].map(three.otherPlan)).toEqual(['chatgpt', 'claude', 'claude']);
  });

  it('are named one by one only as long as there are no others', async () => {
    const label = async access => {
      const connect = await boot(access), said = [connect.connectLabel(), connect.ofSeveral('two', 'more')];
      ctx.window.close();
      return said;
    };
    expect(await label({ claude: true, chatgpt: true })).toEqual(['Connect Claude or ChatGPT', 'two']);
    expect(await label({ claude: true, chatgpt: true, gemini: false })).toEqual(['Connect Claude or ChatGPT', 'two']);
    expect(await label({ claude: true, chatgpt: true, gemini: true })).toEqual(['Connect a plan', 'more']);
    expect(await label({ gemini: true })).toEqual(['Connect Gemini', 'more']);
  });

  it('with a program of the user’s own say what is missing on which computer', async () => {
    const connect = await boot({ gemini: true });
    const words = provider => connect.blocked({ name: 'Mac', online: true, providers: { gemini: { state: 'absent', detail: '', usage: [], ...provider } } }, 'gemini');
    expect(words({})).toEqual({ kind: 'missing', words: 'Antigravity CLI isn’t installed on Mac.' });
    expect(words({ state: 'error', detail: 'update_required' })).toEqual({ kind: 'outdated', words: 'Antigravity CLI on Mac is out of date.' });
    expect(words({ state: 'signed_out' })).toEqual({ kind: 'signed_out', words: 'Gemini is signed out on Mac.' });
    expect(words({ state: 'signed_out', detail: 'account_unnamed' })).toEqual({ kind: 'signed_out', words: 'Antigravity CLI on Mac doesn’t say which account is signed in. Sign out there and in again.' });
    expect(words({ state: 'ready' })).toBe(null);
  });

  it('promise nothing the program on the computer cannot do', async () => {
    const connect = await boot({ claude: true, gemini: true });
    for (const [id, { lacks = {} }] of Object.entries(connect.PROVIDERS)) {
      expect([id, Boolean(lacks.refining), Boolean(lacks.history)]).toEqual([id, !CATALOG[id].bare, !ctx.window.App.usageSums.PLANS.includes(id)]);
    }
    const help = plan => connect.card({ code: 'signed_out', plan, device_name: 'Mac' }).help;
    expect([help('claude'), help('gemini')]).toEqual(['/help/connect#signed_out', undefined]);
  });

  it('are told apart from a program that was made before one of them', async () => {
    const mac = (id, more) => ({ id, name: id, platform: 'macos', ...more });
    const connect = await boot({ claude: true, gemini: true }, [mac('old', { online: true, providers: { claude: { state: 'ready' } } }),
      mac('new', { online: true, providers: { claude: { state: 'ready' }, gemini: { state: 'absent' } } }), mac('fresh', { online: true }), mac('away', { providers: { claude: { state: 'ready' } } })]);
    const words = Object.fromEntries(connect.devices().map(device => [device.id, connect.blocked(device, 'gemini').words]));
    expect(words).toEqual({ old: 'The consens app on old is out of date.', new: 'Antigravity CLI isn’t installed on new.', fresh: 'Antigravity CLI isn’t installed on fresh.', away: 'away isn’t reachable.' });
  });

  it('are listed in one place', () => {
    const pairs = /claude\|chatgpt|chatgpt\|claude|\[\s*["'](?:claude["'],\s*["']chatgpt|chatgpt["'],\s*["']claude)["']\s*\]|\bclaude: ?["'](?:chatgpt|Claude)["'],\s*chatgpt:|\b(?:[Aa]nthropic|[Oo]pen[Aa][Ii]): ?["'](?:claude|chatgpt)["']/;
    // The computers write this order into what a plan has used (connect/spent.mjs).
    const own = { 'usage-sums.js': 1 };
    for (const name of readdirSync(FOLDER).filter(file => file.endsWith('.js'))) {
      const found = readFileSync(new URL(name, FOLDER), 'utf8').split('\n').filter(line => pairs.test(line)).length;
      expect([name, found]).toEqual([name, own[name] || 0]);
    }
  });
});
