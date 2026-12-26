// =====================================================================
// inbox.js
// App.inbox: the sidebar as an inbox. It shows what needs the person or is at
// work, and what they read today; every other chat stands on the page All
// chats (chats-page.js) and is found by the search.
//
//   For you    a question, a failure, a due reminder or an unread answer
//   Running    what works or waits for room
//   Recent     at most three read chats, until the next day, and the open one
//
// chat-list.js draws the list and asks here which rows belong where (`sort`)
// and what stands on them (`dress`). Nothing about a chat changes for it: no
// chat is settled, a chat that is not shown is only out of this view.
//
// What a chat has to say comes from three places: a run of this page
// (App.runRegistry), a run or an answer elsewhere (App.connectTasks), and the
// unread answers the server keeps per chat (`news`, app/services/chat_inbox.py).
// The server knows nothing of a Compare run that ended unseen: that one this
// browser remembers itself.
//
// A read chat keeps its place until another one is opened, and nothing moves
// under a pointer or beside somebody who types.
//
// The server says who has the inbox (/user_status, setAccess). This browser
// remembers it, so that the first frame is right (app-bootstrap.js).
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.inbox.v1";
  const MOST_RECENT = 3;
  const MOST_KEPT = 60;
  const MOST_EARLIER = 100;
  // As account-line.js: whoever touched the page this lately sits in front of it.
  const PRESENT_MS = 60000;
  const LOOK_MS = 500;
  const AGAIN_MS = 30000;
  const TICK_MS = 15000;
  const WORKS = new Set(["running", "queued", "later"]);
  const NEEDS = new Set(["asking", "failed", "done"]);
  const EXECUTING = new Set(["starting", "running"]);
  const GROUPS = Object.freeze([
    { key: "you", label: "For you" }, { key: "running", label: "Running" }, { key: "recent", label: "Recent" },
  ]);
  const FOUND = Object.freeze({ key: "found", label: "Inbox" });
  const EARLIER = Object.freeze({ key: "earlier", label: "Earlier chats" });

  // {uid, news: {chat: {state, at, snoozeVersion?}}, opened: {chat: time}}
  let kept = read();
  let on = Boolean(kept);
  kept ||= { uid: "", news: {}, opened: {} };

  function read() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(KEY) || "null");
      if (!saved || typeof saved !== "object") return null;
      return { uid: String(saved.uid || ""), news: { ...saved.news }, opened: { ...saved.opened } };
    } catch (_) {
      return null;
    }
  }
  function save() {
    const today = dayStart();
    for (const [id, at] of Object.entries(kept.opened)) if (!(at >= today)) delete kept.opened[id];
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
    // Its first time here: the projects of the list before stand open, and
    // would push out of sight what the inbox is for.
    kept = { uid, news: {}, opened: {} };
    on = true;
    save();
    App.chatProjects?.closeAll?.();
    sync();
  }

  function reset() {
    const was = on;
    on = false;
    kept = { uid: "", news: {}, opened: {} };
    placed.clear();
    states.clear();
    settled.clear();
    earlierRows.clear();
    working.clear();
    asked.clear();
    archives = null;
    facing = "";
    clearTimeout(wake);
    clearInterval(ticker);
    ticker = 0;
    document.documentElement.classList.remove("is-inbox");
    try { window.localStorage.removeItem(KEY); } catch (_) { /* no storage */ }
    if (!was) return;
    document.querySelectorAll("#bookmarksContainer .bookmark[data-inbox]").forEach(row => dress(row, ""));
    sync();
  }

  // --- How a chat stands ----------------------------------------------------------

  const runOf = id => (App.runRegistry?.list?.() || []).findLast?.(run => run.bookmark?.id === id
    && EXECUTING.has(run.status) && run.config?.temporary !== true) || null;
  const oneLine = value => String(value || "").replace(/\s+/g, " ").trim();
  const questionOf = hold => oneLine(hold?.request || hold?.reason);

  // {state, at, ...}: state is "" for a chat that has nothing to say.
  function stateOf(id, meta) {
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
      return { state: meta.news, at: toTime(meta.timestamp) || 0, gist: meta.gist };
    }
    const own = kept.news[id];
    if (!own) return { state: "", at: 0 };
    // Only a failure observed under this reminder can wake it. A different
    // device may have moved it since, even if the deadline looks the same.
    const wakes = own.snoozeVersion > 0 && own.snoozeVersion === meta?.snooze_version;
    return { state: own.state, at: own.at, wakes };
  }

  const front = () => App.connectTasks?.front?.() || "";
  let touched = Date.now();
  // Somebody has this chat in front of them now.
  const reads = id => document.visibilityState !== "hidden" && document.hasFocus() && Date.now() - touched < PRESENT_MS
    && !App.runRegistry?.opening?.() && front() === id;

  // --- Which rows belong where --------------------------------------------------------

  // chat -> {group, urgent, at}: where it stands since when. What is read or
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

  // `still`: nothing that stands in the list moves now. `placeOf(row)`: the
  // project it belongs to, or null; `isPinned(row)`.
  function sort(rows, metas, { still, placeOf, isPinned }) {
    const here = front(), today = dayStart();
    states = new Map();
    const found = [];
    let next = Infinity;
    const now = Date.now();
    for (const row of rows) {
      const id = row.dataset.id, meta = metas.get(id);
      let own = stateOf(id, meta);
      const until = meta?.snooze_until;
      if (until && ["asking", "failed"].includes(own.state) && own.wakes !== false) {
        App.chatSnooze?.dismiss(meta);
      } else if (until > now) {
        next = Math.min(next, until);
        own = { state: "snoozed", at: until };
      } else if (until && !own.state) own = { state: "reminder", at: until };
      const group = groupOf(id, own, here);
      const at = Math.max(Number(row.dataset.listTime) || 0, toTime(meta?.seen_at) || 0, kept.opened[id] || 0);
      states.set(id, { ...own, seen: at });
      found.push({ row, id, own, group, at });
    }
    clearTimeout(wake);
    wake = Number.isFinite(next) ? setTimeout(sync, Math.min(2147483647, Math.max(1, next - now))) : 0;
    const snoozed = row => states.get(row.dataset.id)?.state === "snoozed";
    const stays = ({ row }) => !snoozed(row) && !isPinned(row) && !App.chatProjects?.isOpen?.(placeOf(row));
    const recent = found.filter(one => !one.group && stays(one) && (one.at >= today || one.id === here)).sort((a, b) => b.at - a.at);
    recent.forEach((one, index) => { if (index < MOST_RECENT || one.id === here) one.group = "recent"; });

    const moved = [], groups = new Map(GROUPS.map(group => [group.key, []]));
    let held = false;
    const known = new Set();
    for (const one of found) {
      const { row, id, own } = one;
      const before = placed.get(id), stood = row.dataset.inbox !== undefined && before;
      if (stood && before.group !== one.group) {
        if (still && own.state !== "snoozed" && before.state !== "snoozed") { held = true; one.group = before.group; }
        else moved.push(row);
      } else if (!stood && before && before.group !== one.group) moved.push(row);
      known.add(id);
      const urgent = ["asking", "failed"].includes(own.state);
      const same = before?.group === one.group;
      const other = same && Boolean(own.state) && one.group !== "recent" && (before.state !== own.state || before.at !== own.at);
      if (other && still && own.state !== "snoozed") held = true;
      else if (!same || other) placed.set(id, { group: one.group, state: own.state, urgent, at: (own.state && own.at) || one.at });
      groups.get(one.group)?.push(row);
    }
    for (const id of placed.keys()) if (!known.has(id)) placed.delete(id);
    const place = row => placed.get(row.dataset.id);
    const rank = { you: row => (place(row).urgent ? 0 : 1), running: row => (states.get(row.dataset.id).state === "running" ? 0 : 1), recent: () => 0 };
    for (const [key, list] of groups) list.sort((a, b) => rank[key](a) - rank[key](b) || place(b).at - place(a).at);
    watch(groups);
    return { groups, moved, held, snoozed, of: row => place(row)?.group || "" };
  }

  // --- What stands on a row ------------------------------------------------------------

  // Writes only what changes. Attributes and what is inside a row do not
  // come back to the list's observer (chat-list.js watch).
  function set(node, name, value) {
    if (value === "" || value === null || value === undefined) { if (node.hasAttribute(name)) node.removeAttribute(name); }
    else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }
  function part(row, name, wanted) {
    let node = row.querySelector(`:scope > .${name}`);
    if (!wanted) { node?.remove(); return null; }
    if (!node) {
      node = document.createElement("span");
      node.className = name;
      // Words of a chat, or the app's own already in the page's language.
      node.setAttribute("data-i18n-skip", "");
      node.id = `${name}-${row.dataset.id}`;
      const after = name === "inbox-end" ? ":scope > p" : ":scope > .inbox-end, :scope > p";
      [...row.querySelectorAll(after)].at(-1)?.after(node);
    }
    return node;
  }

  // The hour today, else the day it was.
  function when(time) {
    if (!time) return "";
    if (time >= dayStart()) return App.format.time(time);
    const week = new Date(Date.now());
    week.setDate(week.getDate() - 6);
    return time >= week.setHours(0, 0, 0, 0) ? App.format.weekday(time, { style: "short" }) : App.format.date(time);
  }

  // [words, kind]: a colour stands only on what does not go on without the person.
  function endOf({ state, since, later, at, seen }) {
    if (state === "snoozed") return [App.t("Snoozed"), ""];
    if (state === "asking") return [App.t("Question"), "asks"];
    if (state === "failed") return [App.t("Error"), "fails"];
    if (state === "running") return [App.connectTasks?.age?.({ since }) || "", "works"];
    if (state === "queued") return [App.t("in line"), ""];
    return [when(state === "later" ? later : at || seen), ""];
  }

  function wordsOf(id, { state, task, asks, gist }) {
    if (state === "reminder") return App.t("Back in your inbox");
    if (state === "asking") return asks || App.t("Waiting for your answer");
    if (state === "failed") return (task && App.connectTasks.line(task)) || App.t("The answer couldn’t be completed.");
    return (task ? App.connectTasks.line(task) : oneLine(gist)) || App.t("The answer is there.");
  }

  // `group`: where the row stands ("you", "running", "recent", "found" in a
  // search), "" for a row that is none of the inbox's.
  function dress(row, group) {
    const own = states.get(row.dataset.id) || { state: "" };
    if (group && row.dataset.task) {
      row.querySelectorAll(":scope > .task-time, :scope > .task-dot").forEach(node => node.remove());
      for (const name of ["data-task", "data-beside"]) row.removeAttribute(name);
    }
    // An empty attribute says that the row has had its place (sort).
    if (group || on) { if (row.dataset.inbox !== group) row.dataset.inbox = group; } else row.removeAttribute("data-inbox");
    set(row, "data-inbox-state", group ? own.state : "");
    // Read, and in its place until the next chat.
    const seen = group === "you" && !own.state;
    set(row, "data-inbox-read", seen ? "true" : "");
    const [text, kind] = group && group !== "recent" ? endOf(own) : ["", ""];
    const end = part(row, "inbox-end", Boolean(text || kind));
    if (end) {
      set(end, "data-kind", kind);
      if (end.textContent !== text) end.textContent = text;
    }
    const words = part(row, "inbox-words", group === "you");
    if (words && !seen) {
      const line = wordsOf(row.dataset.id, own);
      if (words.textContent !== line) words.textContent = line;
    }
    const title = row.querySelector(":scope > p");
    if (title && !row.classList.contains("has-hit")) set(title, "aria-describedby", [words, end].filter(Boolean).map(node => node.id).join(" "));
    // Nothing points at a row under a finger: the check stands there from the start.
    if (group === "you" && window.matchMedia?.("(hover: none)").matches) App.chatSettle?.dress(row); // i18n-ignore
  }

  let ticker = 0;
  let told = "";
  // The page All chats, drawn anew after the list was.
  const listeners = new Set();
  function watch(groups) {
    const works = groups.get("running").length > 0;
    if (works && !ticker) ticker = setInterval(tick, TICK_MS);
    if (!works && ticker) { clearInterval(ticker); ticker = 0; }
    const say = news().map(({ id, state }) => `${id} ${state}`).join("\n");
    if (say !== told) { told = say; queueMicrotask(() => App.connectTasks?.tell?.()); }
    listeners.forEach(listener => listener());
    look();
  }
  function tick() {
    if (document.visibilityState !== "hidden") document.querySelectorAll('#bookmarksContainer .bookmark[data-inbox-state="running"]').forEach(row => dress(row, row.dataset.inbox));
  }

  // What waits for the person, for the dot at the closed list and the command
  // that goes to it.
  function news() {
    if (!on) return [];
    return [...states].filter(([, { state }]) => NEEDS.has(state)).map(([id, { state, at }]) => ({ id, state, ended: at, since: at }));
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
    for (const name of ["news", "news_turn", "gist"]) delete meta[name];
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

  function ended(run) {
    const id = run.bookmark?.id;
    if (!id || run.config?.temporary === true || !["succeeded", "failed"].includes(run.status)) return;
    // The user's computer says so itself.
    const meta = metaOf(id);
    if (run.config?.planDevice || meta?.news) return;
    if (reads(id)) kept.opened[id] = Date.now();
    else {
      const state = run.status === "failed" ? "failed" : "done";
      kept.news[id] = { state, at: Date.now() };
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
    if (id) { kept.opened[id] = Date.now(); save(); }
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
      if (chat?.id && App.bookmarkUi?.canWrite?.(chat.id) !== false) settled.set(chat.id, { id: chat.id, title: chat.title || chat.query || "", query: chat.query || "", timestamp: chat.timestamp });
    }
    listeners.forEach(listener => listener());
  }
  function gone(id) {
    settled.delete(id);
    earlierRows.delete(id);
    if (kept.opened[id] || kept.news[id]) {
      delete kept.opened[id];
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
  function chats() {
    const here = (window.bookmarksData || []).filter(meta => meta?.id && !App.connect?.isTemporary?.(meta.id));
    const known = new Set(here.map(meta => meta.id));
    const one = (meta, isSettled) => ({ id: meta.id,
      ...(meta.snooze_until > Date.now() ? { until: meta.snooze_until } : {}),
      title: oneLine(meta.title || meta.query), query: oneLine(meta.query), time: toTime(meta.timestamp) || 0, settled: isSettled });
    return [...here.map(meta => one(meta, false)),
      ...[...settled.values()].filter(meta => !known.has(meta.id) && App.bookmarkUi?.canWrite?.(meta.id) !== false).map(meta => one(meta, true))]
      .sort((a, b) => b.time - a.time);
  }
  // Those the words fit, by name and first question, or by what was said in
  // them (`hits`, chat-search.js); such a one has its `hit`.
  function matching(term, hits) {
    const q = String(term || "").trim().toLowerCase();
    if (!q) return chats();
    return chats().map(chat => ({ ...chat, hit: chat.title.toLowerCase().includes(q) || chat.query.toLowerCase().includes(q) ? null : hits?.get(chat.id) || false }))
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
      const [title, end] = row.children;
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

  App.inbox = Object.freeze({ on: () => on, setAccess, reset, sort, dress, news, keep, gone, chats, matching, earlier, earlierNodes, open, when, loadArchives,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    GROUPS, FOUND, EARLIER });
})();
