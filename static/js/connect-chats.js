// App.connectChats: the chats that live on the user's own computers, in the
// sidebar (docs/connect.md). They stand among the others, those in a folder
// under it (connect-folders.js); the rows themselves are the list's own
// (firebase.js addListRows, chat-list.js).
//
// They load beside the consens list and never hold it back. This browser
// keeps the newest of them (id, title, time, plan, pinned, folder) for the account
// that is signed in: so nothing moves once the computer answers, and they
// stay in the list, greyed, while it is away. Signing out and disconnecting
// delete them; a temporary chat is never among them.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.planChats.v1";
  const KEPT = 50;
  const SEARCH_PAGES = 10;
  const FILED = 100;

  // device id -> {status: "idle"|"loading"|"ready"|"failed", cursor, online}
  const lists = new Map();
  // Computers that have told this browser which chats they have, if only none.
  const seen = new Set();
  let uid = "";
  let writing = 0;

  const lane = id => {
    if (!lists.has(id)) lists.set(id, { status: "idle", cursor: "", online: false });
    return lists.get(id);
  };
  // The computer a chat lives on; "" for every consens chat.
  const deviceOf = id => App.connect?.chat?.(id)?.device || "";
  const entries = () => (window.bookmarksData || []).filter(item => deviceOf(item?.id));

  function clear() {
    clearTimeout(writing);
    seen.clear();
    // Beside the chats the scheduled tasks of the computers (plan-schedules.js), which may not be loaded.
    try { [KEY, "consensio.planSchedules.v1"].forEach(key => localStorage.removeItem(key)); } catch (_) { /* no storage */ }
    App.connectFolders?.clear();
  }

  // Its folder, as the list goes on showing it before the computer answers.
  function folderOf(id) {
    const folder = App.connectFolders?.toKeep(id);
    return folder ? { folder } : {};
  }

  // When it began, a project chat with its orders, and what it gave to others (order-tasks.js).
  const orders = ({ coordinates, orders: given, order, task, began }) => ({ ...(typeof began === "string" && began ? { began } : {}), ...(coordinates === true ? { coordinates, orders: given || [], order } : {}), ...(task ? { task: { ...task, pictures: undefined, updates: undefined } } : {}) });

  // What is open there: answered or not, its sign stands while the computer is away.
  const asked = ({ questions }) => { const open = App.openQuestions?.read(questions) || []; return open.length ? { questions: open } : {}; };

  function keep() {
    clearTimeout(writing);
    writing = setTimeout(() => {
      if (!uid) return;
      // Those in a project beside the newest: an old one has to stand there, too.
      let filed = 0;
      const chats = entries().filter(item => !App.connect.isTemporary(item.id) && App.bookmarkUi?.canWrite?.(item.id) !== false)
        .sort((a, b) => (App.chatList?.toTime(b.timestamp) || 0) - (App.chatList?.toTime(a.timestamp) || 0))
        .filter((item, index) => index < KEPT || (item.project_id && filed++ < FILED))
        .map(item => ({ id: item.id, title: String(item.title || item.query || "").slice(0, 200), time: item.timestamp || null,
          plan: App.connect.author(item.id), ...(item.pinned ? { pinned: item.pinned_at || true } : {}), ...orders(item), ...asked(item), ...folderOf(item.id) }));
      try {
        if (chats.length || seen.size) localStorage.setItem(KEY, JSON.stringify({ uid, chats, seen: [...seen] }));
        else localStorage.removeItem(KEY);
      } catch (_) { /* no storage */ }
    }, 200);
  }

  function restore(account) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (_) { /* no storage, or not ours */ }
    if (saved && saved.uid !== account) { clear(); return; }
    if (Array.isArray(saved?.seen)) saved.seen.forEach(id => seen.add(String(id)));
    const known = new Set(entries().map(item => item.id));
    const rows = (Array.isArray(saved?.chats) ? saved.chats : []).slice(0, KEPT + FILED)
      .filter(item => deviceOf(item?.id) && typeof item.title === "string" && !known.has(item.id));
    if (!rows.length) return;
    rows.forEach(item => { App.connect.setAuthor(item.id, item.plan); App.connectFolders?.keep(item.id, item.folder); });
    App.bookmarkUi?.addListRows?.(rows.map(item => ({ id: item.id, chat_id: item.id, title: item.title, query: item.title, title_source: "user",
      timestamp: item.time, mode: "Agent", execution_mode: "agent", project_id: null, pinned: Boolean(item.pinned),
      pinned_at: typeof item.pinned === "string" ? item.pinned : null, ...orders(item), ...asked(item) })));
    App.chatList?.sync?.();
  }

  // The kept ones stand from the first list on, before the account's status
  // says anything about plans, and before Firebase says who that is.
  function begin() {
    const account = window.auth?.currentUser?.uid || App.authState?.expecting || "";
    if (!account || account === uid) return;
    uid = account;
    restore(account);
  }

  async function load(id, { more = false } = {}) {
    const own = lane(id);
    if (own.status === "loading" || (more && !own.cursor)) return false;
    const account = uid;
    const before = own.status;
    own.status = "loading";
    try {
      const page = await App.connect.chatPage(id, { limit: KEPT, cursor: more ? own.cursor : "" });
      if (account !== uid || lists.get(id) !== own) return false;
      const rows = [...(more ? [] : page.pinned || []), ...(page.bookmarks || [])];
      own.cursor = page.has_more ? String(page.next_cursor || "") : "";
      own.through = App.chatList?.toTime(page.bookmarks?.at(-1)?.timestamp) ?? Infinity;
      own.status = "ready";
      seen.add(id);
      // What the computer no longer has was deleted there or elsewhere. Only
      // a complete list can say so, and it names those it could not read now.
      if (!more && !own.cursor) {
        const gone = item => deviceOf(item) === id && !rows.some(row => row.id === item) && !page.unread?.includes(item);
        entries().filter(item => gone(item.id)).forEach(item => App.connectKept?.forget(item.id));
        drop(gone);
      }
      App.connectTasks?.listed?.(id, rows);
      App.bookmarkUi?.addListRows?.(rows);
    } catch (_) {
      if (account === uid) own.status = before === "ready" ? "ready" : "failed";
      return false;
    }
    App.chatList?.sync?.();
    keep();
    bring();
    return true;
  }

  // The chats an open project still lacks stand further down in the lists of
  // the computers. Looked for once each: a computer that is not connected any
  // more may have them.
  const sought = new Set();
  let bringing = false;
  async function bring() {
    const wanted = () => (App.chatProjects?.absent?.() || []).filter(chat => !sought.has(chat));
    if (bringing || !wanted().length || ![...lists.values()].some(own => own.status === "ready")) return;
    bringing = true;
    const ids = wanted();
    try {
      for (let page = 0; page < SEARCH_PAGES && hasMore() && wanted().length; page += 1) await loadMore();
      ids.forEach(id => sought.add(id));
    } finally { bringing = false; }
  }

  // Rows that leave the list; a chat that is running or open stays.
  function drop(gone) {
    const held = new Set((App.runRegistry?.list?.() || []).map(context => context.bookmark?.id));
    const leaves = id => gone(id) && !held.has(id);
    window.bookmarksData = (window.bookmarksData || []).filter(item => !leaves(item?.id));
    document.querySelectorAll("#bookmarksContainer .bookmark").forEach(row => { if (row.dataset.id && leaves(row.dataset.id)) row.remove(); });
  }

  // A computer that came (back) online is asked at once; one that is asked
  // already, or away, is left alone.
  function refresh({ account = false } = {}) {
    if (account) {
      const allowed = App.connect.allowed().length > 0;
      lists.clear();
      sought.clear();
      if (allowed) begin();
      else { drop(id => Boolean(deviceOf(id))); clear(); uid = ""; }
      App.chatList?.sync?.();
      return;
    }
    if (App.connect.status() !== "ready") return;
    const devices = App.connect.devices();
    const known = new Set(devices.map(device => device.id));
    // Disconnected: its chats stay on the computer and leave this list.
    drop(id => Boolean(deviceOf(id)) && !known.has(deviceOf(id)));
    for (const id of [...lists.keys()]) if (!known.has(id)) lists.delete(id);
    for (const id of [...seen]) if (!known.has(id)) seen.delete(id);
    for (const device of devices) {
      const own = lane(device.id);
      const came = device.online && !own.online;
      own.online = device.online;
      if (device.online && (came || own.status === "idle" || own.status === "failed")) load(device.id);
    }
    App.chatList?.sync?.();
    keep();
  }

  async function loadMore(device = "") {
    const pages = [];
    for (const [id, own] of lists) {
      if (!own.cursor || !own.online || (device && device !== id)) continue;
      // Sidebar and search can ask for the same page at the same time.
      own.more ||= load(id, { more: true }).finally(() => { own.more = null; });
      pages.push(own.more);
    }
    return (await Promise.all(pages)).every(Boolean);
  }
  const hasMore = (device = "") => device ? Boolean(lists.get(device)?.cursor && lists.get(device).online)
    : [...lists.values()].some(own => own.cursor && own.online);

  // As bookmarkUi.reaches, of one computer.
  function reaches(device) {
    const own = lists.get(device);
    return own?.status !== "ready" ? Infinity : own.cursor ? own.through : -Infinity;
  }

  // --- In the list (chat-list.js) ----------------------------------------------

  // Once consens has no further page, the computers' own older chats have a
  // button of their own. The list's "Load more" brings both.
  let button = null;
  function moreButton(waiting) {
    if (waiting || !hasMore() || document.getElementById("bookmarksLoadMore")) return null;
    if (!button) {
      button = document.createElement("button");
      Object.assign(button, { type: "button", id: "planChatsLoadMore", className: "bookmarks-load-more" });
    }
    const busy = [...lists.values()].some(own => own.cursor && own.status === "loading");
    const words = App.t(busy ? "Loading chats…" : "Load more");
    if (button.disabled !== busy) button.disabled = busy;
    if (button.textContent !== words) button.textContent = words;
    return button;
  }

  // A browser that has never heard from a computer cannot show the chats there
  // greyed: one line at the end of the list says where they are. A search keeps
  // it, which did not look there either (its own line names computers with rows).
  let missing = null;
  function awayNote(waiting) {
    if (waiting || App.connect.status() !== "ready") return null;
    const shown = new Set(entries().map(item => deviceOf(item.id)));
    const away = App.connect.devices().filter(device => !device.online && !seen.has(device.id) && !shown.has(device.id));
    if (!away.length) return null;
    if (!missing) {
      missing = document.createElement("p");
      Object.assign(missing, { id: "planChatsAway", className: "bookmarks-search-empty" });
      missing.dataset.i18nSkip = "";
    }
    const words = away.length > 1 ? App.t("Chats on {n} of your computers appear once they’re reachable.", { n: away.length })
      : App.t("Chats on {computer} appear once the computer is reachable.", { computer: away[0].name });
    if (missing.textContent !== words) missing.textContent = words;
    return missing;
  }

  const isAway = id => {
    const device = deviceOf(id);
    return Boolean(device) && App.connect.status() === "ready" && !App.connect.devices().find(item => item.id === device)?.online;
  };

  // Its light; whether the chat lives on a computer at all.
  // Writes only what changes: the list watches itself.
  function dress(row) {
    if (!deviceOf(row.dataset.id)) return false;
    const away = isAway(row.dataset.id) || App.connect.isDamaged?.(row.dataset.id) === true;
    if (row.classList.contains("is-away") !== away) row.classList.toggle("is-away", away);
    return true;
  }

  // During a page load the first two requests can both precede Connect
  // registering again. Only the chat already named in the address waits
  // for it. A click on a different chat still takes priority.
  async function reach(id, wanted = () => true) {
    if (!isAway(id)) return true;
    await App.connect.load({ force: true });
    if (!isAway(id)) return true;
    if (wanted() && App.runRegistry?.opening() === id) {
      await new Promise(resolve => setTimeout(resolve, 750));
      if (!wanted() || App.runRegistry.opening() !== id) return false;
      if (isAway(id)) await App.connect.load({ force: true });
      if (!isAway(id)) return true;
    }
    if (wanted()) App.showPopup?.(App.t("This chat is on {computer}. The computer isn’t reachable right now.",
      { computer: App.connect.chatComputer(id) }));
    return false;
  }

  // The search looks through the older ones too, as it does at consens.
  let searching = false;
  document.addEventListener("input", async event => {
    if (event.target?.id !== "chatSearch" || !event.target.value.trim() || searching || !hasMore()) return;
    searching = true;
    try {
      for (let page = 0; page < SEARCH_PAGES && hasMore() && event.target.value.trim(); page += 1) await loadMore();
    } finally { searching = false; }
  });
  document.addEventListener("click", event => {
    if (event.target.closest?.("#bookmarksLoadMore, #planChatsLoadMore")) loadMore();
  });

  window.addEventListener("consensio:auth-state", begin);
  App.connect?.subscribe?.(refresh);
  // `again`: this page did not hear of the computer for a while (connect-tasks.js).
  App.connectChats = Object.freeze({ again: id => { if (lists.has(id)) load(id); }, bring, dress, isAway, reach, clear() { clear(); uid = ""; }, keep, moreButton, awayNote, loadMore, hasMore, reaches,
    forget(id) {
      const own = App.connect.chat(id);
      drop(item => item === id);
      App.connectKept?.forget(id);
      App.connectOutbox?.gone(id);
      if (own) App.planSchedules?.forget(own.device, own.chat);
      App.chatList?.sync?.();
    } });
  // Last: the list asks this module for the rows it brings.
  begin();
})();
