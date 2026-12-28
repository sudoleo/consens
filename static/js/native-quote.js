// On iPhone the drawer owns a drag to the right. To the left a paragraph
// can follow the finger into the quote slot. No action until release.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native?.can("chat-controls")) return;
  if (!window.PointerEvent) return;

  const answers = "#agentAnswerBody, #consensusAnswerBody, .agent-progress-update, .thread-history-answer-body, .review-message-text";
  const interactive = "a, button, input, [role=button], [contenteditable], [data-own-swipe], .cx-claim, pre, code, table, math";
  const slop = 10, threshold = 66;
  const returning = new WeakMap();
  let drag = null;

  function target() {
    if (document.hidden || document.getSelection()?.isCollapsed === false) return null;
    return App.nativeChat?.quoteTarget();
  }

  function start(event) {
    if (drag) cancel();
    if (!event.isPrimary || event.pointerType !== "touch" || event.clientX < threshold) return;
    const paragraph = event.target.closest?.("p, li");
    if (!paragraph?.closest(answers) || event.target.closest(interactive)) return;
    if (paragraph.matches("li") && paragraph.querySelector("ul, ol, p, pre, table")) return;
    const owner = target();
    if (!owner) return;
    drag = {
      id: event.pointerId, paragraph, owner, x: event.clientX, y: event.clientY,
      frame: 0, distance: 0, origin: 0, shift: null, armed: false, reduced: App.motion?.reduced?.()
    };
  }

  function badge(y) {
    const icon = document.createElement("span");
    icon.className = "quote-swipe";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M10 5 3 11l7 6v-4c5 0 8.5 1.5 11 6-1-8-4.5-10-11-10Z"/></svg>';
    icon.style.top = y + "px";
    document.body.append(icon);
    return icon;
  }

  function paint(swipe) {
    swipe.frame = 0;
    if (drag !== swipe) return;
    if (!swipe.icon) {
      // The old animation overrides inline translate until it ends. Catch
      // it on the first painted pull, never for a tap or a vertical scroll.
      const previous = returning.get(swipe.paragraph);
      if (previous) {
        swipe.origin = -parseFloat(getComputedStyle(swipe.paragraph).translate) || 0;
        returning.delete(swipe.paragraph);
        previous.cancel();
      }
      swipe.icon = badge(swipe.y);
    }
    const progress = Math.min(1, (swipe.distance - slop) / (threshold - slop));
    const extra = Math.max(0, swipe.distance - threshold);
    const icon = swipe.icon;
    icon.classList.toggle("is-armed", swipe.armed);
    icon.style.opacity = String(Math.min(1, progress * 1.35));
    if (swipe.reduced) return;
    // The paper yields a little further once the arrow has clicked in.
    const pull = 48 * progress + 12 * extra / (extra + 45);
    // Keep the 60px limit even when starting halfway out.
    swipe.shift = swipe.origin + pull * (1 - swipe.origin / 60);
    swipe.paragraph.style.translate = -swipe.shift + "px";
    icon.style.translate = (1 - progress) * 32 + "px -50%";
  }

  function move(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = drag.x - event.clientX, dy = Math.abs(event.clientY - drag.y);
    if (!drag.moving) {
      if (Math.max(Math.abs(dx), dy) < slop) return;
      if (dx < slop || dx < 2 * dy || !drag.paragraph.isConnected || target() !== drag.owner) return cancel();
      const text = drag.paragraph.innerText.trim();
      if (!text || text.length > 1200) return cancel();
      drag.text = text;
      drag.moving = true;
    }
    if (dy > 64 || dx < 0) return cancel();
    drag.distance = Math.max(slop, dx);
    const armed = dx >= (drag.armed ? threshold - 14 : threshold);
    if (armed && !drag.armed) App.haptic?.("selection");
    drag.armed = armed;
    if (!drag.frame) {
      const swipe = drag;
      drag.frame = requestAnimationFrame(() => paint(swipe));
    }
  }

  function cancel() {
    const swipe = drag;
    drag = null;
    if (!swipe?.moving) return;
    if (swipe.frame) cancelAnimationFrame(swipe.frame);
    const { paragraph } = swipe;
    if (swipe.shift != null) paragraph.style.removeProperty("translate");
    if (swipe.shift) {
      const flight = paragraph.animate([{ translate: -swipe.shift + "px" },
        { translate: swipe.shift * .045 + "px", offset: .72 }, { translate: "0px" }],
        { duration: App.motion.ms("sheet"), easing: App.motion.ease("standard") });
      returning.set(paragraph, flight);
      const finish = () => {
        if (returning.get(paragraph) !== flight) return;
        returning.delete(paragraph);
        App.passages?.schedule();
      };
      flight.finished.then(finish, finish);
    }
    if (swipe.icon) {
      const icon = swipe.icon;
      const remove = () => icon.remove();
      icon.animate([{ opacity: 0, scale: swipe.reduced ? 1 : .65 }],
        { duration: swipe.reduced ? 0 : App.motion.ms("press"), easing: App.motion.ease("in") })
        .finished.then(remove, remove);
    }
  }

  function end(event) {
    const swipe = drag;
    if (!swipe || swipe.id !== event.pointerId) return;
    if (swipe.moving && event.type === "pointerup") move(event);
    if (swipe !== drag) return;
    cancel();
    if (event.type !== "pointerup" || !swipe.armed || !swipe.paragraph.isConnected
        || swipe.owner !== target() || swipe.paragraph.innerText.trim() !== swipe.text) return;
    const range = document.createRange();
    range.selectNodeContents(swipe.paragraph);
    App.quote.add(App.reviewMessage?.quoted(swipe.paragraph, swipe.text) || swipe.text, range);
    App.trackAppEvent?.("app_quote_asked", { source: "consensus" });
  }

  const options = { capture: true, passive: true };
  document.addEventListener("pointerdown", start, options);
  document.addEventListener("pointermove", move, options);
  document.addEventListener("pointerup", end, options);
  document.addEventListener("pointercancel", end, options);
  document.addEventListener("selectionchange", () => {
    if (drag && !document.getSelection()?.isCollapsed) cancel();
  });
  document.addEventListener("visibilitychange", cancel);
  window.addEventListener("consensio:auth-state", cancel);
  window.addEventListener("blur", cancel);
})();
