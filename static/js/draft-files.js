// =====================================================================
// draft-files.js
// App.draftFiles: the files of a draft survive a reload, as its words do
// (composer-drafts.js). They lie in App.deviceStore (device-store.js), per tab
// and for seven days at most; it also takes them away on sign-out and for
// another account. Sending and removing them does it here. Never kept are a
// temporary chat's, and those from Google Drive, which were allowed for one
// message.
//
// sessionStorage holds which record is this tab's, and how much room its
// files took over the field: that room is there in the first frame, so
// the field does not grow under the reader when they arrive. A duplicated tab
// copies sessionStorage and with it the name of a record that another tab
// still uses: it takes the files over into a record of its own.
//
// Exports: window.App.draftFiles
//   seed()     the room, before the first paint (app-bootstrap.js)
//   save()     something about the drafts changed (composer-drafts.js); looked
//              at once the running change is complete
//   forget()   the drafts are gone, and their account with them
//   keepable(file)  whether a file may be kept at all
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const TAB_KEY = "consensio.draftFiles.v1";
  // `most` counts tabs; the drafts of one are limited in composer-drafts.js.
  const store = App.deviceStore.area("drafts", { most: 5, days: 7 });

  const uidNow = () => {
    const session = App.expectedSession?.();
    return session?.verified && session.uid || "";
  };
  const bar = () => document.getElementById("attachmentBar");

  function mark(value) {
    try {
      if (value) sessionStorage.setItem(TAB_KEY, JSON.stringify(value));
      else sessionStorage.removeItem(TAB_KEY);
    } catch (_) { /* without it nothing is found again */ }
  }
  let mine = null;
  try { mine = JSON.parse(sessionStorage.getItem(TAB_KEY) || "null"); } catch (_) { /* blocked or broken */ }
  if (!mine || typeof mine.tab !== "string" || mine.uid !== uidNow()) mine = null;
  // What lies there is taken up first: a save before that would lose it.
  let ready = !mine;
  let tab = mine?.tab || "";
  let written = "";
  let asked = false;
  // The chats a message went out of before their files were back.
  const sent = new Set();

  // A tab holds the lock of its record for as long as its page lives. After a
  // reload the page before may take a moment to be gone. Without an answer the
  // record counts as somebody else's: a copy too many expires, a deleted one
  // of another tab would be lost.
  const CLAIM_MS = 300;
  function claim(name) {
    return new Promise(resolve => {
      const until = new AbortController();
      setTimeout(() => until.abort(), CLAIM_MS);
      try {
        navigator.locks.request(`consens-draft-${name}`, { signal: until.signal }, () => {
          resolve(true);
          return new Promise(() => {});
        }).catch(() => resolve(false));
      } catch (_) { resolve(false); }
    });
  }

  const keepable = file => Boolean(file?.data) && !file.loading && !file.previewOnly && !file.origin;

  // Looked at once the change is complete: while one chat's draft gives way to
  // another's, its files are for a moment in neither place.
  function save() {
    if (asked) return;
    asked = true;
    queueMicrotask(() => { asked = false; compare(); });
  }
  function compare() {
    if (!ready) return;
    const drafts = (App.composerDrafts?.files() || []).map(([key, files]) => [key, files.filter(keepable)]).filter(([, files]) => files.length);
    const now = JSON.stringify(drafts.map(([key, files]) => [key, files.map(file => [file.name, file.size, file.data.length, file.data.slice(-24)])]));
    if (now === written || (!written && !drafts.length)) return;
    // At once: the page may be reloaded the moment the file stands there.
    write(drafts, now);
  }
  function write(drafts, now) {
    const uid = uidNow();
    if (!uid) return;
    written = drafts.length ? now : "";
    if (!drafts.length) {
      mark(null);
      if (tab) store.remove(tab);
      return;
    }
    if (!tab) {
      tab = crypto.randomUUID?.() || String(Date.now()) + Math.random();
      claim(tab);
    }
    const place = { uid, tab, height: bar()?.offsetHeight || 0, chat: App.composerDrafts.current() };
    // A record of another tab stays named until this tab's own lies there: a
    // reload before that finds the one before. Its own is named at once.
    let named = null;
    try { named = JSON.parse(sessionStorage.getItem(TAB_KEY) || "null"); } catch (_) { /* blocked or broken */ }
    if (!named || named.tab === tab) mark(place);
    store.put(tab, drafts.map(([key, files]) => [key, files.map(({ name, mime, size, data }) => ({ name, mime, size, data }))]))
      .then(kept => {
        if (written !== now) return;
        if (kept) mark(place);
        else if (!named) mark(null);
      });
  }

  function forget() {
    mark(null);
    ready = true;
    mine = null;
    written = "";
    release();
  }

  // --- After a reload -----------------------------------------------------------

  let reserved = false;
  function seed() {
    const node = bar();
    if (!mine || !node || !(mine.height > 0) || mine.chat !== App.composerDrafts?.current()) return;
    reserved = true;
    node.hidden = false;
    node.style.minHeight = `${Math.min(mine.height, 200)}px`;
  }
  function release() {
    if (!reserved) return;
    reserved = false;
    const node = bar();
    node.style.minHeight = "";
    if (!window.pendingAttachments?.length) node.hidden = true;
  }

  // Asked for while the page still loads, handed over once the field is there.
  const found = mine ? store.get(tab) : null;

  // A run picked up again after the reload is no message of now.
  function noteSent({ detail }) {
    if (detail?.type !== "created") return;
    const run = detail.context;
    if (run?.metadata?.unsent) sent.add(run.basis?.bookmarkId || "new");
  }

  async function restore() {
    const drafts = await found;
    window.removeEventListener("consensio:run-registry-change", noteSent);
    // Signed out, or somebody else, while it was read.
    if (ready) return;
    const uid = mine.uid;
    if (uid === uidNow() && Array.isArray(drafts)) {
      for (const [key, files] of drafts) {
        // The message went out before its files were back.
        if (sent.has(key)) continue;
        App.composerDrafts.addFiles(key, files);
      }
    }
    release();
    const before = tab;
    tab = "";
    const own = await claim(before);
    if (ready) return;
    ready = true;
    if (own) tab = before;
    // An empty record is one to clear away.
    written = "?";
    save();
  }
  if (mine) {
    window.addEventListener("consensio:run-registry-change", noteSent);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", restore, { once: true });
    else restore();
  }

  window.addEventListener("consensio:attachments-change", save);
  window.addEventListener("consensio:auth-state", event => {
    if ((event.detail?.uid || "") !== (mine?.uid || uidNow())) forget();
  });

  App.draftFiles = Object.freeze({ seed, save, forget, keepable });
})();
