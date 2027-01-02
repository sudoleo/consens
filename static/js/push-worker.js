// The service worker behind consens.io's notifications (App.push, push.js),
// served as /push-worker.js for /app alone. It only shows messages: no fetch
// handler, no cache, so no page ever comes from here instead of the server.
//
// The server says which chat and what happened (`done`, `waiting`, `failed`, or
// `over`: read or answered on another device, so what stands here goes; `left`
// beside `done`: its changes wait for the person's click),
// with an opaque key for a helper question (app/services/push.py). A planned task that was switched off,
// did not run or lacks a helper (`task`) has no chat to open: the click leads to the page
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
  const KINDS = ["done", "waiting", "failed"], TASKS = ["off", "missed", "undecided", "goes_on", "helper"];
  // How long the page's word waits for the server's, and for how long the
  // two are the same news.
  const WAIT_MS = 6000;
  const SAME_MS = 60000;
  const QUESTION_MS = 40 * 60000;
  const questionOf = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value) ? value : "";
  const slot = (chat, question) => question ? `${chat}:${question}` : chat;
  const age = key => key.includes(":") ? QUESTION_MS : SAME_MS;
  // A push and the delayed fallback from a tab can both be ready before
  // either read from IndexedDB returns.
  let pending = Promise.resolve();
  function serial(work) {
    const next = pending.then(work);
    pending = next.catch(() => {});
    return next;
  }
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
    if (!last || Date.now() - last.at > age(chat)) return false;
    if (chat.includes(":")) return true;
    if (last.kind !== kind) return false;
    // Two messages of the server are two events; a page only repeats.
    return by === "page" || last.by === "page";
  }
  async function remember(chat, kind, by) {
    const entry = { kind, by, at: Date.now() };
    for (const [key, one] of told) if (Date.now() - one.at >= age(key)) told.delete(key);
    told.set(chat, entry);
    const all = Object.entries(await read("told") || {}).filter(([key, one]) => Date.now() - one.at < age(key));
    await write("told", { ...Object.fromEntries(all), [chat]: entry });
  }

  const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const ofApp = client => new URL(client.url).pathname.startsWith(PATH);
  const watched = async () => (await windows()).some(client => ofApp(client) && client.visibilityState === "visible");

  async function language() {
    const stored = await read("lang");
    return stored === "de" || stored === "en" ? stored : /^de\b/i.test(self.navigator.language || "") ? "de" : "en";
  }
  async function show(chat, kind, { quiet = false, question = "", left = false } = {}) {
    const [titles, lang] = await Promise.all([read("titles"), language()]);
    const title = chat && titles && Object.hasOwn(titles, chat) ? titles[chat] : "";
    // Two helpers may wait in the same chat at once.
    await self.registration.showNotification(title || "consens.io", { body: WORDS[lang][left ? "left" : kind] || "", lang, icon: ICON,
      tag: `consens-chat-${slot(chat, question)}`, renotify: !quiet, silent: quiet, data: { chat, ...(question ? { question } : {}) } });
  }
  async function close(chat, question) {
    for (const note of await self.registration.getNotifications({})) {
      if (note.data?.chat !== chat) continue;
      if (!question || note.data.question === question || (question === "main" && !note.data.question)) note.close();
    }
  }

  async function closeQuestions(chat) {
    for (const note of await self.registration.getNotifications({})) {
      if (note.data?.chat === chat && note.data.question) note.close();
    }
  }

  // chat -> when it was over.
  const over = new Map();
  async function isOver(chat, pushed, question = "") {
    if (question && question !== "main") await remember(slot(chat, question), "over", "server");
    else over.set(slot(chat, question), Date.now());
    // A push without a notification costs a browser's trust in the site.
    if (pushed && !await watched()) await show(chat, "done", { quiet: true, question });
    await close(chat, question);
  }

  // Said by the server alone, and also while a page is open: none of them shows it by itself.
  async function ofTask(what) {
    const lang = await language();
    await self.registration.showNotification("consens.io", { body: WORDS[lang][what], lang, icon: ICON, tag: "consens-task", renotify: true, data: { scheduled: true } });
  }

  async function arrived(message) {
    const chat = CHAT.test(message?.chat || "") ? message.chat : "";
    const question = chat && ["waiting", "over"].includes(message.kind) ? questionOf(message.question) : "";
    const key = slot(chat, question);
    if (chat && message.kind === "over") return isOver(chat, true, message.question === "main" ? "main" : question);
    if (message?.task === "missed" && ["model_unavailable", "signed_out"].includes(message.reason)) return ofTask(message.reason);
    if (TASKS.includes(message?.task)) return ofTask(message.task);
    const kind = KINDS.includes(message?.kind) ? message.kind : "done", left = kind === "done" && message?.left === true;
    if (chat && kind !== "waiting") await closeQuestions(chat);
    // Already in transit when this device changed its preference.
    if (kind !== "waiting" && await read("questionsOnly")) return;
    const before = await saidBefore(key, kind, "server");
    if (before && question && !MUST_SHOW) return;
    // Safari receives no withdrawal. Only the newest banner can be kept there.
    if (MUST_SHOW && chat && kind === "waiting" && !before) await close(chat);
    await remember(key, kind, "server");
    if (before) {
      // The page has said it already: still there, it is only replaced.
      const there = (await self.registration.getNotifications({ tag: `consens-chat-${key}` })).length > 0;
      await show(chat, kind, { quiet: true, question, left });
      if (!there) await close(chat, question || "main");
    } else if (!await watched()) await show(chat, kind, { question, left });
    else if (MUST_SHOW) {
      await show(chat, kind, { quiet: true, question, left });
      await close(chat, question || "main");
    }
  }

  async function tell({ chat, kind, question: raw, left }) {
    if (!CHAT.test(chat || "") || !KINDS.includes(kind)) return;
    // Two hidden pages see the same end.
    const question = kind === "waiting" ? questionOf(raw) : "";
    const key = slot(chat, question);
    const news = `${kind} ${key}`;
    if (waiting.has(news)) return;
    waiting.add(news);
    const began = Date.now();
    try {
      await new Promise(resolve => setTimeout(resolve, WAIT_MS));
      await serial(async () => {
        if (!question && kind === "waiting" && over.get(slot(chat, "main")) >= began) return;
        if (over.get(chat) >= began || await saidBefore(key, kind, "page") || await watched()) return;
        if (kind !== "waiting" && await read("questionsOnly")) return;
        if (kind !== "waiting") await closeQuestions(chat);
        else if (MUST_SHOW) await close(chat);
        await remember(key, kind, "page");
        await show(chat, kind, { question, left: kind === "done" && left === true });
      });
    } finally { waiting.delete(news); }
  }

  // --- The click ----------------------------------------------------------------
  async function open({ chat = "", scheduled = false, question: raw }) {
    const question = questionOf(raw);
    const address = scheduled ? SCHEDULED : PATH + (chat ? `#chat=${chat}` : "") + (question ? `&question=${question}` : "");
    const there = (await windows()).filter(ofApp);
    const client = there.find(one => one.visibilityState === "visible") || there[0];
    if (client) {
      try {
        await client.focus();
        if (scheduled) client.postMessage({ type: "consens-open-scheduled" });
        else if (chat) client.postMessage({ type: "consens-open-chat", chat, ...(question ? { question } : {}) });
        return;
      } catch (_) { /* gone meanwhile, or the browser refuses the focus */ }
    }
    await self.clients.openWindow(address);
  }

  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("push", event => {
    let message = null;
    try { message = event.data?.json(); } catch (_) { /* shown without words of its own */ }
    event.waitUntil(serial(() => arrived(message)));
  });
  self.addEventListener("message", event => {
    if (event.data?.type === "tell") event.waitUntil(tell(event.data));
    if (event.data?.type === "over" && CHAT.test(event.data.chat || "")) event.waitUntil(serial(() => isOver(event.data.chat, false, questionOf(event.data.question))));
  });
  self.addEventListener("notificationclick", event => {
    event.notification.close();
    event.waitUntil(open(event.notification.data || {}));
  });
})();
