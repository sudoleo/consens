// =====================================================================
// run-clock.js
// App.runClock: how long a chat has been at work, beside its name in the list
// (inbox.js, connect-tasks.js, run-view.js). Seconds in the first minute, then
// whole minutes: a list that counts seconds for an hour never comes to rest.
// All clocks change in the same moment, and only while somebody can see them.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  // node -> when its work began
  const clocks = new Map();
  let timer = 0;

  // Nothing in the first second: a zero says nothing.
  function words(since) {
    const gone = Date.now() - since;
    if (gone < SECOND) return "";
    return gone < MINUTE ? App.format.duration(gone) : App.format.duration(Math.floor(gone / MINUTE) * MINUTE, { minutes: true });
  }

  function write(node, since) {
    const text = words(since);
    if (node.textContent !== text) node.textContent = text;
  }

  function wait() {
    const now = Date.now();
    let least = MINUTE;
    for (const since of clocks.values()) {
      const gone = now - since;
      least = Math.min(least, gone < MINUTE ? SECOND - now % SECOND : MINUTE - gone % MINUTE);
    }
    return least + 5;
  }

  function beat() {
    clearTimeout(timer);
    timer = 0;
    for (const [node, since] of clocks) {
      if (node.isConnected) write(node, since);
      else clocks.delete(node);
    }
    if (clocks.size && document.visibilityState !== "hidden") timer = setTimeout(beat, wait());
  }

  // `since`: 0 where nobody knows it.
  function show(node, since) {
    if (!since) { stop(node); node.textContent = ""; return; }
    if (clocks.get(node) === since) return;
    clocks.set(node, since);
    // The words are already in the page's language.
    node.setAttribute("data-i18n-skip", "");
    write(node, since);
    clearTimeout(timer);
    timer = setTimeout(beat, wait());
  }

  // The place is free for other words.
  function stop(node) {
    clocks.delete(node);
  }

  document.addEventListener("visibilitychange", beat);
  App.runClock = Object.freeze({ show, stop });
})();
