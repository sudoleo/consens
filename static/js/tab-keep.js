// =====================================================================
// tab-keep.js
// App.tabKeep: what a tab holds of its writer (drafts, messages that wait for
// an answer, the requests they wait for) outlives the tab. sessionStorage ends
// with it, and iOS ends the app's page whenever it needs the memory. A copy
// lies in localStorage, for the same account alone, seven days at most, and
// the next new page of this browser takes it over.
//
// Only what a tab left behind is taken: one that is open has not said goodbye
// (`closed`). The iPhone app has a single page, and iOS ends it without a word,
// so everything found there is left behind.
//
// It goes with the account like App.deviceStore's records: on sign-out, when a
// session ends, and when somebody else signs in. A temporary chat never gets
// here, because its owners never store it.
//
// Exports: window.App.tabKeep
//   note(key)   sessionStorage has a new value under this key, or none
//   take(key)   [{at, value}] that closed tabs left under it, the oldest
//               first. They are the caller's now, who notes what it keeps.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const ID_KEY = "consensio.tabId.v1";
  const PREFIX = "consensio.tab.v1.";
  const MOST = 5;
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

  function account() {
    if (App.authState?.known || App.authState?.uid) return App.authState.uid || "";
    const session = App.expectedSession?.();
    return session?.verified && session.uid || "";
  }

  function read(id) {
    try {
      const record = JSON.parse(localStorage.getItem(PREFIX + id) || "null");
      return record && typeof record.values === "object" && record.values ? record : null;
    } catch (_) { return null; }
  }
  function write(id, record) {
    try {
      if (record && Object.keys(record.values).length) localStorage.setItem(PREFIX + id, JSON.stringify(record));
      else localStorage.removeItem(PREFIX + id);
    } catch (_) {
      // Full: an older copy would bring back words that were sent since.
      try { localStorage.removeItem(PREFIX + id); } catch (_) { /* blocked */ }
    }
  }
  function ids() {
    try { return Object.keys(localStorage).filter(key => key.startsWith(PREFIX)).map(key => key.slice(PREFIX.length)); } catch (_) { return []; }
  }
  const stale = record => !record || !(Date.now() - record.at < MAX_AGE_MS);

  let tab = "";
  try { tab = sessionStorage.getItem(ID_KEY) || ""; } catch (_) { /* blocked */ }
  const fresh = !tab;
  const before = tab ? read(tab) : null;
  // A duplicated tab brings the id of one that is still open.
  if (fresh || (before && !before.closed && !App.native)) {
    tab = crypto.randomUUID?.() || String(Date.now()) + Math.random();
    try { sessionStorage.setItem(ID_KEY, tab); } catch (_) { /* blocked */ }
  }
  let mine = before && before.uid === account() ? before.values : {};

  function save(closed = false) {
    const uid = account();
    write(tab, uid ? { uid, at: Date.now(), ...(closed ? { closed } : {}), values: mine } : null);
  }
  if (Object.keys(mine).length) save();

  function note(key) {
    let value = null;
    try { value = sessionStorage.getItem(key); } catch (_) { /* blocked */ }
    if ((mine[key] ?? null) === value) return;
    if (value === null) delete mine[key];
    else mine[key] = value;
    save();
  }

  function leftBehind() {
    const uid = account();
    if (!uid || !(fresh || App.native)) return [];
    return ids().filter(id => id !== tab).map(id => [id, read(id)])
      .filter(([, record]) => !stale(record) && record.uid === uid && (record.closed || App.native))
      .sort(([, one], [, two]) => one.at - two.at);
  }
  function take(key) {
    const found = [];
    for (const [id, record] of leftBehind()) {
      const { [key]: value, ...values } = record.values;
      if (typeof value !== "string") continue;
      found.push({ at: record.at, value });
      write(id, { ...record, values });
    }
    return found;
  }

  // Not the open ones: their page would write them again.
  function tidy() {
    const uid = account();
    const others = [];
    for (const id of ids()) {
      const record = read(id);
      if (stale(record) || record.uid !== uid) write(id, null);
      else if (id !== tab && record.closed) others.push([id, record.at]);
    }
    others.sort((one, two) => two[1] - one[1]).slice(MOST).forEach(([id]) => write(id, null));
  }

  let owner = account();
  // Before every other listener of the account: they note what they keep after it.
  window.addEventListener("consensio:auth-state", () => {
    const uid = account();
    if (uid !== owner) mine = {};
    owner = uid;
    tidy();
  });
  window.addEventListener("pagehide", () => save(true));
  window.addEventListener("pageshow", event => { if (event.persisted) save(); });

  App.tabKeep = Object.freeze({ note, take });
})();
