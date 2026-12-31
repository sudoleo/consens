// The page owns access, draft recovery, menus and Send. UIKit owns editing.
// The channel changes with the document or account, the revision with a
// replacement by the page. A late edit must never refill a sent question.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native?.can("chat-controls") || !App.native.can("navigation")) return;

  const root = document.documentElement;
  const byId = id => document.getElementById(id);
  const input = byId("questionInput");
  const box = input?.closest(".chat-input-container");
  const section = box?.closest(".input-section");
  const send = byId("sendButton");
  const plus = byId("attachTrigger");
  const mic = byId("dictate");
  const temporary = byId("temporaryChatButton");
  const demo = box?.querySelector(".demo-chip");
  const demoLogin = byId("postDemoLoginPrompt");
  const demoAnswer = byId("demoAnswerButton");
  const postDemo = () => demoLogin?.hidden === false;
  const demoPreview = () => postDemo() || !!App.demoPlaying?.();
  if (!section || !send || !plus || !window.crypto?.randomUUID) return;

  const menus = App.native.can("chat-menus") && App.native.can("pick-files");
  const voice = App.native.can("chat-voice");
  const helpers = App.native.can("chat-helpers") && byId("helperBar");
  const plan = App.native.can("chat-plan") && byId("planBar");
  const chatActions = menus && App.native.can("chat-actions");
  const kinds = ["model", "options", "reviewers", ...(chatActions ? ["chat"] : [])];
  const openMenus = new Map();
  const maxNativeText = 262144;
  let channel = crypto.randomUUID();
  let account = App.authState?.uid;
  let revision = 0, focus = 0, frame = 0;
  let text = input.value;
  let last = null, failed = false, roomSaid = 0;
  let nativeInput = null;
  let submitting = false;
  let wired = document.readyState === "complete";
  let place = "";
  let prepared;
  const ready = new Promise(resolve => { prepared = resolve; });

  // The chat the field belongs to (composer-drafts.js).
  const fieldOwner = () => App.composerDrafts?.current?.() || "";

  function surface() {
    const nav = App.nativeNavigation;
    if (!nav?.phone.matches || !root.classList.contains("native-tabs-ready") || text.length > maxNativeText
        || box.classList.contains("is-dictating") || byId("agentHold")?.querySelector("textarea, input")
        || document.body.classList.contains("is-watch-view")) return "web";
    if (!nav.chatInFront()) return "covered";
    // The demo and its invitation each replace the entire editor. Keep
    // New chat steady if the app can give just the bottom edge to the page.
    if (postDemo() || demoAnswer?.hidden === false) return App.native.can("chat-header") ? "header" : "web";
    return App.composer.isStartScreen() ? "start" : "thread";
  }

  function modelSelect() {
    return byId(byId("agentModelControls")?.hidden ? "consensusModelDropdown" : "agentModelDropdown");
  }

  function plainStart() {
    return !document.body.matches(".temporary-chat, .project-armed, .direct-comparison-active, .direct-comparison-preview")
      && !window.pendingAttachments?.length && !App.quote?.has() && byId("agentGoogleChips")?.hidden !== false;
  }

  // "Claude and DeepSeek cross-check". Three names and their marks no longer
  // fit on a phone's line; from there on the app shows how many there are.
  function namedReviewers(providers) {
    const families = Array.isArray(window.MODEL_FAMILIES) ? window.MODEL_FAMILIES : [];
    const names = providers.split(",").map(key => families.find(family => family?.provider === key)?.title);
    if (names.length > 2 || !names.every(Boolean) || App.words.reviewerSetting() !== "always") return "";
    return names.length === 1 ? App.t("{name} cross-checks", { name: names[0] })
      : App.t("{first} and {last} cross-check", { first: names[0], last: names[1] });
  }

  // The line above the field: who checks, their marks, and in `named` the same
  // at its full length, which the app shows only where it fits. With the
  // user's own plan that adds where it works, unless that is only a row of
  // the options menu (connect-access.js tucked); the plan itself stands in the
  // header with its model. Nobody checking is not said: then only where, or
  // no line.
  function reviewersLine(words) {
    if (ownPlan()) {
      // Plans asked side by side: who checks depends on the answer that is taken.
      const asked = new Set((App.connectSeveral?.chosen?.() || []).map(one => one.plan));
      const checker = asked.size < 2 ? App.planChecker?.view?.() : null;
      const at = App.connectAccess?.shown(), where = at?.tucked ? "" : at?.words;
      if (checker && !checker.on) return { reviewers: where || "", named: "", providers: "" };
      const who = checker?.short || words;
      return { reviewers: who, named: where ? `${who} · ${where}` : "",
        providers: checker ? (checker.families || [checker.family]).join(",") : byId("composerModelIcons")?.dataset.providers || "" };
    }
    const providers = byId("composerModelIcons")?.dataset.providers || "";
    return { reviewers: words, providers, named: providers ? namedReviewers(providers) : "" };
  }

  // The page still holds the chat's first question where nobody sees it: in
  // the drawer beside the screen and in a heading for VoiceOver. iOS would
  // count and jump to those. They are back with the next touch.
  let search = 0;
  function find() {
    const request = ++search, here = channel, chat = openChat();
    const ready = App.followup?.findInPage?.(true);
    if (!ready) { openFind(); return; }
    const current = () => request === search && channel === here && chat === openChat()
      && !failed && !App.composer.isStartScreen() && !App.runRegistry?.opening?.();
    ready.then(loaded => {
      if (loaded && current()) openFind();
    }, () => {
      if (current()) App.toast?.({ message: App.t("Earlier messages couldn’t be loaded."), tone: "error" });
    });
  }

  function openFind() {
    root.classList.add("is-finding");
    document.addEventListener("pointerdown", () => root.classList.remove("is-finding"), { once: true, capture: true });
    App.native.find().catch(() => root.classList.remove("is-finding"));
  }

  function optionsMenu(model) {
    const items = [];
    const choice = (button, symbol) => ({
      identity: button.id || button.dataset.value,
      title: button.querySelector(".attach-menu-label, .attach-menu-source-label").textContent.trim(),
      detail: button.querySelector(".attach-menu-value")?.textContent.trim(),
      symbol, disabled: button.disabled, run: () => button.click(),
    });
    const available = (id, symbol) => {
      const el = byId(id);
      return el && !el.hidden ? [choice(el, symbol)] : [];
    };
    const files = [
      ...available("attachCameraOption", "camera"), ...available("attachPhotosOption", "photo"),
      ...available("attachUploadOption", "paperclip"), ...available("attachDriveOption", "externaldrive"),
    ];
    if (files.length) items.push({ section: true, children: files });
    if (App.agentChat?.canQueue?.()) items.push({
      title: App.t("Send after this response"), symbol: "clock", identity: ["queue", App.runRegistry.visible().runId],
      run: () => App.agentChat.steer({ afterAnswer: true }),
    });
    items.push(...available("agentGoogleMenuOption", "envelope"));
    items.push(...available("attachMcpOption", "wrench.and.screwdriver"));
    if (document.body.classList.contains("viewer-has-workspace")) items.push(...available("attachWorkspaceOption", "desktopcomputer"));
    const prompts = byId("attachPromptsOption");
    if (prompts && !prompts.hidden) {
      const { title, run } = choice(prompts);
      const children = (App.savedPrompts?.list() || []).map(prompt => ({
        title: prompt.name, identity: prompt.id, run: () => App.savedPrompts.use(prompt),
      }));
      if (children.length) children.push({ section: true, children: [{ title: App.t("Edit prompts"), identity: "edit", symbol: "pencil", run }] });
      items.push(children.length ? { title, symbol: "bookmark", children } : choice(prompts, "bookmark"));
    }
    // The app draws its own header, without the button of the page's (connect-panel.js).
    const browser = byId("browserButton");
    if (browser && !browser.hidden) items.push({ title: App.t("Browser"), identity: browser.id, symbol: "globe", run: () => browser.click() });
    const simulator = byId("simulatorButton");
    if (simulator && !simulator.hidden) items.push({ title: App.t("Simulator"), identity: simulator.id, symbol: "iphone", run: () => simulator.click() });
    const panel = byId("connectPanelButton");
    if (panel && !panel.hidden) items.push({ title: App.t("Chat details"), identity: panel.id, symbol: "sidebar.right", run: () => panel.click() });
    if (App.composer.isStartScreen() && plainStart() && !input.value && !input.disabled) {
      const children = [...document.querySelectorAll("#composerStarters .composer-starter[data-question]:not([hidden])")].map(el => ({
        title: el.textContent.trim(), identity: el.dataset.question, run: () => el.click(),
      }));
      if (children.length) items.push({ title: App.t("Example questions"), symbol: "lightbulb", children });
    }

    const tools = [folder()].filter(Boolean);
    const modes = byId("runModeControl");
    if (modes && !modes.hidden) {
      const children = [...modes.querySelectorAll(".attach-menu-mode:not([hidden])")].map(button => ({
        ...choice(button), checked: button.getAttribute("aria-pressed") === "true",
        detail: button.querySelector(".attach-menu-hint")?.textContent,
      }));
      if (children.length) tools.push({ title: App.t("Mode"), detail: children.find(c => c.checked)?.title,
        symbol: "switch.2", children });
    }
    const reasoning = byId("reasoningToggle");
    if (reasoning && !reasoning.closest("label").hidden) {
      tools.push({ title: App.t("Reasoning"), checked: reasoning.checked, disabled: reasoning.disabled,
        symbol: "brain", run: () => reasoning.click() });
    } else if (App.isGuest?.()) {
      tools.push(...available("agentReasoningMenuOption", "brain"), ...available("agentComparisonMenuOption", "checkmark.shield"));
    } else {
      if (model.reasoning && !model.reasoning.disabled) tools.push(model.reasoning);
      if (model.reviewers) tools.push(model.reviewers);
      if (model.limits) tools.push(model.limits);
    }
    if (tools.length) items.push({ section: true, children: tools });
    if (!chatActions && !App.composer.isStartScreen() && App.native.can("find")) {
      items.push({ title: App.t("Find in chat"), symbol: "magnifyingglass", run: find });
    }
    return items;
  }

  // What a chat's "…" offers in History, for the one on screen, and the ways
  // through its text. A chat that is not saved has only those.
  const CHAT_ACTIONS = {
    pin: ["Pin", "pin"], unproject: ["Remove from project", "folder.badge.minus"],
    instructions: ["Project instructions", "text.document"], share: ["Share", "square.and.arrow.up"],
    download: ["Download as Markdown", "arrow.down.document"], snooze: ["Snooze chat", "clock"],
    settle: ["Settle", "checkmark.circle"], delete: ["Delete", "trash"],
  };
  function chatMenu() {
    const id = openChat(), chat = id && App.chatRow?.offers?.(id);
    const offered = name => chat && chat.actions.includes(name);
    const row = name => offered(name) && {
      identity: [id, name], title: App.t(name === "pin" && chat.pinned ? "Unpin" : CHAT_ACTIONS[name][0]),
      symbol: name === "pin" && chat.pinned ? "pin.slash" : CHAT_ACTIONS[name][1],
      ...(name === "delete" ? { destructive: true } : {}), run: () => chat.run(name),
    };
    // The page stands still while iOS asks. The tap has to end first.
    const rename = offered("rename") && { identity: [id, "rename"], title: App.t("Rename"), symbol: "pencil", run: () => setTimeout(() => {
      const name = window.prompt(App.t("Chat name"), chat.name)?.replace(/\s+/g, " ").trim().slice(0, 120);
      if (name && name !== chat.name) App.chatRow.rename(id, name);
    }) };
    const move = offered("move") && { identity: [id, "move"], title: App.t("Move to project"), symbol: "folder",
      children: [...App.chatProjects.choices().slice(0, 200).map(project => ({
        identity: project.id, title: project.name, checked: project.id === chat.project,
        run: () => { if (project.id !== chat.project) App.chatProjects.move(id, project.id); },
      })), ...(offered("unproject") ? [{ section: true, children: [row("unproject")] }] : [])] };
    return [
      [rename, row("pin"), row("share")],
      [move || row("unproject"), row("instructions")],
      [App.native.can("find") && { identity: "find", title: App.t("Find in chat"), symbol: "magnifyingglass", run: find },
        byId("mobileChatTitle")?.classList.contains("is-shown")
          && { identity: "top", title: App.t("Top of chat"), symbol: "arrow.up.to.line", run: () => byId("mobileChatTitle").click() },
        row("download")],
      [row("snooze"), row("settle"), row("delete")],
    ];
  }

  // Match a single, still available path. The row above a user's choice
  // may have arrived in the meantime (e.g. Drive), shifting every index.
  // Only transient indices go to the host, never option values or handlers.
  const ownPlan = () => byId("composerModelPicker")?.classList.contains("own-plan") === true;

  // Where a chat of the user's own plan works: no part of the model's menu.
  const folder = () => App.connectAccess?.nativeRow() || null;

  function menuContents(kind, model = App.nativeModelMenu(modelSelect())) {
    const runs = [];
    const section = (...children) => ({ section: true, children: children.filter(Boolean) });
    let rows = [];
    if (kind === "model" && !App.isGuest?.()) {
      rows = model.picks ? [model.picks, section(model.reasoning, model.reviewers), model.note].filter(Boolean) : model.reviewers?.children || [];
    } else if (kind === "reviewers" && !App.isGuest?.() && App.composer.isStartScreen()
        && plainStart() && !model.reviewers?.disabled) {
      // For the user's own plan the line may also say where it works.
      rows = [...(model.reviewers?.children || []), ...(ownPlan() && !App.connectAccess?.shown()?.tucked ? [section(folder())] : [])];
    } else if (kind === "options" && !plus.disabled && !plus.hidden) {
      rows = optionsMenu(model);
    } else if (kind === "chat" && surface() === "thread") {
      rows = chatMenu().map(group => section(...group));
      // The header has no room for the chat's name. It stands here.
      const name = App.chatRow?.offers?.(openChat())?.name;
      if (name) rows[0].title = name.slice(0, 80);
    }
    function encode({ children, run, identity, ...row }, path = []) {
      const next = [...path, identity ?? row.title, row.checked];
      if (!row.disabled && children?.length) row.children = children.map(child => encode(child, next));
      if (!row.disabled && run) row.run = runs.push({ path: JSON.stringify(next), run }) - 1;
      return row;
    }
    return { items: rows.filter(row => !row.section || row.children.length).map(row => encode(row)), actions: runs };
  }

  function menuView(request) {
    reconcile();
    const view = surface();
    return !menus || !wired || failed || demoPreview() || !App.nativeModelMenu || request?.channel !== channel
      || request.revision !== revision || view === "web" || view === "covered" ? null : view;
  }

  // The app asks again for a menu it already holds. The same contents keep
  // their key, and the rows of a menu still on screen keep working while a
  // newer one is described: choose() checks every row against the page.
  function describe(kind, view, model) {
    const { items, actions } = menuContents(kind, model);
    const json = JSON.stringify(items);
    const paths = actions.map(action => action.path);
    for (const [key, known] of openMenus) {
      if (known.kind === kind && known.view === view && known.owner === account && known.revision === revision
          && known.json === json && known.paths.join() === paths.join()) return { key, json };
    }
    const key = crypto.randomUUID();
    openMenus.set(key, { kind, view, paths, json, owner: account, revision });
    if (openMenus.size > 2 * kinds.length) openMenus.delete(openMenus.keys().next().value);
    return { key, json };
  }

  // UIKit wants the rows in the frame a menu opens in. The app holds them
  // ready. Nothing is loaded for that: Google Drive waits for the real +.
  function menusAhead(request) {
    const view = menuView(request);
    if (!view) return null;
    // Even the jump arrow appearing during a scroll can request all three
    // menus. Use one catalogue per request; choose() still reads it live.
    const model = App.nativeModelMenu(modelSelect());
    return Object.fromEntries(kinds.map(kind => [kind, describe(kind, view, model)]));
  }

  async function menu(request) {
    const view = menuView(request);
    if (!view) return null;
    if (request.kind === "options" && App.agentDrive) {
      // The first + also learns whether this account can use Google. Don't
      // hold up the local camera and files menu on a slow connection.
      await Promise.race([App.agentDrive.refresh(), new Promise(resolve => setTimeout(resolve, 75))]);
      if (menuView(request) !== view) return null;
    }
    return describe(request.kind, view);
  }

  function choose(message) {
    const current = openMenus.get(message.key);
    if (!current || current.view !== surface() || !Number.isInteger(message.index)) return false;
    openMenus.delete(message.key);
    if (current.owner !== account || current.revision !== revision) return false;
    const path = current.paths[message.index];
    if (!path) return false;
    const matches = menuContents(current.kind).actions.filter(action => action.path === path);
    if (matches.length !== 1) return false;
    matches[0].run();
    return true;
  }

  function demoOffered() {
    return demo?.isConnected && !demo.hidden && !demo.classList.contains("is-leaving")
      && !document.body.matches(".single-agent-active:not(.is-guest)") && App.composer.isStartScreen();
  }

  function submit() {
    if (!wired || demoPreview()) return "disabled";
    if (!input.value && demoOffered()) return "demo";
    if (send.disabled) return "disabled";
    return send.classList.contains("is-cancel-action") ? "stop" : "send";
  }

  // What the same button becomes with other words in the field. The app
  // turns it with the first letter instead of waiting for the page.
  function submitWith(words) {
    if (!wired || demoPreview() || !App.canSend) return submit();
    if (!words && demoOffered()) return "demo";
    if (window.isRunActive?.()) return App.agentChat?.steering?.(words) ? "send" : "stop";
    return App.canSend(words) ? "send" : "disabled";
  }

  // Account changes and restores can also write without an input event.
  function reconcile() {
    const uid = App.authState?.uid;
    if (account && uid !== account) {
      channel = crypto.randomUUID();
      openMenus.clear();
      focus = 0;
    }
    account = uid;
    if (input.value !== text) {
      text = input.value;
      revision++;
    }
  }

  function trayHeight(latest) {
    // Both the jump button and an expanded draft need to clear WebKit's
    // attachments, quote, notices and queued messages. Plain typing needs no layout.
    if (!latest && !section.querySelector(":is(.composer-quote, .composer-lines, .attachment-bar, .agent-google-chips, .agent-queue, .agent-hold, .agent-composer-notice, .helper-bar):not([hidden])")) return 0;
    return Math.max(0, Math.min(1200, Math.round(box.getBoundingClientRect().bottom
      - section.getBoundingClientRect().top - (parseFloat(box.style.getPropertyValue("--native-editor-height")) || 50))));
  }

  // A chat that still loads: the picker shows the chat before until then.
  function openingModel() {
    const id = App.runRegistry?.opening?.();
    return id && window.bookmarksData?.find(item => item.id === id)?.model_label || "";
  }

  // What the app opens again after iOS has ended the page's process.
  function openChat() {
    // The question of the destination is already visible. The previous
    // chat can no longer be acted on, the destination is not yet read.
    if (App.runRegistry?.opening?.()) return "";
    const run = App.runRegistry?.visible?.();
    if (run?.config?.temporary) return "";
    return String((run ? run.bookmark?.id : App.runRegistry?.getSelectedConversationIdentity?.()?.bookmarkId) || "").slice(0, 100);
  }

  function projectOf(chat) {
    return chat && App.watch?.openProject && App.chatProjects?.homeOf?.(chat) || "";
  }

  // UIKit follows an interactive keyboard drag without a WebKit notification.
  // Read the same labels, timer and row order that the web sheet uses.
  function trayBounds(host) {
    const rect = host.getBoundingClientRect();
    const height = Math.round(rect.height);
    const gap = Math.round(box.getBoundingClientRect().bottom - rect.bottom
      - (parseFloat(box.style.getPropertyValue("--native-editor-height")) || 50));
    if (height < 38 || height > 400 || gap < 0 || gap > 1200) return null;
    return { height, gap };
  }

  function helperTray(view) {
    if (!helpers || view !== "thread" || helpers.hidden || !root.classList.contains("native-chat")) return null;
    const bar = App.helperBar?.visibleRows?.();
    const bounds = bar && trayBounds(helpers);
    if (!bounds || bar.rows.length > 64) return null;
    const { height, gap } = bounds;
    const text = node => node.textContent.slice(0, 512).toWellFormed();
    const rows = bar.rows.map(({ helper, name, line, time, sign }) => ({
      id: helper.id, provider: helper.family === "cloud" ? "cloud" : App.connect?.PROVIDERS?.[helper.plan]?.family || helper.family,
      title: text(name), detail: text(line), time: text(time), state: sign.dataset.state || "", status: sign.getAttribute("aria-label") || "",
    }));
    const next = { rows, height, gap, open: bar.open, summary: text(bar.words), detail: text(bar.doing), time: text(bar.time),
      state: bar.sign.dataset.state || "", ...(bar.dismiss ? { dismiss: bar.dismiss.title } : {}) };
    return JSON.stringify(last?.helpers) === JSON.stringify(next) ? last.helpers : next;
  }

  function activateHelper({ key, index }) {
    const bar = last?.helpers && App.helperBar?.visibleRows?.();
    if (!bar || !key || !Number.isInteger(index)) return false;
    if (index === -2) {
      if (!last.helpers.dismiss || !bar.dismiss || bar.rows.at(-1)?.helper.id !== key) return false;
      bar.dismiss.click();
      return true;
    }
    const toggle = index === -1;
    const row = bar.rows[toggle ? 0 : index];
    if (row?.helper.id !== key || (!toggle && !bar.open)) return false;
    (toggle ? bar.toggle : row.row).click();
    return true;
  }

  function planTray(view) {
    if (!plan || view !== "thread" || plan.hidden || !root.classList.contains("native-chat")) return null;
    const bar = App.planBar?.visibleRows?.();
    const bounds = bar && trayBounds(plan);
    if (!bounds || !bar.key || !bar.rows.length || bar.rows.length > 20) return null;
    const label = node => (node.getAttribute("aria-label") || "").slice(0, 512).toWellFormed();
    // Only the visible list crosses the bridge. Its steps are already localized.
    const rows = bar.open ? Array.from(bar.rows, row => ({
      text: row.textContent.toWellFormed(), status: row.dataset.status, label: label(row),
    })) : [];
    const next = { ...bounds, key: bar.key, open: bar.open, summary: bar.words.textContent.toWellFormed(),
      count: bar.count.textContent, label: label(bar.toggle), rows };
    return JSON.stringify(last?.plan) === JSON.stringify(next) ? last.plan : next;
  }

  function activatePlan({ key, index }) {
    const bar = last?.plan && App.planBar?.visibleRows?.();
    if (!bar || key !== last.plan.key || key !== bar.key || index !== Number(bar.open) || bar.open !== last.plan.open) return false;
    bar.toggle.click();
    return true;
  }

  function snapshot() {
    App.settleChatTitle?.();
    const title = byId("mobileChatTitle");
    const model = modelSelect()?._customModelPicker?.displayButton;
    const view = surface();
    const preview = demoPreview();
    const chat = openChat();
    // While a card asks, the run stands still and the card takes the room
    // above the field: with the keyboard up, the arrow lay on the question.
    // And a chat that still loads has no end yet: the arrow of the one before
    // hung over the list on its way out.
    const latest = view === "thread" && !document.body.classList.contains("chat-opening") && !byId("agentHold")?.matches(":not([hidden])")
      && !!section.querySelector(".chat-scroll-latest:not([hidden])");
    const tray = view === "thread" || view === "start" ? trayHeight(latest) : 0;
    const mark = menus && view === "start" && !text && !preview && plainStart();
    // The reviewers stand above the field and stay there while one writes.
    const label = menus && view === "start" && !preview && plainStart() && byId("composerModelLabel");
    const now = submit(), typed = !!text.trim();
    const line = label && !label.hidden ? reviewersLine(label.textContent.trim()) : { reviewers: "", providers: "", named: "" };
    return {
      channel, revision, focus, surface: view, language: root.lang === "de" ? "de" : "en",
      menus: menus && wired && !!App.nativeModelMenu, demoPreview: preview,
      actions: chatActions && view === "thread" && !preview,
      voice: voice && view === "web" ? App.dictation?.voice?.() ?? null : null,
      mark, ...line,
      text: text.length > maxNativeText ? "" : text, caret: text.length > maxNativeText ? null : input.selectionEnd,
      pasteLimit: wired && App.runMode?.effective() === "agent" && !!window.auth?.currentUser
        ? Number(window.APP_LIMITS?.consensus_max_question_chars || 8000) : null,
      latestInset: latest ? tray : null, trayHeight: tray,
      helpers: helperTray(view),
      plan: planTray(view),
      newChat: view === "thread" || preview || !!text || document.body.matches(".temporary-chat, .project-armed"),
      placeholder: input.placeholder.slice(0, 400),
      suggestion: view === "thread" && !preview && App.native.can("chat-suggestion") && App.nextMessage?.text() || null,
      title: title?.classList.contains("is-shown")
        ? title.querySelector(".app-mobile-title-text")?.textContent.trim().slice(0, 300) || "" : "",
      model: wired && model && !model.disabled
        ? (openingModel() || model.querySelector(".model-picker-display-text")?.textContent.trim() || "").slice(0, 200) : "",
      chat, project: view === "thread" && !preview && Boolean(projectOf(chat)),
      editable: !input.disabled && !preview, attach: wired && !preview && !plus.disabled && !plus.hidden,
      dictate: wired && !preview && !!mic && !mic.hidden && !mic.disabled,
      temporary: wired && temporary && !temporary.hidden ? temporary.getAttribute("aria-pressed") === "true" : null,
      guest: wired && byId("authTopActions")?.hidden === false,
      submit: now, blank: typed ? submitWith("") : now, written: typed ? now : submitWith("x"),
    };
  }

  async function publish() {
    frame = 0;
    if (failed || (!last && !root.classList.contains("native-tabs-ready"))) {
      if (!root.classList.contains("native-tabs")) prepared();
      return;
    }
    reconcile();
    // The project editor stays in WebKit. Its next native surface picks up
    // the latest revision. Voice controls and account changes must cross now.
    if (last?.surface === "web" && last.channel === channel && !last.voice && !App.dictation?.voice?.()
        && document.body.matches(".is-watch-view.is-project-view")) return;
    const state = snapshot();
    // UIKit already has the text it just sent. Send a snapshot for a new
    // action (first letter, Stop, etc.) or a web revision, never per token.
    if (last && Object.keys(state).every(key => key === "text" || key === "caret" || state[key] === last[key])) {
      sayRoom();
      return;
    }
    if (last?.surface === "thread" && (state.surface !== "thread" || last.channel !== state.channel
        || (last.chat && last.chat !== state.chat))) App.chatScroll?.stopNative?.();
    last = state;
    let mounted = false;
    try { mounted = await App.native.setChatControls(state); } catch (_) { /* retain the web editor */ }
    if (last !== state) return;
    failed = !mounted;
    const native = mounted && state.surface !== "web";
    if (native && state.editable && document.activeElement === input) {
      focus++;
      sync();
    }
    const firstMount = native && !root.classList.contains("native-chat");
    root.classList.toggle("native-chat", native);
    root.classList.toggle("native-helpers", native && !!state.helpers);
    root.classList.toggle("native-plan", native && !!state.plan);
    if (firstMount && state.surface === "thread" && ((helpers && !helpers.hidden) || (plan && !plan.hidden))) sync();
    root.classList.toggle("native-chat-menus", native && state.menus);
    root.classList.toggle("native-voice", mounted && !!state.voice);
    prepared();
    if (!native) {
      box.style.removeProperty("--native-editor-height");
      App.resizeQuestionInput?.();
    }
    sayRoom();
  }

  function sayRoom() {
    const room = aboveField();
    if (room === roomSaid) return;
    roomSaid = room;
    // For the notice over the field (native-navigation.css), and for a
    // toast that is already up (notices.js).
    section.style.setProperty("--native-above-field", room + "px");
    window.dispatchEvent(new Event("consensio:field-room"));
  }

  // The app draws the reviewers and the way to the latest message over the
  // page, just above the field (ChatComposer.swift).
  function aboveField() {
    if (!root.classList.contains("native-chat")) return 0;
    // The chat still shows beside a History under the finger, which may go
    // back again. A notice or a toast must not move for the attempt.
    if (last?.surface === "covered" && byId("appSidebar")?.classList.contains("is-dragging")) return roomSaid;
    if (last?.surface === "start" && last.reviewers) return 42;
    return last?.surface === "thread" && last.latestInset !== null ? 56 : 0;
  }

  function sync() {
    if (!failed && !frame) frame = requestAnimationFrame(publish);
  }

  // The project already rendered this thread behind its web editor. Measure
  // the return with the same line breaks and bottom inset as the native chat,
  // before the bridge round trip. A failed mount restores the web editor.
  function prepareThread() {
    if (failed || !wired || document.activeElement === input || surface() !== "thread") return;
    // The loading view may already own the native field. Its waiting
    // messages only take up space once the actual chat replaces it.
    if (root.classList.contains("native-chat")) {
      App.reserveForComposer?.(section.getBoundingClientRect().height);
      return;
    }
    if (last?.surface !== "web") return;
    root.classList.add("native-chat");
    App.reserveForComposer?.(section.getBoundingClientRect().height);
    last = null;
    sync();
  }

  function requestFocus() {
    if (failed || input.disabled || demoPreview() || surface() === "web") return false;
    focus++;
    sync();
    return true;
  }

  // A swipe may end after a restore, a change of account or a modal.
  // It can only put a quote in the same live, unobstructed editor.
  function quoteTarget() {
    if (!wired || failed || submitting || input.disabled || demoPreview() || !root.classList.contains("native-chat")
        || surface() !== "thread" || submit() === "stop" || App.popover?.anyOpen()) return null;
    return channel + "/" + revision;
  }

  function edit(message) {
    if (typeof message.text !== "string" || input.disabled) return;
    if (input.value !== message.text) {
      App.chatScroll?.writing();
      input.value = message.text;
      text = input.value;
      // The verification draft needs to tell this UIKit keystroke from
      // a programmatic reset, even if a listener dispatches another input.
      nativeInput = new Event("input", { bubbles: true });
      try { input.dispatchEvent(nativeInput); }
      finally { nativeInput = null; }
    }
    if (Number.isInteger(message.start) && Number.isInteger(message.end)) {
      input.setSelectionRange(message.start, message.end);
    }
  }

  function receive(message) {
    reconcile();
    if (failed || !message || message.channel !== channel) return false;
    if (message.action === "height") {
      if (!Number.isFinite(message.height) || message.height < 44 || message.height > 480) return false;
      const height = Math.ceil(message.height) + "px";
      // The app may repeat it when the chat comes back from under History.
      if (box.style.getPropertyValue("--native-editor-height") === height) return true;
      const apply = () => box.style.setProperty("--native-editor-height", height);
      if (message.draftMotion && message.revision === revision && last?.surface === "thread" && App.composerKeyboard?.moveDraft) {
        App.composerKeyboard.moveDraft(apply);
      } else apply();
      return true;
    }
    if (message.revision !== revision) { sync(); return false; }
    if (voice && last?.voice && message.key === last.voice.key) {
      return App.dictation?.control?.(message) === true;
    }
    if (demoPreview() && !["new", "history", "login", "signup", "top"].includes(message.action)) return false;
    // Resigning an editor at the edge of a sheet flushes its last few
    // characters. No command may act behind that sheet.
    if (message.action === "edit") { edit(message); return true; }
    const view = surface();
    if (view === "web" || view === "covered") return false;
    if (!wired) return false;
    if (message.action === "send" || message.action === "stop" || message.action === "dictate") edit(message);
    // Recheck the live button. A queued Send must never become a Stop, or
    // activate behind a sheet opened since the touch.
    switch (message.action) {
      case "paste":
        if (!App.attachments || input.disabled) return false;
        if (typeof message.pastedText === "string") {
          edit(message);
          return !!App.attachments.pasteLongText(message.pastedText);
        }
        if (!Array.isArray(message.files)) return false;
        App.attachments.pasteImages(message.files.map(App.native.pickedFile));
        break;
      case "send":
      case "stop":
        if (submit() !== message.action) return false;
        submitting = true;
        try { send.click(); }
        finally { submitting = false; }
        break;
      case "demo": if (submit() === "demo") demo.click(); break;
      case "options": plus.click(); break;
      case "choice": if (!choose(message)) return false; break;
      case "dictate": if (mic && !mic.hidden) mic.click(); break;
      case "model": App.openModelPicker?.(modelSelect()); break;
      case "reviewers": byId("composerModelPicker")?.click(); break;
      case "history": byId("toggleSidebarButton")?.click(); break;
      case "project": {
        const chat = openChat();
        const home = view === "thread" && last?.project && chat === last.chat && projectOf(chat);
        if (!home) return false;
        App.watch.openProject(home, { restore: true });
        break;
      }
      case "new": byId("mobileNewRunButton")?.click(); break;
      case "top": byId("mobileChatTitle")?.click(); break;
      case "latest": App.chatScroll?.latest(); break;
      case "helper": return activateHelper(message);
      case "plan": return activatePlan(message);
      case "suggestion": App.nextMessage?.take(); break;
      case "temporary": if (temporary && !temporary.hidden) temporary.click(); break;
      case "login": byId("authTopLoginBtn")?.click(); break;
      case "signup": byId("authTopSignupBtn")?.click(); break;
      default: return false;
    }
    sync();
    return true;
  }

  function connect() {
    if (!App.nativeNavigation) return;
    App.nativeChat = {
      sync, prepareThread, receive, menu, menusAhead, ready, quoteTarget, focus: requestFocus, isEdit: event => nativeInput !== null && event === nativeInput,
      aboveField,
      scrollChannel: () => !failed && last?.surface === "thread" && last.channel === channel ? channel : null,
      available: () => !failed, submitting: () => submitting,
    };
    place = fieldOwner();
    // Never observe message text or the entire document for child changes.
    const controls = new MutationObserver(sync);
    if (plan) controls.observe(plan, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["hidden", "aria-expanded", "data-status"] });
    if (helpers) controls.observe(helpers, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["hidden", "aria-expanded", "data-state"] });
    for (const node of [input, send, plus, mic, temporary, demo, demoLogin, demoAnswer, byId("authTopActions"), byId("agentHold")]) {
      if (node) controls.observe(node, {
        attributes: true, attributeFilter: ["disabled", "hidden", "placeholder", "aria-pressed", "data-icon", "class"],
      });
    }
    for (const node of [byId("mobileChatTitle"), byId("agentModelControls"), byId("composerModelPicker"), box.querySelector(".consensus-model")]) {
      if (node) controls.observe(node, {
        subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ["hidden", "disabled", "class", "data-providers"],
      });
    }
    input.addEventListener("input", () => { reconcile(); sync(); });
    if (window.ResizeObserver) new ResizeObserver(sync).observe(section);
    window.addEventListener("consensio:run-registry-change", event => {
      const type = event.detail?.type;
      // The new chat's first message made it a chat, or its run got its name:
      // the field stays with the one who types.
      if (type === "created" || type === "updated") place = fieldOwner();
      if (!["saved-view", "visible", "visible-cleared", "cleared", "opening", "opening-failed", "conversation-selected"].includes(type)) return;
      const next = fieldOwner();
      // A chat that has loaded, or shows another run, has had the field all
      // along. A new revision would take back what was typed meanwhile.
      if (!next || next !== place) revision++;
      place = next;
      sync();
    });
    window.addEventListener("consensio:auth-state", sync);
    window.addEventListener("consensio:projects", sync);
    window.addEventListener("consensio:next-message", sync);
    App.connect?.subscribe?.(sync);
    window.addEventListener("pageshow", event => { if (event.persisted) { last = null; sync(); } });
    if (!wired) document.addEventListener("DOMContentLoaded", () => { wired = true; sync(); }, { once: true });
    sync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { wired = true; connect(); }, { once: true });
  } else connect();
})();
