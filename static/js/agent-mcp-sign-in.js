// Signing in to a server under "Your tools". The page only ever learns the
// address of the service's sign-in page: the answer goes to consens' server,
// which keeps the tokens. Three ways lead there and back:
//   window  the service opens beside the app; the page it returns to redeems
//           the answer and says so on the channel 'consens-mcp'
//   page    no window (blocked, or an installed web app): this tab goes there
//           and comes back to /app
//   app     the iPhone app shows it in Safari's sheet and hands back where it
//           ended; this page, which holds the attempt's cookie, redeems it
(() => {
  'use strict';
  const App = window.App = window.App || {};
  const LEFT = 'consens.mcpSignIn';
  // As long as one attempt lives on the server.
  const PENDING_MS = 600000;

  // Official addresses that take any client without asking its maker first.
  // The proof for each stands in docs/agent-integrations.md.
  const SERVICES = Object.freeze([
    ['Notion', 'https://mcp.notion.com/mcp'],
    ['Linear', 'https://mcp.linear.app/mcp'],
    ['Todoist', 'https://ai.todoist.net/mcp'],
    ['ClickUp', 'https://mcp.clickup.com/mcp'],
    ['Granola', 'https://mcp.granola.ai/mcp'],
    ['Sentry', 'https://mcp.sentry.dev/mcp'],
    ['Microsoft Learn', 'https://learn.microsoft.com/api/mcp', 'open'],
  ].map(([name, address, open]) => Object.freeze({name, address, open: Boolean(open)})));

  let starting = false, until = 0;
  const installed = () => navigator.standalone === true ||
    Boolean(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  /** Must run inside the click that asked for it (popup blockers). Resolves
      with 'waiting' (the answer comes on its own), 'leaving' or 'done'. */
  async function start(target, api, uid) {
    if (starting) return '';
    const native = App.native, app = Boolean(native?.can('web-sign-in'));
    if (native && !app) throw new Error('Update the app to sign in here, or do it in your browser.');
    starting = true;
    let popup = null;
    try {
      if (!app && !installed()) {
        popup = window.open('about:blank', '_blank', 'popup,width=540,height=720');
        if (popup) {
          popup.document.title = 'consens';
          popup.document.body.textContent = App.t('Opening the sign-in page…');
          // Whoever runs the server must not be able to navigate this page.
          popup.opener = null;
        }
      }
      const mode = app ? 'app' : popup ? 'window' : 'page';
      const {url} = await api('/oauth/start', 'POST', {...target, mode});
      if (app) {
        const back = new URL(await native.webSignIn(url).catch(error => {
          throw new Error(error.code === 'cancelled' ? 'You didn’t finish signing in.' : 'The sign-in didn’t work. Try again.');
        })).searchParams;
        const answer = {};
        for (const key of ['state', 'code', 'iss', 'error']) if (back.has(key)) answer[key] = back.get(key);
        await api('/oauth/finish', 'POST', answer);
        return 'done';
      }
      if (popup) {
        until = Date.now() + PENDING_MS;
        popup.location.href = url;
        return 'waiting';
      }
      try { sessionStorage.setItem(LEFT, uid); } catch { /* the person opens Settings themselves */ }
      location.assign(url);
      return 'leaving';
    } catch (error) {
      popup?.close();
      throw error;
    } finally { starting = false; }
  }

  /** Once: whether this account left this tab to sign in and is back. */
  function returned(uid) {
    try {
      const left = sessionStorage.getItem(LEFT);
      if (left) sessionStorage.removeItem(LEFT);
      return left === uid;
    } catch { return false; }
  }

  /** ``look`` runs whenever a sign-in may have finished elsewhere. */
  function watch(look) {
    if (typeof BroadcastChannel === 'function') new BroadcastChannel('consens-mcp').onmessage = () => look();
    // Where the channel cannot reach (another browser profile, storage
    // partitions), coming back to the app is the sign.
    const back = () => { if (Date.now() < until && !document.hidden) look(); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
  }

  App.mcpSignIn = {SERVICES, start, returned, watch, settled: () => { until = 0; }};
})();
