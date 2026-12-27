// The service worker behind consens.io's notifications (App.push, push.js),
// served as /push-worker.js for /app alone. It only shows messages: no fetch
// handler, no cache, so no page ever comes from here instead of the server.
//
// The server says which chat and what happened (`done`, `waiting`, `failed`, or
// `over`: read or answered on another device, so what stands here goes),
// nothing else (app/services/push.py). A planned task that was switched off or
// did not run (`task`) has no chat to open: the click leads to the page
// Scheduled. The chat's title comes from this
// device: the page keeps the titles of its list in IndexedDB. Without one
// the notification only says what happened.
//
// A hidden page that saw the same end tells it here too ("tell"). It is said
// once: the page's word waits a moment for the server's.
(function () {
  "use strict";
  // Filled in by the server from the dictionaries (app/core/web_app.py).
  const WORDS = /*WORDS*/{ en: {}, de: {} }/*WORDS*/;
  const DB = "consens-push", STORE = "kept";
  const PATH = "/app", SCHEDULED = "/app/watches";
  const ICON = "/static/brand/icon-192.png";
  const CHAT = /^[\w-]{1,200}$/;
  const KINDS = ["done", "waiting", "failed"], TASKS = ["off", "missed", "undecided", "goes_on"];
  // How long the page's word waits for the server's, and for how long the
  // two are the same news.
  const WAIT_MS = 6000;
  const SAME_MS = 60000;
  // Safari takes the permission away from a site that lets messages pass
  // without a notification, also while its page is in front.
  const MUST_SHOW = /AppleWebKit/.test(self.navigator.userAgent) && !/Chrom(?:e|ium)\//.test(self.navigator.userAgent);

  // --- What the page keeps for us --------------------------------------------
  function kept(mode, work) {
    return new Promise(resolve => {
      const opening = self.indexedDB.open(DB, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onerror = () => resolve(undefined);
      opening.onsuccess = () => {
        const db = opening.result;
        let asked;
        try {
          const change = db.transaction(STORE, mode);
          asked = work(change.objectStore(STORE));
          change.oncomplete = () => { db.close(); resolve(asked?.result); };
          change.onerror = change.onabort = () => { db.close(); resolve(undefined); };
        } catch (_) { db.close(); resolve(undefined); }
      };
    });
  }
  const read = key => kept("readonly", store => store.get(key));
  const write = (key, value) => kept("readwrite", store => store.put(value, key));

  // --- Saying it once ---------------------------------------------------------
  const told = new Map();
  const waiting = new Set();
  async function saidBefore(chat, kind, by) {
    const last = told.get(chat) || (await read("told"))?.[chat];
    if (!last || last.kind !== kind || Date.now() - last.at > SAME_MS) return false;
    // Two messages of the server are two events; a page only repeats.
    return by === "page" || last.by === "page";
  }
  async function remember(chat, kind, by) {
    const entry = { kind, by, at: Date.now() };
    told.set(chat, entry);
    const all = Object.entries(await read("told") || {}).filter(([, one]) => Date.now() - one.at < SAME_MS);
    await write("told", { ...Object.fromEntries(all), [chat]: entry });
  }

  const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const ofApp = client => new URL(client.url).pathname.startsWith(PATH);
  const watched = async () => (await windows()).some(client => ofApp(client) && client.visibilityState === "visible");

  async function language() {
    const stored = await read("lang");
    return stored === "de" || stored === "en" ? stored : /^de\b/i.test(self.navigator.language || "") ? "de" : "en";
  }
  async function show(chat, kind, { quiet = false } = {}) {
    const [titles, lang] = await Promise.all([read("titles"), language()]);
    const title = chat && titles && Object.hasOwn(titles, chat) ? titles[chat] : "";
    // One per chat (`tag`): the next replaces it instead of piling up.
    await self.registration.showNotification(title || "consens.io", { body: WORDS[lang][kind] || "", lang, icon: ICON,
      tag: `consens-chat-${chat}`, renotify: !quiet, silent: quiet, data: { chat } });
  }
  async function close(chat) {
    for (const note of await self.registration.getNotifications({ tag: `consens-chat-${chat}` })) note.close();
  }

  // chat -> when it was over.
  const over = new Map();
  async function isOver(chat, pushed) {
    over.set(chat, Date.now());
    // A push without a notification costs a browser's trust in the site.
    if (pushed && !await watched()) await show(chat, "done", { quiet: true });
    await close(chat);
  }

  // Said by the server alone, and also while a page is open: none of them shows it by itself.
  async function ofTask(what) {
    const lang = await language();
    await self.registration.showNotification("consens.io", { body: WORDS[lang][what], lang, icon: ICON, tag: "consens-task", renotify: true, data: { scheduled: true } });
  }

  async function arrived(message) {
    const chat = CHAT.test(message?.chat || "") ? message.chat : "";
    if (chat && message.kind === "over") return isOver(chat, true);
    if (TASKS.includes(message?.task)) return ofTask(message.task);
    const kind = KINDS.includes(message?.kind) ? message.kind : "done";
    // Already in transit when this device changed its preference.
    if (kind !== "waiting" && await read("questionsOnly")) return;
    const before = await saidBefore(chat, kind, "server");
    await remember(chat, kind, "server");
    if (before) {
      // The page has said it already: still there, it is only replaced.
      const there = (await self.registration.getNotifications({ tag: `consens-chat-${chat}` })).length > 0;
      await show(chat, kind, { quiet: true });
      if (!there) await close(chat);
    } else if (!await watched()) await show(chat, kind);
    else if (MUST_SHOW) {
      await show(chat, kind, { quiet: true });
      await close(chat);
    }
  }

  async function tell({ chat, kind }) {
    if (!CHAT.test(chat || "") || !KINDS.includes(kind)) return;
    // Two hidden pages see the same end.
    const news = `${kind} ${chat}`;
    if (waiting.has(news)) return;
    waiting.add(news);
    const began = Date.now();
    try {
      await new Promise(resolve => setTimeout(resolve, WAIT_MS));
      if (over.get(chat) >= began || await saidBefore(chat, kind, "page") || await watched()) return;
      if (kind !== "waiting" && await read("questionsOnly")) return;
      await remember(chat, kind, "page");
      await show(chat, kind);
    } finally { waiting.delete(news); }
  }

  // --- The click ----------------------------------------------------------------
  async function open({ chat = "", scheduled = false }) {
    const address = scheduled ? SCHEDULED : PATH + (chat ? `#chat=${chat}` : "");
    const there = (await windows()).filter(ofApp);
    const client = there.find(one => one.visibilityState === "visible") || there[0];
    if (client) {
      try {
        await client.focus();
        if (scheduled) client.postMessage({ type: "consens-open-scheduled" });
        else if (chat) client.postMessage({ type: "consens-open-chat", chat });
        return;
      } catch (_) { /* gone meanwhile, or the browser refuses the focus */ }
    }
    await self.clients.openWindow(address);
  }

  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("push", event => {
    let message = null;
    try { message = event.data?.json(); } catch (_) { /* shown without words of its own */ }
    event.waitUntil(arrived(message));
  });
  self.addEventListener("message", event => {
    if (event.data?.type === "tell") event.waitUntil(tell(event.data));
    if (event.data?.type === "over" && CHAT.test(event.data.chat || "")) event.waitUntil(isOver(event.data.chat, false));
  });
  self.addEventListener("notificationclick", event => {
    event.notification.close();
    event.waitUntil(open(event.notification.data || {}));
  });
})();
