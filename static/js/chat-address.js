// =====================================================================
// chat-address.js
// App.chatAddress: a chat has an address, /app#chat=<id>. A reload opens the
// chat that was being read, Back and Forward go from chat to chat, and a
// middle click opens one in a tab of its own.
//
// The id stands in the fragment on purpose: a browser sends it to no server,
// so it is in no access log and no referrer, and Umami leaves it out
// (partials/analytics.html, analytics-opt-out.js).
//
// What is on screen decides, not the address: this module follows the run
// registry and writes down what it shows. Only a load, Back, Forward and an
// address typed by hand go the other way. A temporary chat has no address,
// and neither has a first message the server does not have yet. In the
// iPhone app the address is only replaced: its own back gesture stays.
//
// In the head group after run-registry.js and before composer-drafts.js: the
// chat the address names is "opening" before anything is painted, so the
// first frame is the chat's and the field gets that chat's draft.
//
// Exports: window.App.chatAddress
//   expected()        the chat this page is about to open, "" once decided
//   of(id)            its address
//   sync({replace})   writes the address of what is on screen
//   returning()       the app itself goes back from Watches or Tasks: what
//                     is on screen counts, not the address it comes back to.
//                     returning(false): a page was opened before that step
//                     arrived, which a browser may drop for the new entry
//   onward(id)        from a project's page into a chat of it, "" for one that
//                     only begins: a step after that page, not in its place
//   leftForPage()     opens the chat a project's page was opened from, true
//                     where another one was only laid behind that page
//   further()         where the entry of a page stands that is opened now
//   afterSignIn(id)   a chat asked for while nobody is signed in (a tap on a
//                     notification): it opens once somebody is
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const PATH = "/app";
  const PREFIX = "#chat=";
  const ID = /^[\w-]{1,200}$/;
  const registry = () => App.runRegistry;

  // "": no chat. null: a fragment of somebody else (#q=, #connect, #signin=).
  function read(hash = window.location.hash) {
    if (!hash || hash === "#") return "";
    if (!hash.startsWith(PREFIX)) return null;
    const id = hash.slice(PREFIX.length);
    return ID.test(id) ? id : "";
  }
  const of = id => PATH + (ID.test(id || "") ? PREFIX + id : "");
  const inChat = () => window.location.pathname === PATH;

  // The chat that loads counts already, so that Back leaves it for the one
  // before. Undefined while it is not decided: a first message is still on
  // its way to the server.
  function shown() {
    const runs = registry();
    if (!runs) return undefined;
    if (runs.opening()) return runs.opening();
    const run = runs.visible();
    if (!run) {
      const chosen = runs.getSelectedConversationIdentity();
      return chosen?.temporary ? "" : chosen?.bookmarkId || "";
    }
    if (run.config?.temporary || run.bookmark.released) return "";
    const saved = run.basis?.bookmarkId
      || (run.config?.executionMode === "agent" ? !run.metadata?.unsent : run.bookmark.uiReady);
    return saved ? run.bookmark.id : undefined;
  }

  // Only a notification that started this page may ask for a helper.
  // Remove its single-use target before history and drafts read the chat.
  const link = inChat() && /^#chat=([\w-]{1,200})&question=([a-f0-9]{32})$/.exec(window.location.hash);
  // The first entry is counted too, so that a step back to it is known as one.
  let here = Number(window.history.state?.chatStep) || 0;
  // The same with the pages in between, which are no steps from chat to chat.
  let at = Number(window.history.state?.at) || 0;
  if (link) write(link[1], true);
  if (inChat()) count(here);
  const session = App.expectedSession?.();
  let expected = inChat() && session?.verified ? read() || "" : "";
  // What the address was last written or read for.
  let known = expected;
  let settled = !expected;
  let undone = false;
  let comesBack = false;
  // The count of choices (run-registry.js) when a step ended at what is on
  // screen anyway: back from Watches or Tasks to the entry under them, or to a
  // chat that did not open. Until the next choice nobody goes anywhere, so an
  // address that comes only now (a first message has reached the server)
  // belongs to this entry.
  let stands = -1;
  // The chat whose address was added while it still loads.
  let ahead = "";

  // An entry the page did not write itself (the load, an address typed by hand,
  // the chat behind a page that was loaded at its own address) gets its step.
  function count(step) {
    if (window.history.state?.chatStep !== undefined) return;
    at += step === here ? 0 : 1;
    try { window.history.replaceState({ ...window.history.state, chatStep: step, at }, ""); } catch (_) { /* see write */ }
  }

  function write(id, replace) {
    const url = PATH + window.location.search + (id ? PREFIX + id : "");
    const step = Number(window.history.state?.chatStep) || 0;
    try {
      if (replace) window.history.replaceState({ ...window.history.state, chatStep: step }, "", url);
      // The page Limits has left this entry to the next one (sidebar-quota.js).
      else if (window.history.state?.spare) window.history.replaceState({ chatStep: step + 1, at: further() }, "", url);
      else window.history.pushState({ chatStep: step + 1, at: further() }, "", url);
    } catch (_) { /* without a History API the chats still open */ }
    here = replace ? step : step + 1;
  }

  function further() {
    at += 1;
    return at;
  }

  let begins = -1;   // the step of an entry whose chat has no address yet
  function onward(id) {
    // The entry of a page has no step of its own.
    here += 1;
    try { window.history.pushState({ chatStep: here, at: further() }, "", PATH + (id ? PREFIX + id : "")); } catch (_) { /* see write */ }
    known = id;
    comesBack = false;
    settled = true;
    if (!id) begins = here;
    else if (shown() !== id) ahead = id;
  }

  function sync({ replace = false } = {}) {
    // While a choice is still asked for, neither the address it came from
    // nor what is on screen says where the reader will be.
    // The entry of the page Limits is none of a chat's: sidebar-quota.js asks again after it.
    if (!settled || comesBack || !inChat() || registry().seeking() || window.history.state?.limits) return;
    const id = shown();
    const now = read();
    if (!registry().opening()) ahead = "";
    if (id === undefined || now === null) return;
    const left = known;
    known = id;
    if (now === id && !(id === "" && window.location.hash)) return;
    const native = document.documentElement.matches(".native-chat, .native-tabs-ready");
    // The same chat again (its address was lost under Watches), one that is
    // gone, or one that stood there already: no step to go back to, and a new
    // entry would cut off what Forward still leads to.
    const replaces = replace || native || (begins === here && !now) || stands === registry().intent() || left === id || registry().isBlocked(left);
    write(id, replaces);
    ahead = !replaces && registry().opening() === id ? id : "";
  }

  // ---- The address decides: a load, Back, Forward ---------------------------

  function toStart() {
    if (registry().opening() || registry().visible() || registry().getSelectedConversationIdentity()) document.getElementById("newRunButton")?.click();
    else registry().stay();
  }

  const OWN_WINDOWS = ".memory-edit-backdrop:not([hidden]), .agent-google-overlay:not([hidden])";
  // What lies over the chat goes first, one step at a time.
  function closeTop() {
    if (App.popover?.anyOpen?.()) { App.popover.closeAll(); return true; }
    const dialog = [...document.querySelectorAll("dialog[open]:not(.is-docked)")].pop();
    if (dialog) {
      if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) App.modalDialog?.close?.(dialog);
      return true;
    }
    // The app's own windows close as their Escape does: one that is saving
    // stays, and so does the chat under it.
    const own = [...document.querySelectorAll(OWN_WINDOWS)].pop();
    if (own) {
      (own.querySelector('[role="dialog"]') || own).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      return true;
    }
    if (App.connectPanel?.stepBack?.()) return true;
    if (document.querySelector(".sidebar.active")) { App.chatScroll?.closeMenu?.(); return true; }
    return false;
  }

  // Behind a project's page stands its own chat, which nobody chose (project-page.js): back from the page leads to the
  // chat it was opened from, with the address that one has.
  function leftForPage() {
    const before = App.projectPage?.before?.() ?? null;
    if (before === null || before === shown()) return false;
    known = read() || "";
    if (!before) toStart();
    else window.openBookmark?.(before, { quiet: true });
    return true;
  }

  window.addEventListener("popstate", event => {
    const from = at;
    if (event.state?.at !== undefined) ({ at } = event.state);
    if (undone) { undone = false; return; }
    // An address typed by hand is an entry of its own after this one, and the
    // same address again takes its place. There is no step to undo.
    const typed = inChat() && event.state?.chatStep === undefined;
    if (typed) count(read() === known ? here : here + 1);
    const step = Number(window.history.state?.chatStep) || 0;
    const by = typed || !inChat() ? 0 : step - here;
    if (comesBack) { comesBack = false; if (inChat()) here = step; if (!inChat() || !leftForPage()) sync(); return; }
    const id = inChat() ? read() : null;
    if (id === null) {
      if (inChat()) here = step;
      return;
    }
    if (!settled && !begun && !registry().awaited()) {
      // The chat of the load is not asked for yet: this one takes its place.
      here = step;
      if (id) { expected = known = id; registry().beginOpening(id); }
      else { known = ""; giveUp(); }
      return;
    }
    // From here on the address says what is wanted, not the load.
    settled = true;
    expected = "";
    if (id !== known && by && closeTop()) {
      undone = true;
      window.history.go(from - at || -by);
      return;
    }
    // Back from Watches or Tasks to the entry it was opened from: what is on
    // screen counts, which may have got its address only meanwhile.
    if (!by && !typed) {
      if (leftForPage()) return;
      stands = registry().intent();
      sync({ replace: true });
      return;
    }
    here = step;
    ahead = "";
    if (id === known && shown() === id && !registry().opening()) { registry().stay(); return; }
    known = id;
    if (!id) toStart();
    // One that does not open gives its address back (opening-failed).
    else if (window.openBookmark) window.openBookmark(id, { quiet: true });
    else sync({ replace: true });
  });

  window.addEventListener("consensio:run-registry-change", event => {
    const type = event.detail?.type;
    // Something chosen before the chat of the load was asked for: that one is
    // over. A session that ends ("cleared") goes through giveUp().
    if (!settled && !begun && ["opening", "visible-cleared", "created", "visible", "saved-view"].includes(type)
      && registry().opening() !== expected) {
      settled = true;
      expected = "";
    }
    if (type === "cleared") sync({ replace: true });
    // It could not be opened, and the chat before stands there again: its
    // entry is still the one before.
    else if (type === "opening-failed" && ahead && ahead === read()) {
      ahead = "";
      comesBack = true;
      window.history.back();
    }
    // Several changes made together are one step. A chat that did not open is
    // none: a new entry would cut off those Forward still leads to.
    else {
      if (type === "opening-failed" && read() && shown() === undefined) stands = registry().intent();
      queueMicrotask(() => sync({ replace: type === "opening-failed" }));
    }
  });

  // ---- The load ---------------------------------------------------------------

  // Nobody signed in, another account, a chat that is gone: the start screen,
  // without a word, and a clean address.
  function giveUp() {
    if (settled) return;
    settled = true;
    expected = "";
    // What app-bootstrap.js painted for the chat.
    document.querySelectorAll(".container > .thread-opening").forEach(block => block.remove());
    document.body.classList.remove("chat-opening");
    document.body.classList.add("is-hero");
    window.syncHeroResponseAccess?.();
    registry().failOpening();
    sync({ replace: true });
  }
  // Another chat, or a new one, was chosen before this one could open.
  const left = id => registry().opening() ? registry().opening() !== id : shown() !== "" || document.body.classList.contains("is-hero");
  async function begin() {
    const state = window.__consensioAuthState;
    if (settled || begun || !loaded) return;
    if (!state?.known) {
      // A saved copy cannot confirm which helper still waits or whose account it is.
      if (link) return;
      // A chat this browser has kept (kept-chats.js) need not wait until
      // Firebase has said who is signed in; if it is nobody, the page leaves it.
      if (!App.authState?.expecting || !await App.keptChats?.view(expected)) return;
      if (settled || begun) return;
      if (window.__consensioAuthState?.known) { begin(); return; }
    }
    begun = true;
    if (state?.known && !state.uid) { afterSignIn(expected); giveUp(); return; }
    const id = expected;
    expected = "";
    if (!left(id) && await window.openBookmark?.(id, { quiet: true, unasked: true }) === false && shown() === "") { giveUp(); return; }
    settled = true;
    sync();
    if (link && link[1] === id && shown() === id && state?.uid && state.uid === session?.uid && state.uid === window.__consensioAuthState?.uid) {
      App.connectPanel?.openQuestion?.(id, link[2]);
    }
  }
  // Only the id is kept, in this tab: a chat of somebody else stays closed for
  // whoever signs in. In the store because Google's sign-in may leave the page.
  const WANTED_KEY = "consensio.chatAfterSignIn";
  const WANTED_MS = 60 * 60 * 1000;
  function afterSignIn(id) {
    if (!ID.test(id || "")) return;
    try { window.sessionStorage.setItem(WANTED_KEY, JSON.stringify({ id, at: Date.now() })); } catch (_) { /* private mode */ }
  }
  function openWanted() {
    if (!loaded || !window.__consensioAuthState?.uid) return;
    let wanted = null;
    try {
      wanted = JSON.parse(window.sessionStorage.getItem(WANTED_KEY) || "null");
      window.sessionStorage.removeItem(WANTED_KEY);
    } catch (_) { return; }
    // A question typed before signing in, or another chat, comes first.
    if (!wanted || !(Date.now() - wanted.at < WANTED_MS) || !inChat() || expected || shown() !== ""
      || document.getElementById("questionInput")?.value.trim()) return;
    window.openBookmark?.(wanted.id, { quiet: true, unasked: true });
  }
  window.addEventListener("consensio:auth-state", () => setTimeout(openWanted, 0));

  let loaded = false, begun = false;
  if (inChat() && read() && !expected) {
    afterSignIn(read());
    write("", true);
  }
  if (expected) {
    registry().beginOpening(expected);
    window.addEventListener("consensio:auth-state", () => setTimeout(begin, 0));
    window.addEventListener("consensio:auth-unavailable", giveUp);
  }
  // The page's modules are there and app-init.js has run.
  document.addEventListener("DOMContentLoaded", () => setTimeout(() => { loaded = true; begin(); openWanted(); }, 0));

  // ---- A tab of its own ---------------------------------------------------------

  const rowOf = event => event.target.closest?.("#bookmarksContainer .bookmark[data-id]:not(.is-pending, .is-deleting, .is-renaming)");
  // A middle press would start the browser's scrolling instead (Windows).
  document.addEventListener("mousedown", event => {
    if (event.button === 1 && rowOf(event)) event.preventDefault();
  });
  document.addEventListener("auxclick", event => {
    const row = event.button === 1 && rowOf(event);
    if (!row) return;
    event.preventDefault();
    openTab(row.dataset.id);
  });
  function openTab(id) { window.open(of(id), "_blank", "noopener"); }

  // Asked for from outside: a page loaded at its own address has just made its
  // entry the chat's.
  function syncEntry(options) {
    if (inChat()) count(here);
    sync(options);
  }

  App.chatAddress = Object.freeze({ expected: () => expected, of, sync: syncEntry, onward, leftForPage, further, openTab, afterSignIn, returning: (on = true) => { comesBack = on; } });
})();
