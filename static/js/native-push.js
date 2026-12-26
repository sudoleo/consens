// App.push in the iPhone app (docs/ios-app.md, "Mitteilungen"): the same
// switch and the same server as in a browser (push.js, run-notify.js), but
// Apple's address instead of a push service's, and iOS's question instead of
// the browser's. Not there without Apple's key on the server (data-push-app).
//
// Everything a notification says comes from the server and the app's own
// texts, so no title of a chat is kept for it. Logging out, another account
// and the switch sign the phone off, here and at the server.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native?.can("push")) return;
  const RECORD_KEY = "consensio.push.v1";
  // An entry the server lost comes back within this time.
  const RENEW_MS = 7 * 24 * 60 * 60 * 1000;
  const { request } = App.push;

  // What iOS allows: "" until the app has said.
  let permission = "";
  let registered = false;
  let on = false;
  let turn = Promise.resolve();

  const served = () => document.getElementById("runNotifySetting")?.hasAttribute("data-push-app") === true;
  const uidNow = () => App.authState?.uid || "";

  function readRecord() {
    try { return JSON.parse(window.localStorage.getItem(RECORD_KEY) || "null"); } catch (_) { return null; }
  }
  function writeRecord(record) {
    try {
      if (record) window.localStorage.setItem(RECORD_KEY, JSON.stringify(record));
      else window.localStorage.removeItem(RECORD_KEY);
    } catch (_) { /* no storage: signed on again with the next page */ }
  }

  function heard(state) {
    const before = permission;
    permission = state.permission || "";
    registered = state.connected === true;
    if (permission !== before) window.dispatchEvent(new CustomEvent("consensio:push-permission"));
  }

  async function forget() {
    on = false;
    writeRecord(null);
    await App.native.push("unregister").then(heard)
      .catch(error => console.warn("Signing off from notifications failed:", error));
  }
  async function signOff() {
    const record = readRecord();
    const told = record?.id && record.uid === uidNow() ? request("DELETE", `devices/${record.id}`).catch(() => {}) : null;
    await forget();
    await told;
  }
  async function signOn(uid, questionsOnly) {
    const { token, environment } = await App.native.push("register");
    registered = true;
    const record = readRecord();
    if (!(record?.uid === uid && record.token === token
      && Boolean(record.questions_only) === questionsOnly && Date.now() - record.at < RENEW_MS)) {
      const filter = questionsOnly ? { questions_only: true } : {};
      const { id } = await request("PUT", "devices", { ...filter, transport: "apns", token, environment });
      // Whoever logged out meanwhile has cleared this already.
      if (uidNow() !== uid) { await forget(); return false; }
      writeRecord({ ...filter, uid, id, token, at: Date.now() });
    }
    on = true;
    return true;
  }

  // Brings this phone in line with the switch, iOS and the account. Resolves
  // to whether messages reach it with the app closed.
  function sync() {
    turn = turn.then(async () => {
      try {
        heard(await App.native.push("status"));
        const uid = uidNow();
        const record = readRecord();
        if (record ? record.uid !== uid : !uid && (on || registered)) await forget();
        if (!uid) return false;
        if (!served() || !App.runNotify?.wanted?.()) {
          if (on || registered || readRecord()) await signOff();
          return false;
        }
        const questionsOnly = App.runNotify.questionsOnly();
        if (on && Boolean(record?.questions_only) === questionsOnly) return true;
        return await signOn(uid, questionsOnly);
      } catch (error) {
        console.warn("Signing on for notifications failed:", error);
        return false;
      }
    });
    return turn;
  }
  // Before the account's token goes (firebase.js performLogout).
  function leave() {
    turn = turn.then(async () => { if (on || registered || readRecord()) await signOff(); });
    return turn;
  }

  window.addEventListener("consensio:auth-state", event => { if (event.detail?.known !== false) sync(); });
  // Back from iOS's Settings, where it may have been allowed or switched off.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && App.authState?.known) sync(); });
  // The account may be known before this bundle; run-notify.js comes right after.
  setTimeout(() => { if (App.authState?.known) sync(); }, 0);

  App.push = Object.freeze({
    supported: () => served() && permission !== "",
    permission: () => permission,
    ask: () => App.native.push("ask").then(state => { heard(state); return permission; }),
    active: () => on,
    sync, leave,
    // The server tells the phone; a page in the background has nothing to add.
    tell() {},
    request,
  });
})();
