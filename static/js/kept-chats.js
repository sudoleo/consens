// =====================================================================
// kept-chats.js
// App.keptChats: the first rows of the chat list and the consens chats opened
// last, kept in this browser so that they stand there before the network has
// said a word. The server stays the original: firebase.js shows what is kept
// and compares it with the server's answer right after. The chats on the
// user's own computers are kept by connect-chats.js and connect-kept.js.
//
// Never kept: a temporary chat, a chat with the user's Google data, an answer
// still running. Signing out and another account take everything; a chat goes
// when it is deleted here or gone on the server.
//
// In the auth group: before firebase.js, which draws from it as it loads.
//
// Exports: window.App.keptChats
//   list()            {projects, placed, chats} as last seen, or null
//   saveList(chats)   the account's list as it stands on the page
//   forgetList()
//   view(id)          the kept chat as openBookmark shows it, or null: also
//                     where the list knows of a newer message in it
//   keep(id, view)    what the server has just said of it
//   forget(id)
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const LIST_KEY = "consensio.chatList.v1";
  const DELETED = "consensio.chatDeleted";
  const FIRST_PAGE = 35;
  const MOST_ROWS = 100;
  const LIST_DAYS = 30;
  // What a chat's turns look like here; a record of another shape is no use.
  const SHAPE = 1;
  const store = App.deviceStore?.area("chats", { most: 20, days: 30, chars: 16000000 });
  // A store that does not answer must not hold back the tap on a chat.
  const PATIENCE_MS = 400;
  const AFTER_RUN_MS = 4000;
  const EXECUTING = new Set(["starting", "running"]);

  const account = () => App.deviceStore?.account() || "";
  const onComputer = id => /^pc_/.test(String(id || "")) || Boolean(App.connect?.chat?.(id));
  const metaOf = id => (window.bookmarksData || []).find(item => item?.id === id) || null;
  const timeOf = value => {
    const time = App.chatList?.toTime ? App.chatList.toTime(value) : new Date(value || NaN).getTime();
    return Number.isFinite(time) ? time : null;
  };
  const words = value => String(value || "").slice(0, 300);

  // ---- The list ---------------------------------------------------------------

  function list() {
    const uid = account();
    try {
      const saved = JSON.parse(window.localStorage.getItem(LIST_KEY) || "null");
      if (!uid || saved?.uid !== uid || !Array.isArray(saved.chats) || !(saved.chats.length || saved.projects?.length)
        || !(saved.at > Date.now() - LIST_DAYS * 864e5)) return null;
      return { projects: Array.isArray(saved.projects) ? saved.projects : [], placed: saved.placed,
        chats: saved.chats.filter(chat => typeof chat?.id === "string" && chat.id && !onComputer(chat.id)) };
    } catch (_) {
      return null;
    }
  }

  function forgetList() {
    ahead = null;
    try { window.localStorage.removeItem(LIST_KEY); } catch (_) { /* no storage */ }
  }

  // No transcript or title crosses tabs. A list can be in flight in either
  // tab, so removing the row from storage alone would not be enough.
  window.addEventListener("storage", event => {
    if (event.key !== DELETED || !event.newValue) return;
    let data;
    try { data = JSON.parse(event.newValue); } catch (_) { return; }
    const { uid, id } = data || {};
    // The list can still have the previous account while Firebase switches.
    if (!uid || uid !== account() || uid !== window.auth?.currentUser?.uid) return;
    if (typeof id === "string" && id) App.bookmarkUi?.goneElsewhere(id);
  });
  function deleted(id, announce = false) {
    const uid = account();
    if (!uid) return;
    try {
      const storage = window.localStorage;
      const key = onComputer(id) ? "consensio.planChats.v1" : LIST_KEY;
      const saved = JSON.parse(storage.getItem(key) || "null");
      if (saved?.uid === uid && saved.chats?.some(chat => chat.id === id)) {
        saved.chats = saved.chats.filter(chat => chat.id !== id);
        storage.setItem(key, JSON.stringify(saved));
      }
    } catch (_) { /* no storage */ }
    if (!announce) return;
    try {
      window.localStorage.setItem(DELETED, JSON.stringify({ uid, id }));
      window.localStorage.removeItem(DELETED);
    } catch (_) { /* account-line also reports deletions at consens */ }
  }

  function saveList(chats) {
    const uid = account();
    if (!uid) return;
    const projects = (App.chatProjects?.ordered?.() || []).filter(project => !project.draft).reverse()
      .map(({ id, name, created_at, instructions }) => ({ id, name, created_at, instructions, used: App.chatProjects.usedAt(id) }));
    const open = new Set(projects.filter(project => App.chatProjects.isOpen(project.id)).map(project => project.id));
    let first = 0;
    const kept = chats.filter(chat => chat?.id && !onComputer(chat.id))
      .sort((a, b) => (timeOf(b.timestamp) ?? Infinity) - (timeOf(a.timestamp) ?? Infinity))
      // As the server sends them: the newest page, every pinned or unread chat and the open projects'.
      .filter(chat => first++ < FIRST_PAGE || chat.pinned === true || chat.news || chat.snooze_until || open.has(chat.project_id))
      .slice(0, MOST_ROWS)
      .map(chat => ({ ...chat, title: words(chat.title), query: words(chat.query) }));
    try {
      if (kept.length || projects.length) window.localStorage.setItem(LIST_KEY,
        JSON.stringify({ uid, at: Date.now(), projects, placed: App.chatProjects?.placed?.(), chats: kept }));
      else window.localStorage.removeItem(LIST_KEY);
    } catch (_) { /* no storage */ }
  }

  // ---- The chats ----------------------------------------------------------------

  // Counts what was forgotten: nothing that was on its way before comes after it.
  let forgotten = 0;

  function read(raw) {
    try {
      const saved = JSON.parse(raw || "null");
      return saved?.shape === SHAPE && saved.bookmark?.id && Array.isArray(saved.turns) ? saved : null;
    } catch (_) {
      return null;
    }
  }

  // The chat the address names is read while the page still loads.
  let ahead = null;
  function fetchKept(id) {
    if (!store || !id || onComputer(id)) return Promise.resolve(null);
    return Promise.race([store.get(id), new Promise(resolve => setTimeout(resolve, PATIENCE_MS, null))]).then(read);
  }
  const first = App.chatAddress?.expected?.() || "";
  if (first) ahead = { id: first, uid: account(), saved: fetchKept(first) };

  async function view(id) {
    const uid = account(), since = forgotten;
    const early = ahead?.id === id && ahead.uid === uid ? ahead.saved : null;
    ahead = null;
    const saved = await (early || fetchKept(id));
    if (!saved || !uid || uid !== account() || since !== forgotten || App.bookmarkUi?.canWrite?.(id, uid) === false) return null;
    const meta = metaOf(id), now = timeOf(meta?.timestamp), then = timeOf(saved.bookmark.timestamp);
    if (now !== null && (then === null || then < now)) return null;
    const named = meta?.title ? { title: meta.title, title_source: meta.title_source } : {};
    return { bookmark: { ...saved.bookmark, ...named }, turns: saved.turns, conversationLoadFailed: false, running: null };
  }

  function mayKeep(id, view) {
    const last = view.turns?.[view.turns.length - 1];
    return Boolean(view.bookmark) && !view.running && !view.conversationLoadFailed && !view.outdated && !view.google
      && (!last?.status || ["completed", "failed"].includes(last.status))
      && !(App.runRegistry?.list?.() || []).some(run => run.bookmark?.id === id
        && (run.config?.temporary === true || EXECUTING.has(run.status)));
  }

  function keep(id, view) {
    ahead = null;
    if (!store || !id || onComputer(id) || !view) return;
    if (view.google) { forget(id); return; }
    const uid = account(), since = forgotten;
    // After the chat stands on the page: a long one takes a moment to write.
    setTimeout(() => {
      if (!uid || uid !== account() || since !== forgotten || App.bookmarkUi?.canWrite?.(id, uid) === false || !mayKeep(id, view)) return;
      store.put(id, JSON.stringify({ shape: SHAPE, bookmark: view.bookmark, turns: view.turns }));
    }, 200);
  }

  function forget(id) {
    if (!store || !id || onComputer(id)) return;
    ahead = null;
    forgotten += 1;
    clearTimeout(timers.get(id));
    timers.delete(id);
    store.remove(id);
  }

  // A message goes out: what is kept lacks it. Once its answer and the check of
  // it have ended, the chat is asked for again while nobody waits for it.
  const timers = new Map();
  const outdated = new WeakSet();
  const ended = new WeakMap();
  window.addEventListener("consensio:run-registry-change", event => {
    const run = event.detail?.context;
    const id = run?.bookmark?.id;
    if (!id || run.config?.planDevice || run.config?.temporary || onComputer(id)) return;
    if (EXECUTING.has(run.status)) {
      if (!outdated.has(run)) { outdated.add(run); forget(id); }
      return;
    }
    if (!run.metadata?.requestSent || run.config?.executionMode !== "agent") return;
    const state = `${run.status} ${run.metadata.agentReview?.status || ""}`;
    if (ended.get(run) === state) return;
    ended.set(run, state);
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(async () => {
      timers.delete(id);
      if (run.bookmark.deleted || run.bookmark.deleting || !window.auth?.currentUser) return;
      const uid = account(), since = forgotten;
      try {
        const fresh = await App.bookmarkUi.latest(id);
        if (uid === account() && since === forgotten) App.bookmarkUi.remember(id, fresh);
      } catch (_) { /* the next opening keeps it */ }
    }, AFTER_RUN_MS));
  });

  App.keptChats = Object.freeze({ list, saveList, forgetList, view, keep, forget, deleted });
})();
