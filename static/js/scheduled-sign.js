// App.scheduledSign: the sign at Scheduled in the sidebar, as Projects has one:
// something needs the person, something runs, or a result nobody has opened yet.
// It is said there alone: in the list such a chat keeps its place by date and has
// no sign (`quiets`, asked by inbox.js and chat-about.js).
//
// Two kinds run by themselves. Of the Watches at consens their own list says
// which one is looking (agent-watch.js `news`); the account's line says when to
// read it again. Of a computer's tasks connect-tasks.js hears every run, but not
// that a schedule began it: the list of planned tasks there is asked once for
// each run this page did not begin itself. An answer belongs to a schedule by
// its turn, so what the person writes in such a chat later shows nothing here.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const AGAIN_MS = 30000;
  // So long a run waits in the list for the answer whose it is, or its sign would stand there for a moment.
  const HOLD_MS = 2000;
  const WORKS = new Set(["running", "queued"]), NEEDS = new Set(["asking", "failed"]);
  const WORDS = Object.freeze({ needs: "A scheduled task needs you", works: "A scheduled task is running", done: "A scheduled task has something new" });

  // Runs a computer was asked about, and those of them a schedule began: "chat request".
  const asked = new Set(), planned = new Set();
  // The answers of planned runs.
  const turns = new Set();
  // Computers with a question on its way, and those left alone for a while after a failure.
  const asking = new Set(), rests = new Set();
  // Runs whose computer is being asked, and those that waited for it already.
  const held = new Set(), waited = new Set();
  let epoch = 0;
  let watching = false;
  // The chats of Watches with a result nobody has looked at.
  let results = new Set();

  const keyOf = task => `${task.id} ${task.request || task.turn || ""}`;
  const computer = id => App.connect?.devices?.().find(device => device.id === id) || null;
  const here = task => App.runRegistry?.list?.().find(run => run.bookmark?.id === task.id && run.requestIdentity === task.request) || null;
  // A chat opened while its run is under way says itself who began it (connect.js readTurn).
  function scheduled(run) {
    const began = run?.metadata?.watchRun?.agent_settings?.watch_run;
    return Boolean(began) && !began.checks && !began.chats?.length;
  }
  const byItself = task => scheduled(here(task));
  const runs = id => (App.runRegistry?.list?.() || []).filter(run => run.bookmark?.id === id && ["starting", "running"].includes(run.status));
  const isPlanned = task => planned.has(keyOf(task)) || (Boolean(task.turn) && turns.has(task.turn)) || byItself(task);

  function kindOf(task) {
    if (!isPlanned(task) || App.connectTasks.rests?.(task.id)) return "";
    if (NEEDS.has(task.state)) return "needs";
    if (task.state === "done") return "done";
    // Nobody knows what became of the work of a computer that is away.
    return WORKS.has(task.state) && !(task.device && computer(task.device)?.online === false) ? "works" : "";
  }

  function quiets(id) {
    const task = App.connectTasks?.get?.(id);
    // What it left to decide stands in its chat.
    if (task?.behind !== undefined) return false;
    return task ? isPlanned(task) || held.has(keyOf(task)) : results.has(id) || runs(id).some(scheduled);
  }

  function draw() {
    const entry = document.getElementById("viewSwitchWatches"), sign = entry?.querySelector(".sidebar-tasks-sign");
    if (!sign) return;
    const kinds = new Set((App.connectTasks?.all?.() || []).map(kindOf));
    if (watching) kinds.add("works");
    const found = document.documentElement.classList.contains("has-watch-news");
    const state = Object.keys(WORDS).find(kind => kinds.has(kind)) || (found ? "done" : "");
    if ((sign.dataset.state || "") !== state) {
      if (state) sign.dataset.state = state;
      else delete sign.dataset.state;
      sign.classList.toggle("is-waiting", state === "needs");
      sign.classList.toggle("spinner", state === "works");
      sign.classList.toggle("is-news", state === "done");
    }
    const words = state ? App.t(state === "done" && !kinds.has("done") ? "A Watch found something" : WORDS[state]) : "";
    if (words) { if (entry.getAttribute("aria-description") !== words) entry.setAttribute("aria-description", words); }
    else entry.removeAttribute("aria-description");
  }

  function hold(keys) {
    const fresh = keys.filter(key => !waited.has(key));
    fresh.forEach(key => { held.add(key); waited.add(key); });
    const release = () => {
      const some = fresh.filter(key => held.delete(key)).length > 0;
      if (some) App.chatList?.sync?.();
    };
    const timer = setTimeout(release, HOLD_MS);
    return () => { clearTimeout(timer); release(); };
  }

  async function ask(id, tasks) {
    const now = epoch, release = hold(tasks.map(keyOf));
    asking.add(id);
    let list = null;
    try { list = (await App.connect.ask(id, "GET", "/planned"))?.tasks; } catch (_) { /* asked again below */ }
    if (now !== epoch) return;
    asking.delete(id);
    if (!Array.isArray(list)) {
      rests.add(id);
      setTimeout(() => { if (now === epoch && rests.delete(id)) follow(); }, AGAIN_MS);
      release();
      return;
    }
    const told = list.flatMap(task => (Array.isArray(task?.runs) ? task.runs : [])).filter(run => run && typeof run === "object");
    for (const { turn } of told) if (typeof turn === "string" && turn) turns.add(turn);
    const working = new Set(told.filter(run => ["running", "needs"].includes(run.state)).map(run => App.connect.chatId(id, run.chat)));
    for (const task of tasks) {
      asked.add(keyOf(task));
      if (task.state !== "done" && task.state !== "failed" && working.has(task.id)) planned.add(keyOf(task));
    }
    release();
    // What began meanwhile.
    follow();
  }

  function follow() {
    const unknown = new Map();
    for (const task of App.connectTasks?.all?.() || []) {
      if (!task.device || task.state === "later" || asked.has(keyOf(task)) || isPlanned(task) || here(task)) continue;
      unknown.set(task.device, [...(unknown.get(task.device) || []), task]);
    }
    for (const [id, tasks] of unknown) {
      const device = computer(id);
      if (device?.online && device.plans && !asking.has(id) && !rests.has(id)) ask(id, tasks);
    }
    draw();
  }

  // What the list of the Watches says (agent-watch.js).
  function heard(watches) {
    const list = (Array.isArray(watches) ? watches : []).filter(Boolean);
    watching = list.some(watch => watch.looking === true);
    const before = results;
    results = new Set(list.filter(watch => watch.unread && watch.bookmark_id).map(watch => watch.bookmark_id));
    draw();
    if (before.size !== results.size || [...results].some(id => !before.has(id))) App.chatList?.sync?.();
  }

  // A Watch began or is through. One read at a time, and another one for what was said during it.
  let reading = false, more = false;
  async function read() {
    if (reading) { more = true; return; }
    reading = true;
    try {
      do {
        more = false;
        // The open page shows the same list.
        if (document.getElementById("watchDashboard")?.hidden === false && App.watchDashboard?.renew) await App.watchDashboard.renew();
        else await App.agentWatch?.refreshQuota?.();
      } while (more);
    } finally { reading = false; }
  }

  function reset() {
    epoch += 1;
    for (const kept of [asked, planned, turns, asking, rests, held, waited]) kept.clear();
    watching = false;
    results = new Set();
    draw();
  }

  App.scheduledSign = Object.freeze({ heard, quiets });
  App.connectTasks?.subscribe?.((change = {}) => { if (!change.tick && !change.steps) follow(); });
  App.connect?.subscribe?.(({ account = false } = {}) => { if (account) reset(); follow(); });
  window.addEventListener("consensio:watch-runs", read);
  follow();
})();
