// App.connectDesktop: the consens program on the user's computer opens
// /app?connect=desktop&port=…&state=… in the browser (docs/connect.md,
// "Einrichten ohne Terminal"; an older one says connect=mac). This page gets a code for the account that is
// signed in here and hands it to the program, which listens on this very
// computer; the program shows the account and asks before it connects. It then
// comes back with /app?connect=done. /app?connect=desktop-update shows where a
// newer program is.
//
// Anyone can put such an address behind a link. So the way out is written
// here in full: 127.0.0.1, one port in the open range, one state of a fixed
// alphabet, and nothing of the address is ever used as an address. No code is
// made before the person agrees, here or by having loaded the program in this
// browser just before (connectSetup.begun), and it works only for the program
// whose secret has `state` as its SHA-256.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.desktopCall.v1";
  // As long as the program waits and a code is valid.
  const LIFE_MS = 10 * 60 * 1000;
  const RETURN_DELAYS = [0, 500, 1500];
  const STATE = /^[A-Za-z0-9_-]{32,64}$/;
  // An older program sends a random state, and its code is bound to nothing.
  const CHALLENGE = /^[0-9a-f]{64}$/;
  const CODE = /^[A-Z0-9]{5}-[A-Z0-9]{5}$/;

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

  function address(call, code) {
    const checked = read({ connect: ["desktop"], port: [String(call?.port)], state: [String(call?.state)] });
    if (!checked || !CODE.test(String(code))) return "";
    return `http://127.0.0.1:${checked.port}/pair?code=${code}&state=${checked.state}`;
  }

  // A sign-in reloads this page, so the call waits in this tab meanwhile.
  function keep(value) {
    try {
      if (value) sessionStorage.setItem(KEY, JSON.stringify({ ...value, at: Date.now() }));
      else sessionStorage.removeItem(KEY);
    } catch (_) { /* no storage: the call lives as long as this page */ }
  }
  function kept() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
      // The program may have used its code in time and returned later.
      if (typeof saved?.pairing === "string" && saved.pairing) return { pairing: saved.pairing };
      if (!saved || !(Date.now() - Number(saved.at) < LIFE_MS)) return null;
      if (saved.update === true) return { update: true };
      return read({ connect: ["desktop"], port: [String(saved.port)], state: [String(saved.state)] });
    } catch (_) { return null; }
  }

  const arrived = read(App.takeDesktopCall?.());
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
  let agreed = false;

  async function hand() {
    const made = await App.connectSetup.newPairing(CHALLENGE.test(call?.state) ? { challenge: call.state } : {});
    const target = address(call, made?.code);
    if (!target || !made?.pairing_id) throw new Error("That didn’t work. Try again.");
    // For the way back: which computer that was.
    keep({ pairing: String(made.pairing_id) });
    call = null;
    App.connectDesktop.go(target);
  }

  async function connect() {
    agreed = agreed || App.connectSetup.begun();
    agreed = await App.connectSetup.handOver(hand, { ask: !agreed });
    if (agreed) return;
    call = null;
    keep(null);
  }

  async function finish(user) {
    const current = () => done && user === window.auth?.currentUser && user.uid === App.planAccess?.uid;
    let device = "";
    for (const delay of RETURN_DELAYS) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!current()) return;
      try {
        // The app also uses this address to sign in, without a pairing. Only
        // then may setup choose a computer from the list on its own.
        if (pairing) {
          const found = await App.connect.request("GET", `/agent/connect/pairings/${encodeURIComponent(pairing)}`);
          if (!current() || found?.status === "expired") return;
          if (found?.status !== "connected" || !found.device_id) continue;
          if (device && device !== found.device_id) return;
          device = found.device_id;
        }
        const loaded = await App.connect.load({ force: true, afterPairing: Boolean(pairing) });
        if (!current()) return;
        if (!loaded || (pairing && !App.connect.devices().some(item => item.id === device))) continue;
      } catch (_) { continue; }
      App.connectSetup.open({ device, fresh: true });
      return;
    }
    if (current()) App.toast?.({ message: "We couldn’t confirm the connection. Check your computer in Settings under Connections.", tone: "error" });
  }

  async function go() {
    if ((!call && !done) || running || !App.connect || !App.connectSetup) return;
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
      call = null; done = false;
      keep(null);
      App.toast?.({ message: "Your own plans aren’t available for this account yet." });
      return;
    }
    running = true;
    if (App.later && !await App.later.load("connect-setup")) { running = false; return; }
    try {
      if (call?.update) {
        call = null;
        keep(null);
        await App.connect.load({ force: true });
        App.connectSetup.update();
      } else if (done) await finish(user);
      else if (call) await connect();
    } finally {
      done = false;
      running = false;
    }
  }

  function cancelReturn() { done = false; }
  App.connectDesktop = { read, address, check: go, cancelReturn, go: target => window.location.replace(target) };
  if (call || done) {
    window.addEventListener("consensio:auth-state", () => setTimeout(go, 0));
    App.connect?.subscribe(change => {
      if (running && change?.account) cancelReturn();
      setTimeout(go, 0);
    });
    setTimeout(go, 0);
  }
})();
