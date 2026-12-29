// =====================================================================
// far-turns.js
// App.farTurns: turns of a long chat that are far from the window cost the
// browser no layout, no style and no paint (content-visibility). They stay
// in the page: find-in-page, a selection across them, printing and screen
// readers reach them as before.
//
// A skipped turn keeps the height it was laid out with. An estimate would
// do for the first moment only: scrolling up, the text jumped with every
// turn whose real height took its place. That is why a turn is skipped only
// after it has been on the page once, and is itself again well before it
// comes into view: skipping also clips what stands out of the turn's box.
//
// Exports: window.App.farTurns
//   watch(history, added?)   after a replacement, or a batch of insertions
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const FAR = "is-far";
  // Two to three windows: a flick of the wheel or a finger does not outrun it.
  const NEAR_PX = 1500;
  // A window being dragged to a new width asks for every width on the way.
  const SETTLE_MS = 250;
  const able = typeof window.IntersectionObserver === "function" && typeof window.ResizeObserver === "function"
    && Boolean(window.CSS?.supports?.("content-visibility", "auto"));

  const watched = new Set();
  const behind = new Set();
  let list = null, shape = "", settling = 0;

  const near = able ? new IntersectionObserver(entries => {
    const waking = [], skipping = [];
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      if (!target.isConnected) forget(target);
      // The project's hidden column still reports intersections in WebKit,
      // at a different width and with different line breaks from the chat.
      else if (document.body.classList.contains("is-watch-view")) behind.add(target);
      else if (isIntersecting) {
        if (target.classList.contains(FAR)) waking.push({ target, bottom: boundingClientRect?.bottom });
      }
      // Folded or under another page (Watches) it has no height to keep.
      else if (boundingClientRect.height && !settling && !target.classList.contains(FAR)) {
        skipping.push({ target, height: boundingClientRect.height });
      }
    }
    if (waking.length) wake(waking);
    for (const { target, height } of skipping) {
      target.style.setProperty("--turn-height", `${height}px`);
      target.classList.add(FAR);
    }
  }, { rootMargin: `${NEAR_PX}px 0px` }) : null;

  function forget(turn) {
    near.unobserve(turn);
    watched.delete(turn);
    behind.delete(turn);
  }

  window.addEventListener("consensio:view-changed", () => {
    if (!behind.size || document.body.classList.contains("is-watch-view")) return;
    for (const turn of behind) {
      near.unobserve(turn);
      if (turn.isConnected) near.observe(turn);
      else watched.delete(turn);
    }
    behind.clear();
  });

  // What changed in it meanwhile (a mark that came late) shows in its height
  // now. Above the window that must not move the text being read, and not
  // every browser holds it by itself (overflow-anchor).
  function wake(turns) {
    // A flick can bring many turns back at once. The last edge above
    // the reader includes every height change above it, in one layout.
    let anchor = null, before = -Infinity;
    for (const { target: turn, bottom: reported } of turns) {
      const bottom = reported ?? turn.getBoundingClientRect().bottom;
      if (bottom <= 0 && bottom > before) { anchor = turn; before = bottom; }
    }
    // The observer's coordinates can predate a swipe. Measure only its
    // candidate, and never apply the distance scrolled as a height change.
    if (anchor) {
      before = anchor.getBoundingClientRect().bottom;
      if (before > 0) anchor = null;
    }
    for (const { target: turn } of turns) {
      turn.classList.remove(FAR);
      turn.style.removeProperty("--turn-height");
    }
    if (!anchor) return;
    const shift = anchor.getBoundingClientRect().bottom - before;
    if (Math.abs(shift) > .5) window.scrollTo({ top: window.scrollY + shift, left: window.scrollX, behavior: "instant" });
  }

  function measureAgain() {
    for (const turn of watched) {
      turn.classList.remove(FAR);
      turn.style.removeProperty("--turn-height");
    }
    window.clearTimeout(settling);
    settling = window.setTimeout(() => {
      settling = 0;
      // Observed anew, every turn is reported once more.
      for (const turn of [...watched]) {
        near.unobserve(turn);
        if (turn.isConnected) near.observe(turn);
        else watched.delete(turn);
      }
    }, SETTLE_MS);
  }
  // Every height kept is for this width and these letters.
  const sized = able ? new ResizeObserver(entries => {
    const { width } = entries[entries.length - 1].contentRect;
    const now = width ? `${width} ${window.getComputedStyle(list).fontSize}` : shape;
    if (now === shape) return;
    const first = !shape;
    shape = now;
    if (!first) measureAgain();
  }) : null;

  function watch(history, added) {
    if (!able || !history) return;
    if (history !== list) {
      if (list) sized.unobserve(list);
      list = history;
      added = null;
      shape = "";
      sized.observe(history);
    }
    // Prepending older turns leaves every observed turn in place. Only a
    // replacement or removal needs a pass through the whole conversation.
    if (!added) for (const turn of watched) if (!turn.isConnected) forget(turn);
    for (const turn of added || history.children) {
      if (watched.has(turn) || !turn.classList.contains("thread-history-turn")) continue;
      watched.add(turn);
      near.observe(turn);
    }
  }

  // The app's own letters replace the fallback after the first turns stand.
  document.fonts?.addEventListener?.("loadingdone", () => { if (list) measureAgain(); });

  App.farTurns = Object.freeze({ watch });
})();
