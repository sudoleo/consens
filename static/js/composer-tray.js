// =====================================================================
// composer-tray.js
// What stands on the iPhone app's message field (attachments, a quote,
// waiting messages, a notice) comes in, makes way and closes up in one short
// glide. The page lays it out in a single step, which is one frame with a
// jump of a whole row; the glide undoes that step visually and lets go of it.
// It moves by `translate` alone: no layout, and WebKit runs it at the
// display's rate beside the app's field, whose jump button and open draft
// take the same time and curve (ChatComposer.swift, updateTray).
//
// Places are measured from the field's upper edge. A draft that grows or the
// keyboard moves the whole tray with the field, and that is not a step here.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const root = document.documentElement;
  // The same in ChatComposer.swift (updateTray).
  const MS = 240;
  const RISE_PX = 10;
  // The tray of the chat that opens simply stands there.
  const STILL_MS = 150;
  // Not the helpers and the plan: the app draws those and measures their place
  // here (native-chat.js). A question of the agent has an entrance of its own.
  const INSIDE = ".attachment-bar, .composer-quote, .composer-lines, .agent-google-chips";
  const OTHER_CHAT = new Set(["saved-view", "visible", "visible-cleared", "cleared", "opening", "opening-failed", "conversation-selected"]);

  function connect() {
    const box = document.querySelector(".input-section > .chat-input-container"), section = box?.parentElement;
    if (!section?.animate || !App.nativeChat || typeof ResizeObserver !== "function") return;
    let places = null, edge = 0, still = 0;
    // element -> its glide, "" for the ground behind the tray.
    const gliding = new Map();

    function measure() {
      const field = (parseFloat(box.style.getPropertyValue("--native-editor-height")) || 50);
      const line = box.offsetTop + box.offsetHeight - field;
      const next = new Map();
      for (const node of [...section.children, ...box.children]) {
        if (node === box || node.id === "agentHold" || !node.offsetHeight || (node.parentElement === box && !node.matches(INSIDE))) continue;
        const top = node.offsetParent === box ? box.offsetTop + node.offsetTop : node.offsetTop;
        next.set(node, line - top - node.offsetHeight);
      }
      return { next, top: line };
    }

    // How far a glide under way still is from its end.
    function rest(key) {
      const one = gliding.get(key);
      const progress = one?.motion.effect?.getComputedTiming().progress;
      return one && typeof progress === "number" ? one.shift * (1 - progress) : 0;
    }
    function glide(node, key, shift, more = {}) {
      const from = shift + rest(key);
      gliding.get(key)?.motion.cancel();
      gliding.delete(key);
      if (Math.abs(from) < 1) return;
      const motion = node.animate([{ translate: `0 ${from}px`, ...(more.fade ? { opacity: 0 } : {}) }, { translate: "0 0" }],
        { duration: MS, easing: App.motion?.ease("out") || "ease-out", ...(more.pseudo ? { pseudoElement: more.pseudo } : {}) });
      const own = { motion, shift: from };
      gliding.set(key, own);
      motion.onfinish = () => { if (gliding.get(key) === own) gliding.delete(key); };
    }

    function settle() {
      if (!root.classList.contains("native-chat")) { places = null; return; }
      const { next, top } = measure();
      const before = places, was = edge;
      places = next;
      edge = top;
      if (!before || document.hidden || performance.now() < still || App.motion?.reduced?.()) return;
      for (const [node, place] of next) {
        const old = before.get(node);
        if (old === undefined) glide(node, node, RISE_PX, { fade: true });
        else if (Math.abs(place - old) >= 1) glide(node, node, place - old);
      }
      if (Math.abs(top - was) >= 1) glide(section, "", top - was, { pseudo: "::before" });
    }

    new ResizeObserver(settle).observe(section);
    window.addEventListener("consensio:run-registry-change", ({ detail }) => {
      if (OTHER_CHAT.has(detail?.type)) still = performance.now() + STILL_MS;
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", connect, { once: true });
  else connect();
})();
