// =====================================================================
// draft-files.js
// App.draftFiles: the files of a draft survive a reload, as its words do
// (composer-drafts.js). They are too large for sessionStorage and lie in
// this browser's IndexedDB: per tab, for the account that attached them, for
// seven days at most. Sending, removing, signing out and another account take
// them away; never kept are a temporary chat's, and those from Google Drive,
// which were allowed for one message.
//
// sessionStorage holds which record is this tab's, and how much room its
// files took over the field: that room is there in the first frame, so
// the field does not grow under the reader when they arrive.
//
// Exports: window.App.draftFiles
//   seed()     the room, before the first paint (app-bootstrap.js)
//   save()     something about the drafts changed (composer-drafts.js)
//   forget()   nothing of anybody stays
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const DB = "consens-drafts";
  const STORE = "files";
  const TAB_KEY = "consensio.draftFiles.v1";
  const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
  // Records of tabs that are gone; the drafts themselves are limited in
  // composer-drafts.js.
  const MAX_TABS = 4;
  const SAVE_AFTER_MS = 250;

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
  let timer = 0;
  let sent = false;
  // One after the other, so that the last word is the last write.
  let line = Promise.resolve();

  function store(mode, work) {
    return new Promise((resolve, reject) => {
      const opening = window.indexedDB.open(DB, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onerror = opening.onblocked = () => reject(opening.error || new Error("No storage"));
      opening.onsuccess = () => {
        const db = opening.result;
        const deal = db.transaction(STORE, mode);
        let result;
        work(deal.objectStore(STORE), value => { result = value; });
        deal.oncomplete = () => { db.close(); resolve(result); };
        deal.onerror = deal.onabort = () => { db.close(); reject(deal.error || new Error("No storage")); };
      };
    });
  }
  function next(work) {
    line = line.then(work).catch(() => { /* blocked or full: the files last as long as the page */ });
    return line;
  }

  // Keys are [uid, tab, time]: what to clear away shows without reading a file.
  function clean(all, keys, uid, own) {
    const others = keys.filter(([owner, name, at]) => {
      const goes = owner !== uid || name === own || Date.now() - at > KEEP_MS;
      if (goes) all.delete([owner, name, at]);
      return !goes;
    }).sort((a, b) => b[2] - a[2]);
    others.slice(MAX_TABS).forEach(key => all.delete(key));
  }

  const keepable = file => Boolean(file?.data) && !file.loading && !file.previewOnly && !file.origin;

  function save() {
    clearTimeout(timer);
    if (!ready) return;
    const drafts = (App.composerDrafts?.files() || []).map(([key, files]) => [key, files.filter(keepable)]).filter(([, files]) => files.length);
    const now = JSON.stringify(drafts.map(([key, files]) => [key, files.map(file => [file.name, file.size, file.data.length, file.data.slice(-24)])]));
    // A removed or sent file goes at once.
    if (now === written || (!written && !drafts.length)) return;
    if (drafts.length && now.length > written.length) timer = setTimeout(write, SAVE_AFTER_MS, drafts, now);
    else write(drafts, now);
  }
  function write(drafts, now) {
    const uid = uidNow();
    if (!uid) return;
    written = drafts.length ? now : "";
    tab ||= crypto.randomUUID?.() || String(Date.now()) + Math.random();
    const own = tab;
    mark(drafts.length ? { uid, tab, height: bar()?.offsetHeight || 0, chat: App.composerDrafts.current() } : null);
    const plain = drafts.map(([key, files]) => [key, files.map(({ name, mime, size, data }) => ({ name, mime, size, data }))]);
    next(() => store("readwrite", all => {
      const keys = all.getAllKeys();
      keys.onsuccess = () => {
        clean(all, keys.result, uid, own);
        if (plain.length) all.put(plain, [uid, own, Date.now()]);
      };
    }));
  }

  function forget() {
    clearTimeout(timer);
    mark(null);
    ready = true;
    mine = null;
    written = "";
    release();
    next(() => store("readwrite", all => { all.clear(); }));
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
  const found = !mine ? null : store("readonly", (all, give) => {
    const keys = all.getAllKeys();
    keys.onsuccess = () => {
      const key = keys.result.filter(([owner, name, at]) => owner === mine.uid && name === tab && Date.now() - at <= KEEP_MS).sort((a, b) => b[2] - a[2])[0];
      if (!key) return;
      const asked = all.get(key);
      asked.onsuccess = () => give(asked.result);
    };
  }).catch(() => null);

  async function restore() {
    const drafts = await found;
    // Signed out, or somebody else, while it was read.
    if (ready) return;
    ready = true;
    const uid = mine.uid;
    if (uid === uidNow() && Array.isArray(drafts)) {
      for (const [key, files] of drafts) {
        // The message went out before its files were back.
        if (sent && key === mine.chat) continue;
        App.composerDrafts.addFiles(key, files);
      }
    }
    release();
    // An empty record is one to clear away.
    written = "?";
    save();
  }
  if (mine) {
    // A run picked up again after the reload is no message of now.
    window.addEventListener("consensio:run-registry-change", event => {
      if (event.detail?.type === "created" && event.detail.context?.metadata.unsent) sent = true;
    });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", restore, { once: true });
    else restore();
  }

  window.addEventListener("consensio:attachments-change", save);
  window.addEventListener("consensio:auth-state", event => {
    const state = event.detail;
    if (state?.known === false) return;
    const uid = state?.uid || "";
    if (!uid || (mine && mine.uid !== uid)) { forget(); return; }
    next(() => store("readwrite", all => {
      const keys = all.getAllKeys();
      keys.onsuccess = () => clean(all, keys.result, uid, "");
    }));
  });

  App.draftFiles = Object.freeze({ seed, save, forget });
})();
