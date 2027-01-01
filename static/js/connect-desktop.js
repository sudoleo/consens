// The app opens this tab. Keep the request across sign-in, then load the
// confirmation and the return to this tab (desktop-pairing.js).
(function () {
  "use strict";
  const App = window.App;
  const KEY = "consensio.desktopCall.v1";
  // As long as the program waits and a code is valid.
  const LIFE_MS = 10 * 60 * 1000;
  const STATE = /^[A-Za-z0-9_-]{32,64}$/;

  // `raw`: every value the address had under each name (app-bootstrap.js).
  function read(raw) {
    const only = name => raw?.[name]?.length === 1 ? raw[name][0] : "";
    const type = only("connect"), state = only("state");
    if (type === "desktop-update") return { update: true };
    if (type === "done") {
      if (raw.port?.length || raw.opened?.length) return null;
      if (!raw.state?.length) return { done: true };
      return STATE.test(state) ? { done: true, state } : null;
    }
    const port = only("port");
    if (!["desktop", "mac"].includes(type) || !/^[1-9]\d{3,4}$/.test(port) || port < 1024 || port > 65535 ||
      !STATE.test(state) || (raw.opened?.length && !/^\d{13}$/.test(only("opened")))) return null;
    return { port: Number(port), state };
  }

  // A sign-in reloads this page, so the call waits in this tab meanwhile.
  function keep(value, at = Date.now()) {
    try {
      if (value) sessionStorage.setItem(KEY, JSON.stringify({ ...value, at }));
      else sessionStorage.removeItem(KEY);
    } catch (_) { /* no storage: the call lives as long as this page */ }
  }
  const raw = App.takeDesktopCall?.();
  const arrived = read(raw);
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(KEY)); } catch (_) { /* optional */ }
  const resume = !raw && window.location.hash !== "#connect";
  const back = arrived?.state || saved?.back;
  let done = arrived?.done || (resume && saved?.done);
  let call = done ? null : arrived;
  const older = raw ? !raw.opened?.length : saved?.older;
  const started = resume ? saved?.at : Number(raw?.opened?.[0] ?? Date.now());
  if (!resume || done) keep(call?.port && older ? { ...call, older } : call, started);
  else if (Number.isSafeInteger(started) && !saved.pairing) {
    call = saved.update === true ? { update: true } : read({ connect: ["desktop"], port: [String(saved.port)], state: [String(saved.state)] });
  }
  if (raw && !arrived) setTimeout(expired, 0);
  function expired() {
    call = null;
    keep(null);
    App.toast?.({ message: "The connection request expired. Open consens on your computer to start again." });
  }
  let askedToSignIn = false;
  let running = false;
  let owner = null;
  let request = null;
  const fresh = () => started <= Date.now() && Date.now() - started < LIFE_MS;
  function afterSwitch() {
    const pending = request || call;
    return () => {
      if (!pending || !fresh()) return false;
      keep(pending, started);
      return true;
    };
  }

  async function go() {
    if ((!call && !done) || running || !App.connect) return;
    if (call && !fresh()) return expired();
    const user = window.auth?.currentUser;
    if (!user) {
      if (askedToSignIn || !App.authState?.known || App.authState.uid || !App.openAuthModal) return;
      askedToSignIn = true;
      if (done && saved?.pairing) keep({ ...saved, done, back }, saved.at);
      App.openAuthModal("login", null, "connect", { lead: done ? "Log in again to continue setup." : call.update ? "Log in to update consens on your computer." : "Log in to connect your computer." });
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
      if (call && !fresh()) return expired();
      if (!current()) return;
      request = call;
      call = null;
      await App.desktopPairing.run({ call: request, saved, older, state: back, until: started + LIFE_MS, current, keep });
      request = null;
      done = false;
    } finally {
      running = false;
    }
  }

  function cancelPending() {
    if (window.auth?.currentUser) return;
    done = false;
    call = null;
    keep(null);
  }
  function cancelReturn() { done = false; }
  App.connectDesktop = { read, check: go, cancelReturn, cancelPending, afterSwitch, pending: () => Boolean(call && fresh()) };
  if (call || done) {
    window.addEventListener("consensio:auth-state", () => setTimeout(go, 0));
    App.connect?.subscribe(change => {
      // A load, confirmation or retry may outlive the account that started it.
      if (owner && change?.account) {
        if (window.auth?.currentUser && (call || request || done)) {
          App.toast?.({ message: "Your account changed. Start the connection again in the consens app." });
        }
        owner = request = call = null;
        done = false;
        keep(null);
      }
      setTimeout(go, 0);
    });
    setTimeout(go, 0);
  }
})();
