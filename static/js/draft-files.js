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
//   flush()    whether a reload can recover the current attachments
//   forget()   the drafts are gone, and their account with them
//   keepable(file)  whether a file may be kept at all
//   identity(file)  the attachment instance, shared with the queue, never uploaded
//   restoring       while files are on their way into the trays
//   drop(key)       ignore a chat deleted while the files were being read
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const TAB_KEY = "consensio.draftFiles.v1";
  // `most` counts tabs; the drafts of one are limited in composer-drafts.js.
  const DAYS = 7;
  const store = App.deviceStore.area("drafts", { most: 5, days: DAYS });

  const { uidNow } = App.composerDrafts;
  const bar = () => document.getElementById("attachmentBar");

  function mark(value) {
    try {
      if (value) sessionStorage.setItem(TAB_KEY, JSON.stringify(value));
      else sessionStorage.removeItem(TAB_KEY);
    } catch (_) { /* without it nothing is found again */ }
    App.tabKeep?.note(TAB_KEY);
  }
  function marker() {
    try { return JSON.parse(sessionStorage.getItem(TAB_KEY) || "null"); } catch (_) { return null; }
  }
  // A closed tab leaves its files to the next one, as its words (tab-keep.js).
  const left = App.tabKeep?.take(TAB_KEY).pop();
  if (left && !marker()) {
    try { mark(JSON.parse(left.value)); } catch (_) { /* broken */ }
  }
  let mine = marker();
  if (!mine || typeof mine.tab !== "string" || mine.uid !== uidNow()) mine = null;
  // What lies there is taken up first: a save before that would lose it.
  let ready = !mine;
  let tab = mine?.tab || "";
  let written = "";
  let asked = false;
  // Chats deleted or sent from before their files were back.
  const skipped = new Set();

  // A competing tab needs its own record immediately: a removal may be
  // followed by a reload as soon as the chips appear.
  function claim(name, mode = "exclusive", wait = false) {
    return new Promise(resolve => {
      try {
        const options = wait ? { mode, signal: AbortSignal.timeout(300) } : { mode, ifAvailable: true };
        const done = navigator.locks.request(name, options, lock => {
          if (!lock) return resolve(null);
          return new Promise(unlock => resolve(() => { unlock(); return done; }));
        });
        done.catch(() => resolve(null));
      } catch (_) { resolve(null); }
    });
  }
  const OWNER = "consens-draft-";
  const ownerLock = name => OWNER + name;

  // Two pages can start with the same marker and read at very different
  // times. A copy still waiting for its read borrows the original snapshot.
  // The faster page must leave that record to it, even if it won ownership.
  async function read(name) {
    const readers = `consens-draft-read:${name}`;
    const pending = store.get(name);
    let releaseOwner = await claim(ownerLock(name));
    const releaseReader = releaseOwner ? null : await claim(readers, "shared");
    const drafts = await pending;
    if (releaseReader) {
      await releaseReader();
      // During a reload the previous document may still be releasing its lock.
      const reload = window.performance?.getEntriesByType?.("navigation")?.[0]?.type === "reload";
      releaseOwner = await claim(ownerLock(name), "exclusive", reload);
    }
    if (!releaseOwner) return { drafts };
    const exclusive = await claim(readers);
    if (!exclusive) {
      await releaseOwner();
      return { drafts };
    }
    await exclusive();
    return { drafts, releaseOwner };
  }

  // Repeated overlaps can leave several old copies among the five records.
  // This snapshot only ranks evictions. It never grants ownership.
  async function activeTabs() {
    try {
      const { held } = await navigator.locks.query();
      return new Set(held.map(lock => lock.name).filter(name => name.startsWith(OWNER))
        .map(name => name.slice(OWNER.length)));
    } catch (_) { return null; }
  }

  const keepable = file => Boolean(file?.data) && !file.loading && !file.previewOnly && !file.origin;

  // Same name and even the same bytes can be another attachment. A change to
  // a different draft renews the tab record, never the age of an individual file.
  const identities = new WeakMap();
  function identity(file) {
    let own = identities.get(file);
    if (!own || own.data !== file.data || own.name !== file.name) {
      own = { id: crypto.randomUUID?.() || String(Date.now()) + Math.random(),
        expires: Date.now() + DAYS * 86400000, data: file.data, name: file.name };
      identities.set(file, own);
    }
    return own.id;
  }
  function stored(file) {
    const { name, mime, size, data, markup, passage } = file;
    const id = identity(file);
    return { name, mime, size, data, ...(markup && { markup }), ...(passage && { passage }), id, expires: identities.get(file).expires };
  }
  function restored({ name, mime, size, data, markup, passage, id, expires }) {
    if (expires !== undefined && !(expires > Date.now())) return null;
    const file = { name, mime, size, data, ...(markup && { markup }), ...(passage && { passage }) };
    if (typeof id === "string" && id && Number.isFinite(expires)) identities.set(file, { id, expires, name, data });
    return file;
  }

  // Looked at once the change is complete: while one chat's draft gives way to
  // another's, its files are for a moment in neither place.
  function save() {
    if (asked) return;
    asked = true;
    queueMicrotask(() => { asked = false; compare(); });
  }
  const live = file => keepable(file) && (!identities.has(file) || identities.get(file).expires > Date.now());
  const signature = (drafts, id) => JSON.stringify(drafts.map(([key, files]) => [key, files.map(id)]));
  function compare() {
    if (!ready) return;
    const drafts = (App.composerDrafts?.files() || []).map(([key, files]) => [key, files.filter(live)]).filter(([, files]) => files.length);
    const now = signature(drafts, identity);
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
    const active = !tab ? activeTabs() : null;
    if (!tab) {
      tab = crypto.randomUUID?.() || String(Date.now()) + Math.random();
      claim(ownerLock(tab));
    }
    const place = { uid, tab, height: bar()?.offsetHeight || 0, chat: App.composerDrafts.current() };
    // A record of another tab stays named until this tab's own lies there: a
    // reload before that finds the one before. Its own is named at once.
    const named = marker();
    if (!named || named.tab === tab) mark(place);
    store.put(tab, drafts.map(([key, files]) => [key, files.map(stored)]), active)
      .then(kept => {
        if (written !== now || tab !== place.tab || uidNow() !== uid) return;
        if (kept) mark(place);
        else if (!named) mark(null);
        if (!kept || marker()?.tab !== tab) {
          App.showPopup?.("The files in your draft couldn’t be saved on this device. Send them before you close consens.io.");
        }
      });
  }

  async function flush() {
    if (!ready) return false;
    const uid = uidNow();
    const drafts = App.composerDrafts.files();
    if (!drafts.length) return !marker();
    if (!uid || App.deviceStore.account() !== uid || drafts.some(([, files]) => !files.every(live))) return false;
    compare();
    // A name alone proves neither that the write finished nor that another
    // tab hasn't displaced this record. The read queues behind pending writes.
    const record = await store.get(tab);
    const named = marker();
    if (uidNow() !== uid || named?.uid !== uid || named.tab !== tab || !Array.isArray(record)) return false;
    const current = App.composerDrafts.files();
    return current.every(([, files]) => files.every(live))
      && signature(current, identity) === signature(record, file => file.expires > Date.now() && file.id);
  }

  function forget() {
    mark(null);
    // A copy must never reuse the source identifier before ownership is known.
    if (!ready) tab = "";
    ready = true;
    mine = null;
    restoring = null;
    finish?.();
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
  const found = mine ? read(tab) : null;

  // A run picked up again after the reload is no message of now.
  function noteSent({ detail }) {
    if (detail?.type !== "created") return;
    const run = detail.context;
    if (run?.metadata?.unsent) skipped.add(run.basis?.bookmarkId || "new");
  }

  const delivered = new Map();
  let finish;
  let restoring = mine ? new Promise(resolve => { finish = resolve; }) : null;
  async function restore() {
    const { drafts, releaseOwner } = await found;
    window.removeEventListener("consensio:run-registry-change", noteSent);
    // Signed out, or somebody else, while it was read.
    if (ready) { releaseOwner?.(); return; }
    if (!releaseOwner) tab = "";
    const uid = mine.uid;
    if (uid === uidNow() && Array.isArray(drafts)) {
      for (const entry of drafts) {
        if (!Array.isArray(entry)) continue;
        const [key, files] = entry;
        if (typeof key !== "string" || skipped.has(key) || !Array.isArray(files)) continue;
        const back = files.filter(file => keepable(file) && !delivered.get(key)?.has(`id:${file.id}`)).map(restored).filter(Boolean);
        if (back.length) App.composerDrafts.addFiles(key, back);
      }
    }
    delivered.clear();
    ready = true;
    // An empty record is one to clear away.
    written = "?";
    save();
    restoring = null;
    finish();
    release();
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

  App.draftFiles = Object.freeze({ seed, save, flush, forget, keepable, identity,
    copy: file => restored(stored(file)),
    // The receipt can precede the read of this tab's file store.
    skipDelivered(key, ids) {
      if (restoring) delivered.set(key, new Set([...(delivered.get(key) || []), ...ids]));
    },
    get restoring() { return restoring; },
    drop(key) { if (restoring) skipped.add(key); },
  });
})();
