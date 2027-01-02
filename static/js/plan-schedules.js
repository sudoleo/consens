// App.planSchedules: what Claude and ChatGPT do on a schedule, read from the
// user's computers, in the words of the page Scheduled (watch-dashboard.js
// draws them beside the Watches). Two kinds: tasks made here, which the consens
// program runs (source "consens", changed with plan-tasks.js; docs/connect.md,
// "Über das eigene Abo planen"), and those of the providers' own apps, which
// are changed there ("Geplante Aufgaben lesen").
//
// This browser keeps the last list per account, so the page stands at once and
// still says something while a computer is away. Without the prompts, and of
// what the tasks made here answered nothing: that is part of their chats, which
// stay on the computer and can be deleted there.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // connect-chats.js deletes it with everything else of the computers.
  const KEY = "consensio.planSchedules.v1";
  // The accounts that put the note about chatgpt.com away. Apart from the list, which goes when they sign out.
  const HIDDEN_KEY = "consensio.chatgptNote.v1";
  const FRESH_MS = 45000;
  // What the program itself keeps costs it nothing to say.
  const OWN_FRESH_MS = 3000;
  const WAIT_MS = 1500;
  const MOST = 60;
  const LATE_MS = 120000;
  // One prompt, as the program takes it (connect/planned.mjs TASK_CHARS).
  const PROMPT_MAX = 16000;
  const STATES = new Set(["running", "done", "needs", "failed", "stopped", "missed", "unchanged"]);
  const EVERY = new Set(["minute", "hour", "day", "week", "month", "once", "event", "other"]);
  // Which of the sources of schedules.mjs is whose, and what it is called.
  const SOURCES = {
    claude_app: { plan: "claude", place: "Claude app" }, claude_cowork: { plan: "claude", place: "Claude app (Cowork)" },
    claude_cloud: { plan: "claude", place: "Claude’s cloud" }, chatgpt_app: { plan: "chatgpt", place: "ChatGPT app" },
    consens: { place: "consens" },
  };
  const CHATGPT_PAGE = "https://chatgpt.com/";
  const t = (text, params, context) => App.t(text, params, context);

  // device id -> {at, tasks, sources, status: "kept"|"loading"|"ready"|"failed"|"closed"},
  // and of the tasks made here {own, ownAt, zone, ownFailed}
  const lists = new Map();
  const listeners = new Set();
  let uid = "";
  let seen = {};
  let unsubscribe = null;
  let known = "";
  // Asked for before the account said which plans it has.
  let early = false;

  const text = (value, limit = 400) => (typeof value === "string" ? value.trim().slice(0, limit) : "");
  const moment = value => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : "");
  const list = value => (Array.isArray(value) ? value.filter(item => item && typeof item === "object") : []);
  const devices = () => (App.connect?.status?.() === "ready" ? App.connect.devices() : []);
  const deviceOf = id => devices().find(device => device.id === id) || null;
  const foreign = task => Boolean(task) && task.source !== "consens";
  const allowed = plan => Boolean(App.connect?.allowed?.().includes(plan));

  // What a task of another app is made of in consens, where it can be taken over (connect/schedules.mjs).
  function readMade({ when, model_id: model, folder_id: folder, cut, exact_models }) {
    const { every, time, day, n, at } = when && typeof when === "object" ? when : {};
    const kept = { every: text(every, 20), time: text(time, 5), at: moment(at), ...(Number.isInteger(day) ? { day } : {}), ...(Number.isInteger(n) ? { n } : {}) };
    return { when: kept.every ? kept : null, exact_models: exact_models === true, model_id: App.connect.planOf(model) ? text(model, 200) : "", folder_id: /^[0-9a-f]{12}$/.test(folder) ? folder : "", cut: cut === true };
  }

  // Believed as little as anything else from a computer: named fields, short, drawn as text.
  function readTask(raw) {
    if (!SOURCES[raw?.source] || !text(raw.id, 40) || !text(raw.name)) return null;
    const rhythm = raw.rhythm && typeof raw.rhythm === "object" ? raw.rhythm : {};
    const numbers = (value, most) => (Array.isArray(value) ? value.filter(one => Number.isInteger(one) && one >= 1 && one <= most) : []);
    const link = value => (/^https:\/\/claude\.ai\//.test(value) ? text(value) : "");
    return {
      id: text(raw.id, 40), source: raw.source, name: text(raw.name, 120), about: text(raw.about), prompt: text(raw.prompt, PROMPT_MAX),
      rhythm: { every: EVERY.has(rhythm.every) ? rhythm.every : "other", n: Number.isInteger(rhythm.n) && rhythm.n > 0 ? rhythm.n : 1,
        times: (Array.isArray(rhythm.times) ? rhythm.times : []).map(time => text(time, 30)).filter(Boolean).slice(0, 4), days: numbers(rhythm.days, 7), dates: numbers(rhythm.dates, 31) },
      enabled: raw.enabled === true, next: moment(raw.next), last: moment(raw.last), over: raw.over === true, folder: text(raw.folder, 120), model: text(raw.model, 80),
      url: link(raw.url), where: ["computer", "cloud", "elsewhere"].includes(raw.where) ? raw.where : "computer",
      ...(raw.source === "consens" ? {} : readMade(raw)),
      runs: list(raw.runs).filter(run => moment(run.at)).slice(0, 10).map(run => ({ at: run.at, due: moment(run.due), state: STATES.has(run.state) ? run.state : "",
        text: text(run.text), needs: text(run.needs), url: link(run.url),
        // Only a run whose conversation the computer still has can be opened as a chat (plan-tasks.js openRun).
        ...(raw.source === "claude_app" && run.opens === true && /^[0-9a-f]{16}$/.test(run.id) ? { id: run.id } : {}) })),
    };
  }

  // One made here, from the program itself. Its words are the user's own.
  function readOwn(raw) {
    const task = readTask(raw);
    const plan = App.connect.planOf(raw?.model_id);
    if (task?.source !== "consens" || !plan || typeof raw.enabled !== "boolean" || !/^[0-9a-f]{32}$/.test(raw.id)) return null;
    const { id = "", access = "own" } = raw.project || {};
    const runs = list(raw.runs).filter(run => moment(run.at)).slice(0, 10);
    return { ...task, plan, given: text(raw.given, 120), prompt: typeof raw.prompt === "string" ? raw.prompt.slice(0, PROMPT_MAX) : "", when: raw.when && typeof raw.when === "object" ? raw.when : null, off: text(raw.off, 40), helper: text(raw.helper, 20), chat: /^[0-9a-f]{32}$/.test(raw.chat) ? raw.chat : "",
      taken: /^[0-9a-f]{16}$/.test(raw.taken) ? raw.taken : "", unread: raw.unread === true, project: { id: text(id, 64), access: ["folder", "all"].includes(access) ? access : "own" }, model_id: text(raw.model_id, 200), reasoning_effort: text(raw.reasoning_effort, 40),
      // Beside a run that began when it was to, its time says nothing.
      if_changed: raw.if_changed === "git_head" ? "git_head" : "", only_news: raw.only_news === true, mail: raw.mail === true, telegram: raw.telegram === true,
      check: ["other", "same", "consens"].includes(raw.check?.source) ? { source: raw.check.source, model: text(raw.check.model, 80) } : null,
      runs: task.runs.map((run, index) => ({ ...run, due: ["missed", "unchanged"].includes(run.state) || runs[index].code === "source_unreadable" || Date.parse(run.at) - Date.parse(run.due) < LATE_MS ? "" : run.due,
        model: text(runs[index].model, 80), requested: text(runs[index].requested, 80),
        changed: runs[index].changed === true, code: text(runs[index].code, 40), resets: moment(runs[index].resets_at), quiet: runs[index].quiet === true, unchecked: runs[index].unchecked === true, helper: text(runs[index].helper, 20),
        objections: Number.isSafeInteger(runs[index].objections) ? runs[index].objections : 0 })) };
  }

  // --- Kept in this browser ------------------------------------------------------

  function restore() {
    const account = App.connect?.user?.() || window.auth?.currentUser?.uid || "";
    if (account === uid) return;
    uid = account;
    lists.clear();
    seen = {};
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (_) { /* no storage, or not ours */ }
    if (!account || !saved) return;
    if (saved.uid !== account) {
      try { localStorage.removeItem(KEY); } catch (_) { /* no storage */ }
      return;
    }
    if (saved.seen && typeof saved.seen === "object") seen = saved.seen;
    for (const [id, own] of Object.entries(saved.devices || {})) {
      lists.set(id, { status: "kept", at: Number(own?.at) || 0, name: text(own?.name), sources: list(own?.sources), tasks: list(own?.tasks).map(readTask).filter(foreign),
        own: list(own?.own).map(readOwn).filter(Boolean), ownAt: Number(own?.ownAt) || 0, zone: text(own?.zone, 80) });
    }
  }

  function keep() {
    if (!uid) return;
    const saved = {};
    const bare = ({ prompt: _, ...task }) => task;
    const ours = task => ({ ...bare(task), runs: task.runs.map(({ text: _, ...run }) => run) });
    for (const [id, own] of lists) if (own.at || own.ownAt) saved[id] = { at: own.at, name: own.name, sources: own.sources, tasks: own.tasks.map(bare), ownAt: own.ownAt, zone: own.zone, own: own.own.map(ours) };
    try {
      if (Object.keys(saved).length) localStorage.setItem(KEY, JSON.stringify({ uid, devices: saved, seen }));
      else localStorage.removeItem(KEY);
    } catch (_) { /* no storage, or full */ }
  }

  // --- Asking the computers --------------------------------------------------------

  function changed() {
    const now = JSON.stringify([...lists].map(([id, own]) => [id, own.status, own.tasks, own.sources, own.own, own.zone, own.ownFailed, deviceOf(id)?.online])
      .concat(devices().map(device => [device.id, device.plans, device.takes])));
    if (now === known) return;
    known = now;
    listeners.forEach(listener => listener());
  }

  function listOf(device) {
    const own = lists.get(device.id) || { status: "loading", at: 0, name: device.name, sources: [], tasks: [], own: [], ownAt: 0, zone: "" };
    lists.set(device.id, own);
    own.name = device.name;
    return own;
  }

  // Any page of the account may read what was made here, like the chats of the same computer.
  function readOwnOf(device, force) {
    const own = listOf(device);
    if (own.askingOwn) return own.askingOwn;
    // By what this page read itself: a list from the browser's storage is old however recent.
    if (!force && Date.now() - (own.readAt || 0) < OWN_FRESH_MS) return undefined;
    const account = uid;
    const changes = own.changes || 0;
    own.askingOwn = (async () => {
      let raw = null;
      try { raw = await App.connect.ask(device.id, "GET", "/planned"); } catch (_) { /* says so below */ }
      if (account !== uid) return;
      own.askingOwn = null;
      own.ownFailed = !Array.isArray(raw?.tasks);
      // A click that was answered meanwhile knows more than this list.
      if (own.ownFailed || changes !== (own.changes || 0)) return false;
      own.readAt = Date.now();
      Object.assign(own, { ownAt: own.readAt, zone: text(raw.zone, 80), own: list(raw.tasks).map(readOwn).filter(Boolean) });
      keep();
      return true;
    })();
    return own.askingOwn;
  }

  // Reading a report only needs its own computer, never the schedules of other apps.
  async function loadOwn(id, { force = false } = {}) {
    restore();
    const device = deviceOf(id);
    if (!uid || !App.connect.allowed().length || !device?.online || !device.plans || uid !== App.connect.user()) return false;
    const fresh = await readOwnOf(device, force);
    changed();
    return force ? fresh === true : fresh !== false;
  }

  // The list kept across visits is for display only. An old chat can still have
  // a report even after the task has moved to a different folder and chat.
  function forRun({ device, chat }, id) {
    const computer = deviceOf(device);
    const own = lists.get(device);
    if (uid !== App.connect.user() || !computer?.online || !computer.plans || !own?.readAt || own.ownFailed) return null;
    const matches = own.own.filter(task => task.id === id);
    const [task] = matches;
    return matches.length === 1 && task.chat === chat && allowed(task.plan) && !task.over && !task.off
      && App.planTasks.repeats(task.when) ? { ...task, device } : null;
  }

  // What the program answered to a click (plan-tasks.js).
  function put(id, raw) {
    const task = readOwn(raw);
    const device = deviceOf(id);
    if (!task || !device) return;
    const own = listOf(device);
    own.changes = (own.changes || 0) + 1;
    own.own = own.own.some(one => one.id === task.id) ? own.own.map(one => (one.id === task.id ? task : one)) : [...own.own, task];
    own.ownAt ||= 1;
    keep();
    changed();
  }

  function drop(id, task) {
    const own = lists.get(id);
    if (!own) return;
    own.changes = (own.changes || 0) + 1;
    own.own = own.own.filter(one => one.id !== task);
    keep();
    changed();
  }

  // A chat that was deleted takes what it said along.
  function forget(id, chat) {
    const own = lists.get(id);
    if (!own?.own.some(task => task.chat === chat)) return;
    own.changes = (own.changes || 0) + 1;
    own.own = own.own.map(task => (task.chat === chat ? { ...task, chat: "", unread: false, runs: task.runs.map(run => ({ ...run, text: "" })) } : task));
    keep();
    changed();
  }

  // How a task stands now, after its computer said no to a click.
  function again(id) {
    const device = deviceOf(id);
    if (device?.plans) readOwnOf(device, true)?.then(changed);
  }

  async function read(device, force) {
    const own = listOf(device);
    if (own.asking) return own.asking;
    if (!force && own.status === "ready" && Date.now() - own.at < FRESH_MS) return undefined;
    const account = uid;
    own.asking = (async () => {
      let status = "failed";
      try {
        await App.connectAccess?.refresh(device.id);
        if (App.connectAccess?.of(device.id)?.key.state !== "allowed") status = "closed";
        else {
          const raw = await App.connect.ask(device.id, "POST", "/schedules", {}, { sign: true });
          if (account !== uid) return;
          Object.assign(own, { at: Date.now(), tasks: list(raw?.tasks).slice(0, MOST).map(readTask).filter(foreign),
            sources: list(raw?.sources).map(source => ({ id: text(source.id, 40), state: text(source.state, 20) })) });
          status = "ready";
        }
      } catch (error) {
        if (["device_unknown", "proof_required"].includes(error?.code)) status = "closed";
      }
      if (account !== uid) return;
      own.asking = null;
      // Whoever may no longer read them keeps none either.
      if (status === "closed") Object.assign(own, { at: 0, tasks: [], sources: [] });
      own.status = status;
      keep();
    })();
    return own.asking;
  }

  // Resolves once every computer that can be asked has answered.
  async function load({ force = false } = {}) {
    restore();
    if (!App.connect) return;
    if (!unsubscribe) unsubscribe = App.connect.subscribe(follow);
    early = !App.connect.allowed().length;
    if (early) return;
    if (App.connect.status() !== "ready") await App.connect.load();
    settle();
    await Promise.all(devices().filter(device => device.online).flatMap(device => [device.schedules && read(device, force), device.plans && readOwnOf(device, force)]));
    changed();
  }

  function follow() {
    if (early && App.connect.allowed().length) {
      load().catch(() => {});
      return;
    }
    settle();
    changed();
    // Something was to begin or runs: the computer says more now than it did.
    const due = devices().filter(device => device.online && device.plans && lists.get(device.id)?.own.some(task => task.runs[0]?.state === "running" || Date.parse(task.next) <= Date.now()));
    if (due.length) Promise.all(due.map(device => readOwnOf(device, false))).then(changed);
  }

  // The same, for a page that waits before it draws, but not for long.
  const soon = () => Promise.race([load().catch(() => {}), new Promise(resolve => { setTimeout(resolve, WAIT_MS); })]);

  // A computer that was disconnected takes its tasks along; one that was just approved is asked.
  function settle() {
    if (App.connect.status() !== "ready") return;
    let gone = false;
    for (const id of [...lists.keys()]) if (!deviceOf(id)) { lists.delete(id); gone = true; }
    for (const [id, own] of lists) {
      if (own.status === "closed" && deviceOf(id)?.online && App.connectAccess?.of(id)?.key.state === "allowed") read(deviceOf(id), true).then(changed);
    }
    if (gone) keep();
  }

  // --- What the page draws ------------------------------------------------------------

  function items() {
    restore();
    return twins([...lists].flatMap(([device, own]) => [...own.own, ...own.tasks].map(task => ({ ...task, plan: task.plan || SOURCES[task.source].plan })).filter(({ plan }) => allowed(plan)).map(task => ({
      ...task, key: `plan:${device}:${task.id}`, device, computer: deviceOf(device)?.name || own.name || t("Computer"), zone: own.zone,
      // Its computer is away: what stands here is from then.
      away: task.where !== "cloud" && App.connect?.status?.() === "ready" && !deviceOf(device)?.online,
      // Its computer can do more with it than tell of it: open a run, hand the task over.
      takes: Boolean(deviceOf(device)?.takes && deviceOf(device).online),
    }))));
  }

  // The same task at work here and in another app: taken over from there, or in
  // the same words. `twin` is the other one of each, `taken` says of one in
  // another app that it was taken over, at work or not.
  function twins(all) {
    const works = item => item.enabled && !item.over;
    const words = item => (item.cut ? "" : item.prompt.replace(/\s+/g, " ").trim());
    const ours = all.filter(item => item.source === "consens");
    const others = all.filter(foreign);
    // Two computers can have a task of the same name, and one may be taken over to the other.
    const from = (own, item) => own.taken === item.id && (own.device === item.device || !others.some(({ id, device }) => id === item.id && device === own.device));
    for (const item of others) {
      const made = ours.filter(own => from(own, item));
      item.taken = made.length > 0;
      const own = works(item) && (made.find(works) || (words(item) && ours.find(one => works(one) && words(one) === words(item))));
      if (!own) continue;
      item.twin = own.key;
      own.twin ||= item.key;
    }
    return all;
  }

  // That it runs twice, with where it can be paused: consens cannot do that there.
  function twiceText(item) {
    const other = item.source === "consens" ? items().find(({ key }) => key === item.twin) : item;
    if (!item.twin || !other) return "";
    return other.where === "cloud" ? t("This task runs twice, in consens and in Claude’s cloud. Pause it there.")
      : other.plan === "chatgpt" ? t("This task runs twice, in consens and in the ChatGPT app. Pause it there.") : t("This task runs twice, in consens and in the Claude app. Pause it there.");
  }

  // A task of another app that consens does by now: its own row stands for both.
  const moved = item => foreign(item) && Boolean(item.twin || (item.taken && !item.enabled));

  const running = item => item.runs[0]?.state === "running" && !item.away;
  // What the user has seen of a task: its last run, or that it was turned off.
  const newest = item => (item.off ? `off:${item.off}:${item.runs[0]?.at || ""}` : item.runs[0]?.at || "");
  const attention = item => {
    const [last] = item.runs;
    // A question in a chat waits until it is answered, looked at or not.
    if (last?.state === "needs" && item.source === "consens") return "needs";
    // So does a helper whose account nobody confirmed.
    if (item.helper && !item.off) return "needs";
    if (seen[item.key] === newest(item)) return "";
    if (item.off || last?.state === "missed" || last?.code === "model_unavailable") return "unrun";
    if (["needs", "failed"].includes(last?.state)) return last.state;
    return item.unread && last?.state === "done" ? "ran" : "";
  };
  function look(item) {
    if (!newest(item) || seen[item.key] === newest(item)) return;
    seen[item.key] = newest(item);
    keep();
  }

  // Why a run that is over cannot be read as a chat here, where others can.
  function closedText(item) {
    if (!item.takes || !item.runs.some(run => run.state !== "running" && !run.id)) return "";
    if (item.source === "claude_cowork") return t("What Cowork did can only be read in the Claude app.");
    if (item.source !== "claude_app") return "";
    return item.runs.some(run => run.id) ? t("Runs without an arrow can’t be opened: Claude Code no longer has their conversation.") : t("These runs can’t be opened: Claude Code no longer has their conversation.");
  }

  const placeOf = item => (item.where === "cloud" ? t("Claude’s cloud") : t(SOURCES[item.source].place));

  // --- In words ------------------------------------------------------------------------

  // Monday 2026-11-02 + index, as in watch-composer.js.
  const dayName = (day, style) => App.format.weekday(new Date(2026, 10, 1 + day), { style });
  const joined = words => {
    try { return new Intl.ListFormat(App.format.LOCALE, { type: "conjunction" }).format(words); } catch (_) { return words.join(", "); }
  };

  function rhythmText(item) {
    if (item.source === "consens" && App.planTasks) return App.planTasks.scheduleText(App.planTasks.scheduleOf(item.when), item.zone);
    const { rhythm: { every, n, times, days, dates } } = item;
    const ctx = "watch schedule";
    const time = joined(times);
    const at = Boolean(time);
    if (every === "once") return at ? t("Once, {when}", { when: App.format.dateTime(times[0], { weekday: true }) }) : t("Once");
    if (every === "event") return t("On an event");
    if (every === "minute" || every === "hour") {
      const often = every === "minute" ? t(n === 1 ? "Every minute" : "Every {n} minutes", { n }) : t(n === 1 ? "Every hour" : "Every {n} hours", { n });
      return days.length ? t("{days}, {often}", { days: daysText(days), often }, ctx) : often;
    }
    if (every === "day") {
      if (n > 1) return at ? t("Every {n} days at {time}", { n, time }) : t("Every {n} days", { n });
      return at ? t("Daily at {time}", { time }, ctx) : t("Daily", null, ctx);
    }
    if (every === "week") {
      if (n > 1) {
        return days.length && at ? t("Every {n} weeks, {days} at {time}", { n, days: daysText(days), time }) : t("Every {n} weeks", { n });
      }
      if (days.length === 1) {
        const weekday = dayName(days[0], "long");
        return at ? t("Weekly on {weekday} at {time}", { weekday, time }, ctx) : t("Weekly on {weekday}", { weekday }, ctx);
      }
      if (!days.length) return at ? t("Weekly at {time}", { time }, ctx) : t("Weekly", null, ctx);
      return at ? t("{days} at {time}", { days: daysText(days), time }, ctx) : daysText(days);
    }
    if (every === "month" && n === 1) {
      if (dates.length === 1) return at ? t("Monthly on day {date} at {time}", { date: dates[0], time }) : t("Monthly on day {date}", { date: dates[0] });
      if (dates.length) return at ? t("Monthly on days {dates} at {time}", { dates: joined(dates.map(String)), time }) : t("Monthly on days {dates}", { dates: joined(dates.map(String)) });
      return at ? t("Monthly at {time}", { time }, ctx) : t("Monthly", null, ctx);
    }
    return every === "month" ? t("Every {n} months", { n }) : t("On its own schedule");
  }

  function daysText(days) {
    const all = days.join("");
    if (all === "12345") return t("Weekdays");
    if (all === "67") return t("Weekends");
    return days.map(day => dayName(day, "short").replace(/\.$/, "")).join(", ");
  }

  // What came of a run made here.
  const ownRun = (item, run) => run.quiet ? { words: t("Nothing new."), own: false } : (run.state === "done" && run.text ? { words: run.text, own: true } : { words: run.state === "done" ? t("It ran.") : App.planTasks.runText(run, item), own: false });

  // What came of its check. Without a word the reviewer had nothing to object to.
  const checkText = run => (run.objections ? t(run.objections === 1 ? "The reviewer has 1 note." : "The reviewer has {count} notes.", { count: run.objections })
    : run.unchecked ? t("The reviewer couldn’t check it.") : "");

  // {words, own}: `own` are the model's, which stay as written.
  function line(item) {
    const [last] = item.runs;
    if (running(item)) return { words: t("Running now."), own: false };
    if (item.source === "consens") {
      const problem = App.planTasks.problemText(item);
      return problem ? { words: problem, own: false } : last ? ownRun(item, last) : { words: t("It has not run yet."), own: false };
    }
    if (last?.text || last?.needs) return { words: last.text || last.needs, own: true };
    if (last?.state === "failed" || last?.state === "stopped") return { words: t("The last run did not finish."), own: false };
    if (item.about) return { words: item.about, own: true };
    if (item.last) return { words: t("Last run {when}", { when: App.format.relative(item.last) }), own: false };
    return { words: t("It has not run yet."), own: false };
  }

  // "claude-opus-5-6" as people say it. A name with another build stays as it is.
  function modelText(model) {
    const [, name, version] = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)$/.exec(model) || [];
    if (name) return ["Claude", name[0].toUpperCase() + name.slice(1), version.replace("-", ".")].join(" ");
    const [, gpt, rest] = /^gpt-([\d.]+)(?:-([a-z]+))?$/.exec(model) || [];
    return gpt ? [`GPT-${gpt}`, rest && rest[0].toUpperCase() + rest.slice(1)].filter(Boolean).join(" ") : model;
  }

  // Where it runs and where it is changed: whole sentences, for the panel.
  function about(item) {
    if (item.source === "consens") {
      return item.away ? t("{computer} isn’t reachable. You can change the task once it is on.", { computer: item.computer })
        : t("It runs with your {plan} plan while {computer} is on. What it does counts towards that plan.", { computer: item.computer, plan: App.connect.PROVIDERS[item.plan].name });
    }
    if (item.where === "cloud") return t("It runs in Claude’s cloud, also while your computer is off. You change it at Claude.");
    if (item.where === "elsewhere") return t("It runs on another computer. You change it in the Claude app.");
    return item.plan === "chatgpt" ? t("It runs while the ChatGPT app is open and {computer} is awake. You change it in the app.", { computer: item.computer })
      : t("It runs while the Claude app is open and {computer} is awake. You change it in the app.", { computer: item.computer });
  }

  const hidden = () => {
    try { return [].concat(JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]")); } catch (_) { return []; }
  };
  function hide() {
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...new Set([...hidden(), uid])])); } catch (_) { /* the note comes back */ }
    listeners.forEach(listener => listener());
  }

  // Nobody but chatgpt.com can read what was planned there, but the user's own computer can do the same task.
  function chatgptNote() {
    const link = { label: t("Open chatgpt.com"), href: CHATGPT_PAGE };
    if (!App.planTasks?.targets().some(({ plan, off }) => plan === "chatgpt" && !off)) return { key: "chatgpt", words: t("What you scheduled on chatgpt.com can only be seen there."), link };
    return { key: "chatgpt", words: t("Tasks from chatgpt.com can’t be shown here. Create them in consens and you’ll see their results here too."),
      action: { label: t("New task with ChatGPT"), run: (trigger, onStarted) => App.watchSheet.open({ plan: "chatgpt", trigger, source: "watch_page", onStarted }) }, link, dismiss: { label: t("Hide"), run: hide } };
  }

  // What the page says under its list: {key, words, action: {label, run}} for
  // what is to do, {key, words, link: {label, href}} for what is elsewhere,
  // `dismiss` where the user can put it away.
  function notes() {
    if (!App.connect?.allowed?.().length || App.connect.status() !== "ready") return [];
    const all = devices();
    if (!all.length) {
      return [{ key: "connect", words: t("What Claude and ChatGPT do on a schedule can stand here too."),
        action: { label: t("Connect your computer"), run: opener => App.connectSetup?.open({ opener }) } }];
    }
    const said = [];
    for (const device of all) {
      const own = lists.get(device.id);
      const vars = { computer: device.name };
      if (!device.online) {
        if (own?.own.length || own?.tasks.some(task => task.where !== "cloud")) said.push({ key: `away:${device.id}`, words: t("{computer} isn’t reachable. You see its tasks as they were {when}", { ...vars, when: App.format.relative(Math.max(own.at, own.ownAt)) }) });
      } else if (!device.schedules) said.push({ key: `old:${device.id}`, words: t("The tasks of {computer} appear once the consens program there has updated itself.", vars) });
      else if (own?.status === "closed") {
        said.push({ key: `closed:${device.id}`, words: t("Allow this device on {computer} to see what Claude and ChatGPT do there on a schedule.", vars),
          action: { label: t("Allow"), run: async () => { if (await App.connectAccess?.ready(device.id)) load({ force: true }); } } });
      } else if (own?.status === "failed" || own?.ownFailed || own?.sources.some(source => source.state === "failed")) {
        said.push({ key: `failed:${device.id}`, words: t("Not all tasks of {computer} could be read.", vars), action: { label: t("Try again"), run: () => load({ force: true }) } });
      }
    }
    const twice = items().filter(item => item.twin && foreign(item));
    if (twice.length) {
      said.push({ key: "twice", words: twice.length > 1 ? t("{count} tasks run twice, in consens and in the app they come from. Pause them there.", { count: twice.length })
        : t("“{name}” runs twice, in consens and in the app it comes from. Pause it there.", { name: twice[0].name }) });
    }
    if (allowed("chatgpt") && !hidden().includes(uid) && all.some(device => ["ready", "limited"].includes(device.providers.chatgpt?.state))) said.push(chatgptNote());
    return said;
  }

  App.planSchedules = Object.freeze({ load, loadOwn, forRun, soon, items, notes, running, attention, look, line, ownRun, checkText, about, twiceText, moved, closedText, placeOf, rhythmText, modelText, put, drop, forget, again,
    // The time zone a computer's clock goes by, once it said so.
    zoneOf: device => lists.get(device)?.zone || "",
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    reset() { uid = ""; lists.clear(); seen = {}; known = ""; } });
})();
