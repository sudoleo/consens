// =====================================================================
// connect-kept.js
// App.connectKept: the chats of the user's own plans opened last, kept in this
// browser (App.deviceStore) so that they can be read while their computer is
// away, and stand there at once when it is not (firebase.js openBookmark).
// What is kept is the computer's last word on a chat, never the original.
//
// Never kept: a temporary chat, and an answer still running. Signing out and
// another account take everything (device-store.js); a chat goes when it is
// deleted here or there, and all of a computer's when it is disconnected.
//
// Exports: window.App.connectKept
//   view(id)         the kept chat as openBookmark shows it, or null
//   keep(id, turns)  what the computer has just said of it
//   update(id, turns)  the same of a chat nobody opened: only if it is kept
//   renew(id)        its answer or the check of it has ended here: what the
//                    computer says now is kept
//   forget(id)
//   unchecked(id)    it is on the page, and its computer could not be asked
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect } = App;
  if (!connect || !App.deviceStore) return;
  const store = App.deviceStore.area("planChats", { most: 20, days: 30, chars: 10000000 });
  // A store that does not answer must not hold back the tap on a chat.
  const PATIENCE_MS = 600;
  const AFTER_RUN_MS = 1500;
  // chat id -> the wait before the rest of it is fetched
  const rests = new Map();
  const EXECUTING = new Set(["starting", "running"]);

  const deviceOf = id => connect.chat(id)?.device || "";
  const metaOf = id => (window.bookmarksData || []).find(item => item?.id === id) || null;
  const absent = id => connect.status() === "ready" && !connect.devices().some(device => device.id === deviceOf(id));
  const temporary = id => connect.isTemporary(id)
    || (App.runRegistry?.list?.() || []).some(run => run.bookmark?.id === id && run.config?.temporary === true);
  // Counts what was forgotten: nothing that was on its way before comes after it.
  let forgotten = 0;

  async function view(id) {
    const uid = App.deviceStore.account(), since = forgotten;
    const stale = () => !uid || uid !== App.deviceStore.account() || since !== forgotten || temporary(id)
      || App.bookmarkUi?.canWrite?.(id, uid) === false
      || absent(id);
    if (!deviceOf(id) || stale()) return null;
    const raw = await Promise.race([store.get(id), new Promise(resolve => setTimeout(resolve, PATIENCE_MS, null))]);
    const saved = read(raw);
    if (stale() || !Array.isArray(saved?.turns) || !saved.turns.length) return null;
    const { bookmark } = await (await connect.fetch(`/bookmarks/${encodeURIComponent(id)}`)).json();
    if (stale()) return null;
    if (!metaOf(id)) Object.assign(bookmark, { title: saved.title, query: saved.title, timestamp: saved.time });
    // Only the computer can say which files the next message may touch.
    return { bookmark, savedAt: saved.at || saved.time, turns: saved.turns, conversationLoadFailed: false, running: null };
  }

  // On a switch the store knows the next account a moment before connect does.
  const who = () => (connect.user() === App.deviceStore.account() ? connect.user() : "");

  // `since`: when the computer was asked, as marked by now().
  const now = () => `${who()} ${forgotten}`;
  function keep(id, turns, { since = now(), known = false } = {}) {
    if (!deviceOf(id) || temporary(id) || !Array.isArray(turns) || !turns.length) return;
    const last = turns[turns.length - 1];
    if (!last || (last.status && !["completed", "failed"].includes(last.status))) return;
    // After the chat stands on the page: a long one takes a moment to write.
    setTimeout(async () => {
      const stale = () => !who() || since !== now() || temporary(id) || App.bookmarkUi?.canWrite?.(id) === false
        || absent(id);
      if (stale()) return;
      // The computer sends the newest part first. What was kept of the rest
      // stays, and what was never here is fetched while nobody waits for it:
      // away from its computer the chat has to be whole.
      const whole = turns[0].earlier ? before(turns, read(await store.get(id))?.turns) : turns;
      if (stale()) return;
      const meta = metaOf(id) || {};
      const kept = JSON.stringify({ title: String(meta.title || meta.query || ""), time: meta.timestamp || null, at: Date.now(), turns: whole });
      if (known) store.change(id, old => (old ? kept : undefined));
      else store.put(id, kept);
      if (whole[0].earlier && !known) fetchRest(id, whole, since);
    });
  }
  function read(raw) {
    try { return JSON.parse(raw || "null"); } catch (_) { return null; /* not ours */ }
  }
  const turnId = turn => String(turn?.id || turn?.turn_id || "");
  // `turns` with the ones `held` has before them; no gap is ever closed.
  function before(turns, held) {
    const at = Array.isArray(held) ? held.findIndex(turn => turnId(turn) === turnId(turns[0])) : -1;
    if (at <= 0) return turns;
    const { earlier: _, ...first } = turns[0];
    return [...held.slice(0, at), first, ...turns.slice(1)];
  }
  const REST_AFTER_MS = 3000;
  function fetchRest(id, turns, since) {
    clearTimeout(rests.get(id));
    rests.set(id, setTimeout(async () => {
      rests.delete(id);
      if (since !== now() || App.connectChats?.isAway?.(id)) return;
      const whole = before(turns, await App.chatPages?.until(id).catch(() => null));
      if (!whole[0].earlier) keep(id, whole, { since, known: true });
    }, REST_AFTER_MS));
  }
  const update = (id, turns) => keep(id, turns, { known: true });

  function forget(id) {
    if (!deviceOf(id)) return;
    forgotten += 1;
    clearTimeout(timers.get(id));
    timers.delete(id);
    clearTimeout(rests.get(id));
    store.remove(id);
    window.dispatchEvent(new CustomEvent("consensio:chat-forgotten", { detail: { id } }));
  }

  // --- After an answer of this page -----------------------------------------------
  // Its chat is not opened again, so it is asked for once more.
  const ended = new WeakMap();
  const timers = new Map();
  function renew(id, gone = () => false) {
    if (!deviceOf(id) || temporary(id)) return;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(async () => {
      timers.delete(id);
      if (gone()) return;
      const since = now();
      try {
        const view = await App.bookmarkUi.latest(id);
        // Also for the page itself: what it remembers is from before the answer.
        if (since === now()) App.bookmarkUi.remember(id, view);
      } catch (_) { /* the next opening keeps it */ }
    }, AFTER_RUN_MS));
  }
  window.addEventListener("consensio:run-registry-change", event => {
    const run = event.detail?.context;
    if (!run?.config?.planDevice || run.config.temporary || EXECUTING.has(run.status) || !run.metadata?.requestSent) return;
    const id = run.bookmark?.id;
    // The check of an answer comes after it.
    const now = `${run.status} ${run.metadata.agentReview?.status || ""}`;
    if (!deviceOf(id) || ended.get(run) === now) return;
    ended.set(run, now);
    renew(id, () => run.bookmark.deleted);
  });

  // --- Computers that leave or come back -----------------------------------------
  let devices = "";
  let missed = "";
  // Opened before the page knew that its computer is away, or while the line broke.
  let notice;
  const following = id => (App.runRegistry.list?.() || []).some(run => run.bookmark?.id === id && EXECUTING.has(run.status));
  function checked(id) {
    if (missed === id) missed = "";
    if (notice?.dataset.chat === id) notice.remove();
  }
  function unchecked(id, at) {
    if (!deviceOf(id) || App.agentChat?.openChat?.() !== id) return;
    missed = id;
    // What stands there is the running answer itself, not what was kept.
    if (following(id)) return;
    const when = App.format?.dateTime(at);
    if (!when) return;
    notice ||= Object.assign(document.createElement("small"), { id: "planChatSaved" });
    Object.assign(notice.dataset, { chat: id, i18nSkip: "" });
    notice.textContent = App.t("Saved on this device on {when}. Newer messages may be missing.", { when });
    document.getElementById("agentAnswer")?.append(notice);
  }
  window.addEventListener("consensio:run-registry-change", () => {
    if (notice?.isConnected && App.agentChat?.openChat?.() !== notice.dataset.chat) notice.remove();
  });
  connect.subscribe(({ account = false } = {}) => {
    if (account) {
      notice?.remove();
      devices = missed = "";
      for (const waits of [timers, rests]) {
        waits.forEach(clearTimeout);
        waits.clear();
      }
      forgotten += 1;
      // An account that may no longer use its plans here keeps nothing of them.
      if (connect.user() && !connect.allowed().length) store.remove(() => true);
      return;
    }
    if (connect.status() !== "ready") return;
    const known = connect.devices().map(device => device.id).sort();
    if (devices !== JSON.stringify(known)) {
      if (devices) forgotten += 1;
      devices = JSON.stringify(known);
      store.remove(id => !known.includes(deviceOf(id)));
    }
    // The chat on the page was read from here: once its computer is back, what
    // it says takes the place of that.
    const id = App.agentChat?.openChat?.() || "";
    if (App.connectChats?.isAway?.(id)) {
      if (missed !== id) unchecked(id, metaOf(id)?.timestamp);
    } else if (missed) {
      const recheck = missed === id;
      missed = "";
      // refresh leaves a running answer alone, and that one goes on by itself.
      if (recheck) (following(id) ? checked : App.bookmarkUi.refresh)(id);
    }
  });

  App.connectKept = Object.freeze({ view, keep, update, renew, forget, unchecked, checked });
})();
