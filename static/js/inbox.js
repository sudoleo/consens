// =====================================================================
// inbox.js
// App.inbox: two groups above the list by date. The page All chats
// (chats-page.js) also has what is settled.
//
//   For you    a question, a failure, a due reminder or an unread answer
//   Running    what works or waits for room
//
// chat-list.js draws the list and asks here which rows belong where (`sort`);
// how a chat stands is said on its row by chat-about.js (`standing`).
// Nothing about a chat changes for it.
//
// What a chat has to say comes from three places: a run of this page
// (App.runRegistry), a run or an answer elsewhere (App.connectTasks), and the
// unread answers the server keeps per chat (`news`, app/services/chat_inbox.py).
// The server knows nothing of a Compare run that ended unseen: that one this
// browser remembers itself.
//
// A read chat keeps its place until another one is opened. Background changes
// wait for the pointer to leave or typing to stop; filing a chat takes effect now.
//
// The server says who has the inbox (/user_status, setAccess). This browser
// remembers it, so that the first frame is right (app-bootstrap.js).
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.inbox.v1";
  const MOST_KEPT = 60;
  const MOST_EARLIER = 100;
  // As account-line.js: whoever touched the page this lately sits in front of it.
  const PRESENT_MS = 60000;
  const LOOK_MS = 500;
  const AGAIN_MS = 30000;
  const WORKS = new Set(["running", "queued", "later"]);
  const NEEDS = new Set(["asking", "failed", "done"]);
  const EXECUTING = new Set(["starting", "running"]);
  const GROUPS = Object.freeze([
    { key: "you", label: "For you" }, { key: "running", label: "Working" },
  ]);
  const EARLIER = Object.freeze({ key: "earlier", label: "Earlier chats" });

  // {uid, news: {chat: {state, at, spent?, snoozeVersion?}}, shown?: how often settling has named its place}
  let kept = read();
  let on = Boolean(kept);
  kept ||= { uid: "", news: {} };

  function read() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(KEY) || "null");
      if (!saved || typeof saved !== "object") return null;
      return { uid: String(saved.uid || ""), news: { ...saved.news }, shown: Number(saved.shown) || 0 };
    } catch (_) {
      return null;
    }
  }
  function save() {
    const old = Object.entries(kept.news).sort((a, b) => b[1].at - a[1].at).slice(MOST_KEPT);
    for (const [id] of old) delete kept.news[id];
    try { window.localStorage.setItem(KEY, JSON.stringify(kept)); } catch (_) { /* this page keeps it */ }
  }

  const dayStart = () => new Date(Date.now()).setHours(0, 0, 0, 0);
  const toTime = value => App.chatList?.toTime?.(value) ?? null;
  const metaOf = id => (window.bookmarksData || []).find(item => item?.id === id) || null;
  const sync = () => App.chatList?.sync?.();

  // --- Who has it ---------------------------------------------------------------

  function setAccess(uid, allowed) {
    if (!allowed) { reset(); return; }
    document.documentElement.classList.add("is-inbox");
    if (on && kept.uid === uid) return;
    kept = { uid, news: {} };
    on = true;
    save();
    sync();
  }

  function reset() {
    const was = on;
    on = false;
    kept = { uid: "", news: {} };
    placed.clear();
    states.clear();
    settled.clear();
    earlierRows.clear();
    working.clear();
    asked.clear();
    archives = null;
    facing = "";
    clearTimeout(wake);
    document.documentElement.classList.remove("is-inbox");
    try { window.localStorage.removeItem(KEY); } catch (_) { /* no storage */ }
    if (!was) return;
    sync();
  }

  // --- How a chat stands ----------------------------------------------------------

  const runOf = id => (App.runRegistry?.list?.() || []).findLast?.(run => run.bookmark?.id === id
    && EXECUTING.has(run.status) && run.config?.temporary !== true) || null;
  const oneLine = value => String(value || "").replace(/\s+/g, " ").trim();
  const questionOf = hold => oneLine(hold?.request || hold?.reason);

  // {state, at, ...}: state is "" for a chat that has nothing to say.
  function stateOf(id, meta) {
    const own = aloneOf(id, meta);
    return meta?.coordinates && App.connectTasks?.whole ? App.connectTasks.whole(id, own) : own;
  }
  function aloneOf(id, meta) {
    const run = runOf(id), task = App.connectTasks?.get?.(id);
    if (task) return { state: task.state, task, at: task.ended || task.since || 0, since: task.since, later: task.later,
      asks: questionOf(run?.metadata?.hold) || oneLine(task.asks) };
    if (run) {
      const hold = run.metadata?.hold;
      return { state: hold ? "asking" : "running", at: run.startedAt || 0, since: run.startedAt, asks: questionOf(hold) };
    }
    if (meta?.news) {
      // The server has it from here on, for every device.
      if (kept.news[id]) { delete kept.news[id]; save(); }
      return { state: meta.news, at: toTime(meta.timestamp) || 0, gist: meta.gist, spent: meta.news_spent === true };
    }
    const own = kept.news[id];
    if (!own) return { state: "", at: 0 };
    // Only a failure observed under this reminder can wake it. A different
    // device may have moved it since, even if the deadline looks the same.
    const wakes = own.snoozeVersion > 0 && own.snoozeVersion === meta?.snooze_version;
    return { state: own.state, at: own.at, spent: own.spent === true, wakes };
  }

  const front = () => App.connectTasks?.front?.() || "";
  let touched = Date.now();
  // Somebody has this chat in front of them now.
  const reads = id => document.visibilityState !== "hidden" && document.hasFocus() && Date.now() - touched < PRESENT_MS
    && !App.runRegistry?.opening?.() && front() === id;

  // --- Which rows belong where --------------------------------------------------------

  // chat -> {group, state, urgent, at}: where it stands since when. What is read or
  // clicked keeps the place it had.
  const placed = new Map();
  let states = new Map();

  let wake = 0;
  function groupOf(id, { state }, here) {
    if (state === "snoozed") return "";
    if (state === "reminder") return "you";
    if (WORKS.has(state)) return "running";
    const was = placed.get(id)?.group;
    // Done while it is being read: it never was news.
    if (NEEDS.has(state)) return state !== "asking" && was !== "you" && reads(id) ? "" : "you";
    return id === here && was === "you" ? "you" : "";
  }

  // `still`: nothing may change its place now. `part(row)`: its chat has no place of its own (chat-list.js); how it
  // stands is known all the same. `inside(row)`: the same of a chat whose project has the place, but what it has to say
  // is news.
  const parts = new Set();
  function sort(rows, metas, { still, part = () => false, inside = () => false }) {
    const here = front();
    states = new Map();
    let next = Infinity;
    const now = Date.now();
    const moved = [], groups = new Map(GROUPS.map(group => [group.key, []]));
    const known = new Set();
    let held = false;
    parts.clear();
    for (const row of rows) {
      const id = row.dataset.id, meta = metas.get(id), before = placed.get(id);
      let own = stateOf(id, meta);
      if (part(row)) { states.set(id, own); parts.add(id); continue; }
      const until = meta?.snooze_until;
      if (until && ["asking", "failed"].includes(own.state) && own.wakes !== false) {
        App.chatSnooze?.dismiss(meta);
      } else if (until > now) {
        next = Math.min(next, until);
        own = { state: "snoozed", at: until };
      } else if (until) own = own.state ? { ...own, reminder: true } : { state: "reminder", at: until };
      states.set(id, own);
      if (inside(row)) continue;
      known.add(id);
      let group = groupOf(id, own, here);
      if (before && before.group !== group) {
        if (still && own.state !== "snoozed" && before.state !== "snoozed") { held = true; group = before.group; }
        else moved.push(row);
      }
      const same = before?.group === group;
      const other = same && Boolean(own.state) && (before.state !== own.state || before.at !== own.at);
      if (other && still && own.state !== "snoozed") held = true;
      else if (!same || other || (before?.state === "snoozed" && !own.state)) {
        const seen = Math.max(Number(row.dataset.listTime) || 0, toTime(meta?.seen_at) || 0);
        placed.set(id, { group, state: own.state, urgent: ["asking", "failed"].includes(own.state), at: (own.state && own.at) || seen });
      }
      groups.get(group)?.push(row);
    }
    clearTimeout(wake);
    wake = Number.isFinite(next) ? setTimeout(sync, Math.min(2147483647, Math.max(1, next - now))) : 0;
    const snoozed = row => states.get(row.dataset.id)?.state === "snoozed";
    for (const id of placed.keys()) if (!known.has(id)) placed.delete(id);
    const place = row => placed.get(row.dataset.id);
    // In its group: whether it stands with the first ones, and since when.
    const placeOf = row => ({ first: rank[place(row).group](row) === 0, at: place(row).at });
    const rank = { you: row => (place(row).urgent ? 0 : 1), running: row => (states.get(row.dataset.id).state === "running" ? 0 : 1) };
    for (const [key, list] of groups) list.sort((a, b) => rank[key](a) - rank[key](b) || place(b).at - place(a).at);
    watch();
    return { groups, moved, held, snoozed, placeOf, of: row => place(row)?.group || "" };
  }

  // What stands on a row (chat-about.js). `alone`: of a project chat without its tasks, which stand below it.
  const standing = (id, alone = false) => (alone && states.get(id)?.alone) || states.get(id) || null;

  // The hour today, else the day it was.
  function when(time) {
    if (!time) return "";
    if (time >= dayStart()) return App.format.time(time);
    const week = new Date(Date.now());
    week.setDate(week.getDate() - 6);
    return time >= week.setHours(0, 0, 0, 0) ? App.format.weekday(time, { style: "short" }) : App.format.date(time);
  }

  let told = "";
  // The page All chats, drawn anew after the list was.
  const listeners = new Set();
  function watch() {
    const say = news().map(({ id, state }) => `${id} ${state}`).join("\n");
    if (say !== told) { told = say; queueMicrotask(() => App.connectTasks?.tell?.()); }
    listeners.forEach(listener => listener());
    look();
  }

  // What waits for the person, for the dot at the closed list and the command
  // that goes to it.
  function news() {
    if (!on) return [];
    return [...states].filter(([id, { state }]) => NEEDS.has(state) && !parts.has(id)).map(([id, { state, at }]) => ({ id, state, ended: at, since: at }));
  }

  // --- Read -------------------------------------------------------------------------------

  // chat -> {turn, at}: what the server was asked last, so that a refusal is not asked again and again.
  const asked = new Map();

  function shownTurn(id) {
    const run = App.runRegistry?.visible?.(), saved = App.runRegistry?.getSelectedConversationIdentity?.();
    if (run?.bookmark?.id === id) {
      if (EXECUTING.has(run.status)) return null;
      const turn = run.consensus?.completedTurn;
      if (turn?.turn_id || turn?.id) return turn.turn_id || turn.id;
    }
    return (saved?.bookmarkId === id && saved.turnId) || "";
  }

  let looked = 0;
  function look() {
    looked = Date.now();
    const id = on ? front() : "";
    if (!id) return;
    const meta = metaOf(id);
    const due = meta?.snooze_until && meta.snooze_until <= Date.now();
    if ((!due && !kept.news[id] && !meta?.news) || !reads(id)) return;
    const turn = shownTurn(id);
    if (turn === null) return;
    if (due) App.chatSnooze?.dismiss(meta);
    if (kept.news[id]) {
      delete kept.news[id];
      save();
      queueMicrotask(sync);
    }
    // Another page may have asked on, and this one still shows the answer
    // before. A turn that failed is not among those an answer is shown of.
    if (!meta?.news || (meta.news === "done" && turn !== meta.news_turn)) return;
    const last = asked.get(id);
    if (last?.turn === meta.news_turn && Date.now() - last.at < AGAIN_MS) return;
    asked.set(id, { turn: meta.news_turn, at: Date.now() });
    saySeen(id, meta.news_turn);
  }

  async function saySeen(id, turn) {
    const { uid } = kept;
    try {
      const response = await fetch(`/bookmarks/${encodeURIComponent(id)}/seen`, { method: "POST", cache: "no-store",
        headers: { Authorization: `Bearer ${await window.auth.currentUser.getIdToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ turn_id: turn }) });
      if (!response.ok || (await response.json()).seen !== true) return;
    } catch (_) {
      return; // no network: said with the next look
    }
    const meta = metaOf(id);
    if (uid !== kept.uid || meta?.news_turn !== turn) return;
    for (const name of ["news", "news_turn", "news_spent", "gist"]) delete meta[name];
    meta.seen_at = new Date().toISOString();
    sync();
  }

  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"]) {
    window.addEventListener(type, () => {
      touched = Date.now();
      if (on && touched - looked > LOOK_MS) look();
    }, { passive: true, capture: true });
  }
  for (const [target, type] of [[document, "visibilitychange"], [window, "focus"]]) {
    target.addEventListener(type, () => {
      touched = Date.now();
      if (on && wake && !document.hidden) sync();
      look();
    });
  }

  // --- What this page runs and shows ----------------------------------------------------------

  // run -> its chat, for as long as it is at work.
  const working = new Map();
  let shape = "";
  let facing = "";
  let later = 0;

  // Only a failure that arrived during this write may wake the version it creates.
  function trackReminder(id) {
    const before = kept.news[id];
    return version => {
      const current = kept.news[id];
      if (current === before || current?.state !== "failed") return false;
      current.snoozeVersion = version;
      save();
      return true;
    };
  }

  function ended(run) {
    const id = run.bookmark?.id;
    if (!id || run.config?.temporary === true || !["succeeded", "failed"].includes(run.status)) return;
    // The user's computer says so itself.
    const meta = metaOf(id);
    if (run.config?.planDevice || meta?.news) return;
    if (!reads(id)) {
      const state = run.status === "failed" ? "failed" : "done";
      kept.news[id] = { state, at: Date.now(), ...(App.agentActivity?.outcome?.(run) === "limited" ? { spent: true } : {}) };
      if (state === "failed" && meta?.snooze_until) kept.news[id].snoozeVersion = meta.snooze_version;
    }
    save();
  }

  function runsChanged(event) {
    if (!on) return;
    const run = event?.detail?.context;
    let changed = false;
    if (run?.runId) {
      if (EXECUTING.has(run.status)) working.set(run.runId, run.bookmark?.id || "");
      else if (working.delete(run.runId)) { ended(run); changed = true; }
    }
    const now = (App.runRegistry?.list?.() || []).filter(item => EXECUTING.has(item.status))
      .map(item => [item.runId, item.bookmark?.id, Boolean(item.metadata?.hold)].join("|")).join("\n");
    if (now !== shape) { shape = now; changed = true; }
    if (changed) queueMicrotask(sync);
    turned();
    look();
  }

  // Another chat is on screen. The list follows once the way there is over: a
  // drawer still slides away over it.
  function turned() {
    const id = on ? front() : "";
    if (!on || id === facing) return;
    facing = id;
    clearTimeout(later);
    later = setTimeout(sync, (App.motion?.ms?.("layer") ?? 320) + 60);
  }
  window.addEventListener("consensio:run-registry-change", runsChanged);
  window.addEventListener("consensio:view-changed", () => { turned(); look(); });

  // --- Every chat -----------------------------------------------------------------------------

  // The settled ones the server named beside the pages of the list (that can
  // be before it is known whose list it is), and those
  // on the user's computers once somebody searches (connect-archive.js).
  const settled = new Map();
  let archives = null;

  function keep(chats) {
    for (const chat of Array.isArray(chats) ? chats : []) {
      if (chat?.id && App.bookmarkUi?.canWrite?.(chat.id) !== false) settled.set(chat.id, { id: chat.id, title: chat.title || chat.query || "", query: chat.query || "", timestamp: chat.timestamp, task: chat.task || null });
    }
    listeners.forEach(listener => listener());
  }

  // Chats were settled just now: the row that has them from here on lights up. True
  // while the message should say it in words, too, which is the first few times.
  const NAMED = 3, LIT_MS = 1400;
  function landed({ again = false } = {}) {
    if (!on) return false;
    const row = document.getElementById("sidebarChats");
    row?.animate?.([0, 0.4].map(offset => ({ offset, backgroundColor: "var(--sidebar-active, var(--selected))" })),
      { duration: LIT_MS, easing: "ease-out" });
    if (again || kept.shown >= NAMED) return false;
    kept.shown = (kept.shown || 0) + 1;
    save();
    return true;
  }
  function gone(id) {
    settled.delete(id);
    earlierRows.delete(id);
    if (kept.news[id]) {
      delete kept.news[id];
      save();
    }
    listeners.forEach(listener => listener());
  }

  // Resolves once every computer that is there has answered. Asked once a session.
  function loadArchives(shown = () => {}) {
    if (!on) return Promise.resolve([]);
    return archives ||= Promise.resolve(App.connectArchive?.load?.(chats => { keep(chats); shown(); })).catch(() => { archives = null; return []; });
  }

  // Newest first: {id, title, query, time, settled}.
  function chats({ parts: withParts = false } = {}) {
    const here = (window.bookmarksData || []).filter(meta => meta?.id && !App.connect?.isTemporary?.(meta.id));
    const known = new Set(here.map(meta => meta.id));
    const one = (meta, isSettled) => ({ id: meta.id,
      ...(meta.snooze_until > Date.now() ? { until: meta.snooze_until } : {}),
      title: oneLine(meta.title || meta.query), query: oneLine(meta.query), time: toTime(meta.timestamp) || 0, settled: isSettled });
    const away = [...settled.values()].filter(meta => !known.has(meta.id) && App.bookmarkUi?.canWrite?.(meta.id) !== false);
    const all = new Set([...known, ...away.map(meta => meta.id)]);
    // What a project chat gave to others belongs to its project, as in the list (chat-list.js).
    const own = meta => withParts || !all.has(App.connectTasks?.partOf?.(meta));
    return [...here.filter(own).map(meta => one(meta, false)), ...away.filter(own).map(meta => one(meta, true))]
      .sort((a, b) => b.time - a.time);
  }
  // Those the words fit, by name and first question, or by what was said in
  // them (`hits`, chat-search.js); such a one has its `hit`.
  function matching(term, hits) {
    const q = String(term || "").trim().toLowerCase();
    if (!q) return chats();
    return chats({ parts: true }).map(chat => ({ ...chat, hit: chat.title.toLowerCase().includes(q) || chat.query.toLowerCase().includes(q) ? null : hits?.get(chat.id) || false }))
      .filter(chat => chat.hit !== false);
  }

  // The settled chats among them, as rows of the sidebar's search. They are
  // no rows of the list: nothing can be done with them here but open them.
  const earlierRows = new Map();
  function earlier(term) {
    if (!on || !String(term || "").trim()) return [];
    return matching(term, App.chatSearch?.hits?.()).filter(chat => chat.settled).slice(0, MOST_EARLIER);
  }
  function earlierNodes(term) {
    return earlier(term).map(chat => {
      let row = earlierRows.get(chat.id);
      if (!row) {
        row = document.createElement("div");
        row.className = "inbox-old";
        row.dataset.chat = chat.id;
        row.setAttribute("role", "button");
        row.tabIndex = 0;
        row.append(document.createElement("p"), Object.assign(document.createElement("span"), { className: "inbox-end" }));
        row.lastChild.setAttribute("data-i18n-skip", "");
        earlierRows.set(chat.id, row);
      }
      row.dataset.listTime = String(chat.time);
      // The words found stand between the two once show() has drawn them.
      const title = row.firstElementChild, end = row.lastElementChild;
      if (title.textContent !== chat.title) title.textContent = chat.title;
      if (end.textContent !== when(chat.time)) end.textContent = when(chat.time);
      App.chatSearch?.show(row, chat.hit);
      row._hit = chat.hit;
      return row;
    });
  }
  function open(id, hit) {
    if (hit) App.chatSearch.openAt(id, hit);
    else window.openBookmark?.(id);
  }
  document.addEventListener("click", event => {
    const row = event.target.closest?.("#bookmarksContainer .inbox-old");
    if (row) open(row.dataset.chat, row._hit);
  });
  document.addEventListener("keydown", event => {
    if (!event.target.matches?.("#bookmarksContainer .inbox-old") || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    open(event.target.dataset.chat, event.target._hit);
  });
  document.addEventListener("input", event => {
    if (on && event.target?.id === "chatSearch" && event.target.value.trim()) loadArchives(() => window.filterBookmarks?.(event.target.value));
  });

  App.inbox = Object.freeze({ on: () => on, setAccess, reset, sort, standing, trackReminder, news, keep, landed, gone, chats, matching, earlier, earlierNodes, open, when, loadArchives,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    GROUPS, EARLIER });
})();
