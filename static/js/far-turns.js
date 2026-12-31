// =====================================================================
// far-turns.js
// App.farTurns: turns of a long chat that are far from the window cost the
// browser no layout, no style and no paint (content-visibility). In a regular
// browser all their text stays in the page for selection, search and printing.
//
// A skipped turn keeps the height it was laid out with. An estimate would
// do for the first moment only: scrolling up, the text jumped with every
// turn whose real height took its place. That is why a turn is skipped only
// after it has been on the page once, and is itself again well before it
// comes into view: skipping also clips what stands out of the turn's box.
//
// In the iPhone app a turn still further away also gives up the contents of
// its answer (.is-freed): a long chat keeps the shells, the questions and the
// answers around the reader, not every answer it ever showed. The turn keeps
// its height, so letting go and drawing again moves nothing. Nothing let go
// is kept aside: an answer is built anew from its turn, a few milliseconds
// per frame on the way back.
//
// Exports: window.App.farTurns
//   watch(history, added?)   after a replacement, or a batch of insertions
//   show(turn), showAll()    answers that are needed now, wherever they stand
//   hold(contents)           who lets go of answers and draws them again
//     (thread-history.js): {active(), resting(ms), steady(), kept(),
//     resized(), measure(turn), free(turn, kept), fill(turn)}
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const FAR = "is-far";
  // Two to three windows: a flick of the wheel or a finger does not outrun it.
  const NEAR_PX = 1500;
  // A window being dragged to a new width asks for every width on the way.
  const SETTLE_MS = 250;
  // Six screens of a phone. From here to NEAR_PX answers are drawn a slice
  // per frame; what outruns that is drawn at once (wake, landed).
  const KEEP_PX = 5000;
  const CALM_MS = 1200;
  // So many answers out of reach do not wait for the page to rest.
  const CROWD = 12;
  const PAUSE_MS = 50;
  const SLICE_MS = 3;
  // A scroll event over more than this may not have passed through NEAR_PX.
  const JUMP_PX = 750;
  const able = typeof window.IntersectionObserver === "function" && typeof window.ResizeObserver === "function"
    && Boolean(window.CSS?.supports?.("content-visibility", "auto"));

  const watched = new Set();
  const behind = new Set();
  let list = null, shape = "", settling = 0;
  // Turns out of reach; turns without their answer, and of these the ones
  // whose height is of another width, and the ones that come near.
  const outside = new Set(), freed = new Set(), stale = new Set(), wanted = new Set();
  let contents = null, wide = null, calm = 0, frame = 0, lastY = 0;

  const near = able ? new IntersectionObserver(entries => {
    const waking = [], skipping = [];
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      if (!target.isConnected) forget(target);
      // The project's hidden column still reports intersections in WebKit,
      // at a different width and with different line breaks from the chat.
      else if (document.body.classList.contains("is-watch-view")) behind.add(target);
      else if (isIntersecting) {
        if (target.classList.contains(FAR) || freed.has(target)) waking.push({ target, bottom: boundingClientRect?.bottom });
      }
      // Folded or under another page (Watches) it has no height to keep.
      else if (boundingClientRect.height && !settling && !target.classList.contains(FAR)) {
        skipping.push({ target, height: boundingClientRect.height });
      }
    }
    if (contents?.active()) for (const { target } of skipping) if (!freed.has(target)) contents.measure(target);
    if (waking.length) wake(waking);
    for (const { target, height } of skipping) skip(target, height);
  }, { rootMargin: `${NEAR_PX}px 0px` }) : null;

  function skip(turn, height) {
    turn.style.setProperty("--turn-height", `${height}px`);
    turn.classList.add(FAR);
  }

  function forget(turn) {
    near.unobserve(turn);
    wide?.unobserve(turn);
    for (const set of [outside, freed, stale, wanted]) set.delete(turn);
    watched.delete(turn);
    behind.delete(turn);
  }

  window.addEventListener("consensio:view-changed", () => {
    if (!behind.size || document.body.classList.contains("is-watch-view")) return;
    for (const turn of behind) {
      if (!turn.isConnected) { forget(turn); continue; }
      for (const observer of [near, wide]) {
        observer?.unobserve(turn);
        observer?.observe(turn);
      }
    }
    behind.clear();
  });

  // What changed in it meanwhile (a mark that came late) shows in its height
  // now. Above the window that must not move the text being read, and not
  // every browser holds it by itself (overflow-anchor).
  function wake(turns) {
    // A flick can bring many turns back at once. The last edge above
    // the reader includes every height change above it, in one layout.
    window.App.chatHold?.check();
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
      show(turn);
      turn.classList.remove(FAR);
      turn.style.removeProperty("--turn-height");
    }
    if (!anchor) return;
    const shift = anchor.getBoundingClientRect().bottom - before;
    // By the difference, not to a position: iOS scrolls on by itself, and
    // while the page coasts scrollY is a frame old. Set to it, the text
    // jerked back by that frame.
    if (Math.abs(shift) > .5) window.scrollBy({ top: shift, behavior: "instant" });
    window.App.chatHold?.accept();
  }

  // --- Answers that are not in the page -------------------------------------
  function show(turn) {
    if (!freed.has(turn)) return;
    contents.fill(turn);
    for (const set of [freed, stale, wanted]) set.delete(turn);
  }
  function showAll() {
    for (const turn of [...freed]) if (turn.isConnected) show(turn); else forget(turn);
    later();
  }

  // On the way back: the nearest first, at least one in a frame.
  function draw() {
    if (frame || !wanted.size) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      const until = performance.now() + SLICE_MS;
      const turns = [...wanted].filter(turn => turn.isConnected).map(turn => {
        const { top, bottom } = turn.getBoundingClientRect();
        return { turn, away: Math.max(top - window.innerHeight, -bottom) };
      }).sort((one, other) => one.away - other.away);
      wanted.clear();
      turns.forEach(({ turn }, index) => {
        if (!index || performance.now() < until) show(turn);
        else wanted.add(turn);
      });
      draw();
    });
  }
  // A jump (the top of the page, VoiceOver's headings, a busy main thread)
  // arrives before an observer reports. Its scroll event still comes before
  // the paint.
  function landed() {
    const turns = [];
    for (const target of freed) {
      if (!target.isConnected) continue;
      const { top, bottom } = target.getBoundingClientRect();
      if (bottom > -window.innerHeight && top < 2 * window.innerHeight) turns.push({ target, bottom });
    }
    if (turns.length) wake(turns);
  }

  const full = () => [...outside].filter(turn => !freed.has(turn));
  function later(ms = CALM_MS) {
    if (wide && !calm && (stale.size || outside.size > freed.size)) calm = window.setTimeout(() => { calm = 0; sweep(); }, ms);
  }
  // What has to stay for now is looked at again after the next scroll.
  function sweep(turns = full()) {
    if (!contents.active()) return;
    const resting = contents.resting(CALM_MS);
    if (settling || (!resting && turns.length <= CROWD)) { later(); return; }
    const kept = contents.kept();
    if (!kept) return;
    const until = performance.now() + SLICE_MS;
    let at = 0;
    while (at < turns.length && (!at || performance.now() < until)) {
      const turn = turns[at++];
      if (!freed.has(turn) && outside.has(turn) && turn.isConnected && turn.classList.contains(FAR)
          && contents.free(turn, kept)) freed.add(turn);
    }
    const rest = turns.slice(at);
    if (!rest.length) {
      if (!stale.size) return;
      if (!resting || !contents.steady()) { later(); return; }
      renew(stale.values().next().value, kept);
    }
    calm = window.setTimeout(() => { calm = 0; sweep(rest); }, PAUSE_MS);
  }
  // After a new width or new letters: laid out once with its answer, one turn
  // at a time, so its height is true before somebody scrolls there.
  function renew(turn, kept) {
    stale.delete(turn);
    if (!turn.isConnected || !turn.getClientRects().length) return;
    wake([{ target: turn }]);
    const { height } = turn.getBoundingClientRect();
    contents.measure(turn);
    skip(turn, height);
    if (contents.free(turn, kept)) freed.add(turn);
  }

  function reach() {
    if (wide || !contents?.active()) return;
    wide = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) forget(target);
        else if (document.body.classList.contains("is-watch-view")) behind.add(target);
        else if (isIntersecting) {
          outside.delete(target);
          if (freed.has(target)) wanted.add(target);
        } else {
          outside.add(target);
          wanted.delete(target);
        }
      }
      draw();
      later();
    }, { rootMargin: `${KEEP_PX}px 0px` });
    for (const turn of watched) wide.observe(turn);
    lastY = window.scrollY;
    window.addEventListener("scroll", () => {
      const moved = Math.abs(window.scrollY - lastY);
      lastY = window.scrollY;
      if (moved > JUMP_PX && freed.size) landed();
      later();
    }, { passive: true });
  }

  function measureAgain() {
    contents?.resized();
    for (const turn of freed) stale.add(turn);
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
        else forget(turn);
      }
      later();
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
    reach();
    // Prepending older turns leaves every observed turn in place. Only a
    // replacement or removal needs a pass through the whole conversation.
    if (!added) for (const turn of watched) if (!turn.isConnected) forget(turn);
    for (const turn of added || history.children) {
      if (watched.has(turn) || !turn.classList.contains("thread-history-turn")) continue;
      watched.add(turn);
      if (turn.classList.contains("is-freed")) freed.add(turn);
      near.observe(turn);
      wide?.observe(turn);
    }
  }

  // The app's own letters replace the fallback after the first turns stand.
  document.fonts?.addEventListener?.("loadingdone", () => { if (list) measureAgain(); });

  App.farTurns = Object.freeze({ watch, show, showAll, hold: given => { contents = given; } });
})();
