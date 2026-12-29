// Running answers on the iPhone's Lock Screen and in its Dynamic Island
// (docs/ios-app.md, "Live-Anzeige"). The app shows them, but sleeps as soon as
// it is left: only the server can say later how a run stands and that it is
// over. So there is a display only while this phone is signed on for
// notifications (App.push), and one the server does not follow is taken away
// again. Never for a temporary chat, which has no address to open.
//
// "live-runs" is one display for everything that runs in the account, here or
// elsewhere: the server counts (app/services/live_board.py), this page only
// brings it up for what was just asked on this phone. An app without it has
// one per run (live_activity.py), and none for an own plan, whose run is no
// run of our server.
(function () {
  "use strict";
  const App = window.App;
  const together = App.native?.can("live-runs") === true;
  if (!together && !App.native?.can("live-activity")) return;
  // The page may know of its run a moment before the server does.
  const AGAIN_AFTER_MS = [0, 1000, 3000];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  function running(run) {
    const config = run.config || {};
    return config.executionMode === "agent" && !config.temporary && !run.basis?.temporary && Boolean(run.bookmark?.id)
      && (together || !App.connect?.planOf?.(config.agentSettings?.model_id))
      && ["working", "asking", "paused"].includes(App.tabStatus?.state?.(run));
  }
  // iOS begins one only for an app in front.
  const possible = () => !document.hidden && App.push?.active() === true;

  const say = (whose, { token, environment }) => App.push.request("PUT", "live", { ...whose, token, environment });

  // --- One for all ---------------------------------------------------------------
  // Asked for once until nothing runs here any more: one the person swiped
  // away stays away.
  let asked = false, generation = 0;
  const here = () => (App.runRegistry?.list?.() || []).find(running);

  async function showAll() {
    asked = true;
    // A late refusal must never dismiss the next display or retry for
    // the device registration of another account.
    const mine = ++generation;
    const device = App.push.deviceId();
    const account = App.authState?.generation;
    const current = () => mine === generation && account === App.authState?.generation
      && App.push.active() && App.push.deviceId() === device;
    for (const wait of AGAIN_AFTER_MS) {
      await pause(wait);
      if (!current()) return;
      const run = here();
      if (!run) break;
      let display;
      // Asked anew each time: left for a while, this page went on where it
      // stood, and the server may have begun another one meanwhile.
      try { display = await App.native.liveRuns("start", run.bookmark.id, run.startedAt || Date.now()); }
      catch (_) { return; /* switched off in iOS, or not possible just now */ }
      if (!current()) return;
      try { return await say({ device, key: display.key }, display); }
      // Without an answer it may be one the server follows. The app asks it when it is opened.
      catch (error) { if (![404, 409].includes(error.status)) return; }
    }
    // The server knows of nothing that runs.
    if (current()) await App.native.liveRuns("end").catch(() => {});
  }
  function observeAll() {
    if (!here()) asked = false;
    else if (!asked && possible()) showAll();
  }

  // --- One for each --------------------------------------------------------------
  // Each run once: its chat while a display may stand, null afterwards.
  const shown = new Map();

  async function follow(chat, address) {
    for (const wait of AGAIN_AFTER_MS) {
      await pause(wait);
      try { await say({ chat }, address); return true; }
      catch (error) { if (error.status !== 409) return false; }
    }
    return false;
  }

  async function show(run) {
    const chat = run.bookmark.id;
    shown.set(run.runId, chat);
    try {
      const address = await App.native.liveActivity("start", chat, run.startedAt || Date.now());
      if (shown.get(run.runId) !== chat || !await follow(chat, address)) end(run.runId, chat);
    } catch (_) {
      // Switched off in iOS, or not possible just now: this run goes without.
      shown.set(run.runId, null);
    }
  }

  function end(id, chat) {
    shown.set(id, null);
    // The chat's next run may have taken the display over.
    if (![...shown.values()].includes(chat)) App.native.liveActivity("end", chat).catch(() => {});
  }

  function observe() {
    const runs = new Map((App.runRegistry?.list?.() || []).map(run => [run.runId, run]));
    for (const [id, chat] of [...shown]) {
      const run = runs.get(id);
      if (chat && !(run && running(run))) end(id, chat);
      if (!run) shown.delete(id);
    }
    if (!possible()) return;
    for (const run of runs.values()) if (!shown.has(run.runId) && running(run)) show(run);
  }

  window.addEventListener("consensio:run-registry-change", together ? observeAll : observe);
})();
