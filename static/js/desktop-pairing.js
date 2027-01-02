// Only a call from the desktop app needs a pairing code or the return trip.
// connect-desktop.js keeps the call across sign-in, even before setup loads.
(function () {
  "use strict";
  const App = window.App;
  const RETURN_DELAYS = [0, 500, 1500];
  const CHALLENGE = /^[0-9a-f]{64}$/;

  const NUMBER = /^\d{4} \d{4}$/;
  const CODE = /^[A-Z0-9]{5}-[A-Z0-9]{5}$/;

  const failure = code => Object.assign(new Error(), { code });
  const sum = text => App.connectKey?.sum(text);

  const POLL_MS = 2000;
  // Long enough for the app to fetch what it asks, short for somebody who came back from a page that did not load.
  const ANSWER_MS = 12000;
  // Meanwhile the browser goes to the app and back. The page it leaves must not use up what the next one goes on with.
  const LEAVE_MS = 8000;

  // The page itself goes to the app and comes straight back: in the background
  // a browser refuses that to a web page, or asks the person about it first.
  // No other place than this computer, and nothing that is of use to others:
  // the code belongs to the one program whose print is in `state`.
  function address(call, code, check) {
    const checked = App.connectDesktop.read({ connect: ["desktop"], port: [String(call?.port)], state: [String(call?.state)] });
    if (!checked || !CHALLENGE.test(checked.state) || !CODE.test(String(code)) || !CHALLENGE.test(String(check))) return "";
    return `http://127.0.0.1:${checked.port}/pair?code=${code}&state=${checked.state}&check=${check}`;
  }
  let leaving = false;
  window.addEventListener("pageshow", event => { if (event.persisted && leaving) location.reload(); });

  async function checkPage() {
    const own = App.appUpdate?.build;
    if (!/^[0-9a-f]{7,40}$/.test(own)) return;
    const response = await fetch("/api/build", { cache: "no-store", headers: { "X-Consens-Build": own }, signal: AbortSignal.timeout(6000) });
    const live = (await response.json()).build;
    if (/^[0-9a-f]{7,40}$/.test(live) && live !== own) throw failure("update_page");
  }

  // The app itself decides across browsers. In the same browser also
  // remember a short fingerprint so a second tab can stay on this page.
  const USED = "consensio.desktopUsed.v2";
  function used(key, until) {
    if (!key) return false;
    try {
      const now = Date.now();
      const items = JSON.parse(localStorage.getItem(USED) || "[]").filter(item => item.until > now);
      if (items.some(item => item.key === key)) return true;
      if (until) localStorage.setItem(USED, JSON.stringify([...items.slice(-15), { key, until }]));
    } catch (_) { /* The app still accepts a request once. */ }
    return false;
  }

  let stop;
  function cancel() {
    stop?.();
    stop = null;
  }

  const status = pairing => App.connect.request("GET", `/agent/connect/pairings/${encodeURIComponent(pairing)}`);

  // The app asks the person, and the server hears what came of it. Resolves to
  // whether the computer is connected, and to false when nobody waits here any more.
  async function follow({ pairing, number, handed }, { current, active, display, leave = 0 }) {
    const user = window.auth.currentUser;
    let over = false, wake = () => {};
    const end = () => { over = true; wake(); };
    const wanted = () => !over && current() && active();
    const takeBack = () => {
      if (window.auth?.currentUser === user) return App.connectSetup.cancelCode({ pairing_id: pairing });
      // Signed out meanwhile. The question in the app still names the account before.
      user.getIdToken?.().then(token => fetch(`/agent/connect/pairings/${encodeURIComponent(pairing)}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })).catch(() => { /* it ends by itself */ });
    };
    stop = end;
    const pause = ms => new Promise(resolve => { wake = resolve; setTimeout(resolve, ms); });
    if (handed) display(number);
    try {
      if (leave) await pause(leave);
      const patience = Date.now() + ANSWER_MS;
      while (wanted()) {
        const found = await status(pairing).catch(error => { if (error?.status === 401 && wanted()) throw error; });
        if (!wanted()) break;
        if (found?.status === "connected") return true;
        if (found?.status === "expired") throw failure(!found.reason || found.reason === "cancelled" ? "declined" : found.reason);
        if (found?.step && !handed) {
          handed = true;
          display(number);
        }
        if (found && !handed && Date.now() > patience) {
          takeBack();
          throw failure("unreachable");
        }
        await pause(POLL_MS);
      }
      takeBack();
      return false;
    } finally {
      if (stop === end) stop = null;
    }
  }

  async function run({ call, saved, older, state, reason, returned, current, keep, until = Date.now() + 600000, leave = LEAVE_MS, navigate = target => location.assign(target) }) {
    if (!current()) return;
    if (window.top !== window.self) {
      keep(null);
      return App.connectSetup.expiredReturn();
    }
    if (App.ignoredSignInLink) {
      keep(null);
      return;
    }
    const uid = window.auth.currentUser.uid;
    const setup = App.connectSetup;
    if (!call) {
      const legacy = saved?.pairing && !saved.uid && !saved.state;
      const mine = Boolean(saved?.pairing) && (legacy || ((!state || saved.state === state) && (!saved.uid || saved.uid === uid)));
      if (reason) {
        // The app did not take this tab's code.
        if (mine) setup.cancelCode({ pairing_id: saved.pairing });
        keep(null);
        return setup.returnIssue(failure(reason));
      }
      // The app also opens a plain "done" for sign-in. Only a matching
      // return can continue a specific pairing in the originating tab.
      if (state && !saved?.pairing) {
        keep(null);
        return setup.returnIssue(failure("uncertain"));
      }
      if ((state || saved?.uid) && !mine) {
        keep(null);
        return setup.expiredReturn("This link doesn’t match the connection request.");
      }
      const receipt = saved?.uid === uid && saved.state && NUMBER.test(saved.number) && { ...saved, handed: Boolean(saved.handed || returned) };
      if (receipt) keep(receipt, saved.at);
      return finish({ pairing: saved?.pairing, receipt, legacy: Boolean(legacy && state), current, keep, until,
        restore: () => keep({ ...saved, ...(returned && { back: state }) }, saved?.at) });
    }
    if (call.update) {
      keep(null);
      const loaded = await App.connect.load({ force: true });
      if (!current()) return;
      if (call.have && !loaded) setup.expiredReturn("We couldn’t check for a newer app", "consens keeps running on this computer as it is. Try again later.");
      else setup.update("", call.have);
      return;
    }
    if (!CHALLENGE.test(call.state)) {
      keep(null);
      return setup.expiredReturn("This version of consens needs an update", "Update the consens app on this computer.");
    }
    if (older) {
      keep(null);
      return setup.returnIssue(failure("update_app"));
    }

    const key = call.state.slice(0, 32);
    const duplicate = () => {
      keep(null);
      setup.returnIssue(failure("used"));
    };
    if (used(key)) return duplicate();

    let waiting = call, connected = false;
    async function send(active) {
      const live = () => current() && active() && Date.now() < until;
      if (!live()) return;
      if (used(key)) return duplicate();
      const email = window.auth.currentUser.email;
      await checkPage();
      if (!live()) return;
      const made = await setup.newPairing({ challenge: call.state }, live);
      let target = "";
      try {
        if (!live()) return;
        if (!made?.pairing_id) throw new Error("That didn’t work. Try again.");
        if (!NUMBER.test(made.number)) throw failure("missing_key");
        const check = await sum(JSON.stringify([made.code, email, made.number]));
        if (!live()) return;
        if (!email || email !== window.auth.currentUser.email) throw failure("mismatch");
        const found = address(call, made.code, check);
        if (!found) throw new Error("That didn’t work. Try again.");
        target = found;
        used(key, until);
        setup.takeDownload();
        waiting = { pairing: String(made.pairing_id), uid, state: call.state, number: made.number };
        keep(waiting);
        App.connectFunnel?.handOff?.();
        return { target, receipt: waiting };
      } finally {
        if (!target && made?.pairing_id && window.auth?.currentUser?.uid === uid) setup.cancelCode(made);
      }
    }

    async function hand(active = () => true, display = () => {}) {
      const sent = navigator.locks ? await navigator.locks.request(USED + key, () => send(active)) : await send(active);
      if (!sent) return;
      leaving = true;
      navigate(sent.target);
      // Still here after a while: the browser did not go.
      connected = await follow(sent.receipt, { current, active, display, leave });
    }

    const restore = () => { if (Date.now() < until) keep(waiting, until - 600000); };
    await setup.handOver(hand, { until, restore });
    if (!current()) return;
    if (!connected) return keep(null);
    return finish({ pairing: waiting.pairing, current, keep, until, restore });
  }

  async function finish({ pairing, receipt, legacy, current, keep, until, restore }) {
    if (pairing) App.connectSetup.resumeHandover?.();
    let device = "";
    for (const delay of RETURN_DELAYS) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!current()) return;
      try {
        // The app also uses this address to sign in, without a pairing. Only
        // then may setup choose a computer from the list on its own.
        if (pairing) {
          let found = await status(pairing);
          if (!current()) return;
          if (found?.status === "waiting" && receipt) {
            let connected = false;
            await App.connectSetup.handOver(async (active, display) => { connected = await follow(receipt, { current, active, display }); },
              { until, restore, resume: receipt.handed ? receipt.number : true });
            if (!current()) return;
            if (!connected) return keep(null);
            found = await status(pairing);
            if (!current()) return;
          }
          if (found?.status === "expired") {
            keep(null);
            if (legacy) break;
            App.connectFunnel?.error?.("pairing");
            App.connectFunnel?.close?.();
            if (found.reason && found.reason !== "timeout") App.connectSetup.returnIssue(failure(found.reason === "cancelled" ? "declined" : found.reason));
            else App.connectSetup.expiredReturn();
            return;
          }
          if (found?.status !== "connected" || !found.device_id) continue;
          if (device && device !== found.device_id) break;
          device = found.device_id;
        }
        const loaded = await App.connect.load({ force: true, afterPairing: Boolean(pairing) });
        if (!current()) return;
        if (!loaded || (pairing && !App.connect.devices().some(item => item.id === device))) continue;
      } catch (error) {
        if (current() && error?.status === 401) return App.connectSetup.returnIssue(error, restore);
        continue;
      }
      keep(null);
      App.connectSetup.open({ device, fresh: true });
      return;
    }
    if (current() && pairing) {
      App.connectFunnel?.error?.("pairing");
      App.connectFunnel?.close?.();
    }
    if (current()) { keep(null); App.connectSetup.returnIssue(failure("uncertain")); }
  }

  App.desktopPairing = Object.freeze({ run, cancel, address });
})();
