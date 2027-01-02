// The one field that starts a Watch: a Watch is a sentence. The user writes what the Agent should keep an eye
// on, how often and, optionally, when to stop. The empty page Scheduled
// (watch-dashboard.js) holds the large one with chips; the sheet, of its
// "New Watch" and of the pill under an answer (watch-sheet.js), has rows and
// an explicit Start. Both post to /agent/watches. The schedule picker is
// also the detail panel's (watch-dashboard.js) and the card's (agent-watch.js).
//
//   const composer = App.watchComposer.create({ mode: 'hero'|'sheet',
//     chatId, task, source, onStarted });
//   composer.element, .focus(), .setTask(text, { interval, starter, goalExample }), .setOptions({
//     intervals, limitReached }), .reset(), .isEmpty(), .hasDraft()
//   `starter`: the words only begin a sentence (the empty page's "Ways to
//   begin"); Start waits until the user has written on from them, since
//   the words alone name nothing to watch.
//   `once`: { active_count, active_limit } of the one-time tasks, which every
//   plan has (agent_watches.ONCE); without it the server knows none.
//   In the sheet the user's own plan can do the task instead of consens
//   (plan-tasks.js `control`: who does it, in which folder). `item` and
//   `proposal` are such a task to change and one to look at before it starts;
//   `onHead` hears the title and the lead that fit. `taken` is a task of the
//   Claude or ChatGPT app the user's own plan is to do here from now on: all of
//   it stands there to look over, and what cannot stay as it was is said.
//   App.watchComposer.schedulePicker({ schedule, allowed, precise, fixedZone, onChange })
//     -> { element, value(), setAllowed(intervals) }; `allowed` only once the
//     account's intervals are known.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  // Shortest first, as the server orders them (agent_watches.ORDER).
  const ORDER = ['hourly', 'every_6_hours', 'daily', 'weekdays', 'weekly', 'monthly'];
  // What the program on the user's computer keeps beside these, in the order of the picker (connect/planned.mjs EVERY).
  const PLAN_ORDER = ['once', 'hourly', 'every_6_hours', 'daily', 'days', 'weekdays', 'weekly', 'monthly'];
  const MOST_DAYS = 10;
  const TIMED = new Set(['daily', 'days', 'weekdays', 'weekly', 'monthly']);
  // What every plan has (agent_watches.allowed_intervals without a tier): offered until the account's own are known.
  const EVERY_PLAN = ['daily', 'weekdays', 'weekly', 'monthly'];
  const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const DEFAULT_TIME = '08:00';
  const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
  const { intervalLabel, weekdayToday } = App.watchFields;
  // The server's bounds (agent_watches.TASK_MIN_CHARS, TASK_MAX_CHARS, GOAL_MAX_CHARS).
  const TASK_MIN = 8;
  const TASK_MAX = 1000;
  const GOAL_MAX = 200;
  const ICONS = {
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15.6 5.2 3.2 3.2M4.5 19.5l4.3-1.1L20 7.2a2.26 2.26 0 0 0-3.2-3.2L5.6 15.2Z"/></svg>',
    flag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 20.5V4"/><path d="M5.5 4.5h11l-2.2 4 2.2 4h-11"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>',
    person: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.2" r="3.7"/><path d="M4.8 19.6c.9-3.6 3.7-5.4 7.2-5.4s6.3 1.8 7.2 5.4"/></svg>',
    folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.4a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l1 1.2h6.9a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
    reader: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8.3 12.3 2.5 2.5 4.9-5.3"/></svg>',
    clear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>',
  };
  let serial = 0;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function icon(name, className = 'wc-icon') {
    const span = node('span', className);
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = ICONS[name];
    return span;
  }

  function line(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function timezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { return 'UTC'; }
  }


  // Monday 2026-11-02 + index: the weekday's name in the reader's language.
  function weekdayName(index, style) {
    return App.format?.weekday ? App.format.weekday(new Date(2026, 10, 2 + index), { style }) : WEEKDAYS[index];
  }

  // A day as the date field writes it, in the reader's own time.
  function dayFromNow(days) {
    const day = new Date();
    day.setDate(day.getDate() + days);
    return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0')).join('-');
  }

  function normalizeSchedule(value = {}) {
    const interval = PLAN_ORDER.includes(value.interval) ? value.interval : 'daily';
    const once = interval === 'once';
    const time = CLOCK.test(value.run_time || '') ? value.run_time : DEFAULT_TIME;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value.run_date || '') ? value.run_date : dayFromNow(1);
    const weekday = WEEKDAYS.includes(value.run_weekday) ? value.run_weekday : weekdayToday();
    const day = Number.isInteger(value.run_day) && value.run_day >= 1 && value.run_day <= 31 ? value.run_day : new Date().getDate();
    const every = Number.isInteger(value.run_every) && value.run_every >= 2 && value.run_every <= MOST_DAYS ? value.run_every : 2;
    return { interval, run_time: once || TIMED.has(interval) ? time : '', run_weekday: interval === 'weekly' ? weekday : '',
      run_day: interval === 'monthly' ? day : 0, run_date: once ? date : '', run_every: interval === 'days' ? every : 0, time, weekday, day, date, every };
  }

  // The schedule as the app writes it everywhere (watch-fields.js).
  function scheduleText(schedule) {
    if (schedule.interval === 'hourly') return App.t('Every hour');
    if (schedule.interval === 'every_6_hours') return App.t('Every 6 hours');
    return App.watchFields?.scheduleLabel ? App.watchFields.scheduleLabel(schedule) : schedule.interval;
  }

  // What the intervals the plan leaves out need.
  function shorterNote(allowed) {
    if (!allowed.includes('every_6_hours')) return App.t('Shorter intervals come with Plus and Pro.');
    if (!allowed.includes('hourly')) return App.t('Every hour comes with Pro.');
    return '';
  }

  // --- the schedule: the segments, the weekday, the time --------------------------

  function schedulePicker({ schedule = {}, allowed = null, precise = false, fixedZone = '', onChange = () => {} } = {}) {
    const id = 'wcPick' + (++serial);
    const state = normalizeSchedule(schedule);
    let known = Boolean(allowed?.length);
    let permitted = known ? allowed : EVERY_PLAN;
    const root = node('div', 'wc-picker');
    const caption = node('div', 'wc-picker-caption', 'Schedule');
    caption.id = id + '-caption';
    const segments = node('div', 'wc-segments');
    segments.setAttribute('role', 'radiogroup');
    segments.setAttribute('aria-labelledby', caption.id);
    const days = node('div', 'wc-days');
    days.setAttribute('role', 'radiogroup');
    days.setAttribute('aria-label', App.t('Day'));
    const timeRow = node('div', 'wc-time-row');
    const timeLabel = node('label', 'wc-time-label', 'Time');
    // Keep minute precision in the Agent's inline editor, including the
    // phone's native time wheel. Other pickers offer half-hour presets.
    // A one-time task has its own minute too: "remind me at 9:20".
    const presets = precise ? null : node('select', 'wc-time');
    const exact = node('input', 'wc-time');
    exact.type = 'time';
    for (const control of [presets, exact].filter(Boolean)) {
      control.id = id + (control === exact ? '-exact' : '-time');
      control.setAttribute('data-i18n-skip', '');
    }
    timeRow.append(timeLabel, exact);
    const onceRow = node('div', 'wc-time-row');
    const onceLabel = node('label', 'wc-time-label', 'Day');
    const once = node('input', 'wc-time wc-date');
    once.type = 'date';
    once.id = id + '-once';
    once.setAttribute('data-i18n-skip', '');
    onceLabel.htmlFor = once.id;
    onceRow.append(onceLabel, once);
    once.addEventListener('change', () => {
      // Emptied in the browser's own picker: the day before stands.
      if (once.value) state.date = once.value;
      sync(true);
    });
    const dateRow = node('div', 'wc-time-row');
    const dateLabel = node('label', 'wc-time-label', 'Day of the month');
    const date = node('select', 'wc-time');
    date.id = id + '-date';
    date.setAttribute('data-i18n-skip', '');
    dateLabel.htmlFor = date.id;
    for (let day = 1; day <= 31; day += 1) {
      const option = node('option', '', String(day));
      option.value = String(day);
      date.append(option);
    }
    date.addEventListener('change', () => {
      state.day = Number(date.value);
      sync(true);
    });
    dateRow.append(dateLabel, date);
    const everyRow = node('div', 'wc-time-row');
    const everyLabel = node('label', 'wc-time-label', 'Repeats');
    const every = node('select', 'wc-time');
    every.id = id + '-every';
    every.setAttribute('data-i18n-skip', '');
    everyLabel.htmlFor = every.id;
    for (let days = 2; days <= MOST_DAYS; days += 1) {
      const option = node('option', '', App.t('Every {n} days', { n: days }));
      option.value = String(days);
      every.append(option);
    }
    every.addEventListener('change', () => {
      state.every = Number(every.value);
      sync(true);
    });
    everyRow.append(everyLabel, every);
    const note = node('div', 'wc-picker-note');
    const zone = node('div', 'wc-picker-note wc-picker-zone');
    zone.id = id + '-zone';
    zone.setAttribute('data-i18n-skip', '');
    let computerZone = null;

    const segmentButtons = PLAN_ORDER.map(value => {
      const button = node('button', 'wc-segment');
      button.type = 'button';
      button.dataset.interval = value;
      button.setAttribute('role', 'radio');
      button.append(node('span', 'wc-segment-label', intervalLabel(value)));
      button.addEventListener('click', () => {
        state.interval = value;
        sync(true);
      });
      return button;
    });
    segments.append(...segmentButtons);
    const dayButtons = WEEKDAYS.map((value, index) => {
      // Narrow initials collide (Tue/Thu and Sa/So).
      const button = node('button', 'wc-day', weekdayName(index, 'short').replace(/\.$/, ''));
      button.type = 'button';
      button.dataset.weekday = value;
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-label', weekdayName(index, 'long'));
      button.setAttribute('data-i18n-skip', '');
      button.addEventListener('click', () => {
        state.weekday = value;
        sync(true);
      });
      return button;
    });
    days.append(...dayButtons);
    function fillTimes() {
      const times = [];
      for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
        times.push(String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0'));
      }
      if (!times.includes(state.time)) times.push(state.time);
      times.sort();
      if (presets.options.length === times.length && [...presets.options].every((option, index) => option.value === times[index])) return;
      presets.replaceChildren(...times.map(value => {
        const option = node('option', '', value);
        option.value = value;
        return option;
      }));
    }
    [presets, exact].forEach(control => control?.addEventListener('change', () => {
      if (!CLOCK.test(control.value)) {
        control.value = state.time;
        return;
      }
      state.time = control.value;
      sync(true);
    }));
    // Arrows move within a group of radios, as in every radio group.
    const arrows = (buttons) => event => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const usable = buttons.filter(button => !button.hidden);
      const index = usable.indexOf(document.activeElement);
      if (index < 0) return;
      event.preventDefault();
      const step = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
      const next = usable[(index + step + usable.length) % usable.length];
      next.focus();
      next.click();
    };
    segments.addEventListener('keydown', arrows(segmentButtons));
    days.addEventListener('keydown', arrows(dayButtons));
    root.append(caption, segments, days, timeRow, note, zone);

    function value() {
      return normalizeSchedule({ interval: state.interval, run_time: state.time, run_weekday: state.weekday, run_day: state.day, run_date: state.date, run_every: state.every });
    }

    function sync(changed) {
      if (!permitted.includes(state.interval)) state.interval = permitted.includes('daily') ? 'daily' : permitted[0];
      // A one-time task gets another time, never a rhythm.
      const fixed = permitted.every(interval => interval === 'once');
      segmentButtons.forEach(button => {
        const on = button.dataset.interval === state.interval;
        button.setAttribute('aria-checked', String(on));
        button.tabIndex = on ? 0 : -1;
        button.hidden = !permitted.includes(button.dataset.interval);
        if (button.dataset.interval === 'days') button.firstChild.textContent = intervalLabel('days', state.every);
      });
      dayButtons.forEach(button => {
        const on = button.dataset.weekday === state.weekday;
        button.setAttribute('aria-checked', String(on));
        button.tabIndex = on ? 0 : -1;
      });
      const open = segmentButtons.filter(button => !button.hidden).length;
      segments.classList.toggle('is-two-rows', open > 4);
      segments.dataset.count = open;
      caption.hidden = segments.hidden = open < 2;
      days.hidden = state.interval !== 'weekly';
      if (state.interval === 'monthly') timeRow.before(dateRow);
      else dateRow.remove();
      date.value = String(state.day);
      if (state.interval === 'days') timeRow.before(everyRow);
      else everyRow.remove();
      every.value = String(state.every);
      const single = state.interval === 'once';
      if (single) timeRow.before(onceRow);
      else onceRow.remove();
      // At midnight the Watch and the editor may already be on different days.
      once.min = single && fixedZone ? new Date().toLocaleDateString('sv-SE', { timeZone: fixedZone }) : dayFromNow(0);
      if (once.value !== state.date) once.value = state.date;
      timeRow.hidden = !single && !TIMED.has(state.interval);
      if (presets) fillTimes();
      const time = presets && !single ? presets : exact;
      if (time.parentNode !== timeRow) timeRow.lastElementChild.replaceWith(time);
      timeLabel.htmlFor = time.id;
      if (time.value !== state.time) time.value = state.time;
      note.textContent = state.interval === 'days' ? App.t('The count starts again on the 1st of each month.') : known && !fixed ? shorterNote(permitted) : '';
      note.hidden = !note.textContent;
      zone.hidden = timeRow.hidden;
      if (!zone.hidden) {
        time.setAttribute('aria-describedby', zone.id);
        if (computerZone === null) zone.textContent = App.t('Fixed time zone · {zone}', { zone: fixedZone || timezone() });
        else if (single) zone.textContent = App.t('Your local time · {zone}', { zone: timezone() });
        else zone.textContent = computerZone ? App.t('Follows the computer’s clock · {zone}', { zone: computerZone })
          : App.t('Follows the computer’s clock');
      }
      if (changed) onChange(value());
    }

    sync(false);
    return {
      element: root,
      value,
      setAllowed(next, deviceZone = null) {
        computerZone = deviceZone;
        known = Boolean(next?.length);
        permitted = known ? next : EVERY_PLAN;
        sync(false);
      },
      set(next) {
        Object.assign(state, normalizeSchedule(next));
        sync(false);
      },
      focus(options) {
        (segments.hidden ? once : segmentButtons.find(button => button.getAttribute('aria-checked') === 'true') || segmentButtons[0]).focus(options);
      },
    };
  }

  // --- the field ----------------------------------------------------------------

  async function request(path, options = {}) {
    if (App.watchUi?.api) return App.watchUi.api(options.method || 'GET', path, options.body);
    const user = window.auth?.currentUser;
    if (!user) throw new Error('Log in first.');
    const token = await user.getIdToken();
    const response = await fetch(path, { method: options.method || 'GET', headers: { Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
    const data = await App.readJson(response).catch(() => ({}));
    if (!response.ok) throw App.httpError(response, data);
    return data;
  }

  // A confirmation for one task would read like the state of the
  // next one if the dashboard carried it into that task's details.
  let confirmation;
  function dismissConfirmation() {
    confirmation?.cancel?.();
    confirmation = null;
  }

  function create(config = {}) {
    const id = 'wc' + (++serial);
    const sheet = config.mode === 'sheet';
    const native = !sheet && document.documentElement.classList.contains('native-tabs-ready');
    const options = { mode: 'hero', chatId: '', source: '', onStarted: null, ...config };
    const state = { schedule: normalizeSchedule(config.schedule), goal: '', editingGoal: false, busy: false,
      intervals: null, full: { rhythm: false, once: false }, loaded: false, popover: false, errorKind: '', starter: '', pressing: false, unset: false };

    const form = node('form', 'wc');
    form.noValidate = true;
    form.setAttribute('aria-label', App.t('New Watch'));
    const label = node('label', 'visually-hidden', 'What should the Agent keep an eye on?');
    label.htmlFor = id + '-task';
    const task = node('textarea', 'wc-task');
    task.id = id + '-task';
    task.rows = 1;
    task.maxLength = TASK_MAX;
    task.setAttribute('data-i18n-skip', '');
    task.setAttribute('autocomplete', 'off');
    task.setAttribute('enterkeyhint', sheet ? 'done' : 'go');
    const field = node(sheet ? 'label' : 'div', 'wc-field');
    if (sheet) {
      // The entire inset, including the pencil, is the text area's label.
      task.setAttribute('aria-label', App.t('What should the Agent keep an eye on?'));
      field.append(task, icon('pencil'));
    } else field.append(label, task);

    const bar = node('div', 'wc-bar');
    const chips = node('div', 'wc-chips');
    const when = node('button', 'wc-chip wc-when');
    when.type = 'button';
    when.setAttribute('aria-haspopup', 'dialog');
    when.setAttribute('aria-expanded', 'false');
    const whenText = node('span', 'wc-chip-text');
    when.append(icon('clock'), whenText);
    // Done when: a quiet chip, a token to type into, then the goal with its cross.
    const goalAdd = node('button', 'wc-chip is-quiet wc-goal-add');
    goalAdd.type = 'button';
    goalAdd.append(icon('flag'), node('span', 'wc-chip-text', App.t('Done when')));
    const goalChip = node('span', 'wc-chip wc-goal');
    goalChip.hidden = true;
    const goalLabel = node('label', 'wc-goal-label', App.t('Done when'));
    const goal = node(sheet || native ? 'textarea' : 'input', 'wc-goal-input');
    if (sheet || native) {
      goal.rows = sheet ? 2 : 1;
      goal.setAttribute('enterkeyhint', 'done');
      goal.setAttribute('aria-label', App.t('Done when'));
    } else goal.type = 'text';
    goal.id = id + '-goal';
    goal.maxLength = GOAL_MAX;
    goal.setAttribute('data-i18n-skip', '');
    goal.setAttribute('autocomplete', 'off');
    const goalPlaceholder = native ? App.t('When should the Watch end?') : sheet
      ? App.t('For example, the price drops below €400') : App.t('registration is open');
    goal.placeholder = goalPlaceholder;
    goalLabel.htmlFor = goal.id;
    const goalClear = node('button', 'wc-goal-clear');
    goalClear.type = 'button';
    goalClear.setAttribute('aria-label', App.t('Clear “Done when”'));
    goalClear.innerHTML = ICONS.clear;
    goalChip.append(icon('flag'), goalLabel, goal, goalClear);
    chips.append(when, goalAdd, goalChip);
    const hint = node('span', 'wc-hint', 'Return to start');
    hint.setAttribute('aria-hidden', 'true');
    const send = node('button', 'wc-send');
    send.type = 'submit';
    send.setAttribute('aria-label', App.t('Start Watch'));
    send.innerHTML = ICONS.send;
    bar.append(chips, hint, send);

    const preview = node('p', 'wc-preview');
    preview.id = id + '-preview';
    if (!sheet) task.setAttribute('aria-describedby', preview.id);
    const error = node('p', 'wc-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;

    const popover = node('div', 'wc-popover');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', App.t('Schedule'));
    popover.hidden = true;
    const picker = schedulePicker({ schedule: state.schedule, onChange(next) {
      state.schedule = next;
      state.unset = false;
      if (limited()) showLimit();
      else if (state.errorKind === 'limit') showError('');
      else sync();
    } });
    popover.append(picker.element);
    const box = node('div', 'wc-box');
    if (sheet) box.append(field);
    else box.append(field, bar);

    // In a dialog, turn in place so the schedule never opens a second
    // floating surface or clips against the dialog's scrollable edge.
    function row(className, glyph, title) {
      const button = node('button', 'wc-row ' + className);
      button.type = 'button';
      const value = node('span', 'wc-row-value');
      value.setAttribute('data-i18n-skip', '');
      const copy = node('span', 'wc-row-copy');
      copy.append(node('span', 'wc-row-title', title), value);
      button.append(icon(glyph, 'wc-row-icon'), copy);
      return { button, value };
    }
    const whenRow = row('wc-row-when', 'clock', 'Schedule');
    const goalRow = row('wc-row-goal', 'flag', 'Done when');
    const rows = node('div', 'wc-rows');
    const plan = sheet && !options.chatId && App.planTasks ? App.planTasks.control({ item: options.item, proposal: options.proposal, taken: options.taken, row, onChange: planChanged }) : null;
    const byPlan = () => Boolean(plan?.on());
    const planRows = plan?.rows || {};
    rows.append(...(plan ? [planRows.who, whenRow.button, planRows.folder, planRows.reader] : [whenRow.button]), goalRow.button);
    const told = node('p', 'wc-taken');
    told.setAttribute('data-i18n-skip', '');
    told.hidden = true;
    const start = node('button', 'wc-start');
    start.type = 'submit';
    const level = node('div', 'wc-level');
    level.hidden = true;
    const back = node('button', 'wc-level-back');
    back.type = 'button';
    const backChevron = node('span', 'wc-level-chevron');
    backChevron.setAttribute('aria-hidden', 'true');
    const backTitle = node('span', 'wc-level-title');
    back.append(backChevron, backTitle);
    const levelBody = node('div', 'wc-level-body');
    const goalField = node('div', 'wc-stop-field');
    const goalHint = node('p', 'wc-level-hint', 'Leave this blank if you want to stop the Watch yourself.');
    const done = node('button', 'wc-done', 'Done');
    done.type = 'button';
    level.append(back, levelBody, done);
    if (sheet) {
      goalField.addEventListener('click', event => { if (event.target === goalField) goal.focus(); });
      goalField.append(goal, goalClear);
      form.append(box, rows, told, error, start, level);
    } else form.append(box, popover, preview, error);

    // --- size and state ---------------------------------------------------

    function grow() {
      const area = form.dataset.level === 'goal' ? goal : task;
      const max = area === goal ? 132 : 200;
      area.style.height = 'auto';
      const height = area.scrollHeight;
      area.style.height = Math.min(height, max) + 'px';
      // A sheet may also cap the height in CSS on short screens.
      area.style.overflowY = sheet || height > max ? 'auto' : 'hidden';
    }

    function goalSize() {
      if (native) {
        if (goalChip.hidden) return;
        goal.style.height = 'auto';
        const height = goal.scrollHeight;
        goal.style.height = Math.min(96, height) + 'px';
        goal.style.overflowY = height > 96 ? 'auto' : 'hidden';
        return;
      }
      goal.size = Math.max(4, Math.min(42, (goal.value || goal.placeholder).length + 1));
    }

    function isEmpty() {
      return !line(task.value) && !line(goal.value);
    }

    const once = () => state.schedule.interval === 'once';
    // The slots and intervals of consens say nothing about the user's own plan.
    const limited = () => !byPlan() && state.full[once() ? 'once' : 'rhythm'];
    function allow() {
      picker.setAllowed(byPlan() ? plan.intervals(PLAN_ORDER) : state.intervals, byPlan() ? plan.zone() : null);
      state.schedule = picker.value();
    }
    function planChanged() {
      allow();
      if (state.errorKind === 'plan' || (state.errorKind === 'limit' && !limited())) showError('');
      else sync();
    }

    function resting() {
      return isEmpty() && !form.contains(document.activeElement) && !state.popover
        && !state.pressing && !state.busy && error.hidden;
    }

    function previewText() {
      if (once()) return options.chatId ? App.t('It runs once in this chat and tells you the result.') : App.t('It runs once and tells you the result.');
      const first = options.chatId ? App.t('It looks again in this chat on this schedule.')
        : App.t('The first look starts right away, in a chat of its own.');
      const end = line(goal.value) ? App.t('The Watch ends once its goal is reached.') : App.t('The Watch runs until you end it.');
      return first + ' ' + end;
    }

    function unfinished() {
      return Boolean(state.starter) && line(task.value) === state.starter;
    }

    function sync() {
      const schedule = byPlan() ? App.planTasks.scheduleText(state.schedule, plan.zone()) : scheduleText(state.schedule);
      const { interval, run_weekday: weekday, run_time: time } = state.schedule;
      if (native && TIMED.has(interval)) {
        // The schedule, “Done when” and the start button share a single row.
        // Keep the full interval and weekday for VoiceOver.
        const day = interval !== 'weekly' ? intervalLabel(interval)
          : weekdayName(WEEKDAYS.indexOf(weekday), 'short').replace(/\.$/, '');
        whenText.textContent = App.t('{day} · {time}', { day, time });
        when.setAttribute('aria-label', schedule);
      } else {
        whenText.textContent = schedule;
        when.removeAttribute('aria-label');
      }
      whenText.setAttribute('data-i18n-skip', '');
      whenRow.value.textContent = state.unset ? App.t('Choose a time') : schedule;
      goalRow.value.textContent = line(goal.value) || App.t('you end it');
      goalRow.button.classList.toggle('has-goal', Boolean(line(goal.value)));
      if (sheet) goalClear.hidden = !goal.value;
      const showGoal = state.editingGoal || Boolean(line(goal.value));
      goalAdd.hidden = showGoal || once();
      goalChip.hidden = !showGoal || once();
      goalRow.button.hidden = once() || byPlan();
      if (plan) {
        plan.sync({ once: once() });
        task.maxLength = byPlan() ? plan.most() : TASK_MAX;
        task.placeholder = App.t(byPlan() ? 'What should it do?' : 'What should I watch for?');
        told.textContent = plan.told({ unset: state.unset }).join('\n');
        told.hidden = !told.textContent;
      }
      // Without a lead of its own it is a Watch, and the sheet says what that one does.
      options.onHead?.({ title: options.taken ? App.t('Take over “{name}”', { name: options.taken.name }) : App.t(options.item ? 'Change task' : once() || byPlan() ? 'New task' : 'New Watch'),
        lead: byPlan() ? plan.lead() : once() ? App.t('It runs once and tells you the result.') : '' });
      const act = App.t(options.item ? 'Save' : once() || byPlan() ? 'Plan it' : 'Start Watch');
      start.textContent = act;
      send.setAttribute('aria-label', act);
      if (!sheet) {
        goalSize();
        preview.textContent = previewText();
        preview.setAttribute('data-i18n-skip', '');
      }
      const ready = line(task.value).length > 0 && !unfinished() && !state.busy;
      send.disabled = !ready;
      start.disabled = !ready || limited() || state.unset || Boolean(plan?.missingModel?.());
      form.classList.toggle('is-busy', state.busy);
      form.classList.toggle('is-ready', ready);
      task.readOnly = state.busy;
      goal.readOnly = state.busy;
      [when, goalAdd, goalClear, whenRow.button, goalRow.button, ...Object.values(planRows)].forEach(button => { button.disabled = state.busy; });
      form.classList.toggle('is-resting', resting());
    }

    // `kind` 'limit': the refusal of a full plan, which goes by itself once
    // a slot is free again (never told apart by its words).
    function showError(message, kind = '') {
      error.textContent = message;
      error.hidden = !message;
      state.errorKind = message ? kind : '';
      sync();
    }

    function showLimit() {
      showError(App.t(once() ? 'You have planned as many one-time tasks as your plan allows. End one first.'
        : 'All your Watches are in use. End one first.'), 'limit');
    }

    // --- the account's intervals ------------------------------------------

    function setOptions({ intervals, limitReached, once: single } = {}) {
      if (Array.isArray(intervals)) {
        state.intervals = [...(single ? ['once'] : []), ...intervals.filter(value => ORDER.includes(value))];
        state.loaded = true;
        allow();
      }
      if (typeof limitReached === 'boolean') state.full.rhythm = limitReached;
      state.full.once = Boolean(single) && Number(single.active_count) >= Number(single.active_limit);
      // A Watch ended meanwhile: "All your Watches are in use" no longer holds,
      // and the slim field may close again.
      if (!limited() && state.errorKind === 'limit') showError('');
      else sync();
    }

    let loading = null;
    function loadOptions() {
      if (state.loaded || loading || !window.auth?.currentUser) return loading;
      const path = '/agent/watches' + (options.chatId ? `?chat_id=${encodeURIComponent(options.chatId)}` : '');
      loading = request(path).then(data => {
        setOptions({ intervals: Array.isArray(data.intervals) ? data.intervals : [],
          limitReached: Number(data.active_count) >= Number(data.active_limit), once: data.once });
        if (limited() && (form.contains(document.activeElement) || form.closest('dialog[open]'))) showLimit();
      }).catch(() => {}).finally(() => { loading = null; });
      return loading;
    }

    // --- the schedule -----------------------------------------------------

    function closePopover({ focus = false } = {}) {
      if (!state.popover) return;
      state.popover = false;
      App.popover?.closed?.(popover);
      popover.hidden = true;
      when.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      if (focus) when.focus({ preventScroll: true });
      sync();
    }

    function outside(event) {
      if (!popover.contains(event.target) && !when.contains(event.target)) closePopover();
    }

    function openPopover() {
      if (state.busy) return;
      loadOptions();
      App.popover?.opened?.(popover, { trigger: when });
      state.popover = true;
      popover.hidden = false;
      // Under the chip, inside the field's edge.
      const formBox = form.getBoundingClientRect();
      const chipBox = when.getBoundingClientRect();
      popover.style.left = Math.max(0, chipBox.left - formBox.left - 4) + 'px';
      popover.style.top = (chipBox.bottom - formBox.top + 8) + 'px';
      when.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', outside, true);
      picker.focus();
      sync();
    }

    if (!sheet) App.popover?.register?.(popover, { close: () => closePopover() });
    // Tab out of it (or of its chip) and it closes, as a menu does. Only a
    // focus that goes somewhere else counts: Safari and Firefox on macOS
    // focus no button that is pressed, the press clears the focus to <body>
    // before its click lands (model-picker.js). A press outside is outside().
    const leave = event => {
      const next = event.relatedTarget;
      if (state.popover && next && !popover.contains(next) && next !== when) closePopover();
    };
    popover.addEventListener('focusout', leave);
    when.addEventListener('focusout', leave);
    when.addEventListener('click', () => (state.popover ? closePopover({ focus: true }) : openPopover()));
    popover.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePopover({ focus: true });
      }
      if (event.key === 'Enter' && event.target.matches('select')) {
        event.preventDefault();
        closePopover({ focus: true });
      }
    });

    // --- done when --------------------------------------------------------

    goalAdd.addEventListener('click', () => {
      state.editingGoal = true;
      sync();
      goal.focus();
    });
    goal.addEventListener('input', () => { if (sheet) grow(); sync(); });
    goal.addEventListener('blur', () => {
      if (!line(goal.value)) {
        state.editingGoal = false;
        goal.value = '';
      }
      sync();
    });
    goal.addEventListener('keydown', event => {
      if (form.dataset.level) return;
      if (native && event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        goal.blur();
        return;
      }
      if (event.key === 'Escape' && !line(goal.value)) {
        event.preventDefault();
        event.stopPropagation();
        state.editingGoal = false;
        sync();
        goalAdd.focus();
      }
    });
    goalClear.addEventListener('click', () => {
      goal.value = '';
      state.editingGoal = false;
      sync();
      if (sheet) {
        grow();
        goal.focus();
      } else goalAdd.focus();
    });

    // --- the dialog's levels -----------------------------------------

    // `kind` 'schedule' | 'goal' | one of the plan's rows; none: back to the field and its rows.
    let planLevel = null;
    function drawLevel(kind) {
      planLevel = planRows[kind] ? plan.level(kind) : null;
      if (planLevel) {
        form.dataset.level = kind;
        backTitle.textContent = planLevel.title;
        levelBody.replaceChildren(...planLevel.nodes);
        level.hidden = false;
      } else if (kind) {
        form.dataset.level = kind;
        backTitle.textContent = kind === 'schedule' ? App.t('Schedule') : App.t('Done when');
        levelBody.replaceChildren(...(kind === 'schedule' ? [picker.element, ...(byPlan() ? [plan.news] : [])] : [goalField, goalHint]));
        level.hidden = false;
      } else {
        delete form.dataset.level;
        level.hidden = true;
        levelBody.replaceChildren();
      }
      if (kind !== 'schedule') grow();
      sync();
    }

    function turnLevel(kind) {
      // Whoever looked at the times and went back means what stands there.
      if (!kind && form.dataset.level === 'schedule') state.unset = false;
      const was = { schedule: whenRow.button, goal: goalRow.button, ...planRows }[form.dataset.level];
      const surface = form.closest('.modal-content');
      if (surface && App.popover?.turn) App.popover.turn(surface, () => drawLevel(kind), { back: !kind });
      else drawLevel(kind);
      // The new level is still sliding in from the side: focus that scrolls
      // it into view would scroll the sheet and stop the slide.
      if (kind === 'schedule') picker.focus({ preventScroll: true });
      else if (kind === 'goal') goal.focus({ preventScroll: true });
      else if (kind) planLevel?.focus();
      else (was || whenRow.button).focus({ preventScroll: true });
    }

    whenRow.button.addEventListener('click', () => { if (!state.busy) { loadOptions(); turnLevel('schedule'); } });
    goalRow.button.addEventListener('click', () => { if (!state.busy) turnLevel('goal'); });
    for (const [kind, button] of Object.entries(planRows)) button.addEventListener('click', () => { if (!state.busy) turnLevel(kind); });
    back.addEventListener('click', () => turnLevel(null));
    done.addEventListener('click', () => turnLevel(null));
    // Escape and Return lead back to the field, not out of the sheet.
    level.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Escape' && !(event.key === 'Enter' && event.target === goal && !event.shiftKey)) return;
      event.preventDefault();
      event.stopPropagation();
      turnLevel(null);
    });

    // --- typing and starting ----------------------------------------------

    task.addEventListener('input', () => {
      if (native && !line(task.value)) goal.placeholder = goalPlaceholder;
      if (!error.hidden && !limited() && line(task.value).length >= TASK_MIN) showError('');
      grow();
      sync();
    });
    task.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (sheet) whenRow.button.focus();
        else submit();
      }
    });
    form.addEventListener('focusin', () => {
      loadOptions();
      sync();
      if (limited()) showLimit();
    });
    // After the focus has moved: still inside (a chip, the popover) keeps it
    // open. So does a press inside, which in Safari and Firefox on macOS
    // clears the focus to <body> before its click lands; whether the field
    // was left is asked again once the press and its click are over.
    function settleIfLeft() {
      if (form.contains(document.activeElement) || state.popover || state.pressing) return;
      if (state.errorKind === 'limit' && isEmpty()) showError('');
      sync();
    }
    form.addEventListener('focusout', () => setTimeout(settleIfLeft, 0));
    form.addEventListener('pointerdown', () => {
      state.pressing = true;
      const released = () => {
        document.removeEventListener('pointerup', released, true);
        document.removeEventListener('pointercancel', released, true);
        setTimeout(() => {
          state.pressing = false;
          settleIfLeft();
        }, 0);
      };
      document.addEventListener('pointerup', released, true);
      document.addEventListener('pointercancel', released, true);
    }, true);
    form.addEventListener('submit', event => {
      event.preventDefault();
      submit();
    });

    async function submit() {
      if (state.busy || form.dataset.level || state.unset || plan?.missingModel?.() || (sheet && limited())) return;
      const text = byPlan() ? task.value.trim() : line(task.value);
      if (text.length < TASK_MIN || unfinished()) {
        showError(App.t('Say in a sentence what the Agent should do.'));
        task.focus();
        return;
      }
      if (byPlan()) {
        await submitPlan(text);
        return;
      }
      if (!window.auth?.currentUser) {
        App.watchUi?.requireAccount?.({ question: text }, send);
        return;
      }
      // Its runs go to the models: the account's one yes first (ai-consent.js),
      // as before a chat's Send; "Not now" keeps the sentence.
      if (App.aiConsent && !(await App.aiConsent.ensure())) return;
      if (state.busy) return;
      closePopover();
      const schedule = state.schedule;
      const payload = { task: text, goal: once() ? '' : line(goal.value), interval: schedule.interval,
        run_time: schedule.run_time, run_weekday: schedule.run_weekday, run_day: schedule.run_day, timezone: timezone(),
        ...(once() ? { run_date: schedule.run_date } : {}),
        ...(options.chatId ? { chat_id: options.chatId } : {}) };
      state.busy = true;
      showError('');
      try {
        const data = await request('/agent/watches', { method: 'POST', body: payload });
        App.trackAppEvent?.('app_watch_created', { interval: data.watch.interval, source: options.source || 'composer',
          has_goal: Boolean(data.watch.goal), goal_source: data.watch.goal ? 'own' : 'none' });
        state.busy = false;
        reset();
        confirmation = App.toast?.({ key: 'watch-confirmation', message: data.watch.interval === 'once' ? App.t('Planned: {when}', { when: App.format.upcoming(data.watch.next_run_at) }) : options.chatId ? App.t('Watch started. It runs in this chat.')
          : App.t('Watch started. Its first look is under way.') });
        window.dispatchEvent(new CustomEvent('consensio:agent-watches-changed', { detail: { watch: data.watch } }));
        options.onStarted?.(data.watch);
      } catch (failure) {
        state.busy = false;
        // Refused for want of the consent: the next Start asks.
        App.aiConsent?.refused?.(failure);
        showError(App.userError ? App.userError(failure, { fallback: 'Try again.' }) : App.t('Try again.'));
        if (sheet) start.focus();
        else task.focus({ preventScroll: true });
      }
    }

    // On the user's computer, with their own plan.
    async function submitPlan(text) {
      state.busy = true;
      showError('');
      try {
        const made = await plan.submit({ text, schedule: state.schedule });
        state.busy = false;
        // No, on the way there: what was written stays.
        if (!made) {
          sync();
          return;
        }
        reset();
        confirmation = App.toast?.({ key: 'watch-confirmation', message: options.taken ? App.planTasks.takenText(options.taken, made) : options.item || !made.next ? App.t('Saved.') : App.t('Planned: {when}', { when: App.format.upcoming(made.next) }) });
        options.onStarted?.(made);
      } catch (failure) {
        state.busy = false;
        if (failure?.name === 'AbortError') sync();
        else showError(plan.error(failure), 'plan');
        start.focus();
      }
    }

    // `raw`: words for the user's own plan, whose lines stay as they are.
    function setTask(text, { interval, starter = false, goalExample = '', raw = false } = {}) {
      task.value = raw ? String(text || '') : String(text || '').replace(/\s+/g, ' ').trimStart().slice(0, TASK_MAX);
      state.starter = starter ? line(task.value) : '';
      if (native) goal.placeholder = goalExample || goalPlaceholder;
      if (interval && ORDER.includes(interval)) {
        picker.set({ ...state.schedule, interval });
        state.schedule = picker.value();
      }
      showError('');
      grow();
      sync();
    }

    function focus({ end = true } = {}) {
      // A text set while the field was not drawn (the sheet's dialog still
      // closed) was measured at no height at all.
      grow();
      task.focus({ preventScroll: true });
      if (end) task.setSelectionRange(task.value.length, task.value.length);
      sync();
    }

    // `reload`: the account's intervals and slots are read again at the next
    // focus (a sheet opened again, a Watch started or ended in between);
    // until then no full plan is assumed, so the old answer cannot refuse
    // before the new one is there.
    function reset({ reload = true } = {}) {
      closePopover();
      if (form.dataset.level) drawLevel(null);
      if (reload) {
        state.loaded = false;
        state.full = { rhythm: false, once: false };
      }
      if (sheet) {
        plan?.reset();
        // The picker takes only what it may offer.
        allow();
        picker.set(config.schedule || {});
        state.schedule = picker.value();
        state.unset = Boolean(options.taken && !options.taken.when);
      }
      task.value = '';
      goal.value = '';
      goal.placeholder = goalPlaceholder;
      state.starter = '';
      state.editingGoal = false;
      error.hidden = true;
      state.errorKind = '';
      grow();
      sync();
    }

    // Rotation and resizing can rewrap the question without an input event.
    let width = 0;
    const measure = sheet && typeof ResizeObserver === 'function' ? new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width;
      if (next && next !== width && !form.dataset.level) {
        width = next;
        grow();
      }
    }) : null;
    measure?.observe(field);
    form.classList.add(sheet ? 'is-sheet' : 'is-hero');
    task.rows = sheet ? 1 : 2;
    task.placeholder = sheet || native ? App.t('What should I watch for?') : App.t('Tell me when registration for IRONMAN Hamburg 2027 opens');
    sync();
    grow();
    if (config.task) setTask(config.task);
    return {
      element: form,
      focus,
      resize: grow,
      setTask,
      setOptions,
      reset,
      isEmpty,
      hasDraft: () => Boolean(line(goal.value)) || (Boolean(line(task.value)) && !unfinished()),
      isBusy: () => state.busy,
      load: loadOptions,
      // Without the slide: the sheet itself is still coming in.
      openRow(kind) {
        if (!planRows[kind] || state.busy) return;
        drawLevel(kind);
        planLevel?.focus();
      },
      // The dialog opens with the user's own plan chosen, `kind` where it is to be that one.
      preferPlan: kind => plan?.prefer(kind),
      destroy() {
        measure?.disconnect();
        plan?.destroy();
        closePopover();
        if (!sheet) App.popover?.unregister?.(popover);
        form.remove();
      },
      task: () => line(task.value),
    };
  }

  App.watchComposer = { create, dismissConfirmation, schedulePicker, scheduleText, normalizeSchedule, ORDER, TIMED };
})();
