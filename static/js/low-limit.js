// App.lowLimit: says once that what answers the next message is nearly used
// up: today's allowance at consens or a window of the user's own plan, the
// same way for both. sidebar-quota.js calls it with what the next message uses, on
// every change. Once per window: until it is full again the page Limits says it.
(function () {
  "use strict";
  const App = window.App;
  const KEY = "consensio:low-limits";

  function told() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { return {}; }
  }
  // Without storage it still holds for this page.
  const here = {};

  let active;
  function tell(shown, mark) {
    const now = Date.now();
    const valid = shown?.until > now;
    if (active?.handle.ended) active = null;
    if (active && (!valid || active.pot !== shown.pot)) {
      active.handle.cancel();
      active = null;
    }
    if (!valid) return;
    const { pot, plan, provider, left, until, full } = shown;
    const message = [App.t("{share} left", { share: left }), full].filter(Boolean).join(" · ");
    if (active) {
      if (message !== active.message) active.handle.update({ message });
      active.message = message;
      return;
    }
    const known = told();
    // The providers' times for one window differ by moments: a window is
    // known until the time it was told with, whatever the next number says.
    if (Math.max(known[pot] || 0, here[pot] || 0) > now) return;
    // Nobody is looking, or something of the user's own stands there, such as
    // an Undo that would run out for this: the next change asks again.
    if (document.hidden || App.toast.current()) return;
    here[pot] = until;
    const kept = Object.fromEntries(Object.entries(known).filter(([, time]) => time > now));
    try { localStorage.setItem(KEY, JSON.stringify({ ...kept, [pot]: until })); } catch (_) { /* `here` has it */ }
    const period = plan === "consens" ? App.t("Daily allowance")
      : shown.window === "five_hour" ? App.t("5-hour limit") : App.t("Weekly limit");
    const handle = App.toast({ heading: provider + " · " + period, mark: mark(plan), message, key: "low-limit",
      action: { label: App.t("Limits"), onAction: () => { App.usageLimit.openLimits(); } } });
    if (handle) active = { handle, pot, message };
  }

  App.lowLimit = Object.freeze({ tell });
})();
