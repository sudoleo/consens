import {readFileSync} from 'node:fs';
import {describe, it, expect, vi} from 'vitest';
import {loadScripts} from './helpers/appWindow.mjs';

const BODY = '<button id="editSystemPromptBtn"></button><button id="attachTrigger"></button>' +
  '<button id="attachMcpOption" hidden></button><dialog id="systemPromptModal"><div id="mcpGroup">' +
  '<div id="mcpSettings" hidden><div id="mcpList"></div><button id="mcpAdd"></button>' +
  '<div id="mcpStatus"></div></div></div></dialog>';
const flush = () => new Promise(resolve => setTimeout(resolve, 10));
const URL_THERE = 'https://login.example/authorize?state=x';
const RETURNED = JSON.parse(readFileSync(new URL(
  '../../ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/replies.json', import.meta.url), 'utf8')).returned.callback;

function boot({native = null, blocked = false, standalone = false, left = ''} = {}) {
  const state = {servers: [], reply: () => null, sent: [], channel: null, went: [], toasts: []};
  const popup = {document: {body: {}}, opener: 'the app', location: {href: 'about:blank'}, close: vi.fn()};
  const app = loadScripts(['static/js/dictated-text.js', 'static/js/composer-drafts.js', 'static/js/agent-mcp-sign-in.js', 'static/js/agent-mcp-account.js', 'static/js/agent-mcp.js'],
    {body: BODY, before(w) {
      if (left) w.sessionStorage.setItem('consens.mcpSignIn', left);
      Object.defineProperty(w.navigator, 'standalone', {value: standalone, configurable: true});
      w.auth = {currentUser: {uid: 'owner', getIdToken: async () => 'firebase-token'}};
      w.document.getElementById('systemPromptModal').open = true;
      w.open = vi.fn(() => blocked ? null : popup);
      w.BroadcastChannel = class { constructor(name) { state.channel = this; this.name = name; } };
      w.App = {mcpAccount: 'owner', native, agentGoogle: {agentActive: () => true, usesGoogle: () => false},
        openSettings: vi.fn(async () => true), toast: ({message}) => state.toasts.push(message), closeIcon: () => '',
        modalDialog: {bind: (d, opts) => { d.onDone = opts.onClose; }, open: d => { d.open = true; },
          close: d => { d.open = false; d.onDone(); }}, confirm: vi.fn(async () => true)};
      w.HTMLElement.prototype.scrollIntoView = vi.fn();
      w.fetch = vi.fn(async (url, opts) => {
        const body = opts.body && JSON.parse(opts.body);
        if (opts.method !== 'GET') state.sent.push({method: opts.method, url, body});
        const own = await state.reply(url, opts.method, body);
        if (own?.detail) return {ok: false, status: 422, json: async () => own};
        const one = state.servers.find(s => url.endsWith(s.id));
        return {ok: true, json: async () => own || (one ? {...one, tools: []} : {servers: state.servers})};
      });
    }});
  const find = s => app.document.querySelector(s);
  const press = async text => {
    [...app.document.querySelectorAll('button')].find(b => b.textContent === text && !b.hidden).click();
    await flush();
  };
  return {...app, state, popup, find, press};
}
const server = (id, more = {}) => ({id: id.repeat(32), name: 'Tools', host: 'tools.example', default: false, tools: [], ...more});

async function form(setup) {
  await setup.window.App.agentMcp.load();
  setup.find('#mcpAdd').click();
  return setup;
}
async function connect(setup, address = 'https://tools.example/mcp') {
  setup.find('input[type=url]').value = address;
  setup.find('.mcp-form button[type=submit]').click();
  await flush();
}

describe('Signing in to your tools', () => {
  it('asks only for an address, then for exactly what the server needs', async () => {
    const setup = await form(boot());
    const {find, state} = setup;
    const shown = () => [...setup.document.querySelectorAll('.mcp-form label')].filter(l => !l.hidden)
      .map(l => l.firstChild.textContent);
    expect(shown()).toEqual(['Address', 'Name']);
    state.reply = (url, method) => method === 'POST' ? {needs: 'key', note: 'It takes a key.'} : null;
    await connect(setup);
    expect(shown()).toEqual(['Address', 'Name', 'Key', 'Header']);
    expect(find('.mcp-form [role=status]').textContent).toBe('It takes a key.');
    find('input[type=password]').value = 'secret';
    state.reply = (url, method) => method === 'POST' ? server('a') : null;
    await connect(setup);
    expect(state.sent[1].body).toEqual({name: '', address: 'https://tools.example/mcp', key: 'secret', header: ''});
    expect(find('.mcp-form')).toBeNull();
    expect(find('.mcp-server')).not.toBeNull();
  });

  it('opens the service without a handle on the app and shows the server once the window is done', async () => {
    const setup = await form(boot());
    const {window: w, find, state, popup} = setup;
    state.reply = (url, method) => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE}
      : method === 'POST' ? {needs: 'sign_in'} : null;
    await connect(setup);
    expect(w.open).not.toHaveBeenCalled();
    expect(find('.mcp-form button[type=submit]').textContent).toBe('Sign in');
    find('.mcp-form button[type=submit]').click();
    // Inside the click, or the browser blocks it.
    expect(w.open).toHaveBeenCalledTimes(1);
    expect(popup.opener).toBeNull();
    find('.mcp-form button[type=submit]').click();
    await flush();
    expect(w.open).toHaveBeenCalledTimes(1);
    expect(popup.location.href).toBe(URL_THERE);
    expect(state.sent.at(-1)).toEqual({method: 'POST', url: '/agent/mcp/oauth/start',
      body: {name: '', address: 'https://tools.example/mcp', mode: 'window'}});
    // Coming back early changes nothing; the person may try once more.
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('.mcp-form').inert).toBe(false);
    expect(state.toasts).toEqual([]);
    state.servers = [server('b', {attempt: 'first'})];
    expect(state.channel.name).toBe('consens-mcp');
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('.mcp-form')).toBeNull();
    expect(find('.mcp-server').open).toBe(true);
    expect(state.toasts).toEqual(['Connected.']);
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(state.toasts).toHaveLength(1);
  });

  it('refreshes reopened settings when the popup finishes without closing a replacement form', async () => {
    const {window: w, state, find, press} = await form(boot());
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await press('Linear');
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    await w.App.agentMcp.load();
    find('#mcpAdd').click();
    const address = find('input[type=url]');
    address.value = 'https://other.example/mcp';
    state.servers = [server('a', {attempt: 'first'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('.mcp-server')).not.toBeNull();
    expect(find('.mcp-server').open).toBe(false);
    expect(find('input[type=url]')).toBe(address);
    expect(address.value).toBe('https://other.example/mcp');
    expect(state.toasts).toEqual([]);
  });

  it('does not navigate on a late start between closing settings and the queued close event', async () => {
    const {state, find, press, popup} = await form(boot());
    let release;
    state.reply = () => new Promise(resolve => { release = resolve; });
    await press('Linear');
    find('#systemPromptModal').open = false;
    release({attempt: 'old', url: URL_THERE});
    await flush();
    expect(popup.location.href).toBe('about:blank');
    expect(popup.close).toHaveBeenCalledOnce();
    expect(state.toasts).toEqual([]);
  });

  it('refreshes reopened settings on Safari return without confirming the new form', async () => {
    let finish;
    const native = {can: () => true, webSignIn: () => new Promise(resolve => { finish = resolve; })};
    const {window: w, state, find, press} = await form(boot({native}));
    state.reply = url => {
      if (url.endsWith('/oauth/start')) return {attempt: 'first', url: URL_THERE.replace('=x', '=app.c3RhdGU')};
      if (!url.endsWith('/oauth/finish')) return null;
      state.servers = [server('a', {attempt: 'first'})];
      return {id: state.servers[0].id, mode: 'app'};
    };
    await press('Linear');
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    await w.App.agentMcp.load();
    find('#mcpAdd').click();
    const replacement = find('.mcp-form');
    finish(RETURNED);
    await flush();
    expect(state.sent.at(-1).url).toBe('/agent/mcp/oauth/finish');
    expect(find('.mcp-server')).not.toBeNull();
    expect(find('.mcp-form')).toBe(replacement);
    expect(state.toasts).toEqual([]);
  });

  it('updates the list after Cancel and in a second tab without a local attempt', async () => {
    const first = await form(boot()), second = boot();
    first.state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await first.press('Linear');
    await first.press('Cancel');
    second.state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(second.window.fetch).not.toHaveBeenCalled();
    await second.window.App.agentMcp.load();
    for (const tab of [first, second]) {
      tab.state.servers = [server('a', {attempt: 'first'})];
      tab.state.channel.onmessage({data: 'signed-in'});
    }
    await flush();
    for (const tab of [first, second]) {
      expect(tab.find('.mcp-server')?.dataset.server).toBe('a'.repeat(32));
      expect(tab.find('#mcpAdd').hidden).toBe(false);
      expect(tab.state.toasts).toEqual([]);
    }
  });

  async function holdFocus({window: w, state}) {
    let release;
    state.reply = () => new Promise(resolve => { release = resolve; });
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    state.reply = () => null;
    return release;
  }

  it('ignores a focus snapshot overtaken by a retry after the first load failed', async () => {
    const setup = boot();
    const {window: w, state, find} = setup;
    state.reply = () => ({detail: 'Unavailable'});
    await w.App.agentMcp.load();
    expect(find('#mcpStatus').textContent).toBe('Unavailable');
    const release = await holdFocus(setup);
    state.servers = [server('b')];
    await w.App.agentMcp.load();
    const current = find('.mcp-server');
    expect(current.dataset.server).toBe(server('b').id);
    release({servers: [server('a'), server('b')]});
    await flush();
    expect(find('#mcpList').childElementCount).toBe(1);
    expect(find('.mcp-server')).toBe(current);
    expect(find('#mcpStatus').textContent).toBe('');
  });

  it('discards a focus snapshot predating Remove even when the new read fails', async () => {
    const setup = boot();
    const {window: w, find, state, press} = setup;
    state.servers = [server('a')];
    await w.App.agentMcp.load();
    find('.mcp-server').open = true;
    await flush();
    const release = await holdFocus(setup);
    await press('Remove');
    expect(find('.mcp-server')).toBeNull();
    state.reply = () => ({detail: 'Unavailable'});
    release({servers: state.servers});
    await flush();
    expect(find('.mcp-server')).toBeNull();
  });

  it('reconciles other tabs’ removals while keeping the open row and the add form', async () => {
    const {window: w, state, find} = boot();
    state.servers = Array.from('0123456789', id => server(id));
    await w.App.agentMcp.load();
    expect(find('#mcpAdd').hidden).toBe(true);
    const kept = find('.mcp-server');
    kept.open = true;
    await flush();
    state.servers.pop();
    state.servers[0].attempt = null;
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('#mcpAdd').hidden).toBe(false);
    expect(find('.mcp-server')).toBe(kept);
    expect(kept.open).toBe(true);
    find('#mcpAdd').click();
    const address = find('input[type=url]');
    address.value = 'https://other.example/mcp';
    state.servers = [];
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('.mcp-server')).toBeNull();
    expect(find('input[type=url]')).toBe(address);
    expect(find('#mcpAdd').hidden).toBe(true);
  });

  it('keeps the new sign-in’s open details when the old connection test returns', async () => {
    const {window: w, state, find, press} = boot();
    const old = server('a', {attempt: 'first'});
    state.servers = [old];
    await w.App.agentMcp.load();
    find('.mcp-server').open = true;
    await flush();
    let release;
    state.reply = url => url.endsWith('/test') ? new Promise(resolve => { release = resolve; })
      : url.endsWith(old.id) ? state.servers[0] : null;
    await press('Test connection');
    state.servers = [server('a', {attempt: 'second', tools: [{name: 'new', right: 'ask'}]})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    release(old);
    await flush();
    expect(find('.mcp-server').open).toBe(true);
    expect(find('.mcp-body select').getAttribute('aria-label')).toBe('new');
    expect(state.toasts).toEqual([]);
  });

  it.each([
    ['before', false], ['after', false], ['after', true],
  ])('shows a saved right with details %s the save (response lost: %s)', async (order, lost) => {
    const {window: w, state, find} = boot();
    const service = (attempt, right) => server('a', {attempt, tools: [{name: 'save', hash: 'digest', right}]});
    state.servers = [service('first', 'ask')];
    let release, finishRead;
    state.reply = (url, method) => {
      if (method === 'PATCH') return new Promise(resolve => { release = resolve; });
      const current = state.servers[0];
      if (!url.endsWith(current.id)) return null;
      if (order === 'after' && current.attempt === 'second' && !finishRead) {
        return new Promise(resolve => { finishRead = () => resolve(current); });
      }
      return current;
    };
    await w.App.agentMcp.load();
    find('.mcp-server').open = true;
    await flush();
    const select = find('.mcp-right');
    select.value = 'off';
    select.dispatchEvent(new w.Event('change'));
    state.servers = [service('second', 'ask')];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('.mcp-right')).not.toBe(select);
    if (order === 'before') await vi.waitFor(() => expect(find('.mcp-right')?.value).toBe('ask'));
    state.servers = [service('second', 'off')];
    release(lost ? Promise.reject(new TypeError('Failed to fetch')) : state.servers[0]);
    await flush();
    if (order === 'after') {
      finishRead();
      await flush();
    }
    expect(find('.mcp-server').open).toBe(true);
    expect(find('.mcp-right').value).toBe('off');
    expect(state.sent.map(request => request.method)).toEqual(['PATCH']);
  });

  it.each(['allow', 'ask', 'offline'])('reads the actual right after a lost PATCH (%s)', async outcome => {
    const {window: w, state, find} = boot();
    const service = right => server('a', {tools: [{name: 'save', hash: 'digest', right}]});
    state.servers = [service('ask')];
    let reads = 0;
    state.reply = (url, method) => {
      if (method === 'PATCH') {
        if (outcome !== 'ask') state.servers = [service('allow')];
        throw new TypeError('Failed to fetch');
      }
      if (!url.endsWith(state.servers[0].id)) return null;
      reads++;
      if (outcome === 'offline' && reads > 1) throw new TypeError('Failed to fetch');
      return state.servers[0];
    };
    await w.App.agentMcp.load();
    find('.mcp-server').open = true;
    await flush();
    const select = find('.mcp-right');
    select.value = 'allow';
    select.dispatchEvent(new w.Event('change'));
    await flush();
    expect(state.sent.map(request => request.method)).toEqual(['PATCH']);
    expect(reads).toBe(2);
    if (outcome === 'offline') {
      expect(find('.mcp-right')).toBeNull();
      expect(find('.mcp-server [role=status]').textContent).toContain('Reopen');
    } else {
      expect(find('.mcp-right').value).toBe(outcome);
      expect(find('.mcp-server [role=status]').textContent).toContain('saved settings');
    }
    expect(state.toasts).toEqual([]);
  });

  it.each([true, false])('checks the list once after a lost POST and keeps the form (online %s)', async online => {
    const setup = await form(boot());
    const {state, find} = setup;
    const original = find('.mcp-form');
    let reads = 0;
    state.reply = (url, method) => {
      if (method === 'POST') {
        state.servers = [server('a')];
        throw new TypeError('Failed to fetch');
      }
      reads++;
      if (!online) throw new TypeError('Failed to fetch');
    };
    await connect(setup);
    expect(state.sent.map(request => request.method)).toEqual(['POST']);
    expect(reads).toBe(1);
    expect(find('#mcpList').childElementCount).toBe(online ? 1 : 0);
    expect(find('.mcp-form')).toBe(original);
    expect(original.inert).toBe(false);
    expect(find('input[type=url]').value).toBe('https://tools.example/mcp');
    expect(find('.mcp-form [role=status]').textContent).toContain('before trying again');
    expect(state.toasts).toEqual([]);
  });

  it.each(['PATCH', 'POST'])('ignores a late read after an unconfirmed %s and account change', async method => {
    const setup = boot();
    const {window: w, state, find} = setup;
    state.servers = [server('a')];
    await w.App.agentMcp.load();
    find('.mcp-server').open = true;
    await flush();
    let release;
    state.reply = (url, verb) => {
      if (verb === method) return {};
      return new Promise(resolve => { release = resolve; });
    };
    if (method === 'POST') {
      find('#mcpAdd').click();
      await connect(setup);
    } else {
      find('.mcp-body input').click();
      await flush();
    }
    expect(state.sent.map(request => request.method)).toEqual([method]);
    expect(release).toBeTypeOf('function');
    state.reply = () => null;
    w.auth.currentUser = {uid: 'other', getIdToken: async () => 'other-token'};
    w.App.mcpAccount = 'other';
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    state.servers = [server('b', {name: 'Other'})];
    await form(setup);
    const replacement = find('.mcp-form');
    w.fetch.mockClear();
    release(method === 'POST' ? {servers: [server('c')]} : server('a', {default: true}));
    await flush();
    expect(w.fetch).not.toHaveBeenCalled();
    expect(find('.mcp-form')).toBe(replacement);
    expect(find('.mcp-form [role=status]').textContent).toBe('');
    expect(find('#mcpList').childElementCount).toBe(1);
    expect(find('.mcp-server').dataset.server).toBe(server('b').id);
    expect(state.toasts).toEqual([]);
  });

  it('keeps an added row intact when an older focus read omits it', async () => {
    const setup = await form(boot());
    const {state, find} = setup;
    const release = await holdFocus(setup);
    state.servers = [server('b')];
    state.reply = (url, method) => method === 'POST' ? state.servers[0] : null;
    await connect(setup);
    const added = find('.mcp-server');
    release({servers: []});
    await flush();
    expect(find('.mcp-server')).toBe(added);
    expect(added.open).toBe(true);
  });

  it('accepts only the post-add snapshot while both initial reads are pending', async () => {
    const setup = boot();
    const {window: w, state, find} = setup;
    const reads = [];
    state.reply = (url, method) => method === 'POST' ? server('a') :
      new Promise(resolve => reads.push(resolve));
    const initial = w.App.agentMcp.load();
    w.App.agentMcp.load();
    await flush();
    expect(reads).toHaveLength(1);
    find('#mcpAdd').click();
    await connect(setup);
    expect(reads).toHaveLength(2);
    reads[0]({servers: [server('c')]});
    await initial;
    reads[1]({servers: [server('a'), server('b')]});
    await flush();
    const ids = [...find('#mcpList').children].map(row => row.dataset.server);
    expect(ids.sort()).toEqual([server('a').id, server('b').id]);
  });

  it('cannot restore a server added and removed while the initial list was loading', async () => {
    const setup = boot();
    const {window: w, state, find, press} = setup;
    let release;
    state.reply = () => new Promise(resolve => { release = resolve; });
    const initial = w.App.agentMcp.load();
    await flush();
    find('#mcpAdd').click();
    state.servers = [server('a'), server('b')];
    state.reply = (url, method) => method === 'POST' ? state.servers[0] : null;
    await connect(setup);
    await press('Remove');
    release({servers: state.servers});
    await initial;
    expect([...find('#mcpList').children].map(row => row.dataset.server)).toEqual([server('b').id]);
  });

  it('drops the first of two focus reads before it can confirm an obsolete attempt', async () => {
    const setup = await form(boot());
    const {state, press, find} = setup;
    state.reply = () => ({attempt: 'first', url: URL_THERE});
    await press('Linear');
    const release = await holdFocus(setup);
    state.channel.onmessage({data: 'signed-in'});
    release({servers: [server('a', {attempt: 'first'})]});
    await flush();
    expect(state.toasts).toEqual([]);
    expect(find('.mcp-form')).not.toBeNull();
    expect(find('.mcp-server')).toBeNull();
  });

  it('drops a completed read if its owner changes between the API check and rendering', async () => {
    const {window: w, state, find} = boot();
    await w.App.agentMcp.load();
    state.reply = () => ({
      get servers() {
        w.auth.currentUser = {uid: 'other', getIdToken: async () => 'other-token'};
        w.App.mcpAccount = 'other';
        w.App.agentMcp.sync();
        return [server('a')];
      },
    });
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('.mcp-server')).toBeNull();
    state.reply = () => null;
    state.servers = [server('b')];
    await w.App.agentMcp.load();
    expect(find('.mcp-server').dataset.server).toBe(server('b').id);
  });

  it.each([
    ['POST', false], ['POST', true], ['DELETE', false], ['DELETE', true],
  ])('reconciles a late %s with reopened settings (response lost: %s)', async (method, lost) => {
    const setup = boot();
    const {window: w, state, find, press} = setup;
    const a = server('a');
    if (method === 'DELETE') state.servers = [a];
    await w.App.agentMcp.load();
    let release;
    state.reply = (url, verb) => verb === method ? new Promise(resolve => { release = resolve; }) : null;
    if (method === 'DELETE') {
      find('.mcp-server').open = true;
      await flush();
      await press('Remove');
    } else {
      find('#mcpAdd').click();
      await connect(setup);
    }
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    await form(setup);
    const replacement = find('.mcp-form');
    state.servers = method === 'POST' ? [a] : [];
    release(lost ? Promise.reject(new TypeError('Failed to fetch')) : method === 'POST' ? a : {removed: true});
    await flush();
    expect([...find('#mcpList').children].map(row => row.dataset.server)).toEqual(state.servers.map(s => s.id));
    expect(find('.mcp-form')).toBe(replacement);
    expect(state.toasts).toEqual([]);
    expect(state.sent.map(request => request.method)).toEqual([method]);
  });

  it('keeps the reopened list loading when a detached focus read finishes first', async () => {
    const setup = boot();
    const {window: w, state, find} = setup;
    await w.App.agentMcp.load();
    const release = await holdFocus(setup);
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    let finish;
    state.reply = () => new Promise(resolve => { finish = resolve; });
    const reopened = w.App.agentMcp.load();
    await flush();
    release({servers: [server('a')]});
    await flush();
    finish({servers: [server('b')]});
    await reopened;
    expect([...find('#mcpList').children].map(row => row.dataset.server)).toEqual([server('b').id]);
  });

  it('keeps refreshing after a late initial failure overlaps a successful return', async () => {
    const {window: w, state, find} = boot();
    let release;
    state.reply = () => new Promise(resolve => { release = resolve; });
    const initial = w.App.agentMcp.load();
    await flush();
    state.reply = () => null;
    state.servers = [server('a', {attempt: 'first'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('.mcp-server')).not.toBeNull();
    release({detail: 'Unavailable'});
    await initial;
    expect(find('#mcpStatus').textContent).toBe('');
    state.servers = [server('a', {attempt: 'first', sign_in: 'expired'})];
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('#mcpList [data-mcp-sign-in]')).not.toBeNull();
    expect(find('#mcpStatus').textContent).toBe('');
    expect(state.toasts).toEqual([]);
  });

  it('retries a failed initial read when the popup finishes after Cancel', async () => {
    const {window: w, state, find, press} = await form(boot());
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await press('Linear');
    await press('Cancel');
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    state.reply = () => ({detail: 'Unavailable'});
    await w.App.agentMcp.load();
    expect(find('#mcpStatus').textContent).toBe('Unavailable');
    state.reply = () => null;
    state.servers = [server('a', {attempt: 'first'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('.mcp-server')?.dataset.server).toBe('a'.repeat(32));
    expect(find('#mcpStatus').textContent).toBe('');
    expect(state.toasts).toEqual([]);
  });

  it('never applies an earlier focus read to a reopened list', async () => {
    const {window: w, state, find, press} = await form(boot());
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await press('Linear');
    let release;
    state.reply = () => new Promise(resolve => { release = resolve; });
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    const previous = find('#mcpList');
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    state.reply = () => null;
    state.servers = [server('a', {attempt: 'first'})];
    await w.App.agentMcp.load();
    release({servers: [server('a', {sign_in: 'expired'})]});
    await flush();
    expect(previous.childElementCount).toBe(0);
    expect(find('#mcpList [data-mcp-sign-in]')).toBeNull();
    expect(state.toasts).toEqual([]);
  });

  it('only closes the initiating form when two devices finish in reverse order', async () => {
    const first = await form(boot()), second = await form(boot());
    for (const [device, service] of [[first, 'Linear'], [second, 'Notion']]) {
      device.window.auth.currentUser.email = 'owner@example.test';
      device.state.reply = url => url.endsWith('/oauth/start') ? {url: URL_THERE, attempt: service} : null;
      await device.press(service);
      const note = device.find('.mcp-form').textContent;
      expect(note).toContain('owner@example.test');
      expect(note).toContain('signing in to ' + service);
    }
    const connected = server('d', {name: 'Notion', attempt: 'Notion'});
    for (const device of [first, second]) {
      device.state.servers = [connected];
      device.window.dispatchEvent(new device.window.Event('focus'));
    }
    await flush();
    expect(second.state.toasts).toEqual(['Connected.']);
    expect(second.find('.mcp-form')).toBeNull();
    expect(first.state.toasts).toEqual([]);
    expect(first.find('.mcp-form').textContent).toContain('signing in to Linear');
    await first.press('Cancel');
    expect(first.find('.mcp-server').textContent).toContain('Notion');
    expect(first.state.sent).toHaveLength(1);
  });

  it('keeps waiting for A after B succeeds and never changes chat selections', async () => {
    const {window: w, find, state} = boot();
    const a = server('a', {name: 'A', sign_in: 'expired'}), b = server('b', {name: 'B', sign_in: 'expired'});
    state.servers = [a, b];
    state.reply = (url, method, body) => url.endsWith('/oauth/start') ? {url: URL_THERE, attempt: body.id} : null;
    find('#attachMcpOption').click();
    await flush();
    const again = id => find('[data-mcp-sign-in="' + id + '"]');
    again(a.id).click();
    again(b.id).click();
    await flush();
    expect(state.sent).toHaveLength(2);
    state.servers = [a, {...b, sign_in: '', attempt: b.id}];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(again(a.id)).not.toBeNull();
    expect(again(b.id)).toBeNull();
    expect(find('#mcpDialog').textContent).toContain('signing in to A');
    expect(find('#mcpDialog').textContent).not.toContain('signing in to B');
    state.servers[0] = {...a, sign_in: '', attempt: a.id};
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(again(a.id)).toBeNull();
    expect(state.toasts).toEqual(['Connected.', 'Connected.']);
    expect(state.sent).toHaveLength(2);
    expect(find('#mcpDialog input').checked).toBe(false);
  });

  it('never reports a previous chat’s sign-in in the current dialog', async () => {
    const {window: w, find, state, press} = boot();
    let chatId = 'c'.repeat(32);
    w.App.runRegistry = {getSelectedConversationIdentity: () => ({chatId})};
    state.servers = [server('e', {sign_in: 'expired'})];
    state.reply = url => url.endsWith('/oauth/start') ? {url: URL_THERE, attempt: 'first'} : null;
    find('#attachMcpOption').click();
    await flush();
    await press('Sign in again');
    chatId = 'f'.repeat(32);
    state.servers = [server('e', {attempt: 'first'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(state.toasts).toEqual([]);
    expect(state.sent).toHaveLength(1);
    expect(find('#mcpDialog input').checked).toBe(false);
  });

  it('keeps a second sign-in for the same chat button pending when the first one returns', async () => {
    const {state, find, press} = boot();
    state.servers = [server('e', {sign_in: 'expired'})];
    state.reply = url => url.endsWith('/oauth/start') ? {url: URL_THERE, attempt: String(state.sent.length)} : null;
    find('#attachMcpOption').click();
    await flush();
    await press('Sign in again');
    await press('Sign in again');
    state.servers = [server('e', {attempt: '1'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('#mcpDialog [data-mcp-sign-in]')).not.toBeNull();
    expect(state.toasts).toEqual([]);
    state.servers = [server('e', {attempt: '2'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(find('#mcpDialog [data-mcp-sign-in]')).toBeNull();
    expect(state.toasts).toEqual(['Connected.']);
  });

  it.each([{servers: []}, {detail: 'Unavailable'}])('reads again for a callback overlapping focus (%j)', async early => {
    const setup = await form(boot());
    const {window: w, state, press, find} = setup;
    let release;
    state.reply = url => url.endsWith('/oauth/start') ? {url: URL_THERE, attempt: 'first'} : null;
    await press('Linear');
    state.reply = () => new Promise(resolve => { release = resolve; });
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    state.reply = () => null;
    state.servers = [server('a', {attempt: 'first'})];
    state.channel.onmessage({data: 'signed-in'});
    release(early);
    await flush();
    expect(state.toasts).toEqual(['Connected.']);
    expect(find('.mcp-form')).toBeNull();
  });

  it('keeps a different form and ignores the old success after an account switch', async () => {
    const {window: w, state, press, find} = await form(boot());
    state.reply = url => url.endsWith('/oauth/start') ? {url: URL_THERE, attempt: 'first'} : null;
    await press('Linear');
    let release;
    state.reply = () => new Promise(resolve => { release = resolve; });
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    state.reply = () => null;
    w.auth.currentUser = {uid: 'other', getIdToken: async () => 'other-token'};
    w.App.mcpAccount = 'other';
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    await w.App.agentMcp.load();
    find('#mcpAdd').click();
    release({servers: [server('a', {attempt: 'first'})]});
    await flush();
    expect(find('.mcp-server')).toBeNull();
    state.servers = [server('b', {attempt: 'other'})];
    state.channel.onmessage({data: 'signed-in'});
    await flush();
    expect(w.fetch.mock.calls.at(-1)[1].headers.Authorization).toBe('Bearer other-token');
    expect(find('.mcp-form')).not.toBeNull();
    expect([...find('#mcpList').children].map(row => row.dataset.server)).toEqual(['b'.repeat(32)]);
    expect(state.toasts).toEqual([]);
  });

  it('ignores a Safari answer after logout even if the same account has signed back in', async () => {
    let finish;
    const native = {can: () => true, webSignIn: () => new Promise(resolve => { finish = resolve; })};
    const setup = await form(boot({native}));
    const {window: w, state, find, press} = setup;
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'old', url: URL_THERE.replace('=x', '=app.c3RhdGU')} : null;
    await press('Linear');
    const user = w.auth.currentUser;
    w.auth.currentUser = null;
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    w.auth.currentUser = user;
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    state.servers = [server('b', {attempt: 'current'})];
    await form(setup);
    const replacement = find('.mcp-form');
    w.fetch.mockClear();
    finish(RETURNED);
    await flush();
    expect(w.fetch).not.toHaveBeenCalled();
    expect(find('.mcp-server').dataset.server).toBe(server('b').id);
    expect(find('.mcp-form')).toBe(replacement);
    expect(state.toasts).toEqual([]);
  });

  it('does not redeem another sheet’s answer in the app', async () => {
    const native = {can: () => true, webSignIn: async () => RETURNED};
    const {state, press, find} = await form(boot({native}));
    state.reply = () => ({url: URL_THERE, attempt: 'wrong'});
    await press('Todoist');
    expect(state.sent).toHaveLength(1);
    expect(find('.mcp-form [role=status]').textContent).toContain('Try again');
    expect(state.toasts).toEqual([]);
  });

  const ASK = {at: 'login.example', to: 'tools.example', foreign: true, unnamed: false};
  async function asking(options, ask = ASK) {
    const setup = await form(boot(options));
    setup.state.reply = (url, method) => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE, ask}
      : method === 'POST' ? {needs: 'sign_in'} : null;
    await connect(setup);
    return setup;
  }

  it('asks before the page opens where only the person can tell who gets the access', async () => {
    const setup = await asking();
    const {window: w, state, popup, press, find} = setup;
    w.App.confirm.mockImplementation(async () => {
      expect(popup.close).toHaveBeenCalledTimes(1);
      expect(popup.location.href).toBe('about:blank');
      return true;
    });
    await press('Sign in');
    const [{title, body}] = w.App.confirm.mock.calls[0];
    expect(title).toContain('tools.example');
    expect(body).toContain('login.example');
    expect(body).not.toContain('another service');
    expect(w.open).toHaveBeenCalledTimes(2);
    expect(popup.opener).toBeNull();
    expect(popup.location.href).toBe(URL_THERE);
    expect(state.sent.filter(({url}) => url.endsWith('/start'))).toHaveLength(1);

    const no = await asking({}, {...ASK, foreign: false, unnamed: true});
    no.window.App.confirm.mockResolvedValue(false);
    await no.press('Sign in');
    expect(no.window.App.confirm.mock.calls[0][0].body).toMatch(/^If another service/);
    expect(no.window.open).toHaveBeenCalledTimes(1);
    expect(no.popup.location.href).toBe('about:blank');
    expect(no.find('.mcp-form [role=status]').textContent).toBe('');
    expect(find('.mcp-form')).not.toBeNull();
  });

  it('does not open a second window when settings closed while awaiting consent', async () => {
    const {window: w, state, popup, find, press} = await asking();
    let agree;
    w.App.confirm.mockImplementation(() => new Promise(resolve => { agree = resolve; }));
    await press('Sign in');
    expect(popup.close).toHaveBeenCalledOnce();
    find('#systemPromptModal').open = false;
    agree(true);
    await flush();
    expect(w.open).toHaveBeenCalledOnce();
    expect(popup.location.href).toBe('about:blank');
    expect(state.sent.filter(request => request.url.endsWith('/start'))).toHaveLength(1);
  });

  it('takes this tab when the second window is blocked, if the server still says the same', async () => {
    for (const same of [true, false]) {
      const setup = await asking();
      const {window: w, state, popup, press, find} = setup;
      w.open.mockReturnValueOnce(popup).mockReturnValue(null);
      const reply = state.reply;
      state.reply = (url, method, body) => body?.mode === 'page' && !same
        ? {attempt: 'first', url: URL_THERE, ask: {...ASK, at: 'other.example'}} : reply(url, method, body);
      await press('Sign in');
      expect(state.sent.filter(({url}) => url.endsWith('/start')).map(({body}) => body.mode)).toEqual(['window', 'page']);
      expect(w.sessionStorage.getItem('consens.mcpSignIn')).toBe(same ? 'owner' : null);
      if (!same) expect(find('.mcp-form [role=status]').textContent).toContain('Try again');
    }
  });

  it('does not ask about the services it offers itself', async () => {
    const setup = await form(boot());
    setup.state.reply = url => url.endsWith('/oauth/start')
      ? {attempt: 'first', url: URL_THERE, ask: {...ASK, to: 'mcp.linear.app', unnamed: true}} : null;
    await setup.press('Linear');
    expect(setup.window.App.confirm).not.toHaveBeenCalled();
    expect(setup.popup.location.href).toBe(URL_THERE);
  });

  it('leaves no open sign-in to whoever uses this browser next', async () => {
    const {window: w, state} = boot();
    const drops = () => state.sent.filter(({method, url}) => method === 'DELETE' && url === '/agent/mcp/oauth').length;
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    expect(drops()).toBe(0);
    w.auth.currentUser = null;
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    expect(drops()).toBe(1);
  });

  it('notices on return even where no message arrives', async () => {
    const setup = await form(boot());
    const {window: w, find, state, press} = setup;
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await press('Notion');
    expect(state.sent).toEqual([{method: 'POST', url: '/agent/mcp/oauth/start',
      body: {name: 'Notion', address: 'https://mcp.notion.com/mcp', mode: 'window'}}]);
    state.servers = [server('c', {name: 'Notion', host: 'mcp.notion.com', attempt: 'first'})];
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('.mcp-server').textContent).toContain('Notion');
    find('#mcpAdd').click();
    expect([...setup.document.querySelectorAll('.mcp-service')].map(b => b.textContent)).not.toContain('Notion');
  });

  it('connects a service without a sign-in at once', async () => {
    const setup = await form(boot());
    setup.state.reply = (url, method) => method === 'POST' ? server('d') : null;
    await setup.press('Microsoft Learn');
    expect(setup.window.open).not.toHaveBeenCalled();
    expect(setup.state.sent[0].url).toBe('/agent/mcp');
    expect(setup.find('.mcp-server')).not.toBeNull();
  });

  it('says why a sign-in did not start and closes its window', async () => {
    const setup = await form(boot());
    setup.state.reply = url => url.endsWith('/oauth/start') ? {detail: 'It only takes a key.'} : null;
    await setup.press('Linear');
    expect(setup.popup.close).toHaveBeenCalled();
    expect(setup.find('.mcp-form [role=status]').textContent).toBe('It only takes a key.');
    expect(setup.find('.mcp-form').inert).toBe(false);
  });

  it('closes the window when the account changes meanwhile', async () => {
    const setup = await form(boot());
    const {window: w, state, popup, press} = setup;
    state.reply = async url => {
      if (!url.endsWith('/oauth/start')) return null;
      w.auth.currentUser = {uid: 'other', getIdToken: async () => 'other-token'};
      w.App.mcpAccount = 'other';
      w.dispatchEvent(new w.Event('consensio:auth-state'));
      return {attempt: 'first', url: URL_THERE};
    };
    await press('Linear');
    expect(popup.close).toHaveBeenCalled();
    expect(popup.location.href).toBe('about:blank');
  });

  it('offers a fresh sign-in for one that ran out, and in the chat too', async () => {
    const setup = boot();
    const {window: w, find, state, popup, press} = setup;
    state.servers = [server('e', {sign_in: 'expired'})];
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    find('#attachMcpOption').click();
    await flush();
    expect(find('#mcpDialog').textContent).toContain('Sign in again');
    await press('Sign in again');
    expect(state.sent[0].body).toEqual({id: 'e'.repeat(32), mode: 'window'});
    expect(popup.location.href).toBe(URL_THERE);
    state.servers = [server('e', {attempt: 'first'})];
    w.dispatchEvent(new w.Event('focus'));
    await flush();
    expect(find('#mcpDialog').textContent).not.toContain('Sign in again');
    expect(state.toasts).toEqual(['Connected.']);
  });

  it('shows a sign-in that ran out while its settings were open', async () => {
    const setup = boot();
    const {window: w, find, state, press} = setup;
    state.servers = [server('f')];
    await w.App.agentMcp.load();
    find('.mcp-server').open = true;
    await flush();
    expect(find('#mcpList').textContent).not.toContain('Sign in again');
    state.reply = url => {
      if (!url.endsWith('/test')) return null;
      state.servers = [server('f', {sign_in: 'expired'})];
      return {detail: 'The sign-in to this server has expired.'};
    };
    await press('Test connection');
    await flush();
    expect(find('#mcpList summary').textContent).toContain('Sign in again');
    expect(find('#mcpList .mcp-body').textContent).toContain('The sign-in has expired.');
  });

  it('leaves in the same tab without a window and opens the settings on return', async () => {
    const setup = await form(boot({blocked: true}));
    const {window: w, state} = setup;
    state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await setup.press('Linear');
    expect(state.sent[0].body.mode).toBe('page');
    expect(w.sessionStorage.getItem('consens.mcpSignIn')).toBe('owner');

    const installed = await form(boot({standalone: true}));
    installed.state.reply = state.reply;
    await installed.press('Linear');
    expect(installed.window.open).not.toHaveBeenCalled();
    expect(installed.state.sent[0].body.mode).toBe('page');

    const back = boot({left: 'owner'});
    expect(back.window.App.openSettings).toHaveBeenCalledTimes(1);
    back.window.App.agentMcp.sync();
    expect(back.window.App.openSettings).toHaveBeenCalledTimes(1);
    expect(boot({left: 'someone'}).window.App.openSettings).not.toHaveBeenCalled();
  });

  it("uses Safari's sheet in the app and redeems the answer itself", async () => {
    const native = {can: name => name === 'web-sign-in', webSignIn: vi.fn(async () => RETURNED + '&more=no')};
    const setup = await form(boot({native}));
    const {window: w, find, state, press} = setup;
    state.reply = url => {
      if (url.endsWith('/oauth/start')) return {attempt: 'first', url: URL_THERE.replace('=x', '=app.c3RhdGU')};
      if (!url.endsWith('/oauth/finish')) return null;
      state.servers = [server('9', {attempt: 'first'})];
      return {id: '9'.repeat(32), mode: 'app'};
    };
    await press('Todoist');
    expect(w.open).not.toHaveBeenCalled();
    expect(native.webSignIn).toHaveBeenCalledWith(URL_THERE.replace('=x', '=app.c3RhdGU'));
    expect(state.sent[1]).toEqual({method: 'POST', url: '/agent/mcp/oauth/finish',
      body: {state: 'app.c3RhdGU', code: 'Y29kZQ'}});
    expect(find('.mcp-server')).not.toBeNull();
    expect(state.toasts).toEqual(['Connected.']);
  });

  it('says so when the sheet was closed, or the app is too old for it', async () => {
    const closed = await form(boot({native: {can: () => true,
      webSignIn: async () => { throw Object.assign(new Error(''), {code: 'cancelled'}); }}}));
    closed.state.reply = url => url.endsWith('/oauth/start') ? {attempt: 'first', url: URL_THERE} : null;
    await closed.press('Todoist');
    expect(closed.find('.mcp-form [role=status]').textContent).toBe('You didn’t finish signing in.');

    const old = await form(boot({native: {can: () => false}}));
    await old.press('Todoist');
    expect(old.find('.mcp-form [role=status]').textContent).toContain('Update the app');
    expect(old.state.sent).toEqual([]);
    expect(old.window.open).not.toHaveBeenCalled();
  });

  it('tells the person when the service did not end the access', async () => {
    const setup = boot();
    setup.state.servers = [server('8')];
    await setup.window.App.agentMcp.load();
    setup.find('.mcp-server').open = true;
    await flush();
    setup.state.reply = (url, method) => method === 'DELETE' ? {removed: true, revoked: false} : null;
    await setup.press('Remove');
    await flush();
    expect(setup.find('.mcp-server')).toBeNull();
    expect(setup.state.toasts[0]).toContain('end its access there');
  });
});
