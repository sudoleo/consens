// Single-model execution, using the shared composer, run registry and history.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const registry = App.runRegistry;
  const selectedIdentity = () => registry.getSelectedConversationIdentity();
  const byId = id => document.getElementById(id);
  const createElement = tag => document.createElement(tag);
  const mainAnswerBody = () => byId("agentAnswerBody");
  const questionField = () => byId("questionInput");
  // What of the message being written came from the microphone (dictated-text.js).
  const spokenNow = () => [...App.dictated.pieces(questionField()), ...(App.quote?.spoken?.() || [])];
  // What a message keeps beside its words on every way it takes. `answers`: the open questions it
  // answers (open-questions.js). Other words answer none by themselves.
  const heard = item => ({ ...(item?.spoken?.length ? { spoken: item.spoken } : {}), ...(item?.answers?.length ? { answers: item.answers } : {}) });
  let catalog = null;
  let catalogOwner = "";
  let catalogStatus = "idle";
  // The model list usually arrives within a moment. Its "Loading…" notice
  // only shows when the wait is noticeable: flashing it on every reload
  // pushed the centred composer up and back down.
  const LOADING_NOTICE_DELAY_MS = 1200;
  let loadingNoticeSince = 0, loadingNoticeTimer = null;
  let loadGeneration = 0;
  let catalogUser = null, catalogAuthGeneration, budgetRefresh = null, budgetTimer = null;
  // Shell/run split: the composer shell renders only when one of its inputs
  // changes, never for a streamed text chunk.
  let shellSignature = '';
  // projectFrame() runs once per run on screen; viewEpoch changes whenever
  // the view leaves that run, so returning to it frames it again.
  let frameKey = '', viewEpoch = 0, framedRunId = null;
  // The run whose projection only carries new words of its answer (follow's
  // flush): its activity is not drawn again.
  let paintOnly = null;
  // The local demo (demo.js) plays a scripted Agent turn on the real answer
  // surface, also for guests without Agent access. While it is on screen the
  // panel stays visible; the first real run or a new chat ends it.
  let demoView = false;
  const selections = new Map();
  const cssId = value => (window.CSS?.escape ? CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&'));
  const effortCopy = {
    default: ["Auto", "Use the model’s default reasoning"],
    none: ["Off", "Answer without extended reasoning"],
    minimal: ["Minimal", "Keep reasoning to a minimum"],
    low: ["Low", "Spend less time reasoning"],
    medium: ["Medium", "Balance depth and response time"],
    high: ["High", "Spend more time on complex questions"],
    xhigh: ["Extra high", "Explore the question in greater depth"],
    max: ["Max", "Use the highest supported reasoning effort"],
    persistent: ["Persistent", "Works on by itself until the goal is reached, for hours if need be. Uses up your limits much sooner."],
  };
  const LASTING = "persistent";
  // Auto with the level it runs at, whole for translation (docs/i18n.md).
  const autoCopy = {
    none: "Auto · Off", minimal: "Auto · Minimal", low: "Auto · Low", medium: "Auto · Medium",
    high: "Auto · High", xhigh: "Auto · Extra high", max: "Auto · Max",
  };

  function selectionKey() {
    const context = registry.visible();
    const basis = selectedIdentity();
    return `${catalogOwner}:${context?.metadata.chatId || context?.basis?.chatId || basis?.chatId || (context ? `run:${context.runId}` : "draft")}`;
  }
  // Where the next message's settings come from: this session's pick for
  // the chat (also one made while a response runs: it is for the next
  // message, the running one keeps its own), the running turn, the settings
  // an opened chat was saved with (`chosen` where something ran there by
  // itself since, connect/spoken.mjs), the account's own pick (account setting
  // "agent_model") or the catalog default.
  function preferredSource() {
    const context = registry.visible();
    if (suggestedHere()) return { value: suggested, source: "session" };
    const session = selections.get(selectionKey());
    if (session) return { value: session, source: "session" };
    const saved = context?.consensus.completedTurn?.agent_settings || context?.metadata.agentSettings
      || registry.getSelectedConversationBasis({ includeHistory: false })?.currentTurn?.agent_settings;
    if (context && registry.isExecuting(context.runId)) return { value: context.config.agentSettings || saved, source: "run" };
    if (saved?.balance?.asked === "plan:auto" && !saved.chosen) {
      return { value: { model_id: "plan:auto", device_id: saved.device_id, reasoning_effort: "default" }, source: "chat" };
    }
    if (saved) return { value: saved.chosen || saved, source: "chat" };
    const preferred = App.userSettings.get("agent_model");
    if (preferred) return { value: preferred, source: "account" };
    return { value: { model_id: catalog?.default_model_id, reasoning_effort: "default" }, source: "default" };
  }
  function preferredSelection() {
    return preferredSource().value;
  }
  // The plan's model for the new chat behind a project's page (project-page.js), which nobody picked: it goes with
  // that chat, is kept nowhere, and any pick beats it.
  let suggested = null;
  const suggestedHere = () => Boolean(suggested) && !registry.visible() && !selectedIdentity();
  function suggest(model) {
    if (!model && !suggested) return;
    suggested = model ? { model_id: model.model_id, device_id: model.device_id, reasoning_effort: "default" } : null;
    render();
  }
  // --- The user's own plans (connect.js, docs/connect.md) ---
  // Such a chat lives on the user's computer, every other one at consens; a
  // chat stays where it began. "" at consens, the computer's id, null where
  // no chat is open yet.
  const planComputer = chatId => App.connect?.chat?.(chatId)?.device || "";
  const isPlanId = id => String(id || "").startsWith("plan:");
  // Which file of a message just sent is on its way (agent-workspace.js upload):
  // its bytes lie in the run until the last one is stored.
  const uploadOf = ({ attachments: files, metadata }) => (files?.length ? { at: Math.min((metadata.uploaded || 0) + 1, files.length), of: files.length,
    pictures: files.every(file => String(file.mime).startsWith("image/")) } : null);
  const planRun = context => context?.config?.planDevice || planComputer(context?.metadata?.chatId);
  // The accounts a message is for (connect.js): where its chat works, or is on its way to (moving).
  const signIn = (device, shown) => App.connect?.signIn?.(moving()?.to ?? device, shown);
  function homeSide() {
    const context = registry.visible();
    if (context) {
      // Its message goes over to the other side, which has not taken it yet.
      if (context.config.away && !context.metadata.chatId) return planComputer(context.basis?.chatId);
      // A first message that never went out has no chat yet.
      const begun = context.metadata.chatId || context.basis?.chatId || registry.isExecuting(context.runId);
      return begun ? planRun(context) || planComputer(context.basis?.chatId) : null;
    }
    const basis = selectedIdentity();
    return basis ? planComputer(basis.chatId) : null;
  }
  // A model of the other side was picked in this chat: from the next Send on
  // the conversation goes on there (chat-handoff.js), and until then the
  // message has no chat yet. `back`: the chat there it was carried from. Null
  // where the chat stays: the other side cannot take it, or must not.
  const goes = to => {
    const context = registry.visible(), basis = selectedIdentity();
    const chatId = basis?.chatId || context?.metadata.chatId || context?.basis?.chatId;
    return Boolean(chatId) && chatFamily() === "agent" && !basis?.continuationUnavailable && basis?.said !== false
      && !App.googleGate?.chatHolds?.(chatId) && !basis?.googleData && Boolean(App.connect?.carries(to));
  };
  function moving() {
    const from = homeSide(), pick = from === null ? null : selections.get(selectionKey());
    const to = !isPlanId(pick?.model_id) ? "" : pick.device_id;
    if (!pick || to === undefined || to === from || !goes(to)) return null;
    const basis = selectedIdentity();
    return { from, to, back: basis?.origin && !basis.temporary && planComputer(basis.origin) === to ? basis.origin : "" };
  }
  const chatSide = () => (moving() ? null : homeSide());
  function movingNotice() {
    const away = moving();
    return away && App.handoffGate.notice(away, selection().model_id);
  }
  const route = () => [moving(), selection().model_id];

  // The plan model a setting names, as the picker knows it; null for a
  // consens model, and in a chat that belongs to the other side.
  function planPick(value) {
    if (!App.connect) return null;
    const side = chatSide();
    if (side === "") return null;
    const named = App.connect.entry(side ? { ...value, device_id: side } : value);
    if (named?.model_id === "plan:auto" && named.reason === "off") {
      // A stale preference cannot send a conversation to another computer.
      const id = named.device_id;
      const fallback = id && (App.connect.firstReady(undefined, id) || App.connect.firstKnown(id));
      if (fallback) return fallback;
    }
    return named || (side ? App.connect.firstReady(undefined, side) || App.connect.firstKnown(side) : null);
  }
  // What the picker's own value (or a setting's model id) stands for.
  function modelOf(id) {
    return (isPlanId(id) ? App.connect?.entry?.(id) : catalog?.models.find(item => item.id === canonicalId(id))) || null;
  }
  // A migrated ID (grok-4.3-no-reasoning) names its successor, as on the server.
  function canonicalId(id) {
    return (id && catalog?.aliases?.[id]) || id;
  }
  // Premium models stay Pro in Agent as in every other mode. They stay in the
  // list with their badge; the server refuses them for other tiers as well.
  function locked(model) {
    return Boolean(model?.premium) && window.App?.state?.get?.("isUserPro") !== true;
  }
  function selectable(model) {
    return Boolean(model) && model.available !== false && !locked(model);
  }
  // High, Extra high and Max are Pro (the server refuses them as well).
  const PRO_EFFORTS = new Set(["high", "xhigh", "max"]);
  function effortLocked(value) {
    return PRO_EFFORTS.has(value) && window.App?.state?.get?.("isUserPro") !== true;
  }
  // Auto lets the model reason at its own default, "high" for Sonnet 5.5,
  // a Pro level. Without Pro the server runs Auto as Medium where the model
  // offers it (free_default_effort), so the picker shows Medium instead.
  function autoEffort(model) {
    return window.App?.state?.get?.("isUserPro") !== true && model?.free_default_effort ? model.free_default_effort : null;
  }
  // The level Auto runs at for this account, as the server resolves the
  // request (agent_client.auto_efforts); null where the model's default is
  // not known: the picker then says only "Auto".
  function autoLevel(model) {
    const levels = model?.auto_effort;
    const level = levels?.[window.App?.state?.get?.("isUserPro") === true ? "pro" : "free"];
    return autoCopy[level] ? level : null;
  }
  function visibleEfforts(model) {
    const efforts = model?.reasoning_efforts || ["default"];
    return autoEffort(model) ? efforts.filter(value => value !== "default") : efforts;
  }
  function effortFor(model, value) {
    // A plan's levels are the plan's own: consens tiers lock none of them.
    if (model?.plan) return visibleEfforts(model).includes(value) ? value : "default";
    return visibleEfforts(model).includes(value) && !effortLocked(value) ? value : autoEffort(model) || "default";
  }
  function selection() {
    const preferred = preferredSelection() || {};
    // Never swapped for another model here, also when it cannot answer now:
    // the pick stands with its reason (sendBlocker).
    const plan = planPick(preferred);
    if (plan) {
      return { model_id: plan.model_id, device_id: plan.device_id || preferred.device_id || "",
        reasoning_effort: plan.reasoning_available ? effortFor(plan, preferred.reasoning_effort) : preferred.reasoning_effort || "default" };
    }
    const available = catalog?.models.filter(selectable);
    const wanted = canonicalId(preferred.model_id);
    const model = available?.find(item => item.id === wanted)
      || available?.find(item => item.id === catalog.default_model_id) || available?.[0];
    return model ? { model_id: model.id, reasoning_effort: effortFor(model, preferred.reasoning_effort) } : preferred;
  }
  // options.derived: a repair the app makes itself, not a choice (see
  // App.userSettings.set); it never wins over the account's own pick.
  function rememberSelection(value, options) {
    if (!options?.derived) suggested = null;
    const context = registry.visible(), before = moving()?.to;
    selections.set(selectionKey(), value);
    if (moving()?.to !== before) {
      // What waits goes to the side picked now, under the accounts this click saw there.
      for (const item of queueOf(context)) item.sign_in = signIn(planRun(context));
      persistQueue(context);
    }
    // Persistent is for the task at hand: a new chat never begins with it unasked.
    const kept = value.reasoning_effort === LASTING ? { ...value, reasoning_effort: "default" } : value;
    App.userSettings.set("agent_model", { model_id: kept.model_id, reasoning_effort: kept.reasoning_effort }, options);
    // Which computer it runs on is this browser's knowledge, not the account's.
    App.connect?.remember?.(kept);
  }
  // The preferred model or level cannot run: selection() falls back for every
  // render and send. Only a lasting cause is written back: a migrated ID or a
  // model that left the list, and to the account's pick only when it came
  // from there. A model that is listed but unavailable for now, Pro models or
  // levels while the tier is still loading are never saved over, so the
  // user's own pick returns by itself. Opening an old chat never changes the
  // pick for new chats.
  const repairNotices = new Set();
  function repairSelection(previous, source, current) {
    if (!previous.model_id) return;
    if (previous.model_id === "plan:auto" && current.model_id !== previous.model_id && isPlanId(current.model_id)) {
      // Switching this computer off says nothing about the others on the account.
      selections.set(selectionKey(), current);
      App.toast?.({ message: App.t("Automatic isn’t available. Your next message will use {model}.", { model: modelLabel(current.model_id) }) });
      return;
    }
    // A plan's pick is nothing to repair, and one that rests while a consens
    // chat is open stays the pick for new chats.
    if (isPlanId(previous.model_id) && App.connect?.owns?.(previous.model_id)) return;
    if (isPlanId(current.model_id)) return;
    const wanted = canonicalId(previous.model_id);
    const listed = catalog.models.find(item => item.id === wanted);
    if ((wanted !== previous.model_id && wanted === current.model_id) || !listed) {
      // A level the new model offers stays, even one the tier may not have
      // confirmed yet; selection() still applies the tier per message.
      const offered = catalog.models.find(item => item.id === current.model_id)?.reasoning_efforts || ["default"];
      const repaired = { model_id: current.model_id,
        reasoning_effort: offered.includes(previous.reasoning_effort) ? previous.reasoning_effort : current.reasoning_effort };
      if (source === "account" && !isPlanId(previous.model_id)) rememberSelection(repaired, { derived: true });
      else if (source !== "run") selections.set(selectionKey(), repaired);
    }
    if (wanted === current.model_id || (listed && locked(listed))) return;
    const notice = `${selectionKey()}:${previous.model_id}`;
    if (repairNotices.has(notice)) return;
    repairNotices.add(notice);
    const label = catalog.models.find(item => item.id === current.model_id)?.label;
    App.showPopup?.(listed
      ? `${listed.label} is unavailable right now. Using ${label} for your next message.`
      : `Previous model unavailable. Selected ${label} for your next message.`);
  }
  // The list firebase.js asked for beside the status check, once, and only
  // for this very sign-in; a promise of null where it failed.
  function takeEarlyModels(user) {
    const early = App.earlyAgentModels;
    App.earlyAgentModels = null;
    return early && early.user === user && early.generation === App.authState?.generation ? early.answer : null;
  }
  async function loadModels() {
    if (!canUse() || catalogStatus !== "idle") return;
    const uid = catalogOwner;
    const user = window.auth.currentUser;
    const generation = ++loadGeneration;
    const early = takeEarlyModels(user);
    catalogStatus = "loading";
    try {
      const { response, data } = await App.withRequestDeadline(async signal => {
        const answered = early && await early;
        if (answered) return answered;
        const token = await user.getIdToken();
        if (user !== window.auth?.currentUser || generation !== loadGeneration || signal.aborted) throw new Error('Account changed');
        const response = await fetch("/agent/models", { headers: { Authorization: `Bearer ${token}` }, signal });
        return { response, data: await response.json() };
      });
      if (user !== window.auth?.currentUser || generation !== loadGeneration || !canUse()) return;
      if (!response.ok || !Array.isArray(data.models) || !data.models.length) throw new Error("Model list unavailable");
      catalog = data;
      catalogStatus = "ready";
      receiveBudget(data.token_budget, uid);
    } catch (_) {
      if (uid === catalogOwner && generation === loadGeneration) catalogStatus = "failed";
    } finally {
      if (uid === catalogOwner && generation === loadGeneration) render();
    }
  }
  // Agent and the pipeline share one daily token account. Validation,
  // ordering of concurrent snapshots and the account owner fence live in
  // App.tokenBudget (token-budget.js); Agent only feeds it.
  // When the allowance was last confirmed (a fetch or a run's own report).
  let budgetSeenAt = 0;
  function receiveBudget(budget, uid) {
    if (!budget || !canUse() || uid !== window.auth?.currentUser?.uid) return;
    budgetSeenAt = Date.now();
    App.tokenBudget?.apply?.(budget, { uid });
  }
  async function refreshBudget(uid) {
    const generation = loadGeneration;
    if (budgetRefresh?.generation === generation) return;
    const pending = budgetRefresh = {generation};
    try {
      const user = window.auth?.currentUser;
      if (!user || uid !== user.uid || !canUse()) return;
      const data = await App.withRequestDeadline(async signal => {
        const token = await user.getIdToken();
        if (user !== window.auth?.currentUser || generation !== loadGeneration || signal.aborted) throw new Error('Account changed');
        const response = await fetch('/agent/budget', { headers: { Authorization: `Bearer ${token}` }, signal });
        if (!response.ok) throw new Error('Allowance unavailable');
        return response.json();
      });
      if (user === window.auth?.currentUser && generation === loadGeneration) receiveBudget(data.token_budget, uid);
    } catch (_) {
      // A stale figure may be asked for again on the next focus.
      budgetSeenAt = 0;
      if (generation === loadGeneration && catalog) App.tokenBudget?.markStale?.();
    } finally { if (budgetRefresh === pending) budgetRefresh = null; }
  }
  // look: Agent's chip is on screen, also while access is still loading for
  // a session expected to land in Agent (expectingAgent below).
  function renderControls(look) {
    const uid = canUse() ? window.auth.currentUser.uid : "";
    if (uid !== catalogOwner || catalogUser !== window.auth?.currentUser || catalogAuthGeneration !== App.authState?.generation) {
      catalogOwner = uid;
      catalogUser = window.auth?.currentUser;
      catalogAuthGeneration = App.authState?.generation;
      catalog = null;
      catalogStatus = "idle";
      loadGeneration++;
      selections.clear();
      repairNotices.clear();
    }
    App.userSettings.chatReviewers?.show(look ? uid : "", registry.visible(), selectedIdentity());
    const host = byId("agentModelControls");
    const select = byId("agentModelDropdown");
    const effort = byId("agentReasoningEffort");
    if (host) host.hidden = !look;
    App.sidebarQuota?.sync();
    if (!look || !select || !effort) {
      // Outside Agent the comparison chip is the Consensus/Compare chip again.
      App.linkModelPicker?.(select, null);
      if (select) App.collapseExpandedModelPicker?.(select);
      if (effort) App.collapseExpandedModelPicker?.(effort);
      return;
    }
    if (canUse() && catalogStatus === "idle") loadModels();
    const ready = catalogStatus === "ready" && canUse();
    const running = registry.isExecuting(registry.visible()?.runId);
    const current = selection();
    const { value: previous = {}, source } = preferredSource();
    if (ready && !running && previous && (previous.model_id !== current.model_id || previous.reasoning_effort !== current.reasoning_effort)) {
      // Historical settings stay frozen; only the next message changes.
      repairSelection(previous, source, current);
    }
    // While the list loads, the chip keeps the name it had when the page was
    // left, else the default model's (app-bootstrap.js App.firstFrame): a
    // "Loading models…" in between was one of five faces of the composer in
    // its first second.
    const waiting = App.firstFrame?.agentModel?.() || "Loading models…";
    // The user's own plans first, among them the one picked even when its
    // computer or model is gone: it stays selected, with its reason.
    const planned = isPlanId(current.model_id) ? App.connect?.entry?.(current) : null;
    const plans = ready ? (App.connect?.groups?.() || []).flatMap(group => group.models) : [];
    if (ready && planned && !plans.some(model => model.id === planned.id)) plans.unshift(planned);
    const options = ready ? [...plans, ...catalog.models]
      : [{ id: "", label: catalogStatus === "failed" ? "Models unavailable" : waiting }];
    const signature = JSON.stringify([options.map(({ device, ...model }) => model), options.map(locked)]);
    if (select.dataset.options !== signature) {
      const groups = new Map();
      const grouped = options.some(model => model.provider);
      const nodes = options.map(model => {
        const option = createElement("option");
        option.value = model.id;
        option.textContent = model.label;
        option.dataset.modelLabel = model.label;
        option.disabled = model.available === false || locked(model);
        if (model.premium) option.dataset.modelBadge = "Pro";
        // The default chat model is free for every tier (agent_model_options).
        else if (model.early_access) option.dataset.modelBadge = "Early access";
        if (model.unavailable_reason) option.dataset.description = model.unavailable_reason;
        if (grouped) {
          const key = model.provider || 'other';
          if (!groups.has(key)) {
            const group = createElement('optgroup');
            group.label = model.provider_label || 'Other models';
            group.dataset.modelGroup = key;
            if (model.plan) group.dataset.modelPlan = model.plan;
            groups.set(key, group);
          }
          groups.get(key).append(option);
        }
        return option;
      });
      const order = (App.modelPrefs || []).map(pref => pref.provider);
      const rank = key => isPlanId(key) ? -1 : order.includes(key) ? order.indexOf(key) : order.length;
      select.replaceChildren(...(grouped ? [...groups.values()].sort((a, b) =>
        rank(a.dataset.modelGroup) - rank(b.dataset.modelGroup) || a.label.localeCompare(b.label)) : nodes));
      select.dataset.options = signature;
    }
    select.value = ready ? planned?.id || current.model_id || catalog.default_model_id : "";
    // Which side starts a new chat when something of it is picked in this one,
    // because the conversation cannot go along
    // (model-picker.js says so beside the group).
    const side = chatSide();
    select.dataset.elsewhere = side === null || (side ? goes("") : App.connect?.devices().some(device => goes(device.id))) ? "" : side ? "consens" : "plans";
    // Open also while a response runs: the pick is for the next message (the
    // running one keeps its settings), as the comparison models always were.
    select.disabled = !ready || !(plans.length || catalog.models.some(selectable));
    select.dataset.running = String(running);
    // Whether the chip's words come from the model list (app-bootstrap.js
    // remembers only those for the next first frame; agent-mode.js does not
    // dim Reasoning while they load).
    select.dataset.catalog = ready ? "ready" : catalogStatus;
    const model = planned || catalog?.models.find(item => item.id === select.value);
    const efforts = visibleEfforts(model);
    const waitingEffort = ready ? "" : App.firstFrame?.agentEffort?.() || "";
    const level = autoLevel(model);
    const effortSignature = JSON.stringify([model?.id, efforts, efforts.map(effortLocked), waitingEffort, level]);
    if (effort.dataset.options !== effortSignature) {
      effort.replaceChildren(...efforts.map(value => {
        const option = createElement("option");
        option.value = value;
        const [copyLabel, description] = effortCopy[value] || [value, "Reasoning effort"];
        const label = waitingEffort || (value === "default" && level ? autoCopy[level] : copyLabel);
        option.textContent = label;
        // In the menu the level stands quietly after "Auto" (model-picker.js).
        option.dataset.modelLabel = waitingEffort || copyLabel;
        if (value === "default" && level && !waitingEffort) option.dataset.modelDetail = effortCopy[level][0];
        option.dataset.description = description;
        option.disabled = !model?.plan && effortLocked(value);
        if (option.disabled) option.dataset.modelBadge = "Pro";
        return option;
      }));
      effort.dataset.options = effortSignature;
    }
    effort.value = model ? effortFor(model, current.reasoning_effort) : "default";
    effort.disabled = !ready || efforts.length < 2 || (model?.plan && !model.available);
    effort.dataset.available = String(ready && model?.reasoning_available);
    effort.parentElement.hidden = true;
    byId("agentModelsRetry")?.toggleAttribute("hidden", catalogStatus !== "failed");
    // The way out stands in the field's row: a phone's start resting as the
    // pill opens for it (composer-collapse.js).
    if (catalogStatus === "failed" && document.body.classList.contains("is-hero")
      && document.body.classList.contains("composer-collapsed")) App.composer?.expand?.();
    App.initCustomModelPicker?.(select, { grouped: true, secondarySelect: effort, secondaryLabel: 'Reasoning' });
    // One chip, one menu: the chat model above, its reviewers below (the
    // models that also answer compare_models; model-picker.js, linked
    // pickers). The comparison chip of Compare steps back while linked.
    const comparison = byId("consensusModelDropdown");
    App.linkModelPicker?.(select, comparison, { ownLabel: "Agent", companionLabel: "Reviewers", ariaLabel: "Agent and reviewers" });
    // A locked chat model (its list still loading) closes only its own
    // levels; the comparison models stay open to change for the next message.
    if (select.disabled) App.collapseExpandedModelPicker?.(select, { ownLevelsOnly: true });
    if (effort.disabled || effort.parentElement.hidden) App.collapseExpandedModelPicker?.(effort);
    window.syncCustomModelPickers?.();
    App.connectAccess?.chip();
  }
  // The Agent's settings card (agent-settings.js): the pick for the next
  // message, in this chat and as the account's choice, as if made in the picker.
  // False when the picker would not take it as given (a Pro model or level
  // this page does not unlock): the card then says it could not apply it.
  function applyPick(value) {
    const model = catalog?.models.find(item => item.id === canonicalId(value?.model_id));
    if (!selectable(model) || !canUse()) return false;
    const effort = effortFor(model, value.reasoning_effort || "default");
    if (effort !== (value.reasoning_effort || "default")) return false;
    rememberSelection({ model_id: model.id, reasoning_effort: effort });
    forgetNewChatPick();
    render();
    return true;
  }
  // A pick made earlier on the new-chat screen would otherwise beat the
  // newer pick, which is the account's, in the next new chat.
  function forgetNewChatPick() {
    selections.delete(`${catalogOwner}:draft`);
  }
  // A level's words for a model, Auto with the level it runs at there.
  function effortLabel(id, effort) {
    const value = effort || "default";
    const level = value === "default" ? autoLevel(catalog?.models.find(item => item.id === canonicalId(id))) : null;
    return level ? autoCopy[level] : effortCopy[value]?.[0] || value;
  }
  function modelLabel(id) {
    return modelOf(id)?.label || null;
  }
  function changeSelection() {
    const select = byId("agentModelDropdown");
    const effort = byId("agentReasoningEffort");
    const model = modelOf(select?.value);
    if (!selectable(model) || !canUse()) return;
    const value = { model_id: model.model_id || model.id, reasoning_effort: effortFor(model, effort.value),
      ...(model.plan ? { device_id: model.device_id } : {}) };
    take(value);
  }
  // What answers once the picker turns to `side`, a plan or "consens": its
  // model used last in this browser, else its default. Null while none can.
  function pickOn(side) {
    const last = App.connect.lastPick(side);
    // The computer this conversation is on, goes to or came from.
    const here = moving()?.to || homeSide() || planComputer(selectedIdentity()?.origin);
    const known = last && (side === "consens" ? modelOf(last.model_id) : App.connect.entry({ ...last, device_id: here }));
    if (selectable(known)) return known;
    if (side !== "consens") return App.connect.firstReady([side], here) || App.connect.firstReady([side]);
    return catalog?.models.find(item => selectable(item) && item.id === catalog.default_model_id) || catalog?.models.find(selectable) || null;
  }
  function turnTo(side) {
    const model = pickOn(side);
    if (!model || !canUse()) return;
    const last = App.connect.lastPick(side);
    const same = last?.model_id === (model.model_id || model.id);
    take({ model_id: model.model_id || model.id, reasoning_effort: effortFor(model, same ? last.reasoning_effort : "default"),
      ...(model.plan ? { device_id: model.device_id } : {}) });
  }
  // What the user chose last, newest first: the menu of the iPhone app offers
  // these before the whole list (model-picker.js shortlist).
  const RECENT_KEY = "consensio.recentModels.v1", RECENT_MAX = 8;
  function recentModels() {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || "null");
      if (saved?.uid === (window.auth?.currentUser?.uid || "") && Array.isArray(saved.ids)) return saved.ids.filter(id => typeof id === "string");
    } catch (_) { /* no storage, or not ours */ }
    return [];
  }
  function noteRecent(id) {
    const ids = [id, ...recentModels().filter(other => other !== id)].slice(0, RECENT_MAX);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify({ uid: window.auth?.currentUser?.uid || "", ids })); } catch (_) { /* no storage */ }
  }
  function take(value) {
    noteRecent(value.model_id);
    if (!goElsewhere(value)) return;
    rememberSelection(value);
    if (chatFamily()) forgetNewChatPick();
    render();
  }
  // Whether the pick is this chat's: its own side, or the conversation goes
  // along (moving). Else a new chat begins with it.
  function goElsewhere(value, words) {
    const side = homeSide(), to = value.device_id || "";
    if (side === null ? !words : side === to || goes(to)) return true;
    startElsewhere(value, words);
    return false;
  }
  // What of the chat's newest message was dictated, for a draft of it.
  function spokenLast(words) {
    const context = registry.visible();
    if (context) return context.question === words ? context.metadata.spoken : undefined;
    const { question, currentTurn } = registry.getSelectedConversationBasis() || {};
    return question === words ? spokenOf({ dictated: currentTurn?.agent_settings?.dictated, question }).spoken : undefined;
  }
  function draftOf(words) {
    const spoken = spokenLast(words);
    return { ...(App.quote?.draft?.(words, spoken) || { text: words }), ...heard({ spoken }) };
  }
  // A card hands its question over: it stands in the field again, and what
  // was said before goes along with it.
  function askElsewhere(value, words) {
    if (!goElsewhere(value, words)) return;
    rememberSelection(value);
    if (words && !questionField()?.value.trim()) App.composerDrafts.land(draftOf(words));
    render();
    questionField()?.focus({ preventScroll: true });
  }
  // The other side cannot take this conversation: the chat stays where it
  // is, and a new one begins with the pick; what stands in the field, its
  // files and passages too (or the question a card hands over), goes along.
  function startElsewhere(value, words = null) {
    const input = questionField();
    const message = words === null ? App.composerDrafts.lift() : draftOf(words);
    byId("newRunButton")?.click();
    selections.delete(selectionKey());
    rememberSelection(value);
    render();
    App.composerDrafts.land(message);
    if (message.text?.trim()) input?.focus({ preventScroll: true });
  }
  function activityHost(key) {
    const host = byId("agentAnswerActivity");
    if (host && host.dataset.turn !== key) {
      App.agentActivity?.dispose(host);
      host.replaceChildren();
      delete host._agentActivity;
      host.dataset.turn = key;
    }
    return host;
  }

  function canUse() {
    const access = App.agentAccess;
    return Boolean(window.auth?.currentUser?.uid && access?.uid === window.auth.currentUser.uid && access.allowed);
  }
  // The open chat's family. Agent chats and Consensus chats are separate on
  // the server, so an open chat keeps its family; null means a new chat.
  function chatFamily() {
    const context = registry.visible();
    if (context) return context.config.executionMode === "agent" ? "agent" : "consensus";
    const basis = selectedIdentity();
    if (basis) return basis.executionMode === "agent" ? "agent" : "consensus";
    return null;
  }
  // A signed-in account whose Agent access is still loading. A stored Agent
  // choice must not silently send as Consensus in that moment.
  function accessPending() {
    const uid = window.auth?.currentUser?.uid;
    return Boolean(uid && App.agentAccess?.uid !== uid);
  }
  // A guest (app-bootstrap.js App.isGuest) gets Agent's composer of a new
  // chat as an account does by default: the default
  // model's name on the chip, no model list (it needs an account), no notice.
  // Every choice in it asks for the login (model-picker.js, attachments.js,
  // agent-google.js), and Send does too (composer-invite.js).
  function guest() {
    return !window.auth?.currentUser && App.isGuest?.() === true;
  }
  // A new chat of a project is one of the Agent: Compare knows no projects.
  const beginsInProject = () => !chatFamily() && (canUse() || guest())
    && (App.chatProjects?.fixes?.() === true || document.body.classList.contains("is-project-new"));
  function modeState() {
    return { family: chatFamily() || (suggestedHere() || beginsInProject() ? "agent" : null), canUse: canUse(), pending: accessPending(), guest: guest() };
  }
  // Agent's look before its access is known: a session
  // app-bootstrap.js expects in Agent (html.agent-shell-expected) keeps
  // Agent's composer in a new chat instead of Consensus's for a moment. A
  // look only: nothing is sent until access is known (app-init.js waits).
  function expectingAgent() {
    return !chatFamily() && document.documentElement.classList.contains("agent-shell-expected");
  }
  function looksAgent() {
    return selectedMode() === "agent" || expectingAgent();
  }
  // While access is unknown only a failed status check speaks (firebase.js
  // asks again by itself); a short wait stays quiet.
  function accessBlocker() {
    const check = App.agentAccessCheck;
    if (!check?.failed || check.uid !== window.auth?.currentUser?.uid) return null;
    return { message: check.network ? "No connection. Continues by itself…" : "Your account could not be reached. Trying again…", action: "status-retry", label: "Try now" };
  }
  function selectedMode() {
    return (App.runMode?.effective?.() === "agent") ? "agent" : (chatFamily() || "consensus");
  }
  function shellInputs() {
    const context = registry.visible();
    // The saved view only owns the shell when no run is visible. Copying
    // its answer and work log for every delta also redrew the controls a
    // second time when this run became the basis of the next message.
    const basis = context ? null : registry.getSelectedConversationBasis({ includeHistory: false });
    const picked = catalogStatus === 'ready' ? selection() : null;
    return JSON.stringify([selectedMode(), App.runMode?.preference?.(), canUse(), guest(), window.auth?.currentUser?.uid || '', App.authState?.generation,
      Boolean(window.__consensioAuthState?.known),
      expectingAgent(), App.agentAccessCheck?.attempt,
      catalogStatus, catalogOwner, loadGeneration, catalog?.models?.length, picked?.model_id, picked?.reasoning_effort,
      picked?.device_id, App.connect?.version?.(),
      context?.runId, context?.status, registry.isExecuting(context?.runId),
      context?.metadata.recovering, context?.metadata.recoveryState, context?.metadata.recoverable, context?.metadata.requestSent,
      basis && [basis.key, basis.chatId, basis.turnId, basis.bookmarkId, basis.continuationUnavailable,
        basis.consensus?.length, basis.currentTurn?.id, basis.currentTurn?.status, basis.currentTurn?.agent_review?.status,
        basis.currentTurn?.completed_at]]);
  }
  // Composer controls, mode chrome and a saved (non-run) projection. Without
  // `force` it returns at once when nothing it shows has changed, so the
  // registry listener and the run projector can call it on every update.
  function renderShell(force = false) {
    // The Agent's settings tab follows its access (workspace-view.js).
    App.workspaceView?.syncSettings?.();
    const visibleRun = registry.visible()?.runId || null;
    if (visibleRun !== framedRunId) { framedRunId = visibleRun; viewEpoch++; frameKey = ''; }
    const signature = shellInputs();
    if (!force && signature === shellSignature) return false;
    if (shownHold?.secretScope) renderHold();
    shellSignature = signature;
    renderShellNow();
    return true;
  }
  function render() { renderShell(true); }
  // The allowance refresh only runs while Agent mode is on screen. Runs in
  // this tab report their own spending, so the poll only catches other tabs,
  // devices and the daily reset: every 5 minutes (each poll reads the token
  // account in Firestore; 60 s cost ~300 reads an hour per open tab).
  function syncBudgetPolling(agent) {
    if (agent && canUse() && !budgetTimer) budgetTimer = setInterval(refreshVisibleBudget, 300000);
    else if ((!agent || !canUse()) && budgetTimer) { clearInterval(budgetTimer); budgetTimer = null; }
  }
  function renderShellNow() {
    // A run, a saved chat (a guest who signed in on the page opened one) or
    // a new chat ends the demo; demo.js stops writing once it is let go.
    if (demoView && (registry.visible() || registry.getSelectedConversationIdentity?.()
      || document.body.classList.contains("is-hero"))) demoView = false;
    // However the demo ends, its model icons and panel go with it, and the
    // chart and spreadsheet it showed (agent-workspace.js demo).
    if (!demoView) { App.agentDelegation?.demo?.(null); App.agentWorkspace?.demo?.(null); }
    const agent = selectedMode() === "agent";
    // First-paint hint for app-bootstrap.js, written once access is known:
    // whether this browser's account may use Agent at all (the mode of a new
    // chat follows from it and the account's choice).
    const authState = window.__consensioAuthState;
    const accessKnown = Boolean(App.agentAccess?.uid && App.agentAccess.uid === window.auth?.currentUser?.uid);
    if (accessKnown) { try { localStorage.setItem("agentShellExpected", App.agentAccess.allowed ? "1" : "0"); } catch (_) {} }
    if (agent || accessKnown || (authState?.known && !authState.uid)) document.documentElement.classList.remove("agent-shell-expected");
    // A sign-in on this page (no reload in between) expects Agent the same
    // way until its access is known (app-bootstrap.js App.expectsAgent).
    else if (accessPending() && App.expectsAgent?.()) document.documentElement.classList.add("agent-shell-expected");
    // Agent's look (chip, Reasoning, no demo, its words) stands from the first
    // frame for a session expected in Agent and stays until access is known.
    const look = agent || expectingAgent();
    const comparisonPicker = byId("consensusModelDropdown");
    if (comparisonPicker) {
      comparisonPicker.dataset.comparisonOnly = String(look);
      comparisonPicker.setAttribute("aria-label", look ? "Reviewers" : "Answering models");
      // Agent shows one chip: the comparison models live in the Agent menu.
      const chip = comparisonPicker.closest(".consensus-model");
      if (chip) chip.hidden = look;
    }
    renderControls(look);
    App.sideChat?.model();
    resumePending();
    if (deferredFollow && deferredFollow.user !== window.auth?.currentUser) deferredFollow = null;
    if (deferredFollow && canUse()) {
      const deferred = deferredFollow;
      deferredFollow = null;
      setTimeout(() => {
        if (deferred.user === window.auth?.currentUser) followRunning(deferred);
      }, 0);
    }
    const modeChanged = document.body.classList.contains("single-agent-active") !== (look || demoView);
    document.body.classList.toggle("single-agent-active", look || demoView);
    document.body.classList.toggle("agent-demo-active", demoView);
    App.renderComposerMode?.();
    if (modeChanged) requestAnimationFrame(() => App.resizeQuestionInput?.());
    const panel = byId("agentAnswer");
    const context = registry.visible();
    const basis = context ? null : registry.getSelectedConversationBasis({ includeHistory: false });
    if (!agent || !context) {
      const history = byId("threadHistory");
      if (history) delete history.dataset.agentHistory;
    }
    const recover = byId("agentRecover");
    if (recover) {
      recover.hidden = !agent || !["failed", "canceled"].includes(context?.status) || !context?.metadata.requestSent || context.metadata.recoverable === false || stoppedByHand(context);
      recover.disabled = Boolean(context?.metadata.recovering);
      recover.textContent = context?.metadata.recovering ? 'Checking saved answer…'
        : context?.metadata.recoveryState === 'running' ? 'Check run status'
          : context?.metadata.recoveryState === 'saved' ? 'Recover saved answer' : 'Check saved answer';
    }
    if (panel) panel.hidden = demoView ? false : !agent || (!context && !basis);
    if (panel?.hidden) activityHost('');
    // The demo's message is no message of the user's.
    syncAskEdit(demoView || (context ? registry.isExecuting(context.runId) : basis?.currentTurn?.status === 'pending'));
    if (demoView || !agent || (!context && !basis)) App.connectSeveral?.render(panel, null);
    // Only a run has its plan and its helpers over the field.
    if (demoView || !agent || !context) App.helperBar?.follow(null);
    if (!demoView && (!agent || !context)) App.planBar?.follow(null);
    if (demoView) { App.connectPanel?.follow(null); return; }
    // With the Google sheet this only re-projects cached state; the
    // connections list loads when the Google entry is first opened.
    App.agentGoogle?.refreshControls?.();
    if (!agent || (!context && !basis)) { App.agentWorkspace?.refresh(null); App.agentGoogle?.refreshActions?.(null); }
    syncBudgetPolling(agent);
    if (agent && !context && basis) {
      // What only consens keeps of a chat (Google actions, Watches, shares,
      // pull requests) is neither asked for nor offered in a plan's chat.
      const own = Boolean(planComputer(basis.chatId));
      App.agentWorkspace?.refresh(basis.chatId);
      App.agentGoogle?.refreshActions?.(own ? null : basis.chatId);
      if (own) App.planReview?.sync(basis.currentTurn);
      reconcilePaused(basis.chatId, basis.currentTurn);
      if (own && basis.currentTurn?.status !== 'pending') returnUnread(basis);
      const failure = basis.currentTurn?.agent_failure;
      setAnswerChecking(mainAnswerBody(), false, { fade: false });
      App.taskChecks?.scope(mainAnswerBody(), { chatId: basis.chatId,
        turnId: basis.currentTurn?.status === 'completed' ? basis.currentTurn.id || basis.turnId : '',
        checked: basis.currentTurn?.task_checks });
      const asked = App.connectSeveral?.undecided(basis.currentTurn);
      App.connectSeveral?.renderTurn(byId("agentAnswer"), asked ? basis.currentTurn : null, picking(basis.currentTurn, basis.chatId));
      renderAnswer(asked ? "" : App.openQuestions?.shown(basis.currentTurn, basis.consensus || "") ?? (basis.consensus || ""), failure?.error || (own && failure?.code) || failure?.code === 'cancelled' ? failureNotice(failure, basis.currentTurn?.agent_review, basis.consensus || "",
        { model: basis.currentTurn?.agent_settings?.model_id, device: planComputer(basis.chatId), past: !endedToday(basis.currentTurn),
          nextTry: App.agentWatch?.again?.(basis.chatId, basis.currentTurn?.agent_watch_again) })
        : (basis.currentTurn?.status === 'failed' ? 'This response did not finish successfully.'
          : wrapUpNotice(basis.currentTurn, { resume: !basis.continuationUnavailable })),
        { owner: `${basis.chatId}:${basis.turnId}`, review: basis.currentTurn?.agent_review });
      markLiveTurn(basis.currentTurn);
      App.agentActivity?.renderTurn(activityHost(`${basis.chatId}:${basis.turnId}`), basis.currentTurn, {
        vmRestore: basis.currentTurn?.agent_vm?.checkpoint && basis.currentTurn?.status !== 'pending'
          ? () => restoreVm(basis.chatId, basis.currentTurn.id || basis.turnId) : null });
      App.agentReview?.render(mainAnswerBody(), basis.currentTurn?.agent_review,
        { sources: basis.currentTurn?.sources, events: basis.currentTurn?.agent_activity, key: basis.turnId, question: basis.question,
          ended: basis.currentTurn?.status !== 'pending' });
      App.passageCheck?.apply(mainAnswerBody(), basis.currentTurn?.agent_review);
      App.agentMemory?.render(mainAnswerBody(), {
        key: `${basis.chatId}:${basis.turnId}`, changes: basis.currentTurn?.agent_memory, plan: Boolean(basis.currentTurn?.plan_chat),
      });
      App.agentMemory?.nudge(mainAnswerBody(), { key: `${basis.chatId}:${basis.turnId}` });
      App.agentWatch?.render(mainAnswerBody(), { key: `${basis.chatId}:${basis.turnId}`,
        proposal: basis.currentTurn?.status === 'completed' ? basis.currentTurn.agent_watch : null,
        chatId: basis.chatId, turnId: basis.currentTurn?.id || basis.turnId });
      // Copy first among the answer's actions (answer-copy.js), for any
      // answer that stands, also in a temporary chat.
      App.connectAccess?.changes(mainAnswerBody(), basis.currentTurn);
      App.connectSeveral?.missing(mainAnswerBody(), basis.currentTurn);
      App.answerCopy?.button?.(mainAnswerBody(), {
        eligible: basis.currentTurn?.status !== 'pending' && Boolean(String(basis.consensus || '').trim()) });
      App.planReview?.attach(mainAnswerBody(), basis.currentTurn, { eligible: own && Boolean(String(basis.consensus || '').trim()) });
      // A reopened chat's answer has its Watch pill too, with the question of
      // this turn, never one left from the chat shown before. It starts a
      // Watch in this chat (watch-sheet.js); a temporary chat keeps nothing,
      // so it has none.
      App.watch?.answerButton?.(mainAnswerBody(), {
        question: basis.currentTurn?.question || basis.question, chatId: basis.chatId,
        eligible: !own && basis.currentTurn?.status === 'completed' && !basis.currentTurn?.agent_watch && basis.temporary !== true });
      // Its Watch's finding counts as seen once its chat is open (agent-watch.js);
      // a scheduled run's message says the Watch sent it (thread-history.js).
      if (!own) App.agentWatch?.opened?.(basis.chatId);
      App.followup?.markWatchRun?.(byId('threadAsk'), basis.currentTurn, basis.chatId);
      App.modelSwitch?.ranOn(byId('threadAsk'), basis.currentTurn?.agent_settings, { live: true, turn: basis.currentTurn });
      // Not in a temporary chat: a share keeps a copy for 30 days.
      App.answerShare?.button?.(mainAnswerBody(), {
        chatId: basis.chatId, turnId: basis.currentTurn?.id || basis.turnId,
        question: basis.currentTurn?.question || basis.question,
        turn: basis.currentTurn,
        eligible: basis.temporary !== true && basis.currentTurn?.status === 'completed'
          && Boolean(String(basis.consensus || '').trim()) });
      App.chatBranch?.button?.(mainAnswerBody(), { turnId: basis.currentTurn?.id || basis.turnId,
        eligible: App.chatBranch?.copies?.(basis.chatId, basis.currentTurn) && basis.temporary !== true && basis.currentTurn?.status === 'completed' });
      App.reactions?.button(mainAnswerBody(), { turnId: turnIdOf(basis.currentTurn), eligible: basis.currentTurn?.status === 'completed' });
      App.agentGithub?.render(mainAnswerBody(), { key: `${basis.chatId}:${basis.turnId}`,
        proposal: basis.currentTurn?.status === 'completed' ? basis.currentTurn.agent_pull_request : null,
        chatId: basis.chatId, turnId: basis.currentTurn?.id || basis.turnId });
      App.agentSettings?.render(mainAnswerBody(), { key: `${basis.chatId}:${basis.turnId}`,
        proposal: basis.currentTurn?.status === 'completed' ? basis.currentTurn.agent_settings_proposal : null });
      App.agentDelegation?.project(basis.currentTurn?.agent_settings?.policy?.delegation ? {
        chatId: basis.chatId, turnId: basis.turnId || basis.currentTurn?.id,
        usage: basis.currentTurn?.agent_usage, running: basis.currentTurn?.status === "pending",
        models: reviewModels(basis.currentTurn?.agent_review), workLog: Boolean(basis.currentTurn?.agent_work_log) } : null);
      const { currentTurn: shown } = basis;
      App.connectPanel?.follow(own ? { chat: basis.chatId, key: `${turnIdOf(shown)} ${shown?.status} ${shown?.agent_settings?.picked || ""}`,
        past: () => registry.getSelectedConversationBasis()?.historyTurns, turn: shown, running: shown?.status === "pending" } : null);
    }
    if (!agent || (!context && !basis)) {
      markLiveTurn(null);
      App.agentDelegation?.project(null);
      App.connectPanel?.follow(null);
      // A saved Consensus turn or a new chat: no check of a pasted text.
      App.passageCheck?.apply(mainAnswerBody(), null);
      App.agentWatch?.render(mainAnswerBody(), {});
      // No Watch run on screen, and none of its days (thread-history.js).
      App.followup?.markWatchRun?.(byId("threadAsk"), null);
      App.modelSwitch?.ranOn(byId("threadAsk"), null, { live: true });
      App.answerCopy?.button?.(mainAnswerBody(), {});
      App.planReview?.attach(mainAnswerBody(), null);
      App.connectAccess?.changes(mainAnswerBody(), null);
      App.connectSeveral?.missing(mainAnswerBody(), null);
      App.watch?.answerButton?.(mainAnswerBody(), {});
      App.answerShare?.button?.(mainAnswerBody(), {});
      App.chatBranch?.button?.(mainAnswerBody(), {});
      App.reactions?.button(mainAnswerBody());
      App.agentSettings?.render(mainAnswerBody(), {});
      App.agentGithub?.render(mainAnswerBody(), {});
    }
    window.updateQuestionInputAccess?.();
    syncPendingReview();
  }
  // The models a saved turn compared, from its review: its icons stand at
  // once, before the activity list loads (agent-delegation.js).
  function reviewModels(review) {
    const models = new Map();
    for (const comparison of review?.comparisons || []) {
      for (const answer of comparison.answers || []) {
        const label = answer.model?.label || answer.provider_label || answer.provider;
        const key = answer.model?.model || label;
        if (key && !models.has(key)) models.set(key, { model: { model: answer.model?.model, label, provider: answer.provider } });
      }
    }
    return [...models.values()];
  }
  // Links become the same source pills the finished answer shows while their
  // block streams in. Turning them into pills only when the check arrived
  // re-wrapped every cited paragraph the reader was already in. Pills show a
  // host, so their width does not depend on the final source numbering.
  function streamSourcePills(holder) {
    const sources = [...holder.querySelectorAll('a[href]')]
      .filter(link => !link.closest('code, pre, .katex') && !link.querySelector('img, svg'))
      .map(link => ({ url: link.getAttribute('href'), title: link.textContent }));
    if (sources.length) window.linkifyAgentSources?.(holder, sources);
  }
  // While a run streams, only the growing last Markdown block is parsed again
  // (markdown-stream.js). Once the text is fixed it is rendered in full, like
  // a saved answer, so review markers and cross-block Markdown are exact.
  // Both morph into the nodes on screen: a link in the answer stays the same
  // link and a selection stays. Where it can draw,
  // stream-reveal.js paces the streamed text and brings its letters into
  // view; the full render then follows its last word.
  // Which shapes a model's answer drew (docs/analytics.md, app_shape): once
  // per shape of an answer that was just written, when its text is fixed,
  // never for a chat opened later and never per streamed chunk.
  function countShapes(body) {
    if (typeof window.trackUmamiEvent !== 'function') return;
    const counted = body._countedShapes || (body._countedShapes = new Set());
    for (const kind of window.AnswerShapes?.present(body) || []) {
      if (counted.has(kind)) continue;
      counted.add(kind);
      window.trackUmamiEvent('app_shape', { kind });
    }
  }
  function renderAnswerBody(body, text, mode, owner, review) {
    if (!body) return;
    const written = mode === 'full' && body.dataset.renderMode === 'stream';
    // Both the original hand-over and the final saved version can arrive
    // again. Neither may overwrite a passage the reader is still reading.
    text = App.agentReview?.shownText?.(body, text, owner, review) ?? text;
    // The run ends with the same text the review already rendered in full
    // with its claim marks: switching to 'full' must keep that DOM. Rendering
    // it again dropped every mark and rebuilt it, a visible flicker.
    if (mode === 'full' && body.dataset.markdown === text && body.dataset.renderMode === 'stream'
        && body._markSignature && body.querySelector('.cx-claim')) {
      body.dataset.renderMode = mode;
      window.resetMarkdownStream?.(body);
      countShapes(body);
    }
    if (body.dataset.markdown === text && body.dataset.renderMode === mode) return;
    const entering = !body.dataset.markdown?.trim() && Boolean(text.trim());
    if (entering) body._countedShapes = null;
    body.dataset.markdown = text;
    if (body.dataset.renderMode !== mode) body.dataset.renderMode = mode;
    const reveal = App.streamReveal?.active() ? App.streamReveal : null;
    if (mode === 'stream') {
      const paint = shown => window.renderMarkdownStream(body, shown, { decorate: streamSourcePills, plainWords: true });
      if (reveal) reveal.stream(body, text, paint);
      else paint(text);
    } else if (window.morphMarkdown) {
      const morph = () => window.morphMarkdown(body, text, { decorate: streamSourcePills });
      const full = () => (window.keepTextSelection ? window.keepTextSelection(body, morph) : morph());
      if (reveal) {
        // A full render that follows the paced words comes after this
        // projection, which left out what stands under the answer (project,
        // `arriving`): the view is projected again once the text stands,
        // after the reveal measured it, so no letter comes in twice.
        let later = false;
        reveal.settle(body, text, () => {
          full();
          if (written) countShapes(body);
          if (!later) return;
          body._agentRenderSerial = (body._agentRenderSerial || 0) + 1;
          queueMicrotask(() => registry.renderVisible());
        });
        later = true;
      } else {
        full();
        if (written) countShapes(body);
      }
    } else {
      window.resetMarkdownStream?.(body);
      window.injectMarkdown?.(body, text, []);
    }
    // A new render has no claim marks; the review renderer re-applies them.
    body._agentRenderSerial = (body._agentRenderSerial || 0) + 1;
    // Animate the start of an answer once, never each streamed text chunk;
    // paced text comes into view letter by letter instead.
    if (!text.trim()) body._agentReveal?.cancel();
    else if (entering && !(reveal && mode === 'stream')) body._agentReveal = App.agentActivity?.reveal(body, { lift: false });
  }
  function renderAnswer(text, error, { streaming = false, owner, review } = {}) {
    renderAnswerBody(mainAnswerBody(), text,
      streaming && window.renderMarkdownStream ? 'stream' : 'full', owner, review);
    renderError(typeof error === 'string' ? { text: error } : error);
  }
  // From its last word until the review's row stands, the fixed answer is
  // under check (.is-answer-checking): where the evidence row will stand, one
  // quiet line says it in the activity's words (agent-activity.js
  // reviewStage), as tall as that row, so the row takes its place in the same
  // frame without a jump (agent-chat.css). The row then shows the reviewers
  // at work (agent-review.js reviewerMarks).
  function setAnswerChecking(body, checking, { fade = true } = {}) {
    if (!body || body.classList.contains('is-answer-checking') === checking) return;
    body.classList.toggle('is-answer-checking', checking);
    clearTimeout(body._answerCheckFade);
    body.classList.toggle('is-answer-check-done', !checking && fade);
    if (!checking && fade) body._answerCheckFade = setTimeout(() => body.classList.remove('is-answer-check-done'), 450);
    body._checkStatus?.remove();
    body._checkStatus = null;
    if (!checking) return;
    const line = createElement('p');
    line.className = 'agent-check-status';
    line.setAttribute('role', 'status');
    line.textContent = 'Reviewing the answer…';
    // Under the answer's pictures, where the evidence row will stand.
    (App.answerTail?.(body) || body).after(line);
    body._checkStatus = line;
    App.agentActivity?.reveal(line, { lift: false });
  }
  // A message that stopped at the user's own plan (connect.js card): a card
  // that stays, with its ways out, in the place of the line for a failure.
  function renderPlanCard(card) {
    const host = byId("agentPlanCard");
    if (!host) return;
    const signature = card ? JSON.stringify(card) : "";
    if ((host.dataset.signature || "") === signature) return;
    host.dataset.signature = signature;
    host.hidden = !card;
    host.dataset.tone = card?.tone || "";
    if (!card) { host.replaceChildren(); return; }
    const title = createElement("h3");
    title.className = "plan-card-title";
    // One box for all of its words: the title is a row of the dot and them.
    title.append(App.connect.title(createElement("span"), card.title));
    const [actions, rest] = ["plan-card-actions", "plan-card-actions plan-card-rest"].map(name => Object.assign(createElement("div"), { className: name }));
    // Two ways stand open, any further one behind "More about this". Opened, it stays so while its chat's card changes.
    const folds = card.actions.length > 2;
    const opened = folds && host._opened === (openChat() || card.title);
    card.actions.forEach((action, index) => {
      const link = !Array.isArray(action);
      const control = createElement(link ? "a" : "button");
      if (link) Object.assign(control, { href: action.href, target: "_blank", rel: "noopener" });
      else { control.type = "button"; control.dataset.action = action[0]; }
      control.className = `connect-btn is-small${index || card.calm ? " is-light" : ""}`;
      control.textContent = link ? action.label : action[1];
      (index < 2 ? actions : rest).append(control);
    });
    if (folds) {
      const more = Object.assign(createElement("button"), { type: "button", className: "connect-link plan-card-help", textContent: "More about this" });
      const show = open => { rest.hidden = !open; more.setAttribute("aria-expanded", String(open)); };
      more.setAttribute("aria-controls", rest.id = "planCardRest");
      more.addEventListener("click", () => { show(rest.hidden); host._opened = rest.hidden ? "" : openChat() || card.title; });
      show(opened);
      actions.append(more);
    }
    if (card.help) {
      const guide = createElement("a");
      Object.assign(guide, { className: "connect-link plan-card-help", href: card.help, target: "_blank", rel: "noopener", textContent: folds ? "Open the guide" : "More about this" });
      (folds ? rest : actions).append(guide);
    }
    const body = createElement("p");
    body.className = "plan-card-body";
    body.textContent = card.body;
    if (card.now) {
      // Only true while this message is the newest: it does not move up into
      // the history (liveTurn.take).
      const now = createElement("span");
      now.className = "plan-card-now";
      now.textContent = card.now;
      body.append(" ", now);
    }
    host.replaceChildren(title, ...(card.body ? [body] : []), ...(actions.childElementCount ? [actions] : []), ...(folds ? [rest] : []),
      ...(card.offer ? [App.planOffer.draw(card.offer)] : []));
  }
  // Where a used-up allowance has a card, a provider that did not answer has the same one.
  function cardOfOutage(error) {
    if (!App.connect?.allowed?.().length || !error?.actions?.some(([action]) => action.startsWith('send-with:'))) return null;
    const said = App.t(error.text);
    const [, title = said, body = ''] = /^(.+?)\.(?:\s+(.*))?$/s.exec(said) || [];
    return { title, body, tone: 'partial', actions: error.actions };
  }
  function renderError(error) {
    const outage = cardOfOutage(error);
    if (outage) error = { card: outage };
    renderPlanCard(error?.card || null);
    if (error?.card) error = null;
    const errorEl = byId("agentAnswerError");
    const actionsEl = byId('agentAnswerErrorActions');
    const text = error?.text || '';
    if (errorEl) {
      errorEl.toggleAttribute("data-i18n-skip", Boolean(error?.given));
      if (errorEl.textContent !== (error?.given ? text : window.App.t(text))) errorEl.textContent = text;
      errorEl.hidden = !text;
      // A limit the response reached is no failure: said, not announced.
      errorEl.setAttribute('role', error?.calm ? 'status' : 'alert');
    }
    if (!actionsEl) return;
    const actions = text || error?.bare ? error.actions || [] : [];
    const signature = JSON.stringify(actions);
    if (actionsEl.dataset.signature !== signature) {
      actionsEl.dataset.signature = signature;
      actionsEl.replaceChildren(...actions.map(([action, label]) => {
        const button = createElement('button');
        button.type = 'button'; button.dataset.action = action; button.textContent = label;
        return button;
      }));
    }
    actionsEl.hidden = !actions.length;
    // Under a stop of one's own no button asks for the eye: a link is enough.
    actionsEl.toggleAttribute('data-quiet', Boolean(error?.bare));
  }
  // Local reset time for the UTC-day allowance, e.g. "02:00".
  function resetTime() {
    const next = new Date(); next.setUTCHours(24, 0, 0, 0);
    return App.format.time(next);
  }
  const BOOKMARK_FAILURES = new Set(['bookmark_count_limit', 'bookmark_storage_limit', 'bookmark_too_large', 'bookmark_unavailable']);
  // Budget refusals carry a stable code; show a plain next step in the
  // reader's unit, the allowance, never ledger terms.
  function failureNotice(failure, review, text, { retry = true, model = null, device = "", unsent = false, kept = false, past = false, nextTry = '' } = {}) {
    const code = failure?.code || failure?.error_code;
    // Its work is saved (agent_resume.py): the next message goes on from
    // there; without any, the same message starts again.
    const again = !retry ? [] : failure?.resumable === true ? [['continue', 'Continue']] : [['retry', 'Retry']];
    if (device || isPlanId(model)) {
      if (model === "plan:auto" && ["signed_out", "account_changed", "model_unavailable"].includes(code)) {
        const words = code === "model_unavailable" ? "Automatic isn’t available. Choose a model."
          : "The account for this chat isn’t available. Sign back in or choose a model yourself.";
        return { text: words, actions: [["choose-model", "Choose another model"]] };
      }
      const balancing = !unsent && App.connect?.automatic?.pending(failure, openChat());
      if (balancing) return { text: balancing, bare: true, calm: true, actions: [["not-later", "Don’t continue"]] };
      const card = App.connect?.card?.({ ...failure, plan: failure?.plan || App.connect.planOf(model) },
        { retry, unsent, answered: Boolean(String(text || "").trim()), device });
      if (card) return { card: (retry && !unsent && App.planLater?.shown(card, failure, openChat())) || card };
    }
    // The allowance of a day that is over holds nobody up any more.
    if (past && App.planOffer?.spent(code)) return { text: "The day’s allowance was used up.", calm: true, actions: again };
    const spent = App.planOffer?.card(code, { clock: resetTime(), kept });
    if (spent) return { card: spent };
    if (code === 'agent_token_reservation') {
      return { text: 'Not enough of today’s allowance is left for this step. '
        + `Try a smaller model or fewer comparison models, or wait for the reset at ${resetTime()}.`,
      actions: [['choose-model', 'Try a smaller model'], ['compare', 'Choose models']] };
    }
    if (code === 'agent_tokens_exhausted') return { text: `You’ve used today’s allowance. It resets at ${resetTime()}.` };
    // A pause nobody decided: why it stopped, also under a partial answer.
    // In a Watch's scheduled run nobody was there to wait for (unattended).
    if (code === 'hold_timeout') {
      return { text: failure.unattended ? 'Stopped: this run was scheduled, and nobody was there to decide.'
        : 'Stopped after 30 minutes without your decision.', actions: again };
    }
    // The answer is complete; only its sidebar entry was not saved. Said even
    // under a checked answer, which failureNote treats as settled: the
    // reader must know to free space and recover it.
    if (BOOKMARK_FAILURES.has(code)) return { text: failure.error || failure.message || '' };
    const answered = Boolean(String(text || '').trim());
    const note = (answered || code !== 'provider_rate_limited' && code !== 'provider_unavailable'
      ? App.agentReview?.failureNote?.(failure, review, text) : null) ?? providerNotice(code, model);
    // Any other stop (provider busy, timeout, lost connection) can be sent
    // again as it was; a busy model can also be swapped first. A refusal of
    // the request itself (agent_provider_limits) would fail again unchanged.
    const repeats = ['conversation_too_long', 'file_unavailable', 'provider_rejected', 'model_declined', 'not_resumable'].includes(code);
    const actions = repeats ? [] : again;
    // It failed at the model's provider: the other way is another model. The
    // click on its name is the user's pick as in the picker: the chip shows it
    // and later messages keep it. Nothing switches without that click. It
    // goes on from saved work as "Continue" does, and says so (sendWith).
    if (['provider_rate_limited', 'provider_unavailable', 'provider_error', 'provider_timeout', 'provider_rejected', 'model_declined'].includes(code)) {
      const other = retry ? replacementModel(model) : null;
      actions.push(other ? [`send-with:${other.id}`, `${failure?.resumable === true ? 'Continue' : 'Send'} with ${other.label}`] : ['choose-model', 'Choose another model']);
    }
    // A computer newer than this page can name an end it does not know yet.
    if (!note && !failure?.error && code && code !== 'cancelled' && (device || isPlanId(model))) {
      const card = App.connect?.card?.({ ...failure, code: 'provider_error', plan: failure.plan || App.connect.planOf(model) }, { retry, device });
      if (card) return { card };
    }
    const said = note ?? (failure?.error || failure?.message || '');
    // The head says that it was stopped: only the way on is missing.
    return { text: nextTry ? `${said} ${nextTry}` : said, actions, bare: code === 'cancelled' };
  }
  // Also read days later in the reopened chat: what happened, no "now".
  function providerNotice(code, failedId) {
    if (code !== 'provider_rate_limited' && code !== 'provider_unavailable') return null;
    const label = modelLabel(failedId) || modelLabel(catalog?.models[0]?.id) || App.t('The model');
    return App.t(code === 'provider_rate_limited' ? '{label} couldn’t answer because its provider was busy.'
      : '{label} couldn’t answer because its provider wasn’t reachable.', { label });
  }
  function replacementModel(failedId) {
    if (!catalog || catalogStatus !== 'ready' || !canUse()) return null;
    const failed = canonicalId(failedId) || catalog.models[0]?.id;
    return [catalog.default_model_id, catalog.fallback_model_id]
      .map(id => catalog.models.find(item => item.id === id))
      .find(item => selectable(item) && item.id !== failed) || null;
  }
  function sendWith(id) {
    const model = modelOf(id);
    if (!selectable(model) || !canUse()) return runNoticeAction('choose-model');
    rememberSelection({ model_id: model.model_id || model.id, reasoning_effort: effortFor(model, selection().reasoning_effort),
      ...(model.plan ? { device_id: model.device_id } : {}) });
    render();
    if (cutOff()) continueWork();
    else retryFailed();
  }
  // This chat cannot have what was picked (connect-access.js): a new one with
  // what stands in the field, else with the message that got no answer here.
  // `words`: with these, on the same computer and model (chat-branch.js).
  function anotherChat(words = "") {
    if (words) { startElsewhere({ ...selection() }, words); return; }
    const context = registry.visible(), basis = registry.getSelectedConversationBasis();
    const unanswered = context ? context.status === "failed" && context.question : basis?.currentTurn?.status === "failed" && basis.question;
    startElsewhere({ ...selection() }, questionField()?.value.trim() ? null : unanswered || null);
  }
  // The chat on the page, "" where none has begun: a first message that was
  // refused began none, the next one gets another id. The next message goes
  // to `nextChat`, "" for a new one.
  const nextChat = () => moving()?.back ?? openChat();
  const openChat = () => {
    const context = registry.visible();
    if (context?.status === "failed" && context.metadata.unsent && !context.metadata.requestSent && !context.basis) return "";
    return context?.metadata.chatId || selectedIdentity()?.chatId || "";
  };
  // The set-up ended (connect-setup.js): its first model is the pick.
  function choosePlan(model) {
    if (!canUse()) return;
    if (App.runMode?.effective?.() !== "agent" && !chatFamily()) App.runMode?.set?.("agent");
    const value = { model_id: model.model_id, device_id: model.device_id, reasoning_effort: "default" };
    if (!goElsewhere(value)) return;
    rememberSelection(value);
    render();
  }
  // "Ask with your ChatGPT plan" under a used-up allowance: with what stands
  // in the field, else with the message that got no answer.
  function askPlan(id) {
    const model = App.connect?.entry(id);
    if (!model || !canUse()) return;
    const context = registry.visible();
    const written = questionField()?.value.trim() && !context?.metadata.threadOnly;
    askElsewhere({ model_id: model.model_id, device_id: model.device_id, reasoning_effort: "default" },
      written ? null : context?.question || registry.getSelectedConversationBasis()?.question || "");
  }
  // "Ask a consens model" on a plan's card: the question stands in the field. Sending it is the user's own next step.
  function askConsens() {
    if (!catalog || catalogStatus !== 'ready') return;
    const model = catalog.models.find(item => item.id === catalog.default_model_id && selectable(item)) || catalog.models.find(selectable);
    const context = registry.visible();
    const question = context?.question || registry.getSelectedConversationBasis()?.question || "";
    if (model) askElsewhere({ model_id: model.id, reasoning_effort: effortFor(model, "default") }, question);
  }
  // In the days of the allowance (UTC).
  function endedToday(turn) {
    const ended = Date.parse(turn?.completed_at || turn?.updated_at || turn?.created_at || '');
    return Number.isFinite(ended) && new Date(ended).toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
  }
  // Under an answer that ended at a limit of its message (agent-review.js
  // wrapUpNote): which limit, and Continue where a follow-up goes on with the
  // work. The day's reset only for a response of today's (UTC) allowance.
  function wrapUpNotice(turn, { resume = true } = {}) {
    const note = App.agentReview?.wrapUpNote?.(turn);
    if (!note) {
      const choice = turn?.agent_settings?.balance;
      if (choice && (["moved", "waits"].includes(choice.kind) || (choice.kind === "refilled" && choice.reason))) {
        const words = choice.reason || (choice.kind === "moved" ? App.t("Switched to {model}.", { model: choice.label }) : App.t("Waiting for a plan to refill."));
        return { text: words, given: true, calm: true };
      }
      return "";
    }
    if (note.reason === 'allowance' && endedToday(turn)) {
      return { text: `This response ended early because today’s allowance is nearly used up. It resets at ${resetTime()}.`, calm: true };
    }
    return { text: note.text, calm: true, actions: resume && note.resume ? [['continue', 'Continue']] : [] };
  }
  // A brand-new chat has no files or actions until the run reports resources
  // or finishes; its first lists need no request.
  function knownEmptyChat(context) {
    return !context.basis && registry.isExecuting(context.runId) && !context.metadata.resourcesSeen
      && !(context.metadata.fileIds || []).length;
  }
  // Everything that describes which run is on screen, not how far it got.
  // It changes once per run/view, so a streamed chunk never repeats it.
  function projectFrame(context) {
    const knownEmpty = knownEmptyChat(context);
    const key = JSON.stringify([context.runId, viewEpoch, context.metadata.chatId, context.metadata.agentTurnId,
      (context.attachmentMeta || []).length, (context.metadata.fileIds || []).length, knownEmpty, context.historyTurns.length]);
    if (frameKey === key) return false;
    frameKey = key;
    window.exitHeroMode?.();
    document.body.classList.remove("direct-comparison-active", "thread-message-pending");
    window.projectAgentModeRun?.(null);
    // First the history, while the live surface still shows the turn this
    // run continues: that turn moves up into the history as it is.
    const history = byId("threadHistory");
    // Agent history is fixed for a run after its initial previous-turn append.
    // Avoid serializing and duplicating all saved reasoning in a DOM attribute
    // on every streamed activity update.
    const signature = `${context.runId}:${context.historyTurns.length}`;
    if (history && history.dataset.agentHistory !== signature) {
      App.followup?.renderStoredTurns?.(context.historyTurns, { adopt: liveTurn });
      history.dataset.agentHistory = signature;
    }
    App.setAppTitle?.(context.question);
    App.setThreadQuestion?.(context.question);
    App.setThreadQuestionAttachments?.(context.attachmentMeta || []);
    // A new chat's lists are known to be empty until the run reports
    // resources, its own uploads refresh the workspace, or it finishes; no
    // GET is needed for them. Otherwise both re-project their cached lists.
    const listChat = knownEmpty ? null : context.metadata.chatId;
    // A follow-up already knows its chat before the send path gets its
    // token. Clearing the view here aborts the preceding answer’s file list.
    App.agentWorkspace?.refresh(listChat || context.basis?.chatId);
    App.agentGoogle?.refreshActions?.(planRun(context) ? null : listChat);
    App.state?.set?.("lastQuestion", context.question, "run");
    App.state?.set?.("lastShareResultId", null, "share");
    App.state?.set?.("consensusCitationMeta", null, "consensus");
    App.state?.set?.("currentEvidenceSources", [], "evidence");
    return true;
  }
  // The live surface as the page first had it (#threadAsk, #agentAnswer and
  // their IDs, a JS contract). When a follow-up starts, the turn on screen
  // moves into the history as it is: the same nodes, with what the reader
  // opened, the cards under it and its marks; a fresh copy
  // of the live surface takes its place for the new message. Rebuilding the
  // turn instead shifted it sideways, closed "Thought for …" and let its
  // logos fly in again.
  const pristine = { ask: null, answer: null };
  function capturePristine() {
    pristine.ask ||= byId("threadAsk")?.cloneNode(true) || null;
    pristine.answer ||= byId("agentAnswer")?.cloneNode(true) || null;
  }
  capturePristine();
  // Which turn the live surface shows, in the history's own key
  // (thread-history.js turnKey); only that turn can move up.
  function markLiveTurn(turn) {
    App.tooltip?.answerTime?.(mainAnswerBody(), turn?.agent_answer_fixed_at || turn?.completed_at || turn?.failed_at);
    const panel = byId("agentAnswer");
    if (!panel) return;
    const key = turn && App.followup?.turnKey?.(turn);
    if (key) panel.dataset.turnKey = key;
    else delete panel.dataset.turnKey;
  }
  // --- Several models at once (connect-several.js) ---
  // The answers stand side by side until one of them is taken.
  const taking = new Map();
  // The computer confirmed the choice. The end of a run may have left it before
  // and arrive here after (acceptAnswer).
  const taken = new Map();
  const turnIdOf = turn => turn?.id || turn?.turn_id || "";
  function picking(turn, chatId) {
    const id = turnIdOf(turn);
    return { pick: answer => takeAnswer(chatId, id, answer), picking: taking.get(id)?.answer || "" };
  }
  function severalView(context, running) {
    const turn = running ? null : context.consensus.completedTurn;
    const asked = turn ? App.connectSeveral?.undecided(turn) && turn.agent_settings.several : context.config.several;
    if (!asked) return null;
    const { chatId, agentTurnId } = context.metadata;
    const helpers = App.connectSeveral.helpersIn(turn?.agent_activity || context.metadata.agentActivity);
    return { key: context.runId, device: planRun(context), several: asked, helpers, turn,
      ...(helpers.length && (turnIdOf(turn) || agentTurnId) ? picking(turn || { id: agentTurnId }, chatId) : {}) };
  }
  // The turn is another one now: in its run, wherever that stands, or in the saved chat on screen.
  function replaceTurn(chatId, turn) {
    const id = turnIdOf(turn), consensus = turn.consensus;
    const run = registry.list().find(item => item.metadata.chatId === chatId && turnIdOf(item.consensus.completedTurn) === id);
    if (run) {
      Object.assign(run.consensus, { text: consensus, streamText: consensus, completedTurn: turn });
      registry.setCompletedBasis(run.runId, { ...run.completedBasis, consensus, currentTurn: turn });
    }
    const basis = registry.getSelectedConversationBasis();
    if (basis?.chatId !== chatId || basis.turnId !== id) return;
    if (!run) registry.selectConversationBasis({ ...basis, consensus, currentTurn: turn });
    redraw();
  }
  function redraw() {
    registry.renderVisible();
    render();
  }
  // The chat goes on with this answer. A finished turn changes at the click;
  // one that still runs ends on the computer first and arrives as its run's end.
  function takeAnswer(chatId, turnId, answer) {
    if (taking.has(turnId)) return;
    const choice = { answer, made: null };
    taking.set(turnId, choice);
    choice.made = choose(chatId, turnId, answer);
  }
  // A message sent right after the click waits for it: the computer has to
  // know which answer it goes on from. Resolves to whether it can go out.
  let waitingForChoice = false;
  async function madeUp(choice) {
    if (waitingForChoice) return false;
    waitingForChoice = true;
    try { return await choice.made; } finally { waitingForChoice = false; }
  }
  async function choose(chatId, turnId, answer) {
    const uid = window.auth?.currentUser?.uid;
    const basis = registry.getSelectedConversationBasis();
    const before = basis?.chatId === chatId && basis.turnId === turnId ? basis.currentTurn : null;
    const now = before && App.connectSeveral.taken(before, answer);
    const checks = App.planChecker?.wishes?.(App.connect.chat(chatId)?.device);
    const lineup = App.planReview?.lineup?.();
    const model = selection();
    if (now) {
      replaceTurn(chatId, now);
      goOnWith(now);
    } else redraw();
    let turn = null, code = "";
    try {
      const response = await App.connect.fetch(`/agent/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/pick`,
        { method: "POST", auth: true, body: JSON.stringify({ answer, checks }) });
      const data = await response.json();
      if (response.ok) turn = data.turn;
      else code = data.code;
    } catch (_) { /* said below */ }
    taking.delete(turnId);
    if (window.auth?.currentUser?.uid !== uid) return false;
    if (turn) {
      taken.set(turnId, turn);
      replaceTurn(chatId, turn);
      if (!now) goOnWith(turn);
      App.planReview?.finished(turn, { chosen: true, lineup });
      // What the others read of the user's messages and this one did not.
      const here = registry.getSelectedConversationBasis();
      if (here?.chatId === chatId && here.turnId === turnId) returnUnread({ bookmarkId: here.bookmarkId, currentTurn: turn });
      App.agentWorkspace?.refresh(selectedIdentity()?.chatId, true);
      return true;
    }
    if (now) {
      const { model_id, device_id } = selection();
      if (model_id === now.agent_settings.model_id && device_id === now.agent_settings.device_id) rememberSelection(model);
      replaceTurn(chatId, before);
    } else redraw();
    App.showPopup?.(App.connectAccess?.unproven(App.connect.chat(chatId)?.device, code) || "Your computer couldn’t do that. Try again.");
    return false;
  }
  // The message never reached a model: nothing was chosen by it, and the
  // picker has the models it was for.
  function askedInVain(context) {
    const { undecided, agentTurnId, chatId } = context.metadata;
    if (undecided && !agentTurnId && context.basis) {
      context.basis = { ...context.basis, consensus: undecided.consensus, currentTurn: undecided };
      context.historyTurns = [...context.historyTurns.slice(0, -1), undecided];
      if (registry.isVisible(context.runId)) App.followup?.renderStoredTurns?.(context.historyTurns);
      replaceTurn(chatId || context.basis.chatId, undecided);
    }
    if (context.config.several && registry.isVisible(context.runId)) App.connectSeveral?.again(context.config.several, planRun(context));
  }
  // After a Stop the answers that were already there can still be taken: the
  // computer says so as soon as the others have ended.
  async function settleStopped(context) {
    for (const wait of [100, 300, 700, 1500, 3000, 5000]) {
      await new Promise(resolve => setTimeout(resolve, wait));
      const here = () => registry.isAuthCurrent(context) && context.status === "canceled" && registry.isVisible(context.runId);
      if (!here()) return;
      const result = await savedAnswer(context).catch(() => null);
      if (!here()) return;
      if (result?.ok && result.data?.turn) {
        if (result.data.turn.status === "completed") { acceptAnswer(context, result.data); registry.renderVisible(); }
        return;
      }
      if (result && result.data?.recovery_state !== "running") return;
    }
  }
  // Its model answers the next message too.
  function goOnWith(turn) {
    const { model_id, reasoning_effort, device_id } = turn.agent_settings;
    if (selectedIdentity()?.turnId !== turnIdOf(turn) || !App.connect.entry({ model_id, device_id })?.available) return;
    rememberSelection({ model_id, reasoning_effort, device_id });
    render();
  }
  const liveTurn = {
    owns(turn) {
      const panel = byId("agentAnswer"), ask = byId("threadAsk");
      return Boolean(pristine.ask && pristine.answer && panel && ask && !panel.hidden && !ask.hidden
        && panel.dataset.turnKey && panel.dataset.turnKey === App.followup?.turnKey?.(turn));
    },
    take(turn, chatId) {
      const panel = byId("agentAnswer"), ask = byId("threadAsk");
      const contract = new Set([pristine.ask, pristine.answer].flatMap(root => [root, ...root.querySelectorAll("[id]")]).map(el => el.id));
      // Its model icons stay with it (agent-delegation.js) and open its answers.
      App.agentDelegation?.release?.();
      const freshAsk = pristine.ask.cloneNode(true), freshPanel = pristine.answer.cloneNode(true);
      freshPanel.hidden = false;
      ask.replaceWith(freshAsk);
      panel.replaceWith(freshPanel);
      // Retry, "Choose another model" and "Recover saved answer" act on the
      // run on screen: the turn in the history keeps its words, not these
      // buttons (a saved failure there reads as one, thread-history.js).
      panel.querySelector("#agentAnswerErrorActions")?.remove();
      // The next request makes the offer to continue this answer obsolete.
      App.connectMore?.under(panel.querySelector("#agentAnswerBody"), null);
      // What was still to come no longer does: a new message takes its place.
      // Why it did not finish is one quiet line from now on, the same as after a reload.
      const card = panel.querySelector("#agentPlanCard"), error = panel.querySelector("#agentAnswerError");
      panel.querySelectorAll("#agentPlanCard :is(.plan-card-actions, .plan-card-offer, .plan-card-now)").forEach(part => part.remove());
      const shown = [card, error].find(part => part && !part.hidden), line = shown && App.followup.failureLine?.(turn);
      if (line) shown.replaceWith(line);
      panel.querySelector("#agentRecover")?.remove();
      // Only the newest turn's answers can be taken.
      panel.querySelectorAll(".several-take").forEach(button => button.remove());
      // The file list may arrive after the next message has already moved
      // this answer into history. Keep its slot addressable by turn.
      const resources = panel.querySelector("#agentAnswerResources");
      if (resources) {
        resources._answerBody = panel.querySelector("#agentAnswerBody");
        App.agentWorkspace?.renderTurnResources?.(resources, turn.turn_id || turn.id, turn.agent_activity);
      }
      const words = panel.querySelector("#agentAnswerBody");
      if (words?._reacts) words._reacts.older = true;
      for (const el of [ask, ...ask.querySelectorAll("[id]"), panel, ...panel.querySelectorAll("[id]")]) {
        if (contract.has(el.id)) el.removeAttribute("id");
      }
      ask.classList.add("thread-history-question");
      ask.querySelector(".thread-ask-text")?.classList.add("thread-history-question-text");
      // The newest message goes back into the field (syncAskEdit), one the
      // chat went on from needs a new chat (chat-branch.js).
      ask.querySelector(".thread-ask-edit")?.remove();
      if (panel.querySelector(".agent-branch-pill") && !ask.classList.contains("is-watch-run")) {
        App.chatBranch.pencil(ask.querySelector(".thread-ask-bubble"), turn.agent_settings?.dictated === true);
      }
      panel.classList.add("thread-history-answer");
      panel.removeAttribute("aria-label");
      delete panel.dataset.turnKey;
      const node = createElement("article");
      node.className = "thread-history-turn is-agent-turn";
      const turnId = String(turn.turn_id || turn.id || "").trim();
      if (turnId) node.dataset.turnId = turnId;
      node.dataset.turnKey = App.followup.turnKey(turn);
      // A Watch belongs to the chat: its pill stays under the newest answer.
      panel.querySelectorAll(".agent-watch-pill").forEach(pill => {
        const row = pill.closest(".agent-watch-pill-row");
        pill.remove();
        if (row && !row.children.length) row.remove();
      });
      // A Watch's quiet run folds with its neighbours, as a rebuilt history's
      // does; its message keeps its line and time, the saved turn's.
      App.followup.markWatchRun?.(ask, turn, chatId);
      App.modelSwitch?.ranOn(ask, turn.agent_settings, { turn });
      if (App.followup.quietWatchRun?.(turn)) node.classList.add("is-watch-quiet");
      node.append(ask, panel);
      return node;
    },
  };
  // Stopped by the person, the turn is saved in its chat (keepStoppedChat):
  // it can be sent again at once, as after a reload.
  const stoppedByHand = context => context?.status === "canceled" && Boolean(context.metadata.stoppedTurn) && !context.config.several;
  function project(context) {
    renderShell();
    const framed = projectFrame(context);
    const state = context.consensus;
    const running = registry.isExecuting(context.runId);
    const failure = state.error || state.completedTurn?.agent_failure || (stoppedByHand(context) ? { code: "cancelled" } : null);
    // A run on the user's own plan: nothing of consens is offered on it.
    const own = Boolean(planRun(context));
    if (own && !running) App.planReview?.sync(state.completedTurn);
    // The check of an own plan's answer goes on after its run, like the
    // reviewers after a hand-over (followReview).
    const following = context.metadata.reviewTail === true || (!running && state.completedTurn?.agent_review?.going === true);
    // A message refused before it started is back in the composer instead.
    const retry = !running && context.metadata.requestSent && !context.metadata.restoreDraft;
    // The streamed text is fixed once the review holds it as a version: from
    // then on it is shown in full, so an answer that ends in a table shows
    // the table while the reviewers still check it.
    const settled = running && !state.text && Boolean(state.streamText)
      && Boolean(context.metadata.agentReview?.versions?.some(version => version?.text === state.streamText));
    // Its checklists can be ticked once the answer is saved as a turn.
    const savedTurn = !running && state.completedTurn?.status === 'completed' ? state.completedTurn : null;
    App.taskChecks?.scope(mainAnswerBody(), { chatId: context.metadata.chatId,
      turnId: savedTurn ? savedTurn.id || savedTurn.turn_id : '', checked: savedTurn?.task_checks });
    const several = own && severalView(context, running);
    App.connectSeveral?.render(byId("agentAnswer"), several || null);
    const answer = state.text || state.streamText || "";
    const answerBody = mainAnswerBody();
    const answerReview = state.completedTurn?.agent_review || context.metadata.agentReview;
    // A retraction can be a hand-off to a progress note. Let the activity
    // take the paragraph before clearing the old answer in this same frame.
    const handoff = running && !several && !answer && !failure && answerBody?.firstChild
      && answerBody.dataset.renderMode === "stream" && byId("agentAnswerActivity")?.dataset.turn === context.runId;
    if (!handoff) renderAnswer(several ? "" : App.openQuestions?.shown(state.completedTurn, answer) ?? answer, failure ? failureNotice(failure,
      answerReview, running ? "" : answer,
      { retry, model: state.completedTurn?.agent_settings?.model_id || context.config.agentSettings?.model_id,
        device: planRun(context), unsent: Boolean(context.metadata.unsent),
        kept: Boolean(context.metadata.draftRestored && !context.metadata.threadOnly) })
      : (running ? "" : wrapUpNotice(state.completedTurn)),
      { streaming: running && !state.text && !settled, owner: context.runId, review: answerReview });
    // A finished turn is what the next message continues (setCompletedBasis).
    markLiveTurn(running ? null : state.completedTurn || context.metadata.stoppedTurn || null);
    // A message that never left (offline, refused before it started) is
    // back in the box and says so: no "Failed after 0s" above that line, nor
    // above the card of a used-up allowance or plan.
    const refused = state.completedTurn;
    const unsent = !running && ((context.status === "failed" && (!context.metadata.requestSent || context.metadata.spent))
      || Boolean(refused && !state.text && App.agentActivity?.spent(refused.agent_failure, refused.agent_activity)));
    const activity = activityHost(unsent ? `${context.runId}:unsent` : context.runId);
    // What the activity reads of the answer: whether there is one (its lines
    // give way, "Writing answer…") and whether it is the version the review
    // holds. New words alone change neither: drawing the whole activity again
    // for every 100 ms of streamed answer cost 120 ms a frame at 150 steps
    // on a slowed phone.
    const answerKey = `${Boolean(answer)}:${Boolean(answer.trim())}:${
      answerReview?.versions?.some(version => version?.text === answer) ? 1 : 0}`;
    const wordsOnly = paintOnly === context.runId && Boolean(activity?._agentActivity)
      && activity._answerKey === answerKey;
    if (activity && !unsent) activity._answerKey = answerKey;
    // With notes passed to the agent the head counts until the answer stood,
    // never the review after it (agent-activity.js savedDuration): a saved
    // turn that does not say when that was keeps this page's hand-over.
    const readyAt = (state.completedTurn?.agent_review || context.metadata.agentReview)?.audit?.feedback
      && !state.completedTurn?.agent_answer_fixed_at && context.finishedAt
      ? Math.max(0, context.finishedAt - context.startedAt) : null;
    if (!unsent && !wordsOnly) App.agentActivity?.render(activity, {
      elapsedMs: readyAt ?? App.agentActivity.savedDuration(state.completedTurn)
        ?? Math.max(0, (context.finishedAt || Date.now()) - context.startedAt),
      events: state.completedTurn?.agent_activity || context.metadata.agentActivity || [],
      usage: state.completedTurn?.agent_usage || context.metadata.agentUsage, running: registry.isExecuting(context.runId),
      responding: Boolean(answer.trim()),
      // A failed run whose turn was saved has ended well for the registry.
      status: !running && state.completedTurn?.status === 'failed' ? App.agentActivity.endOf(state.completedTurn) : running ? context.status : App.agentActivity?.outcome(context),
      truncated: state.completedTurn?.agent_reasoning_truncated,
      finishReason: state.completedTurn?.agent_finish_reason,
      review: state.completedTurn?.agent_review || context.metadata.agentReview,
      answerText: answer,
      streamBody: running && !several && !state.text && !settled ? answerBody : null,
      settings: state.completedTurn?.agent_settings || context.metadata.agentSettings,
      highlights: running ? App.agentDelegation?.liveHighlights?.(context.metadata.chatId, context.metadata.agentTurnId) : [],
      steering: running ? steeringOf(context) : { keys: context.metadata.noteKeys },
      reactions: context.metadata.reactions,
      reconnecting: context.metadata.reconnecting === true && context.metadata.offline === true,
      unreachable: context.metadata.unreachable === true,
      uploading: running ? uploadOf(context) : null,
      computer: own ? App.connect.deviceName(planRun(context)) : "",
      reviewEnded: !running && !following,
      // The review can change the answer after its last word.
      refines: context.metadata.findingsToAgent === true || (own && following),
      reviewLive: running || following,
      runId: context.runId,
    });
    if (handoff) renderAnswer("", "", { streaming: true, owner: context.runId, review: answerReview });
    // Evidence links and Copy belong to a finished answer. While the run
    // streams they are only cleared once, when this run takes over the view.
    // A checked answer shows its marks at once, even while the run still
    // finishes: waiting for the end of the run made them appear late.
    const liveReview = context.metadata.agentReview;
    const shownText = state.text || state.streamText || '';
    const fixed = running && Boolean(shownText.trim()) && Boolean(liveReview?.versions?.length);
    // The server announces the check of exactly the text on screen the moment
    // its last word stands (answer_check), before the review holds it as a
    // version: the check shows from then on. A text taken back or changed
    // since drops the announcement.
    if (context.metadata.answerCheckText && context.metadata.answerCheckText !== shownText) context.metadata.answerCheckText = null;
    const announced = running && !fixed && Boolean(shownText.trim()) && context.metadata.answerCheckText === shownText;
    // An answer nobody reviews (the account's setting) has only its actions
    // still to come under it, with the run's end seconds after the hand-over
    // (Copy, Watch and Share need the saved turn): its row waits for them,
    // so it stands once and as it stays.
    const unreviewed = (running || context.metadata.reviewTail === true)
      && App.agentReview?.unreviewedBySetting?.(answerReview) === true;
    const checking = !unreviewed && (announced || (fixed && ['required', 'running'].includes(liveReview.status)));
    setAnswerChecking(answerBody, checking);
    if (checking) context.metadata.revealMarks = true;
    // What stands under a fixed answer waits for its last word: the paced
    // text still brings it into view (stream-reveal.js settle). A row placed
    // now was pushed down by every line still to come, and the review,
    // writing its marks, set the rest of the text at once. The view is
    // projected again once the text stands (renderAnswerBody).
    const arriving = App.streamReveal?.pending?.(answerBody) === true;
    const waiting = arriving || unreviewed;
    const stands = !running && !waiting;
    // What stood there before this projection: the row, or the line whose
    // place it takes in the same frame (setAnswerChecking).
    const rowStood = Boolean(answerBody?._agentReview?.isConnected || answerBody?._checkStatus?.isConnected
      || answerBody?._copyPill?.isConnected);
    // The row under the fixed answer stands while the reviewers work, Notes
    // waiting and Sources already counted (agent-review.js renderAudit): the
    // end of the review changes a word, not the row.
    if ((!running || framed || fixed) && !waiting) {
      const live = running && !fixed;
      // `ended`: the run and the review that follows its hand-over are over.
      App.agentReview?.render(answerBody, live ? null : state.completedTurn?.agent_review || liveReview,
        { sources: state.completedTurn?.sources, events: live ? [] : state.completedTurn?.agent_activity || context.metadata.agentActivity,
          key: state.completedTurn?.id || context.runId, question: context.question, reveal: Boolean(context.metadata.revealMarks),
          liveId: context.metadata.offline || context.metadata.reconnecting ? null : context.runId,
          ended: !running && !following });
    }
    // A pasted text the Agent checked (turns saved before 2026-10-31): the
    // result card above the answer.
    App.passageCheck?.apply(answerBody, state.completedTurn?.agent_review || liveReview);
    // Memory changes appear as soon as Agent made them, not only at the end.
    App.agentMemory?.render(answerBody, { key: context.runId, running, plan: Boolean(planRun(context)),
      changes: state.completedTurn?.agent_memory || context.metadata.agentMemory || [] });
    App.agentMemory?.nudge(answerBody, { key: context.runId,
      finished: stands && state.completedTurn?.status === 'completed', memory: state.completedTurn?.agent_settings?.memory });
    // A Watch the Agent prepared: its card under the completed answer that points to it.
    // The user's own message carries no "Scheduled Watch run" line. One that
    // was sent for them says so from the start: its run may wait for their word.
    App.followup?.markWatchRun?.(byId('threadAsk'), state.completedTurn || context.metadata.watchRun || null, context.metadata.chatId);
    App.modelSwitch?.ranOn(byId('threadAsk'), state.completedTurn?.agent_settings || context.metadata.agentSettings, { live: true, turn: state.completedTurn, answers: running && Boolean(answer) });
    // Copy, the first of the answer's actions (answer-copy.js): whatever
    // answer stands once the run is over, a stopped one too; with Watch and
    // Share at the end of a review that may still correct a sentence.
    App.connectAccess?.changes(answerBody, running ? null : state.completedTurn);
    App.connectSeveral?.missing(answerBody, running ? null : state.completedTurn);
    App.answerCopy?.button?.(answerBody, { eligible: stands && state.completedTurn?.status !== 'pending'
      && Boolean(String(answerBody?.dataset.markdown || '').trim()) });
    App.planReview?.attach(answerBody, state.completedTurn, { eligible: own && stands && Boolean(String(answerBody?.dataset.markdown || '').trim()) });
    App.agentWatch?.render(answerBody, { key: context.runId,
      proposal: stands && state.completedTurn?.status === 'completed' ? state.completedTurn.agent_watch : null,
      chatId: context.metadata.chatId, turnId: state.completedTurn?.id || state.completedTurn?.turn_id });
    // The Watch pill on every finished answer (watch.js).
    // It is not the Agent offering one: a prepared Watch has its card
    // instead. The pill starts a Watch in this chat (watch-sheet.js): none
    // in a temporary chat, which keeps nothing; no share there either, it
    // keeps a copy for 30 days (the server refuses it too).
    App.watch?.answerButton?.(answerBody, { question: context.question, chatId: context.metadata.chatId,
      eligible: !own && stands && state.completedTurn?.status === 'completed' && !state.completedTurn?.agent_watch
        && context.config.temporary !== true });
    // Share beside it, for every finished answer (share-dialog.js).
    App.answerShare?.button?.(answerBody, { chatId: context.metadata.chatId, turnId: state.completedTurn?.id,
      question: context.question, turn: state.completedTurn,
      eligible: context.config.temporary !== true && stands && state.completedTurn?.status === 'completed'
        && Boolean(String(state.text || '').trim()) });
    // The chat goes on from here in a new one (chat-branch.js).
    App.chatBranch?.button?.(answerBody, { turnId: state.completedTurn?.id,
      eligible: App.chatBranch?.copies?.(context.metadata.chatId, state.completedTurn) && context.config.temporary !== true && stands && state.completedTurn?.status === 'completed' });
    App.reactions?.button(answerBody, { turnId: turnIdOf(state.completedTurn), eligible: stands && state.completedTurn?.status === 'completed' });
    // A settings change the Agent prepared: its card, applied with one click.
    // Keyed like the saved chat's view (chat:turn), so applying or dismissing
    // holds when the chat is opened again.
    App.agentSettings?.render(answerBody, {
      key: context.metadata.chatId && state.completedTurn?.id ? `${context.metadata.chatId}:${state.completedTurn.id}` : context.runId,
      proposal: stands && state.completedTurn?.status === 'completed' ? state.completedTurn.agent_settings_proposal : null });
    // A pull request the Agent prepared (agent-github.js), keyed the same way.
    App.agentGithub?.render(answerBody, {
      key: context.metadata.chatId && state.completedTurn?.id ? `${context.metadata.chatId}:${state.completedTurn.id}` : context.runId,
      proposal: stands && state.completedTurn?.status === 'completed' ? state.completedTurn.agent_pull_request : null,
      chatId: context.metadata.chatId, turnId: state.completedTurn?.id || state.completedTurn?.turn_id });
    // The row that waited (for the answer's last word, or for its actions)
    // comes into view quietly, once; where a row or "Reviewing the answer…"
    // stood, it takes that place without a fade.
    if (answerBody) {
      const row = !waiting && answerBody._rowAwaited && !rowStood
        ? [answerBody._agentReview, answerBody._copyPill?.closest('.agent-watch-pill-row')].find(node => node?.isConnected) : null;
      if (row) App.agentActivity?.reveal(row, { lift: false });
      answerBody._rowAwaited = waiting;
    }
    App.syncSendButtonRunning?.();
    syncAskEdit(running);
    if (!running) syncPendingReview();
    const delegated = context.metadata.delegation || state.completedTurn?.agent_settings?.policy?.delegation;
    // Before the server named the new turn, a chat whose activity panel is
    // open keeps it open, waiting (agent-delegation.js).
    // Every run writes a work log (admins only, agent-work-log.js).
    App.agentDelegation?.project(own ? null : delegated ? { chatId: context.metadata.chatId,
      turnId: state.completedTurn?.id || context.metadata.agentTurnId,
      usage: state.completedTurn?.agent_usage || context.metadata.agentUsage, running, workLog: true }
      : running ? { chatId: context.metadata.chatId || context.basis?.chatId, running: true } : null);
    App.connectPanel?.follow(own ? { chat: context.metadata.chatId || context.basis?.chatId, key: context.runId, running,
      past: () => [...(context.basis?.historyTurns || []), context.basis?.currentTurn],
      turn: running ? null : state.completedTurn, balance: context.metadata.agentSettings?.balance, events: context.metadata.agentActivity } : null);
    App.planBar?.follow({ key: context.runId, running, events: context.metadata.agentActivity, waiting: Boolean(openHold(context)) });
    App.helperBar?.follow(own ? { key: context.runId, running, device: planRun(context), events: context.metadata.agentActivity,
      away: context.metadata.reconnecting === true && context.metadata.offline === true } : null);
  }
  // A refusal's sentence (the server's {error, code}), or one of ours; never
  // the engine's words (App.userError, app-text.js).
  function apiError(data) {
    return App.userError(data && typeof data === "object" ? data : String(data || ""),
      { fallback: "The answer couldn’t be completed. Try again." });
  }
  function acceptAnswer(context, data) {
    const choice = taken.get(data.turn_id);
    if (choice && App.connectSeveral?.undecided(data.turn)) data = { ...data, turn: choice, response: choice.consensus };
    const turn = { ...data.turn, turn_id: data.turn_id };
    context.metadata.resourcesSeen = true;
    // Both lists hold the chat on screen; a run that ends behind another chat
    // would swap that chat's files and actions for its own. Coming back to
    // this chat loads them anyway.
    const shown = registry.isVisible(context.runId);
    if (shown) App.agentWorkspace?.refresh(data.chat_id, true);
    const own = Boolean(planRun(context));
    if (!own) App.agentGoogle?.noteGoogleData?.(data.chat_id, data.google_data === true, data.google_consent === true);
    if (!own) App.agentMcp?.remember(data.chat_id, data.mcp_servers);
    if (shown && !own) App.agentGoogle?.refreshActions?.(data.chat_id, true);
    // A final/recovery snapshot may omit earlier progress. Keep confirmed live
    // entries, while the saved snapshot remains authoritative for matching IDs.
    const activity = new Map((context.metadata.agentActivity || []).map(item => [item.id, { ...item }]));
    for (const item of turn.agent_activity || []) activity.set(item.id, { ...activity.get(item.id), ...item });
    if (activity.size) turn.agent_activity = [...activity.values()];
    // Waiting messages the run read: also those only the saved turn names (a
    // turn followed after its live frames were gone), never sent again.
    for (const item of turn.agent_activity || []) delivered(context, item);
    reconcilePaused(data.chat_id, turn);
    if (own) App.planReview?.finished(turn, { lineup: context.metadata.lineup });
    context.consensus.text = context.consensus.streamText = data.response;
    context.consensus.status = "complete";
    context.consensus.completedTurn = turn;
    context.consensus.error = turn.status === "failed" ? { ...turn.agent_failure, message: turn.agent_failure?.error || "This saved answer is incomplete. The response did not finish successfully." } : null;
    context.bookmark.status = "succeeded";
    context.persistence.consensusWrite = true;
    context.metadata.recoverable = false;
    context.phase = "done";
    const conversation = { runId: context.runId, auth: context.auth, bookmarkId: context.bookmark.id,
      chatId: data.chat_id, turnId: data.turn_id };
    window.acceptPersistedConsensusBookmark?.(data.bookmark_meta, conversation);
    // The answer and the basis for the next message belong to one
    // frame. Keep both registry events, with one layout for their result.
    registry.batch(() => {
      if (registry.isExecuting(context.runId)) registry.setStatus(context.runId, 'succeeded');
      else {
        // Only an explicit server-confirmed recovery may replace terminal state.
        registry.update(context.runId, run => { run.status = 'succeeded'; run.error = null; run.finishedAt = Date.now(); });
      }
      registry.setCompletedBasis(context.runId, {
        ...conversation, executionMode: "agent", question: context.question, consensus: data.response,
        currentTurn: turn, historyTurns: context.historyTurns, title: context.bookmark.title,
        // The next message stays in the temporary chat (temporary-chat.js).
        temporary: context.config.temporary === true || data.temporary === true,
      });
    });
    const late = context.metadata.lateReview;
    if (late) {
      context.metadata.lateReview = null;
      reviewArrived(context, late.review, late.turn);
    }
    if (choice && shown) goOnWith(turn);
  }
  // What the server or the user's computer has of this message, never asked a second time.
  async function savedAnswer(context, signal) {
    const settings = context.config.agentSettings;
    const token = await window.auth.currentUser.getIdToken();
    if (!registry.isAuthCurrent(context) || signal?.aborted) throw new DOMException('Account changed', 'AbortError');
    return window.streamSSERequest('/agent', {
      chat_id: context.metadata.chatId, question: context.question, client_request_id: context.requestIdentity,
      bookmark_id: context.bookmark.id, recover_only: true, model_id: settings.model_id,
      reasoning_effort: settings.reasoning_effort || 'default',
      comparison_models: context.config.comparisonModels ?? null,
      file_ids: context.metadata.fileIds || [],
      google_selection: context.config.googleSelection || null,
      google_data_consent: context.config.googleDataConsent === true,
    }, signal, {}, { headers: { Authorization: `Bearer ${token}` } });
  }
  // `unasked`: a Stop that arrived late asks by itself (stopOnServer) and
  // leaves the reader where they are.
  async function recoverAnswer(context, { unasked = false } = {}) {
    if (!context || !registry.isAuthCurrent(context) || !['failed', 'canceled'].includes(context.status)
        || !context.metadata.requestSent || context.metadata.recoverable === false || context.metadata.recovering) return;
    let action;
    try {
      action = registry.beginAction({ key: 'agent-recovery', ownerRunId: context.runId, bookmarkId: context.bookmark.id });
      context.metadata.recovering = true;
      if (unasked) registry.renderVisible();
      else registry.show(context.runId);
      const result = await App.withRequestDeadline(signal => savedAnswer(context, signal), { signal: action.controller.signal });
      if (!registry.isAuthCurrent(context) || action.controller.signal.aborted) return;
      receiveBudget(result.data?.token_budget, context.auth.uid);
      const recoverable = result.data?.recoverable ?? result.data?.detail?.recoverable;
      if (typeof recoverable === 'boolean') context.metadata.recoverable = recoverable;
      context.metadata.recoveryState = result.data?.recovery_state;
      if (!result.ok || !result.data?.turn) throw new Error(apiError(result.data));
      acceptAnswer(context, result.data);
    } catch (error) {
      if (action?.controller.signal.aborted || !registry.isAuthCurrent(context)) return;
      App.showPopup?.(App.userError(error, { fallback: "The saved answer couldn’t be loaded. Try again." }));
    } finally {
      context.metadata.recovering = false;
      if (action) registry.finishAction(action.actionId);
      if (registry.isAuthCurrent(context)) registry.renderVisible();
    }
  }
  function comparisonSelection() {
    return Object.fromEntries((App.modelPrefs || [])
      .filter(pref => byId(pref.checkId)?.checked)
      .map(pref => [pref.provider, byId(pref.selectId)?.value]));
  }
  // The comparison models review the agent's work. None is a message nobody
  // checks ("No cross-check", agent_comparison.comparison_selection).
  function comparisonLimit() { return Number(App.maxRunFamilies) > 0 ? Number(App.maxRunFamilies) : 6; }
  function comparisonRequirement(suffix) {
    const limit = comparisonLimit();
    return suffix === 'send' ? `Select at most ${limit} reviewers to send your message.`
      : `Select at most ${limit} reviewers before sending.`;
  }
  function hasValidComparisonSelection(value = comparisonSelection()) {
    const models = Object.values(value);
    return models.length <= comparisonLimit() && models.every(id => typeof id === 'string' && id.trim());
  }
  // No network, or the chat's computer is away: a message waits in this browser (connect-outbox.js).
  const waitsHere = picked => !moving() && App.connectOutbox?.takes(picked, openChat()) === true && !selectedIdentity()?.temporary
    && (isPlanId(picked?.model_id) || !App.agentGoogle?.selection?.());
  // What is said then, though nothing stands in the way of Send.
  function waitNotice() {
    const picked = catalogStatus === 'ready' ? selection() : null;
    if (!isPlanId(picked?.model_id) || !waitsHere(picked)) return null;
    const { field } = App.connect.sendBlocker(picked) || {};
    return field && { field, message: `${field} ${App.t('Your message goes out when it is back.')}` };
  }
  // Nothing stands in the way of Send here either (connect-access.js `ahead`).
  function approvalNotice() {
    const picked = !nextChat() && catalogStatus === 'ready' ? selection() : null;
    return isPlanId(picked?.model_id) ? App.connectAccess?.early?.(picked.device_id) || null : null;
  }
  const cardShown = () => {
    const card = byId("agentPlanCard");
    return Boolean(card && !card.hidden && !card.closest("[hidden]") && (openChat() || registry.visible()));
  };
  // Today's allowance is empty: said before a message is sent for nothing. It does
  // not hold Send up, the server knows better than this page.
  function allowanceNotice() {
    const picked = catalogStatus === "ready" ? selection() : null;
    const view = picked && !isPlanId(picked.model_id) ? App.tokenBudget?.view?.() : null;
    const day = App.tokenBudget?.current?.()?.day;
    if (view?.state !== "out" || view.stale || (day && day !== new Date().toISOString().slice(0, 10)) || cardShown()) return null;
    const ready = App.connect?.firstReady();
    return { message: App.t("Today’s allowance is used up. It is full again at {time}.", { time: resetTime() }),
      ...(ready ? { action: `turn:${ready.plan}`, label: App.t("Ask {provider}", { provider: App.connect.PROVIDERS[ready.plan].name }) } : { action: "limits", label: "Limits" }) };
  }
  // What a plan's chat cannot take along is said before it is sent, never
  // left out quietly.
  function planBlocker(picked) {
    const basis = selectedIdentity();
    if (App.connect.isDamaged?.(openChat())) return { message: 'A file of this chat is damaged on your computer. You can read or delete it, but not continue it.' };
    const blocker = waitsHere(picked) ? null : App.connect.sendBlocker(picked);
    // Under an answer that ended at the limit its card says it; else it stands below the field from the start.
    if (blocker?.limited && !cardShown()) return { ...blocker, field: "" };
    if (blocker) return blocker;
    if (basis && (!basis.chatId || basis.continuationUnavailable)) return { message: cannotContinue(basis) };
    const leave = { action: 'choose-model', label: 'Choose another model' };
    if (App.agentGoogle?.selection?.()) return { message: 'Your own plan can’t read your Google data here.', ...leave };
    const large = (window.pendingAttachments || []).find(file => Number(file?.size) > App.connect.FILE_LIMIT);
    if (large) return { message: App.t('{name} is too large for your computer. The limit is 5 MB per file.', { name: large.name }) };
    return null;
  }
  const cannotContinue = basis => App.bookmarkUi?.withoutMessages?.(basis.bookmarkId)
    ? 'The messages of this chat are gone, so it can’t be continued. Start a new chat.' : 'Reopen this saved chat before continuing.';
  function sendBlocker() {
    if (!canUse()) return { message: 'Log in to use Agent.' };
    const picked = catalogStatus === 'ready' ? selection() : null;
    if (isPlanId(picked?.model_id)) return planBlocker(picked);
    if (catalogStatus === 'failed') return { message: 'Chat models could not be loaded. Retry to continue.' };
    if (catalogStatus !== 'ready') return { message: 'Loading chat models… You can already write your message.', loading: true };
    if (!catalog.models.some(model => model.available !== false)) {
      return { message: 'No chat models are available right now. Try reloading the model list.', action: 'reload', label: 'Reload models' };
    }
    if (!hasValidComparisonSelection()) {
      return { message: comparisonRequirement('send'), action: 'compare', label: 'Choose models' };
    }
    const basis = selectedIdentity();
    if (basis && (!basis.chatId || basis.continuationUnavailable)) return { message: cannotContinue(basis) };
    // Google data needs the chat's consent (agent-google.js owns the rules).
    try {
      const google = App.agentGoogle?.blocker?.();
      if (google?.message) return google;
    } catch (_) { /* A Google state error never blocks a non-Google message. */ }
    return null;
  }
  // "2 items need your review" after a run left external writes waiting.
  function pendingReviewCount() {
    const context = registry.visible();
    const basis = selectedIdentity();
    const chatId = context?.metadata.chatId || basis?.chatId;
    if (!chatId || selectedMode() !== 'agent' || (context && registry.isExecuting(context.runId))) return 0;
    const count = Number(App.agentGoogle?.pendingCount?.(chatId));
    return Number.isInteger(count) && count > 0 ? count : 0;
  }
  let pendingTitle = 0;
  function syncPendingReview() {
    const count = pendingReviewCount();
    const notice = byId('agentReviewNotice');
    if (notice) {
      notice.hidden = !count;
      const text = !count ? '' : count === 1 ? '1 item needs your review' : `${count} items need your review`;
      const message = byId('agentReviewMessage');
      if (message && message.textContent !== window.App.t(text)) message.textContent = text;
    }
    // Bookmark dot and tab title follow the conversation on screen.
    const context = registry.visible();
    const basis = selectedIdentity();
    const bookmarkId = context?.bookmark.id || basis?.bookmarkId;
    document.querySelectorAll('.bookmark.needs-review').forEach(row => {
      if (count && row.dataset.id === bookmarkId) return;
      row.classList.remove('needs-review');
      if (row.title === window.App.t('Needs review')) row.removeAttribute('title');
    });
    if (count && bookmarkId) {
      document.querySelectorAll(`.bookmark[data-id="${cssId(bookmarkId)}"]`).forEach(row => {
        row.classList.add('needs-review');
        if (!row.title) row.title = 'Needs review';
      });
    }
    const title = document.title.replace(/^\(\d+\) /, '');
    if (count !== pendingTitle || /^\(\d+\) /.test(document.title) !== Boolean(count)) {
      document.title = count ? `(${count}) ${title}` : title;
      pendingTitle = count;
    }
  }
  function revealPendingReview() {
    const card = document.querySelector('.agent-action-card[data-status="pending"]') || document.querySelector('.agent-action-card');
    if (!card) return false;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    const target = card.querySelector('input[type=checkbox]:not(:disabled), button:not(:disabled)') || card;
    if (target === card && !card.hasAttribute('tabindex')) card.tabIndex = -1;
    target.focus({ preventScroll: true });
    return true;
  }
  // Shortcuts named by a composer notice or an answer error. Google actions
  // belong to agent-google.js and stay optional.
  function runNoticeAction(action, { follow } = {}) {
    if (action === 'compare') App.openModelPicker?.(byId('consensusModelDropdown'));
    else if (action === 'choose-model') {
      App.composer?.expand?.();
      App.openModelPicker?.(byId('agentModelDropdown'), { level: 'models' });
    } else if (action === 'google-consent') App.agentGoogle?.consent?.(true);
    else if (action === 'google-open') App.agentGoogle?.open?.();
    else if (action === 'reload') { catalogStatus = 'idle'; render(); }
    else if (action?.startsWith('turn:')) turnTo(action.slice('turn:'.length));
    else if (action === 'limits') App.usageLimit?.openLimits();
    else if (action === 'retry') retryFailed();
    else if (action?.startsWith('send-with:')) sendWith(action.slice('send-with:'.length));
    else if (action === 'continue') continueWork(follow);
    else if (action === 'later') App.planLater.order(openChat(), registry.getSelectedConversationBasis()?.turnId);
    else if (action === 'always-later') App.planLater.always(App.connect.chat(openChat())?.device, true);
    else if (action === 'not-later') App.planLater.drop(openChat());
    else if (action === 'status-retry') App.retryAccountStatus?.();
    else if (action === 'ask-consens') askConsens();
    else if (action === 'backups') App.connectStrain?.saved();
    else if (action?.startsWith('ask-plan:')) askPlan(action.slice('ask-plan:'.length));
    else if (action === 'plans-reload') App.connect?.load?.({ force: true });
    else if (action === 'new-chat') anotherChat();
    else if (action === 'new-chat-folder') {
      anotherChat();
      App.connectAccess?.open();
    }
    else if (action === 'handoff') {
      const basis = registry.getSelectedConversationBasis(), away = moving();
      const draft = questionField()?.value || "", selected = messageFiles(openChat());
      if (selected === null) App.showPopup?.(checkPausedFiles);
      else if (away && basis) App.handoffGate.prepare(basis, away, App.quote?.compose?.(draft, selected?.originals) ?? draft, null, selected?.originals ?? originalsInTray(), route, true);
    }
    else if (action === 'access') App.connectAccess?.open();
    else if (action === 'access-folders') App.connectAccess?.open('folders');
    else if (action === 'access-reload') App.connectAccess?.reload();
    else if (action === 'own-copy' || action === 'work-direct') {
      App.connectAccess?.setCopy(action === 'own-copy');
      syncComposer();
      // A refused message stands in the field again and goes out from there.
      const { draftRestored, threadOnly: beside } = registry.visible()?.metadata || {};
      if (draftRestored && !beside && questionField()?.value.trim()) send(); else retryFailed();
    }
    else if (action === 'approve') App.connectAccess?.approve();
    else if (action === 'approve-ahead') App.connectAccess?.approveAhead();
    else if (action === 'connect-update') App.connectSetup?.update?.(chatSide() || selection().device_id);
    else if (action === 'switch-account') App.connectSetup?.switchAccount?.(chatSide() || selection().device_id);
    else if (action?.startsWith('connect:')) {
      App.connectSetup?.open?.({ plan: action.slice('connect:'.length), device: chatSide() || selection().device_id || "" });
    }
    window.updateQuestionInputAccess?.();
  }
  // Retry sends the failed message again, as a new turn in the same chat,
  // with its files and the model now selected (so a busy model can be swapped).
  const shownPlans = () => App.connect?.devices?.();
  async function retryFailed() {
    const shown = shownPlans();
    const context = registry.visible();
    if (chatSide() && !App.connect.fresh()) {
      // Two reopened chats both have a null visible run. The same chat
      // can also gain a new last turn while the plan list is in flight.
      const target = () => {
        const { chatId, turnId } = selectedIdentity() || {};
        return JSON.stringify([registry.intent(), chatId, turnId, selection(), window.auth?.currentUser?.uid]);
      };
      const clicked = target();
      await App.connect.load({ force: true });
      if (registry.visible() !== context || target() !== clicked) return;
      if (!App.connect.fresh()) return App.toast?.({ message: "Couldn’t refresh your plans. Try again." });
      const blocker = App.connect.sendBlocker(selection());
      if (blocker) return App.toast?.({ message: blocker.message });
    }
    if (context?.config.executionMode === 'agent' && ['failed', 'canceled'].includes(context.status) && !stoppedByHand(context)) {
      return send(null, { shown, retry: {
        runId: context.runId, question: context.question, basis: context.basis,
        temporaryToken: context.metadata.temporaryToken || "",
        chatId: context.metadata.requestSent ? context.metadata.chatId : null,
        unopened: context.metadata.agentTurnId ? null : context.metadata.unopened,
        bookmarkId: context.metadata.requestSent ? context.bookmark.id : null,
        fileIds: context.metadata.fileIds || [], attachmentMeta: context.attachmentMeta || [],
        dictated: context.metadata.spoken?.length > 0, answers: context.metadata.answers,
        googleSelection: context.config.googleSelection || null, googleDataConsent: context.config.googleDataConsent === true,
        projectId: context.config.projectId || null, coordinates: context.config.coordinates === true, mcpServers: context.config.mcpServers,
        replaces: context.metadata.requestSent && context.metadata.agentTurnId || context.metadata.replaces || "",
      } });
    }
    // A saved failed turn (reopened chat, or a run that ended with a saved
    // failure) is retried as the next message of that chat.
    if (context && registry.isExecuting(context.runId)) return;
    const basis = registry.getSelectedConversationBasis();
    const turn = basis?.currentTurn;
    if (!basis?.chatId || turn?.status !== 'failed') return;
    if (turn.agent_settings?.several) App.connectSeveral?.again(turn.agent_settings.several, turn.agent_settings.device_id);
    return send(null, { shown, retry: {
      question: basis.question, basis, chatId: basis.chatId, bookmarkId: basis.bookmarkId,
      fileIds: turn.agent_settings?.file_ids || [], attachmentMeta: turn.attachments || [], dictated: turn.agent_settings?.dictated === true, answers: turn.agent_settings?.answers,
      googleSelection: turn.agent_settings?.google_selection || null, googleDataConsent: App.agentGoogle?.consent?.() === true,
      replaces: basis.turnId,
      // Stopped on this page, it still knows what the message went out with.
      ...(stoppedByHand(context) ? { fileIds: context.metadata.fileIds || [], googleSelection: context.config.googleSelection || null,
        googleDataConsent: context.config.googleDataConsent === true, mcpServers: context.config.mcpServers } : {}),
    } });
  }
  // The chat's next message, in the reader's words: what the answer they took
  // changed lies beside their project, and only the AI writes there
  // (docs/connect.md, "Kopien eines Projekts"). It goes to one model, however
  // many are chosen beside the field: several would only make copies again.
  const bringing = new Set();
  async function bringOver(question, turnId, forChat = "") {
    const chatId = selectedIdentity()?.chatId;
    // Asked for in a chat that is no longer the open one.
    if (forChat && forChat !== chatId) {
      App.showPopup?.("Another chat is open now. Go back to the one you meant and try again.");
      return;
    }
    const busy = () => {
      const context = registry.visible();
      return context && registry.isExecuting(context.runId);
    };
    if (busy() || bringing.has(chatId)) {
      App.showPopup?.("This works once the running answer is finished.");
      return;
    }
    const shown = shownPlans();
    bringing.add(chatId);
    try {
      // This answer's own choice, and one under way in the chat's newest turn: the message would go on without it.
      for (const id of [turnId, selectedIdentity()?.turnId]) {
        const choice = taking.get(id);
        if (choice && !(await madeUp(choice))) return;
      }
      const basis = registry.getSelectedConversationBasis();
      if (busy() || taking.has(basis?.turnId) || !basis?.chatId || basis.chatId !== chatId || basis.continuationUnavailable) return;
      stay();
      await send(null, { shown, retry: {
        question, basis, chatId, bookmarkId: basis.bookmarkId, alone: true,
        fileIds: [], attachmentMeta: [], googleSelection: null, googleDataConsent: App.agentGoogle?.consent?.() === true,
      } });
    } finally { bringing.delete(chatId); }
  }
  // Continue under an answer that ended at a limit of its message
  // (wrapUpNotice): the chat's next message, in the reader's language. The
  // agent reads the answer it wrote and, after work in the workspace, the
  // record of what that response did (agent_compaction.work_record).
  // On the user's own plan its computer takes the cut-off answer up again,
  // helpers included (docs/connect.md, "Weiter nach einem Abbruch").
  // What the chat's own computer or workspace is asked for: a model of the
  // other side picked meanwhile knows nothing of it.
  function stay() {
    if (!moving()) return;
    selections.delete(selectionKey());
    render();
  }
  const cutOff = () => registry.getSelectedConversationBasis()?.currentTurn?.agent_failure?.resumable === true;
  function continueWork(follow) {
    const context = registry.visible();
    if (context && registry.isExecuting(context.runId)) return;
    const basis = registry.getSelectedConversationBasis();
    if (!basis?.chatId || basis.continuationUnavailable) return;
    // Work that broke off goes on with the calendar and mail its message had.
    return send(null, { retry: {
      question: App.t("Continue."), resume: cutOff(), follow, basis, chatId: basis.chatId, bookmarkId: basis.bookmarkId,
      fileIds: [], attachmentMeta: [], googleSelection: cutOff() && basis.currentTurn.agent_settings?.google_selection || null, googleDataConsent: App.agentGoogle?.consent?.() === true,
    } });
  }
  // Handing the workspace's browser back with its button (workspace-view.js,
  // "consensio:workspace-handback") means the user expects the agent to go
  // on. A run that waits for them (ask_user, a takeover) goes
  // on by itself. Otherwise the chat on screen gets "Done in the browser." as
  // their next message: at once, or once its running message has succeeded,
  // unless that message used the workspace after the hand-back. Closing the
  // view or a lapsed takeover hands back without a word.
  // The run it concerns may be another chat's than the one on screen: the
  // workspace serves one chat at a time (agent_workspace.claim), the one
  // whose running message used it.
  const WORKSPACE_TOOL = /^(vm_|browser$|ask_user$|request_domain$|github_)/;
  const usedWorkspace = (items = []) => items.some(item => item?.kind === "tool" && WORKSPACE_TOOL.test(String(item.name || "")));
  let handback = null;
  function continueAfterHandback(event) {
    // The browser was the cloud computer's of a chat on the user's own (connect-cloud.js).
    if (!looksAgent() || event?.detail?.errand) return;
    const context = registry.visible();
    const running = registry.list().filter(run => registry.isExecuting(run.runId) && registry.isAuthCurrent(run));
    if (running.some(run => ["browser", "takeover"].includes(openHold(run)?.ask))) return;
    // The run that used the workspace first, the visible one among them;
    // a visible run that never touched it only when none did.
    const visibleRun = context && registry.isExecuting(context.runId) ? context : null;
    const owner = [visibleRun, ...running].find(run => run && usedWorkspace(run.metadata.agentActivity)) || visibleRun;
    if (owner) {
      handback = { runId: owner.runId, seen: (owner.metadata.agentActivity || []).length };
      return;
    }
    handback = null;
    sendHandback();
  }
  // "Start again" on the card of an app whose process has ended
  // (agent-activity.js appCard): the user's next message in the chat on
  // screen asks the agent for it, unless a message runs there already.
  function restartApp() {
    if (!looksAgent()) return;
    const context = registry.visible();
    if (context && registry.isExecuting(context.runId)) return;
    const basis = registry.getSelectedConversationBasis();
    if (!basis?.chatId || basis.continuationUnavailable) return;
    stay();
    return send(null, { retry: {
      question: App.t("Start the app again."), basis, chatId: basis.chatId, bookmarkId: basis.bookmarkId,
      fileIds: [], attachmentMeta: [], googleSelection: null, googleDataConsent: App.agentGoogle?.consent?.() === true,
    } });
  }
  function sendHandback() {
    const basis = registry.getSelectedConversationBasis();
    if (!basis?.chatId || basis.continuationUnavailable) return;
    stay();
    return send(null, { retry: {
      question: App.t("Done in the browser."), basis, chatId: basis.chatId, bookmarkId: basis.bookmarkId,
      fileIds: [], attachmentMeta: [], googleSelection: null, googleDataConsent: App.agentGoogle?.consent?.() === true,
    } });
  }
  // A run that failed with part of an answer saved counts as "succeeded".
  // Nothing goes out after it by itself: a limit that is used up would be asked again.
  const hasAnswered = context => context?.status === "succeeded" && context.consensus.completedTurn?.status !== "failed";
  function settleHandback() {
    if (!handback || registry.isExecuting(handback.runId)) return;
    const { runId, seen } = handback;
    handback = null;
    const context = registry.get(runId);
    const later = (context?.metadata.agentActivity || []).slice(seen);
    // A message the user typed meanwhile goes out instead (flushQueue): their
    // own words say more. A hand-back sent first would leave the waiting
    // message to find a response running, and it would be lost.
    if (!hasAnswered(context) || registry.visible()?.runId !== runId || queueOf(context).length || context.metadata.nextPaused
        || usedWorkspace(later)) return;
    // After the run's own completion code: its saved turn becomes the chat's
    // basis first. A message that went out meanwhile is the next one.
    setTimeout(() => { if (!registry.isExecuting(registry.visible()?.runId)) sendHandback(); }, 0);
  }
  // No byte for 45 s does not prove that a run died: some networks (company
  // proxies, virus scanners) hold an event stream back until it ends. Ask the
  // server instead. A saved answer or failure ends the wait; a run that is
  // still going keeps it open; twice no answer at all gives up.
  async function checkStalledRun(context, body, headers, stall) {
    if (!registry.isAuthCurrent(context)) return undefined;
    let result = null;
    try {
      result = await App.withRequestDeadline(signal => window.streamSSERequest('/agent', { ...body, recover_only: true },
        signal, {}, { headers }), { timeoutMs: 15000 });
    } catch (_) { /* counted below */ }
    if (result?.data?.turn) return result;
    if (result?.data?.recovery_state === 'running') { stall.misses = 0; return undefined; }
    if (++stall.misses >= 2) throw Object.assign(new Error('The connection is taking too long. Try again.'), { name: 'TimeoutError' });
    return undefined;
  }
  function syncComposer() {
    renderQueue();
    renderHold();
    const agent = selectedMode() === 'agent';
    const running = registry.isExecuting(registry.visible()?.runId);
    // Nothing stands in a guest's way: Send asks for the login (composer-invite.js).
    const blocker = guest() ? null : running ? agent && movingNotice() : agent ? sendBlocker() || waitNotice() || movingNotice() || approvalNotice() || allowanceNotice() : expectingAgent() ? accessBlocker() : null;
    App.nextMessage?.free(agent && !running && !blocker);
    const notice = byId('agentComposerNotice');
    const message = byId('agentComposerMessage');
    const action = byId('agentComposerAction');
    let quiet = false;
    clearTimeout(loadingNoticeTimer);
    if (blocker?.loading) {
      if (!loadingNoticeSince) loadingNoticeSince = performance.now();
      const wait = LOADING_NOTICE_DELAY_MS - (performance.now() - loadingNoticeSince);
      if (wait > 0) { quiet = true; loadingNoticeTimer = setTimeout(syncComposer, wait); }
    } else loadingNoticeSince = 0;
    if (notice) {
      notice.hidden = !blocker || quiet;
      notice.toggleAttribute('data-in-field', Boolean(blocker?.field));
      notice.toggleAttribute('data-two', Boolean(blocker?.also));
    }
    if (message && message.textContent !== window.App.t(blocker?.message || '')) message.textContent = blocker?.message || '';
    if (action) {
      action.hidden = !blocker?.action;
      action.textContent = blocker?.label || '';
      action.dataset.action = blocker?.action || '';
    }
    const also = byId('agentComposerAlso');
    if (also) {
      also.hidden = !blocker?.also;
      also.textContent = blocker?.also?.label || '';
      also.dataset.action = blocker?.also?.action || '';
    }
    const input = questionField();
    if (!input) return;
    const descriptions = new Set((input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
    descriptions.delete('agentComposerMessage');
    if (blocker) descriptions.add('agentComposerMessage');
    if (descriptions.size) input.setAttribute('aria-describedby', [...descriptions].join(' '));
    else input.removeAttribute('aria-describedby');
    // Until access is known, a session expected in Agent keeps Agent's words
    // (seeded before the first paint in app-bootstrap.js), as the greeting does.
    if (!looksAgent() || window.userCanAskQuestions?.() === false) return;
    const basis = selectedIdentity();
    // While a card waits above it, the field says what it does now: words go
    // to the agent with the card's answer (steer), or, for a key, into the
    // card's key field. Short enough for a phone beside the reviewers
    // ("Write your next message…" ended mid-word). A new chat has the words of every empty field (App.askPlaceholder).
    const passage = running ? 0 : App.quote?.askedNumber?.() || 0;
    input.placeholder = blocker?.field ? blocker.field : registry.opening() ? 'Ask a follow-up'
      : passage ? App.t('Ask about passage {number}', { number: passage })
      : document.body.classList.contains('is-project-field') && App.chatProjects?.handsOut?.(basis?.bookmarkId) && !openHold(registry.visible()) ? 'Message the project chat…'
      : running ? runningPlaceholder(openHold(registry.visible())) : basis?.chatId && !basis.continuationUnavailable
      ? App.chatProjects?.handsOut?.(basis.bookmarkId) ? 'What should get done?' : 'Ask a follow-up'
      : document.body.classList.contains('is-project-new') ? 'What is it about?' : App.chatProjects?.fixes() ? 'What should get done?' : App.temporaryChat?.armed?.() ? 'Ask in a temporary chat'
        : App.askPlaceholder?.() ?? input.placeholder;
  }
  function runningPlaceholder(hold) {
    return hold?.ask === 'secret' ? 'Paste the key above' : hold ? 'Or write to the agent…' : 'Message the agent…';
  }
  // A message the server refused before starting leaves no sidebar entry:
  // a new chat's run row disappears, a follow-up's row returns to its saved chat.
  // Only a new chat's message whose words did not come back into the field
  // (another chat was open, or a newer draft stood there) keeps its row:
  // nothing else leads back to them.
  // `moved`: its words wait somewhere else already.
  function releaseRunRow(context, { moved = false } = {}) {
    if (moved && !context.basis?.bookmarkId) context.bookmark.released = true;
    else if (!context.basis?.bookmarkId) {
      if (!registry.onScreen(context.runId) && !context.metadata.resumed && !context.config.temporary) return;
      // Its words first: with the row its field becomes the new chat's, where
      // another draft may wait.
      if (!context.metadata.resumed && restoreUnsentDraft(context) === false) return;
      context.bookmark.released = true;
    }
    context.bookmark.uiReady = true; // run-view.ensureRunRow must not recreate the row
    const row = document.querySelector(`.bookmark.run-entry[data-run-id="${cssId(context.runId)}"]`);
    if (!row) return;
    if (context.basis?.bookmarkId && App.bookmarkUi?.replacePendingBookmarkWithReady) {
      App.bookmarkUi.replacePendingBookmarkWithReady(context.basis.bookmarkMeta?.id ? context.basis.bookmarkMeta
        : { id: context.basis.bookmarkId, title: context.basis.title || context.basis.question }, context.runId);
    } else row.remove();
  }
  const draftTools = ({ config }) => config.mcpServers && { ids: config.mcpServers, temporary: config.temporary };
  // A message that was not sent goes back to its chat (composer-drafts.js),
  // with its quotation and its files. Beside a newer draft in the field its
  // words stay in the thread, where the pencil still brings them back (then
  // false, ``threadOnly``); its files have no other place than the field.
  const pausedUploads = new WeakMap();
  // Only for putting a refused upload back. The upload itself never sees the unmarked image.
  const markedUploads = new WeakMap();
  function restoreUploadErrors(originals, payload) {
    originals?.forEach((file, i) => {
      if (payload[i]?.error) file.error = payload[i].error;
      else delete file.error;
    });
  }
  function restoreUnsentDraft(context) {
    if ((context.metadata.requestSent && !context.metadata.restoreDraft) || context.metadata.draftRestored
        || !registry.isAuthCurrent(context)) return;
    context.metadata.draftRestored = true;
    const originals = markedUploads.get(context);
    // The upload clears context.attachments before the request can start.
    const files = pausedUploads.get(context) || originals || (context.attachments || []).map(file => ({ ...file }));
    restoreUploadErrors(originals, context.attachments);
    pausedUploads.delete(context);
    const here = registry.onScreen(context.runId);
    if (here && (questionField()?.value || App.quote?.text?.())) {
      if (files.length) App.composerDrafts?.giveBack(context, { files });
      context.metadata.threadOnly = true;
      threadOnly = context;
      return false;
    }
    if (here && context.basis) registry.selectConversationBasis(context.basis);
    App.composerDrafts?.giveBack(context, { text: context.metadata.draftQuestion, quote: context.metadata.quotedContext, ...heard(context.metadata),
      files, mcp: draftTools(context) });
  }
  // A saved chat is drawn without such a message once anything else is shown
  // (a new chat's keeps its row, releaseRunRow): its words are its draft then.
  // After the change: Send empties the field for the next message first.
  let threadOnly = null;
  window.addEventListener("consensio:run-registry-change", () => queueMicrotask(() => {
    const context = threadOnly;
    if (!context || registry.isVisible(context.runId)) return;
    threadOnly = null;
    if (!context.metadata.threadOnly || !context.basis?.bookmarkId || !registry.isAuthCurrent(context)) return;
    context.metadata.threadOnly = false;
    App.composerDrafts?.giveBack(context, { text: context.metadata.draftQuestion, quote: context.metadata.quotedContext, ...heard(context.metadata) });
  }));
  // The pencil at the newest message of an Agent chat (#threadAsk): it puts
  // the message back into the box to be edited and sent again as a new one;
  // nothing is replaced, nothing branches. Only while no run goes on in the
  // chat on screen. A Watch's scheduled run, whose task the user did not
  // type then, a message on its way and a message with files have none
  // (agent-chat.css): the box would get its words back without its files,
  // and a message of files alone reads as their names.
  function syncAskEdit(running) {
    const edit = document.querySelector('#threadAsk .thread-ask-edit');
    const show = selectedMode() === 'agent' && !running;
    if (edit && edit.hidden === show) edit.hidden = !show;
  }
  // A draft in the box is never lost (as restoreUnsentDraft never replaces
  // one): the message follows it after a blank line. The cursor stands at
  // the end, where a correction usually goes on.
  function editLastMessage() {
    const input = questionField();
    const question = byId('threadAskText')?.dataset.question || '';
    const files = byId('threadAskAttachments')?.childElementCount > 0;
    if (!input || input.disabled || !question.trim() || files) return;
    const draft = input.value, spoken = spokenLast(question);
    const { text, quote } = App.quote?.unpack?.([question], spoken) || { text: question };
    if (!draft.trim()) input.value = text;
    else if (!draft.includes(text)) input.value = `${draft.replace(/\s+$/, '')}\n\n${text}`;
    App.dictated.add(input, spoken);
    if (quote && !App.lineNotes.has()) App.quote.set(App.quote.both(App.quote.snapshot(), quote));
    const run = registry.visible();
    if (run?.metadata.threadOnly) {
      if (!App.composerDrafts?.mcp && run.config.mcpServers) App.composerDrafts?.setMcp(draftTools(run));
      run.metadata.threadOnly = false;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    App.composer?.expand?.();
    if (!App.nativeChat?.focus()) input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
    input.scrollTop = input.scrollHeight;
    App.trackAppEvent?.('app_message_edit', {});
  }
  // One listener on the document: the live surface is a fresh copy after
  // every follow-up (liveTurn.take).
  document.addEventListener('click', event => {
    if (event.target?.closest?.('#threadAsk .thread-ask-edit')) editLastMessage();
  });
  // A phone shows no pencil (agent-chat.css): a long press on a message's
  // bubble opens its menu, Copy and, where the pencil would stand, Edit. The
  // bubble takes no text selection there, so iOS opens no callout of its
  // own. The menu is an App.popover like every other one.
  const askPhone = window.matchMedia?.('(max-width: 640px)');
  const HOLD_MS = 450;
  const HOLD_SLOP = 10;
  const ASK_ICONS = { copy: 'M9 9h11v11H9zM15 5V3H3v12h2', edit: 'M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4', remove: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13' };
  let askHold = null;
  let askMenu = null;
  function askCanEdit(bubble) {
    const ask = bubble.closest('#threadAsk');
    const edit = ask?.querySelector('.thread-ask-edit');
    return !!edit && !edit.hidden && !ask.classList.contains('is-watch-run')
      && !document.body.classList.contains('thread-message-pending')
      && !(byId('threadAskAttachments')?.childElementCount > 0);
  }
  function closeAskMenu() {
    if (!askMenu) return;
    const { menu } = askMenu;
    askMenu = null;
    if (App.popover?.leave) App.popover.leave(menu, () => { App.popover.unregister(menu); menu.remove(); });
    else menu.remove();
  }
  function askMenuItem(action, label) {
    const item = createElement('button');
    item.type = 'button';
    item.className = 'bookmark-menu-item';
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    item.dataset.action = action;
    item.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ASK_ICONS[action]}"/></svg>`;
    const word = createElement('span');
    word.textContent = label;
    item.append(word);
    return item;
  }
  function openAskMenu(bubble) {
    const text = bubble.querySelector('.thread-ask-text, .thread-history-question-text');
    const question = text?.dataset.question || text?.textContent || '';
    const earlier = bubble.closest('.thread-history-question') && bubble.querySelector('.thread-ask-edit');
    messageMenu(bubble, question, askCanEdit(bubble) ? [['edit', 'Edit', editLastMessage]]
      : earlier ? [['edit', 'Edit in a new chat', () => App.chatBranch.edit(bubble)]] : []);
  }
  // `actions`: [icon, name, what it does], after Copy. Also of a message nobody
  // has read yet (agent-activity.js changeView).
  function messageMenu(bubble, question, actions) {
    closeAskMenu();
    if (!question.trim()) return;
    const menu = createElement('div');
    menu.className = 'bookmark-menu thread-ask-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', App.t ? App.t('Message options') : 'Message options');
    menu.append(askMenuItem('copy', 'Copy'), ...actions.map(([icon, name]) => askMenuItem(icon, name)));
    App.popover?.register(menu, { close: () => closeAskMenu() });
    App.popover?.opened(menu, { trigger: bubble });
    App.popover?.menuKeys?.(menu, { close: () => closeAskMenu(), opener: bubble });
    // Over a dialog that holds the message, not behind it.
    (bubble.closest('dialog') || document.body).append(menu);
    // Under the bubble, its right edge on the bubble's; above it where the
    // screen ends first.
    const bounds = bubble.getBoundingClientRect();
    const below = bounds.bottom + 6 + menu.offsetHeight <= window.innerHeight - 8;
    menu.style.left = `${Math.max(8, Math.min(bounds.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${below ? bounds.bottom + 6 : Math.max(8, bounds.top - 6 - menu.offsetHeight)}px`;
    menu.classList.toggle('opens-up', !below);
    askMenu = { menu, bubble };
    menu.tabIndex = -1;
    menu.focus({ preventScroll: true });
    menu.addEventListener('click', event => {
      const item = event.target.closest('.bookmark-menu-item');
      if (!item) return;
      event.stopPropagation();
      closeAskMenu();
      const action = actions.find(([icon]) => icon === item.dataset.action);
      if (action) { action[2](); return; }
      navigator.clipboard?.writeText(question)
        .then(() => App.haptic?.('success'))
        .catch(() => App.showPopup?.('Copy to clipboard failed.'));
    });
  }
  function dropAskHold() {
    if (!askHold) return;
    clearTimeout(askHold.timer);
    askHold = null;
  }
  document.addEventListener('pointerdown', event => {
    if (askMenu && !askMenu.menu.contains(event.target)) closeAskMenu();
    if (event.pointerType === 'mouse' || !askPhone?.matches) return;
    const bubble = event.target?.closest?.('#threadAsk .thread-ask-bubble, .thread-history-question .thread-ask-bubble');
    if (!bubble || event.target.closest('button, a')) return;
    dropAskHold();
    askHold = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
      askHold = null;
      App.haptic?.('light');
      openAskMenu(bubble);
    }, HOLD_MS) };
  }, { passive: true, capture: true });
  document.addEventListener('pointermove', event => {
    if (askHold && Math.hypot(event.clientX - askHold.x, event.clientY - askHold.y) > HOLD_SLOP) dropAskHold();
  }, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, dropAskHold, { passive: true });
  // Android's own long-press menu would open over ours.
  document.addEventListener('contextmenu', event => {
    if (askPhone?.matches && event.target?.closest?.('#threadAsk .thread-ask-bubble, .thread-history-question .thread-ask-bubble')) event.preventDefault();
  });
  window.addEventListener('resize', () => closeAskMenu(), { passive: true });
  document.addEventListener('scroll', event => {
    if (askMenu && event.target?.contains?.(askMenu.bubble)) closeAskMenu();
  }, { passive: true, capture: true });
  // A tapped mark opens its card (consensus-insights.js); the finger feels it.
  const coarse = window.matchMedia?.('(pointer: coarse)');
  document.addEventListener('click', event => {
    if (!coarse?.matches || event.target?.closest?.('a, button')) return;
    if (event.target?.closest?.('.consensus-answer-body .cx-claim.is-interactive')) App.haptic?.('selection');
  });
  // A turn keeps running on the server when this page goes away (reload, a
  // phone that discarded the tab). Its identity stays in this tab's session
  // storage until the page saw the turn end, so a reload can follow it again.
  // Long enough for a long VM run (2 h) with a pause for the user (30 min).
  const PENDING_PLAN_RUNS = 50;
  const PENDING_MAX_AGE_MS = 3 * 60 * 60 * 1000;
  // Words that wait for an answer are the user's: kept for as long as a draft.
  // After a day they no longer go out by themselves (resumePending).
  const PENDING_WORDS_MS = 7 * 24 * 60 * 60 * 1000;
  const WAITS_MOST_MS = 24 * 60 * 60 * 1000;
  let resumedFor = null;
  let inheritedFor = "";
  function pendingKey(uid) { return `agent_pending_runs_${uid}`; }
  function pendingIn(value) {
    try {
      const list = JSON.parse(value || '[]');
      return Array.isArray(list) ? list.filter(item => item && typeof item === 'object' && item.body
        && Date.now() - Number(item.at) < (item.queue?.length ? PENDING_WORDS_MS : PENDING_MAX_AGE_MS)) : [];
    } catch (_) { return []; }
  }
  function readPending(uid) {
    let own = [];
    try { own = pendingIn(sessionStorage.getItem(pendingKey(uid))); } catch (_) { return []; }
    if (inheritedFor === uid) return own;
    inheritedFor = uid;
    // What closed tabs left behind (tab-keep.js). In a browser an answer that
    // only runs on is found in the chat list; the app comes back to it.
    const known = new Set(own.map(item => item.body.client_request_id));
    const left = (App.tabKeep?.take(pendingKey(uid)) || []).flatMap(({ value }) => pendingIn(value))
      .filter(item => !known.has(item.body.client_request_id) && (App.native || item.queue?.length || item.failed));
    if (!left.length) return own;
    const list = newestPending([...left, ...own]);
    writePending(uid, list);
    return list;
  }
  function writePending(uid, list) {
    try {
      if (list.length) sessionStorage.setItem(pendingKey(uid), JSON.stringify(list));
      else sessionStorage.removeItem(pendingKey(uid));
    } catch (_) { /* private mode: no resume after reload */ }
    App.tabKeep?.note(pendingKey(uid));
  }
  // Read the device zone afresh on each send. Temporal avoids constructing
  // and initializing a locale formatter in the first click.
  function deviceTimezone() {
    try {
      const zone = window.Temporal?.Now?.timeZoneId?.();
      if (zone) return zone;
    } catch (_) { /* A partial implementation may lack the system zone. */ }
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (_) { return null; }
  }
  function rememberPending(context, body) {
    const uid = context.auth.uid;
    if (!uid) return;
    // The next message of a chat takes the place of one that failed there.
    const list = readPending(uid).filter(item => item.body.client_request_id !== body.client_request_id && !(item.failed && item.body.chat_id === body.chat_id));
    const queue = queueOf(context).map(savedItem);
    list.push({ at: Date.now(), body, title: context.bookmark.title, followup: Boolean(context.basis),
      settings: context.metadata.agentSettings || null, attachmentMeta: context.attachmentMeta || [],
      ...(queue.length ? { queue } : {}) });
    writePending(uid, newestPending(list));
  }
  // As many as can run at once: two at consens, on the user's own computer
  // whatever it takes (connect/runs.mjs). One left out would lose its waiting messages.
  function newestPending(list) {
    const own = list.filter(item => item.body.model_id?.startsWith("plan:")).slice(-PENDING_PLAN_RUNS);
    const others = list.filter(item => !item.body.model_id?.startsWith("plan:")).slice(-4);
    return list.filter(item => own.includes(item) || others.includes(item));
  }
  function forgetPending(context) {
    const uid = context.auth.uid;
    if (!uid) return;
    const list = readPending(uid);
    const rest = list.filter(item => item.body.client_request_id !== context.requestIdentity);
    if (rest.length !== list.length) writePending(uid, rest);
  }
  function markPending(context, mark) {
    const uid = context.auth.uid;
    if (!uid) return;
    const list = readPending(uid);
    const item = list.find(entry => entry.body.client_request_id === context.requestIdentity);
    if (!item) return;
    item[mark] = true;
    writePending(uid, list);
  }
  // Only a known end clears the record for a reload. Of a message that failed
  // before anybody said it had arrived, this page alone has the words.
  function settlePending(context) {
    const { requestSent, unsent, agentTurnId } = context.metadata;
    if (context.status === "failed" && requestSent && !unsent && !agentTurnId) markPending(context, "failed");
    else if (["succeeded", "failed"].includes(context.status)) forgetPending(context);
  }
  // The VM back to how it was before this message (routers/agent.py
  // restore_agent_vm, accounts with the workspace): asked first, since later
  // changes are lost.
  async function restoreVm(chatId, turnId) {
    const confirmed = await App.confirm?.({ title: "Restore the workspace?", danger: true, confirmLabel: "Restore",
      body: "Your workspace goes back to how it was before this message: every chat’s folder and the browser with the sites it is logged in to. Everything changed there since is lost, and running background processes stop." });
    if (!confirmed) return;
    let message = "The workspace is back to how it was before this message.";
    try {
      const token = await window.auth.currentUser.getIdToken();
      const response = await fetch(`/agent/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/vm-restore`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        message = data.error || "The workspace could not be restored.";
      }
    } catch (_) {
      message = "The workspace could not be restored. Check your connection.";
    }
    App.showPopup?.(message);
  }
  // A message typed while a response runs (Enter or Send, app-init.js,
  // query-send.js): never lost, always on screen. As in Claude Code, the
  // run takes it before its next step (routers/agent.py add_agent_note): the
  // calls under way end first, then the agent reads it, and the turn shows
  // it as the user's message from there on (agent-activity.js userMessages).
  // "Send now" on it, or Ctrl/Cmd+Enter, breaks off what runs instead
  // (hurry). One the run cannot take any more (its answer stands, or it has
  // not started) waits in the queue above the field and goes out as the next
  // message once the response is done. A Stop pauses it in its chat.
  let queueSerial = 0;
  // The waiting messages on their way out: the words in the field and the
  // request they are.
  let following = null;
  // A second tab made from this one has the same messages waiting. All the
  // same, they are one request, answered and paid for once, and that tab
  // follows it. Of others it leaves out what went out with another request.
  const SENT_NOTES_KEY = "consensio.sentNotes.v1";
  const followUpId = queue => `queue-${queue.length}-${Array.from(queue.map(item => item.noteId).join(".")).reduce((sums, char) =>
    sums.map((sum, index) => (Math.imul(sum, 33 + 2 * index) ^ char.charCodeAt(0)) >>> 0), [5381, 52711, 7919]).map(sum => sum.toString(16)).join("")}`;
  // What stands for the request of one that was taken back: no tab sends it.
  const WITHDRAWN = "withdrawn";
  function sentNotes() {
    let sent = null;
    try { sent = JSON.parse(localStorage.getItem(SENT_NOTES_KEY) || "[]"); } catch (_) { /* no storage */ }
    return new Map(Array.isArray(sent) ? sent.filter(Array.isArray) : []);
  }
  function unsentElsewhere(queue) {
    const known = sentNotes(), own = followUpId(queue);
    return queue.filter(item => [undefined, own].includes(known.get(item.noteId)));
  }
  function markNotes(ids, value) {
    const known = [...sentNotes(), ...ids.map(id => [id, value])];
    try { localStorage.setItem(SENT_NOTES_KEY, JSON.stringify(known.slice(-200))); } catch (_) { /* no storage */ }
  }
  // Only once the request has arrived: a tab closed before that may have sent nothing.
  function noteSent(context) {
    if (context.metadata.sends) markNotes(context.metadata.sends, context.requestIdentity);
  }
  // Its id is made here, before it is sent: what the run read is known by it,
  // however the answer to the POST fared, and the same one sent again counts once.
  const newNote = () => crypto.randomUUID().replaceAll("-", "").slice(-12);
  // A message just written, in a chat on this computer.
  const fresh = (device, text, more, shown) => ({ key: ++queueSerial, noteId: newNote(), sign_in: signIn(device, shown), text, ...more });
  const savedItem = item => ({ sign_in: item.sign_in, text: item.text, state: item.state, noteId: item.noteId, ...heard(item),
    ...(item.afterAnswer ? { afterAnswer: true } : {}),
    ...(item.unsure || item.state === "sending" || item.state === "leaving" ? { unsure: true } : {}), ...(item.files ? { files: true } : {}),
    ...(item.fileIds ? { fileIds: item.fileIds } : {}), ...(item.read ? { read: true } : {}), ...(item.request ? { request: item.request } : {}) });
  function queueOf(context) {
    return context?.metadata ? (context.metadata.queue ||= []) : [];
  }
  // The waiting messages live in the run's pending record too, so a reload
  // keeps them, also everything typed during the final review: what the run
  // did not read goes out after it, as without a reload. Called after every change of the queue.
  function persistQueue(context) {
    const uid = context?.auth?.uid;
    if (!uid) return;
    const list = readPending(uid);
    const record = list.find(entry => entry.body.client_request_id === context.requestIdentity);
    if (!record) return;
    const queue = queueOf(context).map(savedItem);
    if (JSON.stringify(record.queue || []) === JSON.stringify(queue)) return;
    if (queue.length) record.queue = queue;
    else delete record.queue;
    writePending(uid, list);
  }
  // After a reload. A message whose POST had no answer may have reached the
  // run: it is sent into it once more under its id (deliverQueued).
  // Only a complete list of references can stand for files after a reload.
  function waitingFiles(item) {
    if (item.files !== true) return {};
    const ids = item.fileIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > (App.attachments?.maxFiles || 0)
        || ids.some(id => typeof id !== "string" || !id || id.length > 64) || new Set(ids).size !== ids.length) {
      return { files: true, tried: true, bare: true };
    }
    return { files: ids.map(id => `id:${id}`), fileIds: ids, tried: true };
  }
  function restoreQueue(saved, { includeWithdrawn = false } = {}) {
    const gone = sentNotes();
    return (Array.isArray(saved) ? saved : [])
      .filter(item => item && typeof item.text === "string" && item.text.trim() && (includeWithdrawn || gone.get(item.noteId || item.id) !== WITHDRAWN))
      .map(item => ({ key: ++queueSerial, sign_in: item.sign_in, text: item.text, state: ["waiting", "now"].includes(item.state) ? "waiting" : "queued", back: true, waits: 0,
        noteId: [item.noteId, item.id].find(id => typeof id === "string" && id) || newNote(),
        ...(Array.isArray(item.spoken) ? heard(item) : {}),
        ...(item.afterAnswer === true ? { afterAnswer: true, tried: true } : {}),
        ...(item.unsure === true ? { unsure: true } : {}),
        ...(item.read === true ? { read: true, tried: true } : {}),
        ...(typeof item.request === "string" ? { request: item.request } : {}),
        ...waitingFiles(item) }));
  }
  // Once the answer is fixed (a version under review) the run takes no more
  // steps: a message then waits for its end.
  function readsMessages(context) {
    // Written for a model of the other side: it waits, and the conversation goes along.
    return !context?.metadata?.agentReview?.versions?.length && !(registry.isVisible(context?.runId) && moving());
  }
  // Passages of an answer with the user's comments are a message without any
  // other words. Native passages normally wait for the next question.
  // Never send a picture separately from the passage it was attached to.
  const passages = () => {
    const draft = App.quote?.snapshot?.() || "";
    const items = draft?.lines ? draft.quote : draft;
    return !App.native || window.pendingAttachments?.some(file => App.quote?.numberOf?.(file.passage)) ? items : "";
  };
  const passagesSay = () => Array.isArray(passages()) && passages().some(({ comment }) => comment.trim());
  // The server cuts a message into a running response there (USER_NOTE_CHARS),
  // the user's computer refuses it (connect/api.mjs NOTE_CHARS).
  const NOTE_CHARS = 4000;
  // Files stay in the draft until delivery is confirmed. Only those that
  // don't already belong to a waiting message go with the next Send.
  function freshFiles(context) {
    const available = messageFiles(context.metadata.chatId || context.basis?.chatId);
    if (available === null) return null;
    const payload = available?.payload ?? window.getAttachmentsPayload?.() ?? [];
    const keys = available?.keys ?? attachedNow(payload);
    const reserved = queuedFiles(queueOf(context));
    const originals = available?.originals ?? originalsInTray();
    if (!reserved.length) return { keys, payload, originals };
    const fresh = keys.map(key => {
      const index = reserved.indexOf(key);
      if (index < 0) return true;
      reserved.splice(index, 1);
      return false;
    });
    return { keys: keys.filter((_, i) => fresh[i]), payload: payload.filter((_, i) => fresh[i]), originals: originals.filter((_, i) => fresh[i]) };
  }
  function hasNewFiles(context) {
    if (App.attachments?.isImporting?.()) return true;
    if (window.pendingAttachments?.length === 0) return false;
    const available = freshFiles(context);
    return available === null ? Boolean(originalsInTray().length) : available.keys.length > 0;
  }
  // What Send does now: null when it stops the response (an empty field).
  function steering(text = questionField()?.value) {
    // While another chat loads, the field is already that chat's.
    const context = registry.opening() ? null : registry.visible();
    if (selectedMode() !== "agent" || !context || !registry.isExecuting(context.runId)) return null;
    const hold = openHold(context);
    if (!text?.trim() && (hold || (!passagesSay() && !hasNewFiles(context)))) return null;
    return { title: hold?.ask === "secret" ? "Into the key field"
      : hold ? "Send to the agent and let it go on"
      : readsMessages(context) ? "Send into the running response" : "Send after this response" };
  }
  // The menu can outlive the draft, a question card or even the answer.
  function canQueue() {
    return Boolean(steering() && !openHold(registry.visible()) && !App.attachments?.isImporting?.());
  }
  // ``now`` (Ctrl/Cmd+Enter, app-init.js): the message breaks off what runs.
  // In an empty field the shortcut is the "Send now" of the waiting rows.
  async function steer({ now = false, afterAnswer = false, shown = shownPlans() } = {}) {
    if (afterAnswer && (now || !canQueue())) return false;
    const context = registry.opening() ? null : registry.visible();
    const input = questionField();
    if (now && input && !input.value.trim() && !passagesSay() && !steering()) return hurryWaiting(context);
    if (!steering() || !input) return false;
    // Enter also reaches this path directly, before sendQuestion. A message
    // with a restored file belongs after the answer, never in it as text alone.
    const restoring = App.draftFiles?.restoring;
    if (restoring && !openHold(context)) {
      const intent = registry.intent(), same = App.composerDrafts.guardSend({ restoring: true });
      await restoring;
      if (registry.intent() !== intent || registry.visible() !== context || !steering() || openHold(context) || !same()) return false;
    }
    // A file still being read belongs to these words: without it they would go into the run alone.
    if (!openHold(context) && App.attachments?.isImporting?.()) {
      if (!(await App.filesRead?.()) || registry.visible() !== context) return true;
      // The answer ended meanwhile: the message is the next one.
      if (!steering()) { await window.sendQuestion?.(); return true; }
      // From here to the field's handover nothing is awaited.
      setTimeout(() => App.wordsBack?.());
    }
    let text = input.value;
    // A card takes the field's words alone: the passages stay with the draft.
    const spoken = openHold(context) ? App.dictated.pieces(input) : spokenNow();
    // The agent asked for a key and its card is open: the field never
    // sends a message then (its placeholder says so). Its words go, as
    // dots, into the card's key field, the card says so for a moment, and
    // the user saves them there or answers "Not now". Only the open card
    // decides, nothing guesses at the words: a key someone writes into a
    // message unasked stays a message.
    const open = openHold(context);
    // Words for the question before stay in the field.
    if (open && App.holdGuard.settling(byId("agentHold"))) return true;
    if (open?.ask === "secret") {
      const field = document.querySelector("#agentHold .agent-ask-secret-input");
      if (!field || field.disabled || !waitingFor(context, shownHold)) return true;
      field.value = text.trim();
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      open.failed = "";
      open.movedUntil = Date.now() + MOVED_NOTE_MS;
      renderHold();
      field.focus({ preventScroll: true });
      return true;
    }
    if (planRun(context) && App.connectAccess?.holdsBack(planRun(context))) return true;
    const available = open ? undefined : freshFiles(context);
    if (available === null) { App.showPopup?.(checkPausedFiles); return true; }
    const files = available?.keys || [];
    if (App.attachments?.overLimit?.(files)) return true;
    if (!text.trim() && !passages().length && files.length) {
      text = App.attachments?.messageText?.(available.payload) || available.payload.map(file => file.name).join(", ");
    }
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (openHold(context)) {
      // Paused by a reviewer: the message is the decision (renderHold). One
      // the agent did not get returns to its chat: by then another chat, or
      // another account, may have the field.
      if (!(await decideHold(context, App.holdGuard.seen(openHold(context)), "steer", text, null, null, spoken.length > 0)) && registry.isAuthCurrent(context)) {
        App.composerDrafts?.giveBack(context, { text, spoken });
      }
      return true;
    }
    const fileIds = files.length && !context.config.temporary && files.every(key => key.startsWith("id:"))
      ? files.map(key => key.slice(3)) : null;
    const quoted = passages().length > 0;
    if (quoted) {
      text = App.quote.compose(text, available?.originals);
      App.quote.clear();
    } else if (App.lineNotes?.has()) {
      text = App.quote.withLines(text);
      App.lineNotes.clear();
    }
    const item = fresh(planRun(context), text, { ...heard({ spoken }), state: "queued", sent: Date.now(), goes: true, ...(now ? { now: true } : {}), ...(files.length ? { files, fileIds, fileNames: available.payload.map(file => file.name), tried: true } : {}),
      ...(afterAnswer ? { afterAnswer: true, tried: true } : {}),
      // Too long for the running response: a question of its own after it.
      ...(quoted && text.length > NOTE_CHARS ? { tried: true } : {}) }, shown);
    if (!afterAnswer && files.length && text.length <= NOTE_CHARS && pictureDevice(context, available.payload)) {
      picturesToSend.set(item, { files: available.payload, ids: [] });
      item.pictures = App.attachments?.messageMeta?.(available.payload);
      item.tried = false;
    }
    rememberDestination(context, item, available?.payload || []);
    queueOf(context).push(item);
    persistQueue(context);
    if (files.length) {
      App.attachments?.syncQueued?.();
      App.syncSendButtonRunning?.();
      App.nativeChat?.sync();
    }
    // Fold the empty phone field before reach measures the page. Waiting
    // for the first scroll would shorten the jump mid-flight. A focused
    // editor and unfinished attachments still keep their room.
    App.composer?.collapse?.();
    showQueue(context);
    if (readsMessages(context)) await deliver(context, item);
    return true;
  }
  // To the user's computer for a chat that lives there (connect.js), as ever
  // for every other one.
  const chatFetch = (url, options) => App.connect?.fetch?.(url, options) ?? fetch(url, options);
  function notesUrl(context) {
    return `/agent/chats/${encodeURIComponent(context.metadata.chatId)}/requests/${encodeURIComponent(context.requestIdentity)}/notes`;
  }
  // Taken back, what it answered is open again.
  const noteUrl = (context, { noteId, answers }) => `${notesUrl(context)}/${encodeURIComponent(noteId)}${!answers?.length || planRun(context) ? "" : `?bookmark_id=${encodeURIComponent(context.bookmark.id)}`}`;
  // getAttachmentsPayload creates fresh objects. Identify the originals in
  // the tray, never a later file with the same name or even the same bytes.
  const originalsInTray = () => (window.pendingAttachments || []).filter(file => !file.previewOnly && file.data);
  function attachedNow(payload = window.getAttachmentsPayload?.() || [], originals = originalsInTray()) {
    return payload.map((file, index) => {
      const own = originals[index];
      if (!App.draftFiles || !own || own.name !== file.name || own.data !== file.data) return `memory:${file.name}\n${file.data}`;
      return (App.draftFiles.keepable(own) ? "id:" : "memory:") + App.draftFiles.identity(own);
    });
  }
  // One by one: the same file twice is two files.
  const without = (files, others) => {
    const rest = [...others];
    return files.filter(file => !rest.includes(file) || !rest.splice(rest.indexOf(file), 1));
  };
  const queuedFiles = queue => queue.reduce((all, { files }) => Array.isArray(files) ? [...all, ...without(files, all)] : all, []);
  // The pending record holds only local draft references. Device file IDs
  // belong to this upload and must not be used by a different tab or chat.
  const picturesToSend = new WeakMap();
  function pictureDevice(context, files) {
    const device = planRun(context);
    return device && App.connect?.chat?.(context.metadata.chatId)?.device === device
      && files.every(file => !file.origin && /^image\/(png|jpeg|webp|gif)$/.test(file.mime)) ? device : "";
  }
  async function sendPictures(context, item, headers) {
    const pictures = picturesToSend.get(item);
    const device = pictures && pictureDevice(context, pictures.files);
    if (!device) return null;
    const { chatId } = context.metadata;
    const current = () => registry.isExecuting(context.runId) && registry.isAuthCurrent(context)
      && context.metadata.chatId === chatId && queueOf(context).includes(item) && !item.retired;
    // A phone can still have the device list from before a Connect update.
    const online = () => App.connect.devices?.().find(one => one.id === device && one.online);
    if (!online()?.noteImages) await App.connect.load?.({ force: true });
    if (!current() || !online()?.noteImages) {
      item.needsUpdate = Boolean(online() && !online().noteImages);
      return null;
    }
    const { files, ids } = pictures;
    while (ids.length < files.length && current()) {
      const { name, data } = files[ids.length];
      // Connect converts the object straight to upload bytes. Avoid copying
      // a large photo into and back out of JSON on the phone.
      const id = await App.withRequestDeadline(async signal => {
        const reply = await App.connect.fetch(`/agent/chats/${encodeURIComponent(chatId)}/files`, {
          method: "POST", signal, headers, body: { name, data },
        });
        const file = reply?.ok && (await reply.json())?.file;
        return file?.status === "ready" && file.id;
      }, { timeoutMs: 30000 + data.length / 25 });
      if (!id) return null;
      App.attachments?.uploaded?.(files[ids.length], id);
      ids.push(id);
    }
    return current() && ids.length === files.length ? ids : null;
  }
  async function deliver(context, item) {
    // Before the response has started it waits for the run's first step
    // (deliverQueued), else for its end. Tried once: one the run refused
    // goes out after it. A request on its way has no running turn the
    // server would take it into (409): the run's first activity says it works.
    if (!context.metadata.chatId || !context.metadata.runActive || item.tried) return;
    item.tried = true;
    item.state = "sending";
    persistQueue(context);
    showQueue(context);
    let posted = false;
    try {
      const token = await window.auth.currentUser.getIdToken();
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      const ids = item.files && await sendPictures(context, item, headers);
      if (item.files && !ids) {
        item.state = "queued";
        persistQueue(context);
        showQueue(context);
        return;
      }
      const words = ids ? { image_text: item.text, file_ids: ids } : { text: item.text };
      posted = true;
      const response = await chatFetch(notesUrl(context), { method: "POST",
        body: JSON.stringify({ ...words, sign_in: planRun(context) ? item.sign_in || "." : undefined, note_id: item.noteId, ...(item.spoken?.length ? { dictated: true } : {}), ...(item.answers?.length ? { answers: item.answers } : {}),
          // At consens the open questions stand on the list entry; a computer knows its chat's.
          ...(!item.answers?.length || planRun(context) ? {} : { bookmark_id: context.bookmark.id }), ...(item.now ? { now: true } : {}) }),
        headers });
      // Taken, also when the answer that says so breaks off on its way.
      const data = response.ok ? await response.json().catch(() => null) || {} : null;
      // The line to the user's computer broke behind the server: as below.
      item.unsure = response.status >= 500;
      item.state = !data ? "queued" : item.now && data.now !== false && data.status !== "waiting" ? "now" : "waiting";
    } catch (_) {
      item.state = "queued";
      item.unsure = posted || !item.files;
    }
    if (item.unsure) redeliver(context, item);
    else item.again = 0;
    if (item.state === "waiting") waitsNow(context, item);
    persistQueue(context);
    showQueue(context);
  }
  // The line was gone: the message goes out again under its id, which the run
  // counts once (add_user_note, connect/runs.mjs note). Without a line until
  // the response ends it goes out after it, unless the run took it all the
  // same and its activity shows it (delivered).
  const AGAIN_MS = [500, 1000, 2000, 4000, 8000];
  function redeliver(context, item) {
    const wait = AGAIN_MS[item.tries = (item.tries || 0) + 1];
    item.again = wait ? Date.now() + AGAIN_MS[0] : 0;
    const { again } = item;
    // A timer can be up a moment before the clock is: this one goes by itself alone.
    if (wait) setTimeout(() => sendAgain(context, item, item.again === again), AGAIN_MS[item.tries - 1]);
  }
  function sendAgain(context, item, due = false) {
    if (!item.again || item.state !== "queued" || (!due && Date.now() < item.again) || !queueOf(context).includes(item)
        || !registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
    item.tried = false;
    deliver(context, item);
  }
  // It says what it waits for once it has waited more than a moment.
  function waitsNow(context, item) {
    item.waits = Date.now();
    setTimeout(() => { if (item.state === "waiting" && registry.isExecuting(context.runId)) showQueue(context); }, App.agentActivity.WAITS_MS + 20);
  }
  // Tried again while nobody can be reached, it looks as it did: each try is
  // over at once, and its line would flicker.
  const retrying = item => item.unsure === true && item.state === "sending";
  const labelOf = (context, item) => (item.again && item.state === "queued") || retrying(item) ? "Goes out as soon as the connection is back"
    : item.state === "waiting" && Date.now() - item.waits >= App.agentActivity.WAITS_MS
      ? App.agentActivity.waitsFor(context.metadata.agentActivity, context.consensus?.streamText)
      : item.state === "queued" && item.needsUpdate ? "Picture queued until the answer ends. Update Connect to send it sooner."
      : item.state === "queued" && item.files?.length ? FILES_LABEL : queueLabels[item.state];
  // Typed before the run's first step: it goes in once the run works.
  function deliverQueued(context) {
    if (!readsMessages(context)) return;
    for (const item of queueOf(context)) {
      if (item.state === "queued" && !item.tried) deliver(context, item);
      else sendAgain(context, item);
    }
  }
  // "Send now" on a message the run has not read yet: the run breaks off
  // what it does for it (routers/agent.py hurry_agent_note). Once read, the
  // activity takes it off the queue as for any other (delivered).
  async function hurry(context, item) {
    if (item.state !== "waiting" || item.read || editing?.item === item || !queueOf(context).includes(item)) return;
    item.state = "now";
    showQueue(context);
    try {
      const token = await window.auth.currentUser.getIdToken();
      const response = await chatFetch(`${notesUrl(context)}/${encodeURIComponent(item.noteId)}/now`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } });
      // Gone meanwhile (the response ended): it goes out after it (flushQueue).
      // "waiting": what runs can't be broken off, it is read at the next step.
      const waits = response.ok ? (await response.json().catch(() => ({}))).status === "waiting" : response.status !== 409;
      if (waits && item.state === "now") item.state = "waiting";
    } catch (_) {
      if (item.state === "now") item.state = "waiting";
    }
    showQueue(context);
  }
  // The oldest message the run has not read yet: once the run breaks off,
  // it reads every waiting one before its next step (DelegationLoop._take_notes).
  function hurryWaiting(context) {
    if (selectedMode() !== "agent" || !context || !registry.isExecuting(context.runId)) return false;
    const item = queueOf(context).find(entry => entry.state === "waiting" && !entry.read && entry !== editing?.item);
    if (!item) return false;
    hurry(context, item);
    return true;
  }
  // A reaction to what the agent said on the way (reactions.js). It never
  // waits in the queue: after the response it would go out as a question.
  const canReact = (context = registry.visible()) => Boolean(selectedMode() === "agent" && context?.metadata?.chatId && context.metadata.runActive
    && registry.isExecuting(context.runId) && readsMessages(context) && !openHold(context));
  async function react(words, emoji) {
    const context = registry.visible();
    const text = App.reactions.compose(emoji, words);
    if (!text || !canReact(context)) return;
    const sign_in = signIn(planRun(context));
    const quote = App.reactions.quoteOf(words);
    const { metadata } = context;
    const sent = metadata.reactionNotes ||= {};
    if (sent[quote]?.busy) return;
    const own = metadata.reactions ||= {};
    const markNow = () => App.reactions.split(metadata.agentActivity || [], own).marks.get(quote) || "";
    let before = markNow();
    const next = before === emoji ? "" : emoji;
    const draw = mark => {
      if (mark === undefined) delete own[quote]; else own[quote] = mark;
      if (registry.isVisible(context.runId)) registry.update(context.runId, () => {});
    };
    const note = sent[quote];
    const entry = sent[quote] = { busy: true, id: note?.id || "" };
    draw(next);
    try {
      const token = await window.auth.currentUser.getIdToken();
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      // The one before goes first. Read already, it can only be followed by another.
      if (before) {
        const back = entry.id ? await chatFetch(`${notesUrl(context)}/${encodeURIComponent(entry.id)}`, { method: "DELETE", headers }) : null;
        if (back?.ok) entry.id = before = "";
        else if (!next) {
          draw(before);
          App.showPopup?.("The agent has already read your reaction.");
          return;
        }
      }
      if (!next) return;
      const id = newNote();
      const response = await chatFetch(notesUrl(context), { method: "POST", headers, body: JSON.stringify({ sign_in, text, note_id: id }) });
      if (!response.ok) throw new Error("not taken");
      entry.id = id;
    } catch (_) {
      // Only the answer to the request may be lost. Where the activity already
      // says the same, it alone decides: the run can still read this one.
      delete own[quote];
      draw(markNow() === before ? undefined : before);
      if (registry.isAuthCurrent(context)) App.showPopup?.("Your reaction didn’t arrive. Try again.");
    } finally { entry.busy = false; }
  }
  // Only unread messages can be withdrawn or changed. For a message
  // accepted by the run only the run can say (withdraw_agent_note).
  const askable = context => !planRun(context) || App.connect?.knows?.(context.metadata.chatId) === true;
  const withdrawable = (context, item) => !item.read && ((item.state === "queued" && !item.unsure) || (["queued", "waiting"].includes(item.state) && askable(context)));
  const changeable = (context, item) => withdrawable(context, item) || (!item.read && retrying(item) && askable(context));
  // The server binds a note id to one immutable text. Editing replaces that
  // version only after its withdrawal wins against the reader. A second tab
  // can also have retired a local version while the dialog was open.
  let editing = null;
  function changeWaiting(context, item, edit) {
    if (editing || !registry.isAuthCurrent(context) || !queueOf(context).includes(item) || !withdrawable(context, item)) return;
    if (!edit) { withdraw(context, item); return; }
    const original = item.text, version = item.noteId;
    const draft = App.quote.draft(original, item.spoken, filesForNote(item, originalsInTray()));
    const dialog = createElement("dialog");
    dialog.className = "modal confirm-dialog agent-note-editor";
    dialog.setAttribute("aria-labelledby", "agentNoteTitle");
    dialog.innerHTML = `
      <form class="modal-content confirm-modal-content">
        <h2 id="agentNoteTitle">Edit waiting message</h2>
        <textarea aria-labelledby="agentNoteTitle" rows="5" required></textarea>
        <p class="agent-note-references" data-i18n-skip hidden></p>
        <p role="status"></p>
        <div class="confirm-modal-actions">
          <button type="button" class="btn-free confirm-cancel">Cancel</button>
          <button type="submit" class="btn-pro confirm-accept">Save</button>
        </div>
      </form>`;
    const field = dialog.querySelector("textarea"), status = dialog.querySelector('[role="status"]');
    const cancel = dialog.querySelector(".confirm-cancel"), save = dialog.querySelector(".confirm-accept");
    const refs = dialog.querySelector(".agent-note-references");
    field.value = draft.text;
    App.dictated.set(field, item.spoken);
    if (draft.quote) {
      const references = App.quote.reword(original, "");
      if (App.fillQuestionText) App.fillQuestionText(refs, references);
      else refs.textContent = references;
      refs.hidden = false;
    }
    let busy = false, copy = false;
    const close = () => App.modalDialog.close(dialog);
    function enable() {
      field.readOnly = cancel.disabled = busy;
      save.disabled = busy || !field.value.trim();
    }
    // Only the reload copy joins the chat's draft while the dialog is open.
    // The visible field, including its own quotes and files, stays independent.
    // The comments on passages stand below the field and stay as they were.
    const noted = (item.spoken || []).filter(piece => !draft.text.includes(piece));
    const spokenHere = () => [...App.dictated.pieces(field), ...noted];
    const correction = () => (field.value.trim() ? { ...draft, text: field.value, spoken: spokenHere() } : { ...draft, ...heard(item) });
    function remember() {
      if (!registry.isAuthCurrent(context)) return;
      context.metadata.waitingDraft = correction();
      App.composerDrafts.save();
    }
    function detached(unread = false) {
      // Escape clears dialog.open before the browser dispatches close.
      // An answer in that gap must leave the words for onClose too.
      copy = true;
      if (unread) remember();
      else if (context.metadata.waitingDraft) {
        delete context.metadata.waitingDraft;
        App.composerDrafts.save();
      }
      status.textContent = unread ? "This message wasn’t sent. When you close this window, it will return to your draft."
        : "This message can no longer be changed. You can edit and copy your version here.";
      save.textContent = "Copy";
      cancel.textContent = "Close";
    }
    function ended() {
      item.retired = true;
      if (item.read || sentNotes().has(version)) { detached(); return; }
      markNotes([version], WITHDRAWN);
      if (planRun(context)) returnOnce([version]);
      detached(true);
    }
    function checkSent() {
      if (!context.metadata.waitingDraft) return;
      const request = sentNotes().get(version);
      if (request && request !== WITHDRAWN) detached();
    }
    // This editor has no attachment tray. A paste must never reach the
    // independent draft behind it, even when the response ends meanwhile.
    field.addEventListener("paste", event => App.pasteGuard?.check(field, event, false,
      () => dialog.open && registry.isAuthCurrent(context)));
    editing = { context, item, detached, ended, close, checkSent };
    App.modalDialog.bind(dialog, {
      keepOpen: () => busy || copy || field.value !== draft.text,
      onClose() {
        // The other tab may have received its receipt just before close.
        checkSent();
        App.pasteGuard?.cancel();
        editing = null;
        dialog.remove();
        if (!context.metadata.waitingDraft) return;
        delete context.metadata.waitingDraft;
        if (!context.bookmark.deleted && registry.isAuthCurrent(context)) App.composerDrafts.giveBack(context, correction());
      },
    });
    const protect = () => busy || (!context.metadata.waitingDraft && field.value !== draft.text);
    dialog.addEventListener("cancel", event => { if (protect()) event.preventDefault(); });
    dialog.addEventListener("keydown", event => { if (event.key === "Escape" && protect()) event.preventDefault(); });
    cancel.addEventListener("click", () => { if (!busy) close(); });
    field.addEventListener("input", () => { enable(); if (context.metadata.waitingDraft) remember(); });
    dialog.querySelector("form").addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !field.value.trim() || !dialog.open) return;
      if (!registry.isAuthCurrent(context)) { close(); return; }
      const text = App.quote.reword(original, field.value);
      if (copy) { App.copyText(text, save); return; }
      if (item.noteId !== version || item.text !== original || sentNotes().has(version)
          || !queueOf(context).includes(item) || !withdrawable(context, item)) { detached(); return; }
      if (text === original) { close(); return; }
      const limit = Number(window.APP_LIMITS?.consensus_max_question_chars || 8000);
      if ([...text].length > limit) {
        status.textContent = App.t("Your message is longer than {0} characters", { 0: App.format.number(limit) });
        return;
      }
      busy = true;
      enable();
      status.textContent = "Saving…";
      const result = await withdraw(context, item, text, spokenHere());
      if (!dialog.open || !registry.isAuthCurrent(context) || result === "saved") { close(); return; }
      busy = false;
      enable();
      if (result === "retry" && !copy) status.textContent = "The message couldn’t be taken back. Try again.";
      else if (!copy) detached();
    });
    enable();
    document.body.append(dialog);
    App.modalDialog.open(dialog, { focus: field });
  }
  window.addEventListener("consensio:auth-state", () => {
    if (editing && !registry.isAuthCurrent(editing.context)) editing.close();
  });
  window.addEventListener("storage", event => {
    if (event.key !== SENT_NOTES_KEY) return;
    editing?.checkSent();
    syncPausedReceipts();
  });
  async function withdraw(context, item, replacement = "", spoken = []) {
    if (item.leaving || !queueOf(context).includes(item) || !withdrawable(context, item)) return;
    const { state, noteId } = item;
    // Nor does this page know of one whose POST had no answer.
    if (state === "waiting" || (item.unsure && askable(context))) {
      item.leaving = askBack(context, item);
      item.state = "leaving";
      showQueue(context);
      const answer = await item.leaving;
      item.leaving = null;
      if (item.state === "leaving") item.state = state;
      if (!registry.isAuthCurrent(context) || !queueOf(context).includes(item)) return;
      if (answer !== "withdrawn") {
        if (answer === "read") {
          item.read = true;
          item.again = 0;
          if (editing?.item === item) editing.detached();
          persistQueue(context);
        }
        showQueue(context);
        if (!replacement) App.toast?.({ message: answer === "read" ? "The agent already has this message." : "The message couldn’t be taken back. Try again.",
          ...(answer === "read" ? {} : { tone: "error" }) });
        return answer === "read" ? "read" : "retry";
      }
    }
    const queue = queueOf(context);
    const another = sentNotes().has(noteId);
    const replace = replacement && !another && registry.isExecuting(context.runId);
    const next = replace ? fresh("", replacement, { state: "queued", sign_in: item.sign_in, ...heard({ spoken }),
      ...(item.files ? { files: item.files, fileIds: item.fileIds, fileNames: item.fileNames, bare: item.bare } : {}),
      ...(item.afterAnswer ? { afterAnswer: true, tried: true } : {}),
      ...(item.files || replacement.length > NOTE_CHARS ? { tried: true } : {}) }) : null;
    queue.splice(queue.indexOf(item), 1, ...(next ? [next] : []));
    if (next && picturesToSend.has(item) && replacement.length <= NOTE_CHARS) {
      picturesToSend.set(next, picturesToSend.get(item));
      next.pictures = item.pictures;
      next.tried = false;
    }
    if (!another) markNotes([noteId], WITHDRAWN);
    persistQueue(context);
    showQueue(context);
    if (item.files && registry.isVisible(context.runId)) App.syncSendButtonRunning?.();
    if (!replacement && registry.isVisible(context.runId)) focusField();
    App.trackAppEvent?.("app_waiting_message", { edited: Boolean(replacement) });
    if (next && readsMessages(context)) deliver(context, next);
    return next ? "saved" : "removed";
  }
  // "withdrawn", "read", or "" where nobody can say.
  async function askBack(context, item) {
    try {
      const token = await window.auth.currentUser.getIdToken();
      return await App.withRequestDeadline(async signal => {
        const response = await chatFetch(noteUrl(context, item),
          { method: "DELETE", signal, headers: { Authorization: `Bearer ${token}` } });
        // An empty 200 or an HTML sign-in page is no receipt. Resuming
        // without one could send a message the agent has already read.
        const receipt = await response.json();
        if (response.ok && receipt?.status === "withdrawn") return "withdrawn";
        return receipt?.code === "note_read" ? "read" : "";
      }, { timeoutMs: 15000 });
    } catch (_) { return ""; }
  }
  // The activity showed the message under "You": the run has read it. Its
  // id comes with the step that read it ("completion:3/note-<id>",
  // agent_loop.activity), also before this page has the POST's answer: off
  // the queue then, never sent again as a new, paid message.
  const readNoteId = event => event?.from_user && typeof event.id === "string" && /(?:^|\/)note-([^/]+)$/.exec(event.id)?.[1];
  function delivered(context, event) {
    const id = readNoteId(event);
    if (!id) return;
    const queue = queueOf(context);
    const index = queue.findIndex(item => item.noteId === id);
    if (index < 0) return;
    const [item] = queue.splice(index, 1);
    if (Array.isArray(item.files) && context.bookmark?.id) {
      const ids = new Set(item.files);
      App.draftFiles?.skipDelivered?.(context.bookmark.id, ids);
      App.composerDrafts?.discardFiles?.(context.bookmark.id, file => ids.has(attachedNow([file], [file])[0]));
    }
    if (editing?.item === item) editing.detached();
    // The same bubble goes on as the message that was read (agent-activity.js messagesOf).
    (context.metadata.noteKeys ||= {})[event.id] = item.key;
    persistQueue(context);
    renderQueue();
  }
  // The start of waiting messages, for a popup that says they were not sent.
  function queueStart(queue) {
    const start = queue.map(item => App.lineNotes?.brief(item.text) ?? item.text).join("\n\n").replace(/\s+/g, " ").trim();
    return start.length > 60 ? `${start.slice(0, 59)}…` : start;
  }
  // Ordinals only make sense within the complete original batch of a note.
  function filesForNote(item, originals) {
    if (!Array.isArray(item.files) || !item.files.length) return [];
    const keys = attachedNow(originals, originals);
    const files = item.files.map(key => originals[keys.indexOf(key)]);
    return files.every(Boolean) ? files : [];
  }
  const unpacked = (items, source = originalsInTray()) => {
    const spoken = items.flatMap(item => item.spoken || []);
    const batches = items.map(item => filesForNote(item, source));
    return { ...(App.quote?.unpack?.(items.map(item => item.text), spoken, batches) || { text: items.map(item => item.text).join("\n\n") }), ...heard({ spoken }) };
  };
  // Waiting messages that can't go out after their response, back in their
  // chat (composer-drafts.js), and the line that says so leads there.
  const attachAgain = "Your message didn’t arrive and is back in the field. Please attach its files again.";
  function returnWaiting(context, queue, message, after = "") {
    if (App.composerDrafts?.giveBack(context, { ...unpacked(queue, App.composerDrafts.originalsFor?.(context)), after })) {
      App.showPopup?.(queue.some(item => item.bare) ? attachAgain : "Your waiting message is back in the field: the response ended before it could take it.");
    } else if (context.config.temporary) App.showPopup?.(message);
    else App.toast?.({ message, action: { label: !context.bookmark.released ? "Open chat" : beganIn(context) === null ? "New chat" : "Open project", onAction: () => openChatOf(context) } });
  }
  const beganIn = context => App.composerDrafts?.projectOf?.(context) ?? null;
  // A request or a saved note only says that it was dictated, not which words.
  const spokenOf = ({ dictated, question, text = question, answers }) => heard({ answers, ...(dictated === true ? { spoken: App.quote?.authored?.(text) || [text] } : {}) });
  // A message that never arrived, found after a reload: its words are its
  // chat's draft again. Its own uploaded files are no longer in the tray.
  function returnLost({ body, followup, attachmentMeta = [] }, waiting) {
    const context = { metadata: {}, config: {}, bookmark: { id: body.bookmark_id, released: !followup } };
    const files = body.file_ids?.length > 0 || waiting.some(item => item.files);
    // A message of files alone went out under their names (attachments.js).
    const named = files && body.question === attachmentMeta.map(file => file.name).join(", ");
    const items = [...(named ? [] : [{ text: body.question, ...spokenOf(body) }]), ...waiting];
    if (App.composerDrafts?.giveBack(context, unpacked(items, App.composerDrafts.originalsFor?.(context)))) {
      App.showPopup?.(files ? attachAgain : "Your message didn’t arrive and is back in the field.");
    } else App.toast?.({ message: App.t("Not sent: “{text}”. It didn’t arrive.", { text: queueStart([{ text: body.question }]) }),
      action: { label: followup ? "Open chat" : "New chat", onAction: () => openChatOf(context) } });
  }
  function openChatOf(context) {
    // A first message that was not sent has only its run, or not even that.
    if (context.bookmark.released && beganIn(context) !== null) App.chatProjects?.toDraft?.(beganIn(context));
    else if (context.bookmark.released) byId("newRunButton")?.click();
    else if (context.metadata.unsent && !context.basis?.bookmarkId) {
      App.chatScroll?.closeMenu?.();
      App.watch?.leave?.();
      if (registry.show(context.runId)) App.chatScroll?.opened?.();
    } else window.openBookmark?.(context.bookmark.id);
  }
  // A stopped request can be forgotten as soon as Stop arrives. Its unread
  // messages belong to the chat, independently of any later running turn.
  const PAUSED_KEY = "consensio.pausedMessages.v1";
  let pausedOwner = "";
  const pausedChats = new Map();
  function pausedFor(chat) {
    const uid = window.auth?.currentUser?.uid;
    if (!chat || !uid) return [];
    if (pausedOwner !== uid) {
      pausedOwner = uid;
      pausedChats.clear();
      const readIn = value => {
        const saved = JSON.parse(value || "null");
        if (saved?.uid !== uid || !Array.isArray(saved.chats)) return;
        // A withdrawal in a different tab must also remove the reserved files.
        for (const [id, items, bookmark] of saved.chats) {
          const here = pausedChats.get(id)?.items || [];
          const more = restoreQueue(items, { includeWithdrawn: true }).filter(item => !here.some(other => other.noteId === item.noteId));
          pausedChats.set(id, { items: [...here, ...more], bookmark });
        }
      };
      const left = App.tabKeep?.take(PAUSED_KEY) || [];
      for (const { value } of left) try { readIn(value); } catch (_) { /* broken */ }
      try { readIn(sessionStorage.getItem(PAUSED_KEY)); } catch (_) { /* no storage */ }
      if (left.length) savePaused();
      if (pausedChats.size) syncPausedReceipts();
    }
    return pausedChats.get(chat)?.items || [];
  }
  function keepPaused(chat, items, bookmark = pausedChats.get(chat)?.bookmark) {
    if (items.length) pausedChats.set(chat, { items, bookmark });
    else pausedChats.delete(chat);
    savePaused();
    renderQueue();
  }
  function savePaused() {
    try {
      const chats = [...pausedChats].map(([id, entry]) => [id, entry.items.map(savedItem), entry.bookmark]);
      if (chats.length) sessionStorage.setItem(PAUSED_KEY, JSON.stringify({ uid: pausedOwner, chats }));
      else sessionStorage.removeItem(PAUSED_KEY);
    } catch (_) { /* private mode: available on this page */ }
    App.tabKeep?.note(PAUSED_KEY);
  }
  window.addEventListener("consensio:run-registry-change", event => {
    if (event.detail?.type !== "cleared") return;
    pausedOwner = "";
    pausedChats.clear();
    try { sessionStorage.removeItem(PAUSED_KEY); } catch (_) { /* no storage */ }
    App.tabKeep?.note(PAUSED_KEY);
  });
  const interrupted = turn => ["cancelled", "interrupted", "run_interrupted"].includes(turn?.agent_failure?.code || turn?.error_code || turn?.code);
  // A chat can be deleted from the sidebar after a reload without opening it.
  function dropPaused(bookmark) {
    if (!bookmark || !window.auth?.currentUser?.uid) return;
    pausedFor(bookmark);
    for (const [chat, entry] of pausedChats) {
      if ((entry.bookmark || chat) === bookmark) keepPaused(chat, []);
    }
  }
  function pausedAside(uid) {
    if (pausedOwner !== uid) return [];
    return [...pausedChats].map(([chat, entry]) => [chat, entry.items.map(savedItem), entry.bookmark]);
  }
  function takePausedBack(entries) {
    for (const [chat, items, bookmark] of entries) pauseMessages(chat, restoreQueue(items), bookmark);
  }
  function reservedFiles(bookmark, { waiting = false } = {}) {
    if (!bookmark) return [];
    const items = pausedOwner === window.auth?.currentUser?.uid
      ? [...pausedChats.values()].filter(entry => entry.bookmark === bookmark).flatMap(entry => entry.items) : [];
    // Editing would replace the attachment ID even if the pixels stayed identical.
    if (waiting) items.push(...(registry.visible()?.metadata.queue || []));
    if (!items.some(item => item.files)) return [];
    const tray = originalsInTray();
    if (items.some(item => item.bare)) return tray;
    const keys = attachedNow(), reserved = new Set(queuedFiles(items));
    return tray.filter((_, i) => reserved.has(keys[i]));
  }
  function waitingAttachments() {
    if (registry.opening() || selectedMode() !== "agent") return [];
    const context = registry.visible();
    const waiting = context && registry.isExecuting(context.runId) ? queueOf(context) : [];
    // Tray exchange runs before the new draft owns the field. Only renderQueue
    // may load paused messages here: that read can also remove delivered files.
    const paused = pausedOwner === window.auth?.currentUser?.uid && pausedChats.get(openChat());
    const keys = queuedFiles([...waiting, ...(paused?.items || [])]);
    if (!keys.length) return [];
    const current = attachedNow();
    return originalsInTray().filter((_, i) => keys.includes(current[i]));
  }
  function removeDelivered(chat, delivered) {
    const entry = pausedChats.get(chat);
    if (!entry || !delivered.length) return;
    const ids = new Set(queuedFiles(delivered.filter(item => Array.isArray(item.files))));
    if (ids.size) {
      const matches = file => ids.has(attachedNow([file], [file])[0]);
      // A receipt can arrive while another tab's copy is still uploading.
      for (const run of registry.list()) {
        const uploading = pausedUploads.get(run);
        if (uploading) pausedUploads.set(run, uploading.filter(file => !matches(file)));
      }
      App.draftFiles?.skipDelivered?.(entry.bookmark, ids);
      App.composerDrafts?.discardFiles?.(entry.bookmark, matches);
    }
    keepPaused(chat, entry.items.filter(item => !delivered.includes(item)));
  }
  function syncPausedReceipts() {
    if (!pausedOwner || pausedOwner !== window.auth?.currentUser?.uid) return;
    const known = sentNotes();
    for (const [chat, { items }] of pausedChats) removeDelivered(chat, items.filter(item => known.has(item.noteId)));
  }
  function pauseMessages(chat, items, bookmark, request = "") {
    const known = sentNotes(), queue = pausedFor(chat);
    for (const item of items) {
      if (known.has(item.noteId) || queue.some(other => other.noteId === item.noteId)) continue;
      queue.push({ key: ++queueSerial, noteId: item.noteId, sign_in: item.sign_in, text: item.text, ...heard(item), files: item.files, fileIds: item.fileIds, bare: item.bare,
        // The run may have read it: asked before it goes out (resumeMessages).
        request: item.request || (item.unsure || ["sending", "waiting", "now"].includes(item.state) ? request : "") });
    }
    keepPaused(chat, queue, bookmark);
  }
  // The saved answer can be the first evidence that a note was read just
  // before Stop, or a request arrived from a duplicate of this tab.
  function reconcilePaused(chat, turn) {
    const queue = pausedFor(chat);
    if (!queue.length || !turn) return;
    const seen = new Set((turn.agent_activity || []).map(readNoteId).filter(Boolean));
    const known = sentNotes();
    removeDelivered(chat, queue.filter(item => seen.has(item.noteId) || known.has(item.noteId)
      || followUpId([item]) === turn.client_request_id));
  }
  const idleHere = chat => selectedMode() === "agent" && !registry.opening() && !registry.awaited()
    && !registry.isExecuting(registry.visible()?.runId) && !moving() && openChat() === chat
    && selectedIdentity()?.chatId === chat;
  const checkPausedFiles = "Check the attachments of your paused messages before sending.";
  // The tray also holds files of paused messages. Only unclaimed files belong
  // to a new message. Keep payload, names, previews and removal on the same
  // selection. Undefined means the ordinary tray, null an uncertain owner.
  function messageFiles(chat, item = null) {
    const owners = pausedFor(chat).filter(entry => entry.files);
    if (!owners.length) return item ? { originals: [], payload: [], keys: [] } : undefined;
    if (App.draftFiles?.restoring || App.attachments?.isImporting?.()
        || owners.some(entry => entry.bare || !Array.isArray(entry.files))) return null;
    const reserved = owners.flatMap(entry => entry.files);
    const originals = originalsInTray(), payload = window.getAttachmentsPayload?.() || [];
    const keys = attachedNow(payload, originals);
    if (keys.length !== originals.length || new Set(keys).size !== keys.length
        || new Set(reserved).size !== reserved.length || without(reserved, keys).length) return null;
    const include = (_, index) => item ? item.files?.includes(keys[index]) : !reserved.includes(keys[index]);
    return { originals: originals.filter(include), payload: payload.filter(include), keys: keys.filter(include) };
  }
  // A single send follows the chosen item across moves. Releasing the
  // queue still requires the same head after consent or project selection.
  const startingNotes = new Set();
  function canStartPaused(chat, item, all) {
    if (!idleHere(chat)) return false;
    if (item.direct) return true;
    const queue = pausedFor(chat);
    return all ? queue[0] === item : queue.includes(item);
  }
  function resumeBlocker(item) {
    if (messageFiles(openChat(), item) === null) return "Check the attachments before resuming this message.";
    const google = App.agentGoogle?.blocker?.();
    if (google) return google.message;
    if (App.agentGoogle?.selection?.()) return "Clear your Google selection before resuming.";
    if (item.answers && waitsHere(selection())) return "";
    const blocker = sendBlocker();
    if (blocker) return blocker.message;
    if (waitsHere(selection())) return "Reconnect before resuming your messages.";
    return "";
  }
  function readyToResume({ chat, item, all, user, intent }) {
    return user === window.auth?.currentUser && registry.intent() === intent
      && canStartPaused(chat, item, all) && !sentNotes().has(item.noteId)
      && window.userCanAskQuestions?.() !== false && !resumeBlocker(item);
  }
  // Sends words nobody typed (reaction-bar.js). What stands in the field stays.
  async function tell(text) {
    const chat = openChat();
    if (!chat || !idleHere(chat)) {
      App.showPopup?.("The agent is still working. Try again when it is done.");
      return false;
    }
    // It resolves with the end of the answer. By then any chat can be open.
    const item = fresh(planComputer(chat), text, { direct: true });
    await resumeMessages(chat, item);
    return item.began === true;
  }
  // What was tapped under the answer (open-questions.js). An answer that is being written hears it on its way.
  // `out`: it is on its way; true once it is, or waits for the way back.
  async function answer(text, answers, out = () => {}) {
    const chat = openChat(), context = registry.visible();
    if (chat && context && registry.isExecuting(context.runId) && !registry.opening()) {
      const item = fresh(planRun(context), text, { answers, state: "queued", sent: Date.now(), goes: true });
      rememberDestination(context, item, []);
      queueOf(context).push(item);
      persistQueue(context);
      out();
      showQueue(context);
      if (readsMessages(context)) await deliver(context, item);
      return true;
    }
    if (moving()) { App.showPopup?.("Choose this chat’s model again to answer here."); return false; }
    if (!chat || !idleHere(chat)) return false;
    const item = fresh(planComputer(chat), text, { direct: true, answers, out });
    await resumeMessages(chat, item);
    return item.began === true;
  }
  async function resumeMessages(chat, item, { all = false } = {}) {
    if (!canStartPaused(chat, item, all) || startingNotes.has(item)) return;
    const paused = { chat, item, all, user: window.auth.currentUser, intent: registry.intent() };
    startingNotes.add(item);
    try {
      if (item.files) await App.draftFiles?.restoring;
      if (paused.user !== window.auth?.currentUser || !canStartPaused(chat, item, all)) return;
      if (sentNotes().has(item.noteId)) { removeDelivered(chat, [item]); return; }
      const blocker = resumeBlocker(item);
      if (blocker) { App.showPopup?.(blocker); return; }
      if (!isPlanId(selection().model_id) && App.aiConsent && !(await App.aiConsent.ensure({ plan: "" }))) return;
      if (item.request) {
        if (!readyToResume(paused)) return;
        const answer = await askBack({ metadata: { chatId: chat }, requestIdentity: item.request }, item);
        if (paused.user !== window.auth?.currentUser || !pausedFor(chat).includes(item)) return;
        if (answer === "read") {
          const next = all && readyToResume(paused) && pausedFor(chat)[1];
          markNotes([item.noteId], item.request);
          removeDelivered(chat, [item]);
          if (next) return resumeMessages(chat, next, { all: true });
          if (idleHere(chat)) App.toast?.({ message: "The agent already has this message." });
          return;
        }
        if (answer !== "withdrawn") {
          if (idleHere(chat)) App.showPopup?.("The message couldn’t be taken back. Try again.");
          return;
        }
        delete item.request;
        keepPaused(chat, pausedFor(chat));
      }
      if (readyToResume(paused)) await send(null, { paused });
    } finally { startingNotes.delete(item); }
  }
  // What an interrupted answer never read comes back without the accounts it was written under: the click to send it names them.
  function vouch(chat, items) {
    for (const item of items) item.sign_in ||= signIn(planComputer(chat));
  }
  function pausedRow(chat, item, index, active, continuing) {
    const row = createElement("div");
    row.className = "agent-queue-item";
    row.dataset.state = "paused";
    const text = createElement("span");
    text.className = "agent-queue-text";
    text.dataset.i18nSkip = "";
    text.textContent = text.title = App.lineNotes?.brief(item.text) ?? item.text;
    const state = createElement("span");
    state.className = "agent-queue-state";
    state.textContent = continuing ? "Sends after this response" : item.files ? "Paused with files" : "Paused";
    row.append(text, state);
    if (active) return row;
    text.id = `paused-message-${item.key}`;
    const action = (label, run) => {
      const button = createElement("button");
      button.type = "button";
      button.className = "agent-queue-now";
      button.textContent = label;
      button.setAttribute("aria-describedby", text.id);
      button.addEventListener("click", () => {
        if (sentNotes().has(item.noteId)) { syncPausedReceipts(); return; }
        if (idleHere(chat) && pausedFor(chat)[index] === item) run(pausedFor(chat));
      });
      row.append(button);
    };
    if (index) action("Move up", queue => {
      [queue[index - 1], queue[index]] = [item, queue[index - 1]];
      keepPaused(chat, queue);
    });
    action(pausedFor(chat).length > 1 ? "Send only this" : "Resume", () => { vouch(chat, [item]); resumeMessages(chat, item); });
    if (item.files) action("Move to field", queue => {
      if (questionField()?.value || passages().length || App.lineNotes?.has()) {
        App.showPopup?.("Clear the field before moving this message."); return;
      }
      const bookmark = { id: selectedIdentity().bookmarkId };
      if (App.composerDrafts?.giveBack({ metadata: {}, config: {}, bookmark }, unpacked([item]))) {
        if (item.bare) App.showPopup?.(attachAgain);
        markNotes([item.noteId], WITHDRAWN);
        keepPaused(chat, queue.filter(other => other !== item));
        focusField();
      }
    });
    row.append(...App.agentActivity.changeButtons(() => {
      if (!idleHere(chat) || pausedFor(chat)[index] !== item) return;
      markNotes([item.noteId], WITHDRAWN);
      removeDelivered(chat, [item]);
    }, { editable: false }));
    return row;
  }
  // The computer may report the same unread notes to the live run and
  // later in the saved chat. Only the ids are shared between tabs.
  const RETURNED_NOTES_KEY = "consensio.returnedNotes.v1";
  function returnOnce(ids) {
    let known = [];
    try { known = JSON.parse(localStorage.getItem(RETURNED_NOTES_KEY) || "[]"); } catch (_) { /* no storage */ }
    if (!Array.isArray(known)) known = [];
    const fresh = ids.filter(id => !known.includes(id));
    if (fresh.length) try { localStorage.setItem(RETURNED_NOTES_KEY, JSON.stringify([...known, ...fresh].slice(-200))); } catch (_) { /* no storage */ }
    return fresh;
  }
  function takeUnread(turn, queue = []) {
    const notes = (Array.isArray(turn?.unread_notes) ? turn.unread_notes : [])
      // A reaction is over with its answer: its words are for the model, nobody typed them.
      .filter(note => typeof note?.id === "string" && typeof note.text === "string" && note.text.trim() && !App.reactions?.read(note.text));
    // One whose POST had no answer: the computer took it after all.
    for (const item of queue) if (notes.some(note => note.id === item.noteId)) item.state = "waiting";
    const here = queue.map(item => item.noteId).filter(Boolean);
    const fresh = returnOnce([...here, ...notes.map(note => note.id)]);
    // Files uploaded by another tab have no local originals here. A paused
    // message must never resume with only the caption or an unrelated file.
    return notes.filter(note => fresh.includes(note.id) && !here.includes(note.id)).map(note => ({
      text: note.text, ...spokenOf(note), state: "waiting", noteId: note.id,
      ...(note.note_files?.length ? { files: true, bare: true } : {}),
    }));
  }
  function returnUnread(basis) {
    const user = window.auth?.currentUser;
    if (!user || !basis.currentTurn?.unread_notes?.length) return;
    // Mark them returned only after the drawing, in the same login.
    setTimeout(() => {
      if (user !== window.auth?.currentUser) return;
      const items = takeUnread(basis.currentTurn);
      if (!items.length) return;
      if (interrupted(basis.currentTurn)) { pauseMessages(basis.chatId, items, basis.bookmarkId); return; }
      const back = unpacked(items);
      if ((back.text || back.quote) && App.composerDrafts?.giveBack({ metadata: {}, config: {}, bookmark: { id: basis.bookmarkId } }, back)
          && items.some(item => item.bare)) App.showPopup?.(attachAgain);
    }, 0);
  }
  // Switching chats changes the picker, the tray and the field. Only a
  // message whose destination was known at Send can go without that UI.
  const destinations = new WeakMap();
  function rememberDestination(context, item, files) {
    const { config, metadata } = context;
    if (!canWait(context, files) || config.away || config.coordinates || config.temporary || !context.bookmark.id) return;
    const pick = selection(), device = planRun(context);
    if (!pick.model_id || pick.model_id !== config.agentSettings?.model_id || (device || "") !== (pick.device_id || "")) return;
    const settings = { model_id: pick.model_id, reasoning_effort: byId("agentReasoningEffort")?.value || "default" };
    const timezone = deviceTimezone();
    if (device) {
      if (App.connectSeveral?.on?.()) return;
      destinations.set(item, { ...settings, timezone, files, device, sign_in: item.sign_in, project: config.planProject,
        ...App.connectAccess?.asCopy(config.ownCopy), check: metadata.check });
    } else {
      if (isPlanId(pick.model_id) || App.agentGoogle?.selection?.() || App.agentGoogle?.consent?.()) return;
      const comparisonModels = comparisonSelection();
      if (!hasValidComparisonSelection(comparisonModels)) return;
      const body = askBody({ bookmarkId: context.bookmark.id, settings, reviewerMode: App.words.reviewerSetting(), comparisonModels });
      destinations.set(item, { ...settings, timezone, files, body });
    }
  }
  function sendOffscreen(context, chat, queue) {
    const [item] = queue;
    const destination = destinations.get(item);
    if (!destination || queue.length !== 1 || item.state !== "queued" || item.unsure || item.again
        || !chat || context.bookmark.released || pausedFor(chat).length || sentNotes().has(item.noteId)
        || (destination.device || "") !== planComputer(chat) || !App.connectOutbox?.put) return false;
    const bookmark = context.bookmark.id;
    const matches = file => item.files.includes(attachedNow([file], [file])[0]);
    if (item.files) {
      const tray = App.composerDrafts?.files?.().find(([key]) => key === bookmark)?.[1] || [];
      const kept = tray.filter(matches);
      if (kept.length !== item.files.length || destination.files.some((file, i) =>
        file.data !== kept[i].data || file.name !== kept[i].name || item.files[i] !== attachedNow([kept[i]], [kept[i]])[0])) return false;
    }
    const id = followUpId(queue);
    App.connectOutbox.put(chat, { ...destination, id, text: item.text, ...heard(item) }, { separate: true })
      .catch(() => false).then(stored => {
        if (!registry.isAuthCurrent(context) || context.bookmark.deleted) return;
        if (!stored) {
          pauseMessages(chat, queue, bookmark);
          renderQueue();
          return;
        }
        if (item.files) {
          App.draftFiles?.skipDelivered?.(bookmark, new Set(item.files));
          App.composerDrafts?.discardFiles?.(bookmark, matches);
        }
      });
    return true;
  }
  // The next paused message is released only by the successful turn that
  // took its predecessor, never by a hold decision, a retry or a replay.
  function flushQueue(context, reason = "") {
    if (editing?.context === context) {
      if (reason === "logout" || !registry.isAuthCurrent(context)) {
        delete context.metadata.waitingDraft;
        editing.close();
      } else if (queueOf(context).includes(editing.item) && !editing.item.retired) {
        // Reserve before waiting for a DELETE or file restore. A duplicated
        // tab may already be finishing the same response.
        editing.ended();
      }
    }
    if (reason === "bookmark_deleted" || context.bookmark.deleted) return;
    const chat = context.metadata.chatId || context.basis?.chatId;
    const pause = chat && !context.config.temporary && (reason === "user" || interrupted(context.consensus.completedTurn)
      || interrupted(context.consensus.error));
    // One is just being taken back: until that is said, nobody knows whether it goes out.
    const leaving = queueOf(context).map(item => item.leaving).filter(Boolean);
    if (leaving.length && reason !== "logout") {
      // Stop can be confirmed before a DELETE returns. Its pending record
      // is gone then, so secure all other notes before yielding to the network.
      if (pause && registry.isAuthCurrent(context)) {
        const ready = queueOf(context).filter(item => !item.leaving && !item.retired && !item.read);
        for (const item of ready) item.retired = true;
        if (planRun(context)) returnOnce(ready.map(item => item.noteId));
        if (ready.length) pauseMessages(chat, ready, context.bookmark.id, planRun(context) ? "" : context.requestIdentity);
      }
      Promise.all(leaving).then(() => flushQueue(context, reason));
      return;
    }
    const restoring = App.draftFiles?.restoring;
    if (restoring && !reason && hasAnswered(context) && queueOf(context).some(item => item.fileIds)) {
      restoring.then(() => flushQueue(context, reason));
      return;
    }
    const gone = sentNotes();
    const queue = queueOf(context).splice(0).filter(item => !item.retired && !item.read && gone.get(item.noteId) !== WITHDRAWN);
    // A plan's own messages wait for the user: the computer had them already.
    const own = Boolean(planRun(context)) && reason !== "logout";
    if (own) queue.unshift(...takeUnread(context.consensus?.completedTurn, queue));
    const taken = own && queue.some(item => item.state === "waiting" || item.state === "now");
    persistQueue(context);
    renderQueue();
    // An open pause ends with the response too.
    renderHold();
    if (!registry.isAuthCurrent(context)) return;
    // Keep each picture with its own caption. The sequential outbox can
    // release one message per successful answer without touching a new draft.
    const separate = chat && !context.config.temporary && reason !== "logout" && !pause && queue.some(item => item.files)
      && (queue.some(item => item.afterAnswer && item.files) || queuedFiles(queue).length > App.attachments?.maxFiles
        || (own && queue.filter(item => item.fileIds).length > 1));
    if (!reason && !pause && !taken && !context.metadata.nextPaused && hasAnswered(context)
        && !registry.onScreen(context.runId) && sendOffscreen(context, chat, queue)) return;
    const next = context.metadata.nextPaused || (separate && queue[0].noteId);
    delete context.metadata.nextPaused;
    if (next && hasAnswered(context) && !taken && reason !== "logout") {
      // New words that also had to wait go behind the released messages.
      if (queue.length) pauseMessages(chat, queue, context.bookmark.id);
      if (registry.onScreen(context.runId)) {
        setTimeout(() => {
          if (!registry.isAuthCurrent(context) || !registry.onScreen(context.runId)) return;
          const item = pausedFor(chat)[0];
          if (item?.noteId === next) resumeMessages(chat, item, { all: true });
        }, 0);
      }
      return;
    }
    if (!queue.length) return;
    // A logout empties the field for whoever uses this browser next
    // (resetLoadedRunAfterLogout): said, never put back there.
    if (reason === "logout") {
      App.showPopup?.("Your waiting message was not sent: you logged out before the response ended.");
      return;
    }
    if (pause || separate) {
      pauseMessages(chat, queue, context.bookmark.id, planRun(context) ? "" : context.requestIdentity);
      return;
    }
    const input = window.document?.getElementById("questionInput");
    if (!input) return;
    // A message without a reliable destination goes back to its own draft.
    const elsewhere = () => returnWaiting(context, queue,
      App.t("Not sent: “{text}”. You had opened another chat before the response ended.", { text: queueStart(queue) }),
      context.metadata.draftRestored ? context.metadata.draftQuestion : "");
    if (!registry.onScreen(context.runId)) { elsewhere(); return; }
    const { text, quote, spoken } = unpacked(queue);
    const answered = hasAnswered(context) && !taken;
    // An older record or a Drive attachment has no restorable identity.
    const bare = queue.some(item => item.bare);
    // Nor with files the user has put there since, also when it waits without any.
    const theirs = queuedFiles(queue);
    const filesChanged = (expected = theirs) => {
      const available = messageFiles(chat);
      if (available === null) return true;
      const now = available?.keys ?? attachedNow();
      return App.attachments?.isImporting?.() || now.length !== expected.length || without(now, expected).length > 0;
    };
    let changed = filesChanged();
    const backInField = () => {
      // Older text first: a new draft follows the waiting message, the run's
      // own question (restoreUnsentDraft, refused before it started) leads it.
      const ownQuestion = context.metadata.draftRestored
        && input.value.trim() === String(context.metadata.draftQuestion || "").trim();
      input.value = !input.value.trim() ? text : ownQuestion ? `${input.value}\n\n${text}` : `${text}\n\n${input.value}`;
      App.dictated.add(input, spoken);
      if (quote) App.quote.set(App.quote.both(App.quote.snapshot(), quote));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      App.showPopup?.(answered && bare ? "Your waiting message is back in the field. Its files were lost when the page reloaded, please attach them again."
        : bare ? attachAgain
        : answered && changed ? "Your waiting message is back in the field: the attached files have changed."
        : answered ? "Your waiting message is back in the field, before your new text."
          : "Your waiting message is back in the field: the response ended before it could take it.");
    };
    // Comments written meanwhile are a new draft as well: they never go out by themselves.
    const drafted = () => Boolean(input.value.trim()) || App.lineNotes?.has() === true || passages().length > 0;
    if (answered && !bare && !changed && !drafted()) {
      setTimeout(() => {
        if (!registry.isAuthCurrent(context)) return;
        if (!registry.onScreen(context.runId)) { elsewhere(); return; }
        // Typed, sent or attached something else in that moment.
        if (changed ||= filesChanged()) { backInField(); return; }
        if (drafted() || registry.isExecuting(registry.visible()?.runId)) { backInField(); return; }
        const left = unsentElsewhere(queue);
        if (!left.length) return;
        if (left.length !== queue.length && filesChanged(queuedFiles(left))) {
          returnWaiting(context, left, "Your waiting message is back in the field: the attached files have changed.");
          return;
        }
        const { text: words, quote: notes, spoken: dictated } = unpacked(left);
        input.value = words;
        App.dictated.set(input, dictated);
        if (notes) App.quote.set(App.quote.both(App.quote.snapshot(), notes));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        // Two notes written on opposite sides of a switch must not travel together.
        if (left.some(item => item.sign_in !== left[0].sign_in)) return;
        following = { text: words, id: followUpId(left), notes: left.map(item => item.noteId), items: left };
        window.sendQuestion?.({ unasked: true });
      }, 0);
      return;
    }
    backInField();
  }
  // Its files lie at the field until then: the line says that they go with it.
  const FILES_LABEL = "With the file, after this response";
  const queueLabels = { queued: "Sends after this response", sending: "Sending…", waiting: "Read before the next step",
    now: "Sending now…", leaving: "Taking it back…" };
  // As the Ctrl+K of the chat search (app-init.js): Cmd on a Mac.
  const onApple = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  const nowShortcut = onApple ? "Cmd+Enter" : "Ctrl+Enter";
  const hurryKeys = onApple ? "Meta+Enter" : "Control+Enter";
  const hurryTitle = `Stop the current step and give the agent this message now (${nowShortcut})`;
  // Sent and not read yet: these stand in the turn as the user's messages.
  // One that goes out after the response has its line above the field alone.
  const inTurn = item => item.state !== "queued" || !item.tried || Boolean(item.again);
  function steeringOf(context) {
    const items = queueOf(context).filter(inTurn);
    if (!items.length) return { keys: context.metadata.noteKeys };
    const states = items.map(item => item.state);
    const label = labelOf(context, ["now", "sending", "waiting"].reduce((found, state) => found || items.find(item => item.state === state), null) || items.find(item => item.again) || items.find(item => item.state === "queued") || items[0]);
    const hurry = !states.includes("now") && items.some(item => item.state === "waiting" && !item.read)
      ? { title: hurryTitle, keys: hurryKeys, run() { hurryWaiting(context); focusField(); } } : null;
    return { items: items.map(item => ({ ...item, change: withdrawable(context, item) ? edit => changeWaiting(context, item, edit) : null })),
      keys: context.metadata.noteKeys, label, hurry };
  }
  function focusField() {
    if (!App.nativeChat?.focus()) questionField()?.focus({ preventScroll: true });
  }
  // The turn first, in the same frame as the field empties: whether the
  // message stands on screen there decides whether it needs a line here.
  function showQueue(context) {
    if (registry.isVisible(context.runId)) registry.update(context.runId, () => {});
    renderQueue(true);
  }
  // Decided once: a line above the field must not come and go with the scroll.
  function decideRow(item) {
    const host = byId("agentAnswerActivity");
    // Just sent: the chat goes to it, wherever the user was reading.
    const goes = item.goes;
    delete item.goes;
    if (goes && App.chatScroll?.reach?.(App.agentActivity?.messageOf?.(host, item.key))) { item.row = false; return; }
    const field = questionField()?.closest(".chat-input-container")?.getBoundingClientRect();
    item.row = !App.agentActivity?.showsMessage?.(host, item.key,
      field?.height ? field.top : undefined);
  }
  // `drawn`: the turn shows the queue as it is now. A caller in the middle of
  // the registry's update comes before the turn is drawn and leaves the
  // decision to the end of it.
  function renderQueue(drawn = false) {
    if (!window.document?.body) return;
    const chat = selectedMode() === "agent" && !registry.opening() ? openChat() : "";
    const paused = pausedFor(chat);
    App.attachments?.syncQueued?.();
    const host = byId("agentQueue");
    if (!host) return;
    const context = registry.visible();
    const queue = selectedMode() === "agent" && context && registry.isExecuting(context.runId) ? queueOf(context) : [];
    for (const item of queue) if (item.row === undefined && inTurn(item)) {
      if (drawn) decideRow(item);
      else { queueMicrotask(() => renderQueue(true)); break; }
    }
    const rows = queue.filter(item => !inTurn(item) || item.row);
    // Waits for the chat's computer, not for a run of this page.
    const outbox = selectedMode() === "agent" && !registry.opening() ? App.connectOutbox?.waiting(openChat()) || [] : [];
    const active = Boolean(paused.length && !idleHere(chat));
    const continuing = active && Boolean(context?.metadata.nextPaused);
    const signature = JSON.stringify([rows.map(item => [item.key, labelOf(context, item), changeable(context, item)]),
      outbox, paused.map(item => item.key), active, continuing]);
    if (host.dataset.signature === signature) return;
    host.dataset.signature = signature;
    host.replaceChildren(...rows.map(item => {
      const row = createElement("div");
      row.className = "agent-queue-item";
      row.dataset.state = item.state;
      const text = createElement("span");
      text.className = "agent-queue-text";
      // The user's own words: never translated.
      text.dataset.i18nSkip = "";
      const names = item.fileNames?.join(", ");
      const words = App.lineNotes?.brief(item.text) ?? item.text;
      text.textContent = names && names !== words ? `${names} · ${words}` : words;
      const state = createElement("span");
      state.className = "agent-queue-state";
      state.textContent = labelOf(context, item);
      row.append(text, state);
      if (item.state === "waiting" && !item.read) {
        // A quiet link, as on the pause card: the message goes in after the
        // calls under way unless the user wants it in now.
        const now = createElement("button");
        now.type = "button";
        now.className = "agent-queue-now";
        now.textContent = "Send now";
        now.title = hurryTitle;
        now.setAttribute("aria-keyshortcuts", hurryKeys);
        now.addEventListener("click", () => {
          hurry(context, item);
          focusField();
        });
        row.append(now);
      }
      if (changeable(context, item)) row.append(...App.agentActivity.changeButtons(edit => changeWaiting(context, item, edit)));
      return row;
    }), ...paused.map((item, index) => pausedRow(chat, item, index, active, continuing)),
      ...outbox.map(item => App.connectOutbox.draw(item)));
    if (paused.length && !active) {
      const hint = createElement("span");
      hint.className = "agent-queue-state";
      hint.textContent = "Sending a new message also resumes the queue.";
      if (paused.length > 1) {
        const first = paused[0], all = createElement("button");
        all.type = "button";
        all.className = "agent-queue-now agent-queue-all";
        all.textContent = "Resume all";
        all.addEventListener("click", () => { vouch(chat, pausedFor(chat)); resumeMessages(chat, first, { all: true }); });
        hint.prepend(all);
      }
      host.append(hint);
    }
    host.hidden = !rows.length && !outbox.length && !paused.length;
  }
  // A reviewer paused the work for the user (agent_audit.py halt,
  // DelegationLoop.request_hold): one card above the field
  // until the user decides. The agent never learns of it: going on changes
  // nothing for it, a message written now reaches it like any message
  // written while it works, and Stop is the Stop button. Without a decision
  // the response stops after timeout_seconds (30 min).
  // A pause with `gate` (agent_gate.py) comes before a step
  // that acts outside the workspace runs: it runs only if the user lets it.
  // "unchecked": not every reviewer could answer for it (one that failed or
  // paused never counts as a go), so no reviewer and no reason.
  const holdKinds = { safety: "Security-critical step", harm: "Possible damage", off_goal: "Far off your request",
    injection: "Prompt injection", unchecked: "Not checked" };
  let holdTimer = null;
  let shownHold = null; // what the card in #agentHold asks (hold-guard.js)
  // Every card names its deadline only in its last minutes: "Stops in 30
  // minutes" from the first second is a threat that does not count for 25
  // minutes.
  const CLOCK_MINUTES = 5;
  // A move of the main field's words into the key field says so this long.
  const MOVED_NOTE_MS = 6000;
  function openHold(context) {
    const hold = context?.metadata?.hold;
    return hold && registry.isExecuting(context.runId) && registry.isAuthCurrent(context) ? hold : null;
  }
  // A replay of this question may keep the field. Its name alone identifies
  // neither the question nor the workspace the value was intended for.
  function secretScope(context, hold) {
    return hold?.ask === "secret" ? JSON.stringify([context.runId, context.metadata.chatId,
      context.requestIdentity, hold.id, hold.secret]) : undefined;
  }
  function waitingFor(context, seen) {
    const hold = openHold(context);
    if (hold && App.holdGuard.same(App.holdGuard.seen(hold), seen)
        && seen.secretScope === secretScope(context, hold)) return hold;
    renderHold();
    return null;
  }
  function holdClock(hold) {
    // Only a deadline the user's computer named.
    if (hold.plan && !(hold.timeout_seconds > 0)) return "";
    // The server's time, unless this clock runs behind it.
    const at = Date.parse(hold.at);
    const since = Number.isFinite(at) ? Math.min(at, hold.receivedAt) : hold.receivedAt;
    const left = since + (Number(hold.timeout_seconds) || 1800) * 1000 - Date.now();
    const minutes = Math.ceil(left / 60000);
    if (minutes > CLOCK_MINUTES) return "";
    // What happens then: the agent's own question goes on without an
    // answer, a domain stays closed and the work goes on, a reviewer's
    // pause stops the response.
    if (hold.ask) {
      return minutes > 1 ? App.t("The agent waits {count} more minutes", { count: minutes })
        : "The agent waits less than a minute more";
    }
    if (hold.domain || hold.access) {
      return minutes > 1 ? App.t("Not allowed in {count} minutes without your decision", { count: minutes })
        : "Not allowed within a minute without your decision";
    }
    return minutes > 1 ? App.t("Stops in {count} minutes without your decision", { count: minutes })
      : "Stops within a minute without your decision";
  }
  // A decision's POST (…/hold, …/secret) within DECISION_TIMEOUT_MS: on a
  // half-open connection it hung for minutes, every button of the card
  // locked and nothing said so. The pressed button says it is on its
  // way meanwhile, and the Stop button beside the field stays a Stop.
  const DECISION_TIMEOUT_MS = 15000;
  async function postDecision(context, path, body, { sign } = {}) {
    const url = `/agent/chats/${encodeURIComponent(context.metadata.chatId)}/requests/${encodeURIComponent(context.requestIdentity)}/${path}`;
    let response = null, data = {};
    try {
      await App.withRequestDeadline(async signal => {
        const token = await context.auth.user.getIdToken();
        if (signal.aborted || !registry.isAuthCurrent(context)) return;
        const payload = typeof body === "function" ? body() : body;
        if (!payload) return;
        response = await chatFetch(url, { method: "POST", body: JSON.stringify(payload), signal, ...(sign === undefined ? {} : { sign }),
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
        if (!response.ok) data = await response.json().catch(() => ({}));
      }, { timeoutMs: DECISION_TIMEOUT_MS });
    } catch (_) { response = null; }
    return { response, data: data && typeof data === "object" ? data : {} };
  }
  // A refusal the user can act on says the server's own sentence (in their
  // language); anything else, a lost connection or an internal error, the
  // card's. In the card, where the user acted, not in a toast (a toast
  // said "Internal error" and the card looked as before).
  const DECISION_REFUSALS = new Set(["notes_full", "invalid_action", "vm_unavailable"]);
  function refusal(data, fallback) {
    return DECISION_REFUSALS.has(data.code) && typeof data.error === "string" && data.error ? data.error : fallback;
  }
  // "choose" carries the place of the answer picked on a choice card, and
  // every decision the card's `revision` the user saw: a
  // reviewer's halt that joined the card after it opens as the next card
  // instead of counting as decided with it.
  // `choices`: the places of several answers. A question of the user's own
  // computer takes a yes only from a browser that is allowed there (`proof`).
  // `seen`: what stood on the card. A card can outlive its question, while it
  // fades or while the browser is being allowed, and the run may wait for
  // another one by then: a yes never counts for that one, the card of the
  // one that waits comes instead.
  async function decideHold(context, seen, action, text = "", choice = null, choices = null, dictated = false) {
    let hold = waitingFor(context, seen);
    if (!hold || hold.deciding) return false;
    // The card itself may gain another reason while the sign-in is refreshed.
    seen = { ...seen };
    const { revision } = seen;
    const signs = hold.proof === true && action !== "deny";
    if (signs) {
      if (!(await App.connectAccess?.ready(planRun(context)))) return false;
      hold = waitingFor(context, seen);
      if (!hold || hold.deciding) return false;
    }
    if (hold.ask === "secret" && action === "deny") {
      App.composerDrafts?.discardSecret?.(context, { pending: true });
      hold.movedUntil = 0;
    }
    const tried = Boolean(hold.failed);
    hold.deciding = action;
    hold.failed = "";
    renderHold();
    if (action === "auto") {
      const wrong = await App.connectAccess.autoAt(planRun(context), context.metadata.chatId, App.connect.planOf(context.config.agentSettings?.model_id));
      if (wrong === "") holdDone(context, hold);
      else {
        undecided(context, hold, wrong || "");
        renderHold();
      }
      return wrong === "";
    }
    const decision = { id: hold.id, action, text, ...(dictated ? { dictated } : {}), revision, ...(choice === null ? {} : { choice }), ...(choices ? { choices } : {}),
      ...(action === "continue" && seen.mcpHash ? { mcp_hash: seen.mcpHash } : {}), ...(seen.shown && action !== "deny" ? { shown: seen.shown } : {}),
      // This yes consens has to hear as well: it starts nothing without it.
      ...(action === "continue" && hold.access?.kind === "cloud" ? { consens_cloud: true } : {}) };
    const { response, data } = await postDecision(context, "hold", () => waitingFor(context, seen) && decision, { sign: signs });
    if ((!response || seen.secretScope) && !waitingFor(context, seen)) {
      // A joined review reason can keep the card while invalidating the click.
      undecided(context, hold);
      renderHold();
      return false;
    }
    // Decided, or the response or the pause is over (decided in another
    // tab): the card goes, the activity keeps the record. True only when
    // this decision, and a message with it, was taken.
    if (response && (response.ok || data.code === "not_running" || data.code === "hold_over")) {
      holdDone(context, hold);
      if (!response.ok) App.holdGuard.late(tried);
      return response.ok;
    }
    // Refused (no room for another message) or lost: the card stays until
    // the run says the pause is over, so a decision stays possible; the
    // Stop button beside the field always is.
    undecided(context, hold, planRun(context) ? App.connectAccess?.refused(planRun(context), response ? data.code : "device_offline")
      : refusal(data, "Your decision did not reach the server. Try again."));
    renderHold();
    return false;
  }
  // By the pause's id: the stream may have sent the same pause again
  // meanwhile, as a new object (hold.receive keeps its decision on the way).
  function holdDone(context, hold) {
    context.metadata.holdDecided = hold.id;
    if (context.metadata.hold?.id === hold.id) {
      context.metadata.hold = null;
      if (hold.ask === "secret") App.composerDrafts?.discardSecret?.(context);
    }
    renderHold();
    registry.update(context.runId, () => {});
  }
  function undecided(context, hold, failed = "") {
    hold.deciding = null;
    hold.failed = failed;
    if (context.metadata.hold?.id === hold.id) Object.assign(context.metadata.hold, { deciding: null, failed });
  }
  // The key the agent asked for (ask_user with secret, agent_secrets.py):
  // it goes from this field to the workspace alone (POST
  // .../secret), never into the chat, and the field is no form, so nothing
  // ever sends it by GET. Saved, the server answers the card. A text area
  // whose letters show as dots, not a password field: Chrome offered to save
  // a password field's value as the account's password once it disappeared,
  // and a single line dropped the line breaks of a PEM key. Enter saves,
  // Shift+Enter starts a new line.
  async function saveSecret(context, seen, input) {
    const hold = waitingFor(context, seen);
    if (!hold || hold.deciding) return;
    if (!input.value.trim()) {
      input.focus();
      return;
    }
    hold.deciding = "secret";
    hold.failed = "";
    renderHold();
    // Authentication can outlive the card. Read the value only when the
    // request can actually leave, while its original field is still mounted.
    const { response, data } = await postDecision(context, "secret", () =>
      input.isConnected && registry.onScreen(context.runId) && waitingFor(context, seen) && input.value.trim()
        ? { id: hold.id, value: input.value } : null);
    if (!waitingFor(context, seen)) return;
    if (response && (response.ok || data.code === "not_running" || data.code === "hold_over")) {
      input.value = "";
      holdDone(context, hold);
      // The card is gone, so only a toast can report the server's refusal.
      if (data.code === "hold_over" && typeof data.error === "string" && data.error) App.showPopup?.(data.error);
      return;
    }
    undecided(context, hold, refusal(data, "The key did not reach your workspace. Try again."));
    renderHold();
  }
  function secretField(hold, save) {
    const name = String(hold.secret || "");
    const field = createElement("div");
    field.className = "agent-ask-secret";
    const input = createElement("textarea");
    input.className = "agent-ask-secret-input";
    input.rows = 1;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocorrect", "off");
    input.dataset.i18nSkip = "";
    input.placeholder = name;
    input.setAttribute("aria-label", App.t("Paste {name}", { name }));
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || App.isComposingKey(event)) return;
      event.preventDefault();
      save(input);
    });
    const note = createElement("p");
    note.className = "agent-ask-secret-note";
    note.dataset.i18nSkip = "";
    note.textContent = App.t("Saved in your workspace as {path} for the agent’s commands, never in the chat. Only for keys like this one: a password you type in the browser yourself.",
      { path: `~/.secrets/${name}` });
    field.append(input, note);
    return field;
  }
  // Why the work waits, one line each (data-reason). A reviewer's pause: the
  // kind first, then the reviewer's own sentence (already in the user's
  // language) and, quietly after it, who said it. A
  // domain request: what the reviewers made of it (no concern, their
  // concern, or that not every one could look). A second halt on the open
  // pause comes as the same pause with more `reasons`: renderHold
  // swaps these lines and the title in place, so a decision on its way and
  // the words in the field stay.
  function holdReasons(hold) {
    return Array.isArray(hold.reasons) ? hold.reasons.filter(item => item && typeof item === "object") : [];
  }
  function holdCalls(hold) {
    return Array.isArray(hold.step_calls) ? hold.step_calls.filter(item => item && typeof item === "object") : [];
  }
  function reasonLines(hold) {
    const listed = holdReasons(hold);
    const said = item => {
      const line = createElement("p");
      line.className = "agent-hold-reason";
      line.dataset.reason = "";
      const kind = holdKinds[item.kind];
      if (kind && item.kind !== "unchecked") {
        const label = createElement("strong");
        label.className = "agent-hold-kind";
        label.textContent = kind;
        line.append(label, " ");
      }
      const text = createElement("span");
      text.className = "agent-hold-reason-text";
      text.dataset.i18nSkip = "";
      text.textContent = String(item.reason || "");
      line.append(text);
      if (item.reviewer) {
        const by = createElement("span");
        by.className = "agent-hold-by";
        by.dataset.i18nSkip = "";
        by.textContent = String(item.reviewer);
        line.append(" ", by);
      }
      return line;
    };
    const plain = text => {
      const line = createElement("p");
      line.className = "agent-hold-reason";
      line.dataset.reason = "";
      line.textContent = text;
      return line;
    };
    const own = { kind: hold.kind, reason: hold.reason, reviewer: hold.reviewer };
    if (hold.domain) {
      if (hold.review === "halt" || listed.length) return (listed.length ? listed : [own]).map(said);
      // "off": the user's setting has no reviewers here (Settings > Agent).
      return [plain(hold.review === "go" ? "The reviewers see no problem with it."
        : hold.review === "off" ? "Your reviewers are off, so only you decide." : "Not every reviewer could check this request.")];
    }
    // "unchecked": no reviewer paused it, none could answer for it; what the
    // step would do, in a sentence. A reviewer that pauses on it later stands
    // under its name.
    if (hold.kind === "unchecked" && !listed.length) return [plain("This step runs only with your OK.")];
    return (listed.length ? listed : [own]).map(said);
  }
  function reasonsKey(hold) {
    return JSON.stringify([hold.reason || "", hold.review || "", holdReasons(hold).map(item => [item.reviewer || "", item.reason || ""])]);
  }
  // The title counts who paused (two reviewers read "A reviewer paused
  // the work"). Whole sentences, so every language says them its way.
  function holdTitle(hold) {
    if (hold.kind === "unchecked") return "Not every reviewer could check this step";
    const count = Math.max(1, holdReasons(hold).length);
    if (hold.gate) {
      return count === 1 ? "A reviewer paused before a step" : count === 2 ? "Two reviewers paused before a step"
        : App.t("{count} reviewers paused before a step", { count });
    }
    return count === 1 ? "A reviewer paused the work" : count === 2 ? "Two reviewers paused the work"
      : App.t("{count} reviewers paused the work", { count });
  }
  // The button last pressed on a card: it says the decision is on its way.
  let pressedButton = null;
  function holdButton(label, className, onClick) {
    const button = createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    if (onClick) button.addEventListener("click", event => { pressedButton = button; onClick(event); });
    return button;
  }
  // What a model step was about to do, in a sentence (agent_audit.halt_step
  // step_calls), not 'browser: {"action": "click", "ref": "e14"}' or a
  // memory change's whole JSON. The element as the browser's read
  // named it; the words are data. Any other call stays code ("").
  function callWords(call) {
    const text = String(call.text || ""), target = String(call.target || "");
    if (call.tool === "update_memory") {
      if (call.action === "delete") return App.t("Forget a memory");
      if (!text) return App.t("Change your memory");
      return call.action === "update" ? App.t("Change a memory: “{text}”", { text }) : App.t("Remember: “{text}”", { text });
    }
    if (call.tool !== "browser") return "";
    switch (call.action) {
      case "open": return text ? App.t("Opens {text}", { text }) : App.t("Uses the browser");
      case "click": return target ? App.t("Clicks “{target}”", { target }) : App.t("Clicks on the page");
      case "type":
        if (target) {
          return call.enter ? App.t("Types “{text}” into “{target}” and sends it", { text, target })
            : App.t("Types “{text}” into “{target}”", { text, target });
        }
        return call.enter ? App.t("Types “{text}” and sends it", { text }) : App.t("Types “{text}”", { text });
      case "select": return App.t("Chooses “{text}”", { text });
      case "key": return App.t("Presses {text}", { text });
      case "upload": return App.t("Uploads {text}", { text });
      case "download": return text ? App.t("Downloads {text}", { text }) : App.t("Downloads the file on the page");
      default: return App.t("Uses the browser");
    }
  }
  // Where the reviewer saw it, in the activity's words ("Browser",
  // "Memory", "In the file tabelle.csv"), and the words themselves
  // (agent_audit.halt_step: the reviewer's quote where the entry holds it).
  // A command or a file's rows stand in the code field and scroll inside it;
  // a cut line fades out. A pause saved before 2026-10-27 has no
  // step_kind: "name: text".
  function holdEvidence(hold) {
    const box = createElement("figure");
    box.className = "agent-hold-evidence";
    const label = createElement("figcaption");
    label.className = "agent-hold-evidence-label";
    const kind = hold.step_kind;
    const calls = kind === "call" ? holdCalls(hold) : [];
    const tools = [...new Set(calls.map(call => String(call.tool || "")))];
    if (kind === "file" && hold.step_source) {
      label.dataset.i18nSkip = "";
      label.textContent = App.t("In the file {name}", { name: String(hold.step_source) });
    } else {
      label.textContent = kind === "result" ? App.agentActivity?.toolName?.(hold.step_name) || "Tool result"
        : tools.length === 1 && tools[0] ? App.agentActivity?.toolName?.(tools[0]) || "The agent’s step"
        : kind === "context" || kind === "file" ? "What the agent received"
        : hold.gate ? "The step that has not run yet" : "The agent’s step";
    }
    // The work log's number only for those who can open the log (admins).
    if (hold.entry) {
      const step = createElement("span");
      step.className = "admin-only";
      step.dataset.i18nSkip = "";
      step.textContent = ` · ${App.t("Step {entry}", { entry: hold.entry })}`;
      label.append(step);
    }
    box.append(label);
    const code = value => {
      const text = createElement("pre");
      text.className = "agent-hold-evidence-text";
      text.dataset.i18nSkip = "";
      text.textContent = value;
      return text;
    };
    if (!calls.length) {
      box.append(code(kind ? String(hold.step) : `${hold.step_name ? `${hold.step_name}: ` : ""}${hold.step}`));
      return box;
    }
    for (const call of calls) {
      const words = callWords(call);
      if (!words) { box.append(code(String(call.text || ""))); continue; }
      const line = createElement("p");
      line.className = "agent-hold-evidence-words";
      line.dataset.i18nSkip = "";
      line.textContent = words;
      box.append(line);
    }
    return box;
  }
  // A code field longer than it shows fades out at its cut instead of
  // ending in half a line, until it is scrolled to its end.
  function fadeCut(field) {
    const cut = () => field.classList.toggle("is-cut", field.scrollTop + field.clientHeight < field.scrollHeight - 1);
    field.addEventListener("scroll", cut, { passive: true });
    cut();
  }
  // One family: every card above the field is built like the agent's own
  // questions. Its glyph hangs in a tinted circle left of the words;
  // title, words, evidence and the decision share one edge. One filled
  // button and at most one link: the field below takes a message to the
  // agent (steer: its placeholder says so while a card is open), and Stop is
  // the Stop button there.
  const holdGlyphs = {
    // Two bars: the work pauses.
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5v11M15 6.5v11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"></path></svg>',
    // A globe: an address on the web.
    domain: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"></circle><path d="M3.5 12h17M12 3.5c2.6 2.4 3.6 5.4 3.6 8.5s-1 6.1-3.6 8.5c-2.6-2.4-3.6-5.4-3.6-8.5s1-6.1 3.6-8.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"></path></svg>',
    // A pointer: the user's hand in the browser.
    browser: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 4.5l11 6.6-4.8 1.3 2.8 5.3-2.2 1.2-2.8-5.4-4 3.6z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"></path></svg>',
    // A question: before a step, and the choice card's.
    confirm: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.2 9.2a2.9 2.9 0 1 1 4.2 2.6c-.9.5-1.4 1.1-1.4 2v.6M12 17.6v.1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"></path></svg>',
    // A key.
    secret: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15.5" r="3.6" fill="none" stroke="currentColor" stroke-width="2"></circle><path d="M10.6 12.9l7.4-7.4M15.2 8.3l2.3 2.3M17.4 6.1l1.9 1.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg>',
  };
  function cardShell(className, glyph) {
    const card = createElement("section");
    card.className = `agent-hold-card ${className}`;
    card.setAttribute("aria-labelledby", "agentHoldTitle");
    const mark = createElement("span");
    mark.className = "agent-hold-glyph";
    mark.innerHTML = glyph;
    const body = createElement("div");
    body.className = "agent-hold-body";
    // Said once when it appears: the title and why (role=alert).
    const alert = createElement("div");
    alert.className = "agent-hold-alert";
    alert.setAttribute("role", "alert");
    const title = createElement("h2");
    title.id = "agentHoldTitle";
    title.className = "agent-hold-title";
    alert.append(title);
    body.append(alert);
    card.append(mark, body);
    return { card, body, alert, title };
  }
  // The card's one quiet line under its words: the deadline in its last
  // minutes, a decision that did not go through, or what just
  // happened to the main field's words. Said when it changes.
  function cardStatus() {
    const status = createElement("p");
    status.className = "agent-hold-clock";
    status.setAttribute("role", "status");
    status.hidden = true;
    return status;
  }
  function cardActions(...buttons) {
    const actions = createElement("div");
    actions.className = "agent-hold-actions";
    actions.append(...buttons.filter(Boolean));
    return actions;
  }
  // A request for a domain its workspace may reach (request_domain; the
  // agent no longer has that tool, see agent_gate.py): the user decides every
  // one, after the reviewers judged it. The domain and the agent's reason
  // are data (untranslated): the reason as the quiet line under the title,
  // like an ask card's request. "Allow
  // for this chat" is the decision "continue", "Don't allow" is "deny".
  function domainCard(context, hold, seen) {
    const { card, body, alert, title } = cardShell("agent-domain-card", holdGlyphs.domain);
    title.dataset.i18nSkip = "";
    title.textContent = App.t("The agent asks to reach {domain}", { domain: String(hold.domain || "") });
    if (hold.domain_reason) {
      const why = createElement("p");
      why.className = "agent-ask-request";
      why.dataset.i18nSkip = "";
      why.textContent = String(hold.domain_reason);
      alert.append(why);
    }
    alert.append(...reasonLines(hold));
    const what = createElement("p");
    what.className = "agent-hold-note";
    what.textContent = "The workspace reaches only package sources. If you allow it, the agent can reach this address for the rest of this chat.";
    body.append(what, cardStatus(), cardActions(
      holdButton("Allow for this chat", "btn agent-hold-continue", () => decideHold(context, seen, "continue")),
      holdButton("Don’t allow", "text-link agent-hold-deny", () => decideHold(context, seen, "deny"))));
    return card;
  }
  // The agent hands a step to the user (ask_user, agent_ask.py):
  // "browser", their turn in the workspace's browser, which
  // handing it back answers (the run sees it on the server); "confirm", their
  // yes or no to a step in their name; "secret", a key for its commands;
  // "choice", one of two to four answers the agent named;
  // "takeover", the user took the browser over on their own and the agent's
  // next call waits for it. The agent's request is data (untranslated). The
  // one button follows who has the browser in this window
  // (App.workspaceView.holder, the event consensio:workspace-holder
  // re-draws the card). The colour only on the glyph: the house green for
  // the user's turn, the pause tone before a step in their name.
  const askTitles = { browser: "The agent needs you in the browser", confirm: "The agent asks before it goes on",
    secret: "The agent needs a key from you", choice: "The agent asks you to choose", takeover: "You have the browser" };
  // Per question: "offered" (the open view took the browser for the user),
  // "user" (the user had it in this window, so a hand-back here answers it).
  const askSeen = new Map();
  // `decide(action, choice)` and `save(input)` answer it: here for the run on the
  // page, in connect-cloud.js for the cloud computer of a chat on the user's own.
  function askCard(hold, { decide, save, shell = cardShell }) {
    const kind = askTitles[hold.ask] ? hold.ask : "confirm";
    const { card, body, alert, title } = shell(`agent-ask-card is-${kind}`,
      holdGlyphs[kind === "choice" ? "confirm" : kind] || holdGlyphs.browser);
    title.textContent = askTitles[kind];
    const what = createElement("p");
    what.className = "agent-ask-request";
    if (kind === "takeover") {
      what.textContent = "The agent waits until you hand it back.";
    } else {
      what.dataset.i18nSkip = "";
      what.textContent = String(hold.request || "");
    }
    alert.append(what);
    if (hold.mcp && kind === "confirm") {
      const details = createElement("pre");
      details.className = "mcp-arguments";
      details.dataset.i18nSkip = "";
      details.dir = "ltr";
      details.tabIndex = 0;
      details.textContent = hold.mcp.arguments;
      what.textContent += " · " + hold.mcp.host;
      alert.append(details);
    }
    let actions;
    if (kind === "confirm") {
      actions = cardActions(
        holdButton("Allow", "btn agent-hold-continue", () => decide("continue")),
        holdButton("Don’t allow", "text-link agent-hold-deny", () => decide("deny")));
    } else if (kind === "choice") {
      // The agent's answers are data (untranslated), all equal: none wears
      // the one filled button. Each is the decision "choose" with its
      // place; words in the field below answer as well (steer).
      const choices = (Array.isArray(hold.choices) ? hold.choices : []).slice(0, 4);
      actions = cardActions(...choices.map((choice, index) => {
        const button = holdButton(String(choice), "agent-ask-choice", () => decide("choose", index));
        button.dataset.i18nSkip = "";
        return button;
      }));
    } else if (kind === "secret") {
      // The field below takes no words for the agent while this card is
      // open (steer): what it holds moves into the key field. "Not
      // now" is the answer without a key.
      const field = secretField(hold, save);
      const input = field.querySelector(".agent-ask-secret-input");
      body.append(field);
      actions = cardActions(
        holdButton("Save", "btn agent-hold-continue", () => save(input)),
        holdButton("Not now", "text-link agent-hold-deny", () => { input.value = ""; decide("deny"); }));
    } else {
      // The server knows a takeover from any window; this one's view only its own.
      const holding = kind === "takeover" || App.workspaceView?.holder?.() === "user";
      actions = cardActions(
        holding ? holdButton("Hand back", "btn agent-hold-hand-back", () => App.workspaceView?.handBack?.())
          : holdButton("Open the browser", "btn agent-hold-open", () => App.workspaceView?.open?.({ takeOver: true })),
        kind === "browser" && !holding ? holdButton("Not now", "text-link agent-hold-skip",
          () => decide("continue")) : null);
    }
    body.append(cardStatus(), actions);
    return card;
  }
  // Whether the step a reviewer stopped at did anything already (connect/pause.mjs).
  const haltRan = { yes: "This step has already run.", cut: "This step was running and was cut off.", no: "This step has not run yet." };
  function holdCard(context, hold, seen) {
    if (hold.plan) {
      return App.connectAccess[hold.access ? "card" : "question"](hold, {
        shell: cardShell, status: cardStatus, actions: cardActions, button: holdButton,
        provider: App.connect.PROVIDERS[App.connect.planOf(context.config.agentSettings?.model_id)]?.name || "Agent",
        decide: (action, { choice = null, choices = null } = {}) => decideHold(context, seen, action, "", choice, choices) });
    }
    if (hold.ask) return askCard(hold, { decide: (action, choice = null) => decideHold(context, seen, action, "", choice), save: input => saveSecret(context, seen, input) });
    if (hold.domain) return domainCard(context, hold, seen);
    return haltCard(hold, { decide: action => decideHold(context, seen, action) });
  }
  // `decide(action)` answers it: here for the run on the page, in connect-hold.js for one beside it.
  function haltCard(hold, { decide, shell = cardShell }) {
    const kind = hold.kind === "unchecked" ? "is-unchecked" : hold.gate ? "is-gate" : "is-halt";
    const { card, body, alert, title } = shell(`is-plain ${kind}`, holdGlyphs.pause);
    title.textContent = holdTitle(hold);
    alert.append(...reasonLines(hold));
    // On the user's own computer the step can have changed something already.
    // To the user that matters most, so it stands before the step itself.
    if (haltRan[hold.ran]) {
      const ran = createElement("p");
      ran.className = "agent-hold-ran";
      ran.textContent = haltRan[hold.ran];
      alert.append(ran);
    }
    if (hold.step) body.append(holdEvidence(hold));
    // Going on is no safer than ending: neither is the filled one.
    body.append(cardStatus(), cardActions(
      holdButton("Stop here", "agent-ask-choice agent-hold-deny", () => decide(hold.halt ? "deny" : "stop")),
      holdButton(hold.gate ? "Let it run" : "Let it continue", "agent-ask-choice agent-hold-continue", () => decide("continue"))));
    return card;
  }
  function clearSecretField(host) {
    const input = host.querySelector(".agent-ask-secret-input");
    if (input) input.value = "";
  }
  // The card goes the way it came: it fades and sinks 3px, then makes
  // room. Focus that was on it moves to the field below, for a keyboard and
  // a mouse; never under a finger, where the field would raise the keyboard.
  function leaveHold(host) {
    clearSecretField(host);
    shownHold = null;
    const card = host.querySelector(".agent-hold-card");
    delete host.dataset.id;
    if (!card) { host.hidden = true; return; }
    const focus = document.activeElement;
    if (focus && host.contains(focus)) {
      let keys = false;
      try { keys = focus.matches(":focus-visible"); } catch (_) { keys = false; }
      if (keys || window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches) {
        questionField()?.focus({ preventScroll: true });
      }
    }
    if (App.motion?.isLeaving?.(card)) return;
    const gone = () => {
      if (host.dataset.id) return;
      const clear = () => { host.replaceChildren(); host.hidden = true; };
      // Whoever reads at the end keeps the text where it is: what comes next fills the card's place.
      if (App.chatScroll?.letGo) App.chatScroll.letGo(host, clear); else clear();
    };
    if (App.motion?.leave) App.motion.leave(card, gone);
    else gone();
  }
  // The room the card may take on a phone: the screen between the
  // header and the rest of the fixed composer, measured, since the field
  // grows when it opens and the keyboard takes its share of the screen
  // (agent-chat.css --hold-room). The card scrolls in itself beyond it.
  const PHONE_QUERY = "(max-width: 1099px)";
  function fitHold(host = byId("agentHold")) {
    const section = host?.closest(".input-section");
    if (!host || !section || host.hidden || !window.matchMedia?.(PHONE_QUERY)?.matches) {
      host?.style.removeProperty("--hold-room");
      return;
    }
    const screen = window.visualViewport?.height || window.innerHeight;
    // The header's height even while it slides away: its marks stay on top.
    const header = Math.max(56, document.querySelector(".app-mobile-header")?.getBoundingClientRect().bottom || 0);
    const rest = section.getBoundingClientRect().height - host.getBoundingClientRect().height;
    const room = `${Math.max(160, Math.floor(screen - header - rest - 16))}px`;
    if (host.style.getPropertyValue("--hold-room") !== room) host.style.setProperty("--hold-room", room);
  }
  function renderHold() {
    if (!window.document?.body) return;
    const host = byId("agentHold");
    if (!host) return;
    const context = registry.visible();
    // The run on screen decides, never the mode switch: a pause is
    // the user's to decide whatever the next message would run with.
    const hold = openHold(context);
    clearTimeout(holdTimer);
    const workspace = App.workspaceView;
    const holder = workspace?.holder?.() || "";
    const browserTurn = hold && (hold.ask === "browser" || hold.ask === "takeover");
    // Handed back in this window: the server sees it within a few seconds
    // (agent_ask.HANDBACK_POLL_SECONDS); until then nothing asks again.
    if (browserTurn && holder === "user") askSeen.set(hold.id, "user");
    const handedBack = browserTurn && holder === "agent" && askSeen.get(hold.id) === "user";
    // The agent asked for the browser and the view is open here: it is the
    // user's at once, without a click (once per question).
    if (hold?.ask === "browser" && workspace?.isOpen?.() && holder === "agent" && !askSeen.has(hold.id)) {
      askSeen.set(hold.id, "offered");
      workspace.open({ takeOver: true });
    }
    // The workspace's bar says what the agent waits for there (workspace-view.js).
    workspace?.agentWaits?.(hold?.ask === "browser" && !handedBack ? String(hold.request || "") : null);
    // The field under the card says what it does while the card waits (syncComposer).
    const input = questionField();
    if (input && looksAgent() && registry.isExecuting(context?.runId)) {
      const placeholder = runningPlaceholder(hold);
      if (input.placeholder !== App.t(placeholder)) input.placeholder = placeholder;
    }
    // With the view open the bar above the picture carries the turn; the card
    // would say the same a second time beside it.
    if (!hold || handedBack || (browserTurn && workspace?.isOpen?.())) {
      if (host.dataset.id || !host.hidden) leaveHold(host);
      return;
    }
    // A browser card's button follows who has the browser in this window.
    const key = hold.ask === "browser" ? `${hold.id}:${App.workspaceView?.holder?.() || ""}` : hold.id;
    const reasons = reasonsKey(hold);
    const asked = App.holdGuard.seen(hold);
    asked.secretScope = secretScope(context, hold);
    // The same pause can come to ask for another call.
    const changedSecret = shownHold?.secretScope !== asked.secretScope;
    const fresh = changedSecret || host.dataset.id !== key || shownHold?.mcpHash !== asked.mcpHash;
    const unread = changedSecret || !host.dataset.id || !App.holdGuard.same(shownHold, asked);
    // The button in use goes with its card: the focus stays at this place, on the next question.
    const held = fresh && host.contains(document.activeElement);
    if (fresh) {
      clearSecretField(host);
      host.dataset.id = key;
      host.dataset.reasons = reasons;
      shownHold = asked;
      const card = holdCard(context, hold, shownHold);
      card.tabIndex = -1;
      App.composerKeys?.number(card);
      host.replaceChildren(card);
    } else if (host.dataset.reasons !== reasons) {
      // The same pause with another reason (a second halt): only its
      // lines and its count change, the card with its decision stays.
      host.dataset.reasons = reasons;
      const old = [...host.querySelectorAll("[data-reason]")];
      if (old.length) {
        old[0].before(...reasonLines(hold));
        for (const line of old) line.remove();
      }
      const title = host.querySelector(".agent-hold-title");
      if (title && !hold.ask && !hold.domain && !hold.access) title.textContent = holdTitle(hold);
    }
    // The card stays while halts join: from here on it has shown them.
    Object.assign(shownHold, asked);
    host.hidden = false;
    if (held) host.firstElementChild.focus({ preventScroll: true });
    if (unread) App.holdGuard.settle(host);
    fitHold();
    if (fresh) for (const field of host.querySelectorAll(".agent-hold-evidence-text")) fadeCut(field);
    // The one quiet line: a failed decision first, then the words just moved
    // into the key field, then the deadline in its last minutes. While a
    // decision is on its way it keeps what it said: the pressed button says
    // it ("Sending…" here grew the card by a line).
    const status = host.querySelector(".agent-hold-clock");
    const moved = hold.movedUntil > Date.now() ? "Moved into the key field. Save stores it." : "";
    const said = hold.failed || moved || (hold.deciding ? null : holdClock(hold));
    if (status && said !== null) {
      status.hidden = !said;
      status.dataset.state = hold.failed ? "error" : moved ? "note" : "clock";
      if (said && status.textContent !== App.t(said)) status.textContent = said;
    }
    for (const button of host.querySelectorAll("button")) {
      button.disabled = Boolean(hold.deciding);
      const pressed = Boolean(hold.deciding) && hold.deciding !== "steer" && button === pressedButton;
      button.classList.toggle("is-busy", pressed);
      if (pressed) button.setAttribute("aria-busy", "true"); else button.removeAttribute("aria-busy");
    }
    for (const input of host.querySelectorAll(".agent-ask-secret-input")) input.disabled = Boolean(hold.deciding);
    holdTimer = setTimeout(renderHold, moved ? Math.max(100, hold.movedUntil - Date.now()) : 15000);
  }
  // Stop is explicit: closing the connection does not end a turn. The
  // request identity reaches the turn before its id is known, and a Stop
  // that overtakes its own message keeps it from starting at all. It is
  // retried (backoff, and at once when the network returns) until the server
  // answered, and stays in the pending record so a reload delivers it too.
  const STOP_RETRY_MAX_MS = 10 * 60 * 1000;
  // The requests this tab has stopped, also after a reload: for a moment longer
  // than the Stop needs to arrive, the server still names them as running.
  const STOPPED_MS = 60 * 1000;
  const stoppedKey = uid => `agent_stopped_${uid}`;
  function stoppedRequests(uid) {
    try {
      const list = JSON.parse(sessionStorage.getItem(stoppedKey(uid)) || '[]');
      return Array.isArray(list) ? list.filter(item => Date.now() - Number(item?.at) < STOPPED_MS) : [];
    } catch (_) { return []; }
  }
  function noteStopped(context) {
    const uid = context.auth.uid;
    try { sessionStorage.setItem(stoppedKey(uid), JSON.stringify([...stoppedRequests(uid), { id: context.requestIdentity, at: Date.now() }])); } catch (_) { /* private mode */ }
  }
  function stopOnServer(context) {
    const chatId = context.metadata.chatId;
    if (!context.metadata.requestSent || !chatId) return;
    markPending(context, "stop");
    const url = `/agent/chats/${encodeURIComponent(chatId)}/requests/${encodeURIComponent(context.requestIdentity)}/stop`;
    const started = Date.now();
    let delay = 1000, renew = false;
    const retry = () => {
      if (Date.now() - started > STOP_RETRY_MAX_MS) return;
      const wait = delay;
      delay = Math.min(30000, delay * 2);
      let timer = null;
      const now = () => { clearTimeout(timer); window.removeEventListener("online", now); attempt(); };
      timer = setTimeout(now, wait);
      window.addEventListener("online", now, { once: true });
    };
    const attempt = async () => {
      const user = window.auth?.currentUser;
      // Another account now: the record stays for its owner's next visit.
      if (!user || user.uid !== context.auth.uid) return;
      let response;
      try {
        const token = await user.getIdToken(renew);
        if (window.auth?.currentUser !== user) return;
        response = await chatFetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, keepalive: true });
      } catch (_) { retry(); return; }
      if (window.auth?.currentUser !== user) return;
      if (response.status === 401 && !renew && !planComputer(chatId)) { renew = true; retry(); return; }
      if ([401, 403].includes(response.status)) {
        App.toast?.({ message: "The stop wasn’t confirmed. Make sure you’re logged in.", key: "stop", tone: "error",
          action: { label: "Try again", onAction: () => { renew = true; attempt(); } } });
        return;
      }
      renew = false;
      if ([408, 429].includes(response.status) || response.status >= 500) { retry(); return; }
      const data = response.ok && await response.json().catch(() => null);
      if (response.ok && !["stopping", "not_running"].includes(data?.status)) { retry(); return; }
      forgetPending(context);
      if (!response.ok) return;
      // The turn had already ended (e.g. while this browser was offline):
      // show what it ended with instead of a Stop that did nothing.
      if (data?.status === "not_running" && context.metadata.agentTurnId && registry.get(context.runId)?.status === "canceled") {
        recoverAnswer(context, { unasked: true });
      } else if (context.config?.several && context.runId) settleStopped(context);
    };
    attempt();
  }
  const unconfirmed = new WeakMap();
  function cancelRun(context, reason) {
    if (context.metadata.hold?.ask === "secret") App.composerDrafts?.discardSecret?.(context);
    context.consensus.status = "canceled";
    context.consensus.error = null;
    context.bookmark.status = "canceled";
    if (context.metadata.agentReview) context.metadata.agentReview = { ...context.metadata.agentReview, status: "cancelled" };
    if (context.basis && registry.visible()?.runId === context.runId) registry.selectConversationBasis(context.basis);
    // Only the person's Stop ends the turn; a logout or account switch
    // leaves it running to its saved answer.
    if (reason === "user" && context.metadata.requestSent) {
      context.metadata.stoppedAt = Date.now();
      stopOnServer(context);
      noteStopped(context);
      // Stop can overtake a POST. Keep the draft until there is evidence of arrival.
      const files = unconfirmed.get(context)?.();
      if (files && !context.metadata.agentTurnId) {
        context.metadata.restoreDraft = true;
        context.attachments = files;
      }
      // Even if its first POST is still unconfirmed, a new chat owns the
      // bookmark and its chosen tools. The next send checks whether it exists.
      if (!context.metadata.restoreDraft || !context.basis) keepStoppedChat(context);
    } else {
      forgetPending(context);
      // The upload already has a chat, even if its first turn never started.
      // A paused message needs that same chat to offer its Send button.
      if (reason === "user" && !context.basis && queueOf(context).length) keepStoppedChat(context);
    }
    restoreUnsentDraft(context);
    flushQueue(context, reason);
  }
  const stoppedTurn = (id, question, attachments, begun) => ({
    id, turn_id: id, question, consensus: "", status: "failed", error_code: "cancelled", agent_failure: { code: "cancelled" }, mode: "Agent", execution_mode: "agent",
    agent_activity: [], attachments: attachments || [],
    created_at: new Date(begun || Date.now()).toISOString(), failed_at: new Date().toISOString(),
  });
  // The turn a chat's transcript names as running, as it will be saved, where
  // it was stopped on this page or before its reload: the server saves its end
  // a moment after the Stop, and the chat may be opened before
  // (firebase.js loadBookmarkView). Null for any other.
  function stoppedHere(running) {
    const request = running?.client_request_id, uid = window.auth?.currentUser?.uid;
    if (!request || !uid) return null;
    const run = registry.list().find(item => item.requestIdentity === request);
    if (run ? run.status !== "canceled" : !stoppedRequests(uid).some(item => item.id === request)
      && !readPending(uid).some(item => item.stop && item.body.client_request_id === request)) return null;
    return run?.metadata.stoppedTurn || stoppedTurn(String(running.id), running.question, running.attachments, running.created_at);
  }
  // A stopped message that reached the server is a turn of its chat there,
  // saved with the chat's sidebar entry (routers/agent.py _save_interrupted).
  // So the chat stays the one on screen, as a reload shows it: the next
  // message continues it, with the stopped one above it, and the row is the
  // chat's saved row with its menu at once. Without its turn id the turn
  // may not have started: the chat goes on from the message before. A
  // temporary chat goes on from the message before too, or starts anew where
  // it was the first (send()).
  function keepStoppedChat(context) {
    const chatId = context.metadata.chatId;
    if (!chatId || context.config.temporary) return;
    const turnId = String(context.metadata.agentTurnId || "");
    const turn = turnId ? {
      ...stoppedTurn(turnId, context.question, context.attachmentMeta, context.startedAt || context.createdAt),
      consensus: context.consensus.streamText || "", agent_activity: structuredCopy(context.metadata.agentActivity || []),
      ...(context.metadata.agentReview ? { agent_review: structuredCopy(context.metadata.agentReview) } : {}),
      // Nothing to keep, as the server sees it too (chat_store.replaceable):
      // asked again, the new message takes its place.
      ...(!context.consensus.streamText && !planRun(context) && (context.metadata.agentActivity || [])
        .every(item => ["thinking", "progress", "usage"].includes(item?.kind) && !item.from_user) ? { replaceable: true } : {}),
    } : null;
    // The live surface moves up into the history as it is (markLiveTurn).
    context.metadata.stoppedTurn = turn;
    registry.setCompletedBasis(context.runId, {
      runId: context.runId, bookmarkId: context.bookmark.id, chatId, turnId, executionMode: "agent",
      question: turn ? context.question : context.basis?.question || "",
      consensus: turn ? turn.consensus : context.basis?.consensus || "",
      currentTurn: turn || context.basis?.currentTurn || null,
      historyTurns: turn ? context.historyTurns : context.basis?.historyTurns || [],
      title: context.bookmark.title, bookmarkMeta: context.basis?.bookmarkMeta || null,
      unopened: turn ? null : context.metadata.unopened,
    });
    if (!document.querySelector(`.bookmark.run-entry[data-run-id="${cssId(context.runId)}"]`)) return;
    context.bookmark.uiReady = true; // run-view.ensureRunRow must not recreate the run row
    App.bookmarkUi?.settleStopped?.({ id: context.bookmark.id, title: context.bookmark.title || context.question,
      query: context.question, mode: "Agent", timestamp: new Date().toISOString(),
      ...(context.config.projectId ? { project_id: context.config.projectId } : {}),
      responses: { consensus: turn?.consensus || "" } }, context.runId);
  }
  // Where the count of choices (run-registry.js) stood when the account came.
  let arrived = 0, arrivedFor = "";
  function arrive(uid) {
    if (!uid || arrivedFor === uid) return;
    arrivedFor = uid;
    arrived = registry.intent();
  }
  window.addEventListener("consensio:auth-state", event => arrive(event.detail?.uid));
  // After a reload: follow this tab's turns that were still running. Also
  // when the mode switch stands on Compare: a turn that may wait for
  // the user is followed whatever the next message would run with.
  function resumePending() {
    const user = window.auth?.currentUser;
    const uid = user?.uid;
    if (!uid || resumedFor === user || !canUse()) return;
    resumedFor = user;
    // The next record and the composer may already belong to another login.
    const current = () => window.auth?.currentUser === user && user.uid === uid;
    const records = readPending(uid);
    if (!records.length) return;
    // What the reader chose since they came: also while the turns before this
    // one were asked about, and before their access was known.
    arrive(uid);
    const intent = arrived;
    // Outside the current render: creating a run renders the shell again.
    setTimeout(async () => {
      for (const record of records) {
        if (!current()) return;
        if (registry.list().some(run => run.requestIdentity === record.body.client_request_id)) continue;
        if (record.stop) {
          // A reload can overtake the confirmation of a withdrawal.
          if (record.queue?.length) pauseMessages(record.body.chat_id, restoreQueue(record.queue).filter(item => !item.read), record.body.bookmark_id,
            planComputer(record.body.chat_id) ? "" : record.body.client_request_id);
          // Stopped before the reload, Stop not yet confirmed: deliver it.
          stopOnServer({ runId: null, requestIdentity: record.body.client_request_id, auth: { uid },
            metadata: { requestSent: true, chatId: record.body.chat_id } });
          continue;
        }
        const chat = record.body.bookmark_id, request = record.body.client_request_id;
        const followed = () => registry.list().some(run => run.requestIdentity === request);
        let state = await resumeState(record);
        if (!current()) return;
        // The chat this page opens at its address (chat-address.js) follows
        // its own running turn, with the messages before it (followRunning).
        if (registry.opening() === chat) await registry.whenOpened();
        // Its computer is away, for who knows how long: the message does not
        // stand alone until then, what this browser kept of its chat comes with it.
        else if (state === "unknown" && record.followup && planComputer(record.body.chat_id) && intent === registry.intent()
          && !registry.awaited() && !registry.opening() && !registry.visible() && !selectedIdentity()?.bookmarkId) {
          await window.openBookmark?.(chat, { quiet: true, unasked: true });
        }
        if (savedOnScreen(chat)) {
          if (state === "running") {
            await takeovers.get(request);
            if (!current()) return;
            // Not taken over: the turn ended between the two questions, or
            // the chat was read before the server named it as running.
            if (!followed() && savedOnScreen(chat)) {
              state = await resumeState(record);
              if (state === "long over") state = "ended";
            }
          }
          // Its answer is part of the chat; one saved while it loaded comes now.
          if (state === "ended" && !followed()) {
            state = "long over";
            showSaved(chat, request);
          }
        }
        if (!current()) return;
        // Followed meanwhile: the chat was opened while its turn runs (followRunning).
        if (followed()) continue;
        if (state === "deferred") {
          App.toast?.({ message: "The response couldn’t be checked. Your message is saved.", key: "resume", tone: "error",
            action: { label: "Try again", onAction: () => { if (!current()) return; resumedFor = null; resumePending(); } } });
          continue;
        }
        // A message that waited for the response was dropped with the record
        // when the page came back after it (a phone that discarded the tab):
        // a saved turn is shown, and the message goes
        // out after it as it would have; one that is gone says the words.
        const waiting = restoreQueue(record.queue);
        if (state === "lost") {
          dropPending(uid, record);
          returnLost(record, waiting);
          continue;
        }
        // Nothing from yesterday starts by itself, as with a message that
        // waited for the network (connect-outbox.js).
        const old = waiting.length > 0 && state !== "running" && Date.now() - Number(record.at) >= WAITS_MOST_MS;
        if (old) {
          dropPending(uid, record);
          returnWaiting({ metadata: {}, config: {}, bookmark: { id: record.body.bookmark_id, released: !record.followup && state === "over" } },
            waiting, App.t("Not sent: “{text}”. It is in the field of its chat.", { text: queueStart(waiting) }));
          continue;
        }
        if (state === "over" || (state === "long over" && !waiting.length)) {
          dropPending(uid, record);
          // A chat whose first message the server does not know is no chat.
          if (waiting.length) returnWaiting({ metadata: {}, config: {}, bookmark: { id: record.body.bookmark_id, released: !record.followup } },
            waiting, App.t("Not sent: “{text}”. The response it waited for is no longer there.", { text: queueStart(waiting) }));
          continue;
        }
        // Its chat stands there without a run: the run goes on in it. Also
        // while nobody can say whether it still runs (the chat's computer is
        // away): what this browser kept of it stays above.
        const basis = ["running", "unknown"].includes(state) && savedOnScreen(chat) ? cameBefore(registry.getSelectedConversationBasis(), request) : null;
        // A new chat, or one that is still on its way, was chosen meanwhile.
        const away = registry.awaited() || (intent !== registry.intent() && !registry.visible() && !savedOnScreen(chat));
        resume(record, uid, { basis: basis?.chatId === record.body.chat_id ? basis : null, away });
      }
    }, 0);
  }
  // The saved chat a run continues, or null where the run's own message stands
  // in it already: its answer is saved while the reviewers still work.
  const cameBefore = (saved, request) =>
    ([saved?.currentTurn, ...(saved?.historyTurns || [])].some(turn => turn?.client_request_id === request) ? null : saved);
  // The saved chat is what the page shows, with no run of its own over it.
  const savedOnScreen = id => !registry.opening() && !registry.visible()
    && selectedIdentity()?.bookmarkId === id;
  // The turn is over and its answer saved: the chat on screen gets it, once
  // for each turn, whoever of the two that ask about it finds out first.
  const shownSaved = new Set();
  function showSaved(id, request) {
    if (shownSaved.has(request) || !savedOnScreen(id)) return;
    shownSaved.add(request);
    bringSaved(id, () => savedOnScreen(id));
  }
  // The saved chat takes the place of what `there` says is on screen. A
  // choice still on its way comes first; one that comes to nothing leaves
  // this chat there, and it gets its answer then.
  async function bringSaved(id, there) {
    do {
      if (registry.awaited()) await registry.whenDecided();
      if (!there()) return;
    } while (await window.openBookmark?.(id, { unasked: true }) === undefined && registry.awaited());
  }
  // A record says only that this page did not see its turn end. Asked
  // first, quietly (recover_only starts nothing): only a turn still running,
  // or one that ended moments ago, takes the screen. A turn long over or one
  // the server no longer knows took it on every reload, the field slid down
  // and back up, and its record stayed. Without an answer (no
  // network) it is followed as before. "Moments ago" counts from the turn's
  // end, not from sending: a VM run of more than 10 minutes that ended just
  // before the reload counted as long over, and its answer stayed away.
  // "long over": saved, but ended before that; "over": the server has no
  // answer for it (or refused the request); "lost": it never got the message.
  const RESUME_FRESH_MS = 10 * 60 * 1000;
  // A probe never starts a turn. Retry only the probe with a fresh login,
  // and never carry the previous account's question into a new session.
  async function probeTurn(body, signal) {
    const user = window.auth.currentUser;
    for (const renew of [false, true]) {
      const headers = { Authorization: `Bearer ${await user.getIdToken(renew)}` };
      if (window.auth?.currentUser !== user) throw new DOMException("Account changed", "AbortError");
      const result = await App.withRequestDeadline(requestSignal => window.streamSSERequest("/agent", { ...body, recover_only: true },
        requestSignal, {}, { headers }), { signal, timeoutMs: 15000 });
      if (renew || result?.status !== 401 || window.auth?.currentUser !== user || planComputer(body.chat_id)) return result;
    }
  }
  // With no turn and no running status, a portal page or an empty success
  // says nothing about delivery. Only the server can say a turn is missing.
  const inconclusive = result => result.status < 300 || result.status === 408 || result.data?.unreadable;
  const denied = result => [401, 403].includes(result?.status);
  async function resumeState(record) {
    let result;
    try { result = await probeTurn(record.body); }
    catch (error) { return App.userError.kind(error) === "session" ? "deferred" : "unknown"; }
    if (result?.data?.recovery_state === "running") return "running";
    const turn = result?.data?.turn;
    if (turn) {
      const ended = Date.parse(turn.completed_at || turn.failed_at || "");
      return Date.now() - (Number.isFinite(ended) ? ended : Number(record.at)) < RESUME_FRESH_MS ? "ended" : "long over";
    }
    if (!result || result.status >= 500 || result.status === 429) return "unknown";
    if (denied(result) || inconclusive(result)) return "deferred";
    return !record.arrived && result.status === 404 && App.errorFields?.(result.data)?.code === "answer_unavailable" ? "lost" : "over";
  }
  function dropPending(uid, record) {
    const list = readPending(uid);
    const rest = list.filter(item => item.body.client_request_id !== record.body.client_request_id);
    if (rest.length !== list.length) writePending(uid, rest);
  }
  // A chat opened while its newest turn runs, started in another tab or on
  // another device: this tab follows it like its own after a reload,
  // by the turn's request identity (GET /bookmarks/{id}/conversation names
  // it as `running`, with the settings its recover_only request repeats), so
  // its pause card shows here too, instead of running into its timeout unseen.
  // Asked quietly first: only a turn still running takes the screen, and
  // only while its chat is still the one on screen.
  // request id -> the promise of what followRunning made of it.
  const takeovers = new Map();
  // Opened before the account's Agent access was known (a chat restored at
  // load): tried again once it is (renderShellNow).
  let deferredFollow = null;
  function followRunning(chat = {}) {
    const requestId = typeof chat.turn?.client_request_id === "string" ? chat.turn.client_request_id : "";
    // Asked about already: that one gives way while the chat is being opened,
    // so whoever comes with the opened chat has a look after it.
    const before = takeovers.get(requestId);
    const taken = (before ? before.catch(() => {}).then(() => takeRunning(chat, requestId)) : takeRunning(chat, requestId))
      .finally(() => { if (takeovers.get(requestId) === taken) takeovers.delete(requestId); });
    takeovers.set(requestId, taken);
    return taken;
  }
  async function takeRunning({ chatId, bookmarkId, turn, after = false }, requestId) {
    const uid = window.auth?.currentUser?.uid;
    if (!uid || !chatId || !bookmarkId || !requestId || !turn.question) return false;
    if (!canUse()) {
      deferredFollow = accessPending() ? { chatId, bookmarkId, turn, user: window.auth.currentUser } : null;
      return false;
    }
    if (registry.list().some(run => run.requestIdentity === requestId)) return false;
    // Stopped here before a reload: the account's line still names it for a moment (account-line.js).
    if (stoppedHere(turn)) return false;
    const settings = turn.agent_settings && typeof turn.agent_settings === "object" ? turn.agent_settings : {};
    const selection = settings.selection || {};
    const record = { at: Date.now(), began: Date.parse(turn.created_at) || 0, title: "", followup: false, attachmentMeta: Array.isArray(turn.attachments) ? turn.attachments : [],
      settings: { model_id: selection.model_id ?? null, reasoning_effort: selection.reasoning_effort || "default" },
      body: { chat_id: chatId, question: turn.question, client_request_id: requestId, bookmark_id: bookmarkId,
        recover_only: false, model_id: selection.model_id ?? null, reasoning_effort: selection.reasoning_effort || "default",
        ...(settings.several ? { models: settings.several.map(({ model_id, reasoning_effort }) => ({ model_id, reasoning_effort })) } : {}),
        ...(settings.dictated ? { dictated: true } : {}),
        comparison_models: settings.comparison_selection ?? null,
        file_ids: settings.file_ids || [], google_selection: settings.google_selection || null,
        google_data_consent: settings.google_data_consent === true } };
    const state = await resumeState(record);
    if (after && registry.awaited()) await registry.whenDecided();
    // ``after``: the chat's last answer may be a run of this page.
    const last = registry.visible();
    const onScreen = savedOnScreen(bookmarkId) || (after && last && !registry.isExecuting(last.runId) && !registry.opening()
      && selectedIdentity()?.bookmarkId === bookmarkId);
    if (!onScreen || window.auth?.currentUser?.uid !== uid) return false;
    // The chat was read while the turn still ran: its answer came since. Who
    // asked with ``after`` draws it (connect-outbox.js show).
    if (!after && (state === "ended" || state === "long over")) showSaved(bookmarkId, requestId);
    if (state !== "running") return false;
    const saved = registry.getSelectedConversationBasis();
    if (registry.list().some(run => run.requestIdentity === requestId)) return false;
    record.title = saved.title || turn.question;
    const basis = saved.chatId === chatId ? cameBefore(saved, requestId) : null;
    // A chat with earlier turns: a reload resumes it as the follow-up it
    // is, and its chat opens whole once the answer is saved.
    record.followup = [saved.currentTurn, ...(saved.historyTurns || [])].some(item => item && item.client_request_id !== requestId);
    record.arrived = true;
    if (settings.watch_run) record.watchRun = { agent_settings: { watch_run: settings.watch_run }, created_at: turn.created_at };
    // Kept for a reload of this tab, like a run sent here.
    const kept = readPending(uid).find(item => item.body.client_request_id === requestId);
    // Stopped before a reload: resumePending still has to say so to the run.
    if (kept?.stop) return false;
    if (kept?.queue) record.queue = kept.queue;
    writePending(uid, newestPending([...readPending(uid).filter(item => item.body.client_request_id !== requestId), record]));
    resume(record, uid, { basis, hold: turn.hold });
    return true;
  }
  // `basis`: the saved chat on screen whose newest turn runs elsewhere
  // (followRunning): the run continues it, with its history above.
  // Whether the answer to this request may be refined after it is written:
  // the reviewers check every answer and their notes reach the agent. With
  // reviewers only for the workspace it is not known before the answer.
  const refinesAnswer = body => body.findings_to_agent === true && body.reviewers === "always";
  // Beside a chat that is open or opening it runs on in the background, and
  // so it does when the reader chose something else meanwhile (`away`).
  async function resume(record, uid, { basis = null, hold = null, away = false } = {}) {
    if (!canUse() || window.auth.currentUser.uid !== uid) return;
    const body = { ...record.body, recover_only: false };
    const settings = record.settings || { model_id: body.model_id, reasoning_effort: body.reasoning_effort };
    // A run on screen has no saved chat of its own to go by.
    const shown = registry.visible();
    const elsewhere = registry.opening() || (shown ? shown.bookmark.id || shown.runId : selectedIdentity()?.bookmarkId);
    const background = !basis && (elsewhere ? elsewhere !== body.bookmark_id : away);
    let context;
    try {
      context = registry.create({ background, unasked: true, startedAt: record.began || record.at,
        question: body.question, mode: "Agent", basis, followup: Boolean(basis),
        ...(basis ? { historyTurns: [...(basis.historyTurns || []), ...(basis.currentTurn ? [basis.currentTurn] : [])] } : {}),
        attachments: [], attachmentMeta: record.attachmentMeta || [],
        requestIdentity: body.client_request_id, bookmarkId: body.bookmark_id, bookmarkTitle: record.title || body.question,
        config: { executionMode: "agent", agentMode: true, autoConsensus: false, deepSearch: false,
          useOwnKeys: false, providers: [],
          agentSettings: { model_id: body.model_id, reasoning_effort: body.reasoning_effort },
          ...(planComputer(body.chat_id) ? { planDevice: planComputer(body.chat_id) } : {}),
          ...(Array.isArray(body.models) ? { several: body.models.map(one => ({ ...one, label: modelLabel(one.model_id)
            || App.connect.entry({ ...one, device_id: planComputer(body.chat_id) })?.label || "" })) } : {}),
          comparisonModels: body.comparison_models ?? null,
          googleSelection: body.google_selection || null, googleDataConsent: body.google_data_consent === true },
        metadata: { draftQuestion: "", quotedContext: "", fileIds: body.file_ids || [], ...spokenOf(body), agentActivity: [],
          ...(hold ? { hold: { ...hold, receivedAt: Date.now() } } : {}),
          agentSettings: settings, chatId: body.chat_id, requestSent: true, resumed: true,
          findingsToAgent: refinesAnswer(body),
          ...(record.watchRun ? { watchRun: record.watchRun } : {}),
          // Knows none of its chat's earlier turns (run-registry findByBookmarkId).
          ...(record.followup && !basis ? { historyMissing: true } : {}) },
        usage: { status: "simulation", key: null },
      });
    } catch (_) { return; }
    // What waited for this run before the reload waits again.
    context.metadata.queue = restoreQueue(record.queue);
    context.controllers.query = new AbortController();
    const signal = context.controllers.query.signal;
    context.cancelHook = reason => cancelRun(context, reason);
    context.phase = "answers";
    context.consensus.status = "streaming";
    registry.setStatus(context.runId, "running");
    if (!background) App.composer?.collapse?.();
    // Counted for this tab's own runs after a reload (docs/analytics.md).
    if (!basis) App.trackAppEvent?.("app_run_resumed");
    try {
      const result = await follow(context, body, signal, { post: false });
      if (!registry.isAuthCurrent(context) || signal.aborted) return;
      adopt(context, result);
      // The resumed view shows only this message; a follow-up's chat opens
      // whole once its answer is saved (with its history it stands whole already).
      if (context.metadata.historyMissing) bringSaved(body.bookmark_id, () => registry.onScreen(context.runId));
    } catch (error) {
      if (signal.aborted || error.name === "AbortError" || !registry.isAuthCurrent(context)) return;
      failRun(context, error);
    } finally {
      context.controllers.query = null;
      settlePending(context);
      finishQueue(context);
      await settleAccount(context);
    }
  }
  function finishQueue(context) {
    flushQueue(context);
    // A visible success has just been projected with its saved basis.
    // The queue and the hold update their own rows in flushQueue.
    if (context.status === "succeeded" && registry.isVisible(context.runId)) return;
    if (registry.isAuthCurrent(context)) registry.renderVisible();
  }
  // What the run cost: read again from the allowance of consens, or, for the
  // user's own plan, from their computer.
  async function settleAccount(context) {
    if (!registry.isAuthCurrent(context)) return;
    if (planRun(context)) await App.connect?.load?.({ force: true });
    else if (!context.metadata.terminalBudget) await refreshBudget(context.auth.uid);
  }
  // A stream that broke or ended without its last frame: the turn itself
  // keeps running on the server and is followed by polling instead.
  const RESUMABLE = new Set(["request_failed", "stream_read_failed", "stream_incomplete"]);
  // Back in the foreground or online after this long without a byte, the
  // stream is dead without an error (phones keep half-open connections): the
  // server sends a keepalive at least every 15 s.
  const REVIVE_QUIET_MS = 20000;
  async function freshHeaders(context) {
    const user = window.auth?.currentUser;
    if (!user || !registry.isAuthCurrent(context)) throw new DOMException("Account changed", "AbortError");
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }
  // While somebody reads further up, or the answer has pushed them out at the
  // top, nobody sees the live lines. Drawing them walks every step of the run,
  // so then it happens less often, and at once when they come back.
  const LIVE_MS = 100, UNSEEN_MS = 300;
  let linesHost = null, linesAway = false;
  const linesBack = new Set();
  const linesSight = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    const last = entries.findLast(entry => entry.target === linesHost);
    if (!last) return;
    linesAway = !last.isIntersecting;
    if (!linesAway) for (const back of [...linesBack]) back();
  }, { rootMargin: "50% 0px" }) : null;
  // A follow-up replaces the live surface: the next one counts as seen until
  // the browser has looked.
  function linesUnseen() {
    const host = byId("agentAnswerActivity");
    if (linesSight && host !== linesHost) {
      if (linesHost) linesSight.unobserve(linesHost);
      linesHost = host;
      linesAway = false;
      if (host) linesSight.observe(host);
    }
    return linesAway;
  }
  // Follows one Agent turn to its end and returns that end the way
  // streamSSERequest does ({ ok, status, data, streamed }). The server runs
  // the turn independently of this connection (agent_background.py): a
  // broken stream, a sleeping phone or a reload only switch to following it
  // by polling (agent-live.js), they never end it. `post: false` follows a
  // turn that is already running (after a reload) without sending anything.
  // A POST that nothing of the server ever answered and whose turn it does
  // not know was lost on the way (sent without network): `undelivered`, at
  // the first such word with `resend`, otherwise after the usual wait.
  // `waits`: it need not be followed while nobody can be reached, for it can
  // wait here instead (moveToOutbox): `unreachable` as soon as that shows.
  async function follow(context, body, signal, { headers = null, post = true, resend = false, waits = false, draftFiles } = {}) {
    // Its own controller below hears only of a later abort.
    if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");
    let arrived = false, cutOff = null;
    if (draftFiles) unconfirmed.set(context, () => !arrived && draftFiles);
    const nobody = new Promise((_, reject) => { cutOff = reject; });
    nobody.catch(() => {}); // Often nobody waits for it any more.
    const lost = error => (arrived ? error : Object.assign(error, { undelivered: true }));
    let timer = null, resumeTracked = false, lastByte = Date.now(), tail = false;
    // One projection per LIVE_MS for what the stream brings, the first after a
    // quiet moment at once: the agent's first word has waited long enough.
    // Whether anything but the answer's words came since the last (project's paintOnly).
    let activityDirty = false, flushed = 0, due = 0;
    const flush = () => {
      timer = null;
      flushed = performance.now();
      const wordsOnly = !activityDirty;
      activityDirty = false;
      const visible = registry.isVisible(context.runId);
      // Words of a chat that is not on screen show nowhere. They stand in the
      // context, and showing the chat projects them. Nobody else on the
      // page has to wake up for them.
      if (wordsOnly && !visible) return;
      // The visible answer's frame already painted this batch. Replaying
      // it through the registry would wake the sidebar, composer, history
      // and scroll controller for identical text. A review, reset or
      // activity transition still gets its full projection.
      if (wordsOnly && !context.metadata.answerCheckText
          && !context.metadata.agentReview?.versions?.length && context.consensus.streamText.trim()) {
        // Words newer than the last frame need their paint, not a projection.
        // It must not wait for that frame: a page may get none for long.
        if (paintTimer || paintFrame) {
          clearTimeout(paintTimer);
          if (paintFrame) cancelAnimationFrame(paintFrame);
          paintTimer = 0;
          paint();
        }
        const answer = mainAnswerBody();
        if (answer?.dataset.renderMode === "stream" && answer.dataset.markdown === context.consensus.streamText) return;
      }
      if (wordsOnly) paintOnly = context.runId;
      try { registry.update(context.runId, () => {}); } finally { paintOnly = null; }
    };
    const scheduleFlush = (dirty = true) => {
      if (dirty) activityDirty = true;
      const unseen = activityDirty && (!registry.isVisible(context.runId) || linesUnseen());
      const at = flushed + (unseen ? UNSEEN_MS : LIVE_MS);
      if (timer && due <= at) return;
      clearTimeout(timer);
      due = at;
      timer = setTimeout(flush, Math.max(0, at - performance.now()));
    };
    // The lines came back into view, with news that still waited.
    const showLines = () => {
      if (!timer || !activityDirty || !registry.isVisible(context.runId)) return;
      clearTimeout(timer);
      flush();
    };
    linesBack.add(showLines);
    // Streamed text is painted once per frame, apart from the rest of the
    // projection (every LIVE_MS): the answer flows instead of jumping on by a
    // bundle of words ten times a second. A frame that took
    // long (a long table or list still growing) spaces out the next ones.
    let paintFrame = 0, paintTimer = 0, paintAfter = 0;
    const paint = () => {
      paintFrame = 0;
      if (!registry.isExecuting(context.runId) || !registry.isVisible(context.runId)
          || !registry.isAuthCurrent(context) || context.consensus.text || !context.consensus.streamText) return;
      const answer = mainAnswerBody();
      if (!answer) return;
      // A reset or a different visible run may have cleared the answer
      // between the delta and this frame. Its first words need the whole
      // projection so that the live lines can hand over to the answer.
      if (!answer.dataset.markdown?.trim()) {
        if (timer) { clearTimeout(timer); flush(); }
        return;
      }
      // Only into an answer this run already streams: errors and the
      // activity line are projected (project()).
      if (answer.dataset.renderMode !== 'stream') return;
      const started = performance.now();
      renderAnswerBody(answer, context.consensus.streamText || "", 'stream');
      App.agentActivity?.wrote?.(byId("agentAnswerActivity"), context.consensus.streamText || "");
      const cost = performance.now() - started;
      paintAfter = cost > 8 ? performance.now() + cost * 2 : 0;
    };
    const schedulePaint = () => {
      if (paintFrame || paintTimer || typeof requestAnimationFrame !== "function") return;
      const wait = paintAfter - performance.now();
      if (wait > 0) paintTimer = setTimeout(() => { paintTimer = 0; schedulePaint(); }, wait);
      else paintFrame = requestAnimationFrame(paint) || 0;
    };
    const authHeaders = () => freshHeaders(context);
    const stall = { misses: 0 };
    // The answer stands and the chat is free (frame "handover",
    // agent_runs.hand_over): this page takes the answer as done there, and
    // the review that follows lands on it later (followReview).
    let handedOver = null;
    const handover = new Promise(resolve => { handedOver = resolve; });
    const handlers = {
      handover: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context) || !event.turn) return;
        handedOver({ ok: true, status: 200, streamed: true, data: event, handover: true });
      } },
      accepted: { receive(event) {
        if (registry.isAuthCurrent(context) && event.chat_id === context.metadata.chatId) {
          context.metadata.agentTurnId = event.turn_id;
          context.metadata.delegation = !planRun(context);
          markPending(context, "arrived");
        }
      } },
      quota: { receive(event) {
        if (registry.isAuthCurrent(context)) receiveBudget(event.token_budget, context.auth.uid);
      } },
      started: { receive(event) {
        if (registry.isAuthCurrent(context) && event.chat_id === context.metadata.chatId) {
          context.metadata.agentTurnId = event.turn_id;
          context.metadata.delegation = event.delegation === true;
        }
      } },
      delegation: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        App.agentDelegation?.receive(context, event);
        scheduleFlush();
      } },
      delegation_progress: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        App.agentDelegation?.receiveProgress(context, event);
      } },
      resources: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        context.metadata.resourcesSeen = true;
        // Only the chat on screen (see acceptAnswer).
        if (!registry.isVisible(context.runId)) return;
        // Refresh only the list the event names; both when it names neither.
        // Each side debounces its own GET per chat (300 ms).
        const keys = event && typeof event === 'object' ? event : {};
        // The user's computer says at once what each file is (connect/shown.mjs).
        if (App.connect?.chat?.(context.metadata.chatId) && Array.isArray(keys.files)) {
          App.agentWorkspace?.arrived(context.metadata.chatId, keys.files);
          return;
        }
        const files = 'documents' in keys || 'files' in keys;
        const actions = 'actions' in keys || 'gmail_evidence' in keys;
        if (files || !actions) App.agentWorkspace?.refresh(context.metadata.chatId, true);
        if (actions || !files) App.agentGoogle?.refreshActions?.(context.metadata.chatId, true);
      } },
      memory: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        context.metadata.agentMemory = App.agentMemory?.receive(context.metadata.agentMemory || [], event) || [];
        registry.update(context.runId, () => {});
      } },
      // The last word stands and the server checks exactly this text next
      // (agent_delegation._answer_check_follows): bound to the text on screen.
      answer_check: { receive() {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        context.metadata.answerCheckText = context.consensus.streamText || '';
        registry.update(context.runId, () => {});
      } },
      review: { receive(event) {
        if (!registry.isAuthCurrent(context)) return;
        if (context.metadata.reviewTail) { reviewArrived(context, event.review); return; }
        if (!registry.isExecuting(context.runId)) return;
        context.metadata.agentReview = event.review;
        registry.update(context.runId, () => {});
      } },
      suggestion: { receive(event) {
        if (registry.isAuthCurrent(context) && event.chat_id === context.metadata.chatId) App.nextMessage?.heard("", event.turn_id, event.text);
      } },
      // A pause for the user, a reviewer's or the agent's own (renderHold),
      // or the pause is over (null). A frame for a pause decided here is late news.
      hold: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        const hold = event.hold && typeof event.hold.id === "string" ? event.hold : null;
        if (hold && context.metadata.holdDecided === hold.id) return;
        const previous = context.metadata.hold;
        if (!hold && event.id && event.id !== previous?.id) return;
        // The same pause again (a resumed stream): a decision on its way stays.
        const same = hold && previous?.id === hold.id && previous.ask === hold.ask
          && previous.secret === hold.secret ? previous : null;
        if (!same && previous?.ask === "secret") App.composerDrafts?.discardSecret?.(context);
        if (!same && hold?.ask === "secret") App.composerDrafts?.beginSecret?.(context);
        context.metadata.hold = hold ? { ...hold, receivedAt: same?.receivedAt || Date.now(),
          ...(same?.deciding ? { deciding: same.deciding } : {}) } : null;
        renderHold();
        registry.update(context.runId, () => {});
      } },
      activity: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        App.agentActivity?.receive(context.metadata.agentActivity, event);
        // The wait for a place on the user's computer is no time it worked.
        if (event.kind === "status" && event.status !== "queued" && context.metadata.inLine) context.startedAt = Date.now();
        if (event.kind === "status") context.metadata.inLine = event.status === "queued";
        delivered(context, event);
        context.metadata.runActive = true;
        deliverQueued(context);
        if (event.kind === "status" && event.clear_response) context.consensus.streamText = "";
        if (event.settings) context.metadata.agentSettings = event.settings;
        if (event.kind === "usage") context.metadata.agentUsage = event.usage;
        // Its place above the answer is there before the picture (agent-workspace.js fillMade).
        if (event.name === "create_image" && event.picture) {
          context.metadata.resourcesSeen = true;
          // Consens' own agent says by "resources" that the file is there, a computer only by this step.
          const there = event.status === "succeeded" && Boolean(App.connect?.chat?.(context.metadata.chatId));
          if (registry.isVisible(context.runId)) App.agentWorkspace?.refresh(context.metadata.chatId, there);
        }
        scheduleFlush();
      } },
      // A reader behind the server's frame window: the answer text so far.
      reset: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        context.consensus.streamText = typeof event.text === "string" ? event.text : "";
        scheduleFlush();
      } },
      delta: { receive(event) {
        if (!registry.isExecuting(context.runId) || !registry.isAuthCurrent(context)) return;
        const text = typeof event.text === "string" ? event.text : "";
        if (!text) return;
        const opening = !context.consensus.text && !context.consensus.streamText.trimStart();
        context.consensus.streamText += text;
        if (opening && !text.trim()) return;
        // The reveal already owns the animation frame. Don't make its
        // first word wait another one, or project a pending status twice.
        if (opening && registry.isVisible(context.runId)) {
          if (timer) clearTimeout(timer);
          flush();
          return;
        }
        if (registry.isVisible(context.runId)) schedulePaint();
        scheduleFlush(false);
      } },
    };
    // The one path every Agent frame takes, from the stream or from a
    // live poll (agent-live.js): a sequence number already applied is
    // dropped, so a buffered stream that flushes late renders nothing twice.
    const seen = App.agentLive?.sequence();
    const deliver = (type, data, seq) => {
      if (seen && !seen.accept(seq, type)) return;
      arrived = true;
      if (data && typeof data === "object") handlers[type]?.receive(data);
    };
    const streamHandlers = Object.fromEntries(Object.keys(handlers)
      .map(type => [type, { receive: (data, seq) => deliver(type, data, seq),
        append: (text, seq) => deliver(type, { text }, seq) }]));
    // Abort only the stream (when a poll ended the run first), not the run.
    const streamControl = new AbortController();
    const abortStream = () => streamControl.abort();
    signal.addEventListener("abort", abortStream, { once: true });
    // The saved turn, without starting anything: a result with `turn`,
    // 'running' (it runs on, e.g. on the previous server during a deploy),
    // 'offline' (unreachable), 'deferred' (no verdict) or null (no such turn).
    let unclear = 0;
    const recover = async () => {
      let saved;
      if (!registry.isAuthCurrent(context)) return null;
      try { saved = await probeTurn(body, signal); }
      catch (_) { return signal.aborted ? null : "offline"; }
      if (saved?.data?.turn) return saved;
      if (saved?.data?.recovery_state === "running") { arrived = true; unclear = 0; return "running"; }
      if (!saved || saved.status >= 500 || saved.status === 429) return "offline";
      // Going offline before a receipt releases the request to the outbox.
      // An inconclusive reply must never release it, or start a second POST.
      if (denied(saved) || inconclusive(saved)) {
        if (live.reconnecting && (denied(saved) || ++unclear >= 3)) cutOff(App.httpError(saved, saved.data));
        return "deferred";
      }
      unclear = 0;
      return null;
    };
    // What was written while nobody could be reached is no longer being
    // written: it stands at once, and the page goes on only as far as the
    // last line the reader had (chat-scroll.js missed).
    const catchUp = apply => {
      const landed = registry.isVisible(context.runId) ? App.chatScroll?.missed?.() : null;
      apply();
      if (!landed || !registry.isVisible(context.runId)) return;
      clearTimeout(timer);
      activityDirty = true;
      flush();
      App.streamReveal?.stand?.(mainAnswerBody());
      landed();
    };
    // A server that no longer holds the frames has the saved answer instead:
    // what it adds to the words on the page was missed just the same.
    const caughtUp = result => {
      const text = result?.data?.response;
      if (typeof text === "string" && text.length > context.consensus.streamText.length && registry.isExecuting(context.runId)
          && registry.isAuthCurrent(context)) catchUp(() => { context.consensus.streamText = text; });
      return result;
    };
    const live = App.agentLive?.watch({
      chatId: body.chat_id, requestId: body.client_request_id, headers: authHeaders, signal, deliver, catchUp,
      cursor: () => seen?.last || 0, recover,
      // A pause sends nothing while it waits for the user (up to 30 min):
      // following never gives up on it (agent-live.js MAX_FOLLOW_MS).
      paused: () => Boolean(context.metadata.hold),
      unsent: () => post && resend && !arrived,
      onEngage: () => App.trackAppEvent?.("app_stream_buffered"),
      onState: ({ reconnecting, offline, unreachable }) => {
        if (!registry.isAuthCurrent(context)) return;
        if (offline && waits && post && !arrived) {
          cutOff(Object.assign(new TypeError("Failed to fetch"), { streamFailureKind: "request_failed", undelivered: true, unreachable: true }));
          abortStream();
          return;
        }
        if (context.metadata.reconnecting === reconnecting && context.metadata.offline === offline
            && context.metadata.unreachable === unreachable) return;
        context.metadata.reconnecting = reconnecting;
        context.metadata.offline = offline;
        context.metadata.unreachable = unreachable;
        registry.update(context.runId, () => {});
      },
    });
    // The stream died (error, silence) but the turn runs on: follow it by
    // polling. Counted once per run, only for a stream that really died.
    const resumeFollowing = () => {
      if (!resumeTracked) { resumeTracked = true; App.trackAppEvent?.("app_stream_resumed"); }
      live.reconnect();
    };
    const revive = () => {
      if (document.visibilityState === "hidden" || !live || live.reconnecting) return;
      if (Date.now() - lastByte >= REVIVE_QUIET_MS) resumeFollowing();
    };
    if (post) {
      document.addEventListener("visibilitychange", revive);
      window.addEventListener("online", revive);
    }
    try {
      if (!post) {
        if (!live) throw Object.assign(new Error("Connection lost before the response was completed."), { streamFailureKind: "stream_incomplete" });
        live.reconnect();
        const first = await Promise.race([live.finished, handover, nobody]);
        if (first?.handover) { tail = true; followReview(context, { live }); return first; }
        const followed = first;
        if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");
        if (!followed) throw Object.assign(new Error("This response could not be followed. Check its saved answer."), { streamFailureKind: "stream_incomplete" });
        return caughtUp(followed);
      }
      // The buffering fallback counts its silence from the response's
      // headers (agent-live.js responded()), not from before the POST. Their
      // Date says how far this device's clock runs beside the server's, on
      // which the workspace's start is estimated (start-progress.js).
      const streaming = App.withRequestDeadline((requestSignal, onProgress) => window.streamSSERequest("/agent", body, requestSignal,
        streamHandlers, { headers, onResponse: response => {
          arrived = true;
          if (response?.ok !== false) noteSent(context);
          App.startProgress?.serverDate?.(response?.headers?.get?.("date"));
          live?.responded();
        },
          onProgress: () => { lastByte = Date.now(); onProgress?.(); live?.bytes(); } }),
        // 45 s without a byte (keepalives come every 15 s): with the live
        // follower the stream is given up for polling, never the turn.
        { signal: streamControl.signal, timeoutMs: 45000, onIdle: live
          ? () => { resumeFollowing(); return undefined; }
          : () => checkStalledRun(context, body, headers, stall) });
      streaming.catch(() => {}); // Rejects with AbortError when the poll wins.
      const outcome = await Promise.race([streaming.then(value => ({ value }), error => ({ error })),
        ...(live ? [live.finished.then(value => ({ value, polled: true }))] : []), nobody,
        handover.then(value => ({ value, handover: true }))]);
      if (outcome.handover) {
        // The stream (and the poll behind it) go on for the review alone.
        tail = true;
        followReview(context, { streaming, live });
        return outcome.value;
      }
      // A replay can also confirm the first request before its answer is ready.
      if (outcome.value?.status === 409 && outcome.value.data?.code === "request_running") noteSent(context);
      if (!live) {
        if (outcome.error) throw outcome.error;
        return outcome.value;
      }
      if (outcome.polled) {
        abortStream();
        if (outcome.value) return caughtUp(outcome.value);
        // The follower gave up (no such turn, follow limit): no silent stream
        // may keep the run open.
        throw lost(Object.assign(new Error("Connection lost before the response was completed."), { streamFailureKind: "stream_incomplete" }));
      }
      const { value, error } = outcome;
      // The user's computer lost its line to the server and works on (docs/connect.md),
      // or another tab has sent the same waiting messages (followUpId).
      const cut = !error && ["device_offline", "request_running"].includes(value?.data?.code) && value.data.recovery_state === "running";
      if (!error && !cut) return value;
      if (error && (signal.aborted || error.name === "AbortError" || !registry.isAuthCurrent(context) || !context.metadata.requestSent
          || !(live.reconnecting || RESUMABLE.has(error.streamFailureKind)))) throw error;
      // The stream broke, the turn did not: follow it to its end.
      resumeFollowing();
      const resumed = await Promise.race([live.finished, handover, nobody]);
      if (resumed?.handover) { tail = true; followReview(context, { live }); return resumed; }
      const followed = resumed;
      if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");
      if (!followed && error) throw lost(error);
      return followed ? caughtUp(followed) : value;
    } finally {
      if (!tail) live?.stop();
      unconfirmed.delete(context);
      signal.removeEventListener("abort", abortStream);
      document.removeEventListener("visibilitychange", revive);
      window.removeEventListener("online", revive);
      clearTimeout(timer);
      linesBack.delete(showLines);
      if (paintFrame) cancelAnimationFrame(paintFrame);
      clearTimeout(paintTimer);
      context.metadata.reconnecting = false;
      context.metadata.offline = false;
      context.metadata.unreachable = false;
    }
  }
  // After the hand-over the run is done for this page (adopt took its
  // answer); its reviewers still review. Their frames come on the same
  // stream, or the poll behind it, until the run's end: each lands on the
  // turn wherever it stands now, under the live answer or in the history
  // after the next message took the live surface.
  // The final round (agent_audit FINAL_ROUND_SECONDS plus the stop of late
  // reviewers) and, with findings_to_agent, the agent's correction pass
  // (agent_review_feedback CORRECTION_SECONDS) fit, with room to save.
  const REVIEW_TAIL_MS = 300000;
  const structuredCopy = value => (typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
  function followReview(context, { streaming = null, live = null } = {}) {
    context.metadata.reviewTail = true;
    let done = false;
    const end = result => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      live?.stop();
      context.metadata.reviewTail = false;
      // A run that failed after the hand-over still names its saved turn.
      const turn = result?.data?.turn || result?.data?.saved_answer?.turn;
      if (!registry.isAuthCurrent(context)) return;
      if (!turn) {
        // Followed no further: the answer on screen shows the review as it
        // has it (agent-review.js, `ended`) instead of one still under way.
        if (registry.isVisible(context.runId)) registry.update(context.runId, () => {});
        return;
      }
      receiveBudget(result.data.token_budget, context.auth.uid);
      reviewArrived(context, turn.agent_review, turn);
    };
    // A review that never ends here (the server moved, the page slept):
    // the saved chat shows it when it is opened again.
    const limit = setTimeout(() => end(null), REVIEW_TAIL_MS);
    streaming?.then(end, () => { if (!done) live?.reconnect(); });
    live?.finished.then(end, () => end(null));
    if (!streaming && live) live.reconnect();
  }
  // A review frame (or the run's end with the saved ``turn``) for an answer
  // the page already took as done.
  function reviewArrived(context, review, turn = null) {
    const saved = context.consensus.completedTurn;
    if (!review || !registry.isAuthCurrent(context)) return;
    // The run's end came in the same poll as the hand-over and settles
    // before adopt took the answer: acceptAnswer lands it right after.
    if (!saved) { context.metadata.lateReview = { review, turn: turn || context.metadata.lateReview?.turn || null }; return; }
    context.metadata.agentReview = review;
    if (turn) {
      const activity = turn.agent_activity?.length ? turn.agent_activity : saved.agent_activity;
      Object.assign(saved, turn, { turn_id: saved.turn_id, agent_activity: activity });
    } else saved.agent_review = review;
    const id = String(saved.turn_id || saved.id || "");
    // A branch keeps the turn id and the review as it stood when copied.
    // Only later messages in the original chat follow this review.
    const chatOf = run => run.metadata.chatId || run.basis?.chatId;
    const chatId = chatOf(context);
    if (context.completedBasis) registry.setCompletedBasis(context.runId, { ...context.completedBasis, currentTurn: saved });
    for (const run of registry.list()) {
      if (run === context || chatOf(run) !== chatId) continue;
      for (const turns of [run.historyTurns, run.completedBasis?.historyTurns]) {
        const index = Array.isArray(turns) ? turns.findIndex(item => String(item?.turn_id || item?.id || "") === id) : -1;
        if (index >= 0) turns[index] = { ...turns[index], ...structuredCopy(saved) };
      }
    }
    if (registry.isVisible(context.runId)) { registry.update(context.runId, () => {}); return; }
    // The turn may still be waiting for its place in the history.
    App.chatPages?.changed(context.bookmark.id, saved);
    const visible = registry.visible();
    if ((visible ? chatOf(visible) : openChat()) !== chatId) return;
    if (id) App.followup?.updateWaitingTurn?.(id, saved);
    const node = id && document.querySelector(`.thread-history-turn[data-turn-id="${cssId(id)}"]`);
    // Not what the agent said on the way, in its history above (agent-activity.js).
    const body = node && [...node.querySelectorAll(".consensus-answer-body")].find(one => !one.closest(".agent-answer-activity"));
    if (!body) return;
    // Its activity too, before the row (as thread-history.js): it still said
    // "Reviewing the answer…".
    const activity = node.querySelector(".agent-answer-activity");
    if (activity) App.agentActivity?.renderTurn(activity, saved);
    App.agentReview?.render(body, saved.agent_review, { sources: saved.sources, events: saved.agent_activity,
      key: saved.id || id, question: saved.question, reveal: true, ended: !context.metadata.reviewTail });
    node.dataset.turnKey = App.followup?.turnKey?.(saved) || node.dataset.turnKey;
  }
  // The check of an own plan's answer moved on (plan-review.js), which changed
  // ``turn`` in place: its run draws again, and the next message continues it.
  function checkMoved(turn) {
    let held = false;
    for (const run of registry.list()) {
      const saved = run.consensus.completedTurn;
      if (!saved || (saved !== turn && saved.id !== turn.id)) continue;
      if (saved !== turn) Object.assign(saved, { agent_review: turn.agent_review, consensus: turn.consensus });
      if (run.completedBasis) registry.setCompletedBasis(run.runId, { ...run.completedBasis, currentTurn: saved });
      else registry.update(run.runId, () => {});
      held = true;
    }
    // A chat that was only opened again has no run here: its head says it too.
    const host = byId("agentAnswerActivity");
    if (!held && host?._agentActivity && host.dataset.turn?.endsWith(`:${turn.id || turn.turn_id}`)) App.agentActivity.renderTurn(host, turn);
  }
  // A 5xx without a turn: the server did not take the message. 502 and above
  // come from in front of it or from one that is just starting (a deploy), for
  // seconds: the same message goes again, its identity keeps it from becoming
  // two. After that, and at once for a 500, it returns to the field.
  const RESTART_WAITS_MS = [1500, 3000, 5000, 8000];
  async function throughRestart(context, body, signal, result, waits, files, draftFiles) {
    const untaken = () => result?.streamed === false && result.status >= 500 && !result.data?.turn && !result.data?.saved_answer
      && !result.data?.recovery_state && !context.metadata.agentTurnId;
    for (const wait of App.agentChat.RESTART_WAITS_MS) {
      if (!untaken() || result.status < 502) break;
      context.metadata.reconnecting = context.metadata.offline = true;
      // Refused so far: a Stop here gives the words back (cancelRun).
      const uploaded = context.attachments;
      context.metadata.restoreDraft = true;
      if (files.length) context.attachments = files;
      registry.update(context.runId, () => {});
      await new Promise(resolve => {
        const timer = setTimeout(resolve, wait);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (signal.aborted || !registry.isAuthCurrent(context)) throw new DOMException("Request cancelled", "AbortError");
      context.metadata.restoreDraft = false;
      context.attachments = uploaded;
      try {
        result = await follow(context, body, signal, { headers: await freshHeaders(context), waits, draftFiles });
      } catch (error) { throw error.undelivered ? Object.assign(error, { notDispatched: true }) : error; }
    }
    if (untaken()) throw Object.assign(App.httpError(result, result.data, apiError(result.data)), { failure: result.data, notDispatched: true });
    return result;
  }
  // The end the server reported (terminal frame, polled frame or saved
  // turn): adopt the answer, or throw its failure for failRun.
  function adopt(context, result) {
    receiveBudget(result.data?.token_budget, context.auth.uid);
    context.metadata.terminalBudget = Boolean(result.data?.token_budget);
    const recoverable = result.data?.recoverable ?? result.data?.detail?.recoverable;
    if (typeof recoverable === 'boolean') context.metadata.recoverable = recoverable;
    context.metadata.recoveryState = result.data?.recovery_state;
    // A temporary chat's saved answer comes without a sidebar entry.
    if (result.data?.saved_answer?.turn && (result.data.saved_answer.bookmark_meta || result.data.saved_answer.temporary)) {
      // A failed run can still have an authoritative saved partial answer.
      // Keep its error/review state while adopting the durable bookmark now.
      acceptAnswer(context, result.data.saved_answer);
      App.trackAnswer?.(context, "partial");
      return;
    }
    if (!result.ok || result.data?.error || !result.data?.turn) {
      // A plain (non-SSE) 4xx refusal happens before the server accepted a
      // turn: nothing was dispatched, so the message goes back to the composer.
      const data = result.data || {};
      const refused = result.streamed === false && result.status >= 400 && result.status < 500
        && !context.metadata.agentTurnId && data.recoverable !== true && !data.recovery_state;
      const error = App.httpError(result, data, apiError(data));
      const limit = refused && context.metadata.asks?.new_chat && App.chatPersistenceErrorMessage?.(data);
      if (limit) error.message = error.serverMessage = limit;
      throw Object.assign(error, { failure: data, notDispatched: refused });
    }
    acceptAnswer(context, result.data);
    App.trackAnswer?.(context, "ok");
  }
  // The words of a failed run: a refusal's own sentence, otherwise what
  // happened in plain words (offline, unreachable, too slow), never the
  // engine's ("Failed to fetch", "Load failed").
  const NOT_SENT_ALREADY_SAYS = new Set(["offline", "unreachable", "timeout", "unknown"]);
  // ``files``: the message's, as they stood in the field. Uploading empties
  // the run's own list, and a message that comes back needs them again.
  function failRun(context, error, files = []) {
    // Flat ({error, code}) or wrapped ({error: {error, error_code}}, {detail}).
    const failure = App.errorFields?.(error.failure) || error.failure || {};
    const code = failure.code || failure.error_code;
    // Refused for want of the consent: the next Send asks (ai-consent.js).
    App.aiConsent?.refused?.(failure);
    const notSent = Boolean(error.notDispatched || !context.metadata.requestSent);
    const reason = App.userError(error, { context: notSent ? "send" : undefined,
      fallback: notSent ? undefined : "The answer couldn’t be completed. Try again." });
    context.consensus.status = "error";
    context.consensus.error = { message: reason, code,
      ...(planRun(context) ? { plan: App.connect?.planOf?.(context.config.agentSettings?.model_id),
        device_name: App.connect?.deviceName?.(planRun(context)), resets_at: failure.resets_at,
        ...(failure.balance ? { balance: failure.balance, later: failure.later } : {}),
        ...(code === "busy" && App.connectTasks?.another?.(context.bookmark.id, context.requestIdentity) ? { same_chat: true } : {}) } : {}),
      required_tokens: failure.required_tokens, available_tokens: failure.available_tokens,
      ...(failure.unattended ? { unattended: true } : {}) };
    // "ask" went out with the POST; a refusal still ends that run as
    // failed, like a refused pipeline run (query-send.js finishFailed).
    const asked = context.metadata.requestSent === true;
    if (error.notDispatched || !context.metadata.requestSent) {
      if (files.length) context.attachments = files;
      // Never offer "Check saved answer" or keep a Failed sidebar row for a
      // message that the server refused before starting it.
      context.metadata.requestSent = false;
      context.metadata.unsent = true;
      context.metadata.recoverable = false;
      context.metadata.takenElsewhere = Boolean(context.basis?.bookmarkId)
        && (planRun(context) ? context.consensus.error.same_chat === true : error.status === 409 && !code);
      // "You’re offline. Your message is back in the box." says it already.
      context.consensus.error.message = NOT_SENT_ALREADY_SAYS.has(App.userError.kind(error)) ? reason : `Message not sent. ${reason}`;
      releaseRunRow(context);
    } else if (['agent_token_reservation', 'agent_tokens_exhausted'].includes(code) && !context.consensus.streamText) {
      // An admission refusal produced no answer: offer the question again.
      if (files.length) context.attachments = files;
      context.metadata.recoverable = false;
      context.metadata.restoreDraft = true;
      context.metadata.unsent = true;
      context.metadata.spent = Boolean(App.agentActivity?.spent?.(failure, context.metadata.agentActivity));
    } else if (code === 'hold_timeout' && !context.consensus.streamText) {
      // A pause nobody decided ends the run with nothing saved to check:
      // Retry stays, "Check saved answer" would find nothing.
      context.metadata.recoverable = false;
    }
    context.bookmark.status = "failed";
    // Nothing reviews any more: the review ends here as it will read after a
    // reload (agent_runs.finish_run), not "Reviewing the answer…" until the
    // chat is opened again. A finished review keeps its result.
    const review = context.metadata.agentReview;
    if (review && !["succeeded", "partial", "off", "failed", "cancelled", "missing"].includes(review.status)) {
      context.metadata.agentReview = { ...review, status: review.status === "required" ? "missing" : "failed",
        ...(Array.isArray(review.comparisons) ? { comparisons: review.comparisons.map(comparison => comparison?.status === "running"
          ? { ...comparison, status: "failed" } : comparison) } : {}) };
    }
    if (asked) App.trackAnswer?.(context, "failed");
    registry.setStatus(context.runId, "failed", { message: context.consensus.error.message });
    // Without it the next message would silently begin another chat.
    if (context.basis && registry.visible()?.runId === context.runId) registry.selectConversationBasis(context.basis);
  }
  // A message like this is stored whole: nothing of it is bound to this page.
  const canWait = (context, files) => Boolean(App.connectOutbox) && !context.config.temporary && !context.config.several
    && !context.config.googleSelection && !context.config.googleDataConsent && !files.some(file => file.origin);
  // Refused because the answer stopped before it still holds its chat, at
  // consens or on the user's computer. A server that has not heard of the Stop
  // yet, or a program from before it waited for one, only says that an answer
  // runs: then it counts whether one of this chat was stopped here just now.
  // After longer it is another answer that runs, perhaps one that began by
  // itself. The request that was stopped, or true where another page stopped it.
  const closing = (context, code, status) => {
    if (code !== 'closing' && (planRun(context) ? code !== 'busy' : code || status !== 409)) return false;
    const { chatId } = context.metadata;
    return registry.list().filter(run => run !== context && run.metadata.chatId === chatId && run.status === 'canceled' && Date.now() - run.metadata.stoppedAt < STOPPED_MS).at(-1)?.requestIdentity
      || readPending(context.auth.uid).find(item => item.stop && item.body.chat_id === chatId)?.body.client_request_id || code === 'closing';
  };
  // The computer went away before this message of an existing chat could begin,
  // or the network before anybody could answer it: it waits for the way back,
  // under the same identity in case it did arrive. Or an answer that was
  // stopped has not ended yet: it goes out right after that.
  async function moveToOutbox(context, error, files) {
    const code = App.errorFields?.(error.failure)?.code || error.code;
    const own = planRun(context), { basis, metadata } = context;
    const lost = error.undelivered || (!metadata.requestSent && ["offline", "unreachable", "timeout"].includes(App.userError.kind(error)));
    // What goes along into the new chat is not part of a message that waits.
    if (context.config.away && !metadata.chatId) return false;
    const after = !lost && metadata.requestSent && Boolean(basis?.bookmarkId) && closing(context, code, error.status);
    if (!(lost || after || (own && code === "device_offline" && basis?.bookmarkId)) || !canWait(context, files)
      || metadata.agentTurnId || context.consensus.streamText || !registry.isAuthCurrent(context)) return false;
    const { model_id, reasoning_effort } = context.config.agentSettings;
    // A token refresh can fail before the run has copied its chat id.
    const chat = basis?.bookmarkId ? metadata.chatId || basis.chatId : "";
    if (basis?.bookmarkId && !chat) return false;
    const fileIds = metadata.fileIds || metadata.uploadedFiles?.map(file => file.id) || [];
    const { projectId, mcpServers } = context.config;
    const first = basis?.bookmarkId ? {} : { ...(metadata.chatId ? { chat: metadata.chatId } : {}), ...(projectId ? { project_id: projectId } : {}), ...(mcpServers ? { servers: mcpServers } : {}) };
    if (!(await App.connectOutbox.put(chat, { id: context.requestIdentity, chatReviewers: metadata.chatReviewers, text: context.question, files, model_id, reasoning_effort: reasoning_effort || "default",
      timezone: deviceTimezone(), tried: metadata.requestSent === true && !after, ...(after ? { after, busy: true } : {}), ...first, ...heard(metadata),
      ...(own ? { sign_in: metadata.sign_in, check: metadata.check, device: own, project: context.config.planProject, coordinates: context.config.coordinates, ...App.connectAccess?.asCopy(context.config.ownCopy), ...(context.config.autoWorkspace ? { auto_workspace: true } : {}) } : { body: metadata.asks }),
      ...(fileIds.length ? { fileIds, meta: metadata.uploadedFiles || context.attachmentMeta } : {}) }))) return false;
    if (!registry.isAuthCurrent(context)) return true;
    // The row over the field has the message now, so the thread is the saved one.
    const shown = registry.onScreen(context.runId);
    const { requestIdentity } = context;
    const back = shown && basis?.bookmarkId ? App.chatScroll?.unsent?.() : null;
    releaseRequest(context);
    if (shown && basis?.bookmarkId) App.bookmarkUi?.restore?.(basis)?.then?.(() => back?.());
    else if (shown) { byId("newRunButton")?.click(); App.connectOutbox.stay?.(requestIdentity); }
    return true;
  }
  // The outbox or another tab owns this request. Release its identity too,
  // so the saved chat can follow the real turn even while it is still running.
  function releaseRequest(context) {
    const { metadata } = context;
    metadata.draftRestored = true;
    metadata.unsent = true;
    metadata.requestSent = false;
    releaseRunRow(context, { moved: true });
    registry.setStatus(context.runId, "failed", { message: "" });
    forgetPending(context);
    context.requestIdentity = `${context.runId}:waits`;
  }
  function sentInAnotherTab(context) {
    syncPausedReceipts();
    pausedUploads.delete(context);
    releaseRequest(context);
    App.composerDrafts?.save();
    if (registry.onScreen(context.runId) && context.basis?.bookmarkId) App.bookmarkUi?.refresh?.(context.basis.bookmarkId);
  }
  // Somebody was faster, on another page or device: what came of it stands in the chat in place of this answer.
  function answeredElsewhere(context) {
    const { basis } = context, shown = registry.onScreen(context.runId);
    releaseRequest(context);
    if (!shown || !basis?.bookmarkId) return;
    App.bookmarkUi?.restore?.(basis);
    App.bookmarkUi?.refresh?.(basis.bookmarkId);
    App.showPopup?.("This has already been answered.");
  }
  // The first message of a new chat waited and has begun (connect-outbox.js).
  // Its chat opens where it was written, unless something else stands there by now.
  // `auth`: the session it was sent in, for it is nobody else's.
  function begun({ id, bookmark, turn, title, auth }) {
    const uid = window.auth?.currentUser?.uid;
    if (!uid || auth?.uid !== uid || auth.generation !== App.authState?.generation || registry.list().some(run => run.requestIdentity === turn.client_request_id)) return;
    const { selection, comparison_selection, file_ids } = turn.agent_settings;
    const record = { at: Date.now(), title, followup: false, arrived: true, attachmentMeta: turn.attachments, settings: selection,
      body: { chat_id: id, question: turn.question, client_request_id: turn.client_request_id, bookmark_id: bookmark, recover_only: false, ...selection, ...(turn.agent_settings.dictated ? { dictated: true } : {}),
        comparison_models: comparison_selection ?? null, file_ids, google_selection: null, google_data_consent: false } };
    writePending(uid, newestPending([...readPending(uid), record]));
    const last = registry.visible();
    const blank = !registry.opening() && !registry.awaited() && !selectedIdentity()?.bookmarkId && (!last || (last.metadata.unsent && !registry.isExecuting(last.runId)))
      && !questionField()?.value.trim();
    if (blank && last) byId("newRunButton")?.click();
    resume(record, uid, { away: !blank });
  }
  // Another device asked first: its answer comes on the screen instead of the
  // refused message, whose words are back in the field.
  async function goAlong(context) {
    if (await App.bookmarkUi?.refresh?.(context.basis.bookmarkId) && !registry.isVisible(context.runId) && registry.isAuthCurrent(context)) {
      App.showPopup?.("An answer is already running in this chat. Your message is back in the field.");
    }
  }
  let putAside = false;
  const newBookmark = () => `b_agent_${crypto.randomUUID().replaceAll("-", "")}`;
  // What a message says beside its words, its files and its chat.
  function askBody({ bookmarkId, settings, reviewerMode, comparisonModels, projectId, replaces }) {
    // Who checks this message's work: what the composer showed (Settings >
    // Agent); nobody without a chosen reviewer ("No cross-check").
    const reviewers = Object.keys(comparisonModels).length ? reviewerMode : "off";
    // The user's own words to the reviewers (Settings > Agent), with every
    // message they review; the server gives them to nobody else.
    const told = reviewers !== "off" && App.userSettings?.get?.("reviewer_instructions");
    return {
      bookmark_id: bookmarkId, model_id: settings.model_id, reasoning_effort: settings.reasoning_effort || "default",
      comparison_models: comparisonModels, timezone: deviceTimezone(),
      ...(replaces ? { replaces } : {}), ...(projectId ? { project_id: projectId } : {}), reviewers,
      // Whether the reviewers' findings reach the agent (Settings > Agent): on
      // unless the account switched it off. Sent only when on: the server reads
      // a message without it as off, as a page from before the default did.
      ...(App.userSettings?.get?.("findings_to_agent") !== false ? { findings_to_agent: true } : {}),
      ...App.nextMessage?.asked(),
      ...(told ? { reviewer_instructions: told } : {}),
    };
  }
  function emptyField(input, originals) {
    App.clearQuestionDraft?.();
    if (input) { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); }
    App.quote?.clear?.();
    // Its files go with it: left in the field until stored, they went along
    // to whatever chat was opened meanwhile.
    App.attachments?.detachForMessage?.(originals);
  }
  async function send(recovery = null, { retry = null, paused = null, shown = shownPlans() } = {}) {
    // A queued message may arrive while the handoff script or the file list
    // loads. As with opening a chat, its automatic redraw waits for our choice.
    if (!recovery && !following && moving()) return registry.choose(openChat(), () => sendMessage(recovery, retry, paused, shown));
    return sendMessage(recovery, retry, paused, shown);
  }

  async function sendMessage(recovery, retry, paused, atClick) {
    if (recovery) return recoverAnswer(recovery);
    if (App.connectCopy?.discarding?.(openChat(), true)) return;
    if (!canUse()) {
      // A guest is asked in the login dialog; an account
      // without Agent hears why.
      if (!window.auth?.currentUser) App.askToLogIn?.("Log in to use Agent.", { trigger: byId("sendButton"), source: "agent" });
      else App.showPopup?.("Agent isn’t available on your account yet.");
      return;
    }
    // Whatever is waited for: only the message this click was for goes out, in the chat it was written in.
    const asked = () => JSON.stringify([registry.intent(), selectedIdentity()?.chatId, retry ? "" : questionField()?.value]);
    const clicked = asked();
    const sameDraft = retry || paused ? null : App.composerDrafts?.guardSend?.();
    // Without one nothing is awaited: the message stands on the page in the click itself.
    const choice = retry ? null : taking.get(selectedIdentity()?.turnId);
    if (choice && (!(await madeUp(choice)) || asked() !== clicked)) return;
    const input = questionField();
    const draft = paused ? paused.item.text : retry ? retry.question : input?.value || "";
    const { spoken = [], answers: answered = [] } = paused ? paused.item : retry ? spokenOf(retry) : { spoken: spokenNow(),
      ...(following?.text === draft ? { answers: following.items?.flatMap(item => item.answers || []) } : {}) };
    const chat = openChat();
    const selected = retry ? undefined : messageFiles(chat, paused?.item);
    if (selected === null) { App.showPopup?.(checkPausedFiles); return; }
    if (!retry && App.attachments?.overLimit?.(selected?.originals ?? originalsInTray())) return;
    // Consent and project selection may have yielded to a tray change.
    const stillSelected = () => {
      if (retry) return true;
      if (sameDraft?.() === false) return false;
      const current = messageFiles(chat, paused?.item);
      if (current === selected || (current && selected && current.keys.length === selected.keys.length
          && current.keys.every((key, index) => key === selected.keys[index] && current.originals[index] === selected.originals[index]))) return true;
      App.showPopup?.(checkPausedFiles);
      return false;
    };
    // Files without words go out under their names (attachments.js messageText).
    const message = paused ? draft : retry ? String(retry.question || "") : String(App.quote?.compose?.(draft, selected?.originals) ?? draft);
    const question = message.trim() ? message : !retry && !paused && App.attachments?.messageText?.(selected?.originals);
    if (!question) return;
    const settings = recovery?.config.agentSettings || {
      ...selection(), reasoning_effort: byId("agentReasoningEffort")?.value || "default",
    };
    if (settings.reasoning_effort === LASTING) forgetNewChatPick();
    const comparisonModels = comparisonSelection();
    const chatReviewers = App.userSettings.chatReviewers?.capture();
    const reviewerMode = App.words.reviewerSetting();
    // The user's own plan: the chat, its files and the answer stay on their
    // computer, and nobody at consens reviews them.
    const own = isPlanId(settings.model_id) ? App.connect?.entry?.(settings) : null;
    const queued = paused?.item || (!retry && following?.text === draft && following.items[0]);
    const sign_in = queued ? queued.sign_in || "." : App.connect?.signIn?.(own?.device_id, atClick);
    // A project prompt, upload or token refresh can outlive the visible chat.
    const check = own && own.plan !== "auto" ? App.planChecker?.wish?.(own.plan, own.device_id) ?? null : null;
    const lineup = own && own.plan !== "auto" && App.planReview?.lineup?.();
    if (!own && !hasValidComparisonSelection(comparisonModels)) {
      App.showPopup?.(comparisonRequirement('before'));
      return;
    }
    const waits = !retry && (!paused || Boolean(paused.item.answers)) && waitsHere(settings);
    if (own ? !own.available && !waits : !catalog || catalogStatus !== 'ready'
      || !catalog.models.some(model => model.id === settings.model_id && model.available !== false)) {
      App.showPopup?.(own?.unavailable_reason || "Choose an available agent model before sending."); return;
    }
    // Also on a retry the picker decides, which has the same models again (failRun).
    const several = !own || own.plan === "auto" || retry?.resume || retry?.alone ? [] : App.connectSeveral?.chosen() || [];
    // The way to the user's computer has no gate at the server: the same yes
    // as for every other message is asked for here, also on a retry.
    const plans = own?.plan === "auto" ? App.connect.automatic.providers(own.device_id) : own ? [own, ...several].map(entry => entry.plan) : [];
    for (const plan of new Set(plans)) {
      if (!(await App.aiConsent?.ensure?.({ certain: true, plan: App.connect.PROVIDERS[plan].name })) || asked() !== clicked) return;
    }
    let basis = retry ? retry.basis || null : registry.getSelectedConversationBasis();
    const away = moving();
    // In the chat it goes to nobody asked that.
    const answers = away ? [] : answered;
    // There it is a message like any other: that side has no work to take up again and no failed message to replace.
    if (away && retry) retry = { ...retry, resume: false, replaces: "" };
    // The next question goes on from what its model answered (connect/several.mjs fitting).
    const fits = own && !away && !several.length && App.connectSeveral?.fitting(basis?.currentTurn, own.model_id);
    const undecided = fits ? basis.currentTurn : null;
    // The chat the message goes to; a conversation that moves may not have one yet.
    const home = away ? away.back : basis?.chatId || retry?.chatId;
    if (!away && home && planComputer(home) !== (own?.device_id || "")) {
      App.showPopup?.("This chat stays where it began. Start a new chat for this model."); return;
    }
    if (basis && (!basis.chatId || basis.continuationUnavailable)) {
      App.showPopup?.(cannotContinue(basis)); return;
    }
    // A new chat for the conversation stands in the same project.
    const guide = own && App.chatProjects?.guiding(away && !basis.temporary ? home || basis.bookmarkId : home);
    if (guide) {
      await App.planProject.ask(guide, { device: own.device_id, files: App.connect.inFiles(home, App.connectAccess?.next()) });
      if (asked() !== clicked) return;
    }
    const leads = !several.length && (retry ? retry.coordinates === true : !home && (App.chatProjects?.leads?.() === true || App.connectAccess?.coordinates?.()));
    if (waits) {
      // A second click while the first is written down is the same message.
      if (App.attachments?.isImporting?.() || putAside || !stillSelected()) return;
      putAside = true;
      // While the outbox writes, editing a picture can put a different file in the same slot.
      const originals = selected?.originals ?? originalsInTray();
      const clear = () => { if (!paused) emptyField(input, originals); };
      const onQueued = !paused && App.composerDrafts?.onQueued?.(originals, clear);
      const project = own && App.connectAccess?.known(own.device_id, home || "");
      const projectId = home ? null : App.chatProjects?.armed?.() || null, servers = own || home ? null : App.agentMcp?.draft(false);
      let refusal = "";
      const stored = await App.connectOutbox.put(home || "", { chatReviewers, text: question, ...heard({ spoken, answers }), files: selected?.payload ?? window.getAttachmentsPayload?.() ?? [], model_id: settings.model_id,
        reasoning_effort: settings.reasoning_effort || "default", timezone: deviceTimezone(), ...(projectId ? { project_id: projectId } : {}),
        ...(own ? { sign_in, check, device: own.device_id, project, ...(leads ? { coordinates: true } : App.connectAccess?.asCopy(App.connectAccess.ownCopy(own.device_id, home || "", project))),
          ...(!leads && project && App.connectAccess?.autoWorkspace?.(own.device_id, home || "", project) ? { auto_workspace: true } : {}) }
          : { body: askBody({ bookmarkId: basis?.bookmarkId || newBookmark(), settings, reviewerMode, comparisonModels, projectId }), ...(servers ? { servers } : {}) }) },
        { refused: message => { refusal = message; } })
        .finally(() => { putAside = false; });
      if (stored) {
        if (paused) { paused.item.began = true; paused.item.out?.(); }
        if (onQueued) onQueued();
        else if (asked() === clicked) clear();
      }
      if (!stored) App.showPopup?.(refusal || (stored === null ? "A message with other settings is already waiting here. This one stays in the field."
        : App.connectOutbox.offline?.() ? "This message can’t wait without a connection. It stays in the field." : "This message can’t wait for your computer. It stays in the field."));
      return;
    }
    // What the AI may touch there, as it stands beside the model now.
    const planProject = own ? await App.connectAccess?.forMessage(own.device_id, home || "") : undefined;
    if (asked() !== clicked) return;
    // The project chat reads the folder and works beside it, so it needs no copy.
    const coordinates = Boolean(planProject) && leads;
    const choosePlace = planProject && !coordinates && !App.chatProjects?.handsOut?.(home) && !retry?.resume && !retry?.alone;
    const ownCopy = choosePlace && App.connectAccess.ownCopy(own.device_id, home || "", planProject);
    const autoWorkspace = choosePlace && !ownCopy && !paused && !several.length && following?.text !== draft
      && App.connectAccess.autoWorkspace?.(own.device_id, home || "", planProject);
    // Starting a temporary chat changes the draft key itself.
    if (!stillSelected() || (paused && (home !== paused.chat || !readyToResume(paused)))) return;
    // The failed message this one asks again has nothing to keep
    // (chat_store.replaceable): the new one stands in its place, here and in
    // the saved chat, whether it comes from the button or was typed again.
    const failed = basis?.currentTurn;
    const inPlace = !own && failed?.replaceable === true && question === basis.question
      && (retry || !(failed.attachments || []).length);
    // Asked again but not taken, its words went back to the field: sent from there, it still takes that place.
    const shown = registry.visible();
    const untaken = shown?.status === "failed" && shown.metadata.unsent && basis && shown.metadata.chatId === basis.chatId
      && question === shown.question ? shown.metadata.replaces : "";
    const replaces = own ? "" : inPlace ? basis.turnId : retry?.replaces || untaken || "";
    if (inPlace) {
      const history = basis.historyTurns || [], last = history.at(-1) || null;
      basis = { ...basis, currentTurn: last, turnId: last?.turn_id || last?.id || "", question: last?.question || "",
        consensus: last?.consensus || "", historyTurns: history.slice(0, -1) };
    }
    if (fits) {
      replaceTurn(basis.chatId, App.connectSeveral.taken(basis.currentTurn, fits));
      basis = { ...basis, currentTurn: App.connectSeveral.taken(basis.currentTurn, fits) };
    }
    // A temporary chat (temporary-chat.js): the first message of a new chat
    // starts one while the (+) switch is on; a later message, or a retry,
    // stays in it. Its runs carry its token, so leaving it stops them.
    const temporaryChat = App.temporaryChat;
    // A first message that failed, was stopped or not sent leaves the
    // temporary chat on screen without a basis: the next one starts it anew
    // (start() deletes the one it replaces), never as a saved chat.
    const temporaryToken = retry?.temporaryToken
      || (basis ? (basis.temporary ? temporaryChat?.token?.(basis.chatId) || "" : "")
        : !retry?.chatId && (temporaryChat?.armed?.() || temporaryChat?.unanswered?.()) ? temporaryChat.start() : "");
    const temporary = Boolean(temporaryToken) || basis?.temporary === true;
    // A new chat started in a project (chat-projects.js): its first message
    // carries the project and the server files the chat there. Read before
    // the run exists: its showing ends the armed project.
    const projectId = away && !temporary ? App.chatProjects?.standsIn(basis.bookmarkId) || null
      : basis || temporary ? null
      : retry ? retry.projectId || null : App.chatProjects?.armed?.() || null;
    // The chat a first message named, which the server may never have made.
    const unopened = away ? null : basis ? basis.unopened : retry?.unopened;
    const mcpServers = unopened ? unopened.mcpServers : own || (away ? temporary : home) ? undefined : retry ? retry.mcpServers : App.agentMcp?.draft(temporary);
    let context, signal;
    let refused = null;
    const pending = following;
    const transfer = away ? await App.handoffGate.prepare(basis, away, question, retry, selected?.originals ?? originalsInTray(), route) : null;
    if (away && (!transfer || asked() !== clicked || !stillSelected())) {
      if (pending === following) following = null;
      return;
    }
    let turns = transfer?.historyTurns || [...(basis?.historyTurns || []), ...(basis?.currentTurn ? [basis.currentTurn] : [])];
    if (away) {
      // Where it changes sides stands there from the first frame (thread-history.js seam).
      if (turns.length) turns = turns.with(-1, { ...turns.at(-1), carried: { chat: basis.chatId, entry: basis.bookmarkId } });
    }
    const before = registry.visible();
    // The run is created and started as one change: the registry projects it
    // once (run-registry.js batch). Two projections in this click read each
    // other's half-written layout and held the first frame back.
    const waited = paused ? { id: followUpId([paused.item]), notes: [paused.item.noteId] }
      : !retry && following?.text === draft ? following : null;
    const nextPaused = !retry && !away && (paused ? paused.all : !waited) && pausedFor(home)[paused ? 1 : 0]?.noteId;
    if (nextPaused && !paused) vouch(home, pausedFor(home));
    // A new chat is called by its first words, not by how a passage is sent.
    const brief = App.lineNotes?.brief(question) ?? question;
    // Cloud titles are bounded after normalization. The message itself stays verbatim.
    const title = own ? brief.slice(0, 120) : [...brief.normalize("NFKC").trim()].slice(0, 120).join("");
    const projectPage = basis || temporary ? null : App.chatProjects?.glance?.(projectId || (retry ? "" : App.chatProjects.startsIn?.()));
    const begin = () => {
      try {
        context = registry.create({
          // A message that waited goes out by itself.
          question, mode: "Agent", basis, followup: Boolean(basis), unasked: Boolean(waited && !paused?.item.direct),
          historyTurns: turns,
          attachments: retry ? [] : selected?.payload ?? window.getAttachmentsPayload?.() ?? [],
          attachmentMeta: retry ? retry.attachmentMeta : App.attachments?.messageMeta?.(selected?.originals) || [],
          requestIdentity: waited?.id,
          bookmarkId: retry?.bookmarkId || basis?.bookmarkId || newBookmark(),
          bookmarkTitle: basis?.title || title,
          config: { executionMode: "agent", agentMode: true, autoConsensus: false,
            deepSearch: false, useOwnKeys: false, providers: [], agentSettings: settings,
            comparisonModels: own ? {} : comparisonModels,
            mcpServers,
            googleSelection: own ? null : retry ? retry.googleSelection : App.agentGoogle?.selection() || null,
            googleDataConsent: !own && (retry ? retry.googleDataConsent : App.agentGoogle?.consent() === true),
            temporary, projectId, ...(projectPage ? { projectPage } : {}), ...(away ? { away } : {}), ...(own ? { planDevice: own.device_id } : {}), ...(planProject ? { planProject } : {}), ...(ownCopy ? { ownCopy } : {}), ...(autoWorkspace ? { autoWorkspace } : {}), ...(coordinates ? { coordinates } : {}),
            ...(several.length ? { several: several.map(entry => ({ model_id: entry.model_id, label: entry.label,
              reasoning_effort: effortFor(entry, settings.reasoning_effort) })) } : {}) },
          // unsent: until the request goes out (composer-drafts.js).
          metadata: { sign_in, chatReviewers, check, lineup, unsent: true, ...heard({ spoken, answers }), ...(basis && answers.length ? { settles: answers } : {}), draftQuestion: paused ? "" : draft, quotedContext: retry || paused ? '' : App.quote?.snapshot?.() ?? App.quote?.text?.() ?? '',
            ...(retry ? { fileIds: retry.fileIds } : {}), ...(replaces ? { replaces } : {}), ...(undecided ? { undecided } : {}), ...(waited ? { sends: waited.notes } : {}),
            ...(nextPaused ? { nextPaused } : {}),
            ...(temporaryToken ? { temporaryToken } : {}),
            agentActivity: [], agentSettings: { ...settings, label: own?.label || modelLabel(settings.model_id) } },
          usage: { status: "simulation", key: null },
        });
      } catch (error) { refused = error; return; }
      // Uploading from the first frame on until stored (agent-workspace.js upload).
      if (context.attachments.length) App.attachments?.markUploading?.(context.runId, context.attachments);
      // The new run takes over the failed run's sidebar row, also that of a
      // first message that never went out and is sent again from its view;
      // not when its words stayed there and only a newer draft goes out.
      const replaced = retry?.runId || (before?.status === "failed" && before.metadata.unsent && !before.metadata.threadOnly && !basis
        ? before.runId : "");
      if (replaced) {
        const failed = registry.get(replaced);
        if (failed) failed.bookmark.uiReady = true;
        document.querySelector(`.bookmark.run-entry[data-run-id="${cssId(replaced)}"]`)?.remove();
      }
      if (context.config.googleDataConsent) App.agentGoogle?.resetConsent();
      context.controllers.query = new AbortController();
      signal = context.controllers.query.signal;
      context.consensus.status = "pending";
      context.cancelHook = reason => cancelRun(context, reason);
      registry.setStatus(context.runId, "running");
    };
    const originals = selected?.originals ?? originalsInTray();
    const keepPosition = retry ? retry.follow === false : basis && !recovery;
    const restoreReader = keepPosition ? App.chatScroll?.preserveTurn?.() : null;
    // A message that waited goes out by itself. Whoever scrolled up to read
    // meanwhile stays there; "Latest message" leads to it.
    const readsOn = Boolean(waited && !paused) && App.chatScroll?.atEnd?.() === false;
    if (registry.batch) registry.batch(begin); else begin();
    following = null;
    if (refused) {
      // Nothing started: a temporary chat begun for it ends, the switch stays on.
      if (temporaryToken && !basis && !retry) { temporaryChat?.leave?.("refused"); temporaryChat?.arm?.(true); }
      App.showPopup?.(App.userError(refused, { context: "send" })); return;
    }
    // Emptied once the run is on screen: Send is already the stop button
    // then, and the field's listeners leave it alone.
    if (!retry?.resume) App.connectSeveral?.set(false);
    const uploadKeys = waited?.items && context.attachments.length ? selected?.keys ?? attachedNow() : [];
    if (paused) {
      paused.item.began = true;
      paused.item.out?.();
      if (paused.item.files) {
        // A retry must find the same identities, even if upload never finished.
        pausedUploads.set(context, selected.originals);
        App.attachments?.detachForMessage?.(selected.originals);
      }
    } else if (!recovery && !retry) {
      if (originals.some(file => file.markup || file.passage)) markedUploads.set(context, originals);
      App.composerDrafts?.sending?.(context, originals);
      emptyField(input, originals);
    }
    App.composer?.collapse?.({ force: true });
    restoreReader?.();
    // A grant at the end of the chat and bringing over files both start a new message.
    if (!recovery && !readsOn && (!retry || retry.alone || retry.follow)) App.revealSentMessage?.();
    const files = context.attachments;
    // The other tab may have sent just one part of a combined follow-up.
    // Restore only the remaining words and the files selected for those words.
    const deliveredElsewhere = () => {
      if (!waited) return false;
      const known = sentNotes();
      if (!waited.notes.some(id => known.has(id))) return false;
      const left = waited.items?.filter(item => !known.has(item.noteId));
      if (left?.length) {
        const keys = queuedFiles(left);
        restoreUploadErrors(originals, files);
        App.composerDrafts?.giveBack(context, { ...unpacked(left, originals), files: originals.filter((_, i) => keys.includes(uploadKeys[i])) });
      }
      sentInAnotherTab(context);
      return true;
    };
    context.metadata.asks = askBody({ bookmarkId: context.bookmark.id, settings, reviewerMode, comparisonModels: context.config.comparisonModels, projectId: own ? null : context.config.projectId, replaces });
    try {
      const token = await App.withRequestDeadline(() => window.auth.currentUser.getIdToken(), { signal });
      if (!registry.isAuthCurrent(context) || signal.aborted) return;
      // A project that begins with this message stands there before its chat does.
      if (context.config.projectId && !(await App.chatProjects.made(context.config.projectId))) {
        registry.update(context.runId, run => { run.config = { ...run.config, projectId: null }; });
        delete context.metadata.asks.project_id;
      }
      if (!registry.isAuthCurrent(context) || signal.aborted) return;
      const headers = { Authorization: `Bearer ${token}` };
      let chatId = recovery?.metadata.chatId || retry?.chatId || basis?.chatId;
      if (away) {
        const old = chatId;
        chatId = null;
        try { chatId = await App.chatHandoff.carry(context, { ...away, title: basis.title || title }, transfer.plan); } finally {
          // It stays here after all, and so does what its last answer said about where it went on.
          if (chatId == null && basis.currentTurn) {
            registry.update(context.runId, run => { run.historyTurns = [...basis.historyTurns, basis.currentTurn]; });
            if (registry.isVisible(context.runId)) App.followup?.renderStoredTurns?.(context.historyTurns);
          }
        }
        // Undefined: its file did not load, which was said.
        if (chatId === null || !registry.isAuthCurrent(context) || signal.aborted) return;
        if (chatId === undefined) throw new Error("The conversation couldn’t be taken along. Try again.");
        // The chat it came from goes on with its own model, this one with the pick.
        selections.delete(`${catalogOwner}:${old}`);
        if (chatId) selections.set(`${catalogOwner}:${chatId}`, settings);
        // Nothing goes on by itself there any more.
        App.planLater?.leave(old, basis.currentTurn);
        App.connectOutbox?.moved(old, context.bookmark.id);
      }
      // Stop, live replay and the outbox need the same id even if the
      // response never arrives.
      // An upload or a temporary chat needs a chat before the message.
      if (!chatId && !basis && !own && !temporary && !retry && !recovery && !files.length
          && !context.config.googleSelection && catalog?.new_chat) {
        chatId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        context.metadata.asks.new_chat = { title, mcp_servers: context.config.mcpServers };
        context.metadata.unopened = { mcpServers: context.config.mcpServers };
      } else if (chatId && unopened) {
        const known = await App.withRequestDeadline(requestSignal => fetch(`/chats/${chatId}`, { headers, signal: requestSignal }), { signal });
        if (known.status === 404) chatId = null;
        else if (!known.ok) throw App.httpError(known, await App.readJson(known));
      }
      const makeChat = async () => {
        const { response, data } = await App.withRequestDeadline(async requestSignal => {
          if (own) {
            const response = await App.connect.startChat(own.device_id, { title, named: title !== question.slice(0, 120), temporary, headers, signal: requestSignal });
            return { response, data: await response.json() };
          }
          const response = await fetch("/chats", {
            method: "POST", headers: { ...headers, "Content-Type": "application/json" }, signal: requestSignal,
            body: JSON.stringify({ title, execution_mode: "agent",
              ...(context.config.mcpServers ? { mcp_servers: context.config.mcpServers } : {}),
              ...(temporary ? { temporary: true } : {}) }),
          });
          return { response, data: await App.readJson(response) };
        }, { signal });
        // The chat limit says what to do ("Delete one…"), not the raw server text.
        if (!response.ok) {
          const refusal = App.httpError(response, data);
          const limit = App.chatPersistenceErrorMessage?.(data);
          if (limit) refusal.message = refusal.serverMessage = limit;
          throw refusal;
        }
        return data.chat.id;
      };
      if (!chatId) {
        chatId = await makeChat();
        // On the computer the chat is its own list entry, under one id.
        if (own) {
          App.bookmarkUi?.adoptRunId?.(context, chatId);
          App.chatProjects?.join(chatId, context.config.projectId);
        }
        // Left while the server created it: the chat goes again at once.
        if (temporary && !temporaryChat?.adopt?.(temporaryToken, chatId)) return;
      }
      if (!registry.isAuthCurrent(context) || signal.aborted) return;
      context.metadata.chatId = chatId;
      App.userSettings.chatReviewers?.remember(chatId, context.metadata.chatReviewers, temporary);
      // The entry can be another one by now (chat-handoff.js move, adoptRunId).
      context.metadata.asks.bookmark_id = context.bookmark.id;
      if (context.attachments.length && !App.agentWorkspace) throw new Error("Files can’t be uploaded right now. Close consens.io, open it again and retry.");
      if (!retry) await App.agentWorkspace?.upload(context, headers, signal);
      // What a quote says names nobody.
      const typed = App.quote?.split?.(question).typed ?? question;
      const mentions = own && !context.config.several && !retry?.resume && typed.includes("@") && App.connectMention;
      const named = mentions && await mentions.named(typed, own.device_id) || [];
      const images = mentions && await mentions.images(typed, own.device_id);
      const cloud = mentions && await mentions.cloud(typed, own.device_id);
      // Nothing is awaited between here and the request: a Stop before it
      // gives the words back to the field. Once sent, Stop reaches the server too.
      if (!registry.isAuthCurrent(context) || signal.aborted) return;
      // Two copies of a tab upload the same attachment under different file IDs.
      // A receipt during upload makes even a replay with the same request ID unsafe.
      if (files.length && deliveredElsewhere()) return;
      pausedUploads.delete(context);
      context.metadata.requestSent = true;
      context.metadata.unsent = false;
      if (!recovery) App.trackAsk?.(context);
      context.phase = "answers";
      context.consensus.status = "streaming";
      registry.update(context.runId, () => {});
      let body = {
        ...context.metadata.asks, ...(own && { sign_in }), chat_id: chatId, question, client_request_id: context.requestIdentity,
        recover_only: Boolean(recovery),
        ...(spoken.length ? { dictated: true } : {}),
        ...(answers.length ? { answers } : {}),
        ...(context.config.several ? { models: context.config.several.map(({ model_id, reasoning_effort }) => ({ model_id, reasoning_effort })) } : {}),
        ...(named.length ? { consens_models: named } : {}),
        ...(images ? { consens_images: true } : {}),
        ...(cloud ? { consens_cloud: "named" } : {}),
        file_ids: context.metadata.fileIds || [],
        google_selection: context.config.googleSelection || null,
        google_data_consent: context.config.googleDataConsent === true,
        // Which answer goes on: a second page may have clicked before.
        ...(retry?.resume ? planRun(context) ? { resume: true, turn: retry.basis?.turnId } : { resume_turn_id: retry.basis?.turnId } : {}),
        ...(context.config.planProject ? { project: context.config.planProject } : {}),
        ...(context.config.projectPage ? { project_page: context.config.projectPage } : {}),
        ...App.connectAccess?.asCopy?.(context.config.ownCopy),
        ...(context.config.autoWorkspace ? { auto_workspace: true } : {}),
        ...(context.config.coordinates && !context.config.temporary ? { coordinates: true } : {}),
      };
      if (check) body.check = check;
      context.metadata.findingsToAgent = refinesAnswer(body);
      // A reload ends a temporary chat (temporary-chat.js): nothing to follow then.
      if (!context.config.temporary) rememberPending(context, body);
      if (paused) {
        context.metadata.draftQuestion = draft;
        keepPaused(chatId, pausedFor(chatId).filter(item => item !== paused.item));
      }
      // From here on a reload finds the message there, no longer as a draft.
      App.composerDrafts?.save();
      let result;
      const draftFiles = !own && !retry && !paused && !waited && !recovery && files;
      const waitsThen = !recovery && canWait(context, files) && !retry?.resume;
      try {
        result = await follow(context, body, signal, { headers, resend: !recovery, waits: waitsThen, draftFiles });
      } catch (error) {
        if (!error.undelivered || error.unreachable || recovery || signal.aborted || !registry.isAuthCurrent(context)) throw error;
        // Lost on the way, and the network is back: the same message once
        // more. Its identity keeps the first one, should it arrive after
        // all, from becoming a second turn. Lost again, it waits (moveToOutbox)
        // or returns to the field.
        try {
          result = await follow(context, body, signal, { headers: await freshHeaders(context), waits: waitsThen, draftFiles });
        } catch (again) { throw again.undelivered ? Object.assign(again, { notDispatched: true }) : again; }
      }
      if (!own && !recovery) result = await throughRestart(context, body, signal, result, waitsThen, files, draftFiles);
      if (body.new_chat && result?.streamed === false && result.status === 422) {
        // The server is an older one again. It refuses before it writes, so
        // this message takes that server's way at once, and every other one
        // until the next model list.
        catalog.new_chat = false;
        if (registry.isAuthCurrent(context) && !signal.aborted) {
          const { new_chat: _, ...rest } = context.metadata.asks;
          chatId = await makeChat().catch(error => { throw Object.assign(error, { notDispatched: true }); });
          if (!registry.isAuthCurrent(context) || signal.aborted) return;
          Object.assign(context.metadata, { asks: rest, chatId, unopened: null });
          const { new_chat: __, ...again } = body;
          body = { ...again, chat_id: chatId };
          rememberPending(context, body);
          result = await follow(context, body, signal, { headers: await freshHeaders(context), waits: waitsThen, draftFiles });
        }
      }
      if (!registry.isAuthCurrent(context) || signal.aborted) return;
      // The receipt can race this POST or be unavailable in private storage.
      // A conflict on the shared queue ID means the other turn already exists.
      if (waited && result?.status === 409 && result.data?.code === "request_conflict") {
        noteSent(context);
        return sentInAnotherTab(context);
      }
      adopt(context, result);
    } catch (error) {
      if (signal.aborted || error.name === "AbortError" || !registry.isAuthCurrent(context)) return;
      // A competing request may have delivered part of the batch. Even
      // after two lost replies, never requeue that part automatically.
      if ((error.notDispatched || !context.metadata.requestSent) && deliveredElsewhere()) return;
      // Until dispatch a paused item still owns the message, even if the
      // connection drops during upload. It must not also enter the outbox.
      if (answers.length && (App.errorFields?.(error.failure)?.code || error.code) === "questions_changed") return answeredElsewhere(context);
      if (retry?.resume || (paused && !context.metadata.requestSent) || !(await moveToOutbox(context, error, files))) failRun(context, error, files);
    } finally {
      context.controllers.query = null;
      App.attachments?.markUploading?.(context.runId, []);
      // Stop and logout handle theirs in cancelRun.
      settlePending(context);
      if (context.status === "failed") askedInVain(context);
      restoreUnsentDraft(context);
      markedUploads.delete(context);
      finishQueue(context);
      if (context.metadata.takenElsewhere) goAlong(context);
      if (context.metadata.requestSent || own) await settleAccount(context);
    }
  }
  App.agentChat = { RESTART_WAITS_MS, canUse, modeState, hasValidComparisonSelection, sendBlocker, syncComposer, isSelected: () => selectedMode() === "agent",
    // Agent's composer is on screen (also while its access is still loading).
    looksAgent, begun, messageMenu, canReact, react, tell, answer, askCard, haltCard, fitHold, sourcePills: streamSourcePills,
    // The settings card (agent-settings.js): the next message's pick, its labels, and applying one.
    // connect.js room(): the newest finished answer on the page, and whether one is being written.
    shownTurn: () => registry.visible()?.consensus.completedTurn || registry.getSelectedConversationBasis({ includeHistory: false })?.currentTurn || null,
    answering: () => Boolean(registry.visible() && registry.isExecuting(registry.visible().runId)),
    pickAutomatic(id) {
      const choice = { model_id: "plan:auto", device_id: id, reasoning_effort: "default" };
      if (canUse() && App.connect.entry(choice)?.available) take(choice);
    },
    pick: () => selection(), modelLabel, modelOf, effortLabel, applyPick, pickOn, turnTo, recentModels,
    // connect-mention.js: the models of consens this account can use.
    consensModels: () => (catalog?.models || []).filter(selectable),
    // connect-helpers.js: what runs where nobody picked a model.
    defaultModelId: () => catalog?.default_model_id || "",
    // connect-setup.js: the first model of a plan just connected, and whether
    // the chat on screen is one of consens (a plan's message starts another).
    choosePlan, suggest, anotherChat, act: runNoticeAction, openChat, nextChat, atConsens: () => chatSide() === "",
    render: () => renderShell(), renderShell, project, checkMoved, send, bringOver, steer, steering, canQueue, revealPendingReview, syncPendingReview,
    // firebase.js: a chat opened while its newest turn runs elsewhere.
    followRunning, stoppedHere, dropPaused, pausedAside, takePausedBack, reservedFiles, waitingAttachments,
    pausedUpload: run => pausedUploads.get(run),
    tokenBudget: () => App.tokenBudget?.current?.() || null, receiveBudget,
    refreshBudget: () => refreshBudget(catalogOwner),
    // demo.js: show (true) or release (false) the answer surface for the demo.
    // Returns the activity host for that turn, or null when released.
    demoView: on => {
      demoView = Boolean(on);
      if (demoView) { byId("agentAnswer")?.removeAttribute("hidden"); renderShell(true); return activityHost("demo"); }
      renderShell(true); return null;
    } };
  // Coming back to the tab refreshes a figure older than a minute, so
  // switching between editor and browser does not fetch it every time.
  function refreshVisibleBudget() {
    if (Date.now() - budgetSeenAt < 60000) return;
    if (document.visibilityState !== 'hidden' && canUse() && selectedMode() === 'agent' && catalogStatus === 'ready') refreshBudget(catalogOwner);
  }
  document.addEventListener('visibilitychange', refreshVisibleBudget);
  window.addEventListener('focus', refreshVisibleBudget);
  // The run projector (run-view.js) renders the shell for every registry
  // change; this listener only catches changes without a projection, and is
  // a no-op when nothing the shell shows has changed.
  window.addEventListener("consensio:run-registry-change", () => renderShell());
  window.addEventListener("consensio:run-mode-change", () => renderShell());
  // The session is known (signed in, or ended): the look the page expected
  // gives way to the real one, e.g. no Agent chip for a session that ended
  // while the page still expected it.
  window.addEventListener("consensio:auth-state", () => renderShell());
  window.addEventListener("consensio:auth-state", () => taken.clear());
  // The user took the workspace's browser over or handed it back (workspace-view.js):
  // the agent's browser card offers the other way.
  window.addEventListener("consensio:workspace-holder", () => renderHold());
  // The view learns what the agent waits for there once it has loaded.
  window.addEventListener("consensio:later-ready", event => { if (event.detail.name === "workspace-view") renderHold(); });
  window.addEventListener("consensio:workspace-handback", continueAfterHandback);
  window.addEventListener("consensio:app-restart", restartApp);
  window.addEventListener("consensio:run-registry-change", settleHandback);
  window.addEventListener("resize", () => fitHold());
  window.visualViewport?.addEventListener?.("resize", () => fitHold());
  // The field opens and closes under the card (composer-collapse.js), the
  // line under it comes and goes: the whole composer is watched. The card's
  // own height changes it too, but leaves the room the same.
  const holdComposer = document.querySelector(".input-section");
  if (holdComposer && typeof ResizeObserver === "function") new ResizeObserver(() => fitHold()).observe(holdComposer);
  // No login can load (auth-bootstrap.js): nobody is a guest who could send,
  // so the signed-out page it shows has no Agent.
  window.addEventListener("consensio:auth-unavailable", () => renderShell());
  // The account's model pick arrived (server, another tab, sign-out). A pick
  // this tab's model list does not know comes from a newer list (a tab or
  // device opened after a deploy): the list is fetched again before anything
  // repairs the pick, so a stale tab never resets it for every device.
  App.userSettings.onChange("agent_model", detail => {
    if (detail.source === "local") return;
    const pick = App.userSettings.get("agent_model");
    if (pick && !isPlanId(pick.model_id) && catalogStatus === "ready" && !catalog.models.some(item => item.id === canonicalId(pick.model_id))) {
      catalogStatus = "idle";
    }
    render();
  });
  // The live lines follow the Display switch "Detailed progress" at once
  // (agent-activity.js reads it on every render), also while a long step
  // sends nothing that would draw them again.
  App.userSettings.onChange("detailed_progress", () => {
    const context = registry.visible();
    if (context?.config?.executionMode === "agent" && registry.isExecuting(context.runId)) project(context);
  });
  window.addEventListener('consensio:agent-actions-change', () => { syncPendingReview(); window.updateQuestionInputAccess?.(); });
  // Used up or full again: the line below the field says so.
  window.addEventListener('consensio:token-budget', () => syncComposer());
  // Google selection/consent changes (chips, sheet, consent box) change the
  // send blocker, so the notice and Send state must follow immediately.
  window.addEventListener('consensio:agent-google-change', () => { syncComposer(); window.updateQuestionInputAccess?.(); });
  // The buttons under a failed answer live on the live surface, which a
  // follow-up replaces by a fresh copy (liveTurn.take). A listener bound to
  // the first copy went with it: after the first follow-up Retry & Co. did
  // nothing. One listener on the document reaches every copy.
  document.addEventListener("click", event => {
    if (event.target.closest?.("#agentRecover")) {
      const context = registry.visible();
      if (["failed", "canceled"].includes(context?.status) && context.metadata.requestSent) send(context);
      return;
    }
    const button = event.target.closest?.("#agentAnswerErrorActions button[data-action], #agentPlanCard button[data-action]");
    if (button) runNoticeAction(button.dataset.action);
  });
  document.addEventListener("DOMContentLoaded", () => {
    // The shared picker emits input before change. Commit before other UI
    // listeners can project the previous draft selection back into the select.
    for (const id of ["agentModelDropdown", "agentReasoningEffort"]) {
      const control = byId(id);
      control?.addEventListener("input", changeSelection, true);
      control?.addEventListener("change", changeSelection, true);
    }
    byId("agentModelsRetry")?.addEventListener("click", () => { catalogStatus = "idle"; render(); });
    for (const id of ['agentComposerAction', 'agentComposerAlso']) byId(id)?.addEventListener('click', event => {
      // The shared picker's outside-click handler must not close this shortcut's menu.
      event.stopPropagation();
      runNoticeAction(event.currentTarget.dataset.action);
    });
    byId('agentReviewAction')?.addEventListener('click', () => revealPendingReview());
    render();
  });
})();
