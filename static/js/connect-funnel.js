// One setup in this tab, including its first completed own-plan answer.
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
  let run = null;

  function system() {
    if (App.connect?.handheld?.()) return "mobile";
    const os = navigator.userAgentData?.platform || navigator.platform || "";
    return /^win/i.test(os) ? "windows" : /^mac/i.test(os) ? "mac" : /linux|cros/i.test(os) ? "linux" : "other";
  }

  function current() {
    if (run && run.uid !== window.auth?.currentUser?.uid) run = null;
    return run;
  }

  function allowed() {
    const dnt = navigator.doNotTrack || window.doNotTrack;
    return !navigator.globalPrivacyControl && dnt !== "1" && dnt !== "yes" && localStorage.getItem("umami.disabled") === null;
  }

  function emit(name, data) {
    if (allowed()) App.trackAppEvent?.(name, data);
  }

  function step(name) {
    try {
      if (!Object.hasOwn(events, name) || !window.auth?.currentUser) return;
      if (name === "opened" && (!current() || run.seen.has("setup_done"))) {
        run = { uid: window.auth.currentUser.uid, system: system(), seen: new Set() };
      }
      if (!current() || run.seen.has(name)) return;
      if (name === "first_answer" && !run.seen.has("setup_done")) return;
      run.seen.add(name);
      run.last = name;
      run.error = "unknown";
      emit(events[name], { system: run.system, step: name });
    } catch (_) { /* Measurement must never hold up setup. */ }
  }

  function error(code) {
    if (errors.has(code) && current()) run.error = code;
  }
  function close() {
    if (!current() || run.seen.has("setup_done")) return;
    const ended = run;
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
      if (exit ? !errors.has(error) : name !== events[step]) return false;
      const event = exit ? { system, step, error } : { system, step };
      fetch("/api/connect-funnel", { method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(event), keepalive: true }).catch(() => {});
      return event;
    } catch (_) { return false; }
  }

  window.addEventListener("consensio:auth-state", current);
  window.addEventListener("pagehide", event => { if (!event.persisted) close(); });
  App.connectFunnel = Object.freeze({ step, error, close, count });
})();
