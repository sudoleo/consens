// App.connectUndo with the list it stands under (changed-files.js): what is
// asked of the computer, and what its answer does to the rows.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const file = (path, more = {}) => ({ path, kind: 'changed', added: 2, removed: 1, lines: true, undo: true, ...more });

function boot({ files = [file('a.js'), file('b.js')], more = 0, activity = [], answer = () => ({ files: [] }), ready = true } = {}) {
  const asked = [];
  ctx = loadScripts(['static/js/file-diff.js', 'static/js/changed-files-gate.js', 'static/js/changed-files.js', 'static/js/connect-undo.js'], { body: '<div id="answer"></div>', before(w) {
    w.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
      connect: { chat: () => ({ device: 'mac', chat: 'c1' }), ask: async (...args) => { asked.push(args); return answer(args[3]); } },
      connectAccess: { ready: async () => ready, unproven: (_, code) => (code === 'device_unknown' ? 'Allow first' : ''), unreached: () => 'Not reachable' } };
  } });
  const { document: d, window: w } = ctx;
  const turn = { id: 't1', plan_chat: 'plan', agent_activity: activity, changes: { files, more } };
  const draw = () => w.App.changedFiles.draw(d.getElementById('answer'), { key: 'k', ...turn.changes, lines: vi.fn(async () => ({ from: '1 1', lines: [['+', 'x']] })),
    trouble: () => 'Trouble', undo: request => w.App.connectUndo.step(turn, request) });
  draw();
  d.querySelector('.file-fold')?.click(); // the rows are what these look at
  const all = selector => [...d.querySelectorAll(selector)];
  return { d, w, asked, turn, draw, all, head: () => d.querySelector('.changed-files-turn'), kinds: () => all('.changed-files-item').map(row => row.querySelector('.changed-files-kind')?.textContent || ''),
    stays: () => all('.changed-files-stays').map(node => [node.closest('li').querySelector('.changed-files-base').textContent, node.textContent]), note: () => d.querySelector('.changed-files-note')?.textContent };
}
const went = back => ({ paths } = {}) => ({ files: (paths || ['a.js', 'b.js']).map(path => ({ path, back })) });

describe('all files of an answer', () => {
  it('go back with one signed request, and come again with the next', async () => {
    let answer = went(true);
    const { asked, head, kinds, turn, draw, note, d } = boot({ answer: body => answer(body) });
    expect(head().textContent).toBe('Take back');
    head().focus();
    head().click();
    await settle();
    expect(asked[0]).toEqual(['mac', 'POST', '/agent/chats/c1/turns/t1/undo', { back: true }, { sign: true }]);
    expect(kinds()).toEqual(['Taken back', 'Taken back']);
    expect(head().textContent).toBe('Bring back');
    expect(d.activeElement).toBe(head());
    expect(note()).toBeUndefined();
    const { box } = d.getElementById('answer')._changedFiles, row = box.querySelector('li');
    draw();
    expect(box.querySelector('li')).toBe(row);
    expect(turn.changes.files.every(({ back }) => back)).toBe(true);
    answer = went(false);
    head().click();
    await settle();
    expect(asked[1][3]).toEqual({ back: false });
    expect(kinds()).toEqual(['', '']);
    expect(head().textContent).toBe('Take back');
  });

  it('says of each that stays why, also behind the button for the rest', async () => {
    const files = Array.from({ length: 20 }, (_, n) => file(`${n}.js`));
    const { head, stays, all } = boot({ files, answer: () => ({ files: files.map(({ path }) => (path === '19.js' ? { path, back: false, why: 'changed' } : path === '3.js' ? { path, back: false, why: '__proto__' } : { path, back: true })) }) });
    head().click();
    await settle();
    expect(all('.changed-files-item')).toHaveLength(20);
    expect(stays()).toEqual([['3.js', 'That didn’t work. Try again.'], ['19.js', 'It was changed again since, so it stays as it is.']]);
    // What is left would only stay again.
    expect(head().textContent).toBe('Bring back');
  });

  it('says what is not in it only afterwards', async () => {
    const { head, note } = boot({ more: 4, activity: [{ name: 'vm_exec' }], answer: went(true) });
    expect(note()).toBe('4 more files were changed.');
    head().click();
    await settle();
    expect([...ctx.document.querySelectorAll('.changed-files-note')].at(-1).textContent)
      .toBe('Files that aren’t listed here stay as they are. What commands did outside this folder can’t be taken back.');
  });

  it('says so too when the list names the files itself', async () => {
    const { w, turn } = boot({ activity: [{ name: 'vm_exec' }], answer: went(true) });
    expect((await w.App.connectUndo.step(turn, { back: true, paths: ['a.js'], all: true })).said).toBe('What commands did outside this folder can’t be taken back.');
    expect((await w.App.connectUndo.step(turn, { back: true, paths: ['a.js'] })).said).toBe('');
  });

  it('says that a commit stays, where the answer made one', async () => {
    const said = async command => {
      const { w, turn } = boot({ activity: [{ name: 'vm_exec', command }], answer: went(true) });
      return (await w.App.connectUndo.step(turn, { back: true })).said;
    };
    expect(await said('npm test && git -C . commit -am "x"')).toMatch(/^Only the files went back\. Commits stay in Git\./);
    expect(await said('git status')).not.toContain('Commits');
  });

  it('is asked for once, however often somebody clicks', async () => {
    const { head, asked } = boot({ answer: went(true) });
    for (let i = 0; i < 3; i += 1) head().click();
    await settle();
    expect(asked).toHaveLength(1);
  });
});

describe('one file', () => {
  it('goes back from its own row, which stays open', async () => {
    const { all, asked, kinds, head } = boot({ files: [file('a.js'), file('p.png', { lines: false })], answer: went(true) });
    all('button.changed-files-file')[1].click();
    await settle();
    const button = () => all('.changed-files-own button')[0];
    button().click();
    await settle();
    expect(asked[0][3]).toEqual({ back: true, paths: ['p.png'] });
    expect(kinds()).toEqual(['', 'Taken back']);
    expect(button().textContent).toBe('Bring back');
    expect(head().textContent).toBe('Take back');
  });

  it('has no second button when it is the only one, and none from an older program', () => {
    const one = boot({ files: [file('a.png', { lines: false })] });
    expect(one.all('button:not(.file-fold)')).toEqual([one.head()]);
    ctx.window.close();
    expect(boot({ files: [file('a.js', { undo: undefined })] }).head()).toBe(null);
  });
});

describe('what does not work', () => {
  const refuse = (code, data) => () => { throw Object.assign(new Error('no'), { code, data }); };
  it.each([
    ['folder_busy', { title: 'Shop' }, '“Shop” is still working in this folder. Try again after that.'],
    ['folder_busy', {}, 'A chat is still working in this folder. Try again after that.'],
    ['undo_gone', {}, 'The earlier versions aren’t kept anymore.'],
    ['folder_gone', {}, 'The folder isn’t there anymore, or another one is in its place.'],
    ['device_unknown', {}, 'Allow first'],
    ['device_offline', {}, 'Not reachable'],
  ])('%s says so, and nothing else changes', async (code, data, words) => {
    const { head, note, kinds } = boot({ answer: refuse(code, data) });
    head().click();
    await settle();
    expect(note()).toBe(words);
    expect(kinds()).toEqual(['', '']);
    expect(head().textContent).toBe('Take back');
  });

  it('a device nobody approved asks nothing of the computer', async () => {
    const { head, asked, note } = boot({ ready: false });
    head().click();
    await settle();
    expect([asked, note()]).toEqual([[], undefined]);
  });
});

describe('what an answer changed in the workspace', () => {
  function workspace(answer) {
    const asked = [];
    ctx = loadScripts(['static/js/file-diff.js', 'static/js/changed-files-gate.js', 'static/js/changed-files.js', 'static/js/app-text.js', 'static/js/connect-undo.js'], { body: '<div id="answer"></div>', before(w) {
      w.App = { runRegistry: { visible: () => null, getSelectedConversationBasis: () => ({ chatId: 'c1' }) } };
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.fetch = async (path, sent) => { asked.push([path, sent.method || 'GET', sent.body && JSON.parse(sent.body), sent.headers.Authorization]);
        const [status, body] = answer(path); return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); };
    } });
    ctx.window.App.t = (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]);
    return { asked, undo: ctx.window.App.connectUndo, w: ctx.window, turn: { id: 't1', changes: { files: [file('a.js'), file('b.js')], more: 0 } } };
  }

  it('is asked of the server, for the chat on the page', async () => {
    const { asked, undo, turn } = workspace(path => (path.endsWith('/undo') ? [200, { files: [{ path: 'a.js', back: true }, { path: 'b.js', back: false, why: 'gone' }] }] : [200, { from: '1 1', lines: [['+', 'x']] }]));
    expect((await undo.lines(turn, 1)).lines).toEqual([['+', 'x']]);
    expect(await undo.step(turn, { back: true, paths: null })).toEqual({ said: '', stays: { 'b.js': 'The folder isn’t there anymore, or another one is in its place.' } });
    expect(turn.changes.files.map(({ back }) => back)).toEqual([true, undefined]);
    expect(asked).toEqual([['/agent/chats/c1/turns/t1/changes/1', 'GET', undefined, 'Bearer token'], ['/agent/chats/c1/turns/t1/undo', 'POST', { back: true }, 'Bearer token']]);
  });

  it.each([
    [409, { code: 'folder_busy', title: 'Prices' }, '“Prices” is still working in this folder. Try again after that.'],
    [409, { code: 'folder_busy', title: '' }, 'A chat is still working in this folder. Try again after that.'],
    [404, { code: 'undo_gone' }, 'The earlier versions aren’t kept anymore.'],
    [409, { code: 'folder_gone' }, 'The folder isn’t there anymore, or another one is in its place.'],
    [503, { code: 'workspace_unavailable' }, 'The workspace is not reachable right now. Try again in a moment.'],
    [500, {}, 'Something went wrong on our side. Try again in a moment.'],
  ])('says why nothing went back (%s %o)', async (status, body, words) => {
    const { undo, turn } = workspace(() => [status, { error: 'x', ...body }]);
    expect(await undo.step(turn, { back: true, paths: null })).toEqual({ said: words });
    expect(turn.changes.files.some(({ back }) => back)).toBe(false);
  });

  it('gives a missing view its code, which the list knows', async () => {
    const { undo, turn } = workspace(() => [404, { error: 'x', code: 'changes_gone' }]);
    await expect(undo.lines(turn, 0)).rejects.toMatchObject({ code: 'changes_gone' });
  });
});
