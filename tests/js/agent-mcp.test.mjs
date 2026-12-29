import {describe, it, expect, vi} from 'vitest';
import {loadScripts} from './helpers/appWindow.mjs';

const BODY = '<button id="attachTrigger"></button><button id="attachMcpOption" hidden></button>' +
  '<dialog id="systemPromptModal"><div id="mcpGroup"><div id="mcpSettings" hidden><div id="mcpList"></div>' +
  '<button id="mcpAdd"></button><div id="mcpStatus"></div></div></div></dialog>';
const flush = () => new Promise(resolve => setTimeout(resolve, 10));

function boot() {
  const state = {google:false, id:'', chat:'', refused:false, servers:[], selected:[], writes:[]};
  const server = {id:'a'.repeat(32), name:'<img src=x>', host:'example.org', default:true, tools:[
    {name:'post', title:'Send <b>email</b>', description:'A message', right:'ask', hash:'c'.repeat(64)}]};
  const app = loadScripts(['static/js/dictated-text.js', 'static/js/composer-drafts.js', 'static/js/agent-mcp-sign-in.js', 'static/js/agent-mcp-account.js', 'static/js/agent-mcp.js'], {body:BODY, before(w) {
    w.auth = {currentUser:{uid:'owner', getIdToken:async () => 'firebase-token'}};
    w.App = {mcpAccount:'owner', agentGoogle:{agentActive:() => true, usesGoogle:() => state.google},
      runRegistry:{getSelectedConversationIdentity:() => ({chatId:state.chat})}, closeIcon:() => '',
      modalDialog:{bind:(d, opts) => {d.onDone = opts.onClose;}, open:d => {d.open = true;},
        close:d => {d.open = false; d.onDone();}}, confirm:async () => true};
    w.HTMLElement.prototype.scrollIntoView = vi.fn();
    w.fetch = vi.fn(async (url, opts) => {
      const body = opts.body && JSON.parse(opts.body);
      if (opts.method !== 'GET') state.writes.push({url, body});
      if (state.refused) return {ok:false, status:422, json:async () => ({detail:'The server refused the key.'})};
      if (opts.method === 'POST' && url === '/agent/mcp') state.servers = [server];
      if (opts.method === 'PUT') state.selected = body.ids;
      return {ok:true, json:async () => opts.method === 'GET' && !url.includes(server.id)
        ? {servers:state.servers, selected:state.selected} : server};
    });
  }});
  return {...app, state, server, api:app.window.App.agentMcp, find:s => app.document.querySelector(s)};
}

describe('Your tools', () => {
  it('keeps new-chat choices independent of saved and temporary chats and clears them on logout', async () => {
    const {window:w, state, server, api, find} = boot();
    state.servers = [server];
    expect(w.fetch).not.toHaveBeenCalled();
    const open = async () => {find('#attachMcpOption').click(); await flush();};
    const done = async () => {find('#mcpDialog .btn').click(); await flush();};
    await open();
    expect(find('#mcpDialog input').checked).toBe(true);
    find('#mcpDialog input').click();
    await done();
    expect(api.draft(false)).toEqual([]);
    expect(api.draft(true)).toBeUndefined();
    expect(w.App.composerDrafts.waiting()).toBe(true);
    state.chat = 'b'.repeat(32);
    await open();
    expect(find('#mcpDialog input').checked).toBe(false);
    find('#mcpDialog input').click();
    await done();
    expect(state.writes).toEqual([{url:'/agent/mcp/chats/' + state.chat, body:{ids:[server.id]}}]);
    expect(api.forEdit(state.chat)).toEqual([server.id]);
    state.google = true;
    w.dispatchEvent(new w.Event('consensio:agent-actions-change'));
    expect(api.forEdit(state.chat)).toEqual([]);
    expect(find('#attachMcpOption').hidden).toBe(true);
    state.google = false;
    w.auth.currentUser = null;
    w.dispatchEvent(new w.Event('consensio:auth-state'));
    expect(find('#mcpSettings').hidden).toBe(true);
    w.auth.currentUser = {uid:'owner'};
    api.sync();
    expect(api.draft(false)).toBeUndefined();
    expect(api.forEdit(state.chat)).toEqual([]);
    expect(w.App.composerDrafts.waiting()).toBe(false);
  });

  it('sends a key only on add, binds changes to the displayed hash and renders names as text', async () => {
    const {window:w, api, find, server, state} = boot();
    await api.load();
    find('#mcpAdd').click();
    find('.mcp-form input[type=text]').value = 'Studio';
    find('input[type=url]').value = 'https://faß.de/mcp';
    [...find('.mcp-form').querySelectorAll('button')].find(b => b.textContent === 'Use a key').click();
    find('input[type=password]').value = 'private-test';
    find('.mcp-form button[type=submit]').click();
    await flush();
    expect(find('input[type=password]')).toBeNull();
    expect(state.writes[0].body.address).toBe('https://xn--fa-hia.de/mcp');
    expect(find('#mcpList img, #mcpList b')).toBeNull();
    expect(find('#mcpList').textContent).toContain(server.name);
    const select = find('select');
    expect(select.value).toBe('ask');
    select.value = 'off';
    select.dispatchEvent(new w.Event('change'));
    await flush();
    expect(state.writes[1].body).toEqual({tool:'post', digest:server.tools[0].hash, right:'off'});
    expect(JSON.stringify(state.writes.slice(1))).not.toContain('private-test');
    state.refused = true;
    select.value = 'allow';
    select.dispatchEvent(new w.Event('change'));
    await flush();
    expect(select.value).toBe('off');
    expect(find('#mcpList').textContent).toContain('The server refused the key.');
    state.refused = false;
    find('.mcp-actions button:last-child').click();
    await flush();
    expect(find('.mcp-server')).toBeNull();
  });

  it('refreshes changed rights, saves the new-chat switch and forgets an unfinished key on close', async () => {
    const {window:w, api, find, server, state} = boot();
    state.servers = [server];
    await api.load();
    find('.mcp-server').open = true;
    await flush();
    const toggle = find('.mcp-body input');
    expect(toggle.checked).toBe(true);
    toggle.click();
    await flush();
    expect(state.writes[0].body).toEqual({default:false});
    server.tools[0] = {...server.tools[0], right:'off', hash:'d'.repeat(64)};
    find('.mcp-actions button').click();
    await flush();
    expect(state.writes[1].url).toBe('/agent/mcp/' + server.id + '/test');
    expect(find('select').value).toBe('off');
    find('#mcpAdd').click();
    find('input[type=password]').value = 'unfinished';
    find('#systemPromptModal').dispatchEvent(new w.Event('close'));
    expect(find('.mcp-form')).toBeNull();
    expect(find('.mcp-server')).toBeNull();
    state.servers = [];
    await api.load();
    expect(find('.mcp-server')).toBeNull();
    expect(JSON.stringify(state.writes)).not.toContain('unfinished');
  });
});
