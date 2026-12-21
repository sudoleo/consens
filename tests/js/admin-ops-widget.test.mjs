/**
 * The admin page's "iPhone widget" (static/js/admin-ops-widget.js): inside
 * the iPhone app it mints a token and hands it to the app; a token the app
 * did not keep is revoked at once. Everywhere the tokens can be revoked, and
 * the one this iPhone holds is marked by the id the app reports.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { ROOT } from './helpers/appWindow.mjs';

const ID = 'a'.repeat(64);
const OLD = 'b'.repeat(64);
const TOKEN = `cns_ops_${'x'.repeat(43)}`;
let dom;
afterEach(() => dom?.window.close());

function boot(request, native) {
  dom = new JSDOM(readFileSync(path.join(ROOT, 'templates/admin.html'), 'utf8'), { runScripts: 'outside-only' });
  const source = readFileSync(path.join(ROOT, 'static/js/admin-ops-widget.js'), 'utf8').replace('export function', 'function');
  dom.window.eval(`${source}\nwindow.createOpsWidgetPanel = createOpsWidgetPanel;`);
  dom.window.confirm = vi.fn(() => true);
  const d = dom.window.document;
  return { d, panel: dom.window.createOpsWidgetPanel(request, native) };
}

// The server: tokens by id, as the admin routes answer.
function server(tokens = []) {
  const stored = new Map(tokens.map(token => [token.id, token]));
  const request = vi.fn(async (method, url, body) => {
    if (method === 'GET') return { tokens: [...stored.values()] };
    if (method === 'POST') {
      const token = { id: ID, label: body.label, created_at: '2026-12-21T15:00:00+00:00', last_used_at: null };
      stored.set(ID, token);
      return { ...token, token: TOKEN };
    }
    if (method === 'DELETE') {
      stored.delete(decodeURIComponent(url.split('/').pop()));
      return { status: 'success' };
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  return { request, stored };
}

// The app's side of "widget-access" (native-bridge.js widgetAccess).
function phone(state, { connect } = {}) {
  const calls = [];
  return {
    calls,
    can: name => name === 'widget-access',
    widgetAccess: vi.fn(async message => {
      calls.push(message);
      if (message.action === 'status') return { ok: true, ...state };
      if (message.action === 'connect') return connect ? connect(message) : { ok: true, connected: true, tokenId: ID };
      return { ok: true, connected: false };
    }),
  };
}

const text = d => ({
  state: d.getElementById('opsWidgetState').textContent,
  status: d.getElementById('opsWidgetStatus').textContent,
  connect: !d.getElementById('opsWidgetConnectBtn').hidden,
  disconnect: !d.getElementById('opsWidgetDisconnectBtn').hidden,
  rows: [...d.querySelectorAll('#opsWidgetTokens .admin-row')].map(row => row.textContent),
});

describe('in a browser', () => {
  it('says where the widget is connected and only revokes', async () => {
    const { request } = server();
    const { d, panel } = boot(request, null);
    await panel.setUser('admin');
    expect(text(d)).toMatchObject({ connect: false, disconnect: false, rows: [] });
    expect(text(d).state).toBe('The widget is connected from inside the consens iPhone app: open this page there.');
  });

  it('lists the tokens with their use and revokes one', async () => {
    const { request, stored } = server([{ id: OLD, label: 'iPhone widget', created_at: '2026-12-01T09:00:00Z',
      last_used_at: '2026-12-21T14:00:00Z' }]);
    // An app without the capability is a browser here.
    const { d, panel } = boot(request, { can: () => false, widgetAccess: vi.fn() });
    await panel.setUser('admin');
    const view = text(d);
    expect(view.state).toBe('');
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]).toContain('Created 1 Dec');
    expect(view.rows[0]).not.toContain('This iPhone');
    d.querySelector('#opsWidgetTokens button').click();
    await vi.waitFor(() => expect(text(d).status).toBe('iPhone widget revoked.'));
    expect(stored.size).toBe(0);
    expect(text(d).rows).toEqual([]);
  });
});

describe('in the iPhone app', () => {
  it('mints a token, hands it to the app and marks this iPhone', async () => {
    const { request } = server();
    const native = phone({ connected: false });
    const { d, panel } = boot(request, native);
    await panel.setUser('admin');
    expect(text(d)).toMatchObject({ connect: true, disconnect: false });
    d.getElementById('opsWidgetConnectBtn').click();
    await vi.waitFor(() => expect(text(d).status).toContain('The widget shows on this iPhone'));
    expect(request.mock.calls[1]).toEqual(['POST', '/api/admin/ops-tokens', { label: 'iPhone widget' }]);
    expect(native.calls[1]).toEqual({ action: 'connect', token: TOKEN });
    const view = text(d);
    expect(view).toMatchObject({ connect: false, disconnect: true, state: 'Connected on this iPhone.' });
    expect(view.rows[0]).toContain('This iPhone');
    // The token never lands in the page.
    expect(d.body.innerHTML).not.toContain(TOKEN);
  });

  it.each([
    ['refuses it', () => { const error = new Error(''); error.code = 'failed'; throw error; }],
    ['reports another token', () => ({ ok: true, connected: true, tokenId: OLD })],
    ['says it is not connected', () => ({ ok: true, connected: false })],
  ])('revokes the minted token at once when the app %s', async (_how, connect) => {
    const { request, stored } = server();
    const { d, panel } = boot(request, phone({ connected: false }, { connect }));
    await panel.setUser('admin');
    d.getElementById('opsWidgetConnectBtn').click();
    await vi.waitFor(() => expect(text(d).status).toBe('This iPhone could not keep the widget’s access. Try again.'));
    expect(request.mock.calls.map(([method, url]) => `${method} ${url}`)).toContain(`DELETE /api/admin/ops-tokens/${ID}`);
    expect(stored.size).toBe(0);
    expect(text(d)).toMatchObject({ connect: true, rows: [] });
  });

  it('disconnects: the app lets go and the server revokes its token', async () => {
    const { request, stored } = server([{ id: ID, label: 'iPhone widget', created_at: null, last_used_at: null }]);
    const native = phone({ connected: true, tokenId: ID });
    const { d, panel } = boot(request, native);
    await panel.setUser('admin');
    expect(text(d)).toMatchObject({ connect: false, disconnect: true, state: 'Connected on this iPhone.' });
    d.getElementById('opsWidgetDisconnectBtn').click();
    await vi.waitFor(() => expect(text(d).status).toBe('The widget on this iPhone is disconnected.'));
    expect(native.calls.at(-1)).toEqual({ action: 'disconnect' });
    expect(stored.size).toBe(0);
    expect(text(d)).toMatchObject({ connect: true, disconnect: false, rows: [] });
  });

  it('revoking this iPhone\'s token from the list disconnects it too', async () => {
    const { request, stored } = server([{ id: ID, label: 'iPhone widget', created_at: null, last_used_at: null }]);
    const native = phone({ connected: true, tokenId: ID });
    const { d, panel } = boot(request, native);
    await panel.setUser('admin');
    d.querySelector('#opsWidgetTokens button').click();
    await vi.waitFor(() => expect(text(d).status).toBe('iPhone widget revoked.'));
    expect(native.calls.at(-1)).toEqual({ action: 'disconnect' });
    expect(stored.size).toBe(0);
  });

  it('offers to connect again when this iPhone holds a token the server no longer knows', async () => {
    const { request } = server([]);
    const { d, panel } = boot(request, phone({ connected: true, tokenId: OLD }));
    await panel.setUser('admin');
    expect(text(d)).toMatchObject({ connect: true, disconnect: false,
      state: 'The widget on this iPhone lost its access. Show it again to reconnect.' });
  });

  it('forgets an old account\'s answers', async () => {
    let finish;
    const { request } = server([{ id: ID, label: 'Theirs', created_at: null, last_used_at: null }]);
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { d, panel } = boot(request, null);
    const pending = panel.setUser('first');
    panel.setUser(null);
    finish({ tokens: [{ id: ID, label: 'Theirs', created_at: null, last_used_at: null }] });
    await pending;
    expect(text(d).rows).toEqual([]);
  });
});
