// =====================================================================
// account-line.js
// App.accountLine: what the account's other tabs and devices do with its
// chats, heard over one line (GET /api/my/changes,
// app/services/account_changes.py). A chat that is new, named, pinned, settled
// or deleted elsewhere changes in this list; the chat on screen follows a
// message that was asked elsewhere, and takes the answer it missed.
//
// The line says what changed, so nothing is asked for that this page does not
// show. Only a page somebody can see holds it: HIDDEN_MS after it was left the
// line is let go, and the next look names the position it stood at. The server
// then tells what happened since, or says that it does not know (a deploy):
// only then the list is compared with the server's, once.
//
// A network that holds streams back until they end gets the same as single
// answers that come with the first change (`wait`).
//
// It also carries what the account's devices are being told (push.py). The page
// somebody reads that chat on says so, and none of them has to; the others take
// away what they show of it (consensio:news-over: push.js, run-notify.js).
//
// firebase.js loads this group once the list stands, and keeps the list
// (App.bookmarkUi); the user's own computers have a line of their own
// (connect-tasks.js).
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const HIDDEN_MS = 60000;
  // The server says something every 15 s: quieter than this, the line died
  // while the page slept.
  const QUIET_MS = 25000;
  // How long the first word may take before the network counts as one that
  // holds streams back.
  const HELLO_MS = 6000;
  const RETRY_MS = 1000;
  const RETRY_MOST_MS = 60000;
  // A page that never heard anything tries a stream again now and then.
  const STREAM_AGAIN_MS = 30 * 60000;
  // Whoever touched the page this lately sits in front of it. Longer, and the
  // answer of a long run would miss the phone of somebody who has left.
  const PRESENT_MS = 60000;

  let uid = "";
  let cursor = "";
  let controller = null;
  let heard = 0;
  let delay = RETRY_MS;
  let timer = 0;
  let asleep = 0;
  let resting = false;
  let waitsSince = 0;
  // chat -> its run under way, as the server tells it.
  const runs = new Map();
  // turn -> the request it answers: whose answer a changed entry brings.
  const requests = new Map();
  // One change after the other: comparing the list takes a moment.
  let queue = Promise.resolve();

  const hidden = () => document.visibilityState === "hidden";

  // --- The chat on screen ---------------------------------------------------

  function shown() {
    const registry = App.runRegistry;
    if (!registry || registry.opening?.()) return null;
    const run = registry.visible?.();
    const saved = registry.getSelectedConversationIdentity?.();
    const id = run?.bookmark?.id || saved?.bookmarkId || "";
    if (!id) return null;
    return { id, executing: Boolean(run && registry.isExecuting?.(run.runId)),
      turn: run?.consensus?.completedTurn?.turn_id || run?.consensus?.completedTurn?.id || (saved?.bookmarkId === id ? saved.turnId : "") || "" };
  }
  // A run of this page has its own way to its answer (agent-chat.js).
  const ours = request => Boolean(request) && Boolean(App.runRegistry?.list?.().some(run => run.requestIdentity === request));

  function follow(id) {
    const run = runs.get(id);
    const here = shown();
    if (!run?.turn || here?.id !== id || here.executing || ours(run.request)) return;
    App.agentChat?.followRunning?.({ chatId: run.chat_id, bookmarkId: id, turn: run.turn, after: true });
  }

  // An answer this page heard of but could not fetch: the word of it does not
  // come again.
  let owed = null;
  async function catchUp(id, turn) {
    const here = shown();
    if (owed?.id === id) owed = null;
    if (turn) App.runRegistry?.outrun?.(id, { turn, request: requests.get(turn) });
    if (!turn || here?.id !== id || here.executing || here.turn === turn || ours(requests.get(turn))) return;
    if (await App.bookmarkUi?.refresh?.(id) === false) owed = { id, turn };
  }
  function mend() {
    if (owed) catchUp(owed.id, owed.turn);
    for (const id of runs.keys()) follow(id);
  }

  // --- What the devices are told -----------------------------------------------

  // chat -> the news nobody has seen yet.
  const news = new Map();
  let touched = Date.now();
  const reads = id => !hidden() && document.hasFocus() && Date.now() - touched < PRESENT_MS
    && !document.body.classList.contains("is-watch-view") && shown()?.id === id;
  function look() {
    for (const [id, kind] of news) if (reads(id)) { news.delete(id); saySeen(id, kind); }
  }
  async function saySeen(id, kind) {
    const mine = uid;
    try {
      const response = await fetch("/api/my/changes/seen", { method: "POST", cache: "no-store",
        headers: { Authorization: `Bearer ${await window.auth.currentUser.getIdToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ chat: id }) });
      if (response.ok) return;
    } catch (_) { /* no network: said with the next look */ }
    if (mine === uid && !news.has(id)) news.set(id, kind);
  }
  function noteNews(id, kind) {
    if (kind) { news.set(id, kind); return; }
    news.delete(id);
    window.dispatchEvent(new CustomEvent("consensio:news-over", { detail: { chat: id } }));
  }
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"]) {
    window.addEventListener(type, () => { touched = Date.now(); if (news.size) look(); }, { passive: true, capture: true });
  }
  window.addEventListener("consensio:run-registry-change", () => { if (news.size) look(); });

  // --- What the line says -----------------------------------------------------

  function noteRun(change) {
    const turn = change.turn?.id;
    if (turn) {
      requests.set(turn, change.request);
      if (requests.size > 200) requests.delete(requests.keys().next().value);
    }
    App.runRegistry?.outrun?.(change.id, { request: change.request, turn });
    if (change.state === "over") runs.delete(change.id);
    else runs.set(change.id, change);
  }

  async function take(data) {
    if (Array.isArray(data.runs)) {
      runs.clear();
      data.runs.forEach(noteRun);
    }
    if (data.news && typeof data.news === "object") {
      news.clear();
      Object.entries(data.news).forEach(([id, kind]) => news.set(id, kind));
    }
    const changes = Array.isArray(data.changes) ? data.changes : [];
    changes.filter(change => change.kind === "run").forEach(noteRun);
    let looked = "";
    if (data.all === true) {
      const here = shown();
      App.runRegistry?.outrun?.("");
      App.archiveCount?.doubt();
      const news = await App.bookmarkUi.compare(here?.id || "");
      // Not said: this position stands until the comparison worked.
      if (news === null) return false;
      if (news.shownChanged) { looked = here.id; if (!shown()?.executing) App.bookmarkUi.refresh(here.id); }
    }
    // One of the user's computers is on again or its plans changed (`known`), or this page cannot know (connect.js, plan-later.js).
    const known = changes.some(change => change.kind === "computer");
    if (data.all === true || known) window.dispatchEvent(new CustomEvent("consensio:computer-changed", { detail: { known } }));
    if (data.all === true || changes.some(change => change.kind === "watches")) window.dispatchEvent(new CustomEvent("consensio:watch-runs"));
    for (const change of changes) {
      if (change.kind === "news") noteNews(change.id, change.news);
      else if (change.kind === "projects") App.chatProjects?.renew?.(change.projects);
      else if (change.kind === "place") App.chatProjects?.placedElsewhere?.(change.id, change.project_id);
      else if (change.kind === "chat" && change.gone) {
        App.archiveCount?.heard(change.id, false);
        App.bookmarkUi.goneElsewhere(change.id);
      } else if (change.kind === "chat" && change.bookmark) {
        // Before the list takes it over: whether it stood there tells where it was.
        App.archiveCount?.heard(change.id, change.bookmark.archived === true);
        App.bookmarkUi.changed(change.bookmark);
        if (looked !== change.id) catchUp(change.id, change.turn);
      }
    }
    mend();
    look();
    if (data.runs || changes.some(change => change.kind === "run")) tell();
    return true;
  }

  // connect-tasks.js draws them in the list.
  const tell = () => window.dispatchEvent(new CustomEvent("consensio:runs-elsewhere"));

  // Whether it was taken in; the position moves on only then.
  function hear(data, line) {
    heard = Date.now();
    delay = RETRY_MS;
    const mine = uid;
    queue = queue.then(async () => {
      if (line !== controller || mine !== uid) return;
      let taken = false;
      try { taken = await take(data); } catch (error) { console.error("Taking over the changes failed:", error); taken = true; }
      if (mine !== uid) return;
      if (taken) cursor = String(data.cursor || "");
      else if (line === controller) { drop(); again(RETRY_MOST_MS); }
    });
    return queue;
  }

  // --- The line -----------------------------------------------------------------

  const url = wait => "/api/my/changes?after=" + encodeURIComponent(cursor) + (wait ? "&wait=1" : "");

  async function open() {
    clearTimeout(timer);
    if (!uid || resting || controller) return;
    const line = controller = new AbortController();
    heard = Date.now();
    let next = delay;
    let patience = 0;
    try {
      const user = window.auth?.currentUser;
      if (!user || user.uid !== uid) return;
      const headers = { Authorization: `Bearer ${await user.getIdToken()}` };
      if (line !== controller) return;
      const wait = Date.now() - waitsSince < STREAM_AGAIN_MS;
      if (!wait) {
        patience = setTimeout(() => { waitsSince = Date.now(); line.abort(); }, HELLO_MS);
      }
      const response = await fetch(url(wait), { signal: line.signal, cache: "no-store", headers });
      if (wait && response.ok) {
        const data = await response.json();
        if (line !== controller) return;
        await hear(data, line);
        next = 0;
      } else if (response.ok && response.body) {
        await App.readEventStream(response, (type, data) => {
          clearTimeout(patience);
          if (line !== controller) return true;
          if (type === "changes" && data && typeof data === "object") { next = 0; hear(data, line); }
          return false;
        }, () => { heard = Date.now(); });
        await queue;
      } else if (response.status === 429) next = RETRY_MOST_MS;
    } catch (_) {
      // Held back: what comes as single answers follows at once.
      if (line === controller) next = line.signal.aborted ? 0 : delay;
    } finally {
      clearTimeout(patience);
      if (line === controller) {
        controller = null;
        // The pages of a restarted server do not all come in the same moment.
        again(next + Math.random() * RETRY_MS);
        delay = Math.min(RETRY_MOST_MS, delay * 2);
      }
    }
  }

  function again(wait) {
    clearTimeout(timer);
    if (uid && !resting) timer = setTimeout(open, wait);
  }

  function drop() {
    clearTimeout(timer);
    const line = controller;
    controller = null;
    line?.abort();
  }

  function wake() {
    clearTimeout(asleep);
    if (hidden()) {
      asleep = setTimeout(() => { resting = true; drop(); }, HIDDEN_MS);
      return;
    }
    resting = false;
    touched = Date.now();
    look();
    // A waiting answer is silent for longer than a stream may be.
    const quiet = Date.now() - waitsSince < STREAM_AGAIN_MS ? 2 * RETRY_MOST_MS : QUIET_MS;
    if (controller && Date.now() - heard < quiet) return;
    drop();
    delay = RETRY_MS;
    open();
  }

  // Stopped from the page Tasks; the line then says that it is over.
  async function stopRun(id) {
    const run = runs.get(id);
    const user = window.auth?.currentUser;
    if (!run || !user) return;
    const answer = await fetch(`/agent/chats/${encodeURIComponent(run.chat_id)}/requests/${encodeURIComponent(run.request)}/stop`,
      { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}` } }).catch(() => null);
    if (!answer?.ok) App.showPopup?.("The answer couldn’t be stopped. Try again.");
  }

  // Asked for by hand (native-pull.js): the list against the server's, and the
  // user's computers anew. False where nobody answered.
  function refresh() {
    const mine = uid;
    if (!mine) return Promise.resolve(false);
    const asked = queue.then(() => mine === uid && take({ all: true, changes: [{ kind: "computer" }] }));
    queue = asked.catch(() => {});
    return asked;
  }

  // `from`: the position the first page of the list was read at (firebase.js).
  function begin(account, from) {
    end();
    uid = account;
    cursor = from || "";
    if (uid) wake();
  }

  function end() {
    drop();
    clearTimeout(asleep);
    uid = cursor = "";
    delay = RETRY_MS;
    const had = runs.size > 0;
    owed = null;
    news.clear();
    runs.clear();
    requests.clear();
    if (had) tell();
  }

  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  // The network came back, perhaps another one: the old line may hang.
  window.addEventListener("online", () => { if (!hidden()) { drop(); mend(); } wake(); });
  // Frozen by the phone and woken: its timers did not run.
  window.addEventListener("pageshow", event => { if (event.persisted) { drop(); wake(); } });

  App.accountLine = Object.freeze({
    begin, end, stopRun, refresh,
    // The runs begun on another page, of chats this page runs nothing in.
    elsewhere: () => [...runs.values()].filter(run => !ours(run.request)),
  });
  const ready = App.accountLineFrom;
  if (ready) begin(ready.uid, ready.changes);
})();
