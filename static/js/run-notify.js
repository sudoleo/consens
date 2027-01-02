// Saying so outside the tab: a run that ends, or waits for the reader, while
// consens.io is in the background shows a system notification. One in ten
// answers only starts after 45 s, and the run goes on on the server when
// the reader leaves; the tab title (tab-status.js) is easy to miss.
//
// Never asked for unprompted. The live line offers it once a run takes a
// while (agent-activity.js renders the offer), Settings has the switch.
// An open tab says it itself with `new Notification()`, which only desktop
// browsers allow. Where the browser can be reached while consens.io is closed
// (App.push), the same switch signs it on, the tab hands what it sees to the
// service worker, and each end is said once. That is all there is on a phone,
// and on an iPhone only from the home screen; elsewhere there is nothing to
// offer or switch. In the iPhone app App.push is the app's (native-push.js),
// permission and question included.
// The switch is this device's (localStorage): the permission belongs to the
// browser, not to the account. The states are tab-status.js's.
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const PREF_KEY = "consensio.runNotify.v1";
  const FILTER_KEY = "consensio.runNotify.questionsOnly.v1";
  const OFFERS_KEY = "consensio.runNotify.offers.v1";
  // A run takes 20 to 60 s; after 20 s it is one worth leaving.
  const OFFER_AFTER_MS = 20000;
  // Runs that showed the offer without a click: then only Settings has it.
  const MAX_OFFERS = 3;
  const ICON = "/static/brand/icon-192.png";
  const TITLE_MAX_CHARS = 80;
  const BODY = Object.freeze({
    ready: "Your answer is ready.",
    left: "Done. Changes are waiting for you.",
    asking: "The Agent is waiting for you.",
    paused: "Waiting for your decision.",
    failed: "The answer couldn’t be completed.",
    limited: "A limit was reached.",
    ended: "The answer ended early.",
  });
  const PERMISSION_NOTE = Object.freeze({
    granted: App.native ? "Allowed on this iPhone." : "Allowed in this browser.",
    default: App.native ? "Your iPhone asks once when you switch it on." : "Your browser asks once when you switch it on.",
    denied: App.native ? "Switched off in the iPhone’s Settings under Notifications." : "Blocked in this browser’s site settings.",
  });

  let constructorRefused = false;

  function read(key) {
    try { return window.localStorage.getItem(key); } catch (_) { return null; }
  }
  function write(key, value) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (_) { /* private mode: this page still remembers */ }
  }
  function track(name, data) { App.trackAppEvent?.(name, data); }

  // Whether an open tab may show one itself.
  function tabMay() {
    if (constructorRefused || !window.isSecureContext || typeof window.Notification !== "function"
      || typeof window.Notification.requestPermission !== "function") return false;
    const agent = navigator.userAgent || "";
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(agent)) return false;
    // iPadOS names itself a Mac.
    return !(/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  }
  function supported() {
    return tabMay() || Boolean(App.push?.supported());
  }
  function permission() {
    if (!supported()) return "unsupported";
    return App.push?.permission ? App.push.permission() : window.Notification.permission;
  }
  function enabled() {
    // A phone is told only after the switch (wanted), so without it nothing is on.
    return permission() === "granted" && (tabMay() ? read(PREF_KEY) !== "off" : read(PREF_KEY) === "on");
  }

  // Said yes to on this device: what a server is told of needs more than a
  // permission the browser has from somewhere else.
  function wanted() {
    return enabled() && read(PREF_KEY) === "on";
  }

  const questionsOnly = () => read(FILTER_KEY) === "on";

  // ---- The offer in the live line --------------------------------------
  const offered = new Set();
  const declined = new Set();
  const confirmed = new Set();
  // What the live line of run `runId` shows after `elapsedMs`: "ask" (the
  // offer), "set" (it was taken during this run) or null.
  function offer(runId, elapsedMs) {
    // The offer includes more than questions, even on the iPhone.
    if (!runId || questionsOnly()) return null;
    if (confirmed.has(runId)) return enabled() ? "set" : null;
    if (!(elapsedMs >= OFFER_AFTER_MS) || declined.has(runId)) return null;
    if (permission() !== "default" || read(PREF_KEY) === "off") return null;
    if (offered.has(runId)) return "ask";
    // Only an offer someone can see counts towards the three: a run started
    // and left at once gets it when its tab is back in front (backInFront).
    if (document.hidden) return null;
    const count = Number(read(OFFERS_KEY)) || 0;
    if (count >= MAX_OFFERS) return null;
    offered.add(runId);
    write(OFFERS_KEY, String(count + 1));
    return "ask";
  }

  // The browser's own question, only from a click (`source`: offer, settings).
  // The browser may have decided since the offer or switch was drawn, unnoticed
  // where it tells no change (Safari without permissions.query): its answer
  // stands then, and the switch and the live line catch up with it.
  async function ask(source, runId = "") {
    let result = permission();
    if (result === "default") {
      try {
        // Older Safari answers through a callback and returns nothing.
        result = await (App.push?.ask ? App.push.ask() : window.Notification.requestPermission());
      } catch (_) { /* answered below */ }
      result = permission() || result;
    }
    if (result === "granted") {
      if (await switchOn()) {
        if (runId) confirmed.add(runId);
      } else result = "unreachable";
    } else if (runId) declined.add(runId);
    track("app_run_notify", { source, result });
    changed();
    return result;
  }

  // A tab goes on by itself where its browser cannot be reached just now
  // (sync tries again with the next page); a phone has nothing else.
  async function switchOn() {
    write(PREF_KEY, "on");
    const reached = await App.push?.sync();
    if (reached || tabMay()) return true;
    write(PREF_KEY, "off");
    App.toast?.({ message: "Notifications couldn’t be switched on. Try again.", tone: "error" });
    return false;
  }

  // ---- The notifications -------------------------------------------------
  const NEWS = new Set(["ready", "failed", "limited", "ended", "paused", "asking"]);
  const seen = new Map();
  const said = new Map();
  const shown = new Map();
  const woken = new Set();

  function temporary(run) {
    return run?.config?.temporary === true || run?.basis?.temporary === true;
  }
  function chatTitle(run) {
    const words = String(run?.bookmark?.title || run?.question || "").replace(/\s+/g, " ").trim();
    const letters = Array.from(words);
    return letters.length > TITLE_MAX_CHARS ? `${letters.slice(0, TITLE_MAX_CHARS - 1).join("").trim()}…` : words;
  }

  // The click brings the tab to the front with this chat, as its row in the
  // chat list would.
  function openRun(run) {
    const registry = App.runRegistry;
    const watching = document.body.classList.contains("is-watch-view");
    if (registry?.isVisible?.(run.runId) && !watching) return;
    if (run.bookmark?.id && (!temporary(run) || registry?.get?.(run.runId))) {
      window.openBookmark?.(run.bookmark.id);
    } else if (registry?.get?.(run.runId)) {
      App.watch?.leave?.();
      registry.show(run.runId);
    }
  }

  // The same run in two tabs of this browser (one chat opened twice) has
  // the same request identity there, not the same runId: one notification
  // for both, which the system replaces instead of showing twice.
  function identity(run) {
    return run.requestIdentity || run.runId;
  }

  // A hidden tab asks first whether a tab in front follows the same run;
  // then the reader sees it there. Same channel pattern as
  // temporary-chat.js: a tab answers only for itself.
  const PEER_WAIT_MS = 150;
  const peers = typeof window.BroadcastChannel === "function" ? new window.BroadcastChannel("consensio.runNotify") : null;
  peers?.addEventListener("message", event => {
    const ask = event.data || {};
    if (ask.type !== "who" || document.hidden) return;
    if ((App.runRegistry?.list?.() || []).some(run => identity(run) === ask.identity)
      || App.connectTasks?.all?.().some(task => task.request === ask.identity)) {
      peers.postMessage({ type: "followed", identity: ask.identity });
    }
  });
  function followedInFront(id) {
    if (!peers) return Promise.resolve(false);
    return new Promise(resolve => {
      const done = answer => {
        peers.removeEventListener("message", heard);
        clearTimeout(timer);
        resolve(answer);
      };
      const heard = event => { if (event.data?.type === "followed" && event.data.identity === id) done(true); };
      const timer = setTimeout(() => done(false), PEER_WAIT_MS);
      peers.addEventListener("message", heard);
      peers.postMessage({ type: "who", identity: id });
    });
  }

  const account = () => window.auth?.currentUser?.uid || App.authState?.uid || "";
  const current = run => !run.questionKey || (account() === run.uid && tasks.get(run.bookmark.id)?.questions?.includes(run.questionKey));

  function notify(run, state) {
    if (!peers) { show(run, state); return; }
    followedInFront(identity(run)).then(followed => {
      if (!followed && document.hidden && enabled() && current(run)) show(run, state);
    });
  }

  // Its own changes, or those of a task it gave to another chat, wait for the person's click (task-rows.js).
  const leaves = ({ bookmark }, state) => state === "ready" && (window.bookmarksData || []).some(({ id, task }) => task?.left && [id, task.by].includes(bookmark?.id));
  const KIND = { ready: "done", failed: "failed", limited: "failed", ended: "failed", asking: "waiting", paused: "waiting" };
  function show(run, state) {
    if (state === "ready" && App.chatSnooze?.sleeping(run.bookmark?.id)) return;
    // Another tab can change the filter while we wait for its reply.
    if (questionsOnly() && KIND[state] !== "waiting") return;
    if (App.push?.active() && run.bookmark?.id && !temporary(run)) {
      if (run.questionKey) App.push.tell(run.bookmark.id, KIND[state], run.questionKey);
      else App.push.tell(run.bookmark.id, KIND[state], "", leaves(run, state));
      return;
    }
    if (!tabMay()) return;
    // A temporary chat's title is its question: the notification only says
    // what happened.
    const title = temporary(run) ? App.t("Temporary chat") : chatTitle(run) || "consens.io";
    const slot = run.questionKey || run.runId;
    let note;
    try {
      // Helpers can wait side by side. All other updates replace the run's notification.
      note = new window.Notification(title, { body: App.t(BODY[leaves(run, state) ? "left" : state]), tag: `consens-run-${run.questionKey || identity(run)}`,
        icon: ICON, lang: App.lang || "en" });
    } catch (_) {
      // A browser that names the constructor but refuses it (Chrome on
      // Android in a desktop disguise): nothing to offer here after all.
      constructorRefused = true;
      changed();
      return;
    }
    note.chat = run.bookmark?.id || "";
    shown.set(slot, note);
    note.onclick = () => {
      if (!current(run)) { note.close(); return; }
      window.focus();
      if (run.questionKey) App.connectPanel?.openQuestion(run.bookmark.id, run.questionKey);
      else openRun(run);
      note.close();
    };
    note.onclose = () => { if (shown.get(slot) === note) shown.delete(slot); };
  }

  // A run's state as tab-status.js names it. Said once when it becomes
  // ready, failed or waits for the reader, never again for the same end or
  // pause: the reviewers' marks arriving after the answer change nothing.
  // A state that was there before the page was hidden is no news.
  // What the answer gave to other chats is told of once all of it is done. The computer says so of the ends it saw
  // itself (`quiet`), but after this one.
  function dividedUp({ bookmark, consensus }) {
    const turn = consensus?.completedTurn?.id, chats = window.bookmarksData || [];
    if (!turn || !bookmark?.id) return false;
    // One that goes on where another broke off works on the order of that one.
    const orders = [turn, chats.find(({ id }) => id === bookmark.id)?.order].filter(Boolean);
    return chats.some(({ id, task }) => task?.by === bookmark.id && orders.some(order => task.serves.includes(order))
      && ["running", "queued", "asking", "later"].includes(App.connectTasks?.get?.(id)?.state));
  }
  function observe() {
    const registry = App.runRegistry;
    const runs = registry?.list?.() || [];
    const ids = new Set();
    for (const run of runs) {
      ids.add(run.runId);
      const state = App.tabStatus?.state?.(run) || null;
      // Done, and the answer leaves something to decide.
      const left = state === "ready" && App.openQuestions?.of(run.bookmark?.id).length > 0, now = left ? "asking" : state;
      const was = seen.get(run.runId);
      const hold = KIND[now] === "waiting" ? `hold:${run.metadata?.hold?.id || ""}` : null;
      const current = hold || now;
      seen.set(run.runId, current);
      if (now === "working" || now === "reviewing") wake(run);
      // It goes on by itself: its end is the news.
      if (run.consensus?.completedTurn?.agent_failure?.later || (now === "ready" && dividedUp(run))) continue;
      if (was === undefined || was === current || !NEWS.has(now) || !document.hidden || !enabled()) continue;
      const key = hold || "end";
      const told = said.get(run.runId) || new Set();
      if (told.has(key)) continue;
      told.add(key);
      said.set(run.runId, told);
      notify(run, now);
    }
    for (const id of [...seen.keys()]) {
      if (!ids.has(id)) { seen.delete(id); said.delete(id); woken.delete(id); }
    }
  }

  // The computer also reports questions of helpers in this page's runs.
  // A chat can remain in "asking" throughout several questions.
  const tasks = new Map();
  function observeTasks(change) {
    if (change?.steps) return;
    const now = new Map((App.connectTasks?.all?.() || []).map(task => [task.id, task]));
    for (const [id, was] of tasks) {
      const task = now.get(id);
      for (const key of was.questions) {
        if (task?.questions?.includes(key)) continue;
        shown.get(key)?.close();
        // Another device may already have answered while the worker waits for the server.
        if (task && App.push?.active()) App.push.tell(id, "over", key);
      }
      if (task?.state === "asking" && task.questions?.length) {
        for (const questionKey of task.questions) {
          if (was.told.has(questionKey)) continue;
          was.told.add(questionKey);
          if (document.hidden && enabled()) notify({ runId: id, requestIdentity: task.request, bookmark: { id, title: task.title },
            uid: account(), questionKey }, "asking");
        }
        continue;
      }
      const failed = { status: "failed", consensus: { completedTurn: { status: "failed", error_code: task?.code } } };
      const state = { done: "ready", failed: App.agentActivity?.outcome(failed) || "failed", asking: "asking" }[task?.state];
      // Its computer tells of it neither (connect/news.mjs).
      if (state === "ready" && task.quiet) continue;
      if (state && !was.run && !task.run && ["running", "queued"].includes(was.state) && document.hidden && enabled()) {
        notify({ runId: id, requestIdentity: task.request, bookmark: { id, title: task.title } }, state);
      }
    }
    for (const id of tasks.keys()) if (!now.has(id)) tasks.delete(id);
    now.forEach((task, id) => {
      const questions = task.questions || [];
      const before = tasks.get(id);
      const told = before && before.request === task.request ? before.told : new Set(questions);
      tasks.set(id, { state: task.state, run: task.run, request: task.request, questions, told });
    });
  }

  // The live line draws only when the run reports something; a model that
  // thinks quietly past 20 s would leave the offer unshown. One redraw then.
  function wake(run) {
    if (woken.has(run.runId) || run.config?.executionMode !== "agent") return;
    woken.add(run.runId);
    const left = OFFER_AFTER_MS - (Date.now() - (Number(run.startedAt) || Date.now()));
    window.setTimeout(() => {
      const registry = App.runRegistry;
      // Reading Notification.permission can block on the browser process.
      // The first useful answer is the one at the time of the offer.
      if (registry?.isExecuting?.(run.runId) && registry.isVisible?.(run.runId)
          && permission() === "default") registry.update(run.runId, () => {});
    }, Math.max(0, left) + 50);
  }

  // Back in front: what the notifications said is on screen now, and the
  // live line draws the offer it held back while the tab was hidden.
  function backInFront() {
    if (document.hidden) return;
    shown.forEach(note => note.close());
    shown.clear();
    changed();
  }

  // ---- The switch in Settings --------------------------------------------
  let filterRow;
  let savingFilter = false;
  let filterNotice;
  async function filterChanged(event) {
    const before = questionsOnly();
    const next = event.target.checked;
    if (before === next) return;
    filterNotice?.dismiss?.();
    filterNotice = null;
    write(FILTER_KEY, next ? "on" : null);
    savingFilter = true;
    renderSwitch();
    // A browser permission alone is not consent to register this device.
    const needsPush = wanted() && App.push?.supported();
    const uid = App.authState?.uid;
    const user = window.auth?.currentUser;
    const stored = questionsOnly() === next;
    const saved = stored && (!needsPush || await App.push.sync());
    if (!saved && uid === App.authState?.uid && user === window.auth?.currentUser) {
      filterNotice = App.toast?.({ message: "Couldn’t save your notification preference. Try again.", tone: "error" });
      if (stored && questionsOnly() === next) {
        write(FILTER_KEY, before ? "on" : null);
        // The server may have applied the change before the connection broke.
        App.push.sync();
      }
    }
    savingFilter = false;
    changed();
  }

  function renderSwitch() {
    const row = document.getElementById("runNotifySetting");
    const input = document.getElementById("runNotifySwitch");
    const note = document.getElementById("runNotifyPermission");
    if (!row || !input) return;
    const state = permission();
    row.hidden = state === "unsupported";
    if (filterRow) {
      const filter = filterRow.querySelector("input");
      filterRow.hidden = !enabled();
      const description = row.querySelector("small");
      if (description) description.hidden = !filterRow.hidden && questionsOnly();
      filter.checked = questionsOnly();
      filter.disabled = savingFilter;
    }
    if (row.hidden) return;
    input.checked = enabled();
    input.disabled = state === "denied" || savingFilter;
    if (note) {
      note.textContent = PERMISSION_NOTE[state] || "";
      // A phone's footnote under the group (settings-phone.js) says only
      // why the switch cannot be used.
      note.toggleAttribute("data-settings-quiet", state !== "denied");
    }
  }

  // The live line of the run on screen and the switch say the new state.
  function changed() {
    renderSwitch();
    const run = App.runRegistry?.visible?.();
    if (run && App.runRegistry.isExecuting?.(run.runId)) App.runRegistry.update(run.runId, () => {});
  }

  async function switched(event) {
    const input = event.target;
    if (!input.checked) {
      write(PREF_KEY, "off");
      App.push?.sync();
      track("app_run_notify", { source: "settings", result: "off" });
      changed();
      return;
    }
    input.disabled = true;
    await ask("settings");
  }

  function init() {
    const row = document.getElementById("runNotifySetting");
    const input = document.getElementById("runNotifySwitch");
    if (!row || !input) return;
    input.addEventListener("change", switched);
    const heading = row.querySelector("strong");
    if (heading) heading.textContent = App.t("Notifications");
    const description = row.querySelector("small");
    if (description && App.native?.can?.("push")) {
      description.textContent = App.t("Get alerts for questions and failures. Finished answers appear in the Live Activity.");
    }
    // Share the switch's presentation without pulling the Settings styles into the startup bundle.
    filterRow = document.createElement("div");
    filterRow.className = row.className;
    filterRow.dataset.settingsKeywords = "notifications benachrichtigungen rückfragen questions";
    filterRow.innerHTML = `
      <label for="runNotifyQuestionsOnly">
        <span><strong>Only when a chat needs my input</strong>
          <small>Get questions and requests for approval. Finished and failed answers stay silent.</small></span>
        <input type="checkbox" id="runNotifyQuestionsOnly">
      </label>`;
    filterRow.querySelector("label").className = input.labels[0]?.className || "";
    filterRow.querySelector("input").addEventListener("change", filterChanged);
    row.after(filterRow);
    renderSwitch();
    // Changed in the browser's own site settings while the page is open.
    navigator.permissions?.query?.({ name: "notifications" }).then(status => {
      status.addEventListener?.("change", changed);
    }, () => {});
  }

  let owner = account();
  window.addEventListener("consensio:auth-state", event => {
    const uid = event.detail?.uid || "";
    if (owner === uid) return;
    owner = uid;
    tasks.clear();
    seen.clear();
    said.clear();
    shown.forEach(note => note.close());
    shown.clear();
  });
  window.addEventListener("consensio:run-registry-change", observe);
  App.connectTasks?.subscribe?.(observeTasks);
  document.addEventListener("visibilitychange", backInFront);
  window.addEventListener("focus", renderSwitch);
  window.addEventListener("storage", event => {
    if (event.key === FILTER_KEY || event.key === PREF_KEY) renderSwitch();
  });
  window.addEventListener("consensio:push-permission", changed);
  // Read or answered on another device (account-line.js).
  window.addEventListener("consensio:news-over", event => {
    shown.forEach(note => { if (note.chat === event.detail.chat) note.close(); });
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();

  App.runNotify = Object.freeze({ supported, permission, enabled, wanted, questionsOnly, offer, ask });
})();
