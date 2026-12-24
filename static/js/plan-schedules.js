// App.planSchedules: what Claude and ChatGPT do on a schedule, read from the
// user's computers (docs/connect.md, "Geplante Aufgaben lesen"), in the words
// of the page Scheduled (watch-dashboard.js draws them beside the Watches).
// It only shows them: they are changed in the app they were made in.
//
// This browser keeps the last list per account, without the prompts, so the
// page stands at once and still says something while a computer is away.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // connect-chats.js deletes it with everything else of the computers.
  const KEY = "consensio.planSchedules.v1";
  const FRESH_MS = 45000;
  const WAIT_MS = 1500;
  const MOST = 60;
  const STATES = new Set(["running", "done", "needs", "failed", "stopped"]);
  const EVERY = new Set(["minute", "hour", "day", "week", "month", "once", "event", "other"]);
  // Which of the sources of schedules.mjs is whose, and what it is called.
  const SOURCES = {
    claude_app: { plan: "claude", place: "Claude app" }, claude_cowork: { plan: "claude", place: "Claude app (Cowork)" },
    claude_cloud: { plan: "claude", place: "Claude’s cloud" }, chatgpt_app: { plan: "chatgpt", place: "ChatGPT app" },
  };
  const CHATGPT_PAGE = "https://chatgpt.com/";
  const t = (text, params, context) => App.t(text, params, context);

  // device id -> {at, tasks, sources, status: "kept"|"loading"|"ready"|"failed"|"closed"}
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
  const allowed = plan => Boolean(App.connect?.allowed?.().includes(plan));

  // Believed as little as anything else from a computer: named fields, short, drawn as text.
  function readTask(raw) {
    if (!SOURCES[raw?.source] || !text(raw.id, 40) || !text(raw.name)) return null;
    const rhythm = raw.rhythm && typeof raw.rhythm === "object" ? raw.rhythm : {};
    const numbers = (value, most) => (Array.isArray(value) ? value.filter(one => Number.isInteger(one) && one >= 1 && one <= most) : []);
    const link = value => (/^https:\/\/claude\.ai\//.test(value) ? text(value) : "");
    return {
      id: text(raw.id, 40), source: raw.source, name: text(raw.name, 120), about: text(raw.about), prompt: text(raw.prompt, 8000),
      rhythm: { every: EVERY.has(rhythm.every) ? rhythm.every : "other", n: Number.isInteger(rhythm.n) && rhythm.n > 0 ? rhythm.n : 1,
        times: (Array.isArray(rhythm.times) ? rhythm.times : []).map(time => text(time, 30)).filter(Boolean).slice(0, 4), days: numbers(rhythm.days, 7), dates: numbers(rhythm.dates, 31) },
      enabled: raw.enabled === true, next: moment(raw.next), last: moment(raw.last), over: raw.over === true, folder: text(raw.folder, 120), model: text(raw.model, 80),
      url: link(raw.url), where: ["computer", "cloud", "elsewhere"].includes(raw.where) ? raw.where : "computer",
      runs: list(raw.runs).filter(run => moment(run.at)).slice(0, 10).map(run => ({ at: run.at, due: moment(run.due), state: STATES.has(run.state) ? run.state : "",
        text: text(run.text), needs: text(run.needs), url: link(run.url) })),
    };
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
      lists.set(id, { status: "kept", at: Number(own?.at) || 0, name: text(own?.name), sources: list(own?.sources), tasks: list(own?.tasks).map(readTask).filter(Boolean) });
    }
  }

  function keep() {
    if (!uid) return;
    const saved = {};
    for (const [id, own] of lists) if (own.at) saved[id] = { at: own.at, name: own.name, sources: own.sources, tasks: own.tasks.map(({ prompt: _, ...task }) => task) };
    try {
      if (Object.keys(saved).length) localStorage.setItem(KEY, JSON.stringify({ uid, devices: saved, seen }));
      else localStorage.removeItem(KEY);
    } catch (_) { /* no storage, or full */ }
  }

  // --- Asking the computers --------------------------------------------------------

  function changed() {
    const now = JSON.stringify([...lists].map(([id, own]) => [id, own.status, own.tasks, own.sources, deviceOf(id)?.online]));
    if (now === known) return;
    known = now;
    listeners.forEach(listener => listener());
  }

  async function read(device, force) {
    const own = lists.get(device.id) || { status: "loading", at: 0, name: device.name, sources: [], tasks: [] };
    lists.set(device.id, own);
    own.name = device.name;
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
          Object.assign(own, { at: Date.now(), tasks: list(raw?.tasks).slice(0, MOST).map(readTask).filter(Boolean),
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
    await Promise.all(devices().filter(device => device.online && device.schedules).map(device => read(device, force)));
    changed();
  }

  function follow() {
    if (early && App.connect.allowed().length) {
      load().catch(() => {});
      return;
    }
    settle();
    changed();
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
    return [...lists].flatMap(([device, own]) => own.tasks.filter(task => allowed(SOURCES[task.source].plan)).map(task => ({
      ...task, key: `plan:${device}:${task.id}`, device, plan: SOURCES[task.source].plan, computer: deviceOf(device)?.name || own.name || t("Computer"),
      // Its computer is away: what stands here is from then.
      away: task.where !== "cloud" && App.connect?.status?.() === "ready" && !deviceOf(device)?.online, asOf: own.at,
    })));
  }

  const running = item => item.runs[0]?.state === "running" && !item.away;
  const attention = item => {
    const [last] = item.runs;
    return ["needs", "failed"].includes(last?.state) && seen[item.key] !== last.at ? last.state : "";
  };
  function look(item) {
    if (!item.runs[0] || seen[item.key] === item.runs[0].at) return;
    seen[item.key] = item.runs[0].at;
    keep();
  }

  const placeOf = item => (item.where === "cloud" ? t("Claude’s cloud") : t(SOURCES[item.source].place));

  // --- In words ------------------------------------------------------------------------

  // Monday 2026-11-02 + index, as in watch-composer.js.
  const dayName = (day, style) => App.format.weekday(new Date(2026, 10, 1 + day), { style });
  const joined = words => {
    try { return new Intl.ListFormat(App.format.LOCALE, { type: "conjunction" }).format(words); } catch (_) { return words.join(", "); }
  };

  function rhythmText({ rhythm: { every, n, times, days, dates } }) {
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

  // {words, own}: `own` are the model's, which stay as written.
  function line(item) {
    const [last] = item.runs;
    if (running(item)) return { words: t("Running now."), own: false };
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
    if (item.where === "cloud") return t("It runs in Claude’s cloud, also while your computer is off. You change it at Claude.");
    if (item.where === "elsewhere") return t("It runs on another computer. You change it in the Claude app.");
    return item.plan === "chatgpt" ? t("It runs while the ChatGPT app is open and {computer} is awake. You change it in the app.", { computer: item.computer })
      : t("It runs while the Claude app is open and {computer} is awake. You change it in the app.", { computer: item.computer });
  }

  // What the page says under its list: {key, words, action: {label, run}} for
  // what is to do, {key, words, link: {label, href}} for what is elsewhere.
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
        if (own?.tasks.some(task => task.where !== "cloud")) said.push({ key: `away:${device.id}`, words: t("{computer} isn’t reachable. You see its tasks as they were {when}", { ...vars, when: App.format.relative(own.at) }) });
      } else if (!device.schedules) said.push({ key: `old:${device.id}`, words: t("The tasks of {computer} appear once the consens program there has updated itself.", vars) });
      else if (own?.status === "closed") {
        said.push({ key: `closed:${device.id}`, words: t("Allow this browser on {computer} to see what Claude and ChatGPT do there on a schedule.", vars),
          action: { label: t("Allow"), run: async () => { if (await App.connectAccess?.ready(device.id)) load({ force: true }); } } });
      } else if (own?.status === "failed" || own?.sources.some(source => source.state === "failed")) {
        said.push({ key: `failed:${device.id}`, words: t("Not all tasks of {computer} could be read.", vars), action: { label: t("Try again"), run: () => load({ force: true }) } });
      }
    }
    if (allowed("chatgpt") && all.some(device => ["ready", "limited"].includes(device.providers.chatgpt?.state))) {
      said.push({ key: "chatgpt", words: t("Tasks you made on chatgpt.com can only be seen there, under Scheduled."), link: { label: t("Tasks on chatgpt.com"), href: CHATGPT_PAGE } });
    }
    return said;
  }

  App.planSchedules = Object.freeze({ load, soon, items, notes, running, attention, look, line, about, placeOf, rhythmText, modelText,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    reset() { uid = ""; lists.clear(); seen = {}; known = ""; } });
})();
