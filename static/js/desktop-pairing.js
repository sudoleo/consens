// Only a call from the desktop app needs a pairing code or the return trip.
// connect-desktop.js keeps the call across sign-in, even before setup loads.
(function () {
  "use strict";
  const App = window.App;
  const RETURN_DELAYS = [0, 500, 1500];
  const CHALLENGE = /^[0-9a-f]{64}$/;

  const TICKET = /^[a-f0-9]{32}$/;
  const NUMBER = /^\d{4} \d{4}$/;
  const CODE = /^[A-Z0-9]{5}-[A-Z0-9]{5}$/;

  const failure = code => Object.assign(new Error(), { code });
  const sum = text => App.connectKey?.sum(text);

  // The receiver and the server know different parts of the same request.
  // Never send cookies, follow redirects or accept a destination from a reply.
  async function local(call, body, ticket) {
    const checked = App.connectDesktop.read({ connect: ["desktop"], port: [String(call.port)], state: [call.state] });
    if (!checked) throw failure("mismatch");
    const path = `http://127.0.0.1:${checked.port}/consens/setup` + (ticket ? "?wait=" + ticket : "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ticket ? 32000 : 8000);
    try {
      const response = await fetch(path, { method: body ? "POST" : "GET", body, credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal });
      if (!response.ok) throw failure("unreachable");
      return await response.json();
    } catch (_) { throw failure("unreachable"); }
    finally { clearTimeout(timer); }
  }

  async function checkPage() {
    const own = App.appUpdate?.build;
    if (!/^[0-9a-f]{7,40}$/.test(own)) return;
    const response = await fetch("/api/build", { cache: "no-store", headers: { "X-Consens-Build": own }, signal: AbortSignal.timeout(6000) });
    const live = (await response.json()).build;
    if (/^[0-9a-f]{7,40}$/.test(live) && live !== own) throw failure("update_page");
  }

  // The local receiver decides across browsers. In the same browser also
  // remember a short fingerprint so a second tab can stay on this page.
  const USED = "consensio.desktopUsed.v2";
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

  let stop;
  function cancel() {
    stop?.();
    stop = null;
  }

  async function run({ call, saved, older, state, current, keep, until = Date.now() + 600000,
    navigate = state => location.replace("/app?connect=done&state=" + state) }) {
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
      // The app also opens a plain "done" for sign-in. Only a matching
      // return can continue a specific pairing in the originating tab.
      if (state && !saved?.pairing) {
        keep(null);
        return setup.returnIssue(failure("uncertain"));
      }
      const legacy = saved?.pairing && !saved.uid && !saved.state;
      if ((state && !legacy && saved.state !== state) || (saved?.uid && saved.uid !== uid)) {
        keep(null);
        return setup.expiredReturn("This link doesn’t match the connection request.");
      }
      const resume = saved?.uid === uid && saved.state === state && TICKET.test(saved.ticket) && NUMBER.test(saved.number)
        ? () => resumeComparison(saved) : null;
      return finish(saved?.pairing, current, Boolean(legacy && state), () => keep({ ...saved, back: state }, saved?.at), resume, keep);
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

    const key = call.state.slice(0, 32);
    const duplicate = () => {
      keep(null);
      setup.returnIssue(failure("used"));
    };
    if (used(key)) return duplicate();

    async function send(active) {
      const live = () => current() && active() && Date.now() < until;
      if (!live()) return;
      if (used(key)) return duplicate();
      const email = window.auth.currentUser.email;
      await checkPage();
      if (!live()) return;
      const receiver = await local(call).catch(error => {
        throw older ? failure("update_app") : error;
      });
      const challenge = receiver?.challenge;
      if (!CHALLENGE.test(challenge) || await sum("consens-desktop-1:" + challenge) !== call.state) throw failure("mismatch");
      if (!live()) return;
      if (receiver.used) return duplicate();
      const made = await setup.newPairing({ challenge }, live);
      let accepted = false;
      try {
        if (!live()) return;
        if (!CODE.test(made?.code) || !made.pairing_id) throw new Error("That didn’t work. Try again.");
        if (!NUMBER.test(made.number)) throw failure("missing_key");
        const check = await sum(JSON.stringify([made.code, email, made.number]));
        if (!live()) return;
        if (!email || email !== window.auth.currentUser.email || !CHALLENGE.test(check)) throw failure("mismatch");
        const answer = await local(call, [call.state, made.code, check].join("\n"));
        if (!live()) {
          if (TICKET.test(answer?.ticket)) withdraw(answer.ticket);
          return;
        }
        if (answer?.used) return duplicate();
        if (!TICKET.test(answer?.ticket)) throw failure("unreachable");
        accepted = true;
        used(key, until);
        setup.takeDownload();
        keep({ pairing: String(made.pairing_id), uid, state: call.state, port: call.port, ticket: answer.ticket, number: made.number });
        App.connectFunnel?.handOff?.();
        return { ticket: answer.ticket, number: made.number, made };
      } finally {
        if (!accepted && made?.pairing_id && window.auth?.currentUser?.uid === uid) setup.cancelCode(made);
      }
    }

    function withdraw(ticket) { return local(call, "cancel " + ticket).catch(() => {}); }

    async function resumeComparison(receipt) {
      const receiver = await local(receipt).catch(() => null);
      if (!receiver?.used || !CHALLENGE.test(receiver.challenge) || await sum("consens-desktop-1:" + receiver.challenge) !== receipt.state) return false;
      if (!current()) return true;
      call = receipt;
      if (Date.now() >= until) {
        await withdraw(receipt.ticket);
        if (current()) { keep(null); setup.expiredReturn(); }
        return true;
      }
      const sent = { ticket: receipt.ticket, number: receipt.number, made: { pairing_id: receipt.pairing } };
      const continued = await setup.handOver((active, display) => compare(sent, active, display), { until, resume: sent.number });
      if (!continued && current()) keep(null);
      return true;
    }

    async function hand(active = () => true, display) {
      const sent = navigator.locks ? await navigator.locks.request(USED + key, () => send(active)) : await send(active);
      if (sent) return compare(sent, active, display);
    }

    async function compare(sent, active, display) {
      const close = () => withdraw(sent.ticket);
      if (!current() || !active()) return close();
      stop = close;
      try {
        display(sent.number);
        while (current() && active()) {
          const end = await local(call, null, sent.ticket).catch(() => null);
          if (!current() || !active()) break;
          if (end?.done === true) return navigate(call.state);
          if (!end) throw failure("uncertain");
          if (end.over) throw failure(end.reason || "declined");
        }
        if (window.auth?.currentUser?.uid === uid) setup.cancelCode(sent.made);
      } finally {
        if (stop === close) stop = null;
      }
    }
    const restore = () => { if (Date.now() < until) keep(call, until - 600000); };
    if (!await setup.handOver(hand, { until, restore }) && window.auth?.currentUser?.uid === uid) keep(null);
  }

  async function finish(pairing, current, legacy, restore, resume, keep) {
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
          if (found?.status === "waiting" && resume && await resume()) return;
          if (!current()) return;
          if (found?.status === "expired") {
            keep(null);
            if (legacy) break;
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

  App.desktopPairing = Object.freeze({ run, cancel });
})();
