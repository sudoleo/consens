// =====================================================================
// archive-count.js
// App.archiveCount: how many chats "Archived chats" holds, as a number at
// that row in the account menu and in Settings (every [data-archive-count]
// with an .archive-count inside). It counts what the dialog lists: the chats
// at consens (GET /bookmarks/archived/count, one aggregation, no document
// read) and those on the user's connected computers (connect-archive.js).
//
// Asked for when one of the rows is looked at, never at the start of the
// app. From then on this page counts along: what it settles, brings back or
// deletes itself, and what the account's other devices do (account-line.js).
// What it cannot know for certain (`doubt`), or has not asked for KEEP_MS,
// is asked again with the next look, while the number it has stands.
//
//   show()               a row is on screen
//   mark(ids, archived)  these went into the archive, or left it
//   heard(id, archived)  the same from elsewhere, also said of a chat that
//                        never was in it
//   exact(ids)           the dialog has the whole archive
//   doubt()
//   reset()              logout, another account
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEEP_MS = 5 * 60000;
  // A computer that takes longer joins the number once it has answered.
  const PATIENCE_MS = 3000;

  let owner = "";
  let count = null;    // null: not known, and nothing is shown
  let askedAt = 0;     // 0: ask with the next look
  let run = 0;         // a newer question, or a logout, ends an older one
  let asking = false;
  // What this page knows of single chats: the word of its own change comes
  // back over the account's line and must not count twice.
  let known = new Map();

  const uid = () => window.auth?.currentUser?.uid || "";

  function clear() {
    run += 1;
    asking = false;
    owner = "";
    count = null;
    askedAt = 0;
    known = new Map();
  }

  function claim() {
    const now = uid();
    if (now !== owner) { clear(); owner = now; }
    return Boolean(now);
  }

  function draw() {
    const text = count ? App.format?.number?.(count) ?? String(count) : "";
    document.querySelectorAll("[data-archive-count]").forEach(row => {
      const node = row.querySelector(".archive-count");
      if (!node) return;
      node.textContent = text;
      node.classList.toggle("is-shown", Boolean(text));
      row.classList.toggle("has-count", Boolean(text));
      if (text) row.setAttribute("aria-label", App.t("Archived chats, {n}", { n: text }));
      else row.removeAttribute("aria-label");
    });
  }

  function set(value) {
    count = Math.max(0, value);
    draw();
  }

  async function atConsens(user) {
    const response = await fetch("/bookmarks/archived/count", { headers: { Authorization: `Bearer ${await user.getIdToken(false)}` } });
    const found = response.ok ? (await response.json()).count : null;
    if (!Number.isInteger(found)) throw new Error(`Request failed (${response.status})`);
    return found;
  }

  async function onComputers() {
    const ids = new Set();
    // One that does not answer is missing in the dialog as well.
    try { await App.connectArchive?.load(chats => chats.forEach(chat => ids.add(chat.id))); } catch (_) { /* counted without it */ }
    return ids.size;
  }

  async function ask() {
    const mine = run += 1;
    asking = true;
    askedAt = Date.now();
    const theirs = onComputers();
    try {
      const here = await atConsens(window.auth.currentUser);
      let timer = 0;
      const early = await Promise.race([theirs, new Promise(resolve => { timer = setTimeout(resolve, PATIENCE_MS, null); })]);
      clearTimeout(timer);
      if (mine !== run || uid() !== owner) return;
      set(here + (early ?? 0));
      if (early !== null) return;
      const late = await theirs;
      if (mine === run && uid() === owner) set(here + late);
    } catch (error) {
      if (mine !== run) return;
      askedAt = 0;
      console.warn("Archived chats could not be counted:", error);
    } finally {
      if (mine === run) asking = false;
    }
  }

  function show() {
    const signedIn = claim();
    draw();
    if (signedIn && (!askedAt || Date.now() - askedAt > KEEP_MS)) ask();
  }

  function mark(ids, archived) {
    if (!claim()) return;
    const moved = ids.filter(id => known.get(id) !== archived);
    if (!moved.length) return;
    moved.forEach(id => known.set(id, archived));
    if (count !== null) set(count + (archived ? moved.length : -moved.length));
    // The answer under way may have been counted before this or after it.
    if (asking) ask();
  }

  function heard(id, archived) {
    if (!claim()) return;
    if (known.has(id)) mark([id], archived);
    else if (archived || !(window.bookmarksData || []).some(chat => chat?.id === id)) askedAt = 0;
  }

  function exact(ids) {
    if (!claim()) return;
    run += 1;
    asking = false;
    askedAt = Date.now();
    known = new Map(ids.map(id => [id, true]));
    set(ids.length);
  }

  function doubt() {
    askedAt = 0;
  }

  function reset() {
    clear();
    draw();
  }

  window.addEventListener("consensio:computer-changed", doubt);

  App.archiveCount = Object.freeze({ show, mark, heard, exact, doubt, reset });
})();
