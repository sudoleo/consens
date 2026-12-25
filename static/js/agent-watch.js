// The Watch the Agent prepared (agent_watch.py) as a card under the answer.
// A Watch runs the Agent again in this chat, on a schedule or once
// (agent_watches.py): the card shows its task, its goal and when it runs,
// and Start sends only the chat, the turn and the schedule to POST
// /agent/watches, which reads the task from the saved turn. The schedule opens
// how often and when; a running Watch says when it runs next and what its
// last run found, and "End" stops it. The card belongs to a completed answer,
// which points to it; agent-chat.js passes the saved turn's proposal only
// then. What runs comes from the chat's Watches (GET /agent/watches), never
// from the saved turn.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  const MIN_TASK = 8;
  // Shortest first, as the server orders them (agent_watches.ORDER).
  const INTERVALS = ['hourly', 'every_6_hours', 'daily', 'weekdays', 'weekly', 'monthly'];
  const TIMED = new Set(['daily', 'weekdays', 'weekly', 'monthly']);
  const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const DEFAULT_TIME = '08:00';
  const views = new WeakMap();
  const shown = new Set();
  // chat id -> { watches, intervals, active_count, active_limit } of its last read.
  const chats = new Map();
  const loading = new Map();
  let serial = 0;

  function line(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  }

  // A one-time task: it runs beside the chat's Watch and never takes its place.
  const isOnce = watch => watch?.interval === 'once';
  const open = watch => ['active', 'paused'].includes(watch.status);

  function normalize(proposal) {
    const task = line(proposal?.task);
    if (task.length < MIN_TASK) return null;
    const interval = isOnce(proposal) || INTERVALS.includes(proposal.interval) ? proposal.interval : 'daily';
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(proposal.run_time || '') ? proposal.run_time : '';
    let weekday = '';
    if (interval === 'weekly') {
      // Without a weekday the server starts at the next local occurrence
      // (agent_watches.next_run). Show that day selected in the editor.
      const now = new Date();
      const [hour, minute] = (time || DEFAULT_TIME).split(':').map(Number);
      if (hour * 60 + minute <= now.getHours() * 60 + now.getMinutes()) now.setDate(now.getDate() + 1);
      weekday = WEEKDAYS.includes(proposal.run_weekday) ? proposal.run_weekday : App.watchFields.weekdayToday(now);
    }
    return { task, goal: line(proposal.goal), interval, run_time: TIMED.has(interval) || interval === 'once' ? time || DEFAULT_TIME : '', run_weekday: weekday,
      run_date: interval === 'once' ? line(proposal.run_date) : '',
      run_day: interval === 'monthly' ? proposal.run_day || new Date().getDate() : 0 };
  }

  function timezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { return 'UTC'; }
  }

  // "Every hour", "Every 6 hours", "Daily at 08:00", "Weekly on Monday at 09:00".
  function scheduleLabel(watch) {
    if (watch.interval === 'hourly') return App.t('Every hour');
    if (watch.interval === 'every_6_hours') return App.t('Every 6 hours');
    // A Watch set in another zone names its city (watch-fields.js timezoneCity).
    if (App.watchFields?.scheduleLabel) return App.watchFields.scheduleLabel(watch);
    return watch.run_time ? `${watch.interval} ${watch.run_time}` : watch.interval;
  }

  function when(value) {
    return value && App.format?.upcoming ? App.format.upcoming(value) : '';
  }

  function ago(value) {
    return value && App.format?.relative ? App.format.relative(value) : '';
  }

  // The eye of the Watch pill under an answer, and the tick it turns into
  // once the goal is met (watch-card.css colours it by state).
  function glyph() {
    const box = node('span', 'agent-watch-glyph');
    box.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    for (const [tag, attrs] of [['path', { class: 'agent-watch-eye', d: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z' }],
      ['circle', { class: 'agent-watch-pupil', cx: '12', cy: '12', r: '2.5' }],
      ['path', { class: 'agent-watch-clock', d: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17ZM12 7.5V12l3 2' }],
      ['path', { class: 'agent-watch-tick', d: 'M6.5 12.5l3.6 3.6L17.5 8.5' }]]) {
      const shape = document.createElementNS(svg.namespaceURI, tag);
      for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
      svg.append(shape);
    }
    box.append(svg);
    return box;
  }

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
        shown.forEach(sync);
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

  // Only an open proposal needs an editor. Keep the same picker across
  // refreshes so a change of time, focus or day survives a chat update.
  function syncPicker(view, allowed) {
    if (!view.picker) {
      view.picker = App.watchComposer.schedulePicker({
        schedule: view.choice, allowed, sheet: true, precise: true,
        onChange(choice) {
          if (choice.interval !== view.choice.interval || choice.run_weekday !== view.choice.run_weekday) App.haptic?.('selection');
          view.choice = choice;
          sync(view);
        },
      });
      view.scheduleRow.append(view.picker.element);
      if (view.proposal.goal) {
        view.hint = node('p', 'agent-watch-hint', App.t('This Watch stops automatically when it reaches its goal.'));
        view.scheduleRow.append(view.hint);
      }
    } else if (view.allowed !== allowed.join(',')) {
      view.picker.setAllowed(allowed);
      view.picker.set(view.choice);
    }
    view.allowed = allowed.join(',');
    view.choice = view.picker.value();
    if (view.hint) view.hint.hidden = isOnce(view.choice);
  }

  function create(key) {
    const card = node('section', 'agent-watch-card');
    const title = node('span', 'agent-watch-title');
    const head = node('div', 'agent-watch-head');
    const cadence = node('span', 'agent-watch-cadence');
    cadence.setAttribute('data-i18n-skip', '');
    title.setAttribute('aria-live', 'polite');
    head.append(glyph(), title, cadence);
    title.id = `agentWatchTitle${serial += 1}`;
    card.setAttribute('aria-labelledby', title.id);
    // The task, its goal and a run's finding are the model's words: the
    // line around the goal comes translated from sync() (docs/i18n.md).
    const task = node('p', 'agent-watch-question');
    task.setAttribute('data-i18n-skip', '');
    const goal = node('p', 'agent-watch-goal');
    goal.setAttribute('data-i18n-skip', '');
    const last = node('p', 'agent-watch-last');
    last.setAttribute('data-i18n-skip', '');
    const status = node('p', 'agent-watch-status');
    status.setAttribute('role', 'status');
    status.setAttribute('data-i18n-skip', '');
    const settings = node('span', 'agent-watch-settings');
    settings.setAttribute('data-i18n-skip', '');
    const next = node('span', 'agent-watch-next');
    next.setAttribute('data-i18n-skip', '');
    const scheduleRow = node('div', 'agent-watch-schedule wc-level');
    scheduleRow.id = 'agentWatchSchedule' + serial;
    scheduleRow.hidden = true;
    const view = { key, card, title, task, goal, cadence, settings, next, scheduleRow, last, status, proposal: null, choice: null,
      chatId: '', turnId: '', busy: false, message: '', changing: false };
    view.change = button('agent-watch-change', '', () => {
      view.changing = !view.changing;
      sync(view);
      if (view.changing) view.picker.focus({ preventScroll: true });
    });
    const chevron = node('span', 'chevron');
    chevron.setAttribute('aria-hidden', 'true');
    view.change.append(settings, chevron);
    view.change.setAttribute('aria-controls', scheduleRow.id);
    view.change.setAttribute('aria-expanded', 'false');
    card.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !view.changing || view.busy || event.defaultPrevented) return;
      event.stopPropagation();
      event.preventDefault();
      view.changing = false;
      sync(view);
      view.change.focus({ preventScroll: true });
    });
    view.start = button('agent-watch-start', 'Start Watch', () => start(view));
    view.end = button('agent-watch-end', 'End Watch', () => act(view, 'stop'));
    view.resume = button('agent-watch-resume', 'Resume', () => act(view, 'resume'));
    const actions = node('div', 'agent-watch-actions');
    actions.append(view.change, next, scheduleRow, view.start, view.resume, view.end);
    card.append(head, task, goal, last, status, actions);
    return view;
  }

  // Below the answer and its review, after a memory note when one is there.
  function place(body, card) {
    const review = body._agentReview?.parentNode && body._agentReview.parentNode === body.parentNode ? body._agentReview : null;
    let anchor = review || body;
    while (anchor.nextElementSibling && anchor.nextElementSibling !== card
        && anchor.nextElementSibling.classList.contains('agent-memory-note')) anchor = anchor.nextElementSibling;
    if (anchor.nextElementSibling !== card) anchor.after(card);
  }

  function lastRunLine(last) {
    if (!last?.at) return '';
    if (['finding', 'needs_you', 'done'].includes(last.outcome) && last.summary) return last.summary;
    if (last.outcome === 'quiet') return App.t('Nothing new.');
    return App.t(last.reason === 'allowance' ? 'The check did not finish: the day’s allowance was used up.' : 'The check did not finish.');
  }

  // What a one-time task that is over says: its result, or why there is none.
  function onceLine(watch) {
    if (watch.ended === 'ran') return watch.last_run?.summary || '';
    return App.watchFields.unrunLine(watch.ended);
  }

  // This card's Watch: the one started from its turn, or the same task in its
  // chat (the Agent prepared it again: already_watched). End and resume act
  // on the Watch the card shows. Only a running or paused one is taken by
  // its task, and the card keeps it once seen (also when it ends): an ended
  // Watch of the same task is no reason to withhold Start from a new
  // proposal.
  function ownWatch(view, watches) {
    const own = watches.find(watch => watch.turn_id === view.turnId)
      || (view.watchId && watches.find(watch => watch.id === view.watchId))
      || watches.find(watch => watch.task === view.proposal.task && watch.chat_id === view.chatId
        && open(watch) && isOnce(watch) === isOnce(view.proposal)) || null;
    if (own) view.watchId = own.id;
    return own;
  }

  function sync(view) {
    const { proposal } = view;
    const data = chats.get(view.chatId) || null;
    const watches = Array.isArray(data?.watches) ? data.watches : [];
    const own = ownWatch(view, watches);
    const other = !own && watches.find(watch => open(watch) && !isOnce(watch)) || null;
    // Beside the chat's Watch only something that runs once; the other way
    // round nothing is offered an older server does not know.
    const single = isOnce(proposal) || data?.once ? ['once'] : [];
    const rhythms = Array.isArray(data?.intervals) && data.intervals.length ? data.intervals.filter(value => INTERVALS.includes(value)) : INTERVALS;
    const allowed = isOnce(proposal) && other ? single : [...single, ...rhythms];
    if (!allowed.includes(view.choice.interval)) view.choice.interval = allowed.includes(proposal.interval) ? proposal.interval : allowed[0];
    const once = isOnce(own || view.choice);
    if ((once || TIMED.has(view.choice.interval)) && !view.choice.run_time) view.choice.run_time = DEFAULT_TIME;
    const slots = once ? data?.once : data;
    const full = !own && Boolean(slots) && slots.active_count >= slots.active_limit;
    const state = own ? ({ active: 'watching', paused: 'paused' }[own.status] || 'ended')
      : other && !once ? 'taken' : full ? 'full' : 'proposal';
    const offer = state === 'proposal';
    const running = state === 'watching' || state === 'paused';
    if (!offer) view.changing = false;
    if (view.changing) syncPicker(view, allowed);
    view.card.dataset.state = state;
    view.card.dataset.ended = state === 'ended' ? own.ended || '' : '';
    view.card.setAttribute('aria-busy', String(view.busy));
    view.card.classList.toggle('is-once', once);
    const title = once ? App.t(state === 'watching' ? 'Planned' : state !== 'ended' ? 'One-time task'
      : own.ended === 'user' ? 'Will not run' : own.ended === 'ran' ? 'Done' : 'Did not run') : state === 'watching' ? App.t('Watch running') : state === 'paused' ? App.t('Watch paused')
      : state === 'ended' ? App.t(own.ended === 'goal' ? 'Watch reached its goal' : 'Watch ended') : App.t('New Watch');
    if (view.title.textContent !== title) view.title.textContent = title;
    const shownWatch = own || { ...proposal, ...view.choice, timezone: timezone() };
    view.task.textContent = shownWatch.task || proposal.task;
    const goal = line(shownWatch.goal);
    view.goal.hidden = state === 'ended' || once;
    view.goal.textContent = goal ? App.t('Goal · {goal}', { goal }) : App.t('Runs until you end it');
    const schedule = scheduleLabel(shownWatch);
    view.cadence.textContent = schedule;
    view.cadence.hidden = offer || state === 'ended' || once;
    view.settings.textContent = schedule;
    view.settings.hidden = !offer;
    view.change.setAttribute('aria-label', App.t('Change schedule, {schedule}', { schedule }));
    const next = state === 'watching' && when(own.next_run_at);
    view.next.hidden = !next;
    view.next.textContent = next ? App.t(once ? 'Runs {when}' : 'Next check {when}', { when: next }) : '';
    // A refusal takes the place of the previous result. Its timestamp
    // must not suggest the new error happened on the previous check.
    const last = !view.message && own?.last_run;
    view.last.hidden = !last?.at;
    view.last.textContent = last?.at ? App.t(once ? 'Ran {when}' : 'Last check · {when}', { when: ago(last.at) }) : '';
    if (once && last?.outcome && last.outcome === own.ended && own.ended !== 'failed') view.last.hidden = true;
    view.status.textContent = state === 'taken' ? App.t('This chat already has a Watch. End it first to start this one.')
      : state === 'full' ? App.t(once ? 'You have planned as many one-time tasks as your plan allows. End one first.'
        : 'All your Watches are in use. End one in its chat first.')
        : view.message || (once && last ? onceLine(own) : lastRunLine(last));
    view.status.hidden = !view.status.textContent;
    view.status.dataset.tone = view.message && view.status.textContent === view.message ? 'error' : '';
    view.start.hidden = !offer;
    view.start.disabled = view.busy || !offer;
    view.start.textContent = App.t(view.busy && offer ? 'Starting…' : once ? 'Plan it' : 'Start Watch');
    view.end.textContent = App.t(once ? 'Delete task' : 'End Watch');
    view.change.hidden = !offer;
    view.change.disabled = view.busy || !offer;
    const expanded = view.changing;
    const changed = view.change.getAttribute('aria-expanded') !== String(expanded);
    view.change.setAttribute('aria-expanded', String(expanded));
    view.scheduleRow.inert = view.busy || !expanded;
    view.end.hidden = !running;
    view.end.disabled = view.busy;
    view.resume.hidden = state !== 'paused';
    view.resume.disabled = view.busy;
    if (changed) {
      if (App.disclosure?.panel) App.disclosure.panel(view.scheduleRow, expanded);
      else view.scheduleRow.hidden = !expanded;
    }
  }

  async function start(view) {
    if (view.busy || !view.chatId || !view.turnId) return;
    // Its runs go to the models: the account's one yes first (ai-consent.js),
    // as before a chat's Send; "Not now" starts nothing.
    if (App.aiConsent && !(await App.aiConsent.ensure())) return;
    if (view.busy || view.card.dataset.state !== 'proposal') return;
    const once = isOnce(view.choice);
    const timed = once || TIMED.has(view.choice.interval);
    const payload = { chat_id: view.chatId, turn_id: view.turnId, interval: view.choice.interval,
      run_time: timed ? view.choice.run_time || DEFAULT_TIME : '',
      run_weekday: view.choice.interval === 'weekly' ? view.choice.run_weekday : '',
      run_day: view.choice.interval === 'monthly' ? view.choice.run_day : 0, timezone: timezone(),
      // Prepared to run once, chosen as a rhythm: said with an empty day, as
      // the server refuses it from a page that does not know one-time tasks.
      ...(once || isOnce(view.proposal) ? { run_date: once ? view.choice.run_date : '' } : {}) };
    view.busy = true;
    view.message = '';
    sync(view);
    try {
      const data = await request('/agent/watches', { method: 'POST', body: JSON.stringify(payload) });
      const current = chats.get(view.chatId) || { watches: [], intervals: INTERVALS, active_count: 0, active_limit: 1 };
      const taken = once ? { once: { ...current.once, active_count: (current.once?.active_count || 0) + 1 } }
        : { active_count: current.active_count + 1 };
      chats.set(view.chatId, { ...current, watches: [data.watch, ...current.watches], ...taken });
      view.changing = false;
      App.haptic?.('success');
      App.trackAppEvent?.('app_watch_created', { interval: data.watch.interval, source: 'agent',
        has_goal: Boolean(data.watch.goal), goal_source: data.watch.goal ? 'suggested' : 'none' });
    } catch (error) {
      // Refused for want of the consent: the next Start asks.
      App.aiConsent?.refused?.(error);
      App.haptic?.('error');
      view.message = App.t(once ? 'Not planned. {reason}' : 'Watch not started. {reason}', { reason: App.t(App.userError(error, { fallback: 'Try again.' })) });
    } finally {
      view.busy = false;
      // From then on the chat's Watches decide (another tab, a run that ended it).
      load(view.chatId, { force: true }).then(() => sync(view));
      sync(view);
    }
  }

  // End or resume this card's Watch (stop, resume on its route).
  async function act(view, action) {
    const own = ownWatch(view, chats.get(view.chatId)?.watches || []);
    if (view.busy || !own || !['active', 'paused'].includes(own.status)) return;
    if (action === 'stop') {
      const confirmed = await App.confirm(isOnce(own)
        ? { title: App.t('Delete this task?'), body: App.t('It will not run.'), confirmLabel: App.t('Delete task'), danger: true }
        : { title: App.t('End this Watch?'), body: App.t('It stops looking. Its chat and what it found stay.'),
          confirmLabel: App.t('End Watch'), danger: true });
      if (!confirmed || view.busy || !view.card.isConnected || view.watchId !== own.id) return;
    }
    view.busy = true;
    view.message = '';
    sync(view);
    try {
      const data = await request(`/agent/watches/${encodeURIComponent(own.id)}/${action}`, { method: 'POST' });
      window.dispatchEvent(new CustomEvent('consensio:agent-watches-changed', { detail: { watch: data.watch, card: true } }));
    } catch (error) {
      view.message = App.t(App.userError(error, { fallback: 'Try again.' }));
    } finally {
      view.busy = false;
      await load(view.chatId, { force: true });
      sync(view);
    }
  }

  function render(body, { key = '', proposal = null, chatId = '', turnId = '' } = {}) {
    if (!body) return;
    if (body.id === 'agentAnswerBody') {
      onScreen = String(chatId || '');
      syncWays();
    }
    // One for the user's own plan is made on their computer (plan-tasks.js).
    if (proposal?.device || body._planCard) App.planTasks?.card(body, { proposal: proposal?.device ? proposal : null, chatId, turnId });
    let view = views.get(body);
    const value = normalize(proposal);
    if (view && (!value || view.key !== key)) {
      view.card.remove();
      shown.delete(view);
      views.delete(body);
      view = null;
    }
    if (!value) return;
    if (!view) {
      view = create(key);
      views.set(body, view);
      shown.add(view);
      view.choice = { interval: value.interval, run_time: value.run_time, run_weekday: value.run_weekday, run_day: value.run_day,
        run_date: value.run_date };
    }
    view.proposal = value;
    view.chatId = String(chatId || '');
    view.turnId = String(turnId || '');
    place(body, view.card);
    sync(view);
    load(view.chatId).then(() => { if (shown.has(view)) sync(view); });
  }

  App.agentWatch = { render, load, activeFor, again, opened, syncSidebar, refreshQuota, news, resetSession };
})();
