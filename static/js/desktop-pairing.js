// Only a call from the desktop app needs a pairing code or the return trip.
// connect-desktop.js keeps the call across sign-in, even before setup loads.
(function () {
  "use strict";
  const App = window.App;
  const RETURN_DELAYS = [0, 500, 1500];
  // An older program sends a random state, and its code is bound to nothing.
  const CHALLENGE = /^[0-9a-f]{64}$/;

  const CODE = /^[A-Z0-9]{5}-[A-Z0-9]{5}$/;

  function address(call, code) {
    const checked = App.connectDesktop.read({ connect: ["desktop"], port: [String(call?.port)], state: [String(call?.state)] });
    if (!checked || !CODE.test(String(code))) return "";
    return `http://127.0.0.1:${checked.port}/pair?code=${code}&state=${checked.state}`;
  }

  async function run({ call, pairing, current, keep }) {
    if (!current()) return;
    if (App.ignoredSignInLink) {
      keep(null);
      return;
    }
    if (!call) return finish(pairing, current);
    if (call.update) {
      keep(null);
      await App.connect.load({ force: true });
      if (current()) App.connectSetup.update();
      return;
    }
    // The dialog can run this again after a failed attempt.
    async function hand(active = () => true) {
      if (!current() || !active()) return;
      const made = await App.connectSetup.newPairing(CHALLENGE.test(call.state) ? { challenge: call.state } : {});
      if (!current()) return;
      const target = address(call, made?.code);
      if (!active() || !target || !made?.pairing_id) {
        if (made?.pairing_id) App.connectSetup.cancelCode(made);
        if (!active()) return;
        throw new Error("That didn’t work. Try again.");
      }
      keep({ pairing: String(made.pairing_id) });
      App.connectFunnel?.handOff?.();
      App.connectDesktop.go(target);
    }
    if (!await App.connectSetup.handOver(hand, { ask: !App.connectSetup.begun() }) && current()) keep(null);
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
    if (current() && pairing) {
      App.connectFunnel?.error?.("pairing");
      App.connectFunnel?.close?.();
    }
    if (current()) App.toast?.({ message: "We couldn’t confirm the connection. Check your computer in Settings under Connections.", tone: "error" });
  }

  App.desktopPairing = Object.freeze({ run, address });
})();
