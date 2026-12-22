// App.planChecker: while one of the user's own plans works, the other one can
// check along (docs/connect.md "Mitprüfen"). This file knows whether it is on,
// what the chip beside the model says about it, and what its level in the
// model menu shows (model-picker.js draws both). The checking itself runs on
// the user's computer; its result is an ordinary check (plan-review.js).
//
// Off until the user switches it on once, where the menu says what it costs.
// From then on it stays as chosen: a plan that is used up changes the words,
// never the choice.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const SETTING = "plan_checker";
  const OTHER = { claude: "chatgpt", chatgpt: "claude" };
  // Below this share of the window that ends first, the rest is kept for the
  // finished answer: rounds along the way would use it up before that.
  const RESERVE = 0.15;

  const t = (text, vars) => App.t(text, vars);
  const setting = () => App.userSettings?.get?.(SETTING);
  const modelSetting = plan => `plan_checker_${plan}`;

  const limits = (device, plan) => App.connect.usage(device, plan).filter(item => !item.over);

  function freeAt(device, plan) {
    const times = limits(device, plan).filter(item => item.share <= 0.001).map(item => Date.parse(item.resetsAt)).filter(Number.isFinite);
    return times.length ? Math.max(...times) : 0;
  }

  const clock = at => (new Date(at).toDateString() === new Date().toDateString() ? App.format.time(at) : App.format.upcoming(at));

  function modelsOf(device, plan) {
    const part = App.connect.groups().find(item => item.plan === plan && item.models[0].device_id === device.id);
    const models = part?.models || [];
    const chosen = App.userSettings?.get?.(modelSetting(plan));
    const first = device.providers[plan].models.find(model => model.first)?.id;
    const at = [chosen, first].map(id => models.findIndex(model => model.model_id === `plan:${plan}:${id}`)).find(index => index >= 0) ?? 0;
    return models.map((model, index) => ({ id: model.model_id.split(":").slice(2).join(":"), label: model.label, chosen: index === at }));
  }

  // null where nobody could check along: no own plan writes, or the other one
  // was never connected to this computer.
  function view() {
    const { connect } = App;
    const writer = connect?.composer?.();
    if (!writer?.device || connect.status() !== "ready") return null;
    const plan = OTHER[writer.plan];
    const device = connect.devices().find(item => item.id === writer.device);
    if (!device || !connect.allowed().includes(plan)) return null;
    const why = connect.blocked(device, plan);
    const models = modelsOf(device, plan);
    const value = setting();
    if (!models.length && value !== "on") return null;
    const provider = connect.PROVIDERS[plan], writes = connect.PROVIDERS[writer.plan];
    const names = { provider: provider.name, writer: writes.name };
    const base = { plan, device, family: provider.family, name: provider.name, writer: writes.name, models, why,
      on: value === "on", known: value === "on" || value === "off", left: connect.leftOf(device, plan) };
    const say = (state, words, short, title = words) => ({ ...base, state, words, short, title });
    if (value === "off") return say("off", t("Reviewers off"), t("Reviewers off"), t("{provider} can check along while {writer} works.", names));
    if (value !== "on") return say("offer", t("{provider} can check along", names), t("Reviewers off"));
    if (why?.kind === "limited") {
      const at = freeAt(device, plan);
      if (!at) return say("limited", t("{provider} is used up for now", names), t("{provider} used up", names));
      return say("limited", t("{provider} checks along again from {time}", { ...names, time: clock(at) }), t("Checks from {time}", { time: clock(at).split(",")[0] }));
    }
    // The computer is away: the field says so already, about the plan that writes.
    if (why && why.kind !== "offline") return say("away", t("{provider} isn’t checking along", names), t("Without {provider}", names), why.words);
    const tightest = limits(device, plan).sort((a, b) => a.share - b.share)[0];
    if (tightest?.share < RESERVE) {
      return say("last", t("{provider} checks only the answer", names), t("Checks at the end"),
        t("{provider} has {share} left. That is kept for the finished answer.", { ...names, share: tightest.left }));
    }
    return say("on", t("{provider} checks along", names), t("{provider} checks along", names));
  }

  function change(name, value) {
    App.userSettings?.set?.(name, value);
    App.renderComposerMode?.();
  }

  App.connect?.subscribe?.(() => App.renderComposerMode?.());
  App.userSettings?.onChange?.(SETTING, () => App.renderComposerMode?.());

  App.planChecker = { view, turn: on => change(SETTING, on ? "on" : "off"), choose: (plan, id) => change(modelSetting(plan), id) };
})();
