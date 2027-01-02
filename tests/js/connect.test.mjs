// App.connect (static/js/connect.js): the user's own plans. Most of all that a
// chat on the user's computer never reaches a consens route, that a consens
// chat's request stays untouched, and that nothing is chosen for the user.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

// What the server's own agent answers; the program answers the same (tests/connect/shapes.test.mjs).
const SHAPES = JSON.parse(readFileSync(new URL('../fixtures/connect_shapes.json', import.meta.url)));
const DEVICE = 'dev_1';
const CHAT = 'c'.repeat(32);
const RUN = 'r1';
const OWN = `pc_${DEVICE}_${CHAT}`;
const HOUR = 3600e3;
const iso = ms => new Date(ms).toISOString();
const model = (id, more = {}) => ({ id, label: id.toUpperCase(), efforts: ['low', 'high'], ...more });
const ready = (...models) => ({ state: 'ready', models: models.length ? models : [model('m1'), model('m2', { default: true })], usage: [] });
const computer = (more = {}) => ({ id: DEVICE, name: 'MacBook Pro', platform: 'macos', online: true, last_seen_at: iso(0),
  providers: { claude: ready(), chatgpt: ready() }, ...more });

const contexts = [];
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.window.close()); vi.restoreAllMocks(); });

const settle = w => new Promise(done => { w.setTimeout(done, 20); });
async function boot(devices = [computer()], { plans = { claude: true, chatgpt: true }, answer, list = {}, pick = null, chats = false } = {}) {
  const calls = [];
  const ctx = loadScripts(['static/js/connect-details.js', 'static/js/connect.js', ...(chats ? ['static/js/connect-chats.js'] : [])], {
    body: '<div id="bookmarksContainer"></div>',
    before(w) {
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.App = { withRequestDeadline: run => run(new AbortController().signal), agentChat: { pick: () => pick },
        readJson: response => response.json(), httpError: response => Object.assign(new Error('no'), { status: response.status }),
        bookmarkUi: { addListRows: vi.fn(rows => { w.bookmarksData = [...(w.bookmarksData || []), ...rows]; }) },
        chatList: { sync: vi.fn(), toTime: value => Date.parse(value) || 0 } };
      w.fetch = vi.fn(async (url, options = {}) => {
        calls.push({ url: String(url), method: options.method || 'GET', options });
        const given = answer?.(String(url), options);
        if (given) return given;
        return new Response(JSON.stringify(String(url) === '/agent/connect'
          ? { enabled: true, providers: Object.keys(plans), devices, ...list } : { status: 'success' }));
      });
    },
  });
  contexts.push(ctx);
  const { window: w } = ctx;
  w.App.connect.setAccess('u1', plans);
  if (w.App.connect.allowed().length) await vi.waitFor(() => expect(w.App.connect.status()).toBe('ready'));
  calls.length = 0;
  return { w, d: ctx.document, calls, connect: w.App.connect };
}

describe('the name of a chat', () => {
  it('is never one for consens to give, whether its plan or the person named it', async () => {
    const { connect } = await boot();
    const read = title_source => connect.readEntry({ id: CHAT, title: 'Heat pump', title_source }, DEVICE).title_source;
    expect(['generated', 'user', '', undefined, 'x'].map(read)).toEqual(['generated', 'user', 'user', 'user', 'user']);
  });
});

describe('where a request goes', () => {
  it.each(['consens_memory', 'consens_chats'])('says that an answer may use %s, to a computer that knows how and not from a chat that keeps nothing', async (field) => {
    const made = { ok: true, status: 200, headers: new Headers(), json: async () => ({ chat: { id: CHAT } }) };
    const sent = async (more, { recover_only = false, temporary = false } = {}) => {
      const { connect, calls } = await boot([computer(more)], { answer: url => (url.endsWith('/chats') ? made : null) });
      if (temporary) await connect.startChat(DEVICE, { temporary: true });
      await connect.fetch('/agent', { method: 'POST', body: JSON.stringify({ chat_id: OWN, question: 'Hi', recover_only, [field]: true }) });
      return JSON.parse(calls.at(-1).options.body)[field];
    };
    expect(await sent({ [field]: true })).toBe(true);
    expect(await sent({})).toBeUndefined();
    expect(await sent({ [field]: true }, { recover_only: true })).toBeUndefined();
    expect(await sent({ [field]: true }, { temporary: true })).toBeUndefined();
  });

  it('says that the cloud computer may be used: named in the message, or by the yes of this chat', async () => {
    const sent = async (more, project, given = {}) => {
      const { connect, calls } = await boot([computer(more)]);
      connect.learn(OWN, { id: '', name: '', access: 'own', ...project });
      await connect.fetch('/agent', { method: 'POST', body: JSON.stringify({ chat_id: OWN, question: 'Hi', ...given }) });
      return JSON.parse(calls.at(-1).options.body).consens_cloud;
    };
    const able = { consens_cloud: true };
    expect(await sent(able, {})).toBeUndefined();
    expect(await sent(able, { cloud: true })).toBe(true);
    expect(await sent(able, { auto: true })).toBe(true);
    // Full auto was switched off with this message.
    expect(await sent(able, { auto: true }, { project: { id: '', access: 'own' } })).toBeUndefined();
    expect(await sent(able, { cloud: true }, { consens_cloud: 'named' })).toBe('named');
    expect(await sent({}, { cloud: true, auto: true })).toBeUndefined();
    expect(await sent(able, { cloud: true }, { recover_only: true, consens_cloud: 'named' })).toBeUndefined();
    expect(await sent(able, { cloud: true }, { models: [{ model_id: 'plan:claude:m1' }] })).toBeUndefined();
  });

  it('takes the yes on the card to consens as well, and remembers it for the chat', async () => {
    const { w, connect, calls } = await boot([computer({ consens_cloud: true })]);
    w.App.connectKey = { sum: async () => '', sent: async ({ body }, go) => go(JSON.stringify(body)) };
    const answer = body => connect.fetch(`/agent/chats/${OWN}/requests/${RUN}/hold`, { method: 'POST', body: JSON.stringify({ id: 'h1', ...body }) });
    await answer({ action: 'deny' });
    expect(connect.project(OWN)?.cloud).toBeUndefined();
    await answer({ action: 'continue', consens_cloud: true });
    expect(JSON.parse(calls.at(-1).options.body)).toMatchObject({ id: 'h1', action: 'continue', consens_cloud: true });
    expect(connect.project(OWN)).toMatchObject({ access: 'own', cloud: true });
  });

  it('reads the question whether it may be used, and why an order there ended', async () => {
    const { connect } = await boot();
    const read = access => connect.stream('/agent', { chat_id: OWN, question: 'Hi' }).frame('hold', { hold: { id: 'h1', kind: 'access', proof: true, access } }).hold;
    expect(read({ kind: 'cloud', title: 'Flights', task: 'Compare them' })).toMatchObject({ plan: true, proof: true, access: { kind: 'cloud', title: 'Flights', task: 'Compare them' } });
    expect(read({ kind: 'cloud', title: '' })).toBe(null);
    const card = (code, cloud) => connect.card({ code, plan: 'consens', cloud }, { retry: false })?.title;
    expect([card('cloud_busy', true), card('provider_error', true), card('provider_error', false), card('allowance_reached', true)])
      .toEqual(['Your cloud computer is busy with something else', 'The cloud computer couldn’t finish this', 'This model couldn’t finish its answer', 'Today’s allowance is used up']);
  });

  it('starts a new chat with the one made while its message was written, but not a temporary one or one with a name of its own', async () => {
    const made = () => ({ ok: true, status: 201, headers: new Headers(), json: async () => ({ chat: { id: CHAT } }) });
    const { w, connect, calls } = await boot([computer({ warm: 1 })], { answer: url => (url.endsWith('/chats') ? made() : null) });
    w.App.connectWarm = { take: vi.fn(async () => `pc_${DEVICE}_${'9'.repeat(32)}`) };
    const started = async more => (await (await connect.startChat(DEVICE, { title: 'Hi', ...more })).json()).chat.id;
    expect(await started({})).toBe(`pc_${DEVICE}_${'9'.repeat(32)}`);
    expect(calls).toEqual([]);
    expect([await started({ temporary: true }), await started({ named: true })]).toEqual([OWN, OWN]);
    expect(w.App.connectWarm.take).toHaveBeenCalledTimes(1);
  });

  it('tells a computer that runs tasks at set times that this page can show one, never for a temporary chat', async () => {
    const made = { ok: true, status: 200, headers: new Headers(), json: async () => ({ chat: { id: CHAT } }) };
    const sent = async (more, temporary = false) => {
      const { connect, calls } = await boot([computer(more)], { answer: url => (url.endsWith('/chats') ? made : null) });
      if (temporary) await connect.startChat(DEVICE, { temporary: true });
      await connect.fetch('/agent', { method: 'POST', body: JSON.stringify({ chat_id: OWN, question: 'Hi' }) });
      return JSON.parse(calls.at(-1).options.body).schedules;
    };
    expect([await sent({ schedules: 2 }), await sent({ schedules: 1 }), await sent({}), await sent({ schedules: 2 }, true)]).toEqual([true, undefined, undefined, undefined]);
  });

  it.each([
    ['/bookmarks/abc', {}],
    ['/bookmarks/abc/conversation?limit=20', {}],
    ['/agent/chats/abc/live', {}],
    ['/chats/abc', { method: 'DELETE' }],
    ['/agent', { method: 'POST', body: JSON.stringify({ chat_id: CHAT, question: 'Hi' }) }],
    ['/agent/models', {}],
  ])('a consens chat is left alone: %s', async (url, options) => {
    const { connect, calls } = await boot();
    expect(connect.fetch(url, options)).toBe(null);
    expect(calls).toEqual([]);
  });

  it.each([
    ['GET', `/bookmarks/${OWN}/conversation?limit=20`, `/bookmarks/${CHAT}/conversation?limit=20`],
    ['PATCH', `/bookmarks/${OWN}/title`, `/bookmarks/${CHAT}/title`],
    ['PATCH', `/bookmarks/${OWN}/pin`, `/bookmarks/${CHAT}/pin`],
    ['DELETE', `/chats/${OWN}`, `/chats/${CHAT}`],
    ['GET', `/agent/chats/${OWN}/live?after=3`, `/agent/chats/${CHAT}/live?after=3`],
    ['POST', `/agent/chats/${OWN}/requests/${RUN}/stop`, `/agent/chats/${CHAT}/requests/${RUN}/stop`],
    ['POST', `/agent/chats/${OWN}/requests/${RUN}/notes`, `/agent/chats/${CHAT}/requests/${RUN}/notes`],
    ['GET', `/agent/chats/${OWN}/files/f1`, `/files/${CHAT}/f1`],
    ['PATCH', `/bookmarks/${OWN}/archive`, `/bookmarks/${CHAT}/archive`],
    ['POST', `/agent/chats/${OWN}/branch`, `/agent/chats/${CHAT}/branch`],
    ['GET', `/agent/chats/${OWN}/side`, `/agent/chats/${CHAT}/side`],
    ['POST', `/agent/chats/${OWN}/shorten`, `/agent/chats/${CHAT}/shorten`],
    ['POST', `/agent/chats/${OWN}/side`, `/agent/chats/${CHAT}/side`],
    ['DELETE', `/agent/chats/${OWN}/requests/${RUN}/notes/n1`, `/agent/chats/${CHAT}/requests/${RUN}/notes/n1`],
  ])('a plan chat goes to its computer: %s %s', async (method, url, there) => {
    const { connect, calls } = await boot();
    await connect.fetch(url, { method });
    expect(calls.map(call => [call.method, call.url])).toEqual([[method, `/connect/d/${DEVICE}${there}`]]);
  });

  // Everything else consens can do with a chat: whatever a caller asks for,
  // no request leaves with a plan chat's id in it.
  it.each([
    ['POST', `/bookmarks/${OWN}/title`], ['POST', `/bookmarks/${OWN}/share`],
    ['PUT', `/bookmarks/${OWN}`], ['DELETE', `/bookmarks/${OWN}`], ['PATCH', `/chats/${OWN}/project`], ['PATCH', `/chats/${OWN}/settings`],
    ['POST', `/agent/chats/${OWN}/watch`], ['POST', `/agent/chats/${OWN}/helpers`], ['POST', `/bookmarks/${encodeURIComponent(OWN)}/title`],
    ['GET', '/bookmarks/pc_broken'],
  ])('is answered here and never sent: %s %s', async (method, url) => {
    const { connect, calls } = await boot();
    expect((await connect.fetch(url, { method, body: '{}' })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('takes along of a branch and a side chat only what the computer needs', async () => {
    const { connect, calls } = await boot();
    await connect.fetch(`/agent/chats/${OWN}/branch`, { method: 'POST', body: JSON.stringify({ turn_id: 't1', bookmark_id: 'b1' }) });
    await connect.fetch(`/agent/chats/${OWN}/side`, { method: 'POST', body: JSON.stringify({ fresh: true, replaces: CHAT, extra: 1 }) });
    expect(calls.map(call => JSON.parse(call.options.body))).toEqual([{ turn_id: 't1' }, { fresh: true, replaces: CHAT }]);
  });

  it('knows which program has the newer ways, also while its computer is away, and forgets it with the account', async () => {
    const { w, connect } = await boot([computer({ chats: 1 }), computer({ id: 'dev_2' })]);
    expect([connect.knows(DEVICE), connect.knows(OWN), connect.knows('dev_2'), connect.knows('b1')]).toEqual([true, true, false, false]);
    w.fetch.mockImplementation(async () => new Response(JSON.stringify({ enabled: true, providers: ['claude'], devices: [computer({ online: false })] })));
    await connect.load({ force: true });
    expect(connect.knows(OWN)).toBe(true);
    connect.setAccess('u2', { claude: true });
    expect(connect.knows(OWN)).toBe(false);
  });

  it('reads what a search on the computer found as chats of this page', async () => {
    const { connect, calls } = await boot([computer({ chats: 1 })], { answer: url => url.endsWith('/bookmarks/search') && new Response(JSON.stringify({
      results: [{ chat_id: CHAT, turn_id: 't1', place: 'answer', before: 'Eat in ', match: 'Rome', after: '' }, { chat_id: CHAT, place: 'elsewhere', match: 'x' }],
      bookmarks: [{ id: CHAT, title: 'Trip', provider: 'claude' }], next_cursor: 'n' })) });
    const found = await connect.findIn(DEVICE, { query: 'rome' });
    expect(calls.map(call => [call.method, call.url])).toEqual([['POST', `/connect/d/${DEVICE}/bookmarks/search`]]);
    expect(found.results).toEqual([{ bookmark_id: OWN, chat_id: OWN, turn_id: 't1', place: 'answer', title: 'Trip', before: 'Eat in ', match: 'Rome', after: '' }]);
    expect([found.bookmarks[0].id, found.next_cursor]).toEqual([OWN, 'n']);
    // One the list does not have yet opens under its name.
    expect((await (await connect.fetch(`/bookmarks/${OWN}`)).json()).bookmark.title).toBe('Trip');
  });

  it.each([true, false])('keeps the side chat creation result (%s)', async created => {
    const { connect } = await boot([computer()], { answer: () => new Response(JSON.stringify({ chat_id: CHAT, created })) });
    const answer = await connect.fetch(`/agent/chats/${OWN}/side`, { method: 'POST', body: '{}' });
    expect(await answer.json()).toMatchObject({ chat_id: OWN, created });
  });

  it('reads the chat beside a chat, and keeps it out of this browser', async () => {
    const side = 'd'.repeat(32);
    const { connect } = await boot([computer()], { answer: url => url.endsWith('/side') && new Response(JSON.stringify({ side: { chat_id: side, replaces: CHAT, turns: [{ id: 't1', question: 'Why?' }] } })) });
    const { side: read } = await (await connect.fetch(`/agent/chats/${OWN}/side`)).json();
    expect(read).toMatchObject({ chat_id: `pc_${DEVICE}_${side}`, replaces: OWN, turns: [{ question: 'Why?', plan_chat: `pc_${DEVICE}_${side}` }] });
    connect.aside(OWN, read.chat_id);
    expect(connect.isTemporary(read.chat_id)).toBe(true);
  });

  it('the saved chat opens without a request', async () => {
    const { w, connect, calls } = await boot();
    w.bookmarksData = [{ id: OWN, title: 'Balcony', timestamp: iso(0) }];
    const { bookmark } = await (await connect.fetch(`/bookmarks/${OWN}`)).json();
    expect(bookmark).toMatchObject({ id: OWN, title: 'Balcony', execution_mode: 'agent' });
    expect(calls).toEqual([]);
  });

  it('takes only named fields of a message along', async () => {
    const { connect } = await boot();
    const sent = connect.stream('/agent', { question: 'Hi', chat_id: OWN, bookmark_id: OWN, model_id: 'plan:claude:m1', reasoning_effort: 'low',
      id_token: 'secret', google_selection: { a: 1 }, project_id: 'p', client_request_id: 'x' });
    expect(sent.url).toBe(`/connect/d/${DEVICE}/agent`);
    expect(sent.payload).toEqual({ question: 'Hi', chat_id: CHAT, bookmark_id: CHAT, model_id: 'plan:claude:m1', reasoning_effort: 'low', client_request_id: 'x' });
    expect(connect.stream('/agent', { question: 'Hi', chat_id: CHAT })).toBe(null);
  });

  it('sends a file as its bytes, its name in a header and not in the address', async () => {
    const { connect, calls } = await boot();
    await connect.fetch(`/agent/chats/${OWN}/files`, { method: 'POST', headers: { Authorization: 'Bearer token' },
      body: JSON.stringify({ name: 'Grundriß 1.txt', data: `data:text/plain;base64,${btoa('hello')}` }) });
    const [{ url, method, options }] = calls;
    expect(method).toBe('PUT');
    expect(url).toMatch(new RegExp(`^/connect/d/${DEVICE}/files/${CHAT}/[0-9a-f]{32}$`));
    expect(options.headers).toMatchObject({ Authorization: 'Bearer token', 'Content-Type': 'application/octet-stream', 'X-File-Name': 'Grundri%C3%9F%201.txt' });
    expect(Buffer.from(options.body).toString()).toBe('hello');
    expect(connect.FILE_LIMIT).toBe(5 * 1024 * 1024);
  });
});

describe('what comes back from a computer', () => {
  it('knows a run of a schedule and a schedule the AI prepared, and nothing else of either', async () => {
    const { connect } = await boot();
    const { frame } = connect.stream('/agent', { chat_id: OWN, model_id: 'plan:claude:m1' });
    const { turn } = frame('final', { chat_id: CHAT, turn: { id: 't1', consensus: 'Yes', agent_watch: { task: 'x' }, agent_schedule: { text: 'Look', when: { every: 'hourly' }, other: 1 }, agent_settings: { planned: { task: 'x' } } } });
    expect([turn.agent_watch, turn.agent_settings.watch_run, turn.agent_schedule]).toEqual([{ text: 'Look', when: { every: 'hourly' }, device: DEVICE }, { once: true, plan: true }, undefined]);
    const own = frame('final', { chat_id: CHAT, turn: { id: 't2', consensus: 'Yes', agent_settings: { fixing: { number: 7, tried: 1 } } } }).turn;
    expect(own.agent_settings.watch_run).toEqual({ once: true, plan: true, checks: true });
    expect(own.agent_settings).not.toHaveProperty('chosen');
    const chosen = { model_id: 'plan:claude:m2', reasoning_effort: 'high' };
    expect(frame('final', { chat_id: CHAT, turn: { id: 't3', consensus: 'Yes', agent_settings: { model_id: 'plan:claude:m1', planned: { task: 'x' }, chosen: { ...chosen, other: 1 } } } }).turn.agent_settings.chosen)
      .toEqual({ ...chosen, device_id: DEVICE });
  });

  it('knows a message that another chat of the computer wrote, under this page’s id for that chat', async () => {
    const { connect } = await boot();
    const { frame } = connect.stream('/agent', { chat_id: OWN, model_id: 'plan:claude:m1' });
    const other = 'e'.repeat(32), here = `pc_${DEVICE}_${other}`;
    const { turn } = frame('final', { chat_id: CHAT, turn: { id: 't1', consensus: 'Yes', agent_settings: { letters: ['a'], from_chats: [{ id: other, title: 'Release', more: 1 }, { id: '../x', title: 'No' }] },
      agent_activity: [{ kind: 'progress', id: 'm/note-1', text: 'Hi', from_agent: true, from_chat: { id: other, title: 'Release' } }, { kind: 'tool', id: 'm/tool', name: 'message_chat', status: 'succeeded', text: 'Hi', chat: { id: 'javascript:1', title: 'x' } }] } });
    expect(turn.agent_settings.watch_run).toEqual({ once: true, plan: true, chats: [{ id: here, title: 'Release' }] });
    expect(turn.agent_activity.map(({ from_chat: from, chat }) => [from, chat])).toEqual([[{ id: here, title: 'Release' }, undefined], [undefined, null]]);
    expect(frame('activity', { kind: 'progress', id: 'm/note-2', text: 'Hi', from_agent: true, from_chat: { id: other, title: 'Release' } }).from_chat).toEqual({ id: here, title: 'Release' });
    expect(frame('final', { chat_id: CHAT, turn: { id: 't2', consensus: 'Yes', agent_settings: { from_chats: 'x' } } }).turn.agent_settings).not.toHaveProperty('watch_run');
  });

  it('reads what a project chat gave to others, live and saved, under this page’s ids', async () => {
    const other = 'e'.repeat(32), id = `pc_${DEVICE}_${other}`, by = `pc_${DEVICE}_${CHAT}`;
    const asked = { ...SHAPES.turn, tasks: [{ id: other, title: 'Fix the header', by: CHAT, serves: ['t1'], begun: '2026-12-28T09:00:00Z', state: 'failed', code: 'limit_reached', more: 1 }, { id: '../x', title: 'No', by: CHAT }, { id: other, title: 'Nobody’s' }] };
    const { connect } = await boot(undefined, { answer: url => url.includes('/conversation') ? new Response(JSON.stringify({ turns: [asked] })) : null });
    const { turns: [saved] } = await (await connect.fetch(`/bookmarks/${OWN}/conversation?limit=20`)).json();
    const { turn } = connect.stream('/agent', { chat_id: OWN }).frame('final', { chat_id: CHAT, turn: asked });
    for (const one of [saved, turn]) expect(one.tasks).toEqual([{ id, title: 'Fix the header', task: { by, serves: ['t1'], begun: '2026-12-28T09:00:00Z', state: 'failed', code: 'limit_reached' } }]);
  });

  it('reads the pictures a task has shown, and of each only what draws it', async () => {
    const { connect } = await boot();
    const [one, two] = ['a', 'b'].map(digit => digit.repeat(32));
    const read = task => connect.readEntry({ id: CHAT, title: 'Fix the header', provider: 'claude', task: { by: 'e'.repeat(32), serves: ['t1'], begun: 'x', state: '', ...task } }, DEVICE).task;
    expect(read({ taken: true, pictures: [{ id: one, width: 800, height: 600, title: 'Header', path: '/Users/x/a.png' }, { id: two, width: 10, height: 10, title: 'Logo', svg: true }] }))
      .toMatchObject({ taken: true, pictures: [{ id: one, width: 800, height: 600, title: 'Header' }, { id: two, width: 10, height: 10, title: 'Logo', svg: true }] });
    expect(read({ pictures: [{ id: one, width: 800, height: 600, title: '', path: '/Users/x/a.png' }] }).pictures[0]).not.toHaveProperty('path');
    // What it told while it worked, with the pictures of it by their ids.
    expect(read({ updates: [{ id: 'u1', at: 'now', text: 'The cart stands.', pictures: [one, '../x'], path: '/Users/x' }, { id: 'u2', at: 'now' }, null] }).updates)
      .toEqual([{ id: 'u1', at: 'now', text: 'The cart stands.', pictures: [one] }]);
    expect(read({ updates: 'x' })).not.toHaveProperty('updates');
    for (const wrong of ['x', [{ id: '../x', width: 1, height: 1 }], [{ id: one, width: 'wide', height: 1 }], [null]]) expect(read({ taken: 1, pictures: wrong })).toEqual({ by: `pc_${DEVICE}_${'e'.repeat(32)}`, serves: ['t1'], begun: 'x', state: '', code: '' });
  });

  it('knows a project chat, the last orders in it and which one it is at', async () => {
    const { connect } = await boot();
    const read = more => connect.readEntry({ id: CHAT, title: 'Shop', provider: 'claude', ...more }, DEVICE);
    const orders = Array.from({ length: 25 }, (_, index) => ({ id: `o${index}`, text: `Order ${index}`, first: index === 24, more: 1 }));
    const entry = read({ coordinates: true, orders: [...orders, null, 'x'], order: 'o24' });
    expect([entry.coordinates, entry.orders.length, entry.orders[0], entry.orders.at(-1), entry.order]).toEqual([true, 20, { id: 'o5', text: 'Order 5' }, { id: 'o24', text: 'Order 24', first: true }, 'o24']);
    expect(Object.keys(read({ orders }))).not.toEqual(expect.arrayContaining(['orders']));
  });

  it('keeps what a plan chat has, under this page’s ids, and drops every consens control', async () => {
    const { connect } = await boot();
    const { frame } = connect.stream('/agent', { chat_id: OWN, model_id: 'plan:claude:m1' });
    const data = frame('final', { chat_id: CHAT, token_budget: { remaining: 0 }, watch: { id: 'w' }, bookmark_meta: { id: CHAT, title: 'T', provider: 'claude' },
      turn: { id: 't1', consensus: 'Yes', unread_notes: [{ id: 'n1', text: 'And the rent?' }], agent_helpers: [1], pull_request: {}, agent_settings: { model_id: 'plan:claude:m1', google: true } } });
    expect(data).toMatchObject({ chat_id: OWN, bookmark_meta: { id: OWN, title: 'T' }, turn: { id: 't1', consensus: 'Yes', unread_notes: [{ id: 'n1', text: 'And the rent?' }], agent_settings: { model_id: 'plan:claude:m1', device_id: DEVICE } } });
    expect(JSON.stringify(data)).not.toMatch(/token_budget|watch|helpers|pull_request|google/);
    expect(frame('settings', { theme: 'x' })).toBe(null);
  });

  it('keeps the identity of the user message that woke a helper in live and saved turns', async () => {
    const next = { ...SHAPES.turn, asked_by: 'user', asked_note_id: 'abcdef012345' };
    const { connect } = await boot(undefined, { answer: url => url.includes('/conversation')
      ? new Response(JSON.stringify({ turns: [next], running: next })) : null });
    const data = await (await connect.fetch(`/bookmarks/${OWN}/conversation?limit=20`)).json();
    const { turn } = connect.stream('/agent', { chat_id: OWN }).frame('final', { turn: next });
    for (const step of [turn, data.turns[0], data.running]) expect(step.asked_note_id).toBe(next.asked_note_id);
    for (const value of ['short', 'f'.repeat(33), [], {}, null]) {
      const wrong = connect.stream('/agent', { chat_id: OWN }).frame('final', { turn: { ...next, asked_note_id: value } });
      expect(wrong.turn).not.toHaveProperty('asked_note_id');
    }
  });

  // The list of fields drops what it does not know without a word, so it is
  // held against the agreed shapes: a name is either taken over or left out
  // here on purpose.
  it('takes over every field of a turn but those the page never shows', async () => {
    const { connect } = await boot();
    const { turn } = connect.stream('/agent', { chat_id: OWN }).frame('final', { turn: { ...SHAPES.turn, unread_notes: [], asked_by: 'user' } });
    expect([...Object.keys(SHAPES.turn), 'unread_notes', 'asked_by'].filter(name => !(name in turn)).sort())
      .toEqual(['agent_usage', 'assistant_response', 'consensus_model', 'deep_search', 'model_answers', 'position', 'schema_version', 'selected_models']);
  });

  it('keeps the identity of a closed question in a streamed frame', async () => {
    const { connect } = await boot();
    const frame = connect.stream('/agent', { chat_id: OWN }).frame;
    expect(frame('hold', { hold: null, id: 'aa0011223344', decision: 'deny' })).toEqual({ hold: null, id: 'aa0011223344' });
  });

  it.each(Object.keys(SHAPES.live))('takes over all of a running answer: %s', async name => {
    const shape = { ...SHAPES.live[name], more: true, done: true };
    const { connect } = await boot(undefined, { answer: url => (url.includes('/live') ? new Response(JSON.stringify(shape)) : null) });
    const data = await (await connect.fetch(`/agent/chats/${OWN}/live?request_id=r&after=0`)).json();
    expect(Object.keys(data).sort()).toEqual(Object.keys(shape).sort());
    expect(data).toMatchObject({ known: shape.known, more: true, done: true, last_seq: shape.last_seq });
    expect(data.events.map(event => event.seq)).toEqual(shape.events.map(event => event.seq));
  });

  it('takes from the list of changed files only what it knows, and each keeps its place', async () => {
    const own = 'f'.repeat(32);
    const files = [{ path: 'a.js', kind: 'changed', added: 1, removed: 2, lines: true, replaced: true, own }, 'x', { path: 'b.js', kind: 'evil', replaced: 1, own, other: true }, { path: 'c.js', kind: 'deleted', replaced: true, own: '../c' }, { path: 'd.js', unsure: true, undo: true, back: true }];
    const turn = { id: 't'.repeat(32).replaceAll('t', '1'), question: 'Q', consensus: 'A', status: 'completed', agent_settings: {}, changes: { files, more: 0 } };
    const { connect } = await boot(undefined, { answer: url => (url.includes('/conversation') ? new Response(JSON.stringify({ turns: [turn] }), { status: 200, headers: { 'Content-Type': 'application/json' } }) : null) });
    const { turns } = await (await connect.fetch(`/bookmarks/${OWN}/conversation`)).json();
    const plain = { added: 0, removed: 0, lines: false };
    expect(turns[0].changes.files).toEqual([{ path: 'a.js', kind: 'changed', added: 1, removed: 2, lines: true, replaced: true, own }, { path: '', kind: 'changed', ...plain },
      { path: 'b.js', kind: 'changed', ...plain, other: true }, { path: 'c.js', kind: 'deleted', ...plain, replaced: true }, { path: 'd.js', kind: 'changed', ...plain, unsure: true }]);
  });

  it('says which end of a chat its page is from', async () => {
    const answers = [{ order: 'newest' }, { order: '<b>' }, {}];
    const { connect } = await boot(undefined, { answer: url => (url.includes('/conversation')
      ? new Response(JSON.stringify({ status: 'success', chat_id: CHAT, turns: [], has_more: false, next_cursor: null, ...answers.shift() })) : null) });
    const orders = [];
    for (let i = 0; i < 3; i++) orders.push((await (await connect.fetch(`/bookmarks/${OWN}/conversation?order=newest&limit=20`)).json()).order);
    expect(orders).toEqual(['newest', undefined, undefined]);
  });

  it('says its own words for a refusal, never the computer’s', async () => {
    const { connect } = await boot(undefined, { answer: url => (url.includes('/conversation')
      ? new Response(JSON.stringify({ error: '<b>pwned</b>', code: 'device_offline' }), { status: 503 }) : null) });
    const data = await (await connect.fetch(`/bookmarks/${OWN}/conversation`)).json();
    expect(data.error).toBe('Your computer isn’t reachable.');
  });
});

describe('the pick', () => {
  const offline = more => computer({ online: false, ...more });

  it('stays the pick with its reason while the computer is away', async () => {
    const { connect } = await boot([offline(), computer({ id: 'dev_2', name: 'iMac' })]);
    const pick = connect.entry({ model_id: 'plan:claude:m1', device_id: DEVICE });
    expect(pick).toMatchObject({ device_id: DEVICE, label: 'M1', available: false, reason: 'offline', unavailable_reason: 'MacBook Pro isn’t reachable.' });
    expect(connect.sendBlocker({ model_id: 'plan:claude:m1', device_id: DEVICE })).toMatchObject({ field: 'MacBook Pro isn’t reachable.', action: 'choose-model' });
  });

  it('leaves the field its own words where the user can settle it, and says so below with the way', async () => {
    const pick = { model_id: 'plan:claude:m1', device_id: DEVICE };
    const old = (await boot([computer({ update_required: true })])).connect.sendBlocker(pick);
    expect(old).toEqual({ message: 'The consens app on MacBook Pro is out of date.', action: 'connect-update', label: 'Show how' });
    const out = (await boot([computer({ providers: { claude: { state: 'signed_out', models: [] } } })])).connect.sendBlocker(pick);
    expect(out).toEqual({ message: 'Claude is signed out on MacBook Pro.', action: 'connect:claude', label: 'Show how' });
  });

  it('starts the retry when switching into an offline chat, without deferring it on every render', async () => {
    const { w, connect } = await boot([offline()]);
    const timer = vi.spyOn(w, 'setTimeout');
    w.App.agentChat.pick = () => ({ model_id: 'plan:claude:m1', device_id: DEVICE });
    expect(connect.composer().away).toBe(true);
    connect.composer();
    expect(timer.mock.calls.map(call => call[1])).toEqual([2000]);
    const stop = vi.spyOn(w, 'clearTimeout');
    w.App.agentChat.pick = () => null;
    connect.composer();
    expect(stop).toHaveBeenCalledWith(timer.mock.results[0].value);
  });

  it('checks a short interruption promptly, backs off and stops when the computer returns', async () => {
    const device = offline();
    const pick = { model_id: 'plan:claude:m1', device_id: DEVICE };
    const { w, connect } = await boot([device], { pick });
    const timer = vi.spyOn(w, 'setTimeout');
    await connect.load({ force: true });
    expect(timer.mock.calls.at(-1)[1]).toBe(4000);
    for (const delay of [8000, 16000, 20000, 20000]) {
      await connect.load({ force: true });
      expect(timer.mock.calls.at(-1)[1]).toBe(delay);
    }
    device.online = true;
    timer.mockClear();
    w.dispatchEvent(new w.Event('online'));
    await vi.waitFor(() => expect(connect.entry(pick).available).toBe(true));
    expect(timer).not.toHaveBeenCalled();
    device.online = false;
    await connect.load({ force: true });
    expect(timer.mock.calls.at(-1)[1]).toBe(2000);
  });

  it('is named with its levels before the computers have loaded', async () => {
    const { w, connect } = await boot();
    connect.remember({ model_id: 'plan:claude:m1', device_id: DEVICE });
    w.fetch.mockImplementation(() => new Promise(() => {}));
    connect.setAccess('u1', null);
    connect.setAccess('u1', { claude: true });
    expect(connect.status()).toBe('loading');
    expect(connect.entry({ model_id: 'plan:claude:m1', device_id: DEVICE })).toMatchObject({ label: 'M1', reason: 'loading',
      reasoning_available: true, reasoning_efforts: ['default', 'low', 'high'] });
    expect(connect.owns(connect.entry('plan:claude:m1').id)).toBe(true);
  });

  it('does not move to another computer once its own is disconnected', async () => {
    const { connect } = await boot([computer({ id: 'dev_2' })]);
    expect(connect.entry({ model_id: 'plan:claude:m1', device_id: DEVICE })).toMatchObject({ available: false, reason: 'gone' });
  });

  it.each([
    ['signed_out', { state: 'signed_out', models: [model('m1')] }, 'connect:claude'],
    ['outdated', { state: 'error', detail: 'update_required', models: [model('m1')] }, 'connect:claude'],
    ['not_eligible', { state: 'error', detail: 'not_eligible', models: [model('m1')] }, 'choose-model'],
    ['limited', { state: 'limited', models: [model('m1')], usage: [{ window: 'five_hour', used: 1, resets_at: iso(Date.now() + HOUR) }] }, 'turn:chatgpt'],
  ])('is held back while it is %s', async (reason, claude, action) => {
    const { connect } = await boot([computer({ providers: { claude, chatgpt: ready() } })]);
    expect(connect.entry('plan:claude:m1').reason).toBe(reason);
    expect(connect.sendBlocker('plan:claude:m1').action).toBe(action);
  });

  it('says whose plan is empty until when, with the way on that is there', async () => {
    const HOURS = 3 * HOUR, soon = Date.now() + HOURS;
    const claude = { state: 'limited', models: [model('m1')], usage: [{ window: 'five_hour', used: 1, resets_at: iso(soon) }] };
    const both = await boot([computer({ providers: { claude, chatgpt: ready() } })]);
    const time = new Date(soon).toDateString() === new Date().toDateString() ? both.w.App.format.time(soon) : both.w.App.format.upcoming(soon);
    expect(both.connect.sendBlocker('plan:claude:m1')).toMatchObject({ limited: true, message: `Your Claude plan is used up until ${time}.`, label: 'Ask ChatGPT' });
    const alone = await boot([computer({ providers: { claude } })]);
    expect(alone.connect.sendBlocker('plan:claude:m1')).toMatchObject({ action: 'turn:consens', label: 'Ask a consens model' });
    // Nothing is offered that is empty as well.
    alone.w.App.tokenBudget = { view: () => ({ left: 0 }) };
    expect(alone.connect.sendBlocker('plan:claude:m1').action).toBe('choose-model');
  });

  it('keeps a new refusal without a reset time after an older full window', async () => {
    const claude = { state: 'limited', detail: 'limit_reached', models: [model('m1')],
      usage: [{ window: 'five_hour', used: 1, resets_at: iso(Date.now() - HOUR) }] };
    const { connect } = await boot([computer({ providers: { claude } })]);
    const device = connect.devices()[0];
    expect(connect.blocked(device, 'claude')).toEqual({ kind: 'limited', words: 'Used up for now.' });
    device.providers.claude.usage.push({ window: 'seven_day', left: 0.6, resetsAt: iso(Date.now() + HOUR) });
    expect(connect.leftOf(device, 'claude')).toBeNull();
  });

  it('is free again once the limit has been refilled', async () => {
    const { connect } = await boot([computer({ providers: { claude: { state: 'limited', models: [model('m1')],
      usage: [{ window: 'five_hour', used: 1, resets_at: iso(Date.now() - HOUR) }] } } })]);
    expect(connect.sendBlocker('plan:claude:m1')).toBe(null);
  });

  it('a consens model is none of its business', async () => {
    const { connect } = await boot();
    expect(connect.entry('gpt-5.6-sol')).toBe(null);
    expect(connect.sendBlocker({ model_id: 'gpt-5.6-sol' })).toBe(null);
  });

  it('names plan and computer for the model button', async () => {
    const { connect } = await boot(undefined, { pick: { model_id: 'plan:chatgpt:m1', device_id: DEVICE } });
    expect(connect.composer()).toMatchObject({ plan: 'chatgpt', away: false, words: 'ChatGPT plan on MacBook Pro' });
  });

  it('starts a plan with the model its provider puts first', async () => {
    const { connect } = await boot();
    expect(connect.firstReady(['claude']).model_id).toBe('plan:claude:m2');
  });
});

describe('a side of the model menu', () => {
  it('lists the models under the computer they run on', async () => {
    const { connect } = await boot();
    const side = connect.side('chatgpt');
    expect(side).toMatchObject({ title: 'Using ChatGPT plan', connect: null });
    expect(side.parts).toHaveLength(1);
    expect(side.parts[0]).toMatchObject({ tone: 'on', words: 'Runs on MacBook Pro' });
    expect(side.parts[0].models.map(item => item.label)).toEqual(['M1', 'M2']);
  });

  it('says the same of both plans, and in a word what is left of the picked one', async () => {
    const claude = { ...ready(), usage: [{ window: 'five_hour', used: 0.38, resets_at: iso(Date.now() + HOUR) }] };
    const { connect } = await boot([computer({ providers: { claude, chatgpt: ready() } })],
      { pick: { model_id: 'plan:claude:m1', device_id: DEVICE } });
    expect(['claude', 'chatgpt'].map(plan => connect.side(plan).title)).toEqual(['Using Claude plan', 'Using ChatGPT plan']);
    expect(connect.pickedLeft()).toBe('62% left');
    const none = await boot(undefined, { pick: { model_id: 'plan:chatgpt:m1', device_id: DEVICE } });
    expect(none.connect.pickedLeft()).toBe('');
  });

  it('offers to connect a plan no computer has', async () => {
    const { connect } = await boot([computer({ providers: { claude: ready(), chatgpt: { state: 'signed_out' } } })]);
    expect(connect.side('chatgpt')).toMatchObject({ parts: [], connect: { label: 'Connect ChatGPT' } });
  });

  it('shows the window that ends first', async () => {
    const claude = { ...ready(), usage: [{ window: 'five_hour', used: 0.38, resets_at: iso(Date.now() + HOUR) }, { window: 'seven_day', used: 0.61, resets_at: iso(Date.now() + 50 * HOUR) }] };
    const { connect } = await boot([computer({ providers: { claude } })]);
    expect(connect.leftOf(connect.devices()[0], 'claude').words).toBe('39% left');
  });
});

describe('the card of a message that stopped', () => {
  const card = (connect, code, more = {}) => connect.card({ code, plan: 'claude', device_name: 'MacBook Pro', ...more }, { device: DEVICE });

  it('offers other ways after a used-up limit, and no retry before it is free', async () => {
    const { connect } = await boot();
    const names = card(connect, 'limit_reached', { resets_at: iso(Date.now() + HOUR) }).actions.map(item => (Array.isArray(item) ? item[0] : item.href));
    expect(names).toEqual([`send-with:plan:chatgpt:m2#${DEVICE}`, 'ask-consens', 'https://claude.ai/settings/usage']);
    // Its title is no second "limit reached" beside the answer's own head, and OpenAI's page stands first for ChatGPT.
    expect(card(connect, 'limit_reached', { resets_at: iso(Date.now() + HOUR) })).toMatchObject({ title: 'Your Claude plan is used up', body: expect.stringMatching(/^It is free again /) });
    expect(card(connect, 'limit_reached', { plan: 'chatgpt', resets_at: iso(Date.now() + HOUR) }).actions[0].href).toMatch(/chatgpt\.com/);
    expect(card(connect, 'limit_reached', { resets_at: iso(Date.now() - 1) }).actions[0][0]).toBe('retry');
    // Without a time it can be the cap of the app or another account than the one meant.
    const shared = card(connect, 'limit_reached', { plan: 'chatgpt' });
    expect(shared).toMatchObject({ title: 'Your ChatGPT limit for consens is used up', body: expect.not.stringMatching(/free again|signed in/) });
    expect(shared.actions.some(({ href }) => /chatgpt\.com/.test(href))).toBe(true);
    const change = ['switch-account', 'Use another account'];
    expect(shared.actions).not.toContainEqual(change);
    for (const [installs, busy, offered] of [[2, false, false], [3, true, false], [3, false, true]]) {
      connect.devices()[0].installs = installs;
      connect.devices()[0].providers.chatgpt.busy = busy;
      const actions = card(connect, 'limit_reached', { plan: 'chatgpt' }).actions;
      expect(actions.some(action => action[0] === change[0])).toBe(offered);
    }
    connect.devices()[0].providers.chatgpt.account = 'c…o@g…l.com';
    expect(card(connect, 'limit_reached', { plan: 'chatgpt' }).body).toMatch(/^consens is signed in to ChatGPT as c…o@g…l\.com\. /);
  });

  it.each([['claude', 'Claude'], ['chatgpt', 'ChatGPT']])('offers retry or sign-in for %s even with a reset time attached', async (plan, name) => {
    const { connect } = await boot();
    const more = { plan, resets_at: iso(Date.now() + HOUR) };
    const busy = card(connect, 'provider_busy', more);
    const out = card(connect, 'signed_out', more);
    expect([busy.title, busy.actions[0][0]]).toEqual([`${name} is busy right now`, 'retry']);
    expect([out.title, out.actions[0][0]]).toEqual([`${name} is signed out`, `connect:${plan}`]);
  });

  it('says of models Claude has not confirmed yet that they are to be tried again, and where to look at it', async () => {
    const { connect } = await boot();
    const waits = card(connect, 'claude_models_unconfirmed');
    expect(waits.title).toBe('Claude hasn’t confirmed your models yet');
    expect(waits.actions.slice(0, 2).map(([name]) => name)).toEqual(['retry', 'connect:claude']);
    Object.assign(connect.devices()[0].providers.claude, { state: 'ready', models: [], detail: 'claude_models_unconfirmed' });
    expect(connect.sendBlocker(`plan:claude:m1#${DEVICE}`)).toMatchObject({ action: 'connect:claude', label: 'Show how', message: expect.not.stringMatching(/part of your plan/) });
  });

  it('lets an answer that had begun go on instead of asking a second time', async () => {
    const { connect } = await boot();
    const first = (code, more) => card(connect, code, { resumable: true, ...more }).actions[0][0];
    expect(['provider_error', 'device_offline', 'interrupted'].map(code => first(code))).toEqual(['continue', 'continue', 'continue']);
    expect(first('limit_reached', { resets_at: iso(Date.now() - 1) })).toBe('continue');
    expect(card(connect, 'provider_error').actions[0][0]).toBe('retry');
  });

  it('explains an uncertain result without offering to repeat the question', async () => {
    const { connect } = await boot();
    const view = card(connect, 'session_uncertain', { resumable: true });
    expect(view.title).toBe('Claude’s answer broke off');
    expect(view.body).toMatch(/Check what changed/);
    expect(view.actions.map(item => item[0])).toEqual(['continue', 'choose-model']);
    expect(card(connect, 'session_uncertain').actions.map(item => item[0])).toEqual(['choose-model']);
  });

  it('says that nothing was sent where somebody else may be signed in, and leaves the next step to the person', async () => {
    const { connect } = await boot();
    expect(card(connect, 'account_changed')).toMatchObject({ title: 'Claude may be logged in with another account now', body: expect.stringMatching(/nothing was sent/) });
    expect(card(connect, 'account_changed', { resumable: true }).actions.map(item => item[0])).toEqual(['continue', 'choose-model']);
  });

  it('never offers to retry a plan that may not be used', async () => {
    const { connect } = await boot();
    expect(card(connect, 'not_eligible').actions.map(item => item[0])).toEqual(['choose-model']);
  });

  it.each([['macos', 'your Mac'], ['windows', 'your PC'], ['linux', 'your computer']])('names a full disk on %s', async (platform, words) => {
    const { connect } = await boot([computer({ platform })]);
    expect(card(connect, 'disk_full').title).toBe(`There is no storage space left on ${words}`);
  });

  it('says of a planned run that did not begin why, with nothing to press', async () => {
    const { connect } = await boot([computer()]);
    expect(card(connect, 'task_changed')).toMatchObject({ title: 'The task was changed before this run could begin', actions: [] });
    expect(card(connect, 'clock_changed')).toMatchObject({ title: 'The clock was set back before this run could begin', actions: [] });
    expect(card(connect, 'too_late')).toMatchObject({ title: 'This run couldn’t begin in time', actions: [] });
  });

  it('has words of its own for a helper that ran at consens, and nothing to press', async () => {
    const { connect } = await boot(undefined, { list: { help: true } });
    for (const code of ['allowance_reached', 'not_allowed', 'model_unavailable', 'provider_busy', 'provider_error', 'too_large', 'interrupted', 'device_offline', 'disk_full']) {
      const found = connect.card({ code, plan: 'consens' }, { device: DEVICE });
      expect(found.title, code).not.toMatch(/plan|ChatGPT|Claude/);
      expect([found.actions, found.help]).toEqual([[], undefined]);
    }
    expect(connect.card({ code: 'limit_reached', plan: 'consens' })).toBe(null);
  });

  it('says so when a named model cannot help', async () => {
    const { connect } = await boot(undefined, { answer: url => url.startsWith('/connect/') && new Response(JSON.stringify({ code: 'helper_unavailable', error: 'x' }), { status: 422 }) });
    const response = await connect.fetch(`/agent/chats/${OWN}/live`);
    expect((await response.json()).error).toBe('A model you named with @ isn’t available right now');
    expect(card(connect, 'helper_unavailable').actions.map(item => item[0])).toEqual(['retry']);
  });

  it('links to the guide only when the server says it is there', async () => {
    const shut = await boot();
    expect(card(shut.connect, 'device_offline').help).toBe('');
    const open = await boot(undefined, { list: { help: true } });
    expect(card(open.connect, 'device_offline').help).toBe('/help/connect#device_offline');
  });
});

describe('the program to download', () => {
  it.each([
    ['https://downloads.example/consens.dmg', 'https://downloads.example/consens.dmg'],
    ['/static/connect/consens.dmg', '/static/connect/consens.dmg'],
    ['//elsewhere.example/x.dmg', ''], ['http://downloads.example/x.dmg', ''], ['javascript:alert(1)', ''], ['/\\elsewhere.example', ''], [7, ''],
  ])('%s', async (address, expected) => {
    const { connect } = await boot(undefined, { list: { apps: { mac: address } } });
    expect(connect.app('mac')).toBe(expected);
    expect(connect.app('windows')).toBe('');
  });
});

describe('an account without own plans', () => {
  it.each([[null], [{ claude: false, chatgpt: false }], ['claude']])('sees and loads nothing (%o)', async plans => {
    const { connect, d, calls } = await boot([], { plans });
    expect(d.body.classList.contains('viewer-has-plans')).toBe(false);
    expect([connect.rows(), connect.groups(), connect.entry('plan:claude:m1'), connect.composer()]).toEqual([[], [], null, null]);
    await connect.load({ force: true });
    expect(calls).toEqual([]);
  });
});

describe('the chats this browser remembers', () => {
  const KEY = 'consensio.planChats.v1';
  const id = index => `pc_${DEVICE}_${index.toString(16).padStart(32, '0')}`;
  const page = count => ({ bookmarks: Array.from({ length: count }, (_, index) => ({ id: index.toString(16).padStart(32, '0'), title: `Chat ${index}`,
    timestamp: iso(index * HOUR), provider: 'claude' })) });
  const saved = w => JSON.parse(w.localStorage.getItem(KEY) || 'null');
  const withChats = (count, more = {}) => boot(undefined, { chats: true, ...more,
    answer: (url, options) => (url.includes('/bookmarks?') ? new Response(JSON.stringify(page(count))) : more.answer?.(url, options)) });

  it('keeps the newest fifty of this account and nothing but their entry', async () => {
    const { w } = await withChats(60);
    await vi.waitFor(() => expect(saved(w)?.chats).toHaveLength(50));
    expect(saved(w).uid).toBe('u1');
    expect(saved(w).chats[0]).toEqual({ id: id(59), title: 'Chat 59', time: iso(59 * HOUR), plan: 'claude' });
  });

  it('keep what is open in them, so their sign stands after a reload while the computer is away', async () => {
    const asked = { id: 'aaaaaaaa', question: 'Auch für Mac?', options: ['Ja', 'Nein'], recommended: true };
    const read = raw => (Array.isArray(raw) ? raw : []).filter(one => one.id === asked.id);
    const { w } = await withChats(0);
    w.App.openQuestions = { read };
    w.bookmarksData = [{ id: id(0), title: 'A', timestamp: iso(0), questions: [asked, { id: 'x' }] }, { id: id(1), title: 'B', timestamp: iso(HOUR) }];
    w.App.connectChats.keep();
    await vi.waitFor(() => expect(saved(w)?.chats).toHaveLength(2));
    expect(saved(w).chats.map(chat => chat.questions)).toEqual([undefined, [asked]]);
    const later = loadScripts(['static/js/connect-details.js', 'static/js/connect.js', 'static/js/connect-chats.js'], { body: '<div id="bookmarksContainer"></div>', before(win) {
      win.localStorage.setItem(KEY, w.localStorage.getItem(KEY));
      win.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      win.App = { bookmarkUi: { addListRows: vi.fn() }, openQuestions: { read } };
    } });
    contexts.push(later);
    expect(later.window.App.bookmarkUi.addListRows.mock.calls[0][0].map(row => row.questions)).toEqual([undefined, [asked]]);
  });

  it('stay in the list, greyed, when their computer cannot read them any more or right now', async () => {
    let list = page(3);
    const { w, connect } = await withChats(3);
    await vi.waitFor(() => expect(w.bookmarksData).toHaveLength(3));
    const forget = vi.fn();
    w.App.connectKept = { forget };
    list = { bookmarks: [{ ...list.bookmarks[0], damaged: true }], unread: [list.bookmarks[1].id], has_more: false };
    const real = w.fetch.getMockImplementation();
    w.fetch.mockImplementation(async (url, options) => (String(url).includes('/bookmarks?') ? new Response(JSON.stringify(list)) : real(url, options)));
    w.App.connectChats.clear();
    connect.reset();
    w.bookmarksData = [id(0), id(1), id(2)].map(item => ({ id: item }));
    connect.setAccess('u1', { claude: true, chatgpt: true });
    await vi.waitFor(() => expect(forget).toHaveBeenCalled());
    // Only the third is really gone.
    expect(forget.mock.calls).toEqual([[id(2)]]);
    expect([connect.isDamaged(id(0)), connect.isDamaged(id(1))]).toEqual([true, false]);
    w.App.createModelMark = () => w.document.createElement('i');
    const row = w.document.createElement('div');
    row.dataset.id = id(0);
    w.App.connectChats.dress(row);
    expect(row.classList.contains('is-away')).toBe(true);
  });

  it('never keeps a temporary chat', async () => {
    const { w, connect } = await withChats(1, { answer: url => (url.endsWith('/chats') ? new Response(JSON.stringify({ chat: { id: CHAT } })) : null) });
    await vi.waitFor(() => expect(saved(w)?.chats).toHaveLength(1));
    await connect.startChat(DEVICE, { temporary: true });
    expect(connect.isTemporary(OWN)).toBe(true);
    w.bookmarksData.push({ id: OWN, title: 'Secret', timestamp: iso(0) });
    w.localStorage.removeItem(KEY);
    w.App.connectChats.keep();
    await vi.waitFor(() => expect(saved(w)).not.toBe(null));
    expect(JSON.stringify(saved(w))).not.toContain('Secret');
  });

  it('take what the page Scheduled says of them along when they are deleted', async () => {
    const { w } = await withChats(1);
    await vi.waitFor(() => expect(saved(w)?.chats).toHaveLength(1));
    w.App.planSchedules = { forget: vi.fn() };
    w.App.connectChats.forget(id(0));
    expect(w.bookmarksData).toEqual([]);
    expect(w.App.planSchedules.forget).toHaveBeenCalledWith(DEVICE, '0'.repeat(32));
  });

  it('are gone after signing out', async () => {
    const { w, connect } = await withChats(2);
    await vi.waitFor(() => expect(saved(w)).not.toBe(null));
    connect.reset();
    expect(saved(w)).toBe(null);
    expect(w.bookmarksData).toEqual([]);
  });

  it('are gone once the computer is disconnected', async () => {
    const devices = [computer()];
    const { w, connect } = await withChats(2, {});
    await vi.waitFor(() => expect(saved(w)).not.toBe(null));
    w.fetch.mockImplementation(async () => new Response(JSON.stringify({ enabled: true, devices: devices.slice(1) })));
    await connect.load({ force: true });
    await vi.waitFor(() => expect(saved(w)).toBe(null));
    expect(w.bookmarksData).toEqual([]);
  });

  it('where they are missing because the computer is away, one line says so', async () => {
    const away = [computer({ online: false })];
    const { w, connect } = await boot(away, { chats: true });
    const note = (waiting = false) => w.App.connectChats.awayNote(waiting)?.textContent;
    const name = connect.devices()[0].name;
    expect(note()).toBe(`Chats on ${name} appear once the computer is reachable.`);
    expect(note(true)).toBeUndefined();
    // Remembered ones stand there greyed and say it themselves.
    w.bookmarksData = [{ id: id(1), title: 'One' }];
    expect(note()).toBeUndefined();
  });

  it('a computer that said it has none has none missing, also after a reload', async () => {
    const devices = [computer()];
    const { w, connect } = await withChats(0, {});
    await vi.waitFor(() => expect(saved(w)).toEqual({ uid: 'u1', chats: [], seen: [DEVICE] }));
    w.fetch.mockImplementation(async () => new Response(JSON.stringify({ enabled: true, devices: devices.map(device => ({ ...device, online: false })) })));
    await connect.load({ force: true });
    expect(connect.devices()[0].online).toBe(false);
    expect(w.App.connectChats.awayNote(false)).toBe(null);
    expect(saved(w).seen).toEqual([DEVICE]);
  });

  it('several computers this browser has not heard from are one line', async () => {
    const other = 'e'.repeat(16);
    const { w } = await boot([computer({ online: false }), computer({ id: other, name: 'Old PC', online: false })], { chats: true });
    expect(w.App.connectChats.awayNote(false).textContent).toBe('Chats on 2 of your computers appear once they’re reachable.');
  });

  it('of another account are never shown', async () => {
    const ctx = loadScripts(['static/js/connect-details.js', 'static/js/connect.js', 'static/js/connect-chats.js'], { body: '<div id="bookmarksContainer"></div>', before(w) {
      w.localStorage.setItem(KEY, JSON.stringify({ uid: 'someone', chats: [{ id: id(1), title: 'Theirs', time: iso(0), plan: 'claude' }] }));
      w.auth = { currentUser: { uid: 'u1', getIdToken: async () => 'token' } };
      w.App = { bookmarkUi: { addListRows: vi.fn() } };
    } });
    contexts.push(ctx);
    expect(ctx.window.App.bookmarkUi.addListRows).not.toHaveBeenCalled();
    expect(ctx.window.localStorage.getItem(KEY)).toBe(null);
  });
});

describe('what the provider did beside the answer', () => {
  const turn = more => ({ chat_id: CHAT, turns: [{ id: 't1', status: 'completed', consensus: 'A', agent_settings: { model_id: 'plan:claude:m1', label: 'M1' }, ...more }] });
  const read = async (connect, more) => (await (await connect.fetch(`/bookmarks/${OWN}/conversation`)).json(more)).turns[0];
  const page = more => ({ answer: url => (url.includes('/conversation') ? new Response(JSON.stringify(turn(more))) : null) });

  it('reads how full the chat is and offers to summarize it only where the program can', async () => {
    const given = page({ agent_context: { used: 142000, window: 200000, extra: 'x' } });
    for (const [more, can] of [[{ shorten: 1 }, true], [{}, false], [{ shorten: 1, online: false }, false]]) {
      const { connect, w } = await boot([computer(more)], given);
      const shown = await read(connect);
      expect(shown.agent_context).toEqual({ used: 142000, window: 200000 });
      Object.assign(w.App.agentChat, { shownTurn: () => shown, answering: () => false });
      expect(connect.room()).toMatchObject({ id: OWN, device: DEVICE, plan: 'claude', can, share: 0.71 });
      w.App.agentChat.answering = () => true;
      expect(connect.room().can).toBe(false);
    }
  });

  it.each([null, 'full', { used: 5 }, { used: -1, window: 200 }, { used: 1.5, window: 200 }])('shows nothing for %j', async value => {
    const { connect, w } = await boot([computer({ shorten: 1 })], page({ agent_context: value }));
    const shown = await read(connect);
    w.App.agentChat.shownTurn = () => shown;
    expect([shown.agent_context, connect.room()]).toEqual([undefined, null]);
  });

  it('the same evidence reaches a loaded answer and its live activity', async () => {
    for (const answered_model of [undefined, 'claude-opus-5-7']) {
      const settings = { model_id: 'plan:claude:opus', label: answered_model ? 'Claude Opus 5.7' : 'Claude Opus 5.6', answered_model,
        rerouted: { from: 'Claude Opus 5.6', to: answered_model ? 'Claude Opus 5.7' : 'Claude Opus 5.4' } };
      const { connect } = await boot([computer()], page({ agent_settings: settings, agent_activity: [{ kind: 'status', id: 'a', settings }] }));
      const shown = await read(connect);
      for (const item of [shown.agent_settings, shown.agent_activity[0].settings]) {
        expect(item.answered_model).toBe(answered_model);
        expect(item.label).toBe(answered_model ? 'Claude Opus 5.7' : 'Claude Opus');
        expect(Boolean(item.rerouted)).toBe(Boolean(answered_model));
      }
    }
  });

  it('confirmed id beats a conflicting Claude label and redirect on load', async () => {
    const settings = { model_id: 'plan:claude:opus', label: 'Claude Opus 5.6', answered_model: 'claude-3-5-sonnet-20241022',
      rerouted: { from: 'Claude Opus 5.6', to: 'Claude Opus 5.4' } };
    const { connect } = await boot([computer()], page({ agent_settings: settings, agent_activity: [{ kind: 'status', id: 'a', settings }] }));
    const shown = await read(connect);
    for (const item of [shown.agent_settings, shown.agent_activity[0].settings]) {
      expect(item.label).toBe('Claude Sonnet 3.5');
      expect(item.rerouted.to).toBe(item.label);
    }
  });

  it('takes over which model answered instead, and nothing else of it', async () => {
    const settings = { model_id: 'plan:claude:m1', answered_model: 'claude-opus-5-5', label: 'Claude Opus 5.5', rerouted: { from: 'Claude Opus 5.6', to: 'Claude Opus 5.5', why: 'odd', more: 1 } };
    const { connect } = await boot([computer()], page({ agent_settings: settings, agent_activity: [{ kind: 'status', id: 'a', settings }] }));
    const shown = await read(connect), wanted = { from: 'Claude Opus 5.6', to: 'Claude Opus 5.5', why: 'unavailable' };
    expect([shown.agent_settings.rerouted, shown.agent_activity[0].settings.rerouted]).toEqual([wanted, wanted]);
  });

  it('says how long a command has been quiet only if the program passes on what it writes', async () => {
    const step = { kind: 'tool', id: 'c', name: 'vm_exec', status: 'running' };
    const { connect } = await boot([computer()], page({ agent_activity: [step, { ...step, output: '' }, { ...step, name: 'vm_read_file' }] }));
    expect((await read(connect)).agent_activity.map(item => item.unheard)).toEqual([true, false, undefined]);
  });

  it('has a way out for each new reason an answer ends with', async () => {
    const { connect } = await boot();
    const card = (code, more = {}) => connect.card({ code, plan: 'claude', device_name: 'Mac', ...more }, { device: DEVICE });
    const ways = view => view.actions.map(item => item[0]);
    expect(ways(card('program_outdated'))).toEqual(['retry', 'choose-model']);
    expect(card('program_outdated').body).toContain('claude update');
    expect(ways(card('declined'))).toEqual(['choose-model']);
    expect(ways(card('cut_short', { resumable: true }))).toEqual(['continue', 'choose-model']);
  });
});

describe('a computer whose plans change while the page is open', () => {
  const says = (w, known) => w.dispatchEvent(new w.CustomEvent('consensio:computer-changed', { detail: { known } }));
  const looks = calls => calls.filter(call => call.url === '/agent/connect').length;

  it('is looked at once more, and what was not there yet can be chosen', async () => {
    const mac = computer({ providers: { claude: { state: 'absent', models: [], usage: [] } } });
    const { w, connect, calls } = await boot([mac]);
    expect(connect.devices()[0].providers.claude.state).toBe('absent');
    mac.providers.claude = ready();
    says(w, false);
    await settle(w);
    expect(looks(calls)).toBe(0);
    says(w, true);
    await vi.waitFor(() => expect(connect.devices()[0].providers.claude.state).toBe('ready'));
    expect(looks(calls)).toBe(1);
  });

  it('is asked again after a look that began before the news, and a hidden page waits until it is seen', async () => {
    let let_go;
    const held = new Promise(done => { let_go = done; });
    const mac = computer({ providers: { claude: { state: 'absent', models: [], usage: [] } } });
    const list = () => JSON.stringify({ enabled: true, providers: ['claude'], devices: [mac] });
    let hold = false;
    const { w, d, connect, calls } = await boot([mac], { answer: url => {
      if (url !== '/agent/connect' || !hold) return null;
      hold = false;
      const before = list();
      return held.then(() => new Response(before));
    } });
    hold = true;
    connect.load({ force: true });
    mac.providers.claude = ready();
    says(w, true);
    let_go();
    await vi.waitFor(() => expect(connect.devices()[0].providers.claude.state).toBe('ready'));
    expect(looks(calls)).toBe(2);
    let seen = 'hidden';
    Object.defineProperty(d, 'visibilityState', { configurable: true, get: () => seen });
    mac.providers.claude = { state: 'signed_out', models: [], usage: [] };
    says(w, true);
    await settle(w);
    expect(looks(calls)).toBe(2);
    seen = 'visible';
    d.dispatchEvent(new w.Event('visibilitychange'));
    await vi.waitFor(() => expect(connect.devices()[0].providers.claude.state).toBe('signed_out'));
  });
});

describe('a page that was loaded without network', () => {
  const list = ({ calls }) => calls.filter(({ url }) => url === '/agent/connect').length;
  // Its first look at the computers fails; `held` keeps that one under way.
  async function without({ held = false } = {}) {
    let down = false, fail = () => {};
    const it = await boot([computer()], { answer: () => {
      if (!down) return null;
      return held ? new Promise((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')); }) : Promise.reject(new TypeError('Failed to fetch'));
    } });
    down = true;
    it.w.auth.currentUser.uid = 'u2';
    it.connect.setAccess('u2', { claude: true });
    if (held) await vi.waitFor(() => expect(list(it)).toBe(1));
    else await vi.waitFor(() => expect(it.connect.status()).toBe('failed'));
    return { ...it, back() { down = false; it.w.dispatchEvent(new it.w.Event('online')); }, fail: () => fail() };
  }

  it('looks for the computers as soon as the network is back', async () => {
    const { connect, back } = await without();
    back();
    await vi.waitFor(() => expect(connect.status()).toBe('ready'));
    expect(connect.devices()).toHaveLength(1);
  });

  it('looks again by itself, less and less often, also while a model of consens answers', async () => {
    const { w, connect } = await without();
    const timer = vi.spyOn(w, 'setTimeout');
    for (const delay of [4000, 8000, 16000, 20000, 20000]) {
      await connect.load();
      expect(timer.mock.calls.at(-1)[1]).toBe(delay);
    }
    const before = w.fetch.mock.calls.length;
    timer.mock.calls.at(-1)[0]();
    expect(w.fetch.mock.calls.length).toBe(before);
    await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBe(before + 1));
  });

  it('looks again where the look under way was still without network', async () => {
    const { connect, back, fail } = await without({ held: true });
    back();
    fail();
    await vi.waitFor(() => expect(connect.status()).toBe('ready'));
  });
});

it.each(['token', 'signature'])('drops a history grant when the account changes during the %s', async stage => {
  const { w, connect, calls } = await boot();
  const wait = Promise.withResolvers();
  const started = Promise.withResolvers();
  const delay = async () => { started.resolve(); await wait.promise; };
  w.auth.currentUser.getIdToken = async () => {
    if (stage === 'token') await delay();
    return 'token';
  };
  w.App.connectKey = { sent: async ({ body }, send) => {
    if (stage === 'signature') await delay();
    return send(JSON.stringify(body));
  } };
  const pending = connect.ask(DEVICE, 'POST', '/usage/history', { plan: 'claude', on: true }, { sign: true });
  await started.promise;
  connect.setAccess('u2', {});
  wait.resolve();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls).toEqual([]);
});

describe("Automatic on the user's own plans", () => {
  const pick = { model_id: "plan:auto", device_id: DEVICE };
  const access = (on = true) => ({ status: "ready", balance: { on, plans: on ? ["claude", "chatgpt"] : [], left_out: [] } });
  const limited = () => ({ ...ready(), state: "limited", usage: [{ window: "five_hour", used: 1, resets_at: iso(Date.now() + HOUR) }] });

  it("has no automatic pick when this account has no plans", async () => {
    const { connect } = await boot([], { plans: {} });
    expect(connect.entry(pick)).toBeNull();
    expect(connect.entry("plan:auto")).toBeNull();
  });

  it.each([
    [{ online: false }, access(false), "offline"],
    [{}, { status: "failed" }, "unknown"],
    [{}, { status: "ready", balance: null }, "unknown"],
    [{}, { status: "loading" }, "loading"],
    [{}, access(false), "off"],
    [{ update_required: true }, access(false), "update"],
  ])("keeps a disturbance distinct from a switch turned off (%s, %s)", async (device, lane, reason) => {
    const { w, connect } = await boot([computer({ balance: 1, ...device })]);
    w.App.connectAccess = { of: () => lane };
    expect(connect.entry(pick)).toMatchObject({ available: false, reason });
    if (reason === "unknown") expect(connect.sendBlocker(pick)).toMatchObject({ action: "plans-reload" });
  });

  it("waits for the other computer before settling on an explicit off and respects a named computer", async () => {
    const { w, connect } = await boot([computer({ balance: 1 }), computer({ id: "two", balance: 1 })]);
    const lanes = { [DEVICE]: access(false), two: { status: "loading" } };
    w.App.connectAccess = { of: id => lanes[id] };
    expect(connect.entry("plan:auto").reason).toBe("loading");
    lanes.two = { status: "failed" };
    expect(connect.entry("plan:auto").reason).toBe("unknown");
    lanes.two = access();
    expect(connect.entry("plan:auto")).toMatchObject({ device_id: "two", available: true });
    expect(connect.entry(pick)).toMatchObject({ device_id: DEVICE, reason: "off" });
    connect.remember({ ...pick, device_id: "two" });
    lanes[DEVICE] = access();
    expect(connect.entry("plan:auto").device_id).toBe("two");
  });

  it("is not held up by a computer that is asleep or was disconnected", async () => {
    const { w, connect } = await boot([computer({ balance: 1 }), computer({ id: "two", balance: 1, online: false })]);
    w.App.connectAccess = { of: () => access(false) };
    expect(connect.entry("plan:auto")).toMatchObject({ device_id: DEVICE, reason: "off" });
    connect.remember({ ...pick, device_id: "two" });
    expect(connect.entry("plan:auto")).toMatchObject({ device_id: "two", reason: "offline" });
    const key = "consensio.planPick.v1", saved = JSON.parse(w.localStorage.getItem(key));
    w.localStorage.setItem(key, JSON.stringify({ ...saved, device: { ...saved.device, auto: "sold" } }));
    expect(connect.entry("plan:auto")).toMatchObject({ device_id: DEVICE, reason: "off" });
    expect(connect.entry("plan:auto#sold")).toMatchObject({ reason: "gone" });
  });

  it.each([false, true])("counts a used up plan and accepts an order even when both are empty (%s)", async both => {
    const providers = { claude: limited(), chatgpt: both ? limited() : ready() };
    const { w, connect } = await boot([computer({ balance: 1, providers })]);
    w.App.connectAccess = { of: () => access(), blocker: () => null };
    expect(connect.automatic.devices().map(device => device.id)).toEqual([DEVICE]);
    expect(connect.entry(pick)).toMatchObject({ available: true, reason: both ? "limited" : "" });
    expect(connect.sendBlocker(pick)).toBeNull();
    expect(connect.entry("plan:claude:m1").available).toBe(false);
  });

  it("uses whole sentences for a wait across midnight", async () => {
    const { w, connect } = await boot();
    const noon = new Date(2026, 11, 25, 12).getTime();
    vi.spyOn(w.Date, "now").mockReturnValue(noon);
    const line = days => connect.automatic.pending({ code: "limit_reached", balance: "waits", later: iso(noon + days * 24 * HOUR) }, OWN);
    expect(line(0)).toBe("All plans are at their limit. Continuing at 12:00.");
    expect(line(1)).toBe("All plans are at their limit. Continuing tomorrow at 12:00.");
    expect(line(3)).toBe("All plans are at their limit. Continuing on Monday at 12:00.");
    expect(line(9)).toBe("All plans are at their limit. Continuing on Jan 3, 2027 at 12:00.");
  });

  it("only offers a capable computer with two ready plans, and needs its own agreement", async () => {
    const { w, connect } = await boot([computer(), computer({ id: "one", balance: 1, providers: { claude: ready() } }),
      computer({ id: "two", balance: 1 })]);
    const lane = { status: "ready", balance: { on: false, plans: [], left_out: [] } };
    w.App.connectAccess = { of: () => lane };
    expect(connect.automatic.devices().map(device => device.id)).toEqual(["two"]);
    expect(connect.entry(pick)?.available).toBe(false);
    expect(connect.entry("plan:auto#two")?.available).toBe(false);
    lane.balance = { on: true, plans: ["claude", "chatgpt"], left_out: [] };
    expect(connect.entry("plan:auto#two")).toMatchObject({ model_id: "plan:auto", device_id: "two", available: true });
    expect(connect.entry(pick)?.available).toBe(false);
    expect(connect.groups().flatMap(g => g.models).some(model => model.model_id === "plan:auto")).toBe(false);
  });

  it("does not grant access to a new account when the first status arrives during selection", async () => {
    const { w, connect, calls } = await boot([computer({ balance: 1 })]);
    const lane = { status: "loading", key: { state: "unknown" } };
    w.App.connectAccess = { of: () => lane, refresh: async () => {
      Object.assign(lane, { status: "ready", balance: { on: true, plans: ["claude"], left_out: ["chatgpt"] } });
      return true;
    } };
    const [device] = connect.automatic.devices();
    const selected = await connect.automatic.set(device, true, { confirmed: true });
    expect(calls.map(call => call.url)).toEqual([]);
    expect(selected).toBe(true);
    expect(connect.automatic.providers(device.id)).toEqual(["claude"]);
  });

  it("sends auto only to the computer and reads the real model, plain reason and pending switch", async () => {
    const { connect } = await boot([computer({ balance: 1 })]);
    const { frame, payload } = connect.stream("/agent", { ...pick, chat_id: OWN, question: "Test" });
    expect(payload.model_id).toBe("plan:auto");
    const model_id = "plan:claude:m1";
    const balance = { asked: "plan:auto", model_id, provider: "claude", kind: "moved", reason: "<b>Quota</b>", extra: "drop" };
    const result = frame("final", { chat_id: CHAT, bookmark_meta: { id: CHAT, balance },
      turn: { id: "t", agent_settings: { model_id, balance }, agent_failure: { code: "limit_reached", balance: "moves" } } });
    expect(result.turn.agent_settings.balance).toMatchObject({ asked: "plan:auto", kind: "moved", reason: balance.reason });
    expect(result.turn.agent_settings.balance.extra).toBeUndefined();
    expect(result.turn.agent_settings.selection.model_id).toBe(model_id);
    expect(result.bookmark_meta.balance).toEqual(result.turn.agent_settings.balance);
    expect(result.turn.agent_failure.balance).toBe("moves");
    const error = frame("error", { code: "limit_reached", balance: "moves", later: iso(Date.now() + HOUR) });
    expect(connect.automatic.pending(error, OWN)).toContain("another plan");
    expect(frame("error", { code: "limit_reached", balance: "other" }).balance).toBeUndefined();
  });
});

it("takes the latest confirmed limit, including when a full window is already over", async () => {
  const at = Date.now() + HOUR;
  for (const earlier of [at - 2 * HOUR, at - HOUR / 2]) {
    const claude = { ...ready(), state: "limited", resets_at: at, usage: [{ window: "five_hour", used: 1, resets_at: iso(earlier) }] };
    const { connect, w } = await boot([computer({ providers: { claude } })]);
    const when = new Date(at).toDateString() === new Date().toDateString() ? w.App.format.time(at) : w.App.format.upcoming(at);
    expect(connect.sendBlocker("plan:claude:m1")?.message).toContain(when);
  }
});

it("reports sign-in outcomes separately and explains plan errors without claiming sign-out", async () => {
  const attempt = { result: "rejected", detail: "provider_busy", at: Date.now() };
  const chatgpt = { ...ready(), busy: true, attempt, models_stale: true };
  for (const [detail, expected] of [["update_manual", "Update Claude Code"], ["claude_api", "a paid plan"], ["update_failed", "The update failed"], ["plan_permission", "Allow consens"]]) {
    const plan = detail === "plan_permission" ? "chatgpt" : "claude";
    const { connect } = await boot([computer({ installs: 3, providers: { chatgpt, [plan]: { ...chatgpt, state: "error", detail } } })]);
    expect(connect.devices()[0]).toMatchObject({ installs: 3, providers: { chatgpt: { busy: true, attempt, modelsStale: true } } });
    expect(connect.blocked(connect.devices()[0], plan).words).toContain(expected);
  }
});

it.each(["shorten", "turns/turn/pick"])("captures the account before fetching authorization for %s", async path => {
  const mac = computer();
  mac.providers.chatgpt.sign_in = "a".repeat(24);
  mac.providers.claude.subscription = "c".repeat(24);
  const { w, connect, calls } = await boot([mac]);
  const wait = Promise.withResolvers();
  w.auth.currentUser.getIdToken = vi.fn(() => wait.promise);
  const response = connect.fetch(`/agent/chats/${OWN}/${path}`, { method: "POST", auth: true, body: "{}" });
  expect(w.auth.currentUser.getIdToken).toHaveBeenCalledOnce();
  mac.providers.chatgpt.sign_in = "b".repeat(24);
  mac.providers.claude.subscription = "d".repeat(24);
  w.auth.currentUser.getIdToken = async () => "fresh";
  await connect.load({ force: true });
  wait.resolve("first");
  await response;
  const { options } = calls.find(call => call.method === "POST");
  expect(options.headers.Authorization).toBe("Bearer first");
  expect(JSON.parse(options.body).sign_in).toBe(`${"a".repeat(24)}.${"c".repeat(24)}`);
});

it("names the plan and why nothing went out: another account, or one that is only known now", async () => {
  const mac = computer();
  for (const [plan, letter] of [["chatgpt", "a"], ["claude", "c"]]) Object.assign(mac.providers[plan], { account: `${letter}…@example.org` });
  const { w, connect, calls } = await boot([mac]);
  const card = code => connect.card({ code }, { device: DEVICE, unsent: true });
  expect(card("claude_account_changed")).toMatchObject({ title: "Claude sign-in changed",
    body: "Claude is now using c…@example.org. Check the account, then try again. Your message is back in the field." });
  expect(card("chatgpt_account_new")).toMatchObject({ title: "Check your ChatGPT account",
    body: "Your computer has only just confirmed a…@example.org for ChatGPT. Check the account, then try again. Your message is back in the field." });
  mac.providers.claude.account = "";
  await connect.load({ force: true });
  expect(card("claude_account_changed").body).toBe("Nothing was sent. Check the Claude account, then try again. Your message is back in the field.");

  // The page learns who is there now before anybody reads the words.
  const before = calls.length;
  await connect.heard({ code: "claude_account_changed" });
  expect(calls.length).toBe(before + 1);
  await connect.heard({ code: "busy" });
  expect(calls.length).toBe(before + 1);
  expect(connect.signIn("gone")).toBe(".");
  expect(w.App.connect.signIn).toBe(connect.signIn);
});

it("names whose plan it is where a sleeping computer reported no sign-in to ChatGPT", async () => {
  const mac = computer({ online: false });
  mac.providers.chatgpt.subscription = "3".repeat(24);
  mac.providers.claude.subscription = "2".repeat(24);
  const { connect } = await boot([mac]);
  expect(connect.signIn(DEVICE)).toBe(`${"3".repeat(24)}.${"2".repeat(24)}`);
  mac.providers.chatgpt.sign_in = "1".repeat(24);
  await connect.load({ force: true });
  expect(connect.signIn(DEVICE)).toBe(`${"1".repeat(24)}.${"2".repeat(24)}`);
});

it("keeps single-field changes compatible with older task handlers", async () => {
  const mac = computer({ installs: 2 });
  mac.providers.chatgpt.sign_in = "a".repeat(24);
  const { w, connect, calls } = await boot([mac]);
  w.App.connectKey = { sent: async ({ body }, send) => send(JSON.stringify(body)) };
  for (const body of [{ enabled: false }, { project_instructions: "Use blue" }]) {
    await connect.ask(DEVICE, "PATCH", "/planned/job", body, { sign: !!body.project_instructions });
    expect(JSON.parse(calls.at(-1).options.body)).toEqual(body);
  }
  await connect.ask(DEVICE, "PATCH", "/planned/job", { enabled: true }, { sign: true });
  expect(JSON.parse(calls.at(-1).options.body).sign_in).toBe(`${mac.providers.chatgpt.sign_in}.`);
});
