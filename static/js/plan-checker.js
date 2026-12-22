// App.planChecker: who checks the answers of the user's own plans
// (docs/connect.md "Prüfer"). One choice for the account, off until it is
// made: the other plan, the plan that answers itself, or consens' models.
// This file knows the choice, whether it can check right now and what is said
// about it; model-picker.js draws its level, agent-mode.js the words beside
// the model. Checking runs elsewhere and ends as an ordinary check
// (plan-review.js).
//
// The choice is a relation, not a model: "the other plan" turns round with the
// plan that answers, and each plan remembers its model. A limit that is used
// up changes the words, never the choice: nothing moves to another source.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const SETTING = "plan_checker";
  const KNOWN = "plan_checker_known";
  const SOURCES = ["other", "same", "consens"];
  const OTHER = { claude: "chatgpt", chatgpt: "claude" };
  // Below this share of the window that ends first, the rest is kept for the
  // finished answer: rounds along the way would use it up before that.
  const RESERVE = 0.15;

  const t = (text, vars) => App.t(text, vars);
  const get = name => App.userSettings?.get?.(name);
  const modelSetting = plan => `plan_checker_${plan}`;
  // What was agreed to, the latest first: switched on again, that one is back.
  const known = () => String(get(KNOWN) || "").split(",").filter(id => SOURCES.includes(id));
  const active = () => (SOURCES.includes(get(SETTING)) ? get(SETTING) : "");

  const limits = (device, plan) => App.connect.usage(device, plan).filter(item => !item.over);

  function freeAt(device, plan) {
    const times = limits(device, plan).filter(item => item.share <= 0.001).map(item => Date.parse(item.resetsAt)).filter(Number.isFinite);
    return times.length ? Math.max(...times) : 0;
  }

  const clock = at => (new Date(at).toDateString() === new Date().toDateString() ? App.format.time(at) : App.format.upcoming(at));

  function modelsOf(device, plan) {
    const part = App.connect.groups().find(item => item.plan === plan && item.models[0].device_id === device.id);
    const models = part?.models || [];
    const first = device.providers[plan]?.models.find(model => model.first)?.id;
    const place = id => models.findIndex(model => model.model_id === `plan:${plan}:${id}`);
    // A model the plan no longer has is not replaced: the next one could use
    // far more of the limit. The user picks again.
    const own = get(modelSetting(plan));
    const at = own ? place(own) : Math.max(0, place(first));
    return models.map((model, index) => ({ id: model.model_id.split(":").slice(2).join(":"), label: model.label, chosen: index === at }));
  }

  // One of the user's plans as a reviewer.
  function ofPlan(id, device, plan) {
    const { connect } = App;
    const provider = connect.PROVIDERS[plan];
    const why = connect.blocked(device, plan);
    const models = modelsOf(device, plan);
    const model = models.find(item => item.chosen);
    const names = { provider: provider.name, model: model?.label || provider.name };
    const left = connect.leftOf(device, plan);
    // Whose limit it uses, before anything else. ChatGPT tells only with an
    // answer how much is left: by now that number may be wrong.
    const pays = [t("Your {provider} plan", names), plan !== "chatgpt" && left?.words].filter(Boolean).join(", ");
    const base = { id, plan, family: provider.family, name: provider.name, models, model, why, left };
    const say = (state, words, short, hint, title = words) => ({ ...base, state, words, short, hint, title });
    if (why?.kind === "limited") {
      const at = freeAt(device, plan), time = at && clock(at);
      return at ? say("limited", t("{provider} checks from {time}", { ...names, time }), t("Checks from {time}", { time: time.split(",")[0] }), t("Used up until {time}", { time }))
        : say("limited", t("{provider} is used up for now", names), t("{provider} used up", names), t("Used up for now"));
    }
    if (!models.length || (why && why.kind !== "offline")) {
      // Never connected is the way there; anything else says what is wrong.
      const link = connect.side(plan)?.connect;
      return say("away", t("{provider} isn’t checking", names), t("Without {provider}", names),
        models.length || !link ? why?.words || t("Not connected yet") : t("Not connected yet"), why?.words);
    }
    if (!model) return say("gone", t("Choose a new reviewer"), t("Reviewer"), pays, t("The model you chose is no longer there."));
    const tightest = limits(device, plan).sort((a, b) => a.share - b.share)[0];
    if (tightest?.share < RESERVE) {
      return say("last", t("{model} checks the answer", names), t("Checks at the end"), pays,
        t("{provider} has {share} left. That is kept for the finished answer.", { ...names, share: tightest.left }));
    }
    return say("on", t("{model} checks along", names), t("{model} checks", names), pays);
  }

  // consens' own reviewers: the same choice as for consens' own models.
  function ofConsens() {
    const count = App.getSelectedModelCount?.() || 0;
    if (!count) {
      const words = t("Choose a new reviewer");
      return { id: "consens", plan: "", family: "consens", name: "consens", models: [], model: null, why: null, left: null, state: "gone",
        words, short: t("Reviewer"), hint: t("Your daily allowance"), title: t("No reviewer chosen") };
    }
    const out = App.tokenBudget?.view?.()?.state === "out";
    const names = count === 1 ? t("1 AI") : t("{count} AIs", { count });
    const base = { id: "consens", plan: "", family: "consens", name: "consens", models: [], model: { label: names }, why: null, left: null };
    if (out) {
      const { clock: time } = App.tokenBudget.resetInfo();
      return { ...base, state: "limited", words: t("consens checks from {time}", { time }), short: t("Checks from {time}", { time }),
        hint: t("Daily allowance used up until {time}", { time }), title: t("Daily allowance used up until {time}", { time }) };
    }
    const words = count === 1 ? t("1 AI checks the answer") : t("{count} AIs check the answer", { count });
    return { ...base, state: "on", words, short: names, hint: t("Your daily allowance"), title: words };
  }

  function writer() {
    const { connect } = App;
    const now = connect?.composer?.();
    if (!now?.device || connect.status() !== "ready") return null;
    const device = connect.devices().find(item => item.id === now.device);
    return device ? { plan: now.plan, device, name: connect.PROVIDERS[now.plan].name } : null;
  }

  // null where no own plan answers.
  function sources() {
    const from = writer();
    if (!from) return null;
    const other = OTHER[from.plan];
    return [App.connect.allowed().includes(other) && ofPlan("other", from.device, other), ofPlan("same", from.device, from.plan), ofConsens()].filter(Boolean);
  }

  // What stands beside the model and in the menu's row.
  function view() {
    const from = writer(), all = sources();
    if (!all) return null;
    const chosen = all.find(item => item.id === active());
    const on = Boolean(chosen);
    const base = { on, writer: from.name, known: known().length > 0, all };
    if (!on) {
      const words = t(base.known ? "Reviewers off" : "Choose a reviewer");
      return { ...base, id: "", state: base.known ? "off" : "offer", words, short: base.known ? words : t("Reviewer"), title: words, value: t("Off") };
    }
    const away = ["away", "limited", "gone"].includes(chosen.state);
    return { ...chosen, ...base, value: away ? t("Not right now") : chosen.model?.label || chosen.name };
  }

  function change(values) {
    for (const [name, value] of Object.entries(values)) App.userSettings?.set?.(name, value);
    App.renderComposerMode?.();
  }

  // The press that starts it, after reading who gets what and which limit it uses.
  function start(id) {
    change({ [KNOWN]: [id, ...known().filter(item => item !== id)].join(","), [SETTING]: id });
  }

  const pickModel = (plan, id) => change({ [modelSetting(plan)]: id });

  function turn(on) {
    if (!on) change({ [SETTING]: "off" });
    else if (known()[0]) start(known()[0]);
  }

  const redraw = () => App.renderComposerMode?.();
  App.connect?.subscribe?.(redraw);
  for (const name of [SETTING, KNOWN]) App.userSettings?.onChange?.(name, redraw);

  App.planChecker = { view, source: active, sources, start, turn, pickModel, agreed: id => known().includes(id) };
})();
