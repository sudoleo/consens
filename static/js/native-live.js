// A running answer on the iPhone's Lock Screen and in its Dynamic Island
// (docs/ios-app.md, "Live-Anzeige"). The app shows it, but sleeps as soon as
// it is left: only the server can say later how the run stands and that it is
// over (app/services/live_activity.py). So there is one only while this phone
// is signed on for notifications (App.push), and one the server does not
// follow is taken away again. Not for an own plan, whose run is no run of our
// server, and not for a temporary chat, which has no address to open.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native?.can("live-activity")) return;
  // The page may know of its run a moment before the server does.
  const AGAIN_AFTER_MS = [0, 1000, 3000];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Each run once: its chat while a display may stand, null afterwards.
  const shown = new Map();

  function running(run) {
    const config = run.config || {};
    return config.executionMode === "agent" && !config.temporary && !run.basis?.temporary && Boolean(run.bookmark?.id)
      && !App.connect?.planOf?.(config.agentSettings?.model_id)
      && ["working", "asking", "paused"].includes(App.tabStatus?.state?.(run));
  }

  async function follow(chat, address) {
    for (const wait of AGAIN_AFTER_MS) {
      await pause(wait);
      try {
        await App.push.request("PUT", "live", { chat, token: address.token, environment: address.environment });
        return true;
      } catch (error) {
        if (error.status !== 409) return false;
      }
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
    // iOS starts one only for an app in front.
    if (document.hidden || !App.push?.active()) return;
    for (const run of runs.values()) if (!shown.has(run.runId) && running(run)) show(run);
  }

  window.addEventListener("consensio:run-registry-change", observe);
})();
