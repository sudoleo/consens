// Shared Watch state stays available to the chat, even without a proposal.
// Only a saved suggestion needs the editor and its schedule controls.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  // Shortest first, as the server orders them (agent_watches.ORDER).
  const INTERVALS = ['hourly', 'every_6_hours', 'daily', 'weekdays', 'weekly', 'monthly'];
  // chat id -> { watches, intervals, active_count, active_limit } of its last read.
  const chats = new Map();
  const loading = new Map();
  // A one-time task: it runs beside the chat's Watch and never takes its place.
  const isOnce = watch => watch?.interval === 'once';
  const open = watch => ['active', 'paused'].includes(watch.status);

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(className, text, handler) {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', handler);
    return element;
  }

  async function request(path, options = {}) {
    const user = window.auth?.currentUser;
    if (!user) throw new Error('Log in first.');
    const token = await user.getIdToken();
    if (user.uid !== window.auth?.currentUser?.uid) throw new DOMException('Account changed', 'AbortError'); // i18n-ignore
    const response = await fetch(path, { ...options, headers: { Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
    const data = await App.readJson(response).catch(() => ({}));
    if (!response.ok) throw App.httpError(response, data);
    return data;
  }

  // The newest read of each chat wins: a forced one after a change does not
  // take the answer of a read that left before it.
  function load(chatId, { force = false } = {}) {
    if (!chatId || !window.auth?.currentUser) return Promise.resolve(null);
    if (!force && chats.has(chatId)) return Promise.resolve(chats.get(chatId));
    if (!force && loading.has(chatId)) return loading.get(chatId);
    const uid = window.auth.currentUser.uid;
    const pending = request(`/agent/watches?chat_id=${encodeURIComponent(chatId)}`)
      .then(data => {
        if (uid !== window.auth?.currentUser?.uid || loading.get(chatId) !== pending) return chats.get(chatId) || null;
        chats.set(chatId, data);
        syncSidebar(data);
        card?.refresh();
        reports.forEach(syncReport);
        syncWays();
        // The Watch pill under the answer follows (watch.js syncWatchPill).
        window.dispatchEvent(new CustomEvent('consensio:agent-watches-changed', { detail: { chatId, loaded: true } }));
        return data;
      })
      .catch(() => null)
      .finally(() => { if (loading.get(chatId) === pending) loading.delete(chatId); });
    loading.set(chatId, pending);
    return pending;
  }

  // The plan line in the sidebar ("Watches 2 / 5", sidebar-quota.js reads
  // #watchUsageDisplay): the Agent's Watches since the Consensus ones are
  // archived (watch.js leaves it to this).
  function syncSidebar(data) {
    const target = document.getElementById('watchUsageDisplay');
    if (!target || !data || !Number.isFinite(data.active_count) || !Number.isFinite(data.active_limit)) return;
    const strong = document.createElement('strong');
    strong.textContent = `${data.active_count} / ${data.active_limit}`;
    target.replaceChildren('Watches: ', strong);
  }

  // That a Watch found something shows at the way to its page, and at the button
  // of a closed sidebar, until the page (`looked`) or its chat was opened.
  const NEWS_KEY = 'consensio.watchNews.v1';
  function news(watches, { looked = false } = {}) {
    const uid = window.auth?.currentUser?.uid || '';
    const told = (Array.isArray(watches) ? watches : []).filter(watch => watch.unread).flatMap(watch => [...(watch.looks || []), watch.last_run])
      .map(run => (['finding', 'needs_you', 'done'].includes(run?.outcome) && Date.parse(run.at)) || 0);
    const newest = Math.max(0, ...told);
    let seen = 0;
    try {
      if (looked && newest) localStorage.setItem(NEWS_KEY, JSON.stringify({ uid, at: newest }));
      const known = JSON.parse(localStorage.getItem(NEWS_KEY) || 'null');
      if (known?.uid === uid) seen = known.at;
    } catch (_) { /* no storage: it shows again after a reload */ }
    const shows = !looked && newest > seen;
    document.documentElement.classList.toggle('has-watch-news', shows);
    const entry = document.getElementById('viewSwitchWatches');
    if (shows) entry?.setAttribute('aria-description', App.t('A Watch found something'));
    else entry?.removeAttribute('aria-description');
  }

  let quotaRead = null;
  function refreshQuota() {
    if (!window.auth?.currentUser) return Promise.resolve(null);
    if (quotaRead) return quotaRead;
    const uid = window.auth.currentUser.uid;
    const pending = request('/agent/watches').then(data => {
      if (quotaRead !== pending || uid !== window.auth?.currentUser?.uid) return null;
      syncSidebar(data);
      news(data?.watches);
      return data;
    }).catch(() => null).finally(() => { if (quotaRead === pending) quotaRead = null; });
    quotaRead = pending;
    return pending;
  }

  function resetSession() {
    quotaRead = null;
    news();
    loading.clear();
    chats.clear();
    seenFor.clear();
    runActions([]);
    syncWays();
  }

  // The chat's running or paused Watch, never a one-time task, from its last read (null before it).
  function activeFor(chatId) {
    const watches = chats.get(String(chatId || ''))?.watches;
    return Array.isArray(watches) ? watches.find(watch => open(watch) && !isOnce(watch)) || null : null;
  }

  // The sentence at a failed run that comes again at `at` (turn.agent_watch_again),
  // '' once that is past or the chat has no active Watch left.
  function again(chatId, at) {
    const watches = chats.get(chatId)?.watches;
    return Date.parse(at) > Date.now() && (!watches || watches.some(watch => watch.status === 'active'))
      ? App.t('The next try starts by itself at {time}.', { time: App.format.time(at) }) : '';
  }

  // A Watch whose chat was full goes on in a new one (agent_watches.go_on):
  // the end of the full chat leads there, the start of the new one back.
  const ways = {};
  let onScreen = '';
  function way(name, text, place) {
    if (!ways[name]) {
      const line = node('p', 'agent-watch-way');
      line.append(button('text-link', App.t(text), () => window.openBookmark?.(line.dataset.to)));
      place(line);
      ways[name] = line;
    }
    return ways[name];
  }
  function syncWays() {
    let before = '', after = '';
    for (const watch of chats.get(onScreen)?.watches || []) {
      const chain = [...watch.earlier_chats || [], watch];
      const at = chain.findIndex(chat => chat.chat_id === onScreen);
      before = before || chain[at - 1]?.bookmark_id || '';
      after = after || chain[at + 1]?.bookmark_id || '';
    }
    // Its start is on the page once nothing earlier waits (chat-pages.js).
    if (App.chatPages?.turns(onScreen)[0]?.earlier) before = '';
    const show = (name, to, ...rest) => {
      if (!to && !ways[name]) return;
      const line = way(name, ...rest);
      line.hidden = !to;
      line.dataset.to = to;
    };
    show('before', before, 'Earlier messages are in the previous chat.', line => document.getElementById('threadHistory')?.before(line));
    show('after', after, 'This chat is full. It goes on in a new one.', line => document.getElementById('agentAnswer')?.append(line));
  }
  window.addEventListener('consensio:chat-pages', syncWays);

  // Its chat is open: what its Watch found counts as seen (the Watches page's
  // "New" and "Needs you" empty out).
  const seenFor = new Set();
  function opened(chatId) {
    if (!chatId || seenFor.has(chatId)) return;
    seenFor.add(chatId);
    load(chatId, { force: true }).then(data => {
      for (const watch of (data?.watches || []).filter(item => item.unread && item.chat_id === chatId)) {
        request(`/agent/watches/${encodeURIComponent(watch.id)}/seen`, { method: 'POST' })
          .then(() => { watch.unread = false; refreshQuota(); })
          .catch(() => {});
      }
    }).finally(() => setTimeout(() => seenFor.delete(chatId), 30000));
  }

  // A Watch started elsewhere (the sheet, another card): its chat reads again.
  window.addEventListener('consensio:agent-watches-changed', event => {
    const chatId = event.detail?.watch?.chat_id;
    if (chatId && !event.detail.loaded && !event.detail.card) load(chatId, { force: true });
  });

  async function change(watch, action) {
    const uid = window.auth?.currentUser?.uid;
    const data = await request(`/agent/watches/${encodeURIComponent(watch.id)}/${action}`, { method: 'POST' });
    if (uid !== window.auth?.currentUser?.uid || data.watch?.id !== watch.id) return null;
    // Keep the confirmed status even if the following quota read fails.
    const known = chats.get(watch.chat_id)?.watches?.find(item => item.id === watch.id);
    if (known) Object.assign(known, data.watch);
    window.dispatchEvent(new CustomEvent('consensio:agent-watches-changed', { detail: { watch: data.watch, card: true } }));
    return data.watch;
  }

  // The run identifies a schedule. Only the account's current list can say
  // whether it still belongs to this chat and may be paused or resumed.
  const reports = new Set();
  let followingPlans = false;

  function currentReport(view) {
    return reports.has(view) && view.label.isConnected && view.uid === window.auth?.currentUser?.uid;
  }

  function reportTask(view) {
    const { own, chatId, id } = view;
    if (own) return App.planSchedules?.forRun?.(own, id);
    const watches = chats.get(chatId)?.watches;
    if (!Array.isArray(watches)) return null;
    const matches = watches.filter(watch => watch.id === id);
    const [watch] = matches;
    return matches.length === 1 && watch.chat_id === chatId && open(watch) && INTERVALS.includes(watch.interval)
      ? { ...watch, enabled: watch.status === 'active' } : null;
  }

  async function readReport(view, force = false) {
    if (view.own) {
      if (App.later && !(await App.later.load('watches', { quiet: true }))) return null;
      if (!currentReport(view) || !App.planSchedules?.loadOwn) return null;
      if (!followingPlans) {
        followingPlans = true;
        App.planSchedules.subscribe(() => reports.forEach(syncReport));
        App.connect.subscribe(() => reports.forEach(report => {
          if (!report.own || !currentReport(report)) return;
          if (report.control?.isConnected) syncReport(report);
          else readReport(report).then(() => syncReport(report));
        }));
      }
      if (App.connect.user() !== view.uid || !(await App.planSchedules.loadOwn(view.own.device, { force }))) return null;
    } else if (!(await load(view.chatId, { force }))) return null;
    return currentReport(view) ? reportTask(view) : null;
  }

  function syncReport(view) {
    if (!currentReport(view)) return;
    const task = reportTask(view);
    if (!task) {
      view.control?.remove();
      view.label.classList.remove('has-schedule-action');
      return;
    }
    const { label } = view;
    if (!view.control) {
      // Only the time is repeated in the heading, never the action.
      const clock = node('span', '', label.textContent);
      clock.setAttribute('aria-hidden', 'true');
      label.removeAttribute('aria-hidden');
      label.replaceChildren(clock);
      view.control = button('text-link thread-schedule-toggle', '', () => toggleReport(view));
    }
    if (!view.control.isConnected) label.append(view.control);
    label.classList.add('has-schedule-action');
    view.enabled = task.enabled;
    view.control.textContent = App.t(task.enabled ? 'Pause schedule' : 'Resume schedule');
    view.control.disabled = Boolean(view.busy);
  }

  async function toggleReport(view) {
    if (view.busy || !currentReport(view)) return;
    const { enabled } = view;
    const registry = App.runRegistry;
    const intent = registry?.intent?.();
    const current = () => currentReport(view) && !registry?.opening?.() && intent === registry?.intent?.()
      && (registry?.visible?.()?.metadata?.chatId || registry?.getSelectedConversationIdentity?.()?.chatId) === view.chatId;
    if (!current()) return;
    view.busy = view.control.disabled = true;
    // A stale Pause must never become Resume. Recheck a local Resume after
    // browser approval, which can keep the person away from the chat for a while.
    const verified = async () => {
      if (!current()) return null;
      const task = await readReport(view, true);
      if (!current()) return null;
      if (task?.enabled === enabled) return task;
      App.toast?.({ message: App.t('The schedule may have changed. Check it in Scheduled.') });
      return null;
    };
    try {
      const resume = view.own && !enabled;
      const task = resume ? reportTask(view) : await verified();
      if (!task || !current() || task.enabled !== enabled) return;
      const result = resume ? await App.planTasks.resume(task, verified)
        : view.own ? await App.planTasks.pause(task) : await change(task, enabled ? 'pause' : 'resume');
      if (result?.id !== view.id || !current()) return;
      const confirmed = view.own ? result.enabled === !enabled : result.status === (enabled ? 'paused' : 'active');
      if (confirmed) App.toast?.({ message: App.t(enabled ? 'Schedule paused.' : 'Schedule resumed.') });
    } catch (error) {
      if (current()) App.toast?.({ message: App.t(App.userError(error, { fallback: 'Try again.' })) });
    } finally {
      if (!view.own && currentReport(view)) await load(view.chatId, { force: true });
      view.busy = false;
      syncReport(view);
    }
  }

  function runActions(visible) {
    const next = new Set(visible);
    for (const view of reports) {
      if (next.has(view)) continue;
      view.control?.remove();
      view.label.classList.remove('has-schedule-action');
      reports.delete(view);
    }
    const uid = window.auth?.currentUser?.uid;
    if (!uid) return;
    for (const view of next) {
      if (reports.has(view) || (view.uid && uid !== view.uid)) continue;
      const own = App.connect?.chat?.(view.chatId);
      if (view.plan !== Boolean(own) || typeof view.id !== 'string') continue;
      if (own ? !/^[0-9a-f]{32}$/.test(view.id) : !/^[a-z0-9]{1,64}$/i.test(view.id)) continue;
      Object.assign(view, { uid, own });
      reports.add(view);
      readReport(view).then(() => syncReport(view));
    }
  }

  let card;
  const waiting = new WeakMap();

  function installCard(make) {
    card = make({ App, chats, INTERVALS, isOnce, open, node, button, request, load, change });
  }

  function render(body, { key = '', proposal = null, chatId = '', turnId = '' } = {}) {
    if (!body) return;
    if (body.id === 'agentAnswerBody') {
      onScreen = String(chatId || '');
      syncWays();
    }
    // One for the user's own plan is made on their computer (plan-tasks.js).
    if (proposal?.device || body._planCard) App.planTasks?.card(body, { proposal: proposal?.device ? proposal : null, chatId, turnId });
    waiting.delete(body);
    if (card) return card.render(body, { key, proposal, chatId, turnId });
    if (!proposal?.task || proposal.device) return;
    // The same element can already show a different answer by the time the editor arrives.
    const wanted = { key, proposal, chatId, turnId };
    const uid = window.auth?.currentUser?.uid;
    waiting.set(body, wanted);
    App.later?.load('watches').then(() => {
      if (waiting.get(body) !== wanted || uid !== window.auth?.currentUser?.uid) return;
      waiting.delete(body);
      if (body.isConnected) card?.render(body, wanted);
    });
  }

  App.agentWatch = { render, installCard, load, runActions, activeFor, again, opened, syncSidebar, refreshQuota, news, resetSession };
})();
