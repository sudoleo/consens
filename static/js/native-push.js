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
  const { request, device: { readRecord, writeRecord, fresh, registerDevice } } = App.push;

  // What iOS allows: "" until the app has said.
  let permission = "";
  let registered = false;
  let on = false;
  let turn = Promise.resolve();

  const served = () => document.getElementById("runNotifySetting")?.hasAttribute("data-push-app") === true;
  const uidNow = () => App.authState?.uid || "";

  function heard(state) {
    const before = permission;
    permission = state.permission || "";
    registered = state.connected === true;
    if (!registered) on = false;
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
  // Where the server can begin the display of the running answers while the
  // app is closed (native-live.js), "" for none. iOS may take its time: then
  // the one it gave last stands.
  async function startAddress(record) {
    if (!App.native.can("live-runs")) return "";
    try { return (await App.native.liveRuns("address")).token || ""; } catch (_) { return record?.start_token || ""; }
  }
  async function signOn(uid, questionsOnly) {
    const before = readRecord();
    const [{ token, environment }, start] = await Promise.all([App.native.push("register"), startAddress(before)]);
    registered = true;
    const record = readRecord();
    if (!(fresh(record, uid, questionsOnly) && record.token === token && (record.start_token || "") === start)) {
      const saved = await registerDevice(uid, questionsOnly, { token, ...(start ? { start_token: start } : {}) }, { transport: "apns", environment });
      if (!saved) { await forget(); return false; }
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
        if (on && fresh(record, uid, questionsOnly)) return true;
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
  window.addEventListener("online", () => {
    if (App.authState?.known && uidNow() && (!on || readRecord()?.at === 0)) sync();
  });
  // Back from iOS's Settings, where it may have been allowed or switched off.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && App.authState?.known) sync(); });
  // The account may be known before this bundle; run-notify.js comes right after.
  setTimeout(() => { if (App.authState?.known) sync(); }, 0);

  App.push = Object.freeze({
    supported: () => served() && permission !== "",
    permission: () => permission,
    ask: () => App.native.push("ask").then(state => { heard(state); return permission; }),
    active: () => on,
    deviceId: () => (on && readRecord()?.id) || "",
    sync, leave,
    // The server tells the phone; a page in the background has nothing to add.
    tell() {},
    request,
  });
})();
