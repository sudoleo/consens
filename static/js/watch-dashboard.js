// The page Scheduled (/app/watches): the Watches, which run the Agent on a
// schedule in a chat (agent_watches.py), and what Claude and ChatGPT do on a
// schedule on the user's computers (plan-schedules.js), in one list: tasks made
// here on the user's own plan (plan-tasks.js) and those of the providers' apps.
//
// * One kind of row: picture, name, one line of what the last run said, and
//   when. The schedule, the runs before and every setting are in its panel.
// * What is new comes first and carries the one dot of the page: ink needs
//   the reader or did not finish, green found something. A new Watch
//   or a task made here opens its chat, which counts as seen; one of a
//   provider's app, and one that did not run, opens its panel.
// * Then today, what is ahead, and what is paused. Ended ones are behind a
//   link of the foot, with Notifications and the Watches from before.
// * With no row at all, the field that starts a Watch is the page
//   (watch-composer.js), with four ways to begin; else "New" in the
//   head opens it as a sheet (watch-sheet.js).
// * A panel is a side sheet, on a phone a page that comes in from the right
//   with Back at the top left. A task of a provider's app can only be read there.
//
// Contract (watch.js calls these at view time): window.App.watchDashboard.
// {render, refresh, renderGuest, renderSkeleton, focusWatch, addCreated,
// compose, commitPending, reset}. Data: GET /agent/watches, GET
// /api/my/watches (the archive), GET /api/my/telegram.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  const ui = () => App.watchUi;
  const SVG = {
    price: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5v8l8 8 10-10-8-8H5a2 2 0 0 0-2 2Z"/><circle cx="8" cy="8" r="1.25"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5"/></svg>',
    release: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5"/></svg>',
    news: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9h10M7 13h5m-5 3h5m4-3h1m-1 3h1"/></svg>',
    eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z"/><circle cx="12" cy="12" r="2.5"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>',
  };
  const PHONE = window.matchMedia?.('(max-width: 640px)');
  const phone = () => Boolean(PHONE?.matches);
  const nativeTabs = () => document.documentElement.classList.contains('native-tabs-ready');
  const nativePage = () => phone() && nativeTabs();
  // Ways to begin on the empty page: the first words and how often.
  const STARTERS = [
    ['price', 'A price drops', 'Tell me when the price drops for', 'daily', 'The price falls below €50'],
    ['calendar', 'Registration opens', 'Tell me when registration opens for', 'daily', 'Registration is open'],
    ['release', 'A new release', 'Tell me about every new release of', 'weekly', 'The new version is available'],
    ['news', 'News on a topic', 'Every week, tell me what changed around', 'weekly', 'The decision is announced'],
  ];

  // focus: { id, open } of a Watch to show once it is drawn. telegram is null
  // until the rest (loadRest) has answered once.
  const changes = new Map();
  const page = { token: 0, data: null, restToken: 0, rest: null, archive: [], telegram: null, focus: null, showEnded: false,
    showArchive: false, follow: null, followTries: 0, composer: null, pending: null, detail: null,
    notify: null, refocus: null, filter: '' };
  // A Watch the page started runs at once; the page looks again until its
  // first run is there (seconds), then stops (FOLLOW_MAX looks).
  const FOLLOW_DELAYS = [15000, 30000, 60000, 120000];
  const FOLLOW_MAX = 12;

  function el(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function data(tag, className, text) {
    // The task and a finding are the reader's or the model's words.
    const element = el(tag, className, text);
    element.setAttribute('data-i18n-skip', '');
    return element;
  }

  function glyph(name, className) {
    const span = el('span', className);
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = SVG[name];
    return span;
  }

  function button(className, text, handler) {
    const control = el('button', className, text);
    control.type = 'button';
    if (handler) control.addEventListener('click', handler);
    return control;
  }

  // A Watch id in a selector (hex from the server; CSS.escape where there is one).
  function cssId(value) {
    return window.CSS?.escape ? window.CSS.escape(String(value)) : String(value).replace(/["\\]/g, '\\$&');
  }

  function body() {
    return document.getElementById('watchDashBody');
  }

  // --- what a Watch is right now ------------------------------------------

  // The run a Watch is shown by: its last one, but for an unread Watch the
  // newest that told something (a finding, a question, the goal). A quiet run
  // after it moves last_run on and leaves `unread` set (agent_watches.turn_ended);
  // the card read "Found something · Nothing new." and a question lost its
  // Decide.
  const TELLS = ['finding', 'needs_you', 'done'];
  function shownRun(watch) {
    const last = watch.last_run;
    if (!watch.unread || TELLS.includes(last?.outcome)) return last;
    const told = (Array.isArray(watch.looks) ? watch.looks : []).filter(look => look?.at && TELLS.includes(look.outcome));
    return told[told.length - 1] || last;
  }

  function stateOf(watch) {
    if (watch.unread && shownRun(watch)?.outcome === 'needs_you' && watch.status !== 'done') return 'needs';
    if (watch.unread) return 'fresh';
    if (watch.status === 'active' || watch.status === 'paused') return 'watching';
    return 'ended';
  }

  // What Claude and ChatGPT do on a schedule (plan-schedules.js).
  const plans = () => App.planSchedules?.items() || [];

  // Nothing runs, waits or wants the reader: the field is the page. One that
  // is being written in stays when a computer answers meanwhile.
  function idle(info) {
    if ((Array.isArray(info?.watches) ? info.watches : []).some(watch => stateOf(watch) !== 'ended')) return false;
    return !plans().length || Boolean(page.composer?.element.isConnected && page.composer.hasDraft());
  }

  function scheduleOf(watch) {
    return App.watchComposer?.scheduleText ? App.watchComposer.scheduleText(watch)
      : App.watchFields?.scheduleLabel ? App.watchFields.scheduleLabel(watch) : watch.interval;
  }

  // Its first run has not ended: due now, or going. Its start moves
  // next_run_at on to the following time at once (agent_watches.claim), so a
  // first run under way says so by `looking` alone.
  function firstRunPending(watch) {
    return watch.status === 'active' && !watch.last_run
      && (watch.looking === true || Date.parse(watch.next_run_at || '') <= Date.now() + 60000);
  }

  // A chat the page opened for its Watch (agent_watches.create, own_chat) is
  // in the sidebar once a run of it answered, a failed one too
  // (routers/agent.py _save_interrupted); a run that did not start (a busy
  // chat's retry, a refusal) wrote none. A Watch started in a chat (the
  // agent's proposal, the pill's sheet) has its chat already, also one whose
  // entry an earlier page Watch named "agent_watch_…". A Watch from before
  // own_chat is told by that name.
  const ANSWERED = ['finding', 'needs_you', 'done', 'quiet', 'failed'];
  function chatPending(watch) {
    if (!watch.bookmark_id) return true;
    const own = typeof watch.own_chat === 'boolean' ? watch.own_chat
      : String(watch.bookmark_id).startsWith('agent_watch_');
    if (!own) return false;
    const runs = [...(Array.isArray(watch.looks) ? watch.looks : []), watch.last_run];
    return !runs.some(run => ANSWERED.includes(run?.outcome));
  }

  // Asked for a moment ago ("Run now"): the scheduler takes it any second.
  function dueNow(watch) {
    const at = Date.parse(watch.next_run_at || ''), late = Date.now() - at;
    return late >= -2000 && late < 5 * 60000 && !(Date.parse(watch.last_run?.at) >= at);
  }

  function looking(watch) {
    if (watch.event_type) return watch.status === 'active' && watch.looking === true;
    return watch.status === 'active' && (watch.looking === true || firstRunPending(watch) || dueNow(watch));
  }

  // Something that runs once (agent_watches.ONCE).
  const isOnce = watch => watch.interval === 'once';
  const unrun = watch => isOnce(watch) && watch.status === 'done' && !['ran', 'user'].includes(watch.ended);

  function eventFailure(look) {
    if (look.outcome === 'expired') return App.t('This event expired after two hours without starting.');
    if (look.reason === 'allowance') return App.t('There was not enough allowance. This event will not run again.');
    return App.t('This event did not finish. It will not run again.');
  }

  // The one line under the task: what its last run found, or where it stands.
  function lineOf(watch) {
    const last = shownRun(watch);
    if (unrun(watch)) return App.watchFields.unrunLine(watch.ended);
    if (isOnce(watch) && !last?.summary) return looking(watch) ? App.t('Running now.') : App.t('Once', null, 'watch schedule');
    const summary = last?.summary || '';
    if (watch.status === 'done') {
      if (watch.ended === 'goal') return summary || App.t('It reached its goal.');
      if (watch.ended === 'chat_gone') return App.t('Its chat was deleted.');
      if (watch.ended === 'google_data') return App.t('Its chat now holds Google information, so it no longer runs on a schedule.');
      if (watch.ended === 'cannot_run') return App.t('It could not start in its chat any more and has ended.');
      return summary || App.t('Ended.');
    }
    if (last?.outcome === 'needs_you') return summary || App.t('A reviewer stopped it. Open the chat to decide.');
    if (['finding', 'done'].includes(last?.outcome) && summary) return summary;
    if (watch.event_type) {
      if (last && kindOf(last.outcome) === 'missed') return eventFailure(last);
      if (watch.status === 'paused') return App.t('Paused');
      if (looking(watch)) return App.t('Running now.');
      return watch.pending_events ? App.t('Queued events') : App.t('Waiting for a webhook');
    }
    if (watch.status === 'paused') return App.t('Paused. It looks again once you resume it.');
    if (firstRunPending(watch)) return App.t('Its first look is under way.');
    if (!last) return App.t('No looks yet.');
    if (last.outcome === 'quiet') return App.t('Nothing new.');
    if (last.reason === 'allowance') return App.t('The last look did not finish: the day’s allowance was used up. It tries again on schedule.');
    return App.t('The last look did not finish. It tries again on schedule.');
  }

  // A line that is the model's finding stays as written; ours is translated already.
  function isFinding(watch) {
    const shown = shownRun(watch);
    return Boolean(shown?.summary) && (TELLS.includes(shown?.outcome)
      || (watch.status === 'done' && watch.ended === 'goal'));
  }

  function kindOf(outcome) {
    if (outcome === 'finding' || outcome === 'done') return 'found';
    if (outcome === 'needs_you') return 'needs';
    if (outcome === 'quiet') return 'quiet';
    return 'missed';
  }

  function looksOf(watch) {
    const looks = Array.isArray(watch.looks) ? watch.looks.filter(look => look && look.at) : [];
    const last = watch.last_run;
    // A run that had run already is no look of its own (agent_watches.py _legacy_look).
    if (looks.length || !last?.at || !last.outcome || last.outcome === 'already_ran') return looks;
    return [{ at: last.at, outcome: last.outcome, summary: last.summary || '' }];
  }

  // One look and no run before it: its first. A Watch from before the looks
  // were kept shows only its last run, and `runs` says there were more.
  function onlyFirst(watch, looks) {
    return looks.length === 1 && !(Number(watch.runs) > 1);
  }

  // What the dots say, for a screen reader.
  function pulseSaid(looks, { first = true } = {}) {
    if (!looks.length) return App.t('No looks yet.');
    const found = looks.filter(look => kindOf(look.outcome) === 'found').length;
    const needs = looks.filter(look => kindOf(look.outcome) === 'needs').length;
    const missed = looks.filter(look => kindOf(look.outcome) === 'missed').length;
    const n = looks.length;
    const parts = [];
    if (n === 1 && first) parts.push(App.t(found ? 'Its first look found something.' : 'Its first look found nothing new.'));
    else if (n === 1) parts.push(App.t(found ? 'Its last look found something.' : 'Its last look found nothing new.'));
    else if (!found) parts.push(App.t('Nothing found in the last {n} looks.', { n }));
    else parts.push(App.t(found === 1 ? 'Found something once in the last {n} looks.'
      : 'Found something {found} times in the last {n} looks.', { n, found }));
    if (needs) parts.push(App.t(needs === 1 ? 'Once it needed you.' : '{needs} times it needed you.', { needs }));
    if (missed) parts.push(App.t(missed === 1 ? 'One look did not finish.' : '{missed} looks did not finish.', { missed }));
    return parts.join(' ');
  }

  function dots(looks, { next = false, now = false } = {}) {
    const row = el('span', 'aw-dots');
    row.setAttribute('aria-hidden', 'true');
    for (const look of looks) row.append(el('span', 'aw-dot is-' + kindOf(look.outcome)));
    if (next) row.append(el('span', 'aw-dot is-next' + (now ? ' is-now' : '')));
    return row;
  }

  // --- pictures ---------------------------------------------------------------

  function picture(watch, size = '') {
    const frame = el('span', 'aw-picture' + (size ? ' is-' + size : ''));
    frame.setAttribute('aria-hidden', 'true');
    const image = watch.image;
    const symbol = SVG[isOnce(watch) ? 'clock' : 'eye'];
    if (image?.url) {
      frame.classList.add('is-' + (['item', 'article', 'logo'].includes(image.kind) ? image.kind : 'item'));
      const img = el('img');
      img.src = image.url;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        frame.className = 'aw-picture is-symbol' + (size ? ' is-' + size : '');
        frame.innerHTML = symbol;
      }, { once: true });
      frame.append(img);
    } else {
      frame.classList.add('is-symbol');
      frame.innerHTML = symbol;
    }
    return frame;
  }

  // --- the list: rows, and what they stand under -------------------------------

  // A task nobody named is called by the beginning of its words: its first sentence is enough, where it is one.
  function planTitle(item) {
    const [, words, end] = (item.source === 'consens' && !item.given && /^(.{10,70}?\p{L}{3})([.!?])\s/u.exec(item.name)) || [];
    return words && !/(?:bzw|inkl|exkl|evtl|etc)$/i.test(words) ? words + (end === '?' ? end : '') : item.name;
  }

  function planMark(item, size = '') {
    const frame = el('span', 'aw-picture is-plan' + (size ? ' is-' + size : ''));
    frame.setAttribute('aria-hidden', 'true');
    const mark = App.createModelMark?.(App.connect?.PROVIDERS[item.plan]?.family);
    if (mark) frame.append(mark);
    return frame;
  }

  // A run of a plan's task as the page's own looks. Most say nothing about whether they found anything.
  const PLAN_KINDS = { needs: 'needs', failed: 'missed', stopped: 'missed', missed: 'missed' };
  const planKind = run => PLAN_KINDS[run.state] || 'quiet';

  // The group of a time ahead. One that has passed is due any moment now, or
  // waits for its computer: it stands with today's.
  function daysTo(at) {
    const day = App.format.toDate(at);
    if (!at || !day) return Infinity;
    const midnight = moment => new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
    return Math.max(0, Math.round((midnight(day) - midnight(new Date())) / 86400000));
  }

  // When it runs next, as [day, time]: the group says "today", a week ahead
  // has names, and further off the date is enough.
  function ahead(at) {
    const days = daysTo(at);
    if (days === Infinity) return [];
    if (days >= 7) return [App.format.date(at, days < 300 ? { year: false } : {})];
    return [days === 0 ? '' : days === 1 ? App.t('Tomorrow') : App.format.weekday(at), App.format.time(at)];
  }

  // What a row says, whatever it is. `sign`: why it is new. `at` orders it.
  const SIGNS = { needs: 'Needs you', found: 'Found something', goal: 'Goal reached', ended: 'Ended', failed: 'Did not finish',
    ran: 'Done', unrun: 'Did not run' };

  function signDot(sign) {
    const dot = el('span', 'aw-sign is-' + sign);
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }

  // One that never ran in a chat of its own: its panel says why.
  const chatless = watch => unrun(watch) && chatPending(watch);

  function watchEntry(watch) {
    const state = stateOf(watch);
    const now = looking(watch);
    const run = shownRun(watch);
    const sign = state === 'needs' ? 'needs' : state !== 'fresh' ? '' : unrun(watch) ? 'unrun' : isOnce(watch) ? 'ran' : watch.ended === 'goal' ? 'goal' : watch.status === 'done' ? 'ended' : 'found';
    const group = sign ? 'new' : state === 'ended' ? 'ended' : watch.status === 'paused' ? 'paused' : now || daysTo(watch.next_run_at) === 0 ? 'today' : 'upcoming';
    // Its group already says "Paused" or "Ended"; what it found stays.
    const quiet = !isFinding(watch) && run?.outcome !== 'needs_you'
      && ((group === 'paused' && !(watch.event_type && run)) || (group === 'ended' && !run?.summary && watch.ended === 'user'));
    const past = group === 'new' || group === 'ended';
    return { id: watch.id, group, sign, now, at: (past ? run?.at || watch.created_at : watch.next_run_at) || '', mark: picture(watch), title: watch.task,
      line: quiet ? '' : lineOf(watch), own: isFinding(watch),
      when: past ? [run?.at ? App.format.relative(run.at) : ''] : now ? [App.t(isOnce(watch) ? 'Running now' : 'Looking now')] : group === 'paused' ? [] : watch.event_type ? [App.t('Webhook')] : ahead(watch.next_run_at),
      dialog: Boolean(watch.event_type) || !sign || chatless(watch), open: opener => (sign && !watch.event_type && !chatless(watch) ? openChat(watch) : openDetail(watch.id, opener)) };
  }

  function planEntry(item) {
    const schedules = App.planSchedules;
    const now = schedules.running(item);
    const sign = schedules.attention(item);
    const [last] = item.runs;
    const { words, own } = sign === 'needs' && last.needs ? { words: last.needs, own: true } : schedules.line(item);
    const group = sign ? 'new' : item.over ? 'ended' : now ? 'today' : !item.enabled ? 'paused' : daysTo(item.next) === 0 ? 'today' : 'upcoming';
    const past = group === 'new' || group === 'ended';
    // What a helper needs stands in the panel, not in the chat.
    const chat = Boolean(item.chat) && ['needs', 'ran', 'failed'].includes(sign) && (sign !== 'needs' || last?.state === 'needs');
    // Another app starts it: where and when, and the way into consens.
    if (item.source !== 'consens' && group !== 'ended') {
      const next = now ? [App.t('Running now')] : item.enabled ? ahead(item.next) : [App.t('Paused')];
      return { id: item.key, group, sign, now, theirs: true, at: (past ? last?.at || item.last : item.next) || '', mark: planMark(item), title: planTitle(item), away: item.away, when: [],
        line: sign === 'needs' ? words : [schedules.placeOf(item), next.filter(Boolean).join(', ')].filter(Boolean).join(' · '), own: sign === 'needs' && own,
        take: App.planTasks?.takeable(item) ? opener => App.watchSheet.open({ taken: item, task: item.prompt, trigger: opener, source: 'watch_page', onStarted: () => restoreFocus({ id: item.key }) }) : null,
        open: opener => openDetail(item.key, opener) };
    }
    return { id: item.key, group, sign, now, at: (past ? last?.at || item.last : item.next) || '', mark: planMark(item), title: planTitle(item), line: words, own, away: item.away,
      when: past ? [last || item.last ? App.format.relative(last?.at || item.last) : ''] : now ? [App.t('Running now')] : group === 'paused' ? [] : ahead(item.next),
      dialog: !chat, open: opener => (chat ? openPlanChat(item) : openDetail(item.key, opener)) };
  }

  function row({ id, group, sign, now, mark, title, line, own, when, away, theirs, take, dialog = true, open: run }) {
    const item = el('li', 'aw-row is-' + group + (away ? ' is-away' : '') + (theirs ? ' is-theirs' : ''));
    item.dataset.watchId = id;
    const open = el('button', 'aw-open');
    open.type = 'button';
    if (sign) open.append(el('span', 'visually-hidden', App.t(SIGNS[sign])));
    const text = el('span', 'aw-text');
    text.append(data('span', 'aw-title', title));
    if (line) text.append((own ? data : el)('span', 'aw-line', line));
    open.append(mark, text);
    const [day, time] = when;
    if (day || time || sign) {
      const box = el('span', 'aw-when' + (now ? ' is-now' : ''));
      box.setAttribute('data-i18n-skip', '');
      if (sign) box.append(signDot(sign));
      if (day) box.append(el('span', '', day));
      // A phone keeps the day alone: the panel has the hour.
      if (time) box.append(el('span', day ? 'aw-when-hour' : '', (day ? ', ' : '') + time));
      open.append(box);
    }
    if (dialog) open.setAttribute('aria-haspopup', 'dialog');
    open.addEventListener('click', () => run(open));
    item.append(open);
    if (take) {
      const over = button('connect-btn is-quiet is-small', App.t('Take over'), () => take(over));
      over.setAttribute('aria-label', App.t('Take over “{name}”', { name: title }));
      over.setAttribute('aria-haspopup', 'dialog');
      item.append(over);
    }
    return item;
  }

  function listOf(entries) {
    const list = el('ul', 'aw-list');
    entries.forEach(entry => list.append(row(entry)));
    return list;
  }

  const GROUPS = [['new', 'What’s new'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['paused', 'Paused']];
  const timeOf = entry => Date.parse(entry.at) || 0;

  // What needs the reader leads the new ones, then the latest; what runs now
  // leads today; ahead, the next one. Without a time it stands last.
  function inOrder(group, entries) {
    if (group === 'new' || group === 'ended') return entries.sort((a, b) => (b.sign === 'needs') - (a.sign === 'needs') || timeOf(b) - timeOf(a));
    return entries.sort((a, b) => b.now - a.now || (timeOf(a) || Infinity) - (timeOf(b) || Infinity) || 0);
  }

  function section(key, label, entries) {
    const box = el('section', 'aw-section');
    const head = el('h2', 'aw-section-title', App.t(label));
    head.id = 'awGroup-' + key;
    box.setAttribute('aria-labelledby', head.id);
    box.append(head, listOf(entries));
    return box;
  }

  function sections(entries) {
    const fragment = document.createDocumentFragment();
    for (const [key, label] of GROUPS) {
      const own = inOrder(key, entries.filter(entry => !entry.theirs && entry.group === key));
      if (own.length) fragment.append(section(key, label, own));
    }
    const theirs = GROUPS.flatMap(([key]) => inOrder(key, entries.filter(entry => entry.theirs && entry.group === key)));
    if (theirs.length) fragment.append(section('theirs', 'Not in consens yet', theirs));
    return fragment;
  }

  // Whose the rows are, once there is more than one kind and enough of them
  // for a look to be lost in.
  const FEW = 6;
  function sourcesOf(watches, tasks) {
    if (watches.length + tasks.length <= FEW) return [];
    const names = App.connect?.PROVIDERS || {};
    return [...(watches.length ? [['consens', 'Watches']] : []),
      ...Object.keys(names).filter(plan => tasks.some(item => item.plan === plan)).map(plan => [plan, names[plan].name])];
  }

  function filterBar(sources) {
    const bar = el('div', 'aw-filter');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', App.t('Show'));
    for (const [key, name] of [['', App.t('All')], ...sources]) {
      const choice = button('aw-filter-choice', name, () => {
        page.filter = key;
        page.refocus = { selector: `.aw-filter-choice[data-key="${key}"]` };
        draw();
      });
      choice.dataset.key = key;
      choice.setAttribute('data-i18n-skip', '');
      choice.setAttribute('aria-pressed', String(page.filter === key));
      bar.append(choice);
    }
    return bar;
  }

  // --- the empty page and the guest's ---------------------------------------------

  function hero({ guest = false, message = '' } = {}) {
    const box = el('section', 'aw-hero');
    const title = el('h2', 'aw-hero-title', App.t('What should the Agent keep an eye on?'));
    title.id = 'awHeroTitle';
    box.setAttribute('aria-labelledby', title.id);
    const mark = glyph('eye', 'aw-hero-glyph');
    const native = nativeTabs();
    const intro = App.t('The Agent looks on your schedule and writes to you only when something changes.');
    box.append(mark, title, el('p', 'aw-hero-text', message || intro));
    if (message) return box;
    const slot = el('div', 'aw-hero-compose');
    box.append(slot);
    const starters = el('div', 'aw-starters');
    starters.setAttribute('role', 'group');
    starters.setAttribute('aria-label', App.t('Ways to begin'));
    for (const [icon, label, words, interval, goal] of STARTERS) {
      const starter = button('aw-starter', App.t(label), async () => {
        const field = composer();
        if (!field || field.isBusy()) return;
        if (native && field.hasDraft()) {
          const owner = window.auth?.currentUser?.uid;
          const replace = await App.confirm({
            title: App.t('Replace this draft?'),
            body: App.t('The new example replaces your text and clears “Done when”.'),
            confirmLabel: App.t('Replace'), danger: true,
          });
          // A refresh or sign-out can replace the whole page while the dialog is open.
          if (!replace || !starter.isConnected || owner !== window.auth?.currentUser?.uid || field.isBusy()) return;
          field.reset({ reload: false });
        }
        field.setTask(App.t(words) + ' ', { interval, starter: true, goalExample: App.t(goal) });
        field.focus();
      });
      starter.dataset.starter = icon;
      starter.prepend(glyph(icon, 'aw-starter-icon'));
      starters.append(starter);
    }
    box.append(starters);
    if (guest) {
      const note = el('p', 'aw-hero-note');
      note.append(el('span', '', App.t('Already have Watches?')), document.createTextNode(' '),
        button('text-link aw-hero-login', App.t('Log in'), event => ui()?.requireAccount?.({}, event.currentTarget)));
      box.append(note);
    } else {
      box.append(el('p', 'aw-hero-note', App.t(App.native ? 'You can also start one from “…” under any answer in a chat.'
        : 'You can also start one from the eye under any answer in a chat.')));
      if (App.planTasks?.targets().length) {
        const own = el('p', 'aw-hero-note');
        own.append(button('text-link', App.t('Schedule a task with your own plan'),
          event => App.watchSheet.open({ plan: true, trigger: event.currentTarget, source: 'watch_page', onStarted: showStarted })));
        box.append(own);
      }
    }
    return box;
  }

  // --- the one field ------------------------------------------------------------

  // A task of the user's own plan has no key of its own: its id names it on its computer.
  const showStarted = made => focusWatch(plans().find(item => item.source === 'consens' && item.id === made.id)?.key || made.id, { open: false });

  function composer() {
    if (!page.composer && App.watchComposer) {
      page.composer = App.watchComposer.create({ mode: 'hero', source: 'watch_page', onStarted: showStarted });
    }
    return page.composer;
  }

  // Where the reader is typing, taken before a redraw moves the field.
  function typing() {
    const active = document.activeElement;
    if (!page.composer || !page.composer.element.contains(active)) return null;
    return { node: active, selection: 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null };
  }

  // The same field at every redraw, so what is typed survives it.
  function placeComposer(host, typed = null) {
    const field = composer();
    if (!field || !host) return;
    host.append(field.element);
    // Measured in the page: outside of it the field has no height.
    field.resize();
    if (typed?.node.isConnected && document.activeElement !== typed.node) {
      typed.node.focus({ preventScroll: true });
      if (typed.selection) typed.node.setSelectionRange(...typed.selection);
    }
  }

  function syncComposerOptions() {
    const info = page.data;
    if (!info || !page.composer) return;
    page.composer.setOptions({ intervals: Array.isArray(info.intervals) ? info.intervals : undefined,
      limitReached: Number(info.active_count) >= Number(info.active_limit), once: info.once });
  }

  // --- the foot: where findings go, the ended ones, the archive -----------------------

  function footer(ended, { empty = false } = {}) {
    // Before the rest is there the foot only keeps its place: its links
    // depend on it, and none of them may change under the reader.
    const waiting = page.telegram === null;
    const foot = el('footer', 'aw-foot' + (waiting ? ' is-waiting' : ''));
    const notes = App.planSchedules?.notes() || [];
    if (notes.length) foot.append(planNotes(notes));
    const links = el('div', 'aw-foot-links');
    const webhook = button('aw-foot-link', App.t('Set up a webhook'), event => openWebhook(event.currentTarget));
    webhook.dataset.key = 'webhook';
    links.append(webhook);
    const drawers = [];
    // Where findings go matters once something runs; the empty page keeps to its question.
    if (!empty) {
      const notify = button('aw-foot-link', App.t('Notifications'), event => openNotifications(event.currentTarget));
      notify.dataset.key = 'notify';
      links.append(notify);
    }
    const drawer = (key, label, count, open, fill) => {
      const id = 'awDrawer-' + key;
      const toggle = button('aw-foot-link', '', () => {
        page[open] = !page[open];
        page.refocus = { selector: '.aw-foot-link[data-key="' + key + '"]' };
        draw();
      });
      toggle.dataset.key = key;
      toggle.setAttribute('aria-expanded', String(page[open]));
      toggle.setAttribute('aria-controls', id);
      toggle.append(el('span', '', App.t(label)), el('span', 'aw-count', String(count)));
      links.append(toggle);
      const box = el('section', 'aw-drawer is-' + key);
      box.id = id;
      box.hidden = !page[open];
      box.setAttribute('aria-label', App.t(label));
      if (page[open]) fill(box);
      drawers.push(box);
    };
    if (ended.length) drawer('ended', 'Ended', ended.length, 'showEnded', box => box.append(listOf(inOrder('ended', ended))));
    if (page.archive.length) drawer('archive', 'Earlier Watches', page.archive.length, 'showArchive', archive);
    if (links.childElementCount) foot.append(links);
    const fragment = document.createDocumentFragment();
    if (waiting || foot.childElementCount) fragment.append(foot, ...drawers);
    return fragment;
  }

  // What is to do about the computers and their plans, a quiet line each.
  function planNotes(notes) {
    const box = el('div', 'aw-notes');
    for (const { key, words, action, link, dismiss } of notes) {
      const note = el('p', 'aw-note');
      const said = el('span', '', words);
      said.setAttribute('data-i18n-skip', '');
      note.append(said);
      // One control ends the sentence, several have a line of their own.
      const place = [action, link, dismiss].filter(Boolean).length > 1 ? el('span', 'aw-note-actions') : note;
      if (place !== note) note.append(place);
      const add = (control, name) => {
        control.dataset.key = name;
        control.setAttribute('data-i18n-skip', '');
        place.append(document.createTextNode(' '), control);
      };
      // Beside something to do, the rest is quieter.
      const second = action ? ' is-quiet' : '';
      if (action) add(button('text-link aw-note-action', action.label, event => action.run(event.currentTarget, showStarted)), key);
      if (link) add(Object.assign(el('a', 'text-link aw-note-action' + second, link.label), { href: link.href, target: '_blank', rel: 'noopener' }), action ? key + ':link' : key);
      if (dismiss) add(button('text-link aw-note-action' + second, dismiss.label, event => {
        // It goes with its button, so the focus moves on to the next line.
        event.currentTarget.blur();
        page.refocus = { selector: '.aw-foot-link[data-key="notify"]' };
        dismiss.run();
      }), key + ':dismiss');
      box.append(note);
    }
    return box;
  }

  function archive(box) {
    box.append(el('p', 'aw-archive-note',
      App.t('Before Watches ran the Agent, they asked a question again on a schedule. They are archived: nothing checks them any more, and their pages stay as they last were.')));
    const list = el('ul', 'aw-archive-list');
    for (const watch of page.archive) {
      const item = el('li', 'aw-archive-row');
      const link = data('a', 'aw-archive-link', watch.question || '');
      link.href = watch.share_path || '/app/watches';
      const when = watch.last_run_at || watch.updated_at || watch.created_at;
      item.append(link);
      if (when) item.append(el('span', 'aw-archive-when', App.t('Last checked {date}', { date: App.format.date(when) })));
      list.append(item);
    }
    box.append(list);
  }

  // --- Notifications: mail and Telegram ----------------------------------------------

  function telegramRow() {
    const state = page.telegram || {};
    const item = el('div', 'aw-channel');
    const copy = el('div', 'aw-channel-copy');
    copy.append(el('span', 'aw-channel-title', 'Telegram'));
    const note = el('p', 'aw-channel-note');
    copy.append(note);
    const actions = el('div', 'aw-channel-actions');
    item.append(copy, actions);
    const add = (label, handler, className = 'wd-button') => {
      const control = button(className, label, handler);
      actions.append(control);
      return control;
    };
    if (!state.configured) {
      note.textContent = App.t('Telegram is not available right now.');
      return item;
    }
    if (state.connected) {
      const name = state.telegram_username ? '@' + state.telegram_username : (state.telegram_first_name || '');
      note.textContent = name ? App.t('Connected to {name}. Each Watch writes there too, unless you turn it off in its panel.', { name })
        : App.t('Connected. Each Watch writes there too, unless you turn it off in its panel.');
      add(App.t('Send test'), async function () {
        this.disabled = true;
        try {
          await ui().api('POST', '/api/my/telegram/test', {});
          App.toast?.({ message: App.t('A test message is on its way.') });
        } catch (error) {
          App.toast?.({ message: App.userError(error, { fallback: 'Try again.' }) });
        } finally { this.disabled = false; }
      });
      add(App.t('Disconnect'), async function () {
        const confirmed = await App.confirm({ title: App.t('Disconnect Telegram?'),
          body: App.t(mailOn() ? 'Your Watches then write only by email.' : 'Email is off too. What your Watches find is then only in their chats.'), confirmLabel: App.t('Disconnect'), danger: true });
        if (!confirmed) return;
        this.disabled = true;
        try {
          const result = await ui().api('DELETE', '/api/my/telegram', {});
          page.telegram = result.telegram || { configured: true, connected: false };
          App.watchState?.setTelegram?.(page.telegram);
          telegramChanged();
        } catch (error) {
          this.disabled = false;
          App.toast?.({ message: App.userError(error, { fallback: 'Try again.' }) });
        }
      }, 'text-link');
      return item;
    }
    const idle = App.t('Get what your Watches find as a chat message too.');
    note.textContent = idle;
    const connect = add(App.t('Connect Telegram'), () => {
      ui().connectTelegram(next => {
        page.telegram = next;
        App.watchState?.setTelegram?.(next);
        telegramChanged();
      });
    });
    const cancel = add(App.t('Cancel'), () => ui().cancelTelegramPairing(), 'text-link');
    // A pairing that ends without a connection says why under the button;
    // the button alone looked as if nothing had happened.
    const sync = (status, detail) => {
      const waiting = status === 'waiting';
      connect.disabled = waiting;
      connect.textContent = App.t(waiting ? 'Waiting for Telegram…' : 'Connect Telegram');
      cancel.hidden = !waiting;
      note.textContent = waiting ? App.t('Press Start in Telegram. This updates by itself.')
        : status === 'expired' ? App.t('Telegram did not confirm in time. Connect again to get a new link.')
          : status === 'failed' ? App.userError(detail, { fallback: App.t('Telegram couldn’t be connected. Try again.') })
            : idle;
    };
    const unsubscribe = ui().onTelegramStatus?.((status, detail) => {
      if (!item.isConnected) { unsubscribe?.(); return; }
      sync(status, detail);
    });
    sync(ui().telegramStatus?.());
    return item;
  }

  // The account's one switch for all mail; false outranks each Watch's and task's own.
  const mailOn = () => App.userSettings?.get?.('watch_emails') !== false;

  function mailRow() {
    const item = el('div', 'aw-channel is-switch');
    const copy = el('div', 'aw-channel-copy');
    const title = el('span', 'aw-channel-title', App.t('Email'));
    title.id = 'wdAllEmail-label';
    const note = el('p', 'aw-channel-note');
    copy.append(title, note);
    const control = switchControl('all-email', title.id, mailOn(),
      value => App.userSettings?.set?.('watch_emails', value ? null : false));
    const sync = () => {
      const address = window.auth?.currentUser?.email || '';
      control.setAttribute('aria-checked', String(mailOn()));
      note.textContent = !mailOn() ? App.t('Off for all Watches and tasks. What they find is in their chats.')
        : address ? App.t('Watches write to {address} when they find something, tasks when they have run.', { address })
          : App.t('Watches write when they find something, tasks when they have run.');
    };
    sync();
    page.syncMail = sync;
    item.append(copy, control);
    return item;
  }

  // In place of a Watch's or task's own switch while all mail is off. `key` is
  // that switch's, so that focus finds it once mail is on again.
  function mailOff(key) {
    const change = button('wd-pill', App.t('Change'), event => openNotifications(event.currentTarget));
    change.dataset.focusKey = key;
    change.dataset.dialogKey = key;
    return setting(key, App.t('Email'), App.t('Off for all Watches and tasks'), { action: change });
  }

  function channels() {
    const box = el('div', 'aw-channels');
    box.append(mailRow(), telegramRow());
    return box;
  }

  function sheet(className, titleText) {
    const dialog = el('dialog', 'modal wd-sheet ' + className);
    const content = el('div', 'modal-content wd-sheet-content');
    const close = button('close close-button wd-sheet-close', '', () => App.modalDialog?.close(dialog));
    close.setAttribute('aria-label', App.t('Close'));
    close.innerHTML = App.closeIcon ? App.closeIcon() : '';
    const head = el('div', 'wd-sheet-head');
    const title = el('h2', 'wd-sheet-title', titleText);
    title.id = className + '-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const main = el('div', 'wd-sheet-main');
    // What stands under the title, beside the picture (one Watch's panel).
    const state = el('div', 'wd-sheet-state');
    content.append(close, head, title, state, main);
    dialog.append(content);
    document.body.append(dialog);
    return { dialog, content, head, title, state, main, close };
  }

  const webhookAccess = () => App.t('The Agent can read this chat and research public web pages. Results stay in the chat. Each run uses your allowance.');
  let webhookSheet = null;

  function openWebhook(opener) {
    const owner = window.auth?.currentUser?.uid;
    if (!owner || webhookSheet) return;
    const parts = sheet('wd-webhook', App.t('Set up a webhook'));
    webhookSheet = parts;
    const { dialog, main } = parts;
    const current = () => dialog.open && owner === window.auth?.currentUser?.uid;
    App.modalDialog.bind(dialog, { onClose() {
      main.replaceChildren();
      dialog.remove();
      webhookSheet = null;
    } });
    const form = el('form', 'wd-edit');
    function field(tag, id, label, maxLength) {
      const input = el(tag, 'wd-edit-input');
      const name = el('label', 'wd-setting-label', label);
      name.htmlFor = input.id = id;
      Object.assign(input, { required: true, maxLength, autocomplete: 'off' });
      form.append(name, input);
      return input;
    }
    const task = field('textarea', 'wdHookTask', App.t('Task'), 1000);
    task.rows = 3;
    task.minLength = 8;
    const type = field('input', 'wdHookType', App.t('Exact event type'), 64);
    type.pattern = '[A-Za-z0-9][A-Za-z0-9._:\\x2d]{0,63}';
    type.placeholder = 'release.published';
    type.spellcheck = false;
    type.setAttribute('autocapitalize', 'none');
    const error = el('p', 'wd-edit-hint');
    error.setAttribute('role', 'alert');
    const submit = button('wd-button is-primary', App.t('Enable automatic runs'));
    submit.type = 'submit';
    form.append(el('p', 'wd-edit-hint', App.t('The sender must support a custom header and a JSON body with only type and id. The Agent receives only your task, so include everything it needs.')),
      el('p', 'wd-edit-hint', App.t('Anyone with the key can trigger this task with a matching event. End the Watch to revoke access.')),
      error, submit);
    main.append(el('p', 'wd-sheet-lead', webhookAccess()), form);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || !current()) return;
      submit.disabled = true;
      const body = { interval: 'event', task: task.value.trim(), event_type: type.value };
      try {
        if ((App.aiConsent && !(await App.aiConsent.ensure())) || !current()) return;
        const result = await ui().api('POST', '/agent/watches', body);
        if (!current()) return;
        replace(result.watch);
        const key = data('textarea', 'wd-edit-input');
        key.setAttribute('aria-label', App.t('Webhook header'));
        Object.assign(key, { rows: 4, readOnly: true, spellcheck: false, value: 'X-Consens-Webhook: ' + result.webhook_token });
        key.addEventListener('focus', () => key.select());
        const setup = el('div', 'wd-edit');
        const origin = String(window.APP_SITE_URL || location.origin).replace(/\/+$/, '');
        setup.append(data('code', 'wd-setting-value', 'POST ' + origin + '/api/watch-events'), key,
          data('code', 'wd-setting-value', JSON.stringify({ type: body.event_type, id: '123' })),
          el('p', 'wd-edit-hint', App.t('Send JSON with a unique ID per event. Reuse the same ID for retries.')));
        main.replaceChildren(el('p', 'wd-sheet-lead', App.t('Save this secret header now. You will only see it once.')), setup);
        key.focus();
      } catch (failure) {
        if (current()) error.textContent = App.userError(failure, { fallback: 'Try again.' }) + ' '
          + App.t('If the Watch was created without showing you the key, end it before trying again.');
      } finally {
        submit.disabled = false;
      }
    });
    App.modalDialog.open(dialog, { opener, focus: task });
  }

  function openNotifications(opener) {
    if (!page.notify?.dialog.isConnected) {
      page.notify = sheet('wd-notify', App.t('Notifications'));
      App.modalDialog?.bind(page.notify.dialog, { onClose: () => {
        const active = document.activeElement;
        if (active && active !== document.body && !page.notify.dialog.contains(active)) return;
        // Its opener may have been drawn again (Telegram connected): the same control.
        const panel = page.detail?.sheet.dialog.open ? page.detail.sheet.main.querySelector(`[data-focus-key="${page.notify.from}"]`) : null;
        (panel || body()?.querySelector('.aw-foot-link[data-key="notify"]'))?.focus({ preventScroll: true });
      } });
    }
    page.notify.from = opener?.dataset?.focusKey || 'telegram';
    fillNotifications();
    App.modalDialog?.open(page.notify.dialog, { opener, focus: page.notify.close });
  }

  function fillNotifications() {
    if (!page.notify) return;
    page.notify.main.replaceChildren(
      el('p', 'wd-sheet-lead', App.t('Where your Watches and tasks reach you.')), channels());
  }

  function telegramChanged() {
    if (page.notify?.dialog.open) fillNotifications();
    renderDetail();
    draw();
  }

  // --- one Watch: its panel ------------------------------------------------------

  function watchById(id) {
    return (page.data?.watches || []).find(watch => watch.id === id) || null;
  }

  const planById = id => plans().find(item => item.key === id) || null;

  function openDetail(id, opener) {
    if (!watchById(id) && !planById(id)) return;
    App.watchComposer?.dismissConfirmation?.();
    if (!page.detail?.sheet.dialog.isConnected) {
      const parts = sheet('wd-detail', '');
      // The sticky actions can cover a focused setting without putting
      // it outside the scrollport. Their height depends on the actions and language.
      parts.main.addEventListener('focusin', ({ target }) => {
        if (!target.matches(':focus-visible') || target.closest('.wd-detail-actions')) return;
        const actions = parts.main.querySelector('.wd-detail-actions');
        if (!actions?.offsetHeight) return;
        const row = target.closest('.wd-setting:not(.is-editing)') || target;
        const covered = row.getBoundingClientRect().bottom - actions.getBoundingClientRect().top;
        if (covered > 0) parts.content.scrollTop += Math.ceil(covered) + 8;
      });
      App.modalDialog?.bind(parts.dialog, { onClose: () => {
        const closed = page.detail?.id || '';
        page.detail?.error?.dismiss?.();
        if (page.detail) Object.assign(page.detail, { id: '', editing: '', draft: null, opening: null });
        // The row it came from was drawn again meanwhile (a switch, a poll):
        // focus goes to the same Watch's row or card, never to the page.
        const active = document.activeElement;
        if (closed && (!active || active === document.body || parts.dialog.contains(active))) restoreFocus({ id: closed });
      } });
      App.later?.load('native-gestures', { quiet: true });
      // A page's way back (top left on a phone); the cross stays for the panel.
      const back = el('span', 'wd-back');
      back.innerHTML = SVG.back;
      back.append(el('span', 'wd-back-label', App.t('Scheduled')));
      parts.close.append(back);
      page.detail = { sheet: parts, id: '', editing: '', draft: null };
    }
    Object.assign(page.detail, { id, editing: '', draft: null, opening: null });
    // modal-dialog.js reads the shape at each opening: a page on a phone.
    page.detail.sheet.dialog.dataset.presentation = phone() ? 'page' : 'sheet';
    const native = nativePage();
    page.detail.sheet.close.setAttribute('aria-label',
      native ? App.t('Back to {page}', { page: App.t('Scheduled') }) : App.t(phone() ? 'Back' : 'Close'));
    renderDetail();
    // Its card has done its work; the panel says it now.
    const watch = watchById(id);
    if (watch?.unread && chatless(watch)) {
      seen(watch);
      draw();
    }
    const task = planById(id);
    if (task && App.planSchedules.attention(task)) {
      App.planSchedules.look(task);
      draw();
    }
    const focus = native ? page.detail.sheet.title : page.detail.sheet.close;
    if (native) focus.tabIndex = -1;
    App.modalDialog?.open(page.detail.sheet.dialog, { opener, focus });
  }

  function closeDetail() {
    if (page.detail?.sheet.dialog.open) App.modalDialog?.close(page.detail.sheet.dialog);
  }

  function onceStatus(watch) {
    if (watch.status === 'done') return App.t(watch.ended === 'user' ? 'Deleted' : unrun(watch) ? 'Did not run' : 'Done');
    return looking(watch) ? App.t('Running now') : App.t('Runs {when}', { when: App.format.upcoming(watch.next_run_at) });
  }

  function statusLine(watch) {
    const p = el('p', 'wd-detail-status');
    const tone = watch.status === 'active' ? (looking(watch) ? 'is-now' : 'is-on')
      : watch.status === 'paused' ? 'is-off' : watch.ended === 'goal' ? 'is-on' : 'is-off';
    let text;
    if (isOnce(watch)) text = onceStatus(watch);
    else if (watch.event_type && watch.status === 'active') {
      text = looking(watch) ? App.t('Running now') : App.t('Webhook active');
    } else if (watch.status === 'active') {
      const first = !Number(watch.runs) && !looksOf(watch).length;
      text = looking(watch) ? App.t('Running · looking now') : watch.next_run_at
        ? App.t(first ? 'Running · first look {when}' : 'Running · next look {when}', { when: App.format.upcoming(watch.next_run_at) }) : App.t('Running');
    } else if (watch.status === 'paused') {
      text = App.t('Paused');
    } else {
      text = watch.ended === 'goal' ? App.t('Reached its goal') : App.t('Ended');
    }
    const words = el('span', '', text);
    words.setAttribute('data-i18n-skip', '');
    p.append(el('span', 'wd-status-dot ' + tone), words);
    return p;
  }

  function activity(watch) {
    const looks = looksOf(watch);
    // Without a look there is only when the next one comes, which the state
    // above says. One that ran before its looks were kept has none either.
    if (!looks.length && (watch.status === 'active' || Number(watch.runs) > 0)) return null;
    const box = el('section', 'wd-activity');
    const head = el('div', 'wd-activity-head');
    const first = onlyFirst(watch, looks);
    const title = el('h3', 'wd-activity-title', looks.length
      ? App.t(looks.length > 1 ? 'Last {n} looks' : first ? 'Its first look' : 'Its last look', { n: looks.length })
      : App.t('No looks yet'));
    head.append(title);
    const found = looks.filter(look => kindOf(look.outcome) === 'found').length;
    if (looks.length) {
      head.append(el('span', 'wd-activity-count', found === 0 ? App.t('Nothing found')
        : App.t(found === 1 ? '1 finding' : '{n} findings', { n: found })));
    }
    box.append(head);
    if (!looks.length) return box;
    const said = el('span', 'visually-hidden', pulseSaid(looks, { first }));
    said.setAttribute('data-i18n-skip', '');
    const strip = dots(looks, { next: watch.status === 'active', now: looking(watch) });
    strip.classList.add('is-large');
    if (looks.length >= 12) strip.classList.add('is-spread');
    const axis = el('div', 'wd-activity-axis');
    axis.setAttribute('aria-hidden', 'true');
    axis.setAttribute('data-i18n-skip', '');
    axis.append(el('span', '', App.format.date(looks[0].at)),
      el('span', '', watch.status === 'active' ? App.t('Next look') : App.format.date(looks[looks.length - 1].at)));
    box.append(said, strip, axis);
    return box;
  }

  // A one-time task: its result or why there is none, and nothing before it ran.
  function outcomeOf(watch) {
    if (watch.status !== 'done' || watch.ended === 'user') return null;
    const box = el('section', 'wd-finds');
    const own = isFinding(watch) && !unrun(watch);
    box.append(el('h3', 'wd-finds-title', App.t('Result')), (own ? data : el)('p', 'wd-find-text', lineOf(watch)));
    return box;
  }

  function finds(watch) {
    const history = looksOf(watch).filter(look => look.summary || kindOf(look.outcome) === 'missed');
    const entries = (watch.event_type ? history : history.slice(-6)).reverse();
    if (!entries.length) return null;
    const box = el('section', 'wd-finds');
    box.append(el('h3', 'wd-finds-title', App.t(watch.event_type ? 'Recent events' : 'What it found')));
    const list = el('ul', 'wd-finds-list');
    for (const look of entries) {
      const item = el('li', 'wd-find is-' + kindOf(look.outcome));
      item.append(el('span', 'aw-dot is-' + kindOf(look.outcome)));
      const text = look.summary ? data('span', 'wd-find-text', look.summary)
        : el('span', 'wd-find-text', watch.event_type ? eventFailure(look) : App.t('A look did not finish. It tried again on schedule.'));
      const when = el('span', 'wd-find-when', App.format.relative(look.at));
      when.setAttribute('data-i18n-skip', '');
      if (look.event_id) {
        const copy = el('span', 'wd-find-copy');
        copy.append(text, data('span', 'wd-setting-value', watch.event_type + ' · ' + look.event_id));
        item.append(copy, when);
      } else item.append(text, when);
      list.append(item);
    }
    box.append(list);
    return box;
  }

  function setting(key, label, value, { action, valueData = false } = {}) {
    const rowBox = el('div', 'wd-setting');
    rowBox.dataset.key = key;
    const copy = el('div', 'wd-setting-copy');
    copy.append(el('span', 'wd-setting-label', label), ...(value ? [(valueData ? data : el)('span', 'wd-setting-value', value)] : []));
    rowBox.append(copy);
    if (action) {
      if (nativeTabs()) {
        copy.id = 'wdSetting-' + key;
        action.setAttribute('aria-labelledby', copy.id);
      }
      rowBox.append(action);
    }
    return rowBox;
  }

  function toggle(key, label, note, checked, onFlip) {
    const id = 'wdSwitch-' + key;
    const rowBox = el('div', 'wd-setting');
    rowBox.dataset.key = key;
    const copy = el('div', 'wd-setting-copy');
    const name = el('span', 'wd-setting-label', label);
    name.id = id + '-label';
    copy.append(name, el('span', 'wd-setting-value', note));
    rowBox.append(copy, switchControl(key, name.id, checked, onFlip));
    return rowBox;
  }

  function switchControl(key, labelId, checked, onFlip) {
    const control = button('wd-switch');
    control.dataset.focusKey = key;
    // The notification dialog can replace its opener with this switch.
    control.dataset.dialogKey = key;
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-checked', String(Boolean(checked)));
    control.setAttribute('aria-labelledby', labelId);
    control.append(el('span', 'wd-switch-knob'));
    control.addEventListener('click', async () => {
      // One change at a time: a second click waits for the first.
      if (control.getAttribute('aria-busy') === 'true') return;
      control.setAttribute('aria-busy', 'true');
      try { await onFlip(control.getAttribute('aria-checked') !== 'true'); } finally { control.removeAttribute('aria-busy'); }
    });
    return control;
  }

  // `key` 'goal' | 'task'.
  function wordsEditor(watch, key) {
    const goal = key === 'goal';
    const rowBox = el('div', 'wd-setting is-editing');
    rowBox.dataset.key = key;
    const form = el('form', 'wd-edit');
    form.noValidate = true;
    const native = nativeTabs();
    const label = el('label', 'wd-setting-label', App.t(goal ? 'Done when' : 'Task'));
    const input = el(native || !goal ? 'textarea' : 'input', 'wd-edit-input');
    label.htmlFor = input.id = goal ? 'wdGoalInput' : 'wdTaskInput';
    if (native || !goal) {
      input.rows = goal ? 3 : 4;
      input.setAttribute('enterkeyhint', 'done');
    } else input.type = 'text';
    input.maxLength = goal ? 200 : 1000;
    // What is typed survives a redraw of the panel (a poll, back on the tab).
    input.value = page.detail.draft?.[key] ?? (watch[key] || '');
    input.placeholder = App.t(!goal ? 'What should I watch for?' : native ? 'When should the Watch end?' : 'registration is open');
    input.setAttribute('data-i18n-skip', '');
    input.setAttribute('autocomplete', 'off');
    input.addEventListener('input', () => { page.detail.draft = { ...page.detail.draft, [key]: input.value }; });
    const actions = el('div', 'wd-edit-actions');
    const cancel = button('text-link', App.t('Cancel'), () => {
      page.detail.editing = '';
      page.detail.draft = null;
      renderDetail({ focus: key });
    });
    const save = el('button', 'wd-button is-primary', App.t('Save'));
    save.type = 'submit';
    actions.append(cancel, save);
    form.append(label, input, ...(goal ? [el('p', 'wd-edit-hint', App.t('Leave it empty and it runs until you end it.'))] : []), actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      cancel.disabled = true;
      input.readOnly = true;
      const changed = await act(watch, '', { method: 'PATCH', body: { [key]: input.value.replace(/\s+/g, ' ').trim() } });
      save.disabled = false;
      cancel.disabled = false;
      input.readOnly = false;
      if (!form.isConnected || page.detail?.id !== watch.id) return;
      if (!changed && document.activeElement === document.body) save.focus({ preventScroll: true });
      if (changed) {
        page.detail.editing = '';
        page.detail.draft = null;
        renderDetail({ focus: key });
      }
    });
    input.addEventListener('keydown', event => {
      if (App.isComposingKey(event)) return;
      if ((native || !goal) && event.key === 'Enter') {
        event.preventDefault();
        if (native) input.blur();
        else form.requestSubmit();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel.click();
      }
    });
    rowBox.append(form);
    setTimeout(() => {
      if (!input.isConnected) return;
      input.focus({ preventScroll: true });
      if (!nativePage()) rowBox.scrollIntoView({ block: 'nearest', behavior: App.motion?.reduced?.() ? 'auto' : 'smooth' });
    }, 0);
    return rowBox;
  }

  // The schedule as it runs: a weekly Watch without its own day (one the
  // Agent prepared) runs on the weekday of its next run, in its time zone.
  function scheduleNow(watch) {
    if (watch.interval !== 'weekly' || watch.run_weekday || !watch.next_run_at) return watch;
    try {
      const day = new Date(watch.next_run_at).toLocaleDateString('en-US', { weekday: 'long', timeZone: watch.timezone || 'UTC' });
      return { ...watch, run_weekday: day.toLowerCase() };
    } catch (_) {
      return watch;
    }
  }

  function scheduleEditor(watch) {
    const rowBox = el('div', 'wd-setting is-editing');
    rowBox.dataset.key = 'schedule';
    const picker = App.watchComposer.schedulePicker({ schedule: page.detail.draft?.schedule || scheduleNow(watch),
      fixedZone: watch.timezone, allowed: isOnce(watch) ? ['once'] : page.data?.intervals,
      onChange(value) { page.detail.draft = { ...page.detail.draft, schedule: value }; } });
    const actions = el('div', 'wd-edit-actions');
    const cancel = button('text-link', App.t('Cancel'), () => {
      page.detail.editing = '';
      page.detail.draft = null;
      renderDetail({ focus: 'schedule' });
    });
    const save = button('wd-button is-primary', App.t('Save'), async () => {
      const value = picker.value();
      save.disabled = true;
      cancel.disabled = true;
      picker.element.inert = true;
      // Its time stays in its own time zone ("Daily at 08:00 (Berlin time)"),
      // edited from anywhere; the reader's only for a Watch that has none.
      const changed = await act(watch, '', { method: 'PATCH', body: { interval: value.interval, run_time: value.run_time,
        run_weekday: value.run_weekday, run_day: value.run_day, ...(isOnce(watch) ? { run_date: value.run_date } : {}), timezone: watch.timezone || (() => {
          try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { return 'UTC'; }
        })() } });
      save.disabled = false;
      cancel.disabled = false;
      picker.element.inert = false;
      if (!rowBox.isConnected || page.detail?.id !== watch.id) return;
      if (!changed && document.activeElement === document.body) save.focus({ preventScroll: true });
      if (changed) {
        page.detail.editing = '';
        page.detail.draft = null;
        renderDetail({ focus: 'schedule' });
      }
    });
    actions.append(cancel, save);
    rowBox.append(picker.element, actions);
    rowBox.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel.click();
      }
    });
    setTimeout(() => {
      if (!rowBox.isConnected) return;
      picker.focus();
      if (!nativePage()) rowBox.scrollIntoView({ block: 'nearest', behavior: App.motion?.reduced?.() ? 'auto' : 'smooth' });
    }, 0);
    return rowBox;
  }

  function settings(watch) {
    const box = el('section', 'wd-settings');
    box.setAttribute('aria-label', App.t('Settings'));
    if (watch.event_type) {
      box.append(setting('event', App.t('Exact event type'), watch.event_type, { valueData: true }),
        setting('access', App.t('Webhook'), webhookAccess()),
        setting('queue', App.t('Queued events'), String(watch.pending_events || 0)),
        el('p', 'wd-edit-hint', App.t('Events expire two hours after receipt, even while paused. A paused webhook rejects new events.')));
      if (watch.status === 'paused' && watch.last_run?.reason === 'allowance') {
        box.append(el('p', 'wd-edit-hint', App.t('Resume when you have enough allowance for the remaining events.')));
      }
      if (watch.event_id) box.append(setting('delivery', App.t('Delivery ID'), watch.event_id, { valueData: true }));
      return box;
    }
    const change = (key, text) => {
      const control = button('wd-pill', text, () => { page.detail.editing = key; renderDetail(); });
      control.dataset.focusKey = key;
      return control;
    };
    // The words themselves are the panel's title.
    box.append(page.detail.editing === 'task' ? wordsEditor(watch, 'task') : setting('task', App.t('Task'), '', { action: change('task', App.t('Change')) }));
    if (!isOnce(watch)) box.append(page.detail.editing === 'goal' ? wordsEditor(watch, 'goal')
      : setting('goal', App.t('Done when'), watch.goal || App.t('you end it'),
        { valueData: Boolean(watch.goal), action: change('goal', App.t(watch.goal ? 'Change' : 'Add')) }));
    const schedule = scheduleOf(watch);
    const scheduleRow = page.detail.editing === 'schedule' ? scheduleEditor(watch)
      : setting('schedule', App.t('Schedule'), schedule, { action: change('schedule', App.t('Change')) });
    scheduleRow.querySelector('.wd-setting-value')?.setAttribute('data-i18n-skip', '');
    box.append(scheduleRow);
    box.append(!mailOn() ? mailOff('email') : toggle('email', App.t('Email'), App.t(isOnce(watch) ? 'With the result' : 'When a look finds something'), watch.email_enabled,
      value => act(watch, '', { method: 'PATCH', body: { email_enabled: value }, focus: 'email' })));
    const telegram = telegramSetting(watch);
    if (telegram) box.append(telegram);
    return box;
  }

  const telegramOf = one => (one.source ? telegramSetting({ telegram_enabled: one.telegram }, flipPlan(one, 'telegram')) : telegramSetting(one));

  // The last setting: it may come after the panel has opened (showRest).
  function telegramSetting(watch, flip = value => act(watch, '', { method: 'PATCH', body: { telegram_enabled: value }, focus: 'telegram' })) {
    if (page.telegram?.connected) {
      return toggle('telegram', 'Telegram', App.t('Connected'), watch.telegram_enabled, flip);
    }
    if (!page.telegram?.configured) return null;
    const setUp = button('wd-pill', App.t('Set up'), event => openNotifications(event.currentTarget));
    setUp.dataset.focusKey = 'telegram';
    setUp.dataset.dialogKey = 'telegram';
    return setting('telegram', 'Telegram', App.t('Not connected'), { action: setUp });
  }

  // --- one task of a plan: its panel ------------------------------------------------

  // More than four runs begin with the last three: the panel is about the task, not its history.
  function planRuns(item) {
    const box = el('section', 'wd-finds is-runs');
    box.append(el('h3', 'wd-finds-title', App.t('Last runs')));
    if (!item.runs.length) {
      box.append(el('p', 'wd-activity-empty', App.t('Nothing has run yet.')));
      return box;
    }
    const [last, before] = item.runs.filter(run => run.state === 'done');
    if (last?.model && before?.model && last.model !== before.model && !last.requested) {
      box.append(data('p', 'wd-plan-note', App.t('Last run with {model}, previously {previous}.', { model: last.model, previous: before.model })));
    }
    const list = el('ul', 'wd-finds-list');
    list.tabIndex = -1;
    list.dataset.focusKey = 'runs';
    const all = item.runs.length <= 4 || page.detail.allRuns === item.key;
    for (const run of all ? item.runs : item.runs.slice(0, 3)) {
      const kind = planKind(run);
      const entry = el('li', 'wd-find is-' + kind);
      const said = item.source === 'consens' && run.state !== 'running' ? App.planSchedules.ownRun(item, run) : null;
      const words = said ? said.own && said.words : run.text || run.needs;
      const copy = el('span', 'wd-find-copy');
      // Two lines say enough where the whole answer is a click away.
      if (item.chat || run.url || (run.id && item.takes)) copy.classList.add('is-short');
      copy.append(words ? data('span', 'wd-find-text', words)
        : el('span', 'wd-find-text is-quiet', said ? said.words : App.t(run.state === 'running' ? 'Running now.' : kind === 'missed' ? 'It did not finish.' : 'It ran.')));
      if (run.model) copy.append(data('span', 'wd-find-late', run.requested ? App.t('{model} answered instead of {requested}.', run) : run.model));
      if (run.changed && run.code !== 'source_overtaken' && run.code !== 'source_unreadable') copy.append(el('span', 'wd-find-late', App.t('Local Git commit changed.')));
      const helper = App.connect?.PROVIDERS?.[run.helper]?.name;
      for (const words of said ? [helper && App.t('A helper with {provider} didn’t start.', { provider: helper }), App.planSchedules.checkText(run)].filter(Boolean) : []) {
        const note = el('span', 'wd-find-late', words);
        note.setAttribute('data-i18n-skip', '');
        copy.append(note);
      }
      if (run.needs && run.needs !== words) copy.append(data('span', 'wd-find-needs', App.t('Needs you: {what}', { what: run.needs })));
      if (run.due) {
        const late = el('span', 'wd-find-late', App.t('Due {due}, ran {ran}', { due: App.format.time(run.due), ran: App.format.time(run.at) }));
        late.setAttribute('data-i18n-skip', '');
        copy.append(late);
      }
      if (run.url) {
        const link = el('a', 'text-link wd-find-link', App.t('Open'));
        Object.assign(link, { href: run.url, target: '_blank', rel: 'noopener' });
        copy.append(link);
      }
      const when = el('span', 'wd-find-when', App.format.relative(run.at));
      when.setAttribute('data-i18n-skip', '');
      if (kind !== 'quiet') when.prepend(signDot(kind === 'needs' ? 'needs' : 'failed'));
      if (run.id && item.takes) {
        list.classList.add('has-openers');
        entry.classList.add('is-opener');
        entry.append(runOpener(item, run, copy, when));
      } else entry.append(copy, when);
      list.append(entry);
    }
    box.append(list);
    if (item.source === 'consens' && item.runs[0].code === 'model_unavailable') box.append(changePlan(item, 'wd-pill', 'Choose another model', { at: 'who', key: 'model' }));
    if (!all) {
      const more = button('wd-finds-more', App.t('Show all {count} runs', { count: item.runs.length }), () => {
        page.detail.allRuns = item.key;
        renderDetail({ focus: 'runs' });
      });
      more.dataset.focusKey = 'runs-more';
      box.append(more);
    }
    const closed = App.planSchedules.closedText(item);
    if (closed) box.append(data('p', 'wd-plan-note', closed));
    return box;
  }

  // The whole row opens the run as a chat. While its computer reads it, a dot breathes where the arrow stands.
  function runOpener(item, run, copy, when) {
    const key = 'run-' + run.id;
    const row = button('wd-find-open', '', async () => {
      if (page.detail.opening?.key === key) return;
      // The same task can be closed and reopened while its computer is answering.
      const opening = { key };
      page.detail.opening = opening;
      // A notification can already be loading its chat before it leaves Scheduled.
      const intent = App.runRegistry?.intent?.();
      const active = () => page.detail?.opening === opening && page.detail.sheet.dialog.open && isOpen();
      const current = () => active() && intent === App.runRegistry?.intent?.();
      App.haptic?.('selection');
      renderDetail({ focus: key });
      const chat = await App.planTasks.openRun(item, run, current);
      if (!active()) return;
      page.detail.opening = null;
      if (intent !== App.runRegistry?.intent?.()) renderDetail();
      else if (chat) openPlanChat(item, chat);
      else renderDetail({ focus: key });
    });
    const opening = page.detail.opening?.key === key;
    row.dataset.focusKey = key;
    row.setAttribute('aria-busy', String(opening));
    const sign = el('span', 'wd-find-sign');
    if (opening) sign.append(el('span', 'visually-hidden', App.t('Opening…')));
    else {
      sign.setAttribute('aria-hidden', 'true');
      sign.append(el('span', 'chevron'));
    }
    row.append(copy, when, sign);
    return row;
  }

  const flipPlan = (item, key) => async value => {
    await App.planTasks.set(item, { [key]: value });
    if (page.detail?.id === item.key) renderDetail({ focus: key });
  };

  // A group of the panel: its name, beside it what changes all of it, below it the rows.
  function group(key, name, className = '') {
    const section = el('section', 'wd-group');
    const head = el('div', 'wd-group-head');
    const title = el('h3', 'wd-group-title', App.t(name));
    title.id = 'wdGroup-' + key;
    section.setAttribute('aria-labelledby', title.id);
    head.append(title);
    const rows = el('div', 'wd-settings' + className);
    section.append(head, rows);
    return { section, head, title, rows };
  }

  // Whom a task made here tells, and of what. Its computer keeps the answer.
  function planTelling(item) {
    const { section, rows: box } = group('telling', 'Notifications');
    const add = (key, label, note) => box.append(toggle(key, App.t(label), App.t(note), item[key], flipPlan(item, key)));
    if (item.when?.every !== 'once') add('only_news', 'Only notify me about news', 'Every answer stays in the chat.');
    if (mailOn()) add('mail', 'Email', 'Says that it ran, without the answer');
    else box.append(mailOff('mail'));
    const telegram = telegramOf(item);
    if (telegram) box.append(telegram);
    box.querySelectorAll('.wd-switch').forEach(control => { control.disabled = item.away; });
    return section;
  }

  async function openPlanChat(item, chat = App.connect.chatId(item.device, item.chat)) {
    const user = App.connect.user();
    closeDetail();
    if (await window.openBookmark?.(chat) !== true || App.connect.user() !== user) return;
    App.planSchedules.look(item);
    draw();
  }

  // A narrow phone lays more than two buttons out in pairs; of an odd number the first has its own line.
  function pairUp(foot) {
    // All rows of a sticky footer must stay clear of notices.js.
    foot.dataset.main = '';
    const all = foot.querySelectorAll('.wd-button');
    foot.classList.toggle('is-pairs', all.length > 2);
    all[0]?.classList.toggle('is-single', all.length % 2 === 1);
    return foot;
  }

  // Something done with a task made here. One click at a time, and none while its computer is away.
  function planButton(item, key, label, run, className = '') {
    const control = button('wd-button' + className, App.t(label), async () => {
      page.detail.sheet.main.querySelectorAll('[data-acts]').forEach(one => { one.disabled = true; });
      const done = await run(item);
      if (page.detail?.id !== item.key) return;
      if (key === 'delete' && done) closeDetail();
      else renderDetail({ focus: key });
    });
    control.dataset.focusKey = key;
    control.dataset.acts = '';
    control.disabled = item.away;
    return control;
  }

  const resumeButton = (item, className) => planButton(item, 'pause', 'Resume', App.planTasks.resume, className);

  function planActions(item, remedy) {
    const running = item.runs[0]?.state === 'running' || item.runs[0]?.state === 'needs';
    const box = document.createDocumentFragment();
    if (item.chat) {
      const chat = button('wd-button is-wide' + (remedy ? '' : ' is-primary'), App.t('Open chat'), () => openPlanChat(item));
      chat.dataset.focusKey = 'chat';
      box.append(chat);
    }
    const more = el('div', 'wd-detail-more');
    // Without its folder it would only be refused.
    if (!remedy || remedy === 'resume' || (remedy === 'confirm' && !item.over)) {
      const run = planButton(item, 'run', 'Run now', App.planTasks.runNow);
      run.disabled = item.away || running;
      more.append(run);
    }
    // A single time is changed or deleted, never paused. What a problem needs stands beside its words.
    if ((!remedy || remedy === 'confirm') && !item.over && !(item.enabled && item.when?.every === 'once')) more.append(item.enabled ? planButton(item, 'pause', 'Pause', App.planTasks.pause) : resumeButton(item));
    if (more.childElementCount) box.append(more);
    return box;
  }

  function changePlan(item, className, label, { at = '', key = 'schedule' } = {}) {
    const change = button(className, App.t(label), () => App.watchSheet.open({ item, at, task: item.prompt, trigger: change, source: 'watch_page',
      onStarted: () => renderDetail({ focus: 'schedule' }) }));
    change.dataset.focusKey = key;
    change.disabled = item.away;
    return change;
  }

  // Why it or a helper of it does not run, and the one button that helps.
  function planProblem(item, remedy) {
    const box = el('section', 'wd-problem');
    const why = el('p', 'wd-problem-text', App.planTasks.problemText(item));
    why.setAttribute('data-i18n-skip', '');
    box.append(why);
    if (remedy === 'resume') box.append(resumeButton(item, ' is-primary'));
    else if (remedy === 'confirm') box.append(planButton(item, 'confirm', item.over ? 'Confirm and run again' : 'Confirm account', App.planTasks.confirm, ' is-primary'));
    else if (remedy) box.append(changePlan(item, 'wd-button is-primary', remedy === 'folder' ? 'Choose a folder' : 'Change', { at: remedy === 'folder' ? 'folder' : '', key: 'remedy' }));
    return box;
  }

  function renderPlanDetail(item, focus) {
    const own = item.source === 'consens';
    const active = document.activeElement;
    const keep = focus || (page.detail.sheet.dialog.contains(active) ? active.dataset.focusKey || '' : '');
    const schedules = App.planSchedules;
    const { sheet: parts } = page.detail;
    const opened = parts.main.querySelector('.wd-prompt')?.open === true && parts.dialog.dataset.item === item.key;
    parts.dialog.dataset.item = item.key;
    parts.title.textContent = planTitle(item);
    parts.title.setAttribute('data-i18n-skip', '');
    parts.title.classList.toggle('is-short', Boolean(item.prompt));
    parts.head.replaceChildren(planMark(item));
    const now = schedules.running(item);
    const status = el('p', 'wd-detail-status');
    const paused = own && !item.enabled && !item.over && item.when?.every !== 'once';
    const words = el('span', '', now ? App.t(paused ? 'Running now · schedule paused' : 'Running now') : item.over ? App.t(own ? App.planTasks.endText(item) : 'Ended') : !item.enabled ? App.t('Paused')
      : item.next ? App.t('Next run {when}', { when: App.format.upcoming(item.next) }) : App.t('Active'));
    words.setAttribute('data-i18n-skip', '');
    status.append(el('span', 'wd-status-dot ' + (now ? 'is-now' : item.enabled && !item.over ? 'is-on' : 'is-off')), words);
    parts.state.replaceChildren(status);
    const sections = [];
    const remedy = own ? App.planTasks.remedy(item) : '';
    if (item.about) sections.push(data('p', 'wd-plan-about', item.about));
    if (own && (item.off || item.helper)) sections.push(planProblem(item, remedy));
    sections.push(planRuns(item));
    const { section: task, head, title, rows: facts } = group('task', 'Task', ' is-facts');
    const fact = (key, label, value) => { if (value) facts.append(setting(key, App.t(label), value, { valueData: true })); };
    if (own) {
      const change = changePlan(item, 'wd-pill', 'Change');
      change.id = 'wdGroup-task-change';
      change.setAttribute('aria-labelledby', `${change.id} ${title.id}`);
      head.append(change);
    }
    fact('schedule', 'Schedule', schedules.rhythmText(item));
    if (!own) fact('place', 'Runs in', item.where === 'computer' ? App.t('{place} on {computer}', { place: schedules.placeOf(item), computer: item.computer }, 'watch schedule') : schedules.placeOf(item));
    fact('folder', 'Folder', item.folder || (item.project?.access === 'all' ? App.t('Whole computer') : ''));
    if (item.if_changed) fact('if_changed', 'Run only when', App.t('Local Git commit changes'));
    fact('model', 'Model', schedules.modelText(item.model));
    if (own) fact('reader', 'Reviewer', item.check ? item.check.model || 'consens' : App.t('Off'));
    if (item.prompt) {
      const prompt = el('details', 'wd-prompt');
      prompt.open = opened;
      prompt.append(el('summary', 'wd-prompt-title', App.t('What it is told')), data('p', 'wd-prompt-text', item.prompt));
      facts.append(prompt);
    }
    sections.push(task);
    const foot = el('div', 'wd-detail-actions');
    const about = el('p', 'wd-plan-note', schedules.about(item));
    about.setAttribute('data-i18n-skip', '');
    // What stands in the way of the buttons stays beside them. The rest scrolls, or a small phone shows little else.
    if (own && !item.away) task.append(about);
    else foot.append(about);
    if (own && !item.over) sections.push(planTelling(item));
    if (own) sections.push(planButton(item, 'delete', 'Delete', App.planTasks.remove, ' is-danger wd-detail-end'));
    const twice = schedules.twiceText(item) || (item.takes && item.cut && !item.over ? App.t('Its text is too long for consens to take the task over.') : '');
    if (twice) {
      const note = el('p', 'wd-plan-note', twice);
      note.setAttribute('data-i18n-skip', '');
      about.after(note);
    }
    if (item.url) {
      const open = el('a', 'wd-button is-primary is-wide', App.t('Open at Claude'));
      Object.assign(open, { href: item.url, target: '_blank', rel: 'noopener' });
      foot.append(open);
    }
    if (own) foot.append(planActions(item, remedy));
    else if (App.planTasks.takeable(item)) {
      const take = button('wd-button is-wide', App.t('Take over into consens'), () => App.watchSheet.open({ taken: item, task: item.prompt, trigger: take, source: 'watch_page',
        onStarted: () => renderDetail({ focus: 'take' }) }));
      take.dataset.focusKey = 'take';
      foot.append(take);
    }
    parts.main.replaceChildren(...sections, ...(foot.childElementCount ? [pairUp(foot)] : []));
    if (keep) parts.main.querySelector(`[data-focus-key="${keep}"]`)?.focus({ preventScroll: true });
  }

  // On a phone an editor is a page over the panel: it comes from the right, back it goes the same way.
  function turnDetail() {
    const { sheet: { dialog, content }, editing, shown = '', left = 0 } = page.detail;
    dialog.toggleAttribute('data-turns-back', !editing);
    page.detail.shown = editing;
    if (!nativePage() || !dialog.open || editing === shown || App.motion?.reduced?.() || typeof content.animate !== 'function') return null;
    dialog.querySelector('.wd-ghost')?.remove();
    content.getAnimations?.().forEach(move => move.cancel());
    const ghost = content.cloneNode(true), at = content.scrollTop, back = !editing;
    ghost.classList.add('wd-ghost');
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.querySelectorAll('[id]').forEach(part => part.removeAttribute('id'));
    if (!back) page.detail.left = at;
    return () => {
      content.before(ghost);
      ghost.scrollTop = at;
      if (back) content.scrollTop = left;
      const [over, under] = back ? [ghost, content] : [content, ghost];
      over.style.zIndex = '1';
      const ways = [[over, '100% 0'], [under, '-28% 0']].map(([part, away]) => {
        const steps = [{ translate: '0 0' }, { translate: away }];
        return [part, (part === ghost ? steps : steps.reverse())];
      });
      // Its own way in (components-watch.css) would run once more when the held place is let go.
      content.style.transition = 'none';
      for (const [part, [start]] of ways) part.style.translate = start.translate;
      const end = () => {
        ghost.remove();
        content.style.translate = content.style.zIndex = '';
        void content.offsetWidth;
        content.style.transition = '';
      };
      // Held until the new page is painted, as in Settings (settings-phone.js slide).
      requestAnimationFrame(() => requestAnimationFrame(() => {
        // Closed or turned again meanwhile: the next one has the place.
        if (!ghost.isConnected) return;
        const timing = { duration: App.motion?.ms?.('page') || 320, easing: App.motion?.ease?.('slide') || 'ease-out', fill: 'both' };
        const moves = ways.map(([part, steps]) => part.animate(steps, timing));
        moves[0].finished.then(() => { moves.forEach(move => move.cancel()); end(); }, () => {});
      }));
    };
  }

  function renderDetail(options) {
    if (!page.detail?.id) return;
    const turn = turnDetail();
    drawDetail(options);
    turn?.();
  }

  function drawDetail({ focus = '' } = {}) {
    const detail = page.detail;
    const task = planById(detail.id);
    if (task) { renderPlanDetail(task, focus); return; }
    const watch = watchById(detail.id);
    if (!watch) { closeDetail(); return; }
    const { sheet: parts } = detail;
    const active = document.activeElement;
    const keep = focus || (parts.dialog.contains(active) ? active.dataset.focusKey || '' : '');
    parts.title.textContent = watch.task;
    parts.title.classList.remove('is-short');
    parts.title.setAttribute('data-i18n-skip', '');
    parts.head.replaceChildren(picture(watch));
    parts.state.replaceChildren(statusLine(watch));
    const once = isOnce(watch);
    const sections = (once ? [outcomeOf(watch)] : [!watch.event_type && activity(watch), finds(watch)]).filter(Boolean);
    if (watch.status === 'active' || watch.status === 'paused') sections.push(settings(watch));
    const actions = el('div', 'wd-detail-actions');
    const chat = button('wd-button is-primary is-wide', App.t('Open chat'), () => openChat(watch));
    chat.dataset.focusKey = 'chat';
    // Its own chat comes with its run: nothing to open before.
    if ((!once && !watch.event_type) || !chatPending(watch)) actions.append(chat);
    if (watch.status === 'active' || watch.status === 'paused') {
      const more = el('div', 'wd-detail-more');
      const pause = button('wd-button', App.t(watch.status === 'active' ? 'Pause' : 'Resume'),
        () => act(watch, watch.status === 'active' ? '/pause' : '/resume', { focus: 'pause' }));
      pause.dataset.focusKey = 'pause';
      const stop = button('wd-button is-danger wd-detail-end', App.t(once ? 'Delete task' : 'End Watch'), () => end(watch));
      stop.dataset.focusKey = 'end';
      const now = button('wd-button', App.t('Run now'), async () => {
        if (App.aiConsent && !(await App.aiConsent.ensure())) return;
        if (now.isConnected && page.detail?.id === watch.id) await act(watch, '/run', { focus: 'run' });
      });
      now.dataset.focusKey = 'run';
      now.disabled = looking(watch);
      more.append(...(watch.status === 'active' && !watch.event_type ? [now] : []), ...(once ? [] : [pause]));
      if (more.childElementCount) actions.append(more);
      sections.push(stop);
    }
    parts.main.replaceChildren(...sections, ...(actions.childElementCount ? [pairUp(actions)] : []));
    if (changes.has(watch.id)) markChanging(watch.id, true);
    if (nativePage() && detail.editing) parts.content.scrollTop = 0;
    if (keep) {
      const target = parts.main.querySelector(`[data-focus-key="${keep}"]`);
      target?.focus({ preventScroll: true });
      if (nativePage() && focus) target?.scrollIntoView({ block: 'nearest' });
    }
  }

  // --- the page ---------------------------------------------------------------

  function syncHead() {
    const info = page.data;
    const start = document.getElementById('watchDashNew');
    const empty = !info || idle(info);
    if (start) start.hidden = empty;
    App.agentWatch?.syncSidebar?.(info);
    document.getElementById('watchDashboard')?.classList.toggle('is-empty', Boolean(info) && empty);
  }

  // Where focus was before a redraw: the same control of the same Watch after it.
  function focusedPlace() {
    const active = document.activeElement;
    const host = body();
    if (!active || !host?.contains(active)) return null;
    const item = active.closest('[data-watch-id]');
    if (item) return { id: item.dataset.watchId };
    if (active.classList.contains('aw-foot-link')) return { selector: `.aw-foot-link[data-key="${active.dataset.key}"]` };
    if (active.classList.contains('aw-filter-choice')) return { selector: `.aw-filter-choice[data-key="${active.dataset.key}"]` };
    if (active.classList.contains('aw-note-action')) return { selector: `.aw-note-action[data-key="${active.dataset.key}"]` };
    return null;
  }

  function restoreFocus(place) {
    if (!place) return;
    const host = body();
    const target = place.id
      ? host?.querySelector(`.aw-row[data-watch-id="${cssId(place.id)}"] .aw-open`)
        || nearest(place.id)
      : host?.querySelector(place.selector);
    target?.focus({ preventScroll: true });
  }

  // The Watch's own row is gone (ended into the closed "Ended" drawer, or
  // deleted with its chat): the nearest place that is there, never the page
  // itself. The drawer's toggle for an ended one, else the first row, else
  // the field that starts one.
  function nearest(id) {
    const host = body();
    if (!host) return null;
    const watch = watchById(id);
    const ended = watch && stateOf(watch) === 'ended' ? host.querySelector('.aw-foot-link[data-key="ended"]') : null;
    return ended || host.querySelector('.aw-row .aw-open')
      || (page.composer?.element.isConnected ? page.composer.element.querySelector('.wc-task') : null);
  }

  const shows = source => !page.filter || page.filter === source;

  function entriesNow() {
    return [...(shows('consens') ? page.data.watches || [] : []).map(watchEntry), ...plans().filter(item => shows(item.plan) && !App.planSchedules.moved(item)).map(planEntry)];
  }

  const footOf = entries => footer(entries.filter(entry => entry.group === 'ended'), { empty: idle(page.data) });

  function draw(changedId, focus) {
    const host = body();
    if (!host || !page.data) return;
    const typed = typing();
    const place = focusedPlace() || page.refocus;
    page.refocus = null;
    const empty = idle(page.data);
    const fragment = document.createDocumentFragment();
    const heroBox = empty ? hero() : null;
    if (empty) {
      page.filter = '';
      fragment.append(heroBox);
    } else {
      const sources = sourcesOf((page.data.watches || []).filter(watch => stateOf(watch) !== 'ended'), plans().filter(item => !item.over && !App.planSchedules.moved(item)));
      if (!sources.some(([key]) => key === page.filter)) page.filter = '';
      if (sources.length > 1) fragment.append(filterBar(sources));
    }
    const entries = entriesNow();
    if (!empty) fragment.append(sections(entries));
    fragment.append(footOf(entries));
    host.replaceChildren(fragment);
    if (empty) placeComposer(heroBox.querySelector('.aw-hero-compose'), typed);
    syncComposerOptions();
    host.removeAttribute('aria-busy');
    syncHead();
    if (page.pending) {
      const pending = page.pending;
      page.pending = null;
      compose(pending);
    }
    if (page.focus) focusWatch(page.focus.id, { open: page.focus.open });
    else if (!typed) restoreFocus(place);
    // An editor in the panel keeps what is typed: the panel follows once it is closed.
    if (page.detail?.id && (!changedId || page.detail.id === changedId)
        && page.detail.sheet.dialog.open && (!page.detail.editing || focus)) renderDetail({ focus });
    followFirstRuns();
  }

  function followFirstRuns() {
    clearTimeout(page.follow);
    page.follow = null;
    const pending = (page.data?.watches || []).some(watch => looking(watch)) || plans().some(App.planSchedules?.running || (() => false));
    if (!pending) {
      page.followTries = 0;
      return;
    }
    if (page.followTries >= FOLLOW_MAX) return;
    page.follow = setTimeout(() => {
      page.follow = null;
      page.followTries += 1;
      if (!page.data || document.visibilityState !== 'visible'
        || document.getElementById('watchDashboard')?.hidden !== false) return;
      load().then(fresh => { if (fresh) draw(); }).catch(() => {});
    }, FOLLOW_DELAYS[Math.min(page.followTries, FOLLOW_DELAYS.length - 1)]);
  }

  // Deleted before it ran: gone at once, whatever the server still keeps.
  const deleted = watch => isOnce(watch) && watch.ended === 'user';

  // The list alone decides when the page is drawn; the rest follows by itself.
  async function load() {
    const token = ++page.token;
    const list = ui().api('GET', '/agent/watches');
    const rest = page.rest = loadRest();
    const others = App.planSchedules?.soon();
    const agent = await list;
    // A wide empty page centres its field, so a foot that came later would
    // push the field up.
    if (page.telegram === null && !phone() && idle(agent)) await rest;
    // Nor may it turn into a list a moment later, where a computer has tasks to show.
    if (!page.data && idle(agent)) await others;
    if (token !== page.token) return false;
    page.data = { ...agent, watches: (agent.watches || []).filter(watch => !deleted(watch)) };
    App.agentWatch?.news?.(page.data.watches, { looked: true });
    return true;
  }

  // What the foot and the panel's last setting say. It has a token of its own:
  // a Watch changed meanwhile (replace) outdates the list, not this.
  async function loadRest() {
    const token = ++page.restToken;
    const [archived, telegram] = await Promise.all([
      // Shared with watch.js's own load of the list (one GET).
      ui().requestWatchList().catch(() => ({ watches: page.archive })),
      ui().api('GET', '/api/my/telegram').catch(() => ({ telegram: page.telegram || {} })),
    ]);
    if (token !== page.restToken) return;
    const first = page.telegram === null;
    const known = JSON.stringify([page.archive, page.telegram]);
    page.archive = (Array.isArray(archived.watches) ? archived.watches : []).filter(watch => watch.question);
    page.telegram = telegram.telegram || { configured: false, connected: false };
    App.watchState?.setTelegram?.(page.telegram);
    if (!page.data) return;
    if (first) showRest();
    else if (known !== JSON.stringify([page.archive, page.telegram])) draw();
  }

  // The rest came after the list: only what waited for it is put in. Drawing
  // everything again would take a row away under the finger that presses it.
  // Both places are the last of their box, so nothing on screen moves.
  function showRest() {
    const host = body();
    const foot = host?.querySelector('.aw-foot.is-waiting');
    if (foot) {
      const place = focusedPlace();
      host.querySelectorAll('.aw-drawer').forEach(drawer => drawer.remove());
      foot.replaceWith(footOf(entriesNow()));
      if (!host.contains(document.activeElement)) restoreFocus(place);
    }
    const panel = page.detail?.sheet;
    const one = panel?.dialog.open && (watchById(page.detail.id) || planById(page.detail.id));
    const telegram = one && !one.event_type && telegramOf(one);
    if (telegram) panel.main.querySelector('.wd-settings:not(.is-facts)')?.append(telegram);
  }

  // `focus`: the Watch to show as soon as the list is there. Resolves once the
  // rest is there too.
  async function render({ focus = '' } = {}) {
    const host = body();
    if (!host) return;
    if (!page.data) renderSkeleton();
    try {
      if (await load()) draw();
    } catch (error) {
      if (!page.data) {
        host.replaceChildren(failureNote(App.userError(error, { fallback: 'Watches could not be loaded. Try again.' })));
        host.removeAttribute('aria-busy');
      }
    }
    if (focus) focusWatch(focus);
    await page.rest;
  }

  // The page pulled down (native-pull.js): false where nobody answered.
  const renew = () => load().then(fresh => { if (fresh) draw(); return true; }, () => false);

  function failureNote(message) {
    const box = el('div', 'aw-alert');
    box.setAttribute('role', 'alert');
    box.append(el('p', '', message), button('wd-button', App.t('Try again'), () => render()));
    return box;
  }

  function renderGuest(message) {
    page.token += 1;
    page.restToken += 1;
    page.data = null;
    changes.clear();
    closeDetail();
    const host = body();
    if (!host) return;
    syncHead();
    document.getElementById('watchDashboard')?.classList.add('is-empty');
    const typed = typing();
    const box = hero({ guest: true, message });
    host.replaceChildren(box);
    if (!message) placeComposer(box.querySelector('.aw-hero-compose'), typed);
    host.removeAttribute('aria-busy');
    if (page.pending) {
      const pending = page.pending;
      page.pending = null;
      compose(pending);
    }
  }

  function renderSkeleton() {
    const host = body();
    if (!host) return;
    host.innerHTML = App.watchSkeleton?.() || '<div class="wd-skeleton skeleton-group" role="status" aria-label="Loading your watches"></div>';
    host.setAttribute('aria-busy', 'true');
  }

  // A Watch to show (the pill under an answer says "Watching" and comes
  // here): a new one stands out, any other opens its panel too.
  // The wish waits only for the list's first drawing: once it is drawn, a
  // Watch ended elsewhere (the pill still says "Watching") shows in the
  // opened "Ended" drawer, and one that is gone is forgotten. A wish kept
  // longer opened its panel by itself when the drawer was opened later.
  function focusWatch(id, { open = true } = {}) {
    const wanted = String(id || '');
    page.focus = wanted ? { id: wanted, open } : null;
    const host = body();
    const target = wanted && host?.querySelector(`.aw-row[data-watch-id="${cssId(wanted)}"] .aw-open`);
    const watch = watchById(wanted);
    if (!target) {
      if (!page.data || !host) return;
      if (watch && stateOf(watch) === 'ended' && !page.showEnded) {
        page.showEnded = true;
        draw();
        return;
      }
      page.focus = null;
      return;
    }
    page.focus = null;
    target.scrollIntoView({ block: 'center', behavior: App.motion?.reduced?.() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
    const item = target.closest('.aw-row');
    item?.classList.add('is-focused');
    setTimeout(() => item?.classList.remove('is-focused'), 1600);
    if (open && watch && !target.querySelector('.aw-sign')) openDetail(watch.id, target);
  }

  // Every start on this page comes here (watch.js startWatch, "New Watch"):
  // into the field of the empty page, else a sheet.
  function compose({ task = '', trigger = null } = {}) {
    const field = composer();
    if (!field) return false;
    if (page.data && !idle(page.data)) {
      App.watchSheet?.open({ task, trigger: trigger || document.getElementById('watchDashNew'), source: 'watch_page', onStarted: showStarted });
      return true;
    }
    if (!field.element.isConnected) {
      page.pending = { task };
      return true;
    }
    if (task) field.setTask(task);
    field.element.scrollIntoView?.({ block: 'center', behavior: App.motion?.reduced?.() ? 'auto' : 'smooth' });
    field.focus();
    return true;
  }

  // --- acting on one --------------------------------------------------------

  function replace(watch, focus) {
    if (!page.data || !watch) return;
    // A read already on its way knows less than this answer: it is dropped.
    page.token += 1;
    const list = page.data.watches || (page.data.watches = []);
    const index = list.findIndex(item => item.id === watch.id);
    if (deleted(watch)) page.data.watches = list.filter(item => item.id !== watch.id);
    else if (index >= 0) list[index] = watch;
    else list.unshift(watch);
    const active = page.data.watches.filter(item => item.status === 'active');
    page.data.active_count = active.filter(item => !isOnce(item)).length;
    if (page.data.once) page.data.once.active_count = active.filter(isOnce).length;
    draw(watch.id, focus);
  }

  function markChanging(id, busy) {
    if (page.detail?.id !== id) return;
    const main = page.detail.sheet.main;
    if (busy) {
      main.querySelectorAll('.wd-detail-more button:enabled, .wd-setting button:enabled').forEach(button => {
        button.dataset.watchBusy = '';
        button.disabled = true;
      });
    } else {
      main.querySelectorAll('[data-watch-busy]').forEach(button => {
        delete button.dataset.watchBusy;
        button.disabled = false;
      });
    }
  }

  async function act(watch, path, options = {}) {
    // The panel can be closed and reused for another Watch before a change returns.
    const id = watch.id;
    if (changes.has(id)) return null;
    changes.set(id, watch);
    markChanging(id, true);
    if (page.detail?.id === id) page.detail.error?.dismiss?.();
    try {
      const result = await ui().api(options.method || 'POST', `/agent/watches/${encodeURIComponent(id)}${path}`, options.body || {});
      if (changes.get(id) !== watch) return null;
      changes.delete(id);
      markChanging(id, false);
      replace(result.watch, options.focus);
      // The page drew it already; cards and pills follow the event.
      window.dispatchEvent(new CustomEvent('consensio:agent-watches-changed', { detail: { watch: result.watch, page: true } }));
      return result.watch;
    } catch (error) {
      if (changes.get(id) !== watch) return null;
      changes.delete(id);
      markChanging(id, false);
      const notice = App.toast?.({ message: App.userError(error, { fallback: 'Try again.' }) });
      if (page.detail?.id === id) {
        page.detail.error = notice;
        if (options.focus && document.activeElement === document.body) {
          page.detail.sheet.main.querySelector(`[data-focus-key="${options.focus}"]`)?.focus({ preventScroll: true });
        }
      }
      return null;
    }
  }

  // A chatless result is read in its panel. A chat may fail to open or lose to a later choice.
  function seen(watch) {
    watch.unread = false;
    ui().api('POST', `/agent/watches/${encodeURIComponent(watch.id)}/seen`, {}).catch(() => {});
  }

  async function openChat(watch) {
    if (chatPending(watch)) {
      App.toast?.({ message: App.t(isOnce(watch) ? 'Its chat appears once it has run.' : firstRunPending(watch) ? 'Its first look is under way. Its chat appears in a moment.'
        : watch.status === 'done' ? 'It ended before its first look, so it has no chat.'
          : 'Its chat appears once it has looked for the first time.') });
      return;
    }
    closeDetail();
    if (await window.openBookmark?.(watch.bookmark_id) === true && watch.unread && watchById(watch.id) === watch) {
      seen(watch);
      draw();
    }
  }

  async function end(watch) {
    const once = isOnce(watch);
    const confirmed = await App.confirm(once
      ? { title: App.t('Delete this task?'), body: App.t('It will not run.'), confirmLabel: App.t('Delete task'), danger: true }
      : { title: App.t('End this Watch?'), body: App.t('It stops looking. Its chat and what it found stay.'),
        confirmLabel: App.t('End Watch'), danger: true });
    if (!confirmed || page.detail?.id !== watch.id) return;
    const ended = await act(watch, '/stop', { focus: 'chat' });
    if (ended && once && page.detail?.id === watch.id) closeDetail();
  }

  const isOpen = () => document.getElementById('watchDashboard')?.hidden === false;

  function addCreated(watch) {
    if (watch?.task) replace(watch);
  }

  function reset() {
    page.token += 1;
    page.restToken += 1;
    page.data = null;
    changes.clear();
    page.archive = [];
    page.telegram = null;
    page.showEnded = false;
    page.showArchive = false;
    page.filter = '';
    App.planSchedules?.reset();
    page.pending = null;
    clearTimeout(page.follow);
    page.follow = null;
    page.followTries = 0;
    closeDetail();
    if (webhookSheet?.dialog.open) {
      webhookSheet.main.replaceChildren();
      App.modalDialog.close(webhookSheet.dialog);
    }
    if (page.notify?.dialog.open) App.modalDialog?.close(page.notify.dialog);
    page.composer?.reset({ reload: true });
  }

  // A Watch started here or on a sheet, changed on a card or in another tab:
  // the open page shows it at once; back on the tab, it reads again.
  window.addEventListener('consensio:agent-watches-changed', event => {
    if (!page.data || event.detail?.loaded || event.detail?.page) return;
    if (event.detail?.watch) replace(event.detail.watch);
  });
  // Their computers answer when they do, and the open page follows.
  App.userSettings?.onChange?.('watch_emails', () => {
    page.syncMail?.();
    // Words being edited in the panel stay; its next drawing shows the change.
    if (page.detail?.id && !page.detail.editing) renderDetail();
  });
  App.planSchedules?.subscribe(() => { if (page.data && isOpen()) draw(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && page.data && document.getElementById('watchDashboard')?.hidden === false) {
      load().then(fresh => { if (fresh) draw(); }).catch(() => {});
    }
  });
  document.getElementById('watchDashNew')?.addEventListener('click', event => compose({ trigger: event.currentTarget }));
  App.watchDashboard = {
    render, refresh: render, renew, renderGuest, renderSkeleton, focusWatch, addCreated, compose,
    // A notification can take the reader straight from a result to another chat.
    commitPending: closeDetail, reset,
  };
})();
