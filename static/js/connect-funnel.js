// A completed setup can still be waiting for its answer while another is open.
// No tracking ID or browser storage. The existing Umami hook forwards only
// the small set of categories it has allowed through.
(function () {
  "use strict";
  const App = window.App;
  const events = {
    opened: "app_connect_opened", download: "app_connect_download", computer_connected: "app_connect_computer",
    plan_chosen: "app_connect_plan_chosen", line: "app_connect_line", access_decided: "app_connect_access_decided",
    provider_ready: "app_connect_provider_ready", setup_done: "app_connect_setup_done", first_answer: "app_connect_first_answer",
  };
  const errors = new Set(["pairing", "access", "provider", "models", "offline", "limit", "download", "unknown"]);
  const systems = ["mac", "windows", "linux", "mobile", "other"];
  const order = ["opened", "plan_chosen", "download", "line", "computer_connected", "access_decided", "provider_ready"];
  let run = null;
  let waiting = null;

  function system() {
    if (App.connect?.handheld?.()) return "mobile";
    const os = navigator.userAgentData?.platform || navigator.platform || "";
    return /^win/i.test(os) ? "windows" : /^mac/i.test(os) ? "mac" : /linux|cros/i.test(os) ? "linux" : "other";
  }

  function current() {
    if (run && run.uid !== window.auth?.currentUser?.uid) run = null;
    if (waiting && waiting.uid !== window.auth?.currentUser?.uid) waiting = null;
    return run;
  }

  function allowed() {
    const dnt = navigator.doNotTrack || window.doNotTrack;
    return !navigator.globalPrivacyControl && dnt !== "1" && dnt !== "yes" && localStorage.getItem("umami.disabled") === null;
  }

  function emit(name, data) {
    if (allowed()) App.trackAppEvent?.(name, data);
  }

  // The download and the local program already have a one-off handover.
  // Resume from those UI steps without sending them or a tracking key again.
  function resume(download = false) {
    const uid = window.auth?.currentUser?.uid;
    if (!uid || current()) return;
    const seen = new Set(download ? order.slice(0, 3) : ["opened"]);
    run = { uid, system: system(), seen, last: download ? "download" : "opened", error: "unknown" };
  }

  // Closing the window that offered the download does not cancel the
  // invitation. A live tab can report an exit when that invitation lapses.
  function defer(until) {
    if (current()) run.until = until;
  }
  function handOff() { run = null; }

  function step(name) {
    try {
      if (!Object.hasOwn(events, name) || !window.auth?.currentUser) return;
      current();
      if (name === "first_answer") {
        if (!waiting) return;
        const finished = waiting;
        waiting = null;
        emit(events[name], { system: finished.system, step: name });
        return;
      }
      if (name === "opened" && !run) run = { uid: window.auth.currentUser.uid, system: system(), seen: new Set() };
      if (!run) return;
      if (name === "opened") run.closed = false;
      if (run.seen.has(name)) return;
      const active = run;
      active.seen.add(name);
      if (name === "setup_done") {
        waiting = active;
        run = null;
      } else if (order.indexOf(name) > order.indexOf(active.last)) {
        active.last = name;
        active.error = "unknown";
      }
      emit(events[name], { system: active.system, step: name });
    } catch (_) { /* Measurement must never hold up setup. */ }
  }

  function error(code) {
    if (errors.has(code) && current()) run.error = code;
  }
  function close() {
    if (!current()) return;
    const ended = run;
    if (ended.last === "download" && ended.until > Date.now()) {
      if (!ended.closed) setTimeout(() => {
        if (current() === ended && ended.closed) {
          ended.closed = false;
          close();
        }
      }, ended.until - Date.now());
      ended.closed = true;
      return;
    }
    run = null;
    try {
      emit("app_connect_exit", { system: ended.system, step: ended.last, error: ended.error });
    } catch (_) { /* The dialog still closes. */ }
  }

  // Called only by Umami's data-before-send, after its domain, DNT,
  // automation and operator checks. Never pass along a URL, title or referrer.
  function count(name, data) {
    try {
      const { system, step, error } = data || {};
      if (!allowed() || !systems.includes(system) || !Object.hasOwn(events, step)) return false;
      const exit = name === "app_connect_exit";
      if (exit ? !order.includes(step) || !errors.has(error) : name !== events[step] || error !== undefined) return false;
      const event = exit ? { system, step, error } : { system, step };
      fetch("/api/connect-funnel", { method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(event), keepalive: true }).catch(() => {});
      return event;
    } catch (_) { return false; }
  }

  window.addEventListener("consensio:auth-state", current);
  window.addEventListener("pagehide", event => { if (!event.persisted) close(); });
  App.connectFunnel = Object.freeze({ step, error, close, count, resume, handOff, defer });
})();
