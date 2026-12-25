// App.lowLimit: says once that what answers the next message is nearly used
// up: today's allowance at consens or a window of the user's own plan, the
// same way for both. sidebar-quota.js calls it with what the ring shows, on
// every change. Once per window: until it is full again the ring says it.
(function () {
  "use strict";
  const App = window.App;
  const KEY = "consensio:low-limits";

  function told() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { return {}; }
  }
  // Without storage it still holds for this page.
  const here = {};

  // { pot, share, label, until, full }: `until` is when that window is full again.
  function tell({ pot, label, until, full }) {
    const now = Date.now();
    const known = told();
    // The providers' times for one window differ by moments: a window is
    // known until the time it was told with, whatever the next number says.
    if (!(until > now) || Math.max(known[pot] || 0, here[pot] || 0) > now) return;
    // Nobody is looking, or something of the user's own stands there, such as
    // an Undo that would run out for this: the next change asks again.
    if (document.hidden || App.toast.current()) return;
    here[pot] = until;
    const kept = Object.fromEntries(Object.entries(known).filter(([, time]) => time > now));
    try { localStorage.setItem(KEY, JSON.stringify({ ...kept, [pot]: until })); } catch (_) { /* `here` has it */ }
    App.toast({ message: full ? `${label} ${full}.` : label, key: "low-limit",
      action: { label: App.t("Limits"), onAction: () => { App.usageLimit.openLimits(); } } });
  }

  App.lowLimit = Object.freeze({ tell });
})();
