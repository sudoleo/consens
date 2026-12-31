// App.connectDesktop: the consens program on the user's computer opens
// /app?connect=desktop&port=…&state=… in the browser (docs/connect.md,
// "Einrichten ohne Terminal"; an older one says connect=mac). This page gets a code for the account that is
// signed in here and hands it to the program, which listens on this very
// computer; the program shows the account and asks before it connects. It then
// comes back with /app?connect=done. /app?connect=desktop-update shows where a
// newer program is.
//
// Anyone can put such a call behind a link. Check it before keeping it.
// desktop-pairing.js checks it again before handing a code to the local
// program, and only after consent or a recent download by the same account.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.desktopCall.v1";
  // As long as the program waits and a code is valid.
  const LIFE_MS = 10 * 60 * 1000;
  const STATE = /^[A-Za-z0-9_-]{32,64}$/;

  // `raw`: every value the address had under each name (app-bootstrap.js).
  function read(raw) {
    const only = name => (Array.isArray(raw?.[name]) && raw[name].length === 1 ? String(raw[name][0]) : "");
    if (only("connect") === "done") return { done: true };
    if (only("connect") === "desktop-update") return { update: true };
    if (!["desktop", "mac"].includes(only("connect"))) return null;
    const port = only("port"), state = only("state");
    if (!/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || !STATE.test(state)) return null;
    return { port: Number(port), state };
  }

  // A sign-in reloads this page, so the call waits in this tab meanwhile.
  function keep(value, at = Date.now()) {
    try {
      if (value) sessionStorage.setItem(KEY, JSON.stringify({ ...value, at }));
      else sessionStorage.removeItem(KEY);
    } catch (_) { /* no storage: the call lives as long as this page */ }
  }
  function kept() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
      // The program may have used its code in time and returned later.
      if (typeof saved?.pairing === "string" && saved.pairing) return { pairing: saved.pairing };
      if (!saved || !Number.isSafeInteger(saved.at) || saved.at > Date.now() || Date.now() - saved.at >= LIFE_MS) return null;
      started = saved.at;
      if (saved.update === true) return { update: true };
      return read({ connect: ["desktop"], port: [String(saved.port)], state: [String(saved.state)] });
    } catch (_) { return null; }
  }

  let started = Date.now();
  const raw = App.takeDesktopCall?.();
  const arrived = read(raw);
  if (!arrived && (raw || window.location.hash === "#connect")) keep(null);
  let pairing = "";
  let call = null;
  if (arrived?.done) {
    pairing = kept()?.pairing || "";
    keep(null);
  } else {
    if (arrived) keep(arrived);
    call = arrived || kept();
    if (call?.pairing) call = null;
  }
  let done = Boolean(arrived?.done);
  let askedToSignIn = false;
  let running = false;
  let owner = null;
  let request = null;
  const fresh = () => started <= Date.now() && Date.now() - started < LIFE_MS;
  function afterSwitch() {
    const pending = request || call;
    const at = started;
    return () => {
      if (!pending || at > Date.now() || Date.now() - at >= LIFE_MS) return false;
      keep(pending, at);
      return true;
    };
  }

  async function go() {
    if ((!call && !done) || running || !App.connect) return;
    if (call && !fresh()) {
      call = null;
      keep(null);
      App.toast?.({ message: "The connection request expired. Open consens on your computer to start again." });
      return;
    }
    const user = window.auth?.currentUser;
    if (!user) {
      if (!call || askedToSignIn || !App.authState?.known || App.authState.uid || !App.openAuthModal) return;
      askedToSignIn = true;
      App.openAuthModal("login", null, "connect", { lead: call.update ? "Log in to update consens on your computer." : "Log in to connect your computer." });
      return;
    }
    if (App.planAccess?.uid !== user.uid) return;
    // The sign-in made here is about to reload the page, which goes on then.
    if (App.reloadingAfterSignIn) return;
    if (!App.connect.allowed().length) {
      const restore = afterSwitch();
      call = null; done = false;
      keep(null);
      App.toast?.({ message: "Your own plans aren’t available for this account yet.",
        action: { label: "Switch account", onAction: () => App.switchConnectAccount?.(restore) } });
      return;
    }
    running = true;
    owner = user;
    const returning = done;
    const current = () => (returning ? done : fresh()) && owner === user && user === window.auth?.currentUser && user.uid === App.planAccess?.uid;
    try {
      if (App.later && !await App.later.load("connect-setup")) return;
      if (!current()) return;
      request = call;
      call = null;
      await App.desktopPairing.run({ call: request, pairing, current, keep });
      request = null;
      done = false;
    } finally {
      running = false;
    }
  }

  function cancelPending() {
    if (!call || window.auth?.currentUser) return;
    call = null;
    keep(null);
  }
  function cancelReturn() { done = false; }
  App.connectDesktop = { read, check: go, cancelReturn, cancelPending, afterSwitch, pending: () => Boolean(call && fresh()), go: target => window.location.replace(target) };
  if (call || done) {
    window.addEventListener("consensio:auth-state", () => setTimeout(go, 0));
    App.connect?.subscribe(change => {
      // A load, confirmation or retry may outlive the account that started it.
      if (owner && change?.account) {
        owner = request = call = null;
        done = false;
        keep(null);
      }
      setTimeout(go, 0);
    });
    setTimeout(go, 0);
  }
})();
