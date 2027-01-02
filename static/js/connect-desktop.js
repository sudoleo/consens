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
    if (type === "desktop-update") return { update: true, ...(/^\d{1,5}(\.\d{1,5}){2}$/.test(only("have")) && { have: only("have") }) };
    if (type === "done") {
      if (raw.port?.length || raw.opened?.length) return null;
      if (!raw.state?.length) return { done: true };
      // Sent back without having been let in: another tab was first, or the app no longer waits.
      const reason = ["used", "over"].includes(only("reason")) ? only("reason") : "";
      return STATE.test(state) ? { done: true, state, ...(reason && { reason }) } : null;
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
  const started = resume || arrived?.done ? saved?.at : Number(raw?.opened?.[0] ?? Date.now());
  const older = raw ? !raw.opened?.length : saved?.older;
  let target = arrived;
  if (raw && !target) target = { expired: true };
  if (resume && Number.isSafeInteger(started)) {
    target = saved.pairing || saved.done ? { done: true, state: saved.back || saved.state }
      : saved.restart || saved.update ? saved : read({ connect: ["desktop"], port: [String(saved.port)], state: [String(saved.state)] });
  }
  if (!resume && !target?.done) keep(target?.port && older ? { ...target, older } : target, started);

  let askedToSignIn = false;
  let running = false;
  let owner = null;
  const fresh = () => started <= Date.now() && Date.now() - started < LIFE_MS;
  function afterSwitch() {
    const pending = target;
    return () => {
      if (!pending || !fresh()) return false;
      keep(pending.pairing || pending.done ? { restart: true } : pending, started);
      return true;
    };
  }

  async function go() {
    if (!target || running || !App.connect) return;
    const user = window.auth?.currentUser;
    if (!user) {
      if (askedToSignIn || !App.authState?.known || App.authState.uid || !App.openAuthModal) return;
      askedToSignIn = true;
      if (target.done) keep({ ...saved, done: true, back: target.state }, started);
      App.openAuthModal("login", null, "connect", { lead: target.done ? "Log in again to continue setup." : target.update ? "Log in to update consens on your computer." : "Log in to connect your computer." });
      return;
    }
    if (App.planAccess?.uid !== user.uid || App.reloadingAfterSignIn) return;
    if (!App.connect.allowed().length) {
      const restore = afterSwitch();
      target = null;
      keep(null);
      App.toast?.({ message: "Your own plans aren’t available for this account yet.",
        action: { label: "Switch account", onAction: () => App.switchConnectAccount?.(restore) } });
      return;
    }
    running = true;
    owner = user;
    const visit = target;
    const current = () => owner === user && user === window.auth?.currentUser && user.uid === App.planAccess?.uid && (!visit.done || visit === target);
    try {
      if (App.later && !await App.later.load("connect-setup")) return;
      if (!current()) return;
      if (visit.expired || visit.restart || (!visit.done && !fresh())) {
        keep(null);
        target = null;
        App.connectSetup.expiredReturn(visit.restart ? "Your account changed" : "");
        return;
      }
      const remember = (value, at = started) => {
        if (value?.pairing) visit.pairing = value.pairing;
        keep(value, at);
      };
      await App.desktopPairing.run({ call: visit.done ? null : visit, saved, older, state: visit.state, reason: visit.reason, returned: Boolean(arrived?.done || saved?.back), until: started + LIFE_MS, current, keep: remember });
      target = null;
    } finally { running = false; }
  }

  function cancelPending() {
    if (window.auth?.currentUser) return;
    target = null;
    keep(null);
  }
  function cancelReturn() { if (target?.done) target = null; }
  App.connectDesktop = { read, check: go, cancelReturn, cancelPending, afterSwitch, pending: () => Boolean(target && !target.done && fresh()) };
  if (target) {
    window.addEventListener("consensio:auth-state", () => setTimeout(go, 0));
    App.connect?.subscribe(change => {
      if (owner && change?.account) {
        if (window.auth?.currentUser && target) setTimeout(() => App.connectSetup?.expiredReturn("Your account changed"), 0);
        owner = target = null;
        keep(null);
      }
      setTimeout(go, 0);
    });
    setTimeout(go, 0);
  }
})();
