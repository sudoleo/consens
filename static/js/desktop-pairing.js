// Only a call from the desktop app needs a pairing code or the return trip.
// connect-desktop.js keeps the call across sign-in, even before setup loads.
(function () {
  "use strict";
  const App = window.App;
  const RETURN_DELAYS = [0, 500, 1500];
  const CHALLENGE = /^[0-9a-f]{64}$/;

  const CODE = /^[A-Z0-9]{5}-[A-Z0-9]{5}$/;

  function address(call, code) {
    const checked = App.connectDesktop.read({ connect: ["desktop"], port: [String(call?.port)], state: [String(call?.state)] });
    if (!checked || !CODE.test(String(code))) return "";
    return `http://127.0.0.1:${checked.port}/pair?code=${code}&state=${checked.state}`;
  }

  // The local receiver decides across browsers. In the same browser also
  // remember a short fingerprint so a second tab can stay on this page.
  const USED = "consensio.desktopUsed.v1";
  async function fingerprint(state) {
    if (!window.crypto?.subtle) return "";
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
    return Array.from(new Uint8Array(bytes, 0, 16)).join(".");
  }

  function used(key, until) {
    if (!key) return false;
    try {
      const now = Date.now();
      const items = JSON.parse(localStorage.getItem(USED) || "[]").filter(item => item.until > now);
      if (items.some(item => item.key === key)) return true;
      if (until) localStorage.setItem(USED, JSON.stringify([...items.slice(-15), { key, until }]));
    } catch (_) { /* The receiver still accepts a request once. */ }
    return false;
  }

  async function run({ call, saved, state, current, keep, until }) {
    if (!current()) return;
    if (App.ignoredSignInLink) {
      keep(null);
      return;
    }
    const uid = window.auth.currentUser.uid;
    const setup = App.connectSetup;
    if (!call) {
      // The app also opens a plain "done" for sign-in. Only a matching
      // return can continue a specific pairing in the originating tab.
      if ((state && (!saved?.pairing || saved.state !== state)) || (saved?.uid && saved.uid !== uid)) {
        return setup.expiredReturn("This link doesn’t match the connection request.");
      }
      return finish(saved?.pairing, current);
    }
    if (call.update) {
      keep(null);
      await App.connect.load({ force: true });
      if (current()) setup.update();
      return;
    }
    if (!CHALLENGE.test(call.state)) {
      keep(null);
      return setup.expiredReturn("This version of consens needs an update", "Update the consens app on this computer.");
    }

    const key = await fingerprint(call.state);
    if (!current()) {
      if (window.auth?.currentUser?.uid === uid && Date.now() >= until) { keep(null); setup.expiredReturn(); }
      return;
    }
    const duplicate = () => {
      keep(null);
      setup.expiredReturn("This link has already been used", "Continue in the consens app on this computer.");
    };
    if (used(key)) return duplicate();

    async function send(active) {
      if (!current() || !active()) return;
      if (used(key)) return duplicate();
      const made = await setup.newPairing({ challenge: call.state }, () => current() && active());
      const target = address(call, made?.code);
      if (!current() || !active() || !target || !made?.pairing_id) {
        if (made?.pairing_id && window.auth?.currentUser?.uid === uid) setup.cancelCode(made);
        if (!current() || !active()) return;
        throw new Error("That didn’t work. Try again.");
      }
      if (used(key, until)) {
        setup.cancelCode(made);
        return duplicate();
      }
      setup.takeDownload();
      keep({ pairing: String(made.pairing_id), uid, state: call.state });
      App.connectFunnel?.handOff?.();
      App.connectDesktop.go(target);
    }
    const hand = (active = () => true) => key && navigator.locks
      ? navigator.locks.request(USED + key, () => send(active)) : send(active);
    if (!await setup.handOver(hand, { until }) && window.auth?.currentUser?.uid === uid) keep(null);
  }

  async function finish(pairing, current) {
    if (pairing) App.connectSetup.resumeHandover?.();
    let device = "";
    for (const delay of RETURN_DELAYS) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!current()) return;
      try {
        // The app also uses this address to sign in, without a pairing. Only
        // then may setup choose a computer from the list on its own.
        if (pairing) {
          const found = await App.connect.request("GET", `/agent/connect/pairings/${encodeURIComponent(pairing)}`);
          if (!current()) return;
          if (found?.status === "expired") {
            App.connectFunnel?.error?.("pairing");
            App.connectFunnel?.close?.();
            App.connectSetup.expiredReturn();
            return;
          }
          if (found?.status !== "connected" || !found.device_id) continue;
          if (device && device !== found.device_id) break;
          device = found.device_id;
        }
        const loaded = await App.connect.load({ force: true, afterPairing: Boolean(pairing) });
        if (!current()) return;
        if (!loaded || (pairing && !App.connect.devices().some(item => item.id === device))) continue;
      } catch (_) { continue; }
      App.connectSetup.open({ device, fresh: true });
      return;
    }
    if (current() && pairing) {
      App.connectFunnel?.error?.("pairing");
      App.connectFunnel?.close?.();
    }
    if (current()) App.toast?.({ message: "We couldn’t confirm the connection. Check your computer in Settings under Connections.", tone: "error" });
  }

  App.desktopPairing = Object.freeze({ run, address });
})();
