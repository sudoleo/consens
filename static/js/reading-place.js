// =====================================================================
// reading-place.js
// App.readingPlace: a chat opens again where it was being read, also after a
// reload. A chat with something new since then, and one that was never read
// here, opens at its newest question (chat-scroll.js opened()). While its
// answer is being written it opens at the end instead, unless the reader had
// gone further up in it.
//
// A place is the turn at the top of the window and how far it stands from
// there: a pixel offset alone would miss once an answer above folds or a
// picture loads. Kept per tab, for the account that was reading. Only the
// ids of chats and turns are stored, never their text.
//
// Exports: window.App.readingPlace
//   leaving(id)   another chat (id) is about to be drawn over this one
//   aside(on)     Watches or Tasks cover the chat (on), or give it back
//   turnOf(id, last)  the turn the chat was left at, if `last` is still its newest
//   take({running})  where the chat on screen stood, once: a function giving
//                 the scroll offset, or null. `running`: its answer is still
//                 being written, also where no run on this page says so yet
//   wasWriting()  the page was reloaded just now while the answer of the chat
//                 on screen was being written: until its run is found again,
//                 nothing else says so
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consens.readingPlaces";
  const KEEP = 40;
  // A tab brought back later than this has not just been reloaded.
  const RELOAD_MS = 60000;
  const TURNS = ".container [data-turn-key]";
  const registry = () => App.runRegistry;
  const uid = () => App.authState?.uid || window.__consensioAuthState?.uid || "";

  let places = new Map();
  try {
    places = new Map(JSON.parse(sessionStorage.getItem(KEY) || "[]"));
    sessionStorage.removeItem(KEY);
  } catch (_) { /* no storage: the places of this page alone */ }
  // The chat that is drawn, its run, and whether another page covers it.
  let current = "", run = "", covered = false;

  function onScreen() {
    const runs = registry();
    if (!runs || runs.opening?.()) return "";
    const live = runs.visible();
    if (live) return live.config?.temporary ? "" : live.basis?.bookmarkId || live.bookmark?.id || "";
    const chosen = runs.getSelectedConversationIdentity?.();
    return chosen?.temporary ? "" : chosen?.bookmarkId || "";
  }
  // The first part of thread-history.js turnKey: the rest of the key changes
  // while a finished answer is still being checked.
  function idOf(turn) {
    if (turn.dataset.turnId) return turn.dataset.turnId;
    try { return String(JSON.parse(turn.dataset.turnKey)[0] || ""); } catch (_) { return ""; }
  }
  // What tells a new answer: the newest turn, and whether one is on its way.
  function newest(turns = document.querySelectorAll(TURNS)) {
    return `${turns.length ? idOf(turns[turns.length - 1]) : ""}|${run && registry()?.isExecuting?.(run) ? "writing" : ""}`;
  }

  function save() {
    if (!current || !uid() || covered || document.body.classList.contains("is-hero")) return;
    const top = document.querySelector(".app-mobile-header")?.getBoundingClientRect().bottom || 0;
    const turns = document.querySelectorAll(TURNS);
    const place = { uid: uid(), newest: newest(turns), y: Math.round(window.scrollY), end: Boolean(App.chatScroll?.atEnd?.()) };
    for (const turn of turns) {
      if (!turn.getClientRects().length) continue;
      const rect = turn.getBoundingClientRect();
      if (rect.bottom <= top) continue;
      place.turn = idOf(turn);
      place.offset = Math.round(rect.top);
      break;
    }
    places.delete(current);
    places.set(current, place);
    if (places.size > KEEP) places.delete(places.keys().next().value);
  }

  // Where the chat was left, if it still opens there: with nothing newer than
  // `last`, the newest of its turns that are kept.
  function turnOf(id, last) {
    const place = places.get(id);
    return place?.turn && place.uid === uid() && place.newest === `${last?.turn_id || last?.id || ""}|` ? place.turn : "";
  }

  function topOf(place) {
    if (place.turn) App.followup?.stand?.(place.turn);
    const turn = place.turn && [...document.querySelectorAll(TURNS)].find(node => idOf(node) === place.turn);
    if (turn && turn.getClientRects().length) return window.scrollY + turn.getBoundingClientRect().top - place.offset;
    return place.y;
  }

  function wasWriting() {
    const place = places.get(onScreen());
    return Boolean(place?.reloaded && place.uid === uid() && place.newest.endsWith("|writing")
      && Date.now() - place.reloaded < RELOAD_MS);
  }

  function take({ running = false } = {}) {
    const id = onScreen();
    const place = id && places.get(id);
    covered = false;
    if (!place) return null;
    places.delete(id);
    if (place.uid !== uid()) return null;
    // A reload names the running turn anew: that it goes on says enough.
    const writing = place.newest.endsWith("|writing");
    if (running && writing) return place.end === false ? () => topOf(place) : null;
    return place.newest === newest() ? () => topOf(place) : null;
  }

  function leaving(id) {
    if (!current || id === current) return;
    save();
    current = "";
    covered = false;
  }
  function aside(on) {
    if (on) save();
    else places.delete(current);
    covered = on;
  }

  // The event comes before the page changes; where a chat is drawn first
  // (firebase.js openBookmark), leaving() has been called already.
  window.addEventListener("consensio:run-registry-change", () => {
    const id = onScreen();
    if (id !== current) {
      // The registry is already with the next chat, `run` is still this one's.
      save();
      current = id;
      // The project can select its own chat behind Updates. That chat
      // hasn't been read at the window's current scroll position.
      covered = document.body.classList.contains("is-watch-view");
    }
    run = registry()?.visible?.()?.runId || "";
  });
  window.addEventListener("pagehide", () => {
    save();
    if (!places.size) return;
    if (places.has(current)) places.get(current).reloaded = Date.now();
    try { sessionStorage.setItem(KEY, JSON.stringify([...places])); } catch (_) { /* as above */ }
  });
  window.addEventListener("consensio:auth-state", () => {
    for (const [id, place] of places) if (!place.uid || place.uid !== uid()) places.delete(id);
  });

  App.readingPlace = Object.freeze({ leaving, aside, take, turnOf, wasWriting });
})();
