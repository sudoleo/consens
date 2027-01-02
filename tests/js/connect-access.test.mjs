// App.connectKey and App.connectAccess: which level a message carries, what is
// signed with which key, and that a computer that knows no levels sees none.
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sumOf } from '../../connect/proof.mjs';
import { loadScripts } from './helpers/appWindow.mjs';

const HOLD_GUARD = readFileSync(new URL('../../static/js/hold-guard.js', import.meta.url), 'utf8');
const DEVICE = 'a1b2c3d4e5f60718';
const CHAT = 'c'.repeat(32);
const OWN = `pc_${DEVICE}_${CHAT}`;
const NEXT = `pc_${DEVICE}_${'c'.repeat(32)}`;
const FOLDER = { id: 'a00000000001', name: 'website', place: 'Projekte' };
const ready = { state: 'ready', models: [{ id: 'm1', label: 'M1', efforts: [], default: true }], usage: [] };
const state = (more = {}) => ({ most: 'all', asking: '', now: Date.now(), folders: [FOLDER], devices: [], ...more });
const project = access => ({ id: access === 'folder' ? FOLDER.id : '', access });

const contexts = [];
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.window.close()); vi.restoreAllMocks(); });

async function boot({ knows = 1, copies, auto, tasks = [], access = {}, key = 'allowed', answer, chat = '', body, kept } = {}) {
  const calls = [];
  const shown = { ...state(access), key: { id: '', state: key, code: '' } };
  const pick = { model_id: 'plan:claude:m1', device_id: DEVICE };
  const ctx = loadScripts(['static/js/connect.js', 'static/js/connect-key.js', 'static/js/connect-access.js', 'static/js/connect-approve.js', 'static/js/connect-place.js', 'static/js/changed-files-gate.js', 'static/js/file-diff.js', 'static/js/changed-files.js'], {
    body,
    before(w) {
      if (kept) w.sessionStorage.setItem('consensio.planWork.v1', JSON.stringify({ [DEVICE]: kept }));
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      Object.defineProperty(w, 'crypto', { value: webcrypto });
      Object.assign(w, { TextEncoder, Uint8Array });
      w.App = { withRequestDeadline: run => run(new AbortController().signal), t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
        connectTasks: { all: () => tasks.map(task => ({ device: DEVICE, ...task })) }, agentChat: { pick: () => pick, nextChat: () => chat, anotherChat: vi.fn() }, readJson: response => response.json(),
        httpError: (response, data) => Object.assign(new Error('no'), { status: response.status, code: data?.code, data }) };
      w.fetch = vi.fn(async (url, options = {}) => {
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
        const path = String(url).replace(`/connect/d/${DEVICE}`, '');
        calls.push({ path, method: options.method || 'GET', body });
        const given = answer?.(path, body, calls);
        if (given) return new Response(JSON.stringify(given[1]), { status: given[0] });
        if (path === '/agent/connect') {
          return new Response(JSON.stringify({ enabled: true, providers: ['claude'],
            devices: [{ id: DEVICE, name: 'Mac', platform: 'macos', online: true, access: knows, copies, auto, providers: { claude: ready } }] }));
        }
        return new Response(JSON.stringify(path.startsWith('/access?') || path === '/access' ? shown : { status: 'success' }));
      });
    },
  });
  contexts.push(ctx);
  const { App } = ctx.window;
  App.connect.setAccess('u1', { claude: true });
  await vi.waitFor(() => expect(App.connect.status()).toBe('ready'));
  await App.connectAccess.refresh(DEVICE);
  calls.length = 0;
  return { App, w: ctx.window, calls, shown };
}
const words = App => App.connectAccess.shown()?.words;
const message = (more = {}) => ({ method: 'POST', body: JSON.stringify({ chat_id: OWN, question: 'Hi', client_request_id: 'r1', model_id: 'plan:claude:m1', ...more }) });

async function signedWell(App, { path, method, body }) {
  const { proof, ...rest } = body;
  const key = await App.connectKey.of('u1');
  expect(Object.keys(body).at(-1)).toBe('proof');
  expect(proof.key).toBe(key.id);
  const said = JSON.stringify(['consens-access-1', DEVICE, `${method} ${path}`, proof.key, proof.at, proof.nonce, JSON.stringify(rest)]);
  const open = await webcrypto.subtle.importKey('spki', Buffer.from(key.spki, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  return webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, open, Buffer.from(proof.sign, 'base64url'), Buffer.from(said));
}

it('discards delayed settings actions when the computer has gone during loading', async () => {
  const { App, calls } = await boot();
  const waiting = [];
  const approval = App.connectApprove;
  const after = key => (...args) => { waiting.push(() => approval[key](...args)); };
  App.connectApprove = { askThere: after('askThere'), hurry: after('hurry') };
  App.connectAccess.askThere(DEVICE, 'access');
  App.connectAccess.hurry(DEVICE, true);
  expect(waiting).toHaveLength(2);
  App.connect.setAccess('', {});
  await Promise.all(waiting.map(proceed => proceed()));
  expect(calls.filter(item => item.method === 'POST')).toEqual([]);
});

describe('fast answers', () => {
  it('holds at once, is signed where the computer knows its browsers, and is taken back where it was not kept', async () => {
    let refuse = false;
    const { App, calls, shown } = await boot({ access: { fast: { on: false }, devices: [{ id: 'd1', name: 'Mac', state: 'allowed' }] },
      answer: (path, body) => {
        if (path !== '/fast') return null;
        if (refuse) return [507, { code: 'disk_full' }];
        shown.fast = { on: body.on };
        return [200, { fast: shown.fast }];
      } });
    App.toast = vi.fn();
    const own = App.connectAccess.of(DEVICE);
    const turned = App.connectAccess.hurry(DEVICE, true);
    await vi.waitFor(() => expect(own.fast).toBe(true));
    await turned;
    expect(await signedWell(App, calls.find(({ path }) => path === '/fast'))).toBe(true);
    refuse = true;
    await App.connectAccess.hurry(DEVICE, false);
    expect(own.fast).toBe(true);
    expect(calls.filter(({ path }) => path === '/fast').at(-1).body).toEqual({ on: false });
    expect(App.toast).toHaveBeenCalledTimes(1);
  });

  it('opens the way to allow this browser first, and sends nothing when that is closed', async () => {
    const { App, calls } = await boot({ key: 'unknown', access: { fast: { on: false }, devices: [{ id: 'd1', name: 'Mac', state: 'allowed' }] } });
    App.connectApprove = { ...App.connectApprove, open: vi.fn(async () => false) };
    await App.connectAccess.hurry(DEVICE, true);
    expect(App.connectApprove.open).toHaveBeenCalledWith(DEVICE);
    expect(App.connectAccess.of(DEVICE).fast).toBe(false);
    expect(calls.some(({ path }) => path === '/fast')).toBe(false);
  });
});

describe('what a message carries', () => {
  it('discards a delayed access answer and device list after disconnect', async () => {
    const { App, w } = await boot();
    expect(App.connectAccess.of(DEVICE).most).toBe('all');
    await App.connectAccess.choose('folder', FOLDER);
    let answer;
    vi.spyOn(App.connect, 'ask').mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const pending = App.connectAccess.refresh(DEVICE, { force: true });
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    let list;
    w.fetch.mockImplementationOnce(() => new Promise(resolve => { list = resolve; }));
    const loading = App.connect.load({ force: true });
    await vi.waitFor(() => expect(list).toBeTypeOf('function'));
    App.connect.disconnected(DEVICE);
    answer(state({ now: Date.now() + 60000 }));
    list(Response.json({ devices: [{ id: DEVICE, online: true, access: 2 }] }));
    expect(await pending).toBe(false);
    await loading;
    expect(App.connect.devices()).toEqual([]);
    expect(App.connectAccess.of(DEVICE)).toBeNull();
    expect(App.connectAccess.ahead(DEVICE)).toBe(0);
    expect(w.localStorage.getItem('consensio.planAccess.v1')).not.toContain(FOLDER.name);
  });

  it('has no level for a program that knows none', async () => {
    const { App, calls } = await boot({ knows: 0 });
    expect(await App.connectAccess.forMessage(DEVICE)).toBe(undefined);
    expect([App.connectAccess.shown(), App.connectAccess.here(), App.connectAccess.nativeRow(), App.connectAccess.blocker(DEVICE)]).toEqual([null, null, null, null]);
    await App.connect.fetch('/agent', message());
    expect(calls).toHaveLength(1);
    expect(calls[0].body).not.toHaveProperty('proof');
  });

  it('starts a new chat of a project in the folder of its last one, until it leaves the project', async () => {
    const { App, shown } = await boot();
    const last = `pc_${DEVICE}_${'e'.repeat(32)}`;
    App.connect.learn(last, { access: 'folder', id: FOLDER.id, name: 'website' });
    App.connectAccess.along(last);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('folder'));
    App.connectAccess.along(null);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('all'));
    // What the person picks themselves holds.
    App.connectAccess.along(last);
    await App.connectAccess.choose('own');
    App.connectAccess.along(null);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
    // A folder that is gone by now is no place to begin, and neither is the one picked for another chat.
    await App.connectAccess.choose('all');
    App.connectAccess.along(last);
    shown.folders = [];
    await App.connectAccess.refresh(DEVICE, { force: true });
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
    // Where the last one worked on the whole computer, the next one does, too.
    App.connect.learn(last, { access: 'all', id: '', name: '' });
    App.connectAccess.along(null);
    await App.connectAccess.choose('own');
    App.connectAccess.along(last);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('all'));
  });

  it('begins a project without the folder that was picked for something else, until one is chosen for it', async () => {
    const { App } = await boot();
    await App.connectAccess.choose('folder', { id: FOLDER.id, name: 'website' });
    App.connectAccess.blank();
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
    await App.connectAccess.choose('folder', { id: FOLDER.id, name: 'website' });
    expect(App.connectAccess.next()).toEqual(expect.objectContaining({ device: DEVICE, access: 'folder', id: FOLDER.id }));
    // A chat elsewhere begins as it was picked last.
    App.connectAccess.blank();
    App.connectAccess.along(null);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('folder'));
  });

  it('works in the folder of a page that is only looked at, and remembers nothing of it', async () => {
    const { App } = await boot();
    App.connectAccess.inside(DEVICE, { id: FOLDER.id, name: 'website' });
    expect([await App.connectAccess.forMessage(DEVICE), App.connectAccess.next()]).toEqual([project('folder'), expect.objectContaining({ device: DEVICE, id: FOLDER.id })]);
    App.connectAccess.along(null);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('all'));
  });

  it.each([
    ['the whole computer at first', {}, 'all'],
    ['a folder of its own until something is allowed', { most: '' }, 'own'],
    ['never more than the computer allows', { most: 'folder' }, 'own'],
  ])('begins with %s', async (_, access, expected) => {
    const { App } = await boot({ access });
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ id: '', access: expected });
  });

  it('begins a chat that takes up another one\'s question with that one\'s level, once', async () => {
    const { App } = await boot();
    App.connect.learn(OWN, { ...project('folder'), name: 'website' });
    App.connectAccess.like(OWN);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('folder'));
    const next = `pc_${DEVICE}_${'d'.repeat(32)}`;
    await App.connect.fetch('/agent', message({ chat_id: next, project: project('folder') }));
    // What other new chats begin with was not touched.
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ id: '', access: 'all' });
    App.connectAccess.like(`pc_${DEVICE}_${'e'.repeat(32)}`);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
    await App.connectAccess.choose('all');
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ id: '', access: 'all' });
  });

  it('knows the level of a new chat without asking, as a message that goes out at once has it', async () => {
    const { App, calls } = await boot();
    for (const [access, folder] of [['folder', FOLDER], ['own'], ['all']]) {
      await App.connectAccess.choose(access, folder);
      const before = calls.length;
      expect(App.connectAccess.known(DEVICE, '')).toEqual(await App.connectAccess.forMessage(DEVICE));
      expect(calls.length).toBe(before);
    }
    // A chat that nobody named a level of has none; an older program knows no levels.
    expect(App.connectAccess.known(DEVICE, OWN)).toBeUndefined();
    App.connect.learn(OWN, project('folder'));
    expect(App.connectAccess.known(DEVICE, OWN)).toEqual(project('folder'));
    expect((await boot({ knows: 0 })).App.connectAccess.known(DEVICE, '')).toBeUndefined();
  });

  it('keeps apart what a waiting first message took along and what the next new chat begins with', async () => {
    const { App } = await boot({ copies: true });
    const access = App.connectAccess;
    let seen = 1;
    App.runRegistry = { intent: () => seen };
    await access.choose('all');
    App.connect.learn(OWN, project('folder'));
    access.like(OWN);
    access.setCopy(true);
    expect([access.known(DEVICE, ''), access.ownCopy(DEVICE, '', project('folder'))]).toEqual([project('folder'), true]);
    access.waits(DEVICE);
    // What is written after it in the same view belongs to it.
    expect([access.known(DEVICE, ''), access.ownCopy(DEVICE, '', project('folder'))]).toEqual([project('folder'), false]);
    seen = 2;
    expect(access.known(DEVICE, '')).toEqual({ id: '', access: 'all' });
    await access.choose('folder', FOLDER);
    access.setCopy(true);
    // The waiting one goes out without a copy: the choice for the next new chat stands.
    access.began(NEXT);
    access.follows(NEXT, false);
    access.going(DEVICE, NEXT, { id: '', access: 'all' });
    access.sent(DEVICE, NEXT, { id: '', access: 'all' });
    expect([access.known(DEVICE, ''), access.ownCopy(DEVICE, '', project('folder'), false), access.apart(DEVICE, NEXT)]).toEqual([project('folder'), true, false]);
  });

  it('keeps the last pick for the next chat, and forgets it with the folder', async () => {
    const { App, shown } = await boot();
    await App.connectAccess.choose('folder', FOLDER);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('folder'));
    shown.folders = [];
    await App.connectAccess.refresh(DEVICE, { force: true });
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
  });

  it('raises a chat with the next message and lowers it at once', async () => {
    const { App, calls } = await boot({ chat: OWN, answer: (path, body) => (path.endsWith('/access') ? [200, { project: { id: '', name: '', access: body.access } }] : null) });
    App.connect.learn(OWN, { id: '', name: '', access: 'own' });
    await App.connectAccess.choose('all');
    expect(calls).toEqual([]);
    expect(await App.connectAccess.forMessage(DEVICE, OWN)).toEqual(project('all'));
    await App.connect.fetch('/agent', message({ project: project('all') }));
    expect(App.connect.project(OWN).access).toBe('all');
    await App.connectAccess.choose('own');
    expect(calls.at(-1)).toEqual({ method: 'PATCH', path: `/chats/${CHAT}/access`, body: { access: 'own' } });
    expect(App.connect.project(OWN).access).toBe('own');
  });

  it('keeps the level of a first message that was not taken', async () => {
    const { App } = await boot({ chat: OWN, answer: path => (path === '/agent' ? [409, { code: 'busy' }] : null) });
    App.connect.learn(OWN, { id: '', name: '', access: 'own' });
    await App.connect.fetch('/agent', message({ project: project('folder') }));
    expect(await App.connectAccess.forMessage(DEVICE, OWN)).toEqual(project('folder'));
    expect(words(App)).toBe('website');
  });

  it('begins another chat for another folder', async () => {
    const { App, calls } = await boot({ chat: OWN });
    App.connect.learn(OWN, { ...project('folder'), id: 'b00000000002', name: 'other' });
    await App.connectAccess.choose('folder', FOLDER);
    expect(App.agentChat.anotherChat).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });

  it('takes the level the computer names after another window changed it', async () => {
    const { App } = await boot({ chat: OWN, answer: path => (path === '/agent' ? [409, { code: 'access_changed', project: { id: '', name: '', access: 'own' } }] : null) });
    App.connect.learn(OWN, project('all'));
    const response = await App.connect.fetch('/agent', message({ project: project('all') }));
    await response.json();
    expect(await App.connectAccess.forMessage(DEVICE, OWN)).toEqual(project('own'));
  });
});

describe('a copy of its own', () => {
  const there = { id: `pc_${DEVICE}_${'f'.repeat(32)}`, title: 'Preise anpassen', worksIn: FOLDER.id };
  const inFolder = async (more = {}) => {
    const env = await boot({ copies: 2, tasks: [there], ...more });
    if (more.chat) env.App.connect.learn(OWN, { ...project('folder'), name: 'website', ...more.has });
    else await env.App.connectAccess.choose('folder', FOLDER);
    return { ...env, asks: (project_ = project('folder')) => env.App.connectAccess.ownCopy(DEVICE, more.chat || '', project_) };
  };

  it('leaves the decision to the computer even when the page already sees a competing writer', async () => {
    const tasks = [there];
    const { App, asks } = await inFolder({ tasks });
    expect(asks()).toBe(false);
    expect(App.connectAccess.autoWorkspace(DEVICE, '', project('folder'))).toBe(true);
    expect(App.connectAccess.here().copy).toBeNull();
    tasks.length = 0;
    expect(asks()).toBe(false);
    expect(App.connectAccess.here().copy).toBeNull();
    expect(JSON.stringify(App.connectAccess.nativeRow())).not.toContain('In a copy of its own');
  });

  it('signs the automatic choice even without a visible writer and leaves old computers to serialize', async () => {
    const { App, calls } = await inFolder({ tasks: [] });
    expect(App.connectAccess.autoWorkspace(DEVICE, '', project('folder'))).toBe(true);
    await App.connect.fetch('/agent', message({ project: project('folder'), auto_workspace: true }));
    expect(calls.at(-1).body.auto_workspace).toBe(true);
    expect(await signedWell(App, calls.at(-1))).toBe(true);
    for (const explicit of [true, false]) {
      App.connectAccess.setCopy(explicit);
      expect(App.connectAccess.autoWorkspace(DEVICE, '', project('folder'))).toBe(false);
    }
    const old = await inFolder({ copies: 1 });
    expect(old.App.connectAccess.autoWorkspace(DEVICE, '', project('folder'))).toBe(false);
    expect(old.asks()).toBe(false);
  });

  it.each([
    ['a program that makes none', { copies: undefined }],
    ['nobody at work there', { tasks: [] }],
    ['a chat that works in a copy, too', { tasks: [{ ...there, worksIn: '' }] }],
    ['work in another folder', { tasks: [{ ...there, worksIn: 'b00000000002' }] }],
    ['work on another computer', { tasks: [{ ...there, device: 'ffffffffffffffff' }] }],
    ['this very chat', { chat: OWN, tasks: [{ ...there, id: OWN }] }],
    ['a chat that has its copy', { chat: OWN, has: { copy: true } }],
  ])('is no question with %s', async (_, more) => {
    const { App, asks } = await inFolder(more);
    expect(asks()).toBe(false);
  });

  it('nobody is asked about a message that goes out by itself or to several models, nor without a project', async () => {
    const { asks } = await inFolder();
    expect(asks(project('folder'), false)).toBe(false);
    expect(asks(project('own'))).toBe(false);
    expect(asks({ id: '', access: 'all' })).toBe(false);
  });

  it('once chosen holds for the chat that begins with it, not for the next one', async () => {
    const { App, asks, calls } = await inFolder();
    asks();
    App.connectAccess.setCopy(true);
    expect([words(App), asks()]).toEqual(['website · copy', true]);
    await App.connect.fetch('/agent', message({ project: project('folder'), own_copy: true }));
    expect(calls.at(-1).body.own_copy).toBe(true);
    expect([App.connectAccess.apart(DEVICE, OWN), App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))]).toEqual([true, true]);
    expect([words(App), asks()]).toEqual(['website', false]);
    // The computer says that it has it, and a finished answer that it stays so.
    App.connect.learn(OWN, { ...project('folder'), copy: true });
    App.connectAccess.changes(null, { status: 'completed', plan_chat: OWN });
    expect(App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))).toBe(false);
    App.connect.learn(OWN, project('folder'));
    expect(App.connectAccess.apart(DEVICE, OWN)).toBe(false);
  });

  it('lets the person request a fresh copy when the computer still remembers an unfinished one', async () => {
    const { App, asks, calls } = await inFolder({ chat: OWN, has: { copy: true } });
    expect(asks()).toBe(false);
    const card = App.connect.card({ plan: 'claude', code: 'copy_incomplete' }, { device: DEVICE, retry: false, unsent: true });
    expect(card.actions).toEqual([['own-copy', 'Create a copy and send']]);
    App.connectAccess.setCopy(true);
    await App.connect.fetch('/agent', message({ project: project('folder'), own_copy: asks() }));
    expect(calls.at(-1).body.own_copy).toBe(true);
    expect(await signedWell(App, calls.at(-1))).toBe(true);
    App.connectAccess.changes(null, { status: 'completed', plan_chat: OWN });
    expect(asks()).toBe(false);
  });

  it('stays the wish of a message that got none, so nothing moves into the project quietly', async () => {
    const { App } = await inFolder({ chat: OWN, answer: path => (path === '/agent' ? [409, { code: 'copies_full' }] : null) });
    App.connectAccess.ownCopy(DEVICE, OWN, project('folder'));
    App.connectAccess.setCopy(true);
    await App.connect.fetch('/agent', message({ project: project('folder'), own_copy: true }));
    expect(App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))).toBe(true);
    App.connectAccess.setCopy(false);
    expect(App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))).toBe(false);
  });

  it('stays the wish for a new chat whose first message was refused, and so does the other answer', async () => {
    const { App, asks } = await inFolder({ answer: path => (path === '/agent' ? [409, { code: 'copies_full' }] : null) });
    for (const copy of [true, false]) {
      App.connectAccess.setCopy(copy);
      await App.connect.fetch('/agent', message({ project: project('folder'), ...(copy ? { own_copy: true } : {}) }));
      expect(asks()).toBe(copy);
      expect(words(App)).toBe(copy ? 'website · copy' : 'website');
    }
  });

  // The computer names a project of every chat from the moment it is made (connect/access.mjs publicProject).
  const begin = async (App, id) => { expect((await (await App.connect.startChat(DEVICE, { title: 'Neu' })).json()).chat.id).toBe(id); };
  const making = (answer = () => null) => {
    const ids = [OWN, NEXT].map(id => id.slice(-32));
    return path => (path === '/chats' ? [200, { chat: { id: ids.shift(), project: project('own') } }] : answer(path));
  };

  it.each([[true, 'website · copy'], [false, 'website']])('chosen for a new chat (%s) is over with it, also where the computer names its project at once', async (copy, said) => {
    const { App, asks } = await inFolder({ answer: making() });
    asks();
    App.connectAccess.setCopy(copy);
    await begin(App, OWN);
    // Made, and its message not out yet: the choice counts for it already.
    expect([App.connectAccess.ownCopy(DEVICE, OWN, project('folder')), words(App)]).toEqual([copy, said]);
    await App.connect.fetch('/agent', message({ project: project('folder'), ...(copy ? { own_copy: true } : {}) }));
    expect([App.connectAccess.apart(DEVICE, OWN), App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))]).toEqual([copy, copy]);
    // The next one has no explicit choice. The original is still busy.
    expect([words(App), asks()]).toEqual(['website', false]);
    await begin(App, NEXT);
    expect(App.connectAccess.apart(DEVICE, NEXT)).toBe(false);
  });

  it('refused, the choice holds for the same words sent again and for a chat made anew, and then for no other', async () => {
    let refused = true;
    const { App, asks } = await inFolder({ answer: making(path => (path === '/agent' && refused ? [409, { code: 'copies_full' }] : null)) });
    App.connectAccess.setCopy(true);
    await begin(App, OWN);
    await App.connect.fetch('/agent', message({ project: project('folder'), own_copy: true }));
    expect([asks(), App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))]).toEqual([true, true]);
    refused = false;
    await App.connect.fetch('/agent', message({ project: project('folder'), own_copy: true }));
    expect([asks(), App.connectAccess.apart(DEVICE, OWN)]).toEqual([false, true]);
  });

  it('the level of a chat that takes up another one is over with it as well', async () => {
    const { App } = await inFolder({ answer: making() });
    App.connect.learn(NEXT, project('own'));
    App.connectAccess.like(NEXT);
    expect(words(App)).toBe('Choose a folder');
    await begin(App, OWN);
    await App.connect.fetch('/agent', message({ project: project('own') }));
    expect(words(App)).toBe('website');
  });

  it('keeps a direct choice for just this chat across reloads', async () => {
    const { App, asks, w } = await inFolder();
    asks();
    App.connectAccess.setCopy(false);
    expect(asks()).toBe(false);
    await App.connect.fetch('/agent', message({ project: project('folder') }));
    expect(App.connectAccess.ownCopy(DEVICE, OWN, project('folder'))).toBe(false);
    expect(asks()).toBe(false);
    expect(App.connectAccess.autoWorkspace(DEVICE, OWN, project('folder'))).toBe(false);
    expect(App.connectAccess.autoWorkspace(DEVICE, '', project('folder'))).toBe(true);
    expect(JSON.parse(w.localStorage.getItem('consensio.planDirect.v1'))).toEqual([OWN]);
    await App.connectAccess.leave();
    expect(w.localStorage.getItem('consensio.planDirect.v1')).toBe(null);
  });

  it('keeps the explicit choice for a computer without automatic copies', async () => {
    const { App } = await inFolder({ copies: 1, tasks: [] });
    expect(App.connectAccess.here().copy).toBe(false);
    App.connectAccess.setCopy(true);
    expect([App.connectAccess.here().copy, words(App), App.connectAccess.shown().sign]).toEqual([true, 'website · copy', 'copy']);
    const row = App.connectAccess.nativeRow().children.at(-1).children[0];
    expect([row.title, row.checked]).toEqual(['In a copy of its own', true]);
    row.run();
    expect(words(App)).toBe('website');
  });

  it('is no choice where the chat has one, and none on an older program', async () => {
    for (const more of [{ chat: OWN, has: { copy: true } }, { copies: undefined }]) {
      const { App } = await inFolder(more);
      expect(App.connectAccess.here().copy).toBe(null);
      expect(JSON.stringify(App.connectAccess.nativeRow())).not.toContain('In a copy of its own');
    }
  });

  describe('as a worktree', () => {
    const ASK = `/access/folders/${FOLDER.id}/branches`;
    const git = (branches = { current: 'main', first: 'main', names: ['dev', 'origin/next'] }) => inFolder({ copies: 3, tasks: [], answer: path => (path === ASK ? [200, { branches }] : null) });
    const known = async env => { await env.App.connectPlace.askBranches(DEVICE, FOLDER.id); return env; };

    it('begins with the branch that was picked, once, and the message carries it', async () => {
      const { App, asks, calls } = await known(await git()), access = App.connectAccess;
      expect(access.here().work).toEqual({ mode: 'auto', branches: { current: 'main', first: 'main', names: ['dev', 'origin/next'] }, base: '' });
      expect(access.asCopy(asks())).toEqual({});
      access.setWork('apart');
      expect([words(App), asks(), access.asCopy(asks())]).toEqual(['website · worktree', true, { own_copy: true }]);
      access.setBase('dev');
      expect([access.here().work.base, access.asCopy(asks())]).toEqual(['dev', { own_copy: true, base: 'dev' }]);
      await App.connect.fetch('/agent', message({ project: project('folder'), ...access.asCopy(asks()) }));
      expect(calls.at(-1).body).toMatchObject({ own_copy: true, base: 'dev' });
      App.connect.learn(OWN, { ...project('folder'), copy: true, tree: true });
      expect([access.asCopy(asks()), access.here().work.mode]).toEqual([{}, 'auto']);
    });

    it('is asked for no longer once the person picks the project or leaves it to the computer', async () => {
      const { App, asks } = await known(await git()), access = App.connectAccess;
      access.setWork('apart');
      access.setBase('dev');
      access.setWork('project');
      expect([access.here().work.mode, asks(), access.autoWorkspace(DEVICE, '', project('folder'))]).toEqual(['project', false, false]);
      access.setWork('auto');
      expect([access.here().work.mode, asks(), access.autoWorkspace(DEVICE, '', project('folder'))]).toEqual(['auto', false, true]);
      access.setWork('apart');
      expect(asks()).toBe(true);
    });

    it('keeps the branch for the words of a message that was refused', async () => {
      let refuse = true;
      const { App, asks } = await inFolder({ copies: 3, tasks: [], answer: path => (path === ASK ? [200, { branches: { current: 'main', names: ['dev'] } }] : path === '/agent' && refuse ? [409, { code: 'busy' }] : null) });
      const access = App.connectAccess;
      await App.connectPlace.askBranches(DEVICE, FOLDER.id);
      access.setWork('apart');
      access.setBase('dev');
      await App.connect.fetch('/agent', message({ project: project('folder'), ...access.asCopy(asks()) }));
      expect(access.asCopy(asks())).toEqual({ own_copy: true, base: 'dev' });
    });

    it('leaves alone what was chosen for the next chat while a first message was refused', async () => {
      let access;
      const { App, asks } = await inFolder({ copies: 3, tasks: [], answer: path => {
        if (path === ASK) return [200, { branches: { current: 'main', names: ['dev', 'side'] } }];
        if (path !== '/agent') return null;
        access.setWork('project');
        return [409, { code: 'busy' }];
      } });
      access = App.connectAccess;
      await App.connectPlace.askBranches(DEVICE, FOLDER.id);
      access.setWork('apart');
      access.setBase('dev');
      App.connectAccess.waits(DEVICE);
      App.connectAccess.follows(OWN, true);
      const body = message({ project: project('folder'), own_copy: true, base: 'dev' });
      await App.connect.fetch('/agent', body);
      expect(access.ownCopy(DEVICE, '', project('folder'))).toBe(false);
    });

    it('says the branch that was picked by its name, also the one the project is on', async () => {
      const { App, asks } = await known(await git({ current: 'side', first: 'main', names: ['main'] })), access = App.connectAccess;
      access.setWork('apart');
      expect(App.connectPlace.starts(access.here().work)).toEqual(['main', 'side']);
      access.setBase('side');
      expect(access.asCopy(asks())).toEqual({ own_copy: true, base: 'side' });
    });

    it('keeps the choice for a new chat over a reload, until its first message goes out', async () => {
      const { App, w } = await known(await git()), access = App.connectAccess, kept = () => JSON.parse(w.sessionStorage.getItem('consensio.planWork.v1') || '{}');
      access.setWork('apart');
      access.setBase('dev');
      expect(kept()).toEqual({ [DEVICE]: { mode: 'apart', base: 'dev', folder: FOLDER.id } });
      access.setWork('project');
      expect(kept()[DEVICE].mode).toBe('project');
      access.waits(DEVICE);
      expect(kept()).toEqual({});
    });

    it('takes no branch of one project along into another, also where the first was refused', async () => {
      const other = 'b00000000002', env = await inFolder({ copies: 3, tasks: [], access: { folders: [FOLDER, { id: other, name: 'other', place: '' }] }, answer: path => (path === ASK ? [200, { branches: { current: 'main', first: 'main', names: ['dev'] } }] : null) });
      const { App, asks } = await known(env), access = App.connectAccess;
      access.setWork('apart');
      access.setBase('dev');
      access.inside(DEVICE, { id: other, name: 'other' });
      access.setWork('apart');
      expect(access.asCopy(access.ownCopy(DEVICE, '', { access: 'folder', id: other }))).toEqual({ own_copy: true });
      access.along('');
      expect(asks()).toBe(false);
    });

    it('comes back after a reload only as it was chosen, also where the folder was changed after it', async () => {
      const other = 'b00000000002', { App, w } = await inFolder({ copies: 3, tasks: [], auto: true, access: { auto_folder: true, folders: [FOLDER, { id: other, name: 'other', place: '' }] }, answer: path => (path === ASK ? [200, { branches: { current: 'main', first: 'main', names: ['dev'] } }] : null) });
      const access = App.connectAccess, kept = () => JSON.parse(w.sessionStorage.getItem('consensio.planWork.v1') || '{}')[DEVICE];
      access.setWork('apart');
      access.setBase('dev');
      access.again(DEVICE, { project: { access: 'folder', id: other }, auto_workspace: true });
      expect([kept().mode, kept().base, kept().folder]).toEqual(['', '', other]);
      // The switch stays as it is when another folder is picked, and a reload knows it.
      await access.setAuto(false);
      await access.choose('folder', FOLDER);
      expect([kept().folder, kept().auto]).toEqual([FOLDER.id, false]);
      // A message without a branch of its own takes none that was chosen since.
      access.setWork('apart');
      access.setBase('dev');
      access.again(DEVICE, { project: { access: 'folder', id: FOLDER.id }, own_copy: true });
      expect([kept().mode, kept().base]).toEqual(['apart', '']);
    });

    it('keeps a folder picked for this chat over a reload and the login after it, with Full Auto as it was switched', async () => {
      const { App, w } = await known(await git()), access = App.connectAccess, kept = () => JSON.parse(w.sessionStorage.getItem('consensio.planWork.v1') || '{}')[DEVICE];
      access.again(DEVICE, { project: { access: 'folder', id: FOLDER.id }, own_copy: true, base: 'dev' });
      expect(kept()).toEqual({ mode: 'apart', base: 'dev', folder: FOLDER.id, once: FOLDER.name, auto: false });
      expect(access.next()).toMatchObject({ access: 'folder', id: FOLDER.id });
      expect(access.next().auto).toBeFalsy();
      access.again(DEVICE, { project: { access: 'folder', id: FOLDER.id }, auto_workspace: true });
      expect([kept().mode, kept().once, access.here().work.mode]).toEqual(['', FOLDER.name, 'auto']);
      access.waits(DEVICE);
      expect(kept()).toBeUndefined();
      const again = (await boot({ copies: 3, tasks: [], auto: true, kept: { mode: 'apart', base: 'dev', folder: FOLDER.id, once: FOLDER.name, auto: false } })).App.connectAccess;
      expect([again.next().access, again.next().id, Boolean(again.next().auto), again.ownCopy(DEVICE, '', again.next())]).toEqual(['folder', FOLDER.id, false, 'dev']);
    });

    it('belongs to the folder it was chosen for: another project has none of it, and it is there again', async () => {
      const { App } = await known(await git()), access = App.connectAccess, own = () => [access.here().work.mode, access.here().work.base, access.ownCopy(DEVICE, '', access.next())];
      access.setWork('apart');
      access.setBase('dev');
      expect(own()).toEqual(['apart', 'dev', 'dev']);
      access.inside(DEVICE, { id: 'f'.repeat(16), name: 'other' });
      expect(access.ownCopy(DEVICE, '', { access: 'folder', id: 'f'.repeat(16) })).toBe(false);
      access.along('');
      expect(own()).toEqual(['apart', 'dev', 'dev']);
    });

    it('asks once for the branches where the computer does not answer, and says so', async () => {
      const { App, calls } = await inFolder({ copies: 3, tasks: [], answer: path => (path === ASK ? [500, {}] : null) }), access = App.connectAccess;
      access.setWork('apart');
      await App.connectPlace.askBranches(DEVICE, FOLDER.id);
      await App.connectPlace.askBranches(DEVICE, FOLDER.id);
      expect([calls.filter(({ path }) => path === ASK).length, access.here().work.failed, words(App)]).toEqual([1, true, 'website · worktree']);
    });

    it('is called a copy in a folder without Git, which has no branches to choose from', async () => {
      const { App, asks } = await known(await git(null)), access = App.connectAccess;
      access.setWork('apart');
      expect([access.here().work, words(App), asks()]).toEqual([{ mode: 'apart', branches: null, base: '' }, 'website · copy', true]);
      expect(App.connectPlace.ways(access.here().work).at(-1).name).toBe('In a copy of its own');
    });

    it('stands in the iPhone menu with the three ways and the branches', async () => {
      const { App } = await known(await git()), access = App.connectAccess;
      const part = () => access.nativeRow().children.find(one => one.children?.some(child => child.identity?.[1] === 'work')).children;
      expect(part().map(one => [one.title, one.checked])).toEqual([['Choose automatically', true], ['In the project folder', false], ['In a worktree of its own', false]]);
      part()[2].run();
      expect(part()[3].title).toBe('Begins with main');
      part()[3].children[1].run();
      expect([part()[3].title, access.here().work.base]).toEqual(['Begins with dev', 'dev']);
    });
  });
});

describe('the signature', () => {
  it.each([
    ['folder', 'allowed', true], ['all', 'allowed', true], ['own', 'allowed', true],
    ['folder', 'unknown', true], ['own', 'unknown', false], ['own', 'waiting', false],
  ])('a message on %s from a browser that is %s is signed: %s', async (access, key, signed) => {
    const { App, calls } = await boot({ key });
    await App.connect.fetch('/agent', message({ project: project(access) }));
    expect('proof' in calls[0].body).toBe(signed);
    if (signed) expect(await signedWell(App, calls[0])).toBe(true);
  });

  it('is not needed to look for an answer', async () => {
    const { App, calls } = await boot();
    await App.connect.fetch('/agent', message({ project: project('all'), recover_only: true }));
    expect(calls[0].body).not.toHaveProperty('proof');
    expect(calls[0].body).not.toHaveProperty('project');
  });

  it('goes under a note to work on real folders and under an answer that wants it', async () => {
    const { App, calls } = await boot({ key: 'unknown' });
    const send = (path, body, sign) => App.connect.fetch(`/agent/chats/${OWN}/requests/r1/${path}`, { method: 'POST', body: JSON.stringify(body), sign });
    await send('notes', { text: 'x', note_id: 'n1' });
    App.connect.learn(OWN, project('all'));
    await send('notes', { text: 'x', note_id: 'n2' });
    await send('hold', { id: 'h', action: 'continue' }, true);
    await send('hold', { id: 'h', action: 'deny' }, false);
    expect(calls.map(call => 'proof' in call.body)).toEqual([false, true, true, false]);
    expect(await signedWell(App, calls[1]) && await signedWell(App, calls[2])).toBe(true);
  });

  it.each([
    ['pick', id => [`/agent/chats/${id}/turns/${'c'.repeat(32)}/pick`, { answer: 'e'.repeat(32) }]],
    ['shorten', id => [`/agent/chats/${id}/shorten`, { client_request_id: 's1', model_id: 'plan:claude:opus' }]],
  ])('goes under what works on a chat in real folders: %s', async (_, action) => {
    const { App, calls } = await boot({ key: 'unknown' });
    const send = async () => { const [path, body] = action(OWN); await App.connect.fetch(path, { method: 'POST', body: JSON.stringify(body) }); };
    await send();
    expect(App.connect.signs(OWN)).toBe(false);
    App.connect.learn(OWN, project('folder'));
    await send();
    expect(App.connect.signs(OWN)).toBe(true);
    expect(calls.map(call => 'proof' in call.body)).toEqual([false, true]);
    expect(await signedWell(App, calls[1])).toBe(true);
  });

  it('a browser that is allowed signs whatever it says to a chat there, and nothing for a chat at consens', async () => {
    const { App } = await boot({ key: 'allowed' });
    expect([App.connect.signs(OWN), App.connect.signs('b1'), App.connect.signs('')]).toEqual([true, false, false]);
  });

  it.each([
    ['worked on the whole computer before', [project('all'), project('own')], true],
    ['is said to want it', [{ ...project('own'), keyed: true }], true],
    ['never left its own folder', [project('own')], false],
  ])('stays with a chat on its own level that %s: %s', async (_, known, keyed) => {
    const { App, calls } = await boot({ key: 'unknown', chat: OWN });
    known.forEach(item => App.connect.learn(OWN, item));
    expect(App.connectAccess.blocker(DEVICE)?.action).toBe(keyed ? 'approve' : undefined);
    await App.connect.fetch(`/agent/chats/${OWN}/requests/r1/notes`, { method: 'POST', body: JSON.stringify({ text: 'x', note_id: 'n1' }) });
    expect('proof' in calls.at(-1).body).toBe(keyed);
  });

  it('is not there: such a chat goes on in a new one, a new chat in a folder of its own', async () => {
    const { App, calls } = await boot({ key: 'unknown', chat: OWN });
    App.connect.learn(OWN, project('all'));
    expect(App.connectAccess.holdsBack(DEVICE)).toBe(true);
    App.connectAccess.without(DEVICE);
    expect(App.agentChat.anotherChat).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
    const { App: other } = await boot({ key: 'unknown' });
    other.connectAccess.without(DEVICE);
    expect(other.agentChat.anotherChat).not.toHaveBeenCalled();
    expect(await other.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
  });

  it('covers the question an answer is for, as it came from the computer', async () => {
    const { App, w, calls } = await boot();
    w.eval(HOLD_GUARD);
    const raw = { id: 'h1', at: new Date().toISOString(), timeout_seconds: 60, kind: 'access', proof: true, access: { kind: 'command', command: 'git push \u202e ü', why: 'x'.repeat(500), folder: '' } };
    const read = given => App.connect.stream('/agent', { chat_id: OWN }).frame('hold', { hold: given }).hold;
    const seen = App.holdGuard.seen(read(raw));
    // The same question said differently is another one: its card is drawn anew.
    expect(App.holdGuard.same(seen, App.holdGuard.seen(read(structuredClone(raw))))).toBe(true);
    expect(App.holdGuard.same(seen, App.holdGuard.seen(read({ ...raw, access: { ...raw.access, command: 'git status' } })))).toBe(false);
    await App.connect.fetch(`/agent/chats/${OWN}/requests/r1/hold`, { method: 'POST', body: JSON.stringify({ ...seen, action: 'continue' }), sign: true });
    expect(calls[0].body).toMatchObject({ id: 'h1', action: 'continue', shown: sumOf(JSON.stringify(raw)) });
    expect(await signedWell(App, calls[0])).toBe(true);
  });

  it('covers the files of a message, by the name and the bytes this browser sent', async () => {
    const put = path => /^\/files\/c+\/([0-9a-f]{32})$/.exec(path)?.[1];
    const { App, calls } = await boot({ answer: path => (put(path) ? [200, { file: { id: put(path) } }] : null) });
    const upload = async (name, words) => (await (await App.connect.fetch(`/agent/chats/${OWN}/files`, { method: 'POST',
      body: JSON.stringify({ name, data: `data:text/plain;base64,${Buffer.from(words).toString('base64')}` }) })).json()).file.id;
    const long = `${'漢'.repeat(150)}.txt`;
    const [one, two] = [await upload('Plan ü.txt', 'hello'), await upload(long, 'there')];
    calls.length = 0;
    await App.connect.fetch('/agent', message({ file_ids: [one, two, 'e'.repeat(32)] }));
    const { attached } = calls[0].body;
    expect(attached).toEqual({ [one]: { name: 'Plan ü.txt', sum: sumOf('hello') }, [two]: { name: expect.stringMatching(/^漢+\.txt$/), sum: sumOf('there') } });
    // The relay takes no longer name than this (connect_paths.py FILE_NAME).
    expect(encodeURIComponent(attached[two].name).length).toBeLessThanOrEqual(900);
    expect(await signedWell(App, calls[0])).toBe(true);
    // A message that waits keeps them over a reload.
    const later = await boot();
    for (const [id, file] of Object.entries(await App.connect.sums([one, two]))) later.App.connect.attached(id, file);
    later.App.connect.attached('f'.repeat(32), { name: 'c.txt', data: Buffer.from('late').toString('base64') });
    expect(await later.App.connect.sums([one, two, 'f'.repeat(32)])).toEqual({ ...attached, ['f'.repeat(32)]: { name: 'c.txt', sum: sumOf('late') } });
  });

  it('covers the files that came along with a conversation, in that chat alone', async () => {
    const { App, calls } = await boot({ answer: path => (path.includes('/files/') ? [200, { file: { id: path.split('/').at(-1), size: 32, status: 'ready', turn_id: 'a'.repeat(32) } }] : null) });
    const bring = (id, answer) => App.connect.fetch(`/agent/chats/${OWN}/files`, { method: 'POST', body: JSON.stringify({ name: `${id[0]}.txt`, data: Buffer.from(id).toString('base64'), carried: { id, turn_id: 'a'.repeat(32), answer } }) });
    const [given, made] = ['1', '2'].map(letter => letter.repeat(32));
    await bring(given, false);
    await bring(made, true);
    calls.length = 0;
    await App.connect.fetch('/agent', message());
    expect(calls[0].body.attached).toEqual({ [given]: { name: '1.txt', sum: sumOf(given) }, [made]: { name: '2.txt', sum: sumOf(made) } });
    expect(await signedWell(App, calls[0])).toBe(true);
    await App.connect.fetch('/agent', message({ chat_id: OWN.slice(0, -1) + 'd' }));
    expect(calls[1].body).not.toHaveProperty('attached');
  });

  it('vouches only for the confirmed copy on the addressed computer, even when chat and file ids coincide', async () => {
    const id = '1'.repeat(32), other = OWN.replace(DEVICE, 'd'.repeat(16));
    const { App, calls } = await boot({ answer: path => path.includes('/files/') ? [path.startsWith('/files/') ? 200 : 409,
      { file: { id, status: 'ready', size: 3 } }] : null });
    const copy = (chat, name) => App.connect.fetch(`/agent/chats/${chat}/files`, { method: 'POST',
      body: JSON.stringify({ name, data: 'YWJj', carried: { id, turn_id: '2'.repeat(32), answer: false } }) });
    await copy(OWN, 'ours.txt');
    await copy(other, 'theirs.txt');
    await App.connect.fetch('/agent', message({ chat_id: other }));
    expect(calls.at(-1).body).not.toHaveProperty('attached');
    await App.connect.fetch('/agent', message());
    expect(calls.at(-1).body.attached).toEqual({ [id]: { name: 'ours.txt', sum: sumOf('abc') } });
  });

  it('is for no file under another id than the one it was sent under', async () => {
    const { App } = await boot({ answer: path => (path.startsWith('/files/') ? [200, { file: { id: 'e'.repeat(32) } }] : null) });
    const response = await App.connect.fetch(`/agent/chats/${OWN}/files`, { method: 'POST', body: JSON.stringify({ name: 'a.txt', data: 'aGVsbG8=' }) });
    expect(response.ok).toBe(false);
  });

  it('takes the clock of the computer once, and not a second time', async () => {
    const now = Date.now() + 3600e3;
    const { App, calls } = await boot({ answer: path => (path === '/agent' ? [403, { code: 'proof_expired', now }] : null) });
    const response = await App.connect.fetch('/agent', message({ project: project('all') }));
    expect(response.status).toBe(403);
    expect(calls).toHaveLength(2);
    expect(Math.abs(calls[1].body.proof.at - now)).toBeLessThan(5000);
    expect(calls[1].body.proof.nonce).not.toBe(calls[0].body.proof.nonce);
  });

  it('works out the number the terminal shows (docs/connect.md)', async () => {
    const { App } = await boot();
    expect(await App.connectKey.number('K7QXM-3PRTA', '00112233445566778899aabbccddeeff')).toBe('9470 9092');
    expect(await App.connectKey.number('', 'x')).toBe('');
  });

  it('comes from a key nobody can read, one per account, gone after logging out', async () => {
    const { App } = await boot();
    const [one, again, other] = await Promise.all(['u1', 'u1', 'u2'].map(uid => App.connectKey.of(uid)));
    expect(again).toBe(one);
    expect(other.id).not.toBe(one.id);
    await expect(webcrypto.subtle.exportKey('pkcs8', one.privateKey)).rejects.toThrow();
    await App.connectKey.forget('u1');
    expect((await App.connectKey.of('u1')).id).not.toBe(one.id);
  });
});

describe('what stands in the way', () => {
  it('an unknown browser is let in at the computer first', async () => {
    const { App } = await boot({ key: 'unknown' });
    expect(App.connectAccess.blocker(DEVICE)).toMatchObject({ action: 'approve' });
    await App.connectAccess.choose('own');
    expect(App.connectAccess.blocker(DEVICE)).toBe(null);
  });

  it('a folder that is gone', async () => {
    const { App, shown } = await boot();
    await App.connectAccess.choose('folder', FOLDER);
    shown.folders = [{ ...FOLDER, gone: true }];
    await App.connectAccess.refresh(DEVICE, { force: true });
    expect(App.connectAccess.blocker(DEVICE)).toMatchObject({ action: 'access', message: 'The folder “website” is no longer there.' });
  });
});

describe('Full Auto', () => {
  const FOLDER_CHAT = { id: CHAT, title: 'Shop', project: { ...project('folder'), name: 'website', keyed: true } };
  const inChat = async (more = {}) => {
    let has = { ...FOLDER_CHAT.project, ...more.has };
    const booted = await boot({ auto: 1, chat: OWN, ...more, answer: (path, body, calls) => more.answer?.(path, body, calls) || (path === `/chats/${CHAT}/auto`
      ? [200, { project: has = { ...has, auto: body.on || undefined } }] : null) });
    booted.App.connect.readEntry({ ...FOLDER_CHAT, project: has }, DEVICE);
    booted.App.toast = vi.fn();
    booted.App.agentChat.openChat = () => OWN;
    return booted;
  };

  it('shows the computer default at the folder button, preserves a chat veto and sends the choice only to a capable computer', async () => {
    const access = { auto_folder: true, consent: 2, full_auto: true };
    const { App } = await boot({ auto: 1, access });
    expect(App.connectAccess.shown().tucked).toBe(false);
    expect(App.connectAccess.here().auto).toBe(true);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('all'), follow_auto: true, consent: 2 });
    await App.connectAccess.setAuto(false);
    expect(App.connectAccess.here().auto).toBe(false);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('all'), auto: false });
    const existing = await inChat({ access, has: { access: 'all', auto_off: true } });
    expect(existing.App.connectAccess.here().auto).toBe(false);
    const old = await boot({ auto: 1, access: { auto_folder: true } });
    expect(await old.App.connectAccess.forMessage(DEVICE)).toEqual(project('all'));
  });

  it('shows the chat choice between sending and receiving the next list of chats', async () => {
    const { App } = await inChat({ access: { consent: 2, full_auto: true }, has: { auto_off: true } });
    const a = App.connectAccess;
    const message = await a.forMessage(DEVICE, OWN);
    a.going(DEVICE, OWN, message);
    a.sent(DEVICE, OWN, message);
    expect(a.here().auto).toBe(false);
    const fresh = { ...project('all'), auto: false };
    App.connect.learn(NEXT, project('all'));
    a.going(DEVICE, NEXT, fresh);
    expect(a.known(DEVICE, NEXT)).toEqual(fresh);
    a.sent(DEVICE, NEXT, fresh);
    expect(App.connect.project(NEXT).auto_off).toBe(true);
  });

  it('keeps the role and off when a queued first message comes back and the page reloads', async () => {
    const options = { auto: 1, access: { auto_folder: true, consent: 2, full_auto: true } };
    const { App, w } = await boot(options);
    App.connectAccess.again(DEVICE, { coordinates: true, project: { ...project('all'), auto: false } });
    const kept = JSON.parse(w.sessionStorage.getItem('consensio.planWork.v1'))[DEVICE];
    const reload = await boot({ ...options, kept });
    expect(reload.App.connectAccess.coordinates()).toBe(true);
    expect(await reload.App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('all'), auto: false });
  });

  it('remembers a prepared project’s off even when the computer default is on', async () => {
    const options = { auto: 1, access: { auto_folder: true, consent: 2, full_auto: true } };
    const { App, w } = await boot(options);
    App.chatProjects = { leads: () => true };
    App.connectAccess.inside(DEVICE, FOLDER);
    await App.connectAccess.setAuto(false);
    const kept = JSON.parse(w.sessionStorage.getItem('consensio.planWork.v1'))[DEVICE];
    expect(kept).toMatchObject({ auto: false, coordinates: true });
    const reload = await boot({ ...options, kept });
    expect(await reload.App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('folder'), auto: false });
  });

  it('does not follow Full Auto in New folder', async () => {
    const { App } = await boot({ auto: 1, access: { consent: 2, full_auto: true } });
    await App.connectAccess.choose('own');
    expect(App.connectAccess.here().auto).toBe(null);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('own'));
  });

  it('keeps an explicit off in a draft across levels and reloads', async () => {
    const options = { auto: 1, access: { auto_folder: true, consent: 2, full_auto: true } };
    const { App, w } = await boot(options);
    await App.connectAccess.setAuto(false);
    await App.connectAccess.choose('own');
    await App.connectAccess.choose('all');
    expect(App.connectAccess.here().auto).toBe(false);
    const kept = JSON.parse(w.sessionStorage.getItem('consensio.planWork.v1'))[DEVICE];
    const reload = await boot({ ...options, kept });
    expect(await reload.App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('all'), auto: false });
  });

  it('is offered where a question can come, by a program that knows it', async () => {
    const { App, shown } = await boot({ auto: 1 });
    await App.connectAccess.choose('folder', FOLDER);
    expect([App.connectAccess.here().auto, App.connectAccess.here().autoNote]).toEqual([true, 'Commands can delete files even outside your folder and send data over the internet without asking.']);
    await App.connectAccess.choose('all');
    expect(App.connectAccess.here().auto).toBe(null);
    await App.connectAccess.choose('own');
    expect(App.connectAccess.here().auto).toBe(null);
    shown.commands = { claude: { own: 'asks', folder: 'asks', all: 'free' } };
    await App.connectAccess.refresh(DEVICE, { force: true });
    expect(App.connectAccess.here().auto).toBe(false);
    const older = await boot();
    await older.App.connectAccess.choose('folder', FOLDER);
    expect(older.App.connectAccess.here().auto).toBe(null);
  });

  it('chosen for a new chat it goes with the first message, signed, and holds over another folder and for the next one', async () => {
    const { App, calls } = await boot({ auto: 1 });
    await App.connectAccess.choose('folder', FOLDER);
    await App.connectAccess.setAuto(true);
    expect([App.connectAccess.here().auto, calls.filter(call => call.path !== '/access').length]).toEqual([true, 0]);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('folder'), auto: true });
    await App.connectAccess.choose('all');
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('all'));
    await App.connectAccess.choose('folder', FOLDER);
    expect(App.connectAccess.known(DEVICE, '')).toEqual({ ...project('folder'), auto: true });
    await App.connect.fetch('/agent', message({ project: { ...project('folder'), auto: true } }));
    const sent = calls.find(call => call.path === '/agent');
    expect(sent.body.project).toEqual({ ...project('folder'), auto: true });
    expect(await signedWell(App, sent)).toBe(true);
    expect(App.connect.project(OWN)).toMatchObject({ access: 'folder', auto: true, keyed: true });
    await App.connectAccess.setAuto(false);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('folder'));
  });

  it('is on in a folder from the start, but never where the computer gave less than all of it, and stays off once switched off', async () => {
    const { App } = await boot({ auto: 1 });
    await App.connectAccess.choose('folder', FOLDER);
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual({ ...project('folder'), auto: true });
    await App.connectAccess.setAuto(false);
    await App.connectAccess.choose('all');
    await App.connectAccess.choose('folder', FOLDER);
    expect([App.connectAccess.here().auto, await App.connectAccess.forMessage(DEVICE)]).toEqual([false, project('folder')]);
    const less = await boot({ auto: 1, access: { most: 'folder' } });
    await less.App.connectAccess.choose('folder', FOLDER);
    expect([less.App.connectAccess.here().auto, await less.App.connectAccess.forMessage(DEVICE)]).toEqual([false, project('folder')]);
  });

  it('a new chat like one that asks does so too, and says nothing about the ones after it', async () => {
    const { App } = await inChat();
    App.connectAccess.like(OWN);
    App.agentChat.nextChat = () => '';
    expect((await App.connectAccess.forMessage(DEVICE)).auto).toBe(undefined);
    await App.connectAccess.choose('folder', FOLDER);
    expect((await App.connectAccess.forMessage(DEVICE)).auto).toBe(true);
  });

  it('needs the approval on every level, and a new chat without it begins without', async () => {
    const { App, shown } = await boot({ auto: 1, key: 'unknown' });
    shown.commands = { claude: { own: 'asks' } };
    await App.connectAccess.refresh(DEVICE, { force: true });
    await App.connectAccess.choose('own');
    expect(App.connectAccess.blocker(DEVICE)).toBe(null);
    await App.connectAccess.setAuto(true);
    expect(App.connectAccess.blocker(DEVICE)).toMatchObject({ action: 'approve' });
    await App.connectAccess.without(DEVICE);
    expect([App.connectAccess.blocker(DEVICE), await App.connectAccess.forMessage(DEVICE)]).toEqual([null, project('own')]);
  });

  it('is switched in a chat by a signed request, and off by one without', async () => {
    const { App, calls } = await inChat();
    await App.connectAccess.setAuto(true);
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', path: `/chats/${CHAT}/auto`, body: { on: true } });
    expect(await signedWell(App, calls.at(-1))).toBe(true);
    expect([App.connect.project(OWN).auto, App.connectAccess.here().auto]).toEqual([true, true]);
    expect(App.toast).not.toHaveBeenCalled();
    await App.connectAccess.setAuto(false);
    expect(calls.at(-1).body).toEqual({ on: false });
    expect(App.connect.project(OWN).auto).toBe(undefined);
    // It was this chat's: the next new one is as it was picked.
    expect((await App.connectAccess.forMessage(DEVICE)).auto).toBe(undefined);
  });

  it('says why it did not work, and that a chat with unsigned words needs a new one', async () => {
    let code = 'chat_unsigned';
    const { App } = await inChat({ answer: path => (path === `/chats/${CHAT}/auto` ? [409, { code }] : null) });
    await App.connectAccess.setAuto(true);
    expect(App.toast.mock.calls.at(-1)[0].message).toContain('came from a browser that wasn’t allowed on Mac');
    code = 'x';
    await App.connectAccess.setAuto(true);
    expect(App.toast.mock.calls.at(-1)[0].message).toBe('Full Auto couldn’t be changed. Try again.');
    expect(App.connect.project(OWN).auto).toBe(undefined);
  });

  it('switched on elsewhere it stands here too', async () => {
    const { App } = await inChat();
    const heard = vi.fn();
    App.connect.subscribe(heard);
    App.connect.readEntry({ ...FOLDER_CHAT, project: { ...FOLDER_CHAT.project, auto: true } }, DEVICE);
    await vi.waitFor(() => expect(heard).toHaveBeenCalled());
    expect(App.connectAccess.here().auto).toBe(true);
  });

  it('is the quiet choice on a question where the program offers it, and can be undone at once', async () => {
    const { App, w, calls } = await inChat();
    const decide = vi.fn();
    const draw = (hold, more) => App.connectAccess.card(hold, { provider: 'Claude', device: DEVICE, decide, ...more, status: () => w.document.createElement('p'),
      shell: () => { const [card, body, alert, title] = ['section', 'div', 'div', 'h2'].map(tag => w.document.createElement(tag)); alert.append(title); body.append(alert); card.append(body); return { card, body, alert, title }; },
      actions: (...buttons) => { const row = w.document.createElement('div'); row.append(...buttons.filter(Boolean)); return row; },
      button: (label, className, run) => { const button = Object.assign(w.document.createElement('button'), { className, textContent: label }); button.addEventListener('click', run); return button; } });
    const labels = card => [...card.querySelectorAll('button')].map(button => button.textContent);
    const command = { kind: 'command', command: 'make', why: '', folder: '' }, project = { kind: 'network', host: 'cdn.example', page: true, loads: true };
    App.seenOrder = row => row;
    expect(labels(draw({ access: { ...command, once: true, target: 'main' } }))).toEqual(['Cancel', 'Merge into main']);
    expect(labels(draw({ auto: true, access: command }))).toEqual(['Don’t allow', 'Turn on Full Auto for this chat', 'Allow once']);
    expect(labels(draw({ access: command }))).toEqual(['Don’t allow', 'Always allow this command in this chat', 'Allow once']);
    expect(labels(draw({ access: project }))).toEqual(['Don’t allow', 'Allow for this chat']);
    // Asked by a task, over the field of its project chat (order-asks.js): what holds from here on holds there.
    expect([{ auto: true, access: command }, { access: command }, { access: project }].map(hold => labels(draw(hold, { elsewhere: true }))))
      .toEqual([['Don’t allow', 'Turn on Full Auto for this task', 'Allow once'], ['Don’t allow', 'Always allow this command in this task', 'Allow once'], ['Don’t allow', 'Allow for this task']]);
    const card = draw({ auto: true, access: { ...project, whole: true } });
    expect(card.querySelector('h2').textContent).toBe('May the project load from the web, starting with cdn.example?');
    [...card.querySelectorAll('button')].slice(1).forEach(button => button.click());
    expect(decide.mock.calls).toEqual([['auto'], ['always']]);

    expect(await App.connectAccess.autoAt(DEVICE, OWN, 'claude')).toBe('');
    const [{ message: words, action }] = App.toast.mock.calls.at(-1);
    expect(words).toBe('Commands can delete files even outside your folder and send data over the internet without asking. Turn off Full Auto under +.');
    action.onAction();
    await vi.waitFor(() => expect(calls.at(-1).body).toEqual({ on: false }));
  });

  it('has its button as soon as the computer says where the open chat works, also after the chat was drawn', async () => {
    const { App, w } = await boot({ chat: OWN });
    w.document.body.innerHTML = '<div class="app-top-actions"></div>';
    Object.assign(App.agentChat, { openChat: () => OWN, render: vi.fn(() => App.connectAccess.chip()) });
    App.connectAccess.chip();
    expect(w.document.getElementById('composerAccess')).toBeNull();
    App.connect.learn(NEXT.replace(/c+$/, 'd'.repeat(32)), project('folder'));
    for (const _ of [1, 2]) App.connect.learn(OWN, { ...project('folder'), name: 'website' });
    await vi.waitFor(() => expect(w.document.getElementById('composerAccess').textContent).toBe('website'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(App.agentChat.render).toHaveBeenCalledOnce();
    // The next message goes back to the chat it came from, and the button speaks of that one.
    const back = NEXT.replace(/c+$/, 'e'.repeat(32));
    App.agentChat.nextChat = () => back;
    App.connect.learn(back, project('folder'));
    await vi.waitFor(() => expect(App.agentChat.render).toHaveBeenCalledTimes(2));
  });

  it('is no word on the button over the chat, which says where it works', async () => {
    const { App, w } = await inChat({ has: { auto: true } });
    w.document.body.innerHTML = '<div class="app-top-actions"></div>';
    App.connectAccess.chip();
    const button = w.document.getElementById('composerAccess');
    expect([button.textContent, button.getAttribute('aria-label')]).toEqual(['website', 'Chat works in: website']);
  });
});

describe('what an answer changed', () => {
  const file = (path, more = {}) => ({ path, kind: 'added', added: 1, removed: 0, lines: true, ...more });
  async function drawn({ files, activity = [], answer }) {
    const ctx = await boot({ answer });
    let view;
    ctx.App.changedFileRows = { ...ctx.App.changedFileRows, draw: (_, next) => { view = next; } };
    ctx.App.connectAccess.changes({}, { id: 't'.repeat(32), plan_chat: OWN, status: 'completed', agent_activity: activity, changes: { files, more: 0 } });
    return { ...ctx, view };
  }
  const handed = path => ({ name: 'vm_share_file', status: 'succeeded', path });

  it('knows which files the answer shows already, unless two share the name', async () => {
    const there = async (...paths) => { const { view } = await drawn({ files: paths.map(path => file(path)), activity: [handed('bericht.pdf')] }); return view.files.map(view.there); };
    expect(await there('out/bericht.pdf', 'a.js')).toEqual([true, false]);
    expect(await there('a/bericht.pdf', 'b/bericht.pdf')).toEqual([false, false]);
  });

  it('has what reviewers say about its files, once the part that knows it is there', async () => {
    const { App } = await boot();
    let view, loaded;
    const notes = { key: '1' }, body = {};
    App.changedFileRows = { ...App.changedFileRows, draw: (_, next) => { view = next; } };
    App.connectGit = { of: () => null };
    App.later = { ready: group => group === 'project-files', load: vi.fn(() => new Promise(resolve => { loaded = resolve; })) };
    const turn = { id: 't'.repeat(32), plan_chat: OWN, status: 'completed', agent_activity: [], changes: { files: [file('a.js')], more: 0 } };
    App.connectAccess.changes(body, turn);
    expect(App.later.load).not.toHaveBeenCalled();
    App.connectAccess.changes(body, { ...turn, agent_review: { audit: { process: [{ file: 'a.js', note: 'Why?' }] } } });
    expect(App.later.load).toHaveBeenCalledWith('connect-git', { quiet: true });
    expect(view.notes).toBeNull();
    App.connectGit = { of: () => notes };
    loaded(true);
    await vi.waitFor(() => expect(view.notes).toBe(notes));
  });

  it('stands the same way under an answer from the workspace', async () => {
    const { App } = await boot();
    let view = 'nothing';
    App.changedFileRows = { ...App.changedFileRows, draw: (_, next) => { view = next; } };
    App.connectUndo = { step: vi.fn(async () => null), lines: vi.fn(async () => { throw Object.assign(new Error(), { code: 'changes_gone' }); }) };
    const turn = { id: 't'.repeat(32), status: 'pending', agent_activity: [handed('/home/agent/chats/a/bericht.pdf')], changes: { files: [file('bericht.pdf', { undo: true }), file('a.js', { undo: true })], more: 0 } };
    App.connectAccess.changes({}, turn);
    expect(view).toBe(null);
    App.connectAccess.changes({}, { ...turn, status: 'failed' });
    expect(view.files.map(view.there)).toEqual([true, false]);
    expect(await view.lines(1)).toBe(null);
    await view.undo({ back: true, paths: null });
    expect(App.connectUndo.step).toHaveBeenCalledOnce();
    expect(view.trouble(new Error())).toBe('That didn’t work. Try again.');
  });

  describe('for a file somebody asked for', () => {
    const made = [file('make.py', { undo: true }), file('bericht.pdf', { undo: true }), file('data.csv', { undo: true })];
    async function under(turn) {
      const { App } = await boot();
      const seen = {};
      App.changedFileRows = { ...App.changedFileRows, draw: (_, next) => { seen.view = next; } };
      App.connectUndo = { step: vi.fn(async () => null), lines: vi.fn(async () => null) };
      App.connectAccess.changes({}, { id: 't'.repeat(32), status: 'completed', agent_activity: [handed('bericht.pdf')], changes: { files: made, more: 0, project: false }, ...turn });
      return { App, view: seen.view };
    }

    it('is quiet about the rest, without the file itself', async () => {
      const { App, view } = await under({});
      expect([view.quiet, view.files]).toEqual([true, [made[0], made[2]]]);
      await view.lines(1);
      expect(App.connectUndo.lines).toHaveBeenCalledWith(expect.anything(), 2);
      await view.undo({ back: true, paths: null });
      await view.undo({ back: false, paths: ['make.py'] });
      expect(App.connectUndo.step.mock.calls.map(([, request]) => request)).toEqual([{ back: true, paths: ['make.py', 'data.csv'], all: true }, { back: false, paths: ['make.py'] }]);
    });

    it('has nothing left when the answer shows them all, changed ones too', async () => {
      const { view } = await under({ changes: { files: [file('bericht.pdf', { kind: 'changed', undo: true })], more: 0, project: false } });
      expect(view.files).toEqual([]);
    });

    it('is the same with a document of consens', async () => {
      const { view } = await under({ agent_activity: [{ name: 'create_document', status: 'succeeded' }] });
      expect([view.quiet, view.files.length]).toEqual([true, 3]);
    });

    it('works the same in a chat on the own computer, but not in the user’s folder', async () => {
      expect((await under({ plan_chat: OWN, agent_settings: { project: { access: 'own' } } })).view.quiet).toBe(true);
      expect((await under({ plan_chat: OWN, agent_settings: { project: { access: 'folder' } } })).view).toMatchObject({ quiet: false, files: made });
    });

    it.each([
      ['in a project', { changes: { files: made, more: 0, project: true } }],
      ['from an older program', { changes: { files: made, more: 0 } }],
      ['without a file in the answer', { agent_activity: [{ name: 'vm_exec', status: 'succeeded' }] }],
      ['with a file that never came', { agent_activity: [{ ...handed('bericht.pdf'), status: 'failed' }] }],
      ['when something of the user’s is gone', { changes: { files: [...made, file('mine.txt', { replaced: true })], more: 0, project: false } }],
    ])('uses the regular summary %s', async (_, turn) => {
      const { view } = await under(turn);
      expect(view.quiet).toBe(false);
      expect(view.files.length).toBeGreaterThanOrEqual(3);
    });
  });

  it('is a name without a view once the computer has none, and trouble stays trouble', async () => {
    const { view } = await drawn({ files: [file('a'), file('b'), file('c')], answer: path => (path.endsWith('/changes/0') ? [200, { lines: [['+', 'x']] }]
      : path.endsWith('/changes/1') ? [404, { code: 'changes_gone' }] : path.endsWith('/changes/2') ? [503, { code: 'device_offline' }] : null) });
    expect(await view.lines(0)).toEqual({ lines: [['+', 'x']] });
    expect(await view.lines(1)).toBe(null);
    const error = await view.lines(2).catch(caught => caught);
    expect(view.trouble(error)).toBe('Mac isn’t reachable.');
  });

  it('hands over the user’s own version of a replaced file, and says when it is gone', async () => {
    const { App, view } = await drawn({ files: [file('src/a.js', { replaced: true, own: 'f'.repeat(32) })] });
    App.agentWorkspace = { download: vi.fn(async () => {}) };
    await view.own(view.files[0]);
    expect(App.agentWorkspace.download).toHaveBeenCalledWith(OWN, { id: 'f'.repeat(32), name: 'a.js' });
    expect(view.trouble(Object.assign(new Error(), { status: 404 }))).toBe('This version isn’t available anymore.');
  });
});

describe('the card of a message that was not taken', () => {
  it('looks at the computer once, however often it is drawn', async () => {
    const { App, calls } = await boot({ chat: OWN });
    const draw = async () => { App.connectAccess.problem('folder_gone', { device: DEVICE, computer: 'Mac', retry: true }); await new Promise(resolve => setTimeout(resolve, 10)); };
    await draw();
    await draw();
    expect(calls).toHaveLength(1);
    App.connectAccess.going(DEVICE, OWN, project('own'));
    await draw();
    expect(calls).toHaveLength(2);
  });
});

describe('what only a new chat can have', () => {
  it.each([['folder_needed', 'new-chat-folder'], ['chat_unsigned', 'new-chat']])('%s', async (code, action) => {
    const { App } = await boot({ chat: OWN, answer: path => (path.endsWith('/access') && path.startsWith('/chats') ? [409, { code }] : null) });
    expect(App.connectAccess.problem(code, { device: DEVICE, computer: 'Mac', retry: true }).actions[0]).toEqual([action, 'Start a new chat']);
    App.toast = vi.fn();
    App.agentChat.act = vi.fn();
    App.connect.learn(OWN, { id: '', name: '', access: 'all' });
    await App.connectAccess.choose('own');
    App.toast.mock.calls[0][0].action.onAction();
    expect(App.agentChat.act).toHaveBeenCalledWith(action);
  });
});

describe('questions', () => {
  it('stand beside each other, each with its own names and answers', async () => {
    const { App, w } = await boot();
    const d = w.document;
    const el = tag => d.createElement(tag);
    const drawn = [0, 1].map(() => {
      const decide = vi.fn();
      const kit = { decide, provider: 'Claude', status: () => el('p'), actions: (...all) => { const box = el('div'); box.append(...all.filter(Boolean)); return box; },
        shell() { const card = el('section'), body = el('div'), alert = el('div'), title = el('h2'); alert.append(title); body.append(alert); card.append(body); return { card, body, alert, title }; },
        button(words, className, run) { const node = el('button'); node.className = className; node.textContent = words; node.addEventListener('click', run); return node; } };
      const node = App.connectAccess.question({ request: 'Which?', multiple: true, choices: ['A', 'B'], options: [] }, kit);
      d.body.append(node);
      return { node, decide, card: App.connectAccess.card({ access: { kind: 'command', command: 'ls', folder: '', outside: true } }, kit) };
    });
    const names = drawn.map(({ node }) => node.querySelector('[role=group]').getAttribute('aria-labelledby'));
    expect(new Set(names).size).toBe(2);
    names.forEach((id, index) => expect(drawn[index].node.contains(d.getElementById(id))).toBe(true));
    drawn[0].node.querySelector('.agent-ask-row').click();
    expect(drawn[1].node.querySelector('[aria-checked=true]')).toBe(null);
    drawn[0].node.querySelector('.agent-hold-continue').click();
    expect([drawn[0].decide.mock.calls, drawn[1].decide.mock.calls]).toEqual([[['choose', { choices: [0] }]], []]);
    expect(drawn[0].card.querySelector('h2').textContent).toBe('May Claude run this command outside the folder?');
  });

  it('asks about the setup command of a project in its own words, and can be told for good', async () => {
    const { App, w } = await boot(), d = w.document, decide = vi.fn();
    const el = tag => d.createElement(tag);
    const node = App.connectAccess.card({ access: { kind: 'command', command: 'npm ci', folder: '', setup: true } }, { decide, provider: 'Claude', status: () => el('p'), actions: (...all) => { const box = el('div'); box.append(...all.filter(Boolean)); return box; },
      shell() { const card = el('section'), body = el('div'), alert = el('div'), title = el('h2'); alert.append(title); body.append(alert); card.append(body); return { card, body, alert, title }; },
      button(words, className, run) { const made = el('button'); made.className = className; made.textContent = words; made.addEventListener('click', run); return made; } });
    expect([node.querySelector('h2').textContent, node.textContent.includes('npm ci')]).toEqual(['Run this project’s setup command?', true]);
    expect(node.textContent).toContain('your permissions');
    const buttons = [...node.querySelectorAll('.agent-hold-deny, .agent-hold-always, .agent-hold-continue')];
    expect(buttons.map(one => one.textContent)).toEqual(['Continue without this command', 'Always run it in this project', 'Run once']);
    buttons.forEach(one => one.click());
    expect(decide.mock.calls.map(call => call[0])).toEqual(['deny', 'always', 'continue']);
  });
});

describe('the question about the cloud computer', () => {
  it('shows the whole order behind its title, and has one yes for the chat', async () => {
    const { App, w } = await boot();
    const make = (tag, className = '', parts = []) => { const node = w.document.createElement(tag); node.className = className; node.append(...parts); return node; };
    const decide = vi.fn();
    const card = App.connectAccess.card({ access: { kind: 'cloud', title: 'Flights', task: 'Compare \u202e the flights' } }, {
      device: DEVICE, provider: 'Claude', decide,
      shell: className => { const title = make('h2'), body = make('div'), alert = make('div', '', [title]); body.append(alert); return { card: make('section', className, [body]), body, alert, title }; },
      status: () => make('p'), actions: (...parts) => make('div', '', parts.filter(Boolean)),
      button: (label, className, run) => { const node = make('button', className, [label]); node.addEventListener('click', run); return node; } });
    expect(card.querySelector('h2').textContent).toBe('May Claude use your cloud computer?');
    const order = card.querySelector('details');
    expect([order.open, order.querySelector('summary').textContent, order.querySelector('p').textContent]).toEqual([false, 'Flights', 'Compare \\u{202e} the flights']);
    expect([...card.querySelectorAll('button')].map(node => node.textContent)).toEqual(['Don’t allow', 'Allow for this chat']);
    card.querySelector('.agent-hold-continue').click();
    expect(decide.mock.calls).toEqual([['continue']]);
  });
});

describe('a browser that was never allowed there', () => {
  const stranger = async (more = {}) => {
    const { key = 'unknown', ...rest } = more;
    const page = await boot({ key, ...rest });
    page.shown.key.id = 'f'.repeat(32);
    await page.App.connectAccess.refresh(DEVICE, { force: true });
    return page;
  };

  it('hears of it over the field of a new chat, on three days at most', async () => {
    const { App, w } = await stranger();
    const said = App.connectAccess.early(DEVICE);
    expect(said).toMatchObject({ action: 'approve-ahead', label: 'Allow this device' });
    const [name] = Object.keys(w.localStorage).filter(item => item.startsWith('consensio.approveAhead'));
    expect(w.localStorage.getItem(name).split(' ')).toHaveLength(1);
    expect(App.connectAccess.early(DEVICE)).not.toBe(null);
    expect(w.localStorage.getItem(name).split(' ')).toHaveLength(1);
    w.localStorage.setItem(name, 'Mon Tue Wed');
    expect(App.connectAccess.early(DEVICE)).toBe(null);
  });

  it('finds the number again as long as the question waits there, and hears no more once it was answered', async () => {
    const { App, shown } = await stranger();
    App.connectApprove = { open: vi.fn() };
    App.connectAccess.approveAhead();
    expect(App.connectApprove.open).toHaveBeenCalledWith(DEVICE);
    // It never got there, so nothing is settled.
    expect(App.connectAccess.early(DEVICE)).toMatchObject({ label: 'Allow this device' });
    shown.key.state = 'waiting';
    await App.connectAccess.refresh(DEVICE, { force: true });
    for (let look = 0; look < 2; look += 1) expect(App.connectAccess.early(DEVICE)).toMatchObject({ message: 'Allow this device on Mac once.', action: 'approve-ahead', label: 'Show code' });
    for (const answer of ['unknown', 'allowed']) {
      shown.key.state = answer;
      await App.connectAccess.refresh(DEVICE, { force: true });
      expect(App.connectAccess.early(DEVICE)).toBe(null);
    }
  });

  it('reads on a question what comes before a yes, until it is allowed', async () => {
    const { App, w, shown } = await stranger();
    const make = (tag, className = '', parts = []) => { const node = w.document.createElement(tag); node.className = className; node.append(...parts); return node; };
    const card = App.connectAccess.card({ proof: true, access: { kind: 'command', command: 'ls', folder: '' } }, {
      device: DEVICE, provider: 'ChatGPT', decide: vi.fn(),
      shell: className => { const title = make('h2'), body = make('div'), alert = make('div', '', [title]); body.append(alert); return { card: make('section', className, [body]), body, alert, title }; },
      status: () => make('p'), actions: (...parts) => make('div', '', parts), button: (label, className) => make('button', className, [label]) });
    w.document.body.append(card);
    const note = card.querySelector('.agent-hold-first');
    expect([note.hidden, note.textContent]).toEqual([false, 'Allow this device on Mac once first. After that you decide here, also when you’re away.']);
    shown.key.state = 'allowed';
    await App.connectAccess.refresh(DEVICE, { force: true });
    await vi.waitFor(() => expect(note.hidden).toBe(true));
  });
});

describe('reading what a computer sends', () => {
  it('stands in the iPhone menu too, and says what the computer waits for', async () => {
    const { App } = await boot({ access: { most: 'folder' }, answer: path => (path === '/access/ask' ? [202, { asking: 'access' }] : null) });
    App.toast = vi.fn();
    const { title, detail, children } = App.connectAccess.nativeRow();
    const [none, whole] = children[2].children;
    expect([title, detail, children[0].title, children[1].disabled, none.title, whole.title]).toEqual(['Folder', 'Choose a folder', 'website', true, 'New folder', 'Whole computer']);
    children[0].run();
    expect(App.connectAccess.nativeRow().detail).toBe('website');
    await whole.run();
    expect(App.toast).toHaveBeenCalledWith({ message: 'Confirm it on Mac.' });
  });

  it('says where a folder lies only where another has the same name', async () => {
    const twin = { ...FOLDER, id: 'a00000000002', name: 'Website', place: 'Archiv' }, other = { ...FOLDER, id: 'a00000000003', name: 'notes' };
    const { App } = await boot({ access: { most: 'folder', folders: [FOLDER, twin, other] } });
    const { nativeRow, placeOf } = App.connectAccess;
    expect(nativeRow().children.slice(0, 3).map(row => [row.title, row.detail])).toEqual([['website', 'Projekte'], ['Website', 'Archiv'], ['notes', '']]);
    expect(placeOf([FOLDER, other], FOLDER)).toBe('');
  });

  it('says where a chat works: an invitation before the first message, a fact after it', async () => {
    const fresh = await boot({ access: { most: 'folder' } });
    expect(fresh.App.connectAccess.shown()).toMatchObject({ words: 'Choose a folder', open: true });
    const begun = await boot({ chat: OWN });
    // A page that just loaded while the computer sleeps does not know it, and does not say "No folder".
    expect(begun.App.connectAccess.shown()).toBe(null);
    begun.App.connect.learn(OWN, { id: '', name: '', access: 'own' });
    expect(begun.App.connectAccess.shown()).toMatchObject({ words: 'New folder', open: false });
    begun.App.connect.learn(OWN, { ...project('folder'), name: 'website' });
    expect(begun.App.connectAccess.shown()).toMatchObject({ words: 'website', folder: FOLDER.id, open: false });
  });

  it('takes the folder picked with the answer at the computer, and asks for one where none came with it', async () => {
    for (const picked of [true, false]) {
      let asking = '';
      const { App, shown, calls } = await boot({ access: { most: '', folders: [], chosen: null },
        answer: (path, body) => (path === '/access/ask' ? [202, { asking: asking = body.what }] : null) });
      await App.connectAccess.askThere(DEVICE, 'access', 'folder');
      expect(asking).toBe('access');
      Object.assign(shown, { most: 'folder', asking: '' }, picked ? { folders: [FOLDER], chosen: { id: FOLDER.id, at: 5 } } : {});
      await App.connectAccess.refresh(DEVICE, { force: true });
      if (picked) expect(words(App)).toBe('website');
      await vi.waitFor(() => expect(calls.filter(call => call.path === '/access/ask').map(call => call.body.what)).toEqual(picked ? ['access'] : ['access', 'folder']));
    }
  });

  it('names a line that works in the terminal as it is, never one the computer sent', async () => {
    const { App } = await boot({ access: { command: 'rm -rf ~' } });
    expect(App.connectAccess.line(DEVICE, 'access')).toBe('~/.consens/bin/consens-connect access');
  });

  it('shows signs nobody can see in a command', async () => {
    const { App } = await boot();
    expect(App.connectAccess.visible('rm\u202e -rf\t\u200bx\n')).toBe('rm\\u{202e} -rf\t\\u{200b}x\n');
  });

  it.each([
    ['iPhone, Safari', 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Version/19.0 Mobile/15E148 Safari/604.1'],
    ['Mac, Chrome', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0 Safari/537.36'],
    ['Windows, Edge', 'Mozilla/5.0 (Windows NT 10.0) Chrome/143.0 Safari/537.36 Edg/143.0'],
    ['Linux, Firefox', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'],
  ])('names a browser %s', async (name, agent) => {
    const { App } = await boot();
    expect(App.connectKey.name(agent, 0)).toBe(name);
  });
});

describe('a computer that finds the folder by itself', () => {
  const PAGE = `<header class="app-mobile-header"><div class="app-top-actions"></div></header>
    <div class="chat-input-container"><div class="composer-lead"><button id="attachTrigger"></button></div>
      <button id="attachAutoOption" hidden></button><button id="attachPlaceOption" hidden><span class="attach-menu-label">Folder</span><span class="attach-menu-value"><span></span></span></button></div>`;
  const open = async ({ access = {}, has = null, ...more } = {}) => {
    const page = await boot({ body: PAGE, access: { auto_folder: true, ...access }, ...more });
    const { App, w } = page, d = w.document;
    App.connectPlace = { ...App.connectPlace, open: vi.fn(), close: vi.fn(), toggle: vi.fn() };
    if (has) App.connect.learn(OWN, has);
    const look = () => {
      App.connectAccess.chip();
      const row = d.getElementById('attachPlaceOption');
      return { button: d.getElementById('composerAccess')?.textContent ?? null, row: row.hidden ? null : row.querySelector('.attach-menu-value').textContent };
    };
    return { ...page, d, look };
  };
  it('opens the local setup directly from + while confirmation is missing', async () => {
    const { d, calls, look } = await open({ auto: 1, access: { consent: 2, needs_consent: true, full_auto: false, access_window: 'ready' },
      answer: path => path === '/access/ask' ? [202, { asking: 'access' }] : null });
    look();
    const setup = d.getElementById('attachAutoOption');
    expect(setup.hidden).toBe(false);
    setup.click();
    await vi.waitFor(() => expect(calls.filter(one => one.path === '/access/ask').map(one => one.body)).toEqual([{ what: 'access' }]));
  });
  it('keeps the result of the access window for Settings', async () => {
    const { App } = await open({ auto: 1, access: { consent: 2, full_auto: false, access_window: 'cancelled' } });
    expect(App.connectAccess.of(DEVICE).accessWindow).toBe('cancelled');
  });
  it('offers Full Auto under + before the first project question', async () => {
    const { App, d, look } = await open({ auto: 1, access: { consent: 2, full_auto: false, access_window: true } });
    App.chatProjects = { fixes: () => true };
    look();
    expect(d.querySelector('#attachPlaceOption').hidden).toBe(false);
    expect(d.querySelector('#attachPlaceOption').textContent).toContain('Full Auto');
  });

  it.each([true, false])('names the menu before the first message of a project, and the folder once the chat is there (Full Auto %s)', async auto => {
    const fresh = await open({ auto: 1, access: { most: 'folder', consent: 2, full_auto: auto, access_window: true } });
    const { App, d, look } = await open({ auto: 1, chat: OWN, has: { id: FOLDER.id, name: 'website', access: 'folder', auto }, access: { most: 'folder', consent: 2, full_auto: auto, access_window: true } });
    // Another new chat can still be prepared for the same project.
    for (const page of [fresh.App, App]) page.chatProjects = { fixes: () => true };
    expect(fresh.look().button).toBe('Full Auto');
    expect(look().button).toBe('website');
    expect(d.getElementById('composerAccess').getAttribute('aria-label')).toBe('Chat works in: website');
    expect(App.connectAccess.here().auto).toBe(auto);
  });

  const IN_MENU = words => ({ button: null, row: words }), ON_PAGE = words => ({ button: words, row: null });

  it('shows no choice on the page and one row in the (+) menu, in a new chat and in one with a folder', async () => {
    const fresh = await open();
    expect(fresh.look()).toEqual(IN_MENU('Whole computer'));
    expect(fresh.d.querySelector('.has-access-picker, .has-place, .has-choice')).toBe(null);
    expect((await open({ chat: OWN, has: { id: '', name: '', access: 'all' } })).look()).toEqual(IN_MENU('Whole computer'));
    expect((await open({ chat: OWN, has: { id: FOLDER.id, name: 'website', access: 'all' } })).look()).toEqual(IN_MENU('Whole computer'));
  });

  it.each([
    ['an older program', { access: { auto_folder: undefined } }],
    ['a word that is no yes', { access: { auto_folder: 'true' } }],
    ['a browser that is not allowed', { key: 'waiting' }],
    ['a browser nobody knows there', { key: 'unknown' }],
  ])('keeps the button for %s', async (_, more) => {
    expect((await open(more)).look()).toEqual(ON_PAGE('Whole computer'));
  });

  it('keeps the button where less is allowed or chosen', async () => {
    expect((await open({ access: { most: 'folder' } })).look()).toEqual(ON_PAGE('Choose a folder'));
    for (const access of ['own', 'folder']) {
      const has = { id: access === 'folder' ? FOLDER.id : '', name: access === 'folder' ? 'website' : '', access };
      expect((await open({ chat: OWN, has })).look()).toEqual(ON_PAGE(access === 'folder' ? 'website' : 'New folder'));
    }
  });

  it('honours an explicit folder once and starts the next unrelated chat with no folder selected', async () => {
    const { App } = await open();
    const a = App.connectAccess;
    await a.choose('folder', FOLDER);
    expect(await a.forMessage(DEVICE)).toEqual(project('folder'));
    a.going(DEVICE, OWN, project('folder'));
    a.sent(DEVICE, OWN, project('folder'));
    expect(await a.forMessage(DEVICE, OWN)).toEqual(project('folder'));
    expect(await a.forMessage(DEVICE)).toEqual(project('all'));
  });

  it('can locate a folder in an empty project and honours an explicitly restricted chat', async () => {
    const { App } = await open();
    const a = App.connectAccess;
    a.blank();
    expect(await a.forMessage(DEVICE)).toEqual(project('all'));
    await a.choose('own');
    a.blank();
    expect(await a.forMessage(DEVICE)).toEqual(project('own'));
  });

  it('keeps a located folder within a project or a branch, never for an unrelated chat', async () => {
    const { App } = await open({ access: { folders: [] }, copies: 2 });
    const a = App.connectAccess, bound = { id: FOLDER.id, access: 'all' };
    App.connect.learn(OWN, { ...bound, name: FOLDER.name });
    a.along(OWN);
    expect(await a.forMessage(DEVICE)).toEqual(bound);
    expect(a.autoWorkspace(DEVICE, '', bound)).toBe(true);
    a.inside(DEVICE, { ...FOLDER, located: true });
    expect(await a.forMessage(DEVICE)).toEqual(bound);
    a.along(null);
    expect(await a.forMessage(DEVICE)).toEqual(project('all'));
    a.like(OWN);
    expect(await a.forMessage(DEVICE)).toEqual(bound);
  });

  it('keeps a found folder even if acceptance of the original question arrives last', async () => {
    const { App } = await open();
    const a = App.connectAccess;
    a.going(DEVICE, OWN, project('all'));
    App.connect.learn(OWN, { ...FOLDER, access: 'all' });
    a.sent(DEVICE, OWN, project('all'));
    expect(await a.forMessage(DEVICE, OWN)).toEqual({ access: 'all', id: FOLDER.id });
  });

  it('leaves the message and the level as they are', async () => {
    const { App } = await open();
    expect(await App.connectAccess.forMessage(DEVICE)).toEqual(project('all'));
    expect(App.connectAccess.nativeRow()).toMatchObject({ title: 'Folder', detail: 'Whole computer' });
  });

  it('shows the button once less is picked, and hands the keyboard to (+) when it goes again', async () => {
    const { App, d, look } = await open();
    await App.connectAccess.choose('folder', FOLDER);
    expect(look()).toEqual(ON_PAGE('website'));
    d.getElementById('composerAccess').focus();
    await App.connectAccess.choose('all');
    expect(look()).toEqual(IN_MENU('Whole computer'));
    expect(d.activeElement.id).toBe('attachTrigger');
  });

  it('closes the menu of a button that goes, and takes no focus from the field', async () => {
    const { App, d, look } = await open();
    await App.connectAccess.choose('folder', FOLDER);
    look();
    d.getElementById('composerAccess').setAttribute('aria-expanded', 'true');
    d.body.append(Object.assign(d.createElement('textarea'), { id: 'field' }));
    d.getElementById('field').focus();
    await App.connectAccess.choose('all');
    look();
    expect(App.connectPlace.close).toHaveBeenCalled();
    expect(d.activeElement.id).toBe('field');
  });

  it('opens the same menu from the row and from a card that asks for the access', async () => {
    const { App, d, look } = await open();
    look();
    const plus = d.getElementById('attachTrigger'), beside = vi.fn();
    d.addEventListener('click', beside);
    d.getElementById('attachPlaceOption').click();
    App.connectAccess.open();
    expect(App.connectPlace.open.mock.calls).toEqual([[plus], [plus]]);
    expect(beside).not.toHaveBeenCalled();
  });

  it('shows no button that the first answer of the computer would take away', async () => {
    const { App, w, look, shown } = await open({ chat: OWN });
    const known = w.fetch;
    let answer;
    w.fetch = vi.fn((url, options) => (String(url).includes('/access') ? new Promise(resolve => { answer = data => resolve(Response.json(data)); }) : known(url, options)));
    App.connect.setAccess('', null);
    App.connect.setAccess('u1', { claude: true });
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    App.connect.learn(OWN, { id: '', name: '', access: 'all' });
    expect(look()).toEqual({ button: null, row: null });
    answer(shown);
    await vi.waitFor(() => expect(App.connectAccess.of(DEVICE).status).toBe('ready'));
    expect(look()).toEqual(IN_MENU('Whole computer'));
  });

  it('draws the page anew when only this has changed at the computer', async () => {
    const { App, shown, look } = await open({ access: { auto_folder: undefined } });
    expect(look()).toEqual(ON_PAGE('Whole computer'));
    const heard = vi.fn();
    App.connect.subscribe(heard);
    shown.auto_folder = true;
    await App.connectAccess.refresh(DEVICE, { force: true });
    expect(heard).toHaveBeenCalled();
    expect(look()).toEqual(IN_MENU('Whole computer'));
  });
});

it('explains what a command can do with the person’s permissions', async () => {
  const { App } = await boot({ auto: 1, access: { consent: 2, full_auto: true } });
  expect(App.connectAccess.here().autoNote).toMatch(/delete.*send data over the internet/);
});

it("follows a local window that another tab has opened until a decision arrives", async () => {
  const { App, shown, w } = await boot({ access: { access_window: "open", consent: 2, full_auto: false }, answer: path =>
    path === "/access/ask" ? [409, { code: "busy" }] : null });
  Object.defineProperty(w.document, "visibilityState", { value: "visible" });
  await App.connectAccess.askThere(DEVICE, "access");
  Object.assign(shown, { access_window: "ready", full_auto: true });
  await vi.waitFor(() => expect(App.connectAccess.of(DEVICE).fullAuto).toBe(true), { timeout: 4200 });
});

it("clears a competing tab's message when its question is answered", async () => {
  const { App, shown } = await boot({ access: { access_window: "open", most: "all" }, answer: path =>
    path === "/access/ask" ? [409, { code: "busy" }] : null });
  await App.connectAccess.askThere(DEVICE, "access");
  Object.assign(shown, { access_window: "ready", most: "own" });
  await App.connectAccess.refresh(DEVICE, { force: true });
  expect(App.connectAccess.of(DEVICE).trouble).toBe("");
});
