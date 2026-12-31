// =====================================================================
// native-page-back.js
// In the iPhone app a finger from the left edge takes back a page that came
// from the right over another one: a Watch, Help, the shared links, the
// archive. Settings has the same finger for its own pages (settings-phone.js).
// The page closes as by its button, the way there is the dialog's own
// transition (native-navigation.css) with the finger's speed.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const EDGE = 24;
  // A Watch says itself whether it may (watch-dashboard.js): an editor keeps
  // what is typed, only its buttons leave it.
  const PAGES = ':is([data-turns-back], #helpModal, #chatArchiveDialog, #shareModal)[data-presentation="page"][open]';
  const native = () => document.documentElement.classList.contains("native-tabs-ready")
    && window.matchMedia("(max-width: 640px)").matches;
  let drag = null;
  // The styles of the pages opened over a tab wait for this name (native-navigation.css).
  document.documentElement.classList.add("native-page-turns");

  // Its button draws ‹ and is read as that. Beside the list it closes, as in a browser.
  document.addEventListener("beforetoggle", event => {
    const dialog = event.target;
    if (event.newState !== "open" || !dialog.matches?.("#helpModal, #chatArchiveDialog, #shareModal")) return;
    const button = dialog.querySelector(":scope > .modal-content > .close-button");
    button?.setAttribute("aria-label", dialog.dataset.presentation === "page" && native() ? "Back" : "Close dialog");
  }, true);

  function place({ dialog, content, width }, way) {
    content.style.transition = "none";
    content.style.translate = `${way}px 0`;
    dialog.style.setProperty("--away", way / width);
  }

  document.addEventListener("pointerdown", event => {
    drag = null;
    if (!event.isPrimary || event.pointerType !== "touch" || event.clientX > EDGE || !native() || App.motion?.reduced?.()) return;
    const dialog = event.target.closest?.("dialog");
    const content = dialog?.matches(PAGES) ? dialog.querySelector(":scope > .modal-content:not([aria-hidden])") : null;
    if (!content?.contains(event.target)) return;
    drag = { dialog, content, id: event.pointerId, x: event.clientX, y: event.clientY, way: 0, width: content.offsetWidth, pace: App.motion.finger() };
  });

  document.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const across = event.clientX - drag.x;
    drag.pace.add(event.clientX, event.timeStamp);
    if (!drag.moving) {
      if (Math.abs(across) < 8 && Math.abs(event.clientY - drag.y) < 8) return;
      if (across < Math.abs(event.clientY - drag.y)) { drag = null; return; }
      Object.assign(drag, { moving: true, from: across });
      drag.content.setPointerCapture?.(event.pointerId);
      drag.content.querySelectorAll("[data-pressed]").forEach(row => row.removeAttribute("data-pressed"));
    }
    drag.way = Math.max(0, across - drag.from);
    drag.frame ||= requestAnimationFrame(() => { if (drag) { drag.frame = 0; place(drag, drag.way); } });
  });

  function release(event) {
    if (drag?.id !== event.pointerId) return;
    const { dialog, content, moving, way, width, pace, frame } = drag;
    cancelAnimationFrame(frame);
    if (moving) place(drag, way);
    drag = null;
    if (!moving) return;
    const lifted = event.type === "pointerup", speed = lifted ? pace.speed(event.timeStamp) : 0;
    const goes = lifted && (speed > .5 ? way > width * .05 : speed > -.5 && way > width / 3);
    const rest = goes ? width - way : way;
    const { duration, easing } = App.motion.carry(Math.max(1, rest), width, goes ? speed : -speed, "page");
    // On from the finger: the page's own transition, with the finger's speed and without its wait.
    void content.offsetWidth;
    dialog.style.setProperty("--wait", "0ms");
    content.style.transition = `translate ${duration}ms ${easing}`; // i18n-ignore
    content.style.translate = "";
    dialog.style.removeProperty("--away");
    const dim = dialog.animate([{ opacity: 1 - way / width }, { opacity: goes ? 0 : 1 }], { duration, easing, fill: "both", pseudoElement: "::before" });
    if (goes) content.querySelector(":scope > .close-button")?.click();
    setTimeout(() => { dim.cancel(); content.style.transition = ""; dialog.style.removeProperty("--wait"); }, duration + 60);
  }
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", release);
})();
