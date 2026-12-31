// =====================================================================
// thread-glide.js
// A line that joins the live answer opens its own room: what stands over it
// glides up, what stands under it (the status) stays put.
// The page is laid out and scrolled to its end in one step, then every block
// in view starts from where it was seen before and glides to its place. Only
// `transform` moves, which WebKit runs at the display's rate.
//
// Scrolling there instead showed the step first: the status dropped behind the
// message field with the new line's height, and the scroll that follows (in
// the iPhone app UIKit's, some frames later) brought it back up.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Critical damping starts from rest and carries its speed into the next
  // line. The same pace as chat-scroll.js catchUp, so words and lines go alike.
  const PACE_MS = 48, LENGTH_MS = 420, FRAMES = 28;
  // A line that comes in rises this far, once the text over it has left its place.
  const RISE_PX = 10, ROOM_FIRST = .22;
  // Further than this it is no line that joins but what was missed meanwhile,
  // many steps at once: a chat opened again in the middle of its answer. It
  // stands there at once and only fades in; nothing flies past the reader.
  const FAR = .6, FADE_MS = 220;
  // More blocks than this in view is a list: it changes at once.
  const MOST = 60;
  // node -> { motion, from, speed, at }
  const gliding = new WeakMap();
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce), (forced-colors: active)"); // i18n-ignore

  function placeAt({ from, speed }, ms) {
    const drift = speed + from / PACE_MS, decay = Math.exp(-ms / PACE_MS);
    return { offset: (from + drift * ms) * decay, speed: (speed - drift * ms / PACE_MS) * decay };
  }
  function state(node) {
    const own = gliding.get(node);
    if (!own || own.motion.playState !== "running") return { offset: 0, speed: 0 };
    return placeAt(own, Math.max(0, Number(own.motion.currentTime) || 0));
  }

  // The blocks the reader sees, no larger than the window where they can be
  // taken apart: one very tall layer costs more than the whole glide.
  function blocks(root, preview) {
    const found = [], margin = window.innerHeight;
    const take = node => {
      if (found.length > MOST || node.nodeType !== 1 || node.hidden || node.matches(".input-section, .chat-scroll-reserve, .agent-progress-ghost, dialog")) return;
      const box = node.getBoundingClientRect();
      if (!box.height || box.bottom < -margin || box.top > margin * 1.5) return;
      if (node.children.length && (node.contains(preview) || box.height > margin)) {
        for (const child of node.children) take(child);
        return;
      }
      const style = getComputedStyle(node);
      if (style.display === "inline" || style.position === "fixed" || style.position === "sticky") return;
      if (!gliding.has(node) && (style.transform || "none") !== "none") return;
      found.push([node, box.top]);
    };
    take(root);
    return found;
  }

  function glide(node, from, speed) {
    const old = gliding.get(node);
    const at = { from, speed }, frames = [];
    for (let i = 0; i <= FRAMES; i++) {
      const y = i === FRAMES ? 0 : placeAt(at, LENGTH_MS * i / FRAMES).offset;
      frames.push({ transform: `translateY(${y.toFixed(2)}px)` });
    }
    const motion = node.animate(frames, { duration: LENGTH_MS, easing: "linear" });
    old?.motion.cancel();
    const own = { motion, ...at };
    gliding.set(node, own);
    motion.onfinish = () => { if (gliding.get(node) === own) gliding.delete(node); };
  }

  // Whether these lines stand in the thread that the page scrolls. A window
  // of their own (a helper, the side chat) scrolls by itself.
  function fits(preview) {
    return Boolean(preview.animate && !document.hidden && !reduced?.matches
      && preview.closest(".container") && !preview.closest("dialog, .side-chat"));
  }

  // Runs `change`, which puts lines into `preview` or takes them out. False
  // where nothing glides; `change` has run either way. `leave` gets the lines
  // that are gone from the preview, as { node, top }: where they were seen.
  // `far`: how much of the window a block may glide.
  function run(preview, change, { leave = null, far = FAR } = {}) {
    if (!fits(preview)) { change(); return false; }
    const root = preview.closest(".container");
    const height = preview.offsetHeight, before = blocks(root, preview);
    if (before.length > MOST) { change(); return false; }
    const lines = new Set(preview.children), entering = coming = [], scrolled = window.scrollY;
    try { change(); } finally { coming = null; }
    // Words that changed in place move nothing.
    if (preview.offsetHeight === height && before.every(([node]) => node.isConnected)) {
      for (const node of entering) rise(node);
      return false;
    }
    // For someone who reads elsewhere, a scroll of their own finger meanwhile
    // is no step of the text to make up for. One of the browser's anchoring is
    // what holds the text, seen by a block that stands where it stood.
    let aside = window.scrollY - scrolled;
    if (App.chatScroll?.toEndNow?.() || before.some(([node, top]) => Math.abs(top - node.getBoundingClientRect().top) < .5)) aside = 0;
    const moved = [];
    for (const [node, top] of before) {
      if (!node.isConnected) continue;
      const box = node.getBoundingClientRect(), shift = top - box.top - aside;
      if (!box.height || Math.abs(shift) < .5) continue;
      moved.push([node, shift]);
    }
    if (moved.some(([, shift]) => Math.abs(shift) > window.innerHeight * far)) {
      for (const [node] of before) { gliding.get(node)?.motion.cancel(); gliding.delete(node); }
      for (const node of entering) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease-out" });
      return false;
    }
    if (leave) {
      const top = preview.getBoundingClientRect().top;
      leave(before.filter(([node]) => lines.has(node) && node.parentNode !== preview).map(([node, seen]) => ({ node, top: seen - top })));
    }
    for (const node of entering) rise(node);
    for (const [node, shift] of moved) {
      // Both places were measured with the glide under way in them.
      const { offset, speed } = state(node);
      glide(node, shift + offset, speed);
    }
    return moved.length > 0;
  }

  // A line's own entrance: within `run` it waits until the way is known.
  let coming = null;
  function enter(node) {
    if (!node.animate || !node.isConnected || document.hidden || reduced?.matches) return;
    if (coming) coming.push(node);
    else rise(node);
  }
  function rise(node) {
    node.animate([{ opacity: 0 }, { opacity: 0, offset: ROOM_FIRST, easing: "ease-out" }, { opacity: 1 }], { duration: 300 });
    glide(node, RISE_PX, 0);
  }

  App.threadGlide = { fits, run, enter };
})();
