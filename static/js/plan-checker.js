// App.planChecker: who checks the answers of the user's own plans
// (docs/connect.md "Prüfer"). A chat starts with the account choice, off until it is
// made: the other plan, the plan that answers itself, or consens' models.
// This file knows the choice, whether it can check right now, what is said
// about it and what goes along with a message (`wish`); model-picker.js draws
// its level, agent-mode.js the words beside the model. The computer checks
// (connect/checks.mjs), or consens for the page that saw the answer end
// (plan-review.js), and both end as an ordinary check.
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
  // How far one of the user's plans looks: at the answer, also at the work once
  // it is done, or along with it. Without a step on the computer all are the same.
  const DEPTH = "plan_checker_depth";
  const DEPTHS = ["answer", "work", "along"];
  const USUAL = "work";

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

  function modelsOf(device, plan, choice) {
    const part = App.connect.groups().find(item => item.plan === plan && item.models[0].device_id === device.id);
    const models = part?.models || [];
    const first = device.providers[plan]?.models.find(model => model.first)?.id;
    const place = id => models.findIndex(model => model.model_id === `plan:${plan}:${id}`);
    // A model the plan no longer has is not replaced: the next one could use
    // far more of the limit. The user picks again.
    const own = choice ? choice[modelSetting(plan)] : get(modelSetting(plan));
    const at = own ? place(own) : Math.max(0, place(first));
    return models.map((model, index) => ({ id: model.model_id.split(":").slice(2).join(":"), label: model.label, chosen: index === at }));
  }

  // What its program can do and the operator leaves open. One not (yet) there is
  // never chosen for the user: the next one down looks at less, not at more.
  const depthsOf = device => DEPTHS.filter((id, index) => (index ? device.check > index && App.connect.depths().includes(id) : true));
  function depthOf(device, choice) {
    const depth = choice ? choice[DEPTH] : get(DEPTH);
    const wanted = DEPTHS.includes(depth) ? depth : USUAL;
    return depthsOf(device).findLast(id => DEPTHS.indexOf(id) <= DEPTHS.indexOf(wanted));
  }

  // Why nothing checks by itself here, whoever is chosen: the program is from
  // before that, or the operator closed it. The button below an answer stays.
  function closed(id, device, plan) {
    if (device.online && !device.check) return { kind: "update", words: t("The consens app on {computer} is out of date.", { computer: device.name }) };
    return App.connect.checks(plan).includes(id) ? null : { kind: "shut", words: t("Automatic checking is off right now.") };
  }

  // One of the user's plans as a reviewer.
  function ofPlan(id, device, plan, shut) {
    const { connect } = App;
    const provider = connect.PROVIDERS[plan];
    const why = shut || connect.blocked(device, plan);
    const models = modelsOf(device, plan);
    const model = models.find(item => item.chosen);
    const names = { provider: provider.name, model: model?.label || provider.name };
    const left = connect.leftOf(device, plan);
    // Whose limit it uses, before anything else. ChatGPT tells only with an
    // answer how much is left: by now that number may be wrong.
    const pays = [t("Your {provider} plan", names), plan !== "chatgpt" && left?.words].filter(Boolean).join(", ");
    const base = { id, plan, family: provider.family, name: provider.name, models, model, why, left, depths: depthsOf(device), depth: depthOf(device) };
    const say = (state, words, short, hint, title = words) => ({ ...base, state, words, short, hint, title });
    if (why?.kind === "limited") {
      const at = freeAt(device, plan), time = at && clock(at);
      // Beside the model the day is enough; its hour stands in the menu.
      const day = time && time.split(",")[0];
      return at ? say("limited", t("{provider} checks from {time}", { ...names, time: day }), t("Checks from {time}", { time: day }), t("Used up until {time}", { time }), t("{provider} checks from {time}", { ...names, time }))
        : say("limited", t("{provider} is used up for now", names), t("{provider} used up", names), t("Used up for now"));
    }
    if (!models.length || (why && why.kind !== "offline")) {
      // Never connected is the way there; anything else says what is wrong.
      const link = connect.side(plan)?.connect;
      return say("away", t("{provider} isn’t checking", names), t("Without {provider}", names),
        models.length || !link ? why?.words || t("Not connected yet") : t("Not connected yet"), why?.words);
    }
    if (!model) return say("gone", t("Choose a new reviewer"), t("Reviewer"), pays, t("The model you chose is no longer there."));
    const words = base.depth === "along" ? t("{model} · Live review", names)
      : base.depth === "work" ? t("{model} checks the work", names) : t("{model} checks the answer", names);
    return say("on", words, base.depth === "along" ? words : t("{model} checks", names), pays);
  }

  // Nobody's own choice: the server puts the reviewers together.
  function byDefault(preset = null) {
    const active = preset ? preset.id : App.activeConsensusPresetId?.();
    return Boolean(active) && active === window.DEFAULT_CONSENSUS_PRESET;
  }

  // The person's own lineup has nobody who may check an answer of `plan`.
  const nobody = plan => !byDefault() && !consensFamilies(plan).length;

  // Who of consens' models would read an answer of `plan`, by family, as the
  // server picks them (connect_review.py reviewer_ids): never one of the maker
  // that answered, so the lineup of consens' own chats can have others.
  // `preset`: as if that one were chosen.
  function consensFamilies(plan, preset = null) {
    const standIns = App.connect.reviewers(plan);
    if (byDefault(preset)) return standIns;
    const lineup = preset ? Object.keys(preset.models || {}).filter(id => preset.models[id]) : (App.modelPrefs || []).filter(pref => document.getElementById(pref.checkId)?.checked).map(pref => pref.provider);
    // Nobody stands in for a choice that leaves nobody: then nobody checks.
    return lineup.filter(family => family !== App.connect.PROVIDERS[plan].family);
  }

  // The same lineup to choose from, beside one answer of `plan` (plan-check-menu.js).
  // The maker that answered stands there and cannot be chosen: nobody checks themselves.
  function lineup(plan) {
    const on = consensFamilies(plan), wrote = App.connect.PROVIDERS[plan].family;
    return (App.modelPrefs || []).map(pref => {
      const select = document.getElementById(pref.selectId), mine = pref.provider === wrote, chosen = !mine && on.includes(pref.provider);
      return { family: pref.provider, label: pref.label, model: App.getModelOptionLabel?.(select?.options[select.selectedIndex]) || "", on: chosen,
        why: mine ? t("Wrote this answer") : !chosen && on.length >= (App.runFamilyCap?.() ?? Infinity) ? t("No more than {count} at once", { count: on.length }) : "" };
    });
  }

  // From the preset a choice of one's own begins with who would have checked. In
  // it the maker of the answer keeps its place: it may check others' answers.
  function chooseFamily(plan, family, on) {
    const first = byDefault(), wanted = new Set(consensFamilies(plan));
    if (on) wanted.add(family); else wanted.delete(family);
    const moved = (App.modelPrefs || []).filter(pref => (first ? pref.provider !== App.connect.PROVIDERS[plan].family : pref.provider === family));
    // Whoever goes makes room for whoever comes.
    for (const state of [false, true]) {
      for (const pref of moved) if (wanted.has(pref.provider) === state) App.setModelSelectionState(pref, state, { persist: true, animate: false });
    }
    App.markConsensusPresetCustom();
  }

  // consens' own reviewers: the same choice as for consens' own models.
  function ofConsens(shut, plan) {
    if (shut) {
      return { id: "consens", plan: "", family: "consens", name: "consens", models: [], model: null, why: shut, left: null, state: "away",
        words: t("{provider} isn’t checking", { provider: "consens" }), short: t("Without {provider}", { provider: "consens" }), hint: shut.words, title: shut.words };
    }
    const families = consensFamilies(plan), count = families.length;
    if (!count) {
      const words = t("Choose a new reviewer");
      return { id: "consens", plan: "", family: "consens", name: "consens", models: [], model: null, why: null, left: null, state: "gone",
        words, short: t("Reviewer"), hint: t("Your daily allowance"), title: t("No reviewer chosen") };
    }
    const out = App.tokenBudget?.view?.()?.state === "out";
    const names = count === 1 ? t("1 AI") : t("{count} AIs", { count });
    const base = { id: "consens", plan: "", family: "consens", families, name: "consens", models: [], model: { label: names }, why: null, left: null };
    if (out) {
      const { clock: time } = App.tokenBudget.resetInfo();
      return { ...base, state: "limited", words: t("consens checks from {time}", { time }), short: t("Checks from {time}", { time }),
        hint: t("Daily allowance used up until {time}", { time }), title: t("Daily allowance used up until {time}", { time }) };
    }
    const words = count === 1 ? t("1 AI checks the answer") : t("{count} AIs check the answer", { count });
    return { ...base, state: "on", words, short: count === 1 ? t("1 AI checks") : t("{count} AIs check", { count }), hint: t("Your daily allowance"), title: words };
  }

  function writer() {
    const { connect } = App;
    const now = connect?.composer?.();
    if (!now?.device || connect.status() !== "ready") return null;
    const device = connect.devices().find(item => item.id === now.device);
    return device ? { plan: now.plan, device, name: connect.PROVIDERS[now.plan].name } : null;
  }

  const possible = plan => SOURCES.filter(id => id !== "other" || App.connect.allowed().some(other => other !== plan));
  const reviewer = (id, { plan, device }, shut = null) => (id === "consens" ? ofConsens(shut, plan) : ofPlan(id, device, id === "other" ? App.connect.otherPlan(plan) : plan, shut));

  // Who could check one answer on a click (plan-check-menu.js): what the operator
  // closed is only the checking by itself. A plan never connected is nobody's.
  const byHand = from => possible(from.plan).map(id => reviewer(id, from))
    .filter(item => item.state !== "away" || App.connect.side(item.plan).parts.length);

  // null where no own plan answers. `from`, `chosen`: a scheduled task has a
  // writer and a reviewer of its own (plan-tasks.js).
  function sources(from = writer(), chosen = active()) {
    if (!from) return null;
    const all = possible(from.plan).map(id => [id, closed(id, from.device, from.plan)])
      // What is closed stands there only for whoever chose it.
      .filter(([id, shut]) => !shut || id === chosen)
      .map(([id, shut]) => reviewer(id, from, shut));
    return all.length ? all : null;
  }

  // What stands beside the model and in the menu's row.
  function view() {
    const from = writer(), all = sources();
    if (!all) return null;
    const chosen = all.find(item => item.id === active());
    const on = Boolean(chosen);
    const { otherPlan } = App.connect;
    // `turns`: the two check each other. With a third plan the first one it finds checks for it, and not the other way round.
    const base = { on, writer: from.name, known: known().length > 0, all, turns: chosen?.id === "other" && otherPlan(otherPlan(from.plan)) === from.plan };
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

  const pickDepth = id => change({ [DEPTH]: id });

  function turn(on) {
    if (!on) change({ [SETTING]: "off" });
    else if (known()[0]) start(known()[0]);
  }

  // Whether what was found reaches the plan that answers, while it works and
  // once afterwards: the person wants it, and its program can (connect/mend.mjs).
  const refines = (plan = writer()?.plan) => get("findings_to_agent") !== false && !App.connect.PROVIDERS[plan]?.lacks?.refining;

  // What a message to one of the plans carries (POST /agent `check`), or null.
  function wish(plan, id, source = active(), chat) {
    // Resume from the task list leaves the current composer on another chat.
    const choice = chat && App.userSettings?.chatReviewers?.forChat(chat, true);
    if (choice) source = choice[SETTING];
    const device = App.connect.devices().find(item => item.id === id);
    if (!source || !device?.check || closed(source, device, plan)) return null;
    const words = get("reviewer_instructions");
    const more = { ...(refines(plan) ? { findings_to_agent: true } : {}), ...(words ? { reviewer_instructions: words } : {}) };
    if (source === "consens") return nobody(plan) ? null : { source, ...more };
    const model = modelOf(device, source === "other" ? App.connect.otherPlan(plan) : plan, choice);
    const depth = depthOf(device, choice);
    return model ? { source, model_id: model, ...(depth === "answer" ? {} : { depth }), ...more } : null;
  }

  // What goes along when one of several answers is taken: who wrote it says
  // whose wish holds, and only the computer knows that for sure.
  function wishes(id) {
    const all = Object.keys(App.connect.PROVIDERS).map(plan => [plan, wish(plan, id)]).filter(([, found]) => found);
    return all.length ? Object.fromEntries(all) : undefined;
  }

  function modelOf(device, plan, choice) {
    const model = modelsOf(device, plan, choice).find(item => item.chosen);
    return model ? `plan:${plan}:${model.id}` : "";
  }

  const redraw = () => App.renderComposerMode?.();
  App.connect?.subscribe?.(redraw);
  for (const name of [SETTING, KNOWN]) App.userSettings?.onChange?.(name, redraw);

  App.planChecker = { view, consensFamilies: preset => consensFamilies(App.connect.composer().plan, preset), nobody, lineup, chooseFamily, source: active, sources, byHand, start, turn, refines, pickModel, pickDepth, wish, wishes, modelOf, agreed: id => known().includes(id) };
})();
