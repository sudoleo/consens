// App.holdGuard: an answer to a card counts only for the question the person
// had before them. The chat's own card (agent-chat.js) and those of helpers
// and of several models (connect-hold.js) go by it.
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // What a card asks: the pause, how many halts have joined it, for a tool of
  // the user's own the exact call it shows, and for the user's own computer the
  // whole question as it came (connect.js readHold).
  function seen(hold) {
    return { id: hold.id, mcpHash: hold.mcp?.hash,
      revision: Number.isInteger(hold.revision) && hold.revision > 0 ? hold.revision : 0, ...(hold.shown ? { shown: hold.shown } : {}) };
  }
  const same = (a, b) => Boolean(a && b) && a.id === b.id && a.revision === b.revision && a.mcpHash === b.mcpHash && a.shown === b.shown;

  // A card, or a reason that joined it, may come up right under a finger on
  // its way down, which meant what stood there before, or the page itself. So
  // for a moment nobody can have read it, it takes no answer. Its buttons say
  // so without looking different (data-settling), and none is `disabled`, which
  // would drop the focus.
  const SETTLE_MS = 500;
  const waiting = new WeakMap(); // host -> {timer, buttons}
  function holdStill(event) {
    if (!waiting.has(event.currentTarget) || !event.target.closest("button, .agent-ask-secret")) return;
    if (event.type === "keydown" && event.key !== "Enter") return;
    event.stopPropagation();
    // The card cannot take the key yet, but the input method still needs Enter.
    if (event.type === "keydown" && event.target.matches("textarea") && App.isComposingKey(event)) return;
    event.preventDefault();
  }
  function settle(host) {
    settled(host);
    for (const type of ["click", "keydown"]) host.addEventListener(type, holdStill, true);
    const buttons = [...host.querySelectorAll('button:not([aria-disabled="true"])')];
    for (const button of buttons) {
      button.dataset.settling = "";
      button.setAttribute("aria-disabled", "true");
    }
    waiting.set(host, { buttons, timer: setTimeout(settled, SETTLE_MS, host) });
  }
  function settled(host) {
    const now = waiting.get(host);
    if (!now) return;
    clearTimeout(now.timer);
    waiting.delete(host);
    for (const button of now.buttons) {
      delete button.dataset.settling;
      button.removeAttribute("aria-disabled");
    }
  }

  // The card goes as after an answer that counted, so somebody has to say that
  // this one did not. Not after a try that got lost: that one may have counted.
  function late(tried) {
    if (!tried) App.showPopup?.("Too late: this question was already settled.");
  }

  App.holdGuard = Object.freeze({ seen, same, late, settle, settling: host => waiting.has(host) });
})();
