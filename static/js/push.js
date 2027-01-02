// App.push: notifications while consens.io is closed. This browser signs on
// at its push service and tells our server (app/api/routers/push.py); the
// service worker (push-worker.js) shows what arrives. The switch, the offer
// and the browser's question are run-notify.js's: this file only follows
// them, and is not there at all without a key from the server.
//
// The server names a chat by its id alone. The titles stand in IndexedDB on
// this device, written here from the chat list and never for a temporary
// chat. Logging out, another account and the switch take all of it away:
// the subscription, the worker, the titles, and the entry on the server.
//
// Whether a browser can do it is asked of the browser: on an iPhone that is
// so only once consens.io stands on the home screen.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const WORKER = "/push-worker.js", SCOPE = "/app";
  const RECORD_KEY = "consensio.push.v1";
  const DB = "consens-push", STORE = "kept";
  // An entry the server lost comes back within this time.
  const RENEW_MS = 7 * 24 * 60 * 60 * 1000;
  const TITLES_MOST = 300, TITLE_CHARS = 80;
  const TITLES_AFTER_MS = 2000;

  let on = false;
  // A first sign-on that failed offline has no stored device id yet.
  let retryUid = "";
  let turn = Promise.resolve();
  let titlesSaid = "";
  let titlesDue = 0;
  let facing = "";

  const key = () => document.getElementById("runNotifySetting")?.dataset.pushKey || "";
  const uidNow = () => App.authState?.uid || "";

  const supported = () => Boolean(key()) && able();
  function able() {
    return !App.native && window.isSecureContext && "serviceWorker" in navigator
      && "PushManager" in window && typeof window.Notification === "function" && Boolean(window.indexedDB);
  }

  function readRecord() {
    try { return JSON.parse(window.localStorage.getItem(RECORD_KEY) || "null"); } catch (_) { return null; }
  }
  function writeRecord(record) {
    try {
      if (record) window.localStorage.setItem(RECORD_KEY, JSON.stringify(record));
      else window.localStorage.removeItem(RECORD_KEY);
    } catch (_) { /* no storage: signed on again with the next page */ }
  }

  function fresh(record, uid, questionsOnly) {
    return record?.uid === uid && Boolean(record.questions_only) === questionsOnly
      && record.at > 0 && Date.now() - record.at < RENEW_MS;
  }

  async function registerDevice(uid, questionsOnly, address, details) {
    if (uidNow() !== uid) return false;
    const record = readRecord();
    // A lost reply can mean the server already uses the new filter. Keep
    // the id for sign-off, but trust neither filter until a PUT succeeds.
    if (record?.uid === uid && record.at) writeRecord({ ...record, at: 0 });
    const filter = questionsOnly ? { questions_only: true } : {};
    const { id } = await request("PUT", "devices", { ...filter, ...address, ...details });
    if (uidNow() !== uid) return false;
    writeRecord({ ...filter, uid, id, ...address, at: Date.now() });
    return true;
  }

  // --- What the worker reads ---------------------------------------------------
  function keep(entries) {
    return new Promise(resolve => {
      const opening = window.indexedDB.open(DB, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onerror = () => resolve();
      opening.onsuccess = () => {
        const db = opening.result;
        const done = () => { db.close(); resolve(); };
        try {
          const change = db.transaction(STORE, "readwrite");
          const store = change.objectStore(STORE);
          if (entries) for (const [name, value] of Object.entries(entries)) store.put(value, name);
          else store.clear();
          change.oncomplete = change.onerror = change.onabort = done;
        } catch (_) { done(); }
      };
    });
  }

  function titles() {
    const kept = {};
    const add = (id, text) => {
      const words = Array.from(String(text || "").replace(/\s+/g, " ").trim());
      if (id && words.length) kept[id] = words.length > TITLE_CHARS ? `${words.slice(0, TITLE_CHARS - 1).join("").trim()}…` : words.join("");
    };
    const newest = [...(window.bookmarksData || [])].filter(item => item?.id && !App.connect?.isTemporary?.(item.id))
      .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0)).slice(0, TITLES_MOST);
    newest.forEach(item => add(item.id, item.title || item.query));
    // A chat begun a moment ago stands in no list yet.
    for (const run of App.runRegistry?.list?.() || []) {
      if (!run.config?.temporary && !run.basis?.temporary && !kept[run.bookmark?.id]) add(run.bookmark?.id, run.bookmark?.title || run.question);
    }
    return kept;
  }
  function saveTitles() {
    clearTimeout(titlesDue);
    titlesDue = 0;
    if (!on) return;
    const now = titles();
    const said = JSON.stringify(now);
    if (said === titlesSaid) return;
    titlesSaid = said;
    keep({ titles: now, lang: App.lang === "de" ? "de" : "en" });
  }

  // --- Signing on and off --------------------------------------------------------
  function bytes(text) {
    const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(-text.length & 3));
    return Uint8Array.from(raw, letter => letter.charCodeAt(0));
  }
  function sameKey(subscription, wanted) {
    const used = subscription.options?.applicationServerKey;
    if (!used) return true;
    const has = new Uint8Array(used);
    return has.length === wanted.length && has.every((byte, index) => byte === wanted[index]);
  }
  async function request(method, path, body) {
    const user = window.auth?.currentUser;
    if (!user) throw new Error("signed out");
    const response = await fetch(`/api/my/push/${path}`, { method, cache: "no-store",
      headers: { Authorization: `Bearer ${await user.getIdToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw Object.assign(new Error(`push ${path.split("/")[0]} ${response.status}`), { status: response.status });
    return response.status === 204 ? null : response.json();
  }

  const registered = () => navigator.serviceWorker.getRegistration(SCOPE).then(found =>
    found && new URL(found.scope).pathname === SCOPE ? found : null);

  // This device forgets all of it. The push service then refuses the old
  // address, and the server drops it with the next message if it never heard.
  async function forget() {
    on = false;
    retryUid = "";
    titlesSaid = "";
    writeRecord(null);
    try {
      const registration = await registered();
      const subscription = await registration?.pushManager.getSubscription();
      await subscription?.unsubscribe();
      await registration?.unregister();
    } catch (error) { console.warn("Signing off from notifications failed:", error); }
    await keep(null);
  }
  async function signOff() {
    const record = readRecord();
    const told = record?.id && record.uid === uidNow() ? request("DELETE", `devices/${record.id}`).catch(() => {}) : null;
    await forget();
    await told;
  }

  async function signOn(uid, questionsOnly) {
    const wanted = bytes(key());
    await navigator.serviceWorker.register(WORKER, { scope: SCOPE });
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameKey(subscription, wanted)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
    const record = readRecord();
    // `over`: the worker takes a notification away again (push.py).
    if (!(fresh(record, uid, questionsOnly) && record.over && record.endpoint === subscription.endpoint)) {
      const { endpoint, keys } = subscription.toJSON();
      const saved = await registerDevice(uid, questionsOnly, { endpoint, over: true },
        { transport: "web", keys: { p256dh: keys.p256dh, auth: keys.auth } });
      if (!saved) { await forget(); return false; }
    }
    await keep({ questionsOnly });
    on = true;
    saveTitles();
    return true;
  }

  // Brings this device in line with the switch and the account. Resolves to
  // whether messages reach it with consens.io closed.
  function sync() {
    turn = turn.then(async () => {
      if (!able()) return false;
      const uid = uidNow();
      const record = readRecord();
      if ((record && record.uid !== uid) || (retryUid && retryUid !== uid) || (on && !uid)) await forget();
      if (!uid) return false;
      if (!key() || !App.runNotify?.wanted?.()) {
        if (on || retryUid || readRecord()) await signOff();
        return false;
      }
      try {
        retryUid = "";
        const questionsOnly = App.runNotify.questionsOnly();
        if (on && fresh(record, uid, questionsOnly)) return true;
        return await signOn(uid, questionsOnly);
      } catch (error) {
        if (uid === uidNow()) retryUid = uid;
        console.warn("Signing on for notifications failed:", error);
        return false;
      }
    });
    return turn;
  }
  // Before the account's token goes (firebase.js performLogout).
  function leave() {
    turn = turn.then(async () => { if (able() && (on || retryUid || readRecord())) await signOff(); });
    return turn;
  }

  // A hidden page saw it itself: the worker says it once, whoever is first.
  function tell(chat, kind, question = "", left = false) {
    const uid = uidNow();
    registered().then(found => {
      if (uid !== uidNow() || !on) return;
      if (kind === "over") found?.active?.postMessage({ type: "over", chat, question });
      else found?.active?.postMessage({ type: "tell", chat, kind, ...(question ? { question } : {}), ...(left ? { left } : {}) });
    }).catch(() => {});
  }

  // Read or answered on another device: also what a hidden page is about to say.
  window.addEventListener("consensio:news-over", event => {
    if (on) registered().then(found => found?.active?.postMessage({ type: "over", chat: event.detail.chat })).catch(() => {});
  });

  // --- The page and what was said --------------------------------------------------
  function chatInFront() {
    if (document.hidden || document.body?.classList.contains("is-watch-view")) return "";
    return App.runRegistry?.visible?.()?.bookmark?.id || App.runRegistry?.getSelectedConversationIdentity?.()?.bookmarkId || "";
  }
  // The chat is on screen: what was said of it is over.
  async function look() {
    const chat = chatInFront();
    if (chat === facing) return;
    facing = chat;
    if (!on || !chat) return;
    try {
      for (const note of await (await registered())?.getNotifications({}) || []) {
        if (note.data?.chat === chat || note.tag === `consens-chat-${chat}`) note.close();
      }
    } catch (_) { /* a browser that does not tell */ }
  }

  function openChat(chat, question) {
    if (!/^[\w-]{1,200}$/.test(chat || "")) return;
    if (question && App.connectPanel?.openQuestion) {
      if (uidNow() && readRecord()?.uid === uidNow()) App.connectPanel.openQuestion(chat, question);
      return;
    }
    if (chat === chatInFront()) return;
    if (!App.authState?.known || !App.authState.uid) App.chatAddress?.afterSignIn(chat);
    else if (window.openBookmark) window.openBookmark(chat);
    else window.location.hash = `chat=${chat}`;
  }

  function retryUnconfirmed() {
    // The old connection may reject its request after the online event.
    turn.then(() => {
      const record = readRecord();
      const uid = uidNow();
      if (uid && (retryUid === uid || (record?.at === 0 && record.uid === uid))) sync();
    });
  }
  window.addEventListener("online", retryUnconfirmed);
  window.addEventListener("consensio:auth-state", event => { if (event.detail?.known !== false) sync(); });
  // Another tab signed on, or off: this one must not speak for itself beside
  // it. Never signed on again from here: that tab may be logging out.
  window.addEventListener("storage", event => {
    if (event.key !== RECORD_KEY) return;
    if (!event.newValue) { on = false; retryUid = ""; }
    else if (readRecord()?.at) sync();
  });
  window.addEventListener("consensio:run-registry-change", () => {
    if (!on) return;
    look();
    titlesDue ||= setTimeout(saveTitles, TITLES_AFTER_MS);
  });
  document.addEventListener("visibilitychange", () => {
    look();
    if (document.hidden) saveTitles();
    else retryUnconfirmed();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener?.("message", event => {
      if (event.data?.type === "consens-open-chat") openChat(event.data.chat, event.data.question);
      if (event.data?.type === "consens-open-scheduled") window.openWatchDashboard?.();
    });
  }

  // The account may be known before this bundle; run-notify.js comes right after.
  setTimeout(() => { if (App.authState?.known) sync(); }, 0);

  // native-push.js shares the registration record, native-live.js the request.
  const device = Object.freeze({ readRecord, writeRecord, fresh, registerDevice });
  App.push = Object.freeze({ supported, active: () => on, sync, leave, tell, request, device });
})();
