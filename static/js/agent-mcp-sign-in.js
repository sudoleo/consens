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

  // Their sign-in pages were checked with them.
  const CHECKED = new Set(SERVICES.map(({address}) => new URL(address).host));

  let generation = 0;
  const installed = () => navigator.standalone === true ||
    Boolean(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  function beside() {
    const popup = window.open('about:blank', '_blank', 'popup,width=540,height=720');
    if (popup) {
      popup.document.title = 'consens';
      popup.document.body.textContent = App.t('Opening the sign-in page…');
      // Whoever runs the server must not be able to navigate this page.
      popup.opener = null;
    }
    return popup;
  }

  /** A server names its sign-in page itself, and it may name one the person
      trusts. Only they can tell whether the two belong together. */
  function agreed({at, to, foreign, unnamed}) {
    return App.confirm({
      title: App.t('Give {to} access?', {to}),
      body: [
        foreign && App.t('You sign in at {at}, and {to} gets the access. Continue only if the two belong together.', {at, to}),
        unnamed && App.t('If another service’s sign-in page opens, close it: {to} would get the access there.', {to}),
      ].filter(Boolean).join('\n\n'),
      confirmLabel: 'Continue',
    });
  }

  /** Whoever signs in here next must not finish what this person began. */
  function forget() {
    generation++;
    fetch('/agent/mcp/oauth', {method: 'DELETE', keepalive: true}).catch(() => { /* it runs out by itself */ });
  }

  /** Whether a sign-in goes through the iPhone app's sheet: it opens no window. */
  function needsApp() {
    if (App.native && !App.native.can('web-sign-in')) throw new Error('Update the app to sign in here, or do it in your browser.');
    return Boolean(App.native);
  }

  /** What the service answers the app's sheet, for this page to redeem. Also
      GitHub's and Google's (agent-github.js, agent-google.js). */
  async function inApp(url) {
    const back = new URL(await App.native.webSignIn(url).catch(error => {
      throw new Error(error.code === 'cancelled' ? 'You didn’t finish signing in.' : 'The sign-in didn’t work. Try again.');
    })).searchParams;
    if (!back.get('state') || back.get('state') !== new URL(url).searchParams.get('state')) {
      throw new Error('The sign-in didn’t work. Try again.');
    }
    const answer = {};
    for (const key of ['state', 'code', 'iss', 'error']) if (back.has(key)) answer[key] = back.get(key);
    return answer;
  }

  /** Must run inside the click that asked for it (popup blockers). Resolves
      with the attempt for this window, 'leaving' or 'stopped'. */
  async function start(target, api, uid, here) {
    const app = needsApp();
    const epoch = generation;
    const current = () => {
      if (epoch !== generation || window.auth?.currentUser?.uid !== uid) throw new Error('Account changed.');
    };
    let popup = null;
    try {
      if (!app && !installed()) popup = beside();
      const begin = () => api('/oauth/start', 'POST', {...target, mode: app ? 'app' : popup ? 'window' : 'page'});
      let {url, ask, attempt} = await begin();
      current();
      // Only launch from the original screen. Once Safari is already open,
      // the same account may still finish after reopening Settings.
      if (!here() || popup?.closed) {
        popup?.close();
        return 'stopped';
      }
      if (ask && !CHECKED.has(ask.to)) {
        // It would lie over the question.
        popup?.close();
        if (!await agreed(ask)) return 'stopped';
        current();
        if (!here()) return 'stopped';
        if (popup && !(popup = beside())) {
          // The way back depends on the way there. What was agreed to must
          // still be what the server says.
          const again = await begin();
          if (JSON.stringify(again.ask) !== JSON.stringify(ask)) throw new Error('The sign-in didn’t work. Try again.');
          current();
          if (!here()) return 'stopped';
          ({url, attempt} = again);
        }
      }
      if (app) {
        const answer = await inApp(url);
        current();
        await api('/oauth/finish', 'POST', answer);
        current();
        return {attempt, done: true};
      }
      if (popup) {
        popup.location.href = url;
        return {attempt};
      }
      try { sessionStorage.setItem(LEFT, uid); } catch { /* the person opens Settings themselves */ }
      location.assign(url);
      return 'leaving';
    } catch (error) {
      popup?.close();
      throw error;
    }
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
    const back = () => { if (!document.hidden) look(); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
  }

  App.mcpSignIn = {SERVICES, needsApp, inApp, start, forget, returned, watch};
})();
