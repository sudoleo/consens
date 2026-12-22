// =====================================================================
// text-bands.js
// App.textBands: the two bands that run through the letters of an answer
// without an end (agent-chat.css: agent-checking-sweep over a sentence the
// agent checks, agent-correction-sweep over an offered correction).
//
// Each repaints its text in every frame. Where nobody sees it, off the
// window, under a layer that covers the page or in a hidden one, the band
// rests (.is-band-resting: animation-play-state).
//
// All bands run on one clock, so sentences checked together move together:
//   off the window  the others went on; back in view a band stands where
//                   it would have been
//   under a layer   the clock stands with all of them; they go on where
//                   the reader last saw them, without a jump
//
//   App.textBands.watch(body)   the bands in this answer, after a render
//   App.textBands.now()         the clock (ms), for the phase of a new band
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const BANDS = ".cx-claim.is-agent-checking, .agent-correction";
  const SWEEPS = ["agent-checking-sweep", "agent-correction-sweep"];
  const RESTING = "is-band-resting";
  // The bands move again before they come into view: the page scrolls ahead
  // of the observer on a phone.
  const AHEAD = "25% 0px";

  const bands = new Map(); // span -> { seen, start }: its start on the clock
  let views = null, layers = null, frame = 0;
  let stood = 0;           // how long the clock has stood still so far
  let since = null;        // and since when it does now

  const paused = () => stood + (since === null ? 0 : performance.now() - since);
  const sweep = span => span.getAnimations?.().find(a => SWEEPS.includes(a.animationName));

  // Reads before writes: getAnimations() brings the styles up to date.
  function settle(spans) {
    const rest = [], run = [];
    for (const span of spans) {
      const band = bands.get(span);
      if (!band) continue;
      const still = !band.seen || since !== null;
      if (still !== span.classList.contains(RESTING)) (still ? rest : run).push([span, band]);
    }
    for (const [span, band] of rest) {
      const animation = sweep(span);
      // Before its first frame an animation has no start yet.
      if (animation) band.start = (animation.startTime ?? document.timeline.currentTime - (animation.currentTime || 0)) - paused();
    }
    for (const [span] of rest) span.classList.add(RESTING);
    for (const [span] of run) span.classList.remove(RESTING);
    for (const [span, band] of run) {
      const animation = sweep(span);
      if (animation && band.start !== undefined) animation.startTime = band.start + paused();
    }
  }

  // A render builds the sentences anew; the old ones are let go here.
  function prune() {
    for (const span of bands.keys()) {
      if (span.isConnected && span.matches(BANDS)) continue;
      views.unobserve(span);
      bands.delete(span);
    }
    if (!bands.size) stopWatching();
  }

  // What covers the page also holds its scroll (foundation.css, "One scroll
  // lock"): that rule is the one list of these layers.
  function covered() {
    return document.hidden || getComputedStyle(document.documentElement).overflowY === "hidden";
  }
  function check() {
    frame = 0;
    prune();
    if (!bands.size) return;
    const now = covered();
    if (now === (since !== null)) return;
    if (now) since = performance.now();
    else { stood += performance.now() - since; since = null; }
    settle(bands.keys());
  }
  function checkSoon() {
    if (!frame && !document.hidden) frame = window.requestAnimationFrame(check);
  }

  function startWatching() {
    if (layers) return;
    layers = [new MutationObserver(checkSoon), new MutationObserver(checkSoon)];
    layers[0].observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open", "data-sheet", "hidden"] });
    for (const element of [document.body, document.getElementById("appSidebar")]) {
      if (element) layers[1].observe(element, { attributes: true, attributeFilter: ["class"] });
    }
    document.addEventListener("visibilitychange", check);
  }
  function stopWatching() {
    layers?.forEach(observer => observer.disconnect());
    layers = null;
    document.removeEventListener("visibilitychange", check);
    // Nothing runs on the clock any more: the next band starts it afresh.
    since = null;
  }

  function watch(body) {
    if (typeof IntersectionObserver !== "function") return;
    prune();
    const added = [...body.querySelectorAll(BANDS)].filter(span => !bands.has(span));
    if (!added.length) return;
    views ||= new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        const band = bands.get(target);
        if (band) band.seen = isIntersecting;
      }
      settle(entries.map(entry => entry.target));
      prune();
    }, { rootMargin: AHEAD });
    for (const span of added) {
      bands.set(span, { seen: true });
      views.observe(span);
    }
    startWatching();
    checkSoon();
    if (since !== null) settle(added);
  }

  App.textBands = { watch, now: () => performance.now() - paused() };
})();
