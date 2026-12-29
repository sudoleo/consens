// =====================================================================
// disclosure.js
// Every <details> in /app opens and closes with the same soft height
// change: the sources list, the check details, earlier
// answer versions, the Google cards, the panel rows, the Settings notes.
// "Thought for …" (agent-activity.js) and the Watch settings (watch.js)
// already move their own way; they stop the click (preventDefault) and are
// left alone, as is anything marked data-disclosure="static".
//
// The <details> keeps its native semantics: the toggle event, the open
// attribute and find-in-page work as before; only a pointer or keyboard
// activation of its summary is animated. With "reduce motion" it opens at
// once. App.disclosure.toggle(details, open?) animates from script.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const running = new WeakMap(); // details -> { motion, open } while it moves
  const folded = new WeakMap();

  function closedHeight(details, summary, box) {
    // An open summary can have different padding or contain the entire
    // expanded question. Remember its closed box, even across a reversal.
    const rest = folded.get(summary);
    if (rest && rest.width === box.width) return rest.height;
    // A restored or rewrapped title needs its folded styles at this width.
    // Removing 'open' for the measurement would send a native toggle event.
    details.dataset.disclosing = "measure";
    const head = summary.getBoundingClientRect();
    const style = getComputedStyle(details);
    const height = head.bottom - details.getBoundingClientRect().top
      + (parseFloat(getComputedStyle(summary).marginBottom) || 0)
      + (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    delete details.dataset.disclosing;
    return Math.max(0, height);
  }

  function stop(details) {
    const current = running.get(details);
    if (!current) return;
    running.delete(details);
    details.classList.remove("is-disclosing");
    delete details.dataset.disclosing;
    current.motion.onfinish = null;
    current.motion.cancel();
  }

  // `open` defaults to the other state than the one it is in or heading for:
  // a second click while it moves turns it round from where it is.
  function toggle(details, open) {
    if (typeof open !== "boolean") open = running.has(details) ? !running.get(details).open : !details.open;
    const summary = details.querySelector(":scope > summary");
    if (!summary || (App.motion?.reduced?.() ?? false) || typeof details.animate !== "function") {
      stop(details);
      details.open = open;
      return;
    }
    const box = details.getBoundingClientRect();
    const from = box.height;
    if (!details.open && from) folded.set(summary, box);
    stop(details);
    let to;
    if (open) {
      details.open = true;
      to = details.getBoundingClientRect().height;
    } else {
      to = closedHeight(details, summary, box);
    }
    if (Math.abs(to - from) < 1) {
      details.open = open;
      return;
    }
    details.classList.add("is-disclosing");
    // Which way it moves, for what should go with it (a surface that fades as
    // its card folds, model-answer-reader.css).
    details.dataset.disclosing = open ? "open" : "close";
    const motion = details.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      {
        duration: App.motion?.ms?.("state") ?? 200,
        easing: App.motion?.ease?.(open ? "out" : "standard") ?? "ease",
      }
    );
    running.set(details, { motion, open });
    motion.onfinish = motion.oncancel = () => {
      if (running.get(details)?.motion !== motion) return;
      running.delete(details);
      details.classList.remove("is-disclosing");
      delete details.dataset.disclosing;
      if (!open) details.open = false;
    };
  }

  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const summary = event.target.closest?.("summary");
    const details = summary?.parentElement;
    if (!details || details.tagName !== "DETAILS" || details.querySelector(":scope > summary") !== summary) return;
    if (details.closest("[data-disclosure='static']")) return;
    // A link or a control inside the summary does its own thing.
    const control = event.target.closest("a, button, input, select, textarea, label");
    if (control && summary.contains(control) && control !== summary) return;
    event.preventDefault();
    toggle(details);
  });

  // Button disclosures have no native summary. Keep the content laid out
  // through the fold and reverse from its actual height on a second tap.
  // The button owns aria-expanded, which changes immediately.
  const panels = new WeakMap();
  // Computed styles are live. Copy the insets before cancelling a fold:
  // a partially closed panel can be shorter than its normal padding.
  function panelFrame(element, height) {
    const style = height && getComputedStyle(element);
    return {
      height: height + "px", opacity: style ? style.opacity : "0",
      overflow: "hidden", boxSizing: "border-box", minHeight: "0",
      paddingTop: style ? style.paddingTop : "0", paddingBottom: style ? style.paddingBottom : "0",
      marginTop: style ? style.marginTop : "0", marginBottom: style ? style.marginBottom : "0",
    };
  }

  function panel(element, open, show = visible => { element.hidden = !visible; }, { partial = false } = {}) {
    const previous = panels.get(element);
    const from = element.getBoundingClientRect().height;
    const start = panelFrame(element, from);
    previous?.cancel();
    panels.delete(element);
    delete element.dataset.disclosing;
    element.inert = false;
    if (App.motion?.reduced?.() || !element.animate || !element.isConnected) {
      show(open);
      return;
    }
    // A clamped message keeps its first lines. Measure the folded box,
    // then clip the full text to that height until the last frame.
    // Folded for a moment, a page read at its end gets shorter and the browser
    // moves it: it stands again where it was before anything is painted.
    const y = window.scrollY;
    if (open || partial) show(open);
    const to = open || partial ? element.getBoundingClientRect().height : 0;
    if (Math.abs(to - from) < 1) {
      show(open);
      return;
    }
    const end = panelFrame(element, to);
    if (partial && !open) {
      show(true);
      if (window.scrollY !== y) window.scrollTo({ top: y, behavior: "instant" });
    }
    element.inert = !open && !partial;
    element.dataset.disclosing = open ? "open" : "close";
    const animation = element.animate([start, end], {
      fill: "both",
      duration: App.motion?.ms?.("state") ?? 200,
      easing: App.motion?.ease?.(open ? "out" : "standard") ?? "ease",
    });
    panels.set(element, animation);
    animation.onfinish = animation.oncancel = () => {
      if (panels.get(element) !== animation) return;
      panels.delete(element);
      delete element.dataset.disclosing;
      if (!open) show(false);
      element.inert = false;
      animation.cancel();
    };
  }

  App.disclosure = { toggle, panel };
})();
