// A chat's own copy of a project: what its list offers, what is asked of the
// computer, and what its answer does to the page (docs/connect.md "Ein Chat
// in eigener Kopie").
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const CHAT = 'pc_mac_c1';
const file = (path, more = {}) => ({ path, kind: 'changed', added: 2, removed: 1, lines: true, seen: 's', ...more });

async function boot({ found = {}, answer = () => ({ files: [] }), ready = true, confirm = true, own = true, project = { copy: true }, follow = true, more = {} } = {}) {
  const asked = [], bring = vi.fn();
  const state = { found: { files: [], left: 0, ...(own ? { own: true, commits: 0 } : {}), ...found } };
  ctx = loadScripts(['static/js/changed-files-gate.js', 'static/js/file-diff.js', 'static/js/connect-undo.js', 'static/js/project-changes.js', 'static/js/connect-copy.js'], { body: '<div id="host"></div>', before(w) {
    w.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]), toast: vi.fn(), confirm: vi.fn(async () => confirm),
      connect: { user: () => 'u1', devices: () => [{ id: 'mac', recovery: true }], chat: id => ({ device: 'mac', chat: id.replace('pc_mac_', '') }), project: () => project, learn: vi.fn(), changed: vi.fn(),
        ask: async (...args) => {
          if (args[1] === 'GET') { if (!state.found) throw new Error('away'); return state.found; }
          asked.push(args);
          return answer(args[2], args[3], state);
        } },
      connectPanel: { refresh: vi.fn(), showMissing: vi.fn() },
      connectAccess: { ready: async () => ready, dropped: vi.fn(), unproven: () => '', unreached: () => 'Not reachable' } };
  } });
  const { document: d, window: w } = ctx;
  const host = d.getElementById('host');
  const spec = { own, chat: CHAT, answer: own ? CHAT : 'pc_mac_a1', bring, ...more };
  if (follow) await w.App.connectCopy.follow(host, spec);
  const all = selector => [...host.querySelectorAll(selector)];
  const link = name => all('button').find(node => node.textContent === name);
  return { d, w, App: w.App, host, spec, asked, bring, state, all, link, action: () => host.querySelector('.agent-changes-action'),
    rows: () => all('.agent-changes-base').filter(node => !node.closest('[hidden]')).map(node => node.textContent), said: () => all('.copy-foot .agent-changes-why').map(node => node.textContent), title: () => host.querySelector('.agent-changes-title')?.textContent };
}
const refuse = (code, data) => () => { throw Object.assign(new Error('no'), { code, data }); };

describe('the file list of a copy', () => {
  it('keeps even conflicts, commit details and file actions inside the disclosure', async () => {
    const { rows, title, action, all, host } = await boot({ found: { files: [file('a.js'), file('b.js', { replaces: true }), file('c.js', { open: 'clash' })], commits: 2 } });
    expect(title()).toBe('3 files not in your project yet');
    const line = host.querySelector('.file-fold');
    expect(rows()).toEqual([]);
    expect(action().hidden).toBe(true);
    expect(host.querySelector('.copy-foot').closest('[hidden]')).not.toBeNull();
    line.click();
    expect(action().hidden).toBe(false);
    expect(all('.agent-changes-kind').map(node => node.textContent)).toEqual(['Replaces changes in the project', 'Also changed in the project']);
    expect(action().textContent).toBe('Bring into the project');
    expect(all('.copy-foot .agent-changes-why').map(node => node.textContent)).toEqual(['2 commits stay in the copy.']);
    expect([rows(), line.getAttribute('aria-expanded')]).toEqual([['a.js', 'b.js', 'c.js'], 'true']);
    line.click();
    expect(rows()).toEqual([]);
    expect(action().hidden).toBe(true);
  });

  it('counts the whole change even when only the first 200 files can be opened', async () => {
    const { title, rows, host } = await boot({ found: { files: Array.from({ length: 216 }, (_, i) => file(String(i))) } });
    expect(title()).toBe('216 files not in your project yet');
    expect(rows()).toHaveLength(0);
    expect(host.querySelector('.agent-changes-stat')).toBeNull();
  });

  it('offers no manual write while Connect waits for the folder', async () => {
    const { title, action, link } = await boot({ found: { delivery: 'waits' } });
    expect(title()).toBe('Changes will be applied automatically');
    expect(action()).toBeNull();
    expect(link('Discard the copy')).toBeUndefined();
  });

  it('shows nothing while there is nothing to say, and nothing once the chat has no copy of its own', async () => {
    expect((await boot()).host.childElementCount).toBe(0);
    ctx.window.close();
    expect((await boot({ found: { own: undefined, files: [file('a.js')] } })).host.childElementCount).toBe(0);
  });

  it('believes no file the computer cannot name', async () => {
    const { host } = await boot({ found: { files: [{ path: 7 }, null, { path: 'a', kind: 'odd' }], taken: { id: 't', files: 'x' } } });
    expect(host.childElementCount).toBe(0);
  });
});

describe('project panel summaries', () => {
  it.each([
    { delivery: 'pending' }, { published: true, files: [file('ready.txt')], commits: 1 },
    { delivery: 'waits' }, { taken: { id: 't', files: [file('ready.txt')] } },
    { files: [file('a', { open: 'clash' })] }, { files: [file('a', { replaces: true })] },
    { files: [file('a', { open: 'guarded' })] }, { files: [file('a', { open: 'unreadable' })] },
    { files: [file('a')] }, { commits: 2 },
  ])('keeps the answer empty for %o', async found => {
    const { App, host, spec, asked } = await boot({ found, follow: false });
    await App.connectCopy.follow(host, { ...spec, inline: true });
    expect(host.childElementCount).toBe(0);
    expect(host._copy.summary).toEqual({ files: found.files?.length || 0 });
    expect(asked).toEqual([]);
  });

  it('keeps a failed comparison in the panel and clears it on recovery', async () => {
    const { App, host, spec, state } = await boot({ follow: false });
    const check = () => App.connectCopy.follow(host, { ...spec, inline: true });
    state.found = null;
    await expect(check()).rejects.toThrow('away');
    expect(host._copy.summary.error).toContain('couldn’t check');
    expect(host.childElementCount).toBe(0);
    state.found = { own: true, files: [] };
    await check();
    expect(host._copy.summary).toBeNull();
  });
});

describe('into the project', () => {
  it('goes with one signed request, says what came and offers the way back', async () => {
    const taken = { id: 'a'.repeat(32), files: [{ path: 'a.js', kind: 'changed' }] };
    const { action, asked, said, link, title, d } = await boot({ found: { files: [file('a.js')] }, answer(path, body, state) {
      state.found = { files: [], own: true, commits: 0, ...(path.endsWith('/take') ? { taken } : {}) };
      return { files: [{ path: 'a.js', ...(path.endsWith('/take') ? { done: true } : { back: true }) }] };
    } });
    d.querySelector('.file-fold').click();
    action().focus();
    action().click(); action().click();
    await settle();
    expect(asked).toEqual([['mac', 'POST', '/agent/chats/c1/copy/take', {}, { sign: true }]]);
    expect(said()).toEqual(['1 file is in the project now.']);
    expect(title()).toBe('Working copy');
    expect(d.activeElement).toBe(link('Take the files out of the project again'));
    link('Take the files out of the project again').click();
    await settle();
    expect(asked[1].slice(2)).toEqual(['/agent/chats/c1/copy/back', { take: taken.id }, { sign: true }]);
  });

  it('says of each file that stays why, and that a next click goes on', async () => {
    const files = [file('a.js'), file('b.js'), file('c.js')];
    const { action, said, all, rows, host } = await boot({ found: { files }, answer: () => ({ files: [{ path: 'a.js', done: false, why: 'changed' }, { path: 'b.js', done: false, why: 'rest' }, { path: 'c.js', done: false, why: '__proto__' }] }) });
    host.querySelector('.file-fold').click();
    action().click();
    await settle();
    expect(rows()).toEqual(['a.js', 'b.js', 'c.js']);
    expect(all('.agent-changes-stays').map(node => node.textContent)).toEqual(['It was changed again since, so it stays as it is.', 'That didn’t work. Try again.']);
    expect(said()).toEqual(['There was too much for one click. The next one goes on.']);
    expect(action().textContent).toBe('Bring into the project');
  });

  it('asks the chat’s AI only for what clashes, and not by itself', async () => {
    const { action, asked, bring } = await boot({ found: { files: [file('a.js', { open: 'clash' }), file('.env', { open: 'guarded' })] } });
    expect(action().textContent).toBe('Have the AI combine them');
    expect(bring).not.toHaveBeenCalled();
    action().click();
    expect([bring.mock.calls.length, asked]).toEqual([1, []]);
  });

  it('has no button where only the person can change what is left', async () => {
    expect((await boot({ found: { files: [file('.env', { open: 'guarded' })] } })).action()).toBe(null);
  });

  it.each([
    ['folder_busy', { title: 'Shop' }, '“Shop” is still working in this folder. Try again after that.'],
    ['access_denied', {}, 'This chat may no longer work in this folder.'],
    ['folder_gone', {}, 'The folder isn’t there anymore, or another one is in its place.'],
    ['device_offline', {}, 'Not reachable'],
  ])('%s says so, and the files stay listed', async (code, data, words) => {
    const { action, said, title } = await boot({ found: { files: [file('a.js')] }, answer: refuse(code, data) });
    action().click();
    await settle();
    expect(said()).toEqual([words]);
    expect(title()).toBe('1 file not in your project yet');
  });

  it('says that the copy is gone when another window discarded it, and what else refused where it is still there', async () => {
    const left = { id: 'p', access: 'folder', keyed: true };
    const { App, host, action } = await boot({ found: { files: [file('a.js')] }, answer: refuse('access_denied', { project: left }) });
    action().click();
    await settle();
    expect([host.childElementCount, App.toast.mock.calls.map(([{ message }]) => message)]).toEqual([0, ['The copy is gone. This chat works in the project now.']]);
    expect(App.connect.learn).toHaveBeenCalledWith(CHAT, left);
    ctx.window.close();
    for (const data of [{ project: { ...left, copy: true } }, undefined]) {
      const still = await boot({ found: { files: [file('a.js')] }, answer: refuse('access_denied', data) });
      still.action().click();
      await settle();
      expect([still.said(), still.App.connect.learn.mock.calls]).toEqual([['This chat may no longer work in this folder.'], []]);
    }
  });

  it('asks nothing of the computer for a browser nobody approved', async () => {
    const { action, asked, said } = await boot({ found: { files: [file('a.js')] }, ready: false });
    action().click();
    await settle();
    expect([asked, said()]).toEqual([[], []]);
  });

  it('of an answer that was taken goes the same way, into the copy where the chat has one', async () => {
    const one = await boot({ own: false, project: {}, found: { files: [file('a.js')] } });
    one.host.querySelector('.file-fold').click();
    expect([one.action().textContent, one.rows(), one.link('Discard the copy')]).toEqual(['Bring into the project', ['a.js'], undefined]);
    one.action().click();
    await settle();
    expect(one.asked[0][2]).toBe('/agent/chats/a1/copy/take');
    ctx.window.close();
    expect((await boot({ own: false, found: { files: [file('a.js')] } })).action().textContent).toBe('Bring into the copy');
  });

  it('holds on to no list whose chat has left the page', async () => {
    const { d, w, host, spec, App } = await boot({ found: { files: [file('a.js')] } });
    host.remove();
    const next = d.body.appendChild(d.createElement('div'));
    await App.connectCopy.follow(next, spec);
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    expect(next.childElementCount).toBe(0);
    // Signing out clears every list that is still known.
    expect(host.childElementCount).toBeGreaterThan(0);
  });

  it('a list that comes late does not take the place of a newer one', async () => {
    const { w, host, spec, state, title } = await boot({ found: { files: [file('a.js')] } });
    let late;
    const { ask } = w.App.connect;
    w.App.connect.ask = () => new Promise(resolve => { late = resolve; });
    const old = w.App.connectCopy.follow(host, spec);
    w.App.connect.ask = ask;
    state.found = { files: [file('a.js'), file('b.js')], own: true };
    await w.App.connectCopy.follow(host, spec);
    late({ files: [], own: true });
    await old;
    expect(title()).toBe('2 files not in your project yet');
  });
});

describe('a worktree', () => {
  const HEAD = 'a'.repeat(40), MINE = 'b'.repeat(40), SEEN = 'c'.repeat(64);
  const tree = (more = {}) => ({ branch: 'consens/prices', commit: MINE, commits: 2, open: 1, seen: SEEN, into: 'main', to: 'main', head: HEAD, remote: true, ...more });
  const panel = (more = {}, options = {}) => { const order = vi.fn(); return boot({ found: { files: [file('a.js')], tree: tree(more) }, more: { apart: true, order }, ...options }).then(env => ({ ...env, order })); };

  it('leaves the result open after a timeout and never asks for a blind retry', async () => {
    const env = await panel({}, { answer: () => { throw Object.assign(new Error(), { name: 'TimeoutError' }); } });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.host.textContent).toContain('may still be working'));
    expect(env.asked).toHaveLength(1);
  });

  it('allows only one pending discard from the panel', async () => {
    const env = await panel({}, { answer: refuse('copy_uncertain') });
    await Promise.all([env.App.connectCopy.drop(CHAT), env.App.connectCopy.drop(CHAT)]);
    expect(env.asked).toHaveLength(1);
  });

  it('keeps all details out of the answer even if applying is unavailable', async () => {
    for (const extra of [{}, { remote: false }, { into: '' }, { branch: '' }, { head: 'bad' }, { commits: 0, open: 0 }]) {
      const { host } = await boot({ found: { files: [file('a.js')], tree: tree(extra) }, more: { inline: true } });
      expect(host.childElementCount).toBe(0);
      if (extra.commits === 0) expect(host._copy.summary).toBeNull();
      else expect(host._copy.summary).toMatchObject({ files: 1 });
      ctx.window.close();
    }
  });

  it('never applies an invalid destination and keeps the remote option in the panel', async () => {
    const env = await panel({ head: 'bad' });
    expect(env.link('Bring into the project')).toBeUndefined();
    expect(env.link('Commit, push and open a pull request into main')).toBeDefined();
  });

  it('applies the reviewed state directly but asks if there is extra work', async () => {
    const no = await panel({ brings: 4 }, { confirm: false });
    no.link('Bring into the project').click();
    await settle();
    expect(no.asked).toEqual([]);
    ctx.window.close();
    const env = await panel({}, { answer: (path, body, state) => { state.found = { ...state.found, files: [], tree: tree({ commits: 0, open: 0 }) }; return { status: 'success' }; } });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.App.toast).toHaveBeenCalled());
    expect(env.App.confirm).not.toHaveBeenCalled();
    expect(env.asked[0][2]).toBe('/agent/chats/c1/copy/merge');
    expect(env.asked[0][3]).toEqual({ wait: true, shown: { branch: 'consens/prices', commit: MINE, open: 1, seen: SEEN, into: 'main', head: HEAD } });
    expect(env.App.toast.mock.calls[0][0].message).toBe('Changes applied to your project on this computer.');
    await vi.waitFor(() => expect(env.link('Bring into the project')).toBeUndefined());
  });

  it('hands a conflict to the AI of the chat only when the person wants that', async () => {
    const env = await panel({}, { answer: refuse('merge_conflict', { files: ['a.js', 7] }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.order).toHaveBeenCalled());
    expect(env.App.confirm.mock.calls[0][0].body).toMatch(/Your project is unchanged.* a\.js$/);
    expect(env.order.mock.calls).toEqual([['Combine the latest project changes with mine in this chat only. Keep both versions where possible and ask me if a choice is needed. Leave the project itself unchanged.']]);
  });

  it('says in the way of what a merge did not go', async () => {
    const env = await panel({}, { answer: refuse('merge_open', { files: ['a.js'] }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.App.confirm).toHaveBeenCalledTimes(1));
    expect(env.App.confirm.mock.calls[0][0].body).toContain('a.js. Nothing was overwritten.');
    expect(env.order.mock.calls[0][0]).toContain('Do not change any files or publish anything.');
  });

  it('explains a file with a second name instead of speaking of an overlap', async () => {
    const env = await panel({}, { answer: refuse('merge_open', { files: ['a.js'], linked: true }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.host.textContent).toContain('a.js also exists under a second name on your computer (a hard link).'));
    expect(env.host.textContent).toContain('Your project is unchanged.');
    expect(env.App.confirm).not.toHaveBeenCalled();
    expect(env.order).not.toHaveBeenCalled();
  });

  it('names the file that says Git is busy, for a program that was stopped can have left it', async () => {
    const env = await panel({}, { answer: refuse('merge_pending', { lock: '.git/index.lock' }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.host.textContent).toContain('then delete the file .git/index.lock.'));
    expect(env.host.textContent).not.toContain('Finish it first');
  });

  it('refreshes the saved chat version before offering help, even when help is declined', async () => {
    const saved = 'd'.repeat(40);
    const env = await panel({}, { answer: (path, body, state) => {
      if (body.shown.commit === saved) return { status: 'success' };
      state.found.tree = tree({ commit: saved, open: 0 });
      return refuse('merge_open', { files: ['a.js'] })();
    } });
    env.App.confirm.mockResolvedValueOnce(false);
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.App.confirm).toHaveBeenCalledTimes(1));
    expect(env.order).not.toHaveBeenCalled();
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.asked).toHaveLength(2));
    expect(env.asked[1][3].shown).toMatchObject({ commit: saved, open: 0 });
  });

  it('names what else a merge would bring where the project went on to another branch, and still opens the pull request into the first', async () => {
    const env = await panel({ to: 'dev', brings: 7, open: 0 });
    expect(env.link('Push and open a pull request into dev')).toBeDefined();
    env.link('Bring into the project').click();
    await settle();
    expect(env.App.confirm.mock.calls[0][0].body).toContain('now on main. Changes from outside this chat');
  });

  it('leaves the commit to the AI where the project checks each one itself', async () => {
    const env = await panel({}, { answer: refuse('merge_checks', { files: [] }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.order).toHaveBeenCalled());
    expect(env.order.mock.calls).toEqual([['Commit the open changes.']]);
  });

  it('asks nothing about this chat once another one is open', async () => {
    let env;
    env = await panel({}, { answer: () => { env.host.remove(); refuse('merge_conflict', { files: ['a.js'] })(); } });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.App.toast).toHaveBeenCalled());
    expect([env.App.confirm.mock.calls.length, env.order.mock.calls.length, env.App.toast.mock.calls[0][0].message]).toEqual([0, 0, 'The same lines changed in both places. Your project is unchanged.']);
  });

  it('can still take back what an earlier version wrote into the project', async () => {
    const env = await boot({ found: { files: [file('a.js')], tree: tree(), taken: { id: 't', files: [file('a.js')] } }, answer: () => ({ files: [] }) });
    env.link('Take the files out of the project again').click();
    await vi.waitFor(() => expect(env.asked[0]?.[2]).toBe('/agent/chats/c1/copy/back'));
    expect(env.asked[0][3]).toMatchObject({ take: 't' });
  });

  it('has its pull request opened by the AI of the chat, into the branch it began with', async () => {
    const order = vi.fn();
    const env = await boot({ found: { files: [file('a.js')], tree: tree() }, more: { apart: true, order } });
    const details = env.all('details')[0];
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('consens/prices');
    details.open = true;
    env.link('Commit, push and open a pull request into main').click();
    expect(order.mock.calls).toEqual([['Commit the open changes, push the branch consens/prices and open a pull request into main.']]);
  });

  it.each([['merge_staged', 'different version staged'], ['merge_recover', 'Show backups']])('explains why %s stopped the merge', async (code, message) => {
    const env = await panel({}, { answer: refuse(code, { files: ['a.js'] }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.host.textContent).toContain(message));
    expect(env.order).not.toHaveBeenCalled();
  });

  it.each([['merge_volume', 'on this drive'], ['merge_structure', 'links, submodules or folder names']])('lets the chat look at the files where %s stopped the merge', async (code, message) => {
    const env = await panel({}, { answer: refuse(code, { files: ['a.js'] }) });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.order).toHaveBeenCalled());
    expect(env.App.confirm.mock.calls.at(-1)[0].body).toContain(message);
    expect(env.order.mock.calls[0][0]).toContain('Do not change any files');
  });

  it('leads to the backups where the disk is full', async () => {
    const env = await panel({}, { answer: refuse('merge_full') });
    env.App.connectStrain = { saved: vi.fn() };
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.App.connectStrain.saved).toHaveBeenCalledTimes(1));
    expect(env.order).not.toHaveBeenCalled();
  });

  it('only promises a backup when the computer will make one', async () => {
    const env = await panel({}, { answer: refuse('copy_unsaved', { copy: 'k', seen: 's', files: 1, git: false, savesFiles: true }), confirm: false });
    env.link('Discard the worktree').click();
    await vi.waitFor(() => expect(env.App.confirm).toHaveBeenCalled());
    expect(env.App.confirm.mock.calls[0][0].body).toContain('saves files that exist only here in a separate folder');
  });

  it('is discarded with a word on what is lost and what stays', async () => {
    const env = await boot({ found: { files: [], tree: tree() }, answer: (path, body) => { if (!body.sure) throw Object.assign(new Error('no'), { code: 'copy_unsaved', data: { copy: 'k', seen: 's', files: 1, git: false, tree: true } }); return { project: { access: 'folder', id: 'f' } }; } });
    env.link('Discard the worktree').click();
    await vi.waitFor(() => expect(env.App.toast).toHaveBeenCalled());
    expect(env.App.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard the worktree?', body: '1 file is only in this worktree and not committed. They would be gone for good. What is committed stays on its branch.' });
    expect(env.App.toast.mock.calls[0][0].message).toBe('The worktree is gone. This chat works in the project now.');
  });
});

describe('without the copy', () => {
  const shown = { copy: 'a'.repeat(16), seen: 'b'.repeat(64) };

  it('only reads status after a slow discard and explains how long the folder stays', async () => {
    const check = 'b'.repeat(32);
    const { App, asked } = await boot({ follow: false, answer: (_, body) => {
      if (body.check) return { status: 'success', saved: true, project: {} };
      if (!body.sure) refuse('copy_unsaved', { ...shown, files: 0, git: false, savesFiles: true, bytes: 42 })();
      return { status: 'working', check };
    } });
    await App.connectCopy.drop(CHAT);
    expect(asked.map(call => call[3])).toEqual([{ wait: true }, { sure: true, ...shown, wait: true }, { check }]);
    const message = App.confirm.mock.calls[0][0].body;
    expect(message).toContain('Settings → Connections');
    expect(message).not.toContain('delete');
    expect(App.toast.mock.calls[0][0].message).toContain('set aside');
  });

  it('updates the panel without confirmation if the copy is already gone', async () => {
    const { App, asked } = await boot({ follow: false, answer: () => ({ status: 'success', project: { id: 'p', access: 'folder' } }) });
    await App.connectCopy.drop(CHAT);
    expect(asked).toEqual([['mac', 'POST', '/agent/chats/c1/copy/drop', { wait: true }, { sign: true }]]);
    expect(App.confirm).not.toHaveBeenCalled();
    expect(App.connect.learn).toHaveBeenCalledWith(CHAT, { id: 'p', access: 'folder' });
    expect(App.connectAccess.dropped).toHaveBeenCalledWith(CHAT);
  });

  it('asks first where work would be gone, and says how much', async () => {
    const { link, asked, App, host } = await boot({ found: { files: [file('a.js')] },
      answer: (_, body) => { if (!body.sure) refuse('copy_unsaved', { ...shown, files: 3, git: true })(); return { status: 'success', project: {} }; } });
    link('Discard the copy').click();
    await settle();
    expect(App.confirm.mock.calls[0][0]).toMatchObject({ danger: true, body: '3 files are only in this copy. Commits or unfinished Git operations may exist only in this copy. They would be gone for good.' });
    expect(asked.map(([, , , body]) => body)).toEqual([{ wait: true }, { sure: true, ...shown, wait: true }]);
    expect(host.childElementCount).toBe(0);
  });

  it('asks again on a different state or copy, even with no files to count', async () => {
    const next = { ...shown, seen: 'c'.repeat(64) };
    const other = { copy: 'd'.repeat(16), seen: 'e'.repeat(64) };
    const warnings = [shown, next, other];
    const { App, asked } = await boot({ follow: false, answer() {
      if (warnings.length) refuse('copy_unsaved', { ...warnings.shift(), files: 0, git: false })();
      return { status: 'success', project: {} };
    } });
    await App.connectCopy.drop(CHAT);
    expect(asked.map(([, , , body]) => body)).toEqual([{ wait: true }, ...[shown, next, other].map(state => ({ sure: true, ...state, wait: true }))]);
    const messages = App.confirm.mock.calls.map(([dialog]) => dialog.body);
    expect(messages[0]).toBe('This will delete the copy. The chat will continue in the project.');
    expect(messages[1]).toContain('The copy or project has changed.');
    expect(messages[2]).toContain('This chat now has a different copy.');
    expect(App.connectAccess.dropped).toHaveBeenCalledOnce();
  });

  it('never sends an unbound yes to a Connect version without a fingerprint', async () => {
    const { App, asked } = await boot({ follow: false, answer: refuse('copy_unsaved', { files: 1, git: false }) });
    await App.connectCopy.drop(CHAT);
    expect(asked).toHaveLength(1);
    expect(App.confirm).not.toHaveBeenCalled();
    expect(App.connectAccess.dropped).not.toHaveBeenCalled();
    expect(App.toast).toHaveBeenCalledWith({ message: expect.stringContaining('Update Connect') });
  });

  it('offers no forced discard while the original is unavailable', async () => {
    const { App, asked } = await boot({ follow: false, answer: refuse('folder_gone', {}) });
    await App.connectCopy.drop(CHAT);
    expect(asked).toHaveLength(1);
    expect(App.confirm).not.toHaveBeenCalled();
    expect(App.connectAccess.dropped).not.toHaveBeenCalled();
    expect(App.toast).toHaveBeenCalledWith({ message: expect.stringContaining('Check that the project and its copy are available') });
  });

  it('keeps everything when the person says no, and when an answer is at work there', async () => {
    const no = await boot({ found: { files: [file('a.js')] }, confirm: false, answer: refuse('copy_unsaved', { ...shown, files: 1, git: false }) });
    no.link('Discard the copy').click();
    await settle();
    expect([no.asked.length, no.title()]).toEqual([1, '1 file not in your project yet']);
    ctx.window.close();
    const busy = await boot({ found: { files: [file('a.js')] }, answer: refuse('folder_busy', {}) });
    busy.link('Discard the copy').click();
    await settle();
    expect(busy.said()).toEqual(['A chat is still working in this folder. Try again after that.']);
  });
});

describe('a missing working copy', () => {
  it('keeps the previous answer readable without a stale action after the target changes', async () => {
    const { App, host, spec, state, action, link } = await boot({ own: false, found: { files: [file('a.js')] } });
    expect(action().textContent).toBe('Bring into the copy');
    state.found = { files: [file('a.js')], detached: true, taken: { id: 'old', files: ['a.js'] } };
    await App.connectCopy.follow(host, spec);
    expect(host.textContent).toContain('You can still view its changes.');
    expect(action()).toBeNull();
    expect(link('Take the files out of the project again')).toBeUndefined();
  });

  const project = { id: '123456789abc', access: 'folder', name: 'website', copy: true };
  const offer = { copy: 'a'.repeat(16), seen: 'b'.repeat(64), project };
  const found = { missing: true };

  it('only offers a new copy, asks first and stops on cancel', async () => {
    const { App, link, asked } = await boot({ found, project, confirm: false, answer: refuse('copy_missing', offer) });
    expect(link('Discard the copy')).toBeUndefined();
    link('Create a new copy').click();
    await settle();
    expect(App.confirm.mock.calls[0][0].body).toContain('Earlier tasks will stay paused.');
    expect(asked).toEqual([['mac', 'POST', '/agent/chats/c1/copy/replace', {}, { sign: true }]]);
    expect(App.connect.learn).not.toHaveBeenCalled();
  });

  it('refreshes the panel when a missing drive returns during confirmation', async () => {
    const { App, host } = await boot({ found, project, more: { inline: true }, answer: (_, body, state) => {
      if (!body.sure) refuse('copy_missing', offer)();
      state.found = { files: [file('again.txt')], own: true };
      refuse('folder_gone', {})();
    } });
    const updated = [];
    App.connectPanel.refresh.mockImplementation(() => updated.push(host._copy.summary?.files));
    await App.connectCopy.replace(CHAT);
    expect(updated.at(-1)).toBe(1);
    expect(host.childElementCount).toBe(0);
  });

  it('explains an unresolved undo without claiming another chat is working', async () => {
    const { App } = await boot({ found, project, answer: (_, body) => {
      if (!body.sure) refuse('copy_missing', offer)();
      refuse('folder_busy', { undoPending: true })();
    } });
    await App.connectCopy.replace(CHAT);
    expect(App.toast).toHaveBeenCalledWith({ message: 'A file change may not have been fully undone. Check that the affected drives are connected, then try again.' });
    expect(App.connect.learn).not.toHaveBeenCalled();
  });

  it('two simultaneous clicks make just one signed replacement', async () => {
    const { App, link, asked } = await boot({ found, project, answer: (_, body, state) => {
      if (!body.sure) refuse('copy_missing', offer)();
      state.found = { files: [], own: true };
      return { status: 'success', project };
    } });
    link('Create a new copy').click();
    await App.connectCopy.replace(CHAT);
    await settle();
    expect(asked.map(call => call[3])).toEqual([{}, { sure: true, copy: offer.copy, seen: offer.seen }]);
    expect(App.connect.learn).toHaveBeenCalledWith(CHAT, project);
    expect(App.connectAccess.dropped).not.toHaveBeenCalled();
    expect(link('Create a new copy')).toBeUndefined();
  });

  it('never applies a yes to another chat or a warning for another project', async () => {
    const { App, asked } = await boot({ found, project, answer: refuse('copy_missing', offer) });
    let current = CHAT;
    App.connectPanel.chat = () => current;
    App.confirm.mockImplementation(async () => { current = 'pc_mac_c2'; return true; });
    await App.connectCopy.replace(CHAT);
    current = CHAT;
    App.connect.project = () => ({ ...project, id: '000000000000' });
    await App.connectCopy.replace(CHAT);
    expect(App.confirm).toHaveBeenCalledTimes(1);
    expect(asked.map(call => call[3])).toEqual([{}, {}]);
  });
});

describe('the pending project operation', () => {
  it('keeps the result visible on a timeout even when the next list fails', async () => {
    const tree = { branch: 'mine', commit: 'a'.repeat(40), commits: 1, seen: 'b'.repeat(64), into: 'main', head: 'c'.repeat(40) };
    const env = await boot({ found: { tree }, answer: (path, body, state) => {
      state.found = null;
      throw Object.assign(new Error(), { name: 'TimeoutError' });
    } });
    env.link('Bring into the project').click();
    await vi.waitFor(() => expect(env.host.textContent).toContain('may still be working'));
  });

  it('reports the full waiting period in Chat details and releases only this chat', async () => {
    const gate = Promise.withResolvers();
    const env = await boot({ answer: () => gate.promise });
    const waiting = env.App.connectCopy.drop(CHAT);
    await settle();
    try {
      expect(env.App.connectCopy.discarding(CHAT)).toBe('Checking files… You can keep working in other chats.');
      // Whoever sends there is told.
      env.App.showPopup = vi.fn();
      expect(env.App.connectCopy.discarding(CHAT, true)).toBeTruthy();
      expect(env.App.showPopup.mock.calls).toEqual([['Connect is checking the copy. Send your message when it finishes.']]);
      expect(env.App.connectCopy.discarding('elsewhere', true)).toBe('');
      expect(env.App.connectPanel.refresh).toHaveBeenCalled();
    } finally { gate.resolve({ status: 'success', saved: true }); await waiting; }
    expect(env.App.connectCopy.discarding(CHAT)).toBe('');
  });
});
