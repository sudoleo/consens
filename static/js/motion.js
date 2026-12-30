// =====================================================================
// motion.js
// App.motion: the motion tokens of foundation.css for script, and the one
// way a layer leaves the page.
//
// Durations and curves live in CSS (--dur-press/state/layer/light,
// --ease-standard/out/in). A script that animates (a FLIP glide, a layer
// that waits for its way out) reads the same values here instead of
// writing its own 300 or 420 ms:
//
//   App.motion.ms("layer")          -> 320 (from --dur-layer)
//   App.motion.ease("out")          -> "cubic-bezier(0.22, 1, 0.36, 1)"
//   App.motion.reduced()            -> prefers-reduced-motion: reduce, or Raw HTML
//   App.motion.hold(el, {surface, done}) before hiding an existing layer
//   App.motion.resume(el) before reopening it
//   App.motion.leave(el, done, {token, className})
//       adds `className` (default "is-leaving", which the overlay CSS turns
//       into the closed look), waits for that transition, then calls
//       done(); at once with reduced motion or without a transition.
//   App.motion.finger()             -> { add(x, t), speed(t) }, px/ms
//   App.motion.carry(way, width, speed, name)
//       duration and curve for a page the finger let go, `way` px before
//       its end: it goes on at the finger's speed.
//   App.motion.switchTheme(apply)
//       applies the palette in a single cross-fade without interrupting
//       a moving surface (motion.css).
//
// Under a finger every control answers the same way (foundation.css
// "Touch"): data-pressed while the finger is on it, one tone step at once;
// when it lets go the step glides away in --dur-release.
//
// Loaded first in the "auth" group (the overlay modules), before firebase.js.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // The values in foundation.css, for engines that cannot read them (jsdom)
  // or a page without the stylesheet. Kept equal by tests/js/motion-tokens.test.mjs.
  const FALLBACK = {
    press: 120, state: 200, layer: 320, light: 560, page: 320, sheet: 300, "sheet-out": 200, release: 160,
    standard: "cubic-bezier(0.2, 0, 0, 1)",
    out: "cubic-bezier(0.22, 1, 0.36, 1)",
    in: "cubic-bezier(0.4, 0, 1, 1)",
    slide: "cubic-bezier(0.32, 0.72, 0, 1)",
  };

  const reduceQuery = typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

  // Asked in the middle of a tap, the first read makes the browser style all
  // that the tap has written so far. The values differ only between the app on
  // a phone and everything else (foundation.css), so each is read once.
  const phone = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 640px)") : null;
  const read = new Map();
  function token(name) {
    const root = document.documentElement;
    const key = `${name}|${Boolean(phone?.matches) && root.classList.contains("native-tabs")}`;
    if (read.has(key)) return read.get(key);
    let value = "";
    try { value = getComputedStyle(root).getPropertyValue(name).trim(); } catch (_) { /* no styles here */ }
    // Empty before the stylesheet is there.
    if (value) read.set(key, value);
    return value;
  }

  function ms(name = "state") {
    const raw = token(`--dur-${name}`);
    const match = /^(-?[\d.]+)(ms|s)$/.exec(raw);
    if (match) return Number(match[1]) * (match[2] === "s" ? 1000 : 1);
    return FALLBACK[name] ?? FALLBACK.state;
  }

  function ease(name = "standard") {
    return token(`--ease-${name}`) || FALLBACK[name] || FALLBACK.standard;
  }

  // The first send changes the whole page from the start screen to a
  // thread. Reading the curves halfway through it forces an extra layout.
  function prepare() {
    if (!window.document) return;
    for (const [name, fallback] of Object.entries(FALLBACK)) {
      if (typeof fallback === "number") ms(name);
      else ease(name);
    }
  }
  window.addEventListener("load", () => {
    if (window.requestIdleCallback) window.requestIdleCallback(prepare, { timeout: 1500 });
    else window.requestAnimationFrame(prepare);
  }, { once: true });

  // Raw HTML (raw-display.css) ends every transition at once, so a layer
  // leaves without waiting for one.
  function reduced() {
    return Boolean(reduceQuery?.matches) || document.documentElement.classList.contains("raw-display");
  }

  // Over the last 80 ms: a lifting finger often ends on one tiny step, and
  // that step alone would read as standing still. A finger that rested before
  // it lifted has no speed left.
  function finger() {
    const samples = [];
    return {
      add(x, t) {
        if (samples.length && t <= samples.at(-1).t) return;
        samples.push({ x, t });
        while (samples.length > 2 && t - samples[0].t > 80) samples.shift();
      },
      speed(t) {
        const first = samples[0], last = samples.at(-1);
        return samples.length > 1 && t - last.t < 100 ? (last.x - first.x) / (last.t - first.t) : 0;
      },
    };
  }

  function carry(way, width, speed, name) {
    const duration = Math.round(Math.max(ms("press"), ms(name) * Math.sqrt(way / width)));
    // Match the tangent at release. A held edge starts from rest.
    const slope = Math.min(.75, .3 * Math.max(0, speed) * duration / way);
    return { duration, easing: `cubic-bezier(.3,${slope},.55,1)` }; // i18n-ignore
  }

  // WebKit accepts allow-discrete but drops display and the top layer
  // immediately. Keep the actual surface (including scroll and canvases)
  // painted, without keeping the UI logically open or taking input.
  const held = new WeakMap();
  const nativeExit = window.CSS?.supports?.("overlay", "auto");

  function resume(element) {
    held.get(element)?.cancel();
  }

  function hold(element, { surface = null, done = null } = {}) {
    if (!element?.isConnected || !element.getAnimations || reduced() || held.has(element)) return false;
    const display = getComputedStyle(element).display;
    if (display === "none") return false;
    const wasInert = element.inert;
    const previous = element.style.getPropertyValue("display");
    const priority = element.style.getPropertyPriority("display");
    const stacked = !nativeExit && element.matches("dialog:modal") &&
      document.querySelectorAll("dialog:modal").length > 1;
    let raised = false;
    if (!nativeExit) element.style.setProperty("display", display, "important");
    element.inert = true;
    const cancel = () => {
      held.delete(element);
      clearTimeout(timer);
      if (raised) {
        if (element.matches(":popover-open")) element.hidePopover();
        element.removeAttribute("popover");
      }
      if (!nativeExit) element.style.setProperty("display", previous, priority);
      element.inert = wasInert;
    };
    const finish = () => {
      if (held.get(element)?.cancel !== cancel) return;
      cancel();
      done?.();
    };
    held.set(element, { cancel });
    const timer = window.setTimeout(finish, ms("sheet-out") + 100);
    // beforetoggle runs before the browser actually closes the dialog.
    // Read the outgoing transitions after the change, never the incoming
    // one's transitioncancel or a child's unrelated animation.
    window.requestAnimationFrame(() => {
      if (held.get(element)?.cancel !== cancel) return;
      if (stacked && element.isConnected && !element.open && element.showPopover) {
        // A closed Help dialog would otherwise fall behind Settings.
        element.popover = "manual";
        raised = true;
        element.showPopover();
      }
      const transitions = [element, surface].filter(Boolean).flatMap(node => node.getAnimations())
        .filter(a => a.transitionProperty);
      Promise.allSettled(transitions.map(a => a.finished)).then(finish);
    });
    return true;
  }

  // One pending way out per element: a second leave() (or show()) while
  // the first is still running replaces it instead of firing twice.
  const leaving = new WeakMap();

  function cancelLeave(element) {
    const pending = leaving.get(element);
    if (!pending) return false;
    leaving.delete(element);
    pending.cleanup();
    element.classList.remove(pending.className);
    return true;
  }

  function leave(element, done, { token: durationToken = "state", className = "is-leaving" } = {}) {
    if (!element) { done?.(); return; }
    cancelLeave(element);
    const finish = () => {
      if (leaving.get(element) !== record) return;
      leaving.delete(element);
      record.cleanup();
      element.classList.remove(className);
      done?.();
    };
    const record = { className, cleanup: () => {} };
    leaving.set(element, record);
    element.classList.add(className);
    const style = typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
    const animated = !reduced() && element.isConnected
      && style && /[1-9]/.test(style.transitionDuration || "");
    if (!animated) { finish(); return; }
    // transitionend is the signal; the timer covers a transition that never
    // starts (the element was already in its closed look, or is not drawn).
    const onEnd = event => {
      if (event.target !== element) return;
      if (element.getAnimations?.().some(a => a.transitionProperty && a.playState === "running")) return;
      finish();
    };
    const timer = window.setTimeout(finish, ms(durationToken) + 80);
    element.addEventListener("transitionend", onEnd);
    element.addEventListener("transitioncancel", onEnd);
    record.cleanup = () => {
      window.clearTimeout(timer);
      element.removeEventListener("transitionend", onEnd);
      element.removeEventListener("transitioncancel", onEnd);
    };
  }

  // Light and dark change in one step: without it the page flipped at once
  // while sidebar, composer and fields followed over 120-320 ms each.
  function switchTheme(apply) {
    const root = document.documentElement;
    const change = () => {
      root.classList.add("is-theme-switching");
      try {
        apply();
        // Compute the palette in this style change. A tap during the
        // cross-fade must already be able to start its own transition.
        void root.offsetWidth;
      } finally {
        root.classList.remove("is-theme-switching");
      }
    };
    if (!reduced() && typeof document.startViewTransition === "function") {
      try {
        return document.startViewTransition(change);
      } catch (_) { /* fall through: change in one frame */ }
    }
    change();
    return null;
  }

  // The press under a finger. CSS :active alone cannot do it: the rest
  // state of each control names its own transitions, so the step would
  // snap back instead of gliding; and WebKit only draws :active under a
  // finger where someone listens to touchstart (the empty listener below,
  // for the :active tones of rows and links).
  const PRESSABLE = "button, [role='button'], [role='tab'], [role='switch'], [role='menuitem'], "
    + "[role='menuitemradio'], [role='menuitemcheckbox'], [role='option'], summary";
  const touch = window.matchMedia?.("(hover: none) and (pointer: coarse)");
  let pressed = null;
  let releaseTiming;

  function release(event) {
    if (!pressed || (event && event.pointerId !== pressed.pointerId)) return;
    const { element } = pressed;
    pressed = null;
    element.removeAttribute("data-pressed");
    if (reduced() || !element.isConnected || typeof element.animate !== "function") return;
    // The implicit last frame is the control's own shadow, including
    // focus changes. No read/write/read of its styles before the click.
    element.animate([{ boxShadow: "var(--press-shadow)", offset: 0 }], releaseTiming);
  }

  function press(event) {
    if (event.pointerType !== "touch" || !event.isPrimary || !touch?.matches) return;
    release();
    const element = event.target.closest?.(PRESSABLE);
    if (!element || element.matches(":disabled, [aria-disabled='true'], [inert] *")) return;
    // Sheets and switches have their own feedback. A long press in the
    // chat list opens the menu without tinting the row (layout.css).
    if (element.closest("[data-sheet], #bookmarksContainer")
        || element.matches("#systemPromptModal[data-presentation='page'] .settings-body input[role='switch']")) return;
    releaseTiming ??= { duration: ms("release"), easing: ease("out") };
    pressed = { element, pointerId: event.pointerId };
    element.setAttribute("data-pressed", "");
  }

  if (typeof document !== "undefined") {
    document.addEventListener("touchstart", () => {}, { passive: true });
    document.addEventListener("pointerdown", press, true);
    // pointercancel: the finger began to scroll, the press was none.
    for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, release, true);
  }

  App.motion = { ms, ease, reduced, finger, carry, hold, resume, leave, cancelLeave, switchTheme, isLeaving: element => leaving.has(element) };
})();
