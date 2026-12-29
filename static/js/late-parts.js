// What stands under few answers and in few accounts, until its files are
// there: the check of a pasted text, the admins' work log, the proposed
// settings and the pull request card. Every
// projection asks all of them, nearly always to show nothing: that needs no
// download.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Only the newest request of a place is still wanted once the files are in.
  // Per part: the check and the pull request card stand at the same answer.
  const wanted = {};
  function draw(group, name, place, run) {
    const here = App[name];
    const asked = {};
    const newest = wanted[name] ||= new WeakMap();
    newest.set(place, asked);
    if (run) App.later?.load(group, { quiet: true }).then(() => { if (App[name] !== here && newest.get(place) === asked) run(); });
  }

  App.passageCheck = {
    apply(body, review) {
      if (body) draw("passage-check", "passageCheck", body, review?.passage_check && (() => App.passageCheck.apply(body, review)));
    }
  };

  App.agentGithub = {
    render(body, given) {
      if (body) draw("github", "agentGithub", body, given?.proposal && (() => App.agentGithub.render(body, given)));
    }
  };

  App.agentSettings = {
    render(body, given) {
      if (body) draw("agent-settings", "agentSettings", body, given?.proposal && (() => App.agentSettings.render(body, given)));
    }
  };

  App.agentWorkLog = {
    KINDS: { start: "Start", context: "Context", step: "Step", tool: "Tool", app: "App", end: "End" },
    render(host, view) {
      if (!host) return;
      const has = Boolean(view?.workLog && !view.local);
      if (!has) host.hidden = true;
      draw("work-log", "agentWorkLog", host, has && (() => App.agentWorkLog.render(host, view)));
    },
    reset(host) { this.render(host, null); }
  };
})();
