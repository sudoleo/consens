// =====================================================================
// reading-line.js
// The line being read stays where it is when the chat gets another width: a
// file, a second chat or the panel beside it, the sidebar, the window. Browsers
// give up their own scroll anchoring for a change that begins at the page's
// padding, and in a long chat the text ran off by more than a screen.
//
// What was clicked in the chat stays under the pointer; else the first line
// below the header does. An answer that is being followed keeps its end
// (chat-scroll.js). Phones have one width and no part of this.
// =====================================================================
(function () {
  "use strict";
  const desktop = window.matchMedia("(min-width: 641px) and (hover: hover) and (pointer: fine)");
  const column = document.getElementById("appMain");
  if (!column || typeof ResizeObserver !== "function") return;
  const FIRST_LINE = 64, STEP = 22, STEPS = 12, REST_MS = 150, REFLOW_MS = 450;
  let held = null, width = 0, timer = 0, reflowUntil = 0;

  function topOf({ node, offset }) {
    if (!node.isConnected) return null;
    if (node.nodeType !== Node.TEXT_NODE) return node.getClientRects().length ? node.getBoundingClientRect().top : null;
    const letter = document.createRange();
    letter.setStart(node, Math.min(offset, node.length - 1));
    letter.setEnd(node, Math.min(offset + 1, node.length));
    return letter.getClientRects()[0]?.top ?? null;
  }
  function hold(node, offset = 0) {
    const top = topOf({ node, offset });
    held = top === null ? null : { node, offset, top, y: window.scrollY };
    return Boolean(held);
  }
  const reads = node => node && column !== node && column.contains(node)
    && !(node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest(".input-section, .chat-scroll-reserve");
  function firstLine() {
    held = null;
    if (!desktop.matches || window.scrollY <= 0 || document.body.classList.contains("is-hero")) return;
    const box = column.getBoundingClientRect(), x = box.left + parseFloat(getComputedStyle(column).paddingLeft) + 12;
    for (let step = 0; step < STEPS; step++) {
      const y = FIRST_LINE + step * STEP;
      const caret = document.caretPositionFromPoint?.(x, y) || document.caretRangeFromPoint?.(x, y);
      const node = caret?.offsetNode || caret?.startContainer;
      if (node?.nodeType === Node.TEXT_NODE && node.length && reads(node) && hold(node, caret.offset ?? caret.startOffset)
          && held.top > 0 && held.top < window.innerHeight) return;
    }
    held = null;
  }
  function soon(wait = REST_MS) {
    clearTimeout(timer);
    timer = setTimeout(firstLine, wait);
  }
  function pressed(target) {
    if (!desktop.matches) return;
    const control = target instanceof Element ? target.closest("button, a, summary, [role='button']") : null;
    if (control && reads(control)) { clearTimeout(timer); hold(control); }
    else if (!held) firstLine();
  }
  const follows = () => /\bchat-scroll-(?:following|attached|holding)\b/.test(document.body.className);

  document.addEventListener("pointerdown", event => pressed(event.target), true);
  document.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") pressed(event.target);
  }, true);
  window.addEventListener("scroll", () => {
    if (performance.now() < reflowUntil) return;
    // Counted, not measured: the click that changes the width can come in the
    // same frame as the last scroll.
    if (held) { held.top -= window.scrollY - held.y; held.y = window.scrollY; }
    soon();
  }, { passive: true });
  new ResizeObserver(([entry]) => {
    const now = entry.contentRect.width;
    if (Math.abs(now - width) < 1) { if (performance.now() >= reflowUntil) soon(); return; }
    width = now;
    if (!held || !desktop.matches || follows()) return;
    // The panel and the sidebar glide: the same line through all their frames.
    reflowUntil = performance.now() + REFLOW_MS;
    soon(REFLOW_MS);
    const top = topOf(held);
    if (top !== null && Math.abs(top - held.top) > 1) {
      window.scrollTo({ top: window.scrollY + top - held.top, left: window.scrollX, behavior: "instant" });
    }
  }).observe(column);
})();
