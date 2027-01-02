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
  const { connect } = App;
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
  const confirmed = id => SOURCES.includes(id) && (id !== "consens" || App.planReview.confirmed());
  const known = () => String(get(KNOWN) || "").split(",").filter(confirmed);
  const wanted = () => get(SETTING) === "consens";
  const waits = () => t("Automatic checking is waiting for your confirmation.");
  function active() {
    const id = get(SETTING);
    return confirmed(id) ? id : "";
  }

  function modelsOf(device, plan, choice) {
    const part = connect.groups().find(item => item.plan === plan && item.models[0].device_id === device.id);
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
  const depthsOf = device => DEPTHS.filter((id, index) => (index ? device.check > index && connect.depths().includes(id) : true));
  function depthOf(device, choice) {
    const depth = choice ? choice[DEPTH] : get(DEPTH);
    const wanted = DEPTHS.includes(depth) ? depth : USUAL;
    return depthsOf(device).findLast(id => DEPTHS.indexOf(id) <= DEPTHS.indexOf(wanted));
  }

  // The account switch only affects automatic checks.
  function closed(id, device, plan) {
    if (!device.online || device.updateRequired) return connect.blocked(device, plan);
    if (!device.check) return { kind: "update", words: t("The consens app on {computer} is out of date.", { computer: device.name }) };
    return connect.checks(plan).includes(id) ? null : { kind: "shut", words: t("Automatic checking is off right now.") };
  }

  // One of the user's plans as a reviewer.
  function ofPlan(id, device, plan, shut, choice, check) {
    const provider = connect.PROVIDERS[plan];
    const why = shut || connect.blocked(device, plan);
    const models = modelsOf(device, plan, choice);
    const previous = check?.review?.status === "failed" && check.review.source === "plan" && check.review.audit.reviewers[0];
    const retry = previous && connect.planOfFamily(previous.provider) === plan && previous.model.model;
    const picked = check?.pick?.id === plan && check.pick.model;
    const selected = picked || (models.some(item => item.id === retry) && retry);
    for (const item of models) item.rejected = `plan:${plan}:${item.id}` === check?.problem?.rejected;
    const model = models.find(item => !item.rejected && (selected ? item.id === selected : item.chosen));
    const names = { provider: provider.name, model: model?.label || provider.name };
    const left = connect.leftOf(device, plan);
    // Whose limit it uses, before anything else. ChatGPT tells only with an
    // answer how much is left: by now that number may be wrong.
    const pays = [t("Your {provider} plan", names), plan !== "chatgpt" && left?.words].filter(Boolean).join(", ");
    const base = { id, plan, family: provider.family, name: provider.name, models, model, why, left, depths: depthsOf(device), depth: depthOf(device) };
    const say = (state, words, short, hint, title = words) => ({ ...base, state, words, short, hint, title });
    if (why?.kind === "limited") {
      const at = connect.resetOf(device.providers[plan]), time = at && connect.until(at);
      base.at = at;
      // Beside the model the day is enough; its hour stands in the menu.
      const day = time && time.split(",")[0];
      return at ? say("limited", t("{provider} checks from {time}", { ...names, time: day }), t("Checks from {time}", { time: day }), t("Used up until {time}", { time }), t("{provider} checks from {time}", { ...names, time }))
        : say("limited", t("{provider} is used up for now", names), t("{provider} used up", names), t("Used up for now"));
    }
    if (!models.length || why) {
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

  // Keep the choices with the request even if another chat is opened meanwhile.
  function reviewers() {
    if (byDefault()) return {};
    return { comparison_models: Object.fromEntries((App.modelPrefs || []).filter(pref => document.getElementById(pref.checkId)?.checked)
      .map(pref => [pref.provider, document.getElementById(pref.selectId)?.value]).filter(([, model]) => model)) };
  }

  function familiesOf(plan, { comparison_models: models }) {
    return models ? Object.keys(models).filter(id => id !== connect.PROVIDERS[plan].family && models[id]) : connect.reviewers(plan);
  }

  function consensFamilies(preset, plan = connect.composer().plan) {
    return familiesOf(plan, preset ? byDefault(preset) ? {} : { comparison_models: preset.models || {} } : reviewers());
  }

  // consens' own reviewers: the same choice as for consens' own models.
  function ofConsens(shut, plan, check, lineup = reviewers()) {
    const known = connect.reviewStatus(plan);
    const status = check?.problem?.block || (known === "disabled" || !lineup.comparison_models ? known : "");
    if (!shut && status && status !== "ready") {
      shut = { kind: status, words: status === "disabled" ? t("Checking by consens is off.")
        : status === "busy" ? t("The reviewers are busy. Try again later.") : t("No reviewer is available right now. Try again later.") };
    }
    const base = { id: "consens", plan: "", family: "consens", name: "consens", names: { provider: "consens" }, models: [], model: null, why: shut, left: null };
    if (shut) {
      return { ...base, state: "away",
        words: t("{provider} isn’t checking", base.names), short: t("Without {provider}", base.names), hint: shut.words, title: shut.words };
    }
    const families = familiesOf(plan, lineup), count = families.length;
    const out = App.tokenBudget?.view?.()?.state === "out" || check?.emptyUntil > Date.now();
    const names = count === 1 ? t("1 AI") : t("{count} AIs", { count });
    const selected = { ...base, lineup, families, model: { label: names } };
    if (out) {
      const { clock: time } = App.tokenBudget.resetInfo(), hint = t("Daily allowance used up until {time}", { time });
      return { ...selected, state: "limited", words: t("consens checks from {time}", { time }), short: t("Checks from {time}", { time }),
        hint, title: hint };
    }
    if ((!count && lineup.comparison_models) || (check?.problem?.rejected && check.problem.rejected === JSON.stringify(lineup))) {
      const words = t("Choose a new reviewer");
      return { ...base, state: "gone",
        words, short: t("Reviewer"), hint: t("Your daily allowance"), title: t("No reviewer chosen") };
    }
    const words = !count ? t("AIs from other providers") : count === 1 ? t("1 AI checks the answer") : t("{count} AIs check the answer", { count });
    return { ...selected, state: "on", words, short: count === 1 ? t("1 AI checks") : t("{count} AIs check", { count }), hint: t("Your daily allowance"), title: words };
  }

  function writer() {
    const now = connect?.composer?.();
    if (!now?.device || now.plan === "auto" || connect.status() !== "ready") return null;
    const device = connect.devices().find(item => item.id === now.device);
    return device ? { plan: now.plan, device, name: connect.PROVIDERS[now.plan].name } : null;
  }

  const possible = plan => SOURCES.filter(id => id !== "other" || connect.allowed().some(other => other !== plan));
  // A manual check names its answer. Only automatic checks depend on the
  // account switch. Older programs cannot check their own answer either way.
  function reviewer(id, { plan, device }, { check, choice, lineup } = {}) {
    const shut = !check || (id === plan && !device.check) ? closed(id, device, plan) : null;
    if (id === "consens") return ofConsens(shut, plan, check, lineup);
    const target = check ? id : id === "other" ? connect.otherPlan(plan) : plan;
    return ofPlan(id, device, target, shut, choice, check);
  }

  function byHand(check, lineup = check.pick?.lineup) {
    const plan = check.writer, device = connect.devices().find(item => item.id === check.device);
    if (connect.status() !== "ready" || !device?.online || device.updateRequired || !connect.allowed().includes(plan)
      || connect.isDamaged?.(check.home)) return [];
    // Keep the actual plan in the menu even when the account’s “other” changes.
    // Connect checks the writer’s sign-in as well as the reviewer’s. The
    // writer need not have anything left in its own allowance (api.mjs review).
    const author = connect.blocked(device, plan);
    const ids = author && author.kind !== "limited" ? ["consens"] : [...connect.allowed().filter(id => id !== plan), plan, "consens"];
    return ids.map(id => reviewer(id, { plan, device }, { check, lineup }))
      .filter(item => item.state !== "away" || (item.plan ? connect.side(item.plan).parts.length : check.requested || item.why.kind !== "disabled"));
  }

  function sources(from = writer(), chosen = active()) {
    if (!from) return null;
    const all = possible(from.plan).map(id => reviewer(id, from))
      .filter(item => item.id === chosen || !["shut", "update", "disabled"].includes(item.why?.kind));
    return all.length ? all : null;
  }

  // What stands beside the model and in the menu's row.
  function view() {
    const from = writer(), all = sources();
    if (!all) return null;
    const chosen = all.find(item => item.id === active());
    const on = Boolean(chosen);
    const { otherPlan } = connect;
    // `turns`: the two check each other. With a third plan the first one it finds checks for it, and not the other way round.
    const base = { on, writer: from.name, known: known().length > 0, all, turns: chosen?.id === "other" && otherPlan(otherPlan(from.plan)) === from.plan };
    if (!on) {
      const waiting = wanted() && waits(), words = waiting || t("Reviewers off");
      // `apart`: what the switch does not reach.
      const apart = base.known && !waiting && t("Scheduled tasks keep their own reviewer.");
      return { ...base, id: "", state: "off", waiting, apart, words, short: words, title: words, value: t(waiting ? "Not confirmed" : "Off") };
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
    change({ ...(id === "consens" && { plan_check_confirmed: true }), [KNOWN]: [id, ...known().filter(item => item !== id)].join(","), [SETTING]: id });
  }

  function pickModel(plan, id) {
    change({ [modelSetting(plan)]: id });
    App.planReview?.refresh();
  }

  const pickDepth = id => change({ [DEPTH]: id });

  function turn(on) {
    if (!on) change({ [SETTING]: "off" });
    else if (known()[0]) start(known()[0]);
  }

  // Whether what was found reaches the plan that answers, while it works and
  // once afterwards: the person wants it, and its program can (connect/mend.mjs).
  const refines = (plan = writer()?.plan) => get("findings_to_agent") !== false && !connect.PROVIDERS[plan]?.lacks?.refining;

  // What a message to one of the plans carries (POST /agent `check`), or null.
  function wish(plan, id, source = active(), chat, { scheduled = false } = {}) {
    // Resume from the task list leaves the current composer on another chat.
    const choice = chat && App.userSettings?.chatReviewers?.forChat(chat, true);
    if (choice) source = choice[SETTING];
    const device = connect.devices().find(item => item.id === id);
    if (!source || !device?.check || (choice && source === "consens" && !App.planReview.confirmed())) return null;
    const selected = reviewer(source, { plan, device }, { choice });
    // A scheduled task stores who was chosen. Connect decides again on each run.
    if (scheduled ? source !== "consens" && !selected.model : selected.state !== "on") return null;
    const words = get("reviewer_instructions");
    const more = { ...(refines(plan) ? { findings_to_agent: true } : {}), ...(words ? { reviewer_instructions: words } : {}) };
    if (source === "consens") return { source, ...more };
    const model = `plan:${selected.plan}:${selected.model.id}`;
    const depth = depthOf(device, choice);
    return { source, model_id: model, ...(depth === "answer" ? {} : { depth }), ...more };
  }

  // What goes along when one of several answers is taken: who wrote it says
  // whose wish holds, and only the computer knows that for sure.
  function wishes(id) {
    const all = Object.keys(connect.PROVIDERS).map(plan => [plan, wish(plan, id)]).filter(([, found]) => found);
    return all.length ? Object.fromEntries(all) : undefined;
  }

  function modelOf(device, plan, choice) {
    const model = modelsOf(device, plan, choice).find(item => item.chosen);
    return model ? `plan:${plan}:${model.id}` : "";
  }

  const redraw = () => App.renderComposerMode?.();
  connect?.subscribe?.(redraw);
  for (const name of [SETTING, KNOWN]) App.userSettings?.onChange?.(name, redraw);

  App.planChecker = { view, consensFamilies, reviewers, reviewer, source: active, sources, byHand, start, turn, refines, pickModel, pickDepth, wish, wishes, modelOf, wanted, waits, agreed: id => known().includes(id) };
})();
