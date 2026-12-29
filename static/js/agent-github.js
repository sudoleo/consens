// GitHub for the agent's VM (agent_github.py, routers/agent_github.py).
// Two places: Settings, where a user connects their installation of the
// GitHub app (a popup like Google's: install page, callback, finish), and the
// pull request card under an answer whose agent prepared one. The card shows
// what would go to GitHub; only "Create pull request" sends it, and the
// backend checks the files against this preview first. Repository, branches,
// paths, the title and the diff are data and stay untranslated.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  const MAX_FILES_SHOWN = 20;
  const views = new WeakMap();
  // A decision made in this page wins over the turn the chat still holds.
  const decided = new Map();
  let pending = null;
  let settingsLoaded = false;
  // Counts sign-ins and sign-outs: a connection read for the account before
  // is never shown for the next one.
  let accountGeneration = 0;

  function uid() { return window.auth?.currentUser?.uid || ''; }
  function accountCheck() {
    const owner = uid(), generation = accountGeneration;
    return () => owner === uid() && generation === accountGeneration;
  }
  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function data(tag, className, text) {
    const element = node(tag, className, text);
    element.translate = false;
    element.dataset.i18nSkip = '';
    return element;
  }
  function button(className, text, handler) {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', handler);
    return element;
  }
  function failed(error) { return App.userError ? App.userError(error, { fallback: 'Try again.' }) : String(error?.message || error); }
  async function request(path, options = {}, current) {
    const user = window.auth?.currentUser;
    if (!user) throw new Error('Log in first.');
    const token = await user.getIdToken();
    if (current && !current()) return null;
    const response = await fetch(path, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
    if (!response.ok) throw App.httpError(response, await App.readJson(response).catch(() => ({})));
    return response.status === 204 ? {} : response.json();
  }
  const post = (path, body, current) => request(path, { method: 'POST', body: JSON.stringify(body || {}),
    headers: { 'Content-Type': 'application/json' } }, current);

  // ---- Settings: connect and disconnect --------------------------------------
  function settingsView() {
    const host = document.getElementById('agentGithubSettings');
    if (!host) return null;
    if (!host._github) {
      const status = node('p', 'agent-github-status');
      status.setAttribute('role', 'status');
      const repos = data('p', 'agent-github-repos');
      const actions = node('div', 'agent-github-actions');
      const connectButton = button('text-link agent-github-link', 'Connect GitHub', connect);
      const disconnectButton = button('text-link agent-github-link', 'Disconnect', disconnect);
      const manage = node('a', 'text-link agent-github-link', 'Manage on GitHub');
      manage.target = '_blank'; manage.rel = 'noopener noreferrer';
      actions.append(connectButton, disconnectButton, manage);
      host.append(status, repos, actions);
      host._github = { status, repos, connectButton, disconnectButton, manage };
    }
    return host._github;
  }
  function showConnection(info) {
    const view = settingsView();
    if (!view) return;
    const repos = Array.isArray(info?.repositories) ? info.repositories : [];
    view.status.textContent = info?.configured === false ? 'GitHub is not set up on this installation yet.'
      : info?.connected ? App.t('Connected as {account}.', { account: info.login || 'GitHub' }) : '';
    view.repos.textContent = info?.connected ? repos.slice(0, 12).join(', ') + (repos.length > 12 ? ` … (${repos.length})` : '') : '';
    view.repos.hidden = !view.repos.textContent;
    view.connectButton.hidden = info?.configured === false;
    view.connectButton.textContent = info?.connected ? 'Connect again' : 'Connect GitHub';
    view.disconnectButton.hidden = !info?.connected;
    view.manage.hidden = !info?.connected;
    view.manage.href = info?.manage_url || 'https://github.com/settings/installations';
    // The row of the phone's Settings reads it (settings-phone.js).
    document.getElementById('agentGithubSettings').dataset.connected = String(Boolean(info?.connected));
    App.settingsPhone?.refresh?.();
  }
  async function loadConnection() {
    if (!settingsView() || !uid()) return;
    const current = accountCheck();
    try {
      const info = await request('/agent/github/connection', {}, current);
      if (!current()) return;
      showConnection(info); settingsLoaded = true;
    } catch (error) {
      const view = settingsView();
      if (view && current()) view.status.textContent = failed(error);
    }
  }
  // Must open the window inside the click (popup blockers).
  function connect() {
    const current = accountCheck();
    if (App.native) { connectInApp(current).catch(error => { if (current()) App.showPopup?.(failed(error)); }); return; }
    const popup = window.open('about:blank', 'consens-github', 'popup,width=1020,height=780');
    if (!popup) { App.showPopup?.('Allow the connection window to open, then try again.'); return; }
    (async () => {
      try {
        const result = await post('/agent/github/connect', {}, current);
        if (!current()) { popup.close(); return; }
        pending = { state: result.state, active: current, popup, authorize: result.authorize_url, authorizing: false };
        popup.location.href = result.install_url;
      } catch (error) { popup.close(); if (current()) App.showPopup?.(failed(error)); }
    })();
  }
  // The app's sheet only ends when GitHub sends somebody back, and its
  // installation page does not where the GitHub app is installed already: so
  // the authorization comes first, that page only where nothing is installed.
  async function connectInApp(current) {
    App.mcpSignIn.needsApp();
    for (const page of ['authorize_url', 'install_url']) {
      const started = await post('/agent/github/connect', { app: true }, current);
      if (!current()) return;
      const answer = await App.mcpSignIn.inApp(started[page]);
      if (!current()) return;
      if (!answer.code) throw new Error('GitHub authorization was not completed. Nothing was connected.');
      const info = await post('/agent/github/finish', { state: answer.state, code: answer.code }, current);
      if (!current()) return;
      if (info.connected || page === 'install_url') { connected(info); return; }
      showConnection(info);
    }
  }
  function connected(info) {
    showConnection(info);
    const count = (info.repositories || []).length;
    App.showPopup?.(count === 1 ? 'GitHub connected with 1 repository.'
      : App.t('GitHub connected with {count} repositories.', { count }));
  }
  window.addEventListener('message', async event => {
    if (!pending || event.origin !== location.origin || event.source !== pending.popup
      || event.data?.type !== 'consens-github-oauth') return;
    if (event.data.state && event.data.state !== pending.state) return;
    if (!event.data.code && !event.data.error && !pending.authorizing) {
      // An installation that already existed: GitHub's authorization next,
      // which always brings a code and the state back.
      pending.authorizing = true;
      pending.popup.location.href = pending.authorize;
      return;
    }
    const current = pending; pending = null;
    if (!current.active()) { current.popup.close(); return; }
    try {
      if (!event.data.code) throw new Error('GitHub authorization was not completed. Nothing was connected.');
      const info = await post('/agent/github/finish', { state: current.state, code: event.data.code }, current.active);
      current.popup.close();
      if (current.active()) connected(info);
    } catch (error) { current.popup.close(); if (current.active()) App.showPopup?.(failed(error)); }
  });
  async function disconnect() {
    const current = accountCheck();
    try {
      const info = await request('/agent/github/connection', { method: 'DELETE' }, current);
      if (!current()) return;
      showConnection(info);
      App.showPopup?.(info.notice || 'GitHub disconnected.');
    } catch (error) { if (current()) App.showPopup?.(failed(error)); }
  }
  // Loaded once the section is on screen (Settings is a dialog).
  function watchSettings() {
    const host = document.getElementById('agentGithubSettings');
    if (!host || host._watched) return;
    host._watched = true;
    settingsView();
    if (typeof IntersectionObserver !== 'function') { loadConnection(); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && !settingsLoaded) loadConnection();
    });
    observer.observe(host);
  }

  // ---- The pull request card -------------------------------------------------
  const stages = ['pending', 'executing', 'branch_pending', 'branch_ready', 'pull_pending'];
  const uncertain = status => ['branch_pending', 'pull_pending', 'unknown'].includes(status);
  const TITLES = { pending: 'Pull request ready for review', executing: 'Creating the pull request…',
    branch_ready: 'Branch found on GitHub',
    succeeded: 'Pull request created', failed: 'Pull request not created', discarded: 'Pull request discarded' };
  const MARKS = { added: '+', deleted: '−', modified: '~' };

  // The pull request glyph in its tinted round (agent-chat.css colours it
  // by state, as watch-card.css does the Watch's eye).
  function glyph() {
    const box = node('span', 'agent-pr-glyph');
    box.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    for (const [tag, attrs] of [['circle', { cx: '6', cy: '6', r: '2.5' }], ['circle', { cx: '18', cy: '18', r: '2.5' }],
      ['path', { d: 'M6 8.5v12.5' }], ['path', { d: 'M18 15.5V9a2.5 2.5 0 0 0-2.5-2.5H12' }], ['path', { d: 'm14 4.5-2 2 2 2' }]]) {
      const shape = document.createElementNS(svg.namespaceURI, tag);
      for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
      svg.append(shape);
    }
    box.append(svg);
    return box;
  }

  function create(key) {
    const card = node('section', 'agent-pr-card');
    const title = node('p', 'agent-pr-title');
    title.id = `agentPrTitle${Math.random().toString(36).slice(2, 8)}`;
    card.setAttribute('aria-labelledby', title.id);
    const target = data('p', 'agent-pr-target');
    const name = data('p', 'agent-pr-name');
    const description = data('p', 'agent-pr-body');
    const files = data('ul', 'agent-pr-files');
    const more = node('p', 'agent-pr-more');
    const details = node('details', 'agent-pr-diff');
    const summary = node('summary', '', 'Show the changes');
    const diff = data('pre', 'agent-pr-diff-text');
    details.append(summary, diff);
    const status = node('p', 'agent-pr-status');
    status.setAttribute('role', 'status');
    const link = node('a', 'text-link agent-pr-open');
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    const view = { key, card, title, target, name, description, files, more, details, diff, status, link, busy: false };
    view.create = button('agent-pr-create', 'Create pull request', () =>
      decide(view, view.proposal.status === 'branch_ready' ? 'continue' : 'create'));
    view.check = button('agent-pr-link agent-pr-check', 'Check GitHub', () => decide(view, 'check'));
    view.discard = button('agent-pr-link', 'Discard', () => decide(view, 'discard'));
    const actions = node('div', 'agent-pr-actions');
    actions.append(view.create, view.discard, view.check, link);
    // Its title is the headline under the state, where it goes below that.
    card.append(glyph(), title, name, target, description, files, more, details, status, actions);
    return view;
  }
  function place(body, card) {
    let anchor = body._agentReview?.parentNode === body.parentNode ? body._agentReview : body;
    while (anchor.nextElementSibling && anchor.nextElementSibling !== card
        && /agent-(memory-note|watch-card|settings-card)/.test(anchor.nextElementSibling.className)) anchor = anchor.nextElementSibling;
    if (anchor.nextElementSibling !== card) anchor.after(card);
  }
  function sync(view) {
    const proposal = view.proposal;
    const ready = proposal.status === 'branch_ready';
    const check = uncertain(proposal.status);
    const expired = (proposal.status === 'pending' || ready) && String(proposal.approval_until || '') <= new Date().toISOString();
    view.card.dataset.state = proposal.status;
    view.card.setAttribute('aria-busy', String(view.busy));
    view.title.textContent = check ? 'Pull request status unknown' : TITLES[proposal.status] || TITLES.pending;
    view.target.textContent = `${proposal.repo} · ${proposal.branch} → ${proposal.base}`;
    view.name.textContent = proposal.title || '';
    view.description.textContent = proposal.body || '';
    view.description.hidden = !proposal.body;
    const list = Array.isArray(proposal.files) ? proposal.files : [];
    // With a cut diff every file is listed: nothing goes up unseen.
    const shown = proposal.diff_truncated ? list : list.slice(0, MAX_FILES_SHOWN);
    view.files.replaceChildren(...shown.map(file => {
      const li = node('li');
      li.dataset.change = file.change;
      const counts = Number.isInteger(file.additions) ? ` +${file.additions} −${file.deletions ?? 0}` : '';
      li.textContent = `${MARKS[file.change] || '~'} ${file.path}${counts}`;
      return li;
    }));
    view.more.textContent = list.length > shown.length ? App.t('and {count} more files', { count: list.length - shown.length }) : '';
    view.more.hidden = !view.more.textContent;
    view.diff.textContent = (proposal.diff || '') + (proposal.diff_truncated ? '\n…' : '');
    view.details.hidden = !proposal.diff;
    const result = proposal.result || {};
    view.status.textContent = check ? 'Checking GitHub only looks for the branch and pull request. It sends no changes.'
      : proposal.status === 'failed' ? proposal.error || 'The pull request could not be created.'
      : proposal.status === 'discarded' ? 'Nothing went to GitHub.'
        : expired ? 'This preview has expired. Ask the agent to prepare the pull request again.'
          : ready ? 'The branch matches your preview. Review the changes before creating the pull request.'
          : proposal.status === 'pending' ? 'Nothing goes to GitHub until you create the pull request. It opens a new branch, never changes an existing one.' : '';
    view.status.hidden = !view.status.textContent;
    view.link.hidden = !(proposal.status === 'succeeded' || ready || check)
      || !String(result.url || '').startsWith('https://github.com/');
    view.link.href = view.link.hidden ? '' : result.url;
    view.link.textContent = Number.isInteger(result.number) ? App.t('Open pull request #{number} on GitHub', { number: result.number })
      : 'Open on GitHub';
    const open = proposal.status === 'pending' && !expired;
    view.create.hidden = expired || !(open || ready);
    view.discard.hidden = !open;
    view.check.hidden = !check && proposal.status !== 'executing';
    view.check.textContent = view.busy ? 'Checking…' : 'Check GitHub';
    view.check.disabled = view.create.disabled = view.discard.disabled = view.busy;
    view.create.textContent = view.busy ? 'Creating…' : 'Create pull request';
  }
  async function decide(view, choice) {
    if (view.busy || !view.card.isConnected || view.owner !== uid()) return;
    const proposal = view.proposal;
    const generation = accountGeneration;
    const path = `/agent/chats/${encodeURIComponent(view.chatId)}/turns/${encodeURIComponent(view.turnId)}/pull-request`;
    const current = () => generation === accountGeneration && view.owner === uid() && view.card.isConnected;
    const save = next => {
      view.proposal = { ...proposal, result: null, ...next };
      // A reopened card must fetch fresh branch evidence even in this tab.
      decided.set(view.cacheKey, next.status === 'branch_ready'
        ? { ...view.proposal, status: 'branch_pending', result: null } : view.proposal);
    };
    if (choice === 'check') view.checked = proposal.status;
    view.busy = true;
    sync(view);
    try {
      const result = await post(choice === 'create' ? path : `${path}/${choice}`, { expected_hash: proposal.hash }, current);
      if (!current()) return;
      if (!result?.pull_request?.status || (result.pull_request.hash && result.pull_request.hash !== proposal.hash)) {
        throw new Error('Try again.');
      }
      save(result.pull_request);
    } catch (error) {
      if (!current()) return;
      if (choice === 'create' || choice === 'continue') {
        save({ status: 'unknown' });
        if (error.status && error.status < 500) App.showPopup?.(failed(error));
      } else App.showPopup?.(failed(error));
    } finally {
      view.busy = false;
      sync(view);
    }
    if (current() && choice !== 'check' && uncertain(view.proposal.status)) await decide(view, 'check');
  }
  function render(body, { key = '', proposal = null, chatId = '', turnId = '' } = {}) {
    if (!body) return;
    let view = views.get(body);
    const valid = proposal && typeof proposal === 'object' && proposal.repo && proposal.hash;
    const stage = stages.indexOf(proposal?.status);
    // A saved turn can already contain the result of a different tab's
    // confirmation while this card is waiting for an older branch lookup.
    if (view && (!valid || view.key !== key || view.owner !== uid() || view.chatId !== chatId
        || view.turnId !== turnId || view.proposal.hash !== proposal.hash
        || (view.busy && (stage < 0 || stage > stages.indexOf(view.proposal.status))))) {
      view.card.remove();
      views.delete(body);
      view = null;
    }
    if (!valid) return;
    if (!view) { view = create(key); views.set(body, view); }
    view.owner = uid(); view.chatId = chatId; view.turnId = turnId;
    view.cacheKey = JSON.stringify([view.owner, chatId, turnId, key, proposal.hash]);
    if (!view.busy) {
      const known = view.proposal || decided.get(view.cacheKey);
      const local = stages.indexOf(known?.status);
      const ahead = local < 0 || local > stage || (local === stage && known?.result);
      view.proposal = known && stage >= 0 && ahead ? known : proposal;
    }
    place(body, view.card);
    sync(view);
    if (!view.busy && view.checked !== view.proposal.status && uncertain(view.proposal.status)) decide(view, 'check');
  }

  // Another account (or none): Settings drops the previous account's GitHub
  // login and repositories at once, not only after a reload.
  window.addEventListener('consensio:auth-state', () => {
    accountGeneration++;
    settingsLoaded = false;
    decided.clear();
    pending?.popup.close(); pending = null;
    if (!document.getElementById('agentGithubSettings')?._github) return;
    showConnection(null);
    settingsView().status.textContent = '';
  });

  App.agentGithub = { render, loadConnection };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchSettings, { once: true });
  else watchSettings();
})();
