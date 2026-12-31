// =====================================================================
// commands.js
// App.commands: what the app can do, by name. One list for the command
// palette (command-palette.js), the "/" menu of the message field
// (composer-slash.js), the keyboard shortcuts and their overview.
//
// Most commands are a control that is already on the page: running one
// clicks it, and it is offered only while the control is. So a command can
// never do more than its button, and needs no rule of its own for guests,
// phones or Compare.
//
//   { id, title, group, words, slash, keys, target | when + run }
//     title   English; shown and searched in the page's language too
//     words   more words it is found by
//     slash   its name in the "/" menu
//     keys    { key, shift }: with Cmd on a Mac, Ctrl elsewhere
//     only    says per key press whether the shortcut is meant
//     listed  false: a shortcut only
//     target  selector of the control, the last usable one counts. It may
//             stand in a closed menu, unless `shown` asks for it on screen
//
// Exports: window.App.commands
//   add(command)      a module's own command
//   available()       the commands that can run now
//   run(id)           false when it cannot run now
//   keysOf(command)   how its shortcut is written here, or ""
//   showShortcuts()   the overview
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const onApple = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  const t = text => App.t ? App.t(text) : text;

  const signedIn = () => Boolean(window.auth?.currentUser);
  const byId = id => document.getElementById(id);

  // The page of Settings a command leads to. Settings opens itself first: a
  // guest gets the login there.
  function settings(section) {
    App.openSettings(section);
  }

  // What Stop does (query-send.js sendQuestion), also with words in the field,
  // which turn that button into Send.
  function stopAnswer() {
    const run = App.runRegistry.visible();
    if (run && App.runRegistry.cancel(run.runId, "user")) App.trackAppEvent?.("app_query_canceled");
  }

  function chooseModel() {
    App.openModelPicker(byId(byId("agentModelControls")?.hidden ? "consensusModelDropdown" : "agentModelDropdown"));
  }
  // Their control beside the model is there only while somebody checks.
  function chooseReviewers() {
    const beside = byId("composerReviewers");
    (beside && !beside.hidden ? beside : byId("agentComparisonMenuOption")).click();
  }

  const pinning = () => App.chatRow?.actions(App.chatTitle?.chat() || "").find(({ action }) => action === "pin");

  const LAST_ANSWER = ":is(.thread-history, #agentAnswer)";
  // The next chat that waits for the person, on their computers (connect-tasks.js) or in the inbox (inbox.js): a question first, then what
  // failed, then an answer nobody has read, each the longest wait first. From one of them on to the one after it, so
  // that two open questions don't hide the rest.
  const WAITS = ["asking", "failed", "done"];
  function waiting() {
    const here = App.agentChat?.openChat?.() || "";
    const rank = task => WAITS.indexOf(task.state);
    const tasks = App.connectTasks?.all() || [], known = new Set(tasks.map(({ id }) => id));
    const all = [...tasks, ...(App.inbox?.news() || []).filter(({ id }) => !known.has(id))].filter(task => rank(task) >= 0)
      .sort((a, b) => rank(a) - rank(b) || (a.ended || a.since) - (b.ended || b.since)).map(({ id }) => id);
    const next = all[(all.indexOf(here) + 1) % all.length];
    return next && next !== here ? next : "";
  }
  const neighbour = step => !App.chatSelect?.active?.() && Boolean(App.chatList?.neighbour?.(step));
  const list = [
    { id: "palette", title: "Search and commands", group: "App", keys: { key: "k" }, listed: false, run: () => App.commandPalette.open() },
    { id: "new-chat", title: "New chat", group: "Chat", words: "start neu", slash: "new", keys: { key: "o", shift: true }, target: "#newRunButton" },
    { id: "stop", title: "Stop the answer", group: "Chat", words: "cancel halt abbrechen anhalten", keys: { key: "Escape", plain: true }, only: event => Boolean(App.composerKeys?.stops(event)), when: () => Boolean(window.isRunActive?.()), run: stopAnswer },
    { id: "temporary", title: "Temporary chat", group: "Chat", words: "private incognito privat", slash: "temporary", target: "#temporaryChatButton" },
    { id: "side", title: "Ask on the side", group: "Chat", words: "side chat", slash: "side", target: "#sideChatButton" },
    { id: "branch", title: "Continue in a new chat", group: "Chat", words: "branch fork copy kopie", slash: "branch", target: `${LAST_ANSWER} .agent-branch-pill`, shown: true },
    { id: "copy-answer", title: "Copy the last answer", group: "Chat", words: "clipboard zwischenablage", slash: "copy", target: `${LAST_ANSWER} .agent-copy-pill`, shown: true },
    { id: "share", title: "Share the last answer", group: "Chat", words: "link public", slash: "share", target: `${LAST_ANSWER} .agent-share-pill`, shown: true },
    { id: "download", title: "Download as Markdown", group: "Chat", words: "export file save datei exportieren", slash: "download", when: () => Boolean(App.chatDownload?.openChat()), run: () => App.chatDownload.save(App.chatDownload.openChat()) },
    { id: "settle", title: "Settle this chat", group: "Chat", words: "done archive fertig erledigen archivieren", when: () => App.bookmarkUi?.canSettle?.(App.chatDownload?.openChat()) === true, run: () => App.bookmarkUi.settleChats([App.chatDownload.openChat()]) },
    { id: "rename-chat", title: "Rename this chat", group: "Chat", words: "name title umbenennen titel", when: () => Boolean(App.chatTitle?.shown()), run: () => App.chatTitle.rename() },
    { id: "pin-chat", title: "Pin this chat", group: "Chat", words: "keep top anheften", when: () => pinning()?.label === "Pin", run: () => pinning().run() },
    { id: "unpin-chat", title: "Unpin this chat", group: "Chat", words: "anheften lösen", when: () => pinning()?.label === "Unpin", run: () => pinning().run() },
    { id: "project-instructions", title: "Project instructions", group: "Chat", words: "rules context regeln", when: () => Boolean(App.projectInstructions?.current()), run: () => App.projectInstructions.open(App.projectInstructions.current()) },
    { id: "model", title: "Choose a model", group: "Chat", words: "switch llm", slash: "model", when: () => usable(byId("questionInput")), run: chooseModel },
    { id: "reviewers", title: "Reviewers", group: "Chat", words: "check cross-check", slash: "reviewers", when: () => byId("agentComparisonMenuOption")?.hidden === false, run: chooseReviewers },
    { id: "files", title: "Add files", group: "Chat", words: "attach upload pdf anhang", slash: "files", target: "#attachUploadOption" },
    { id: "workspace", title: "Open the workspace", group: "Chat", words: "computer browser terminal vm", slash: "workspace", target: "#composerWorkspaceButton", needs: signedIn },
    { id: "details", title: "Chat details", group: "Chat", words: "panel side right leiste rechts seite", target: "#connectPanelButton" },
    { id: "focus", title: "Go to the message field", group: "Chat", words: "write composer", keys: { key: "Escape", shift: true, plain: true }, when: () => usable(byId("questionInput")), run: () => byId("questionInput").focus({ preventScroll: true }) },
    // Not Shift+Cmd+[ and ]: in a browser those go from tab to tab.
    { id: "previous-chat", title: "Previous chat", group: "Chat", words: "up above switch voriger vorheriger", keys: { key: "ArrowUp", alt: true }, only: event => App.composerKeys.steps(event), when: () => neighbour(-1), run: () => App.chatList.openNeighbour(-1) },
    { id: "next-chat", title: "Next chat", group: "Chat", words: "down below switch nächster", keys: { key: "ArrowDown", alt: true }, only: event => App.composerKeys.steps(event), when: () => neighbour(1), run: () => App.chatList.openNeighbour(1) },
    { id: "waiting-chat", title: "Next chat waiting for you", group: "Chat", words: "task done question unread aufgabe fertig frage ungelesen", keys: { key: "ArrowDown", alt: true, shift: true }, only: event => App.composerKeys.steps(event), when: () => !App.chatSelect?.active?.() && Boolean(waiting()), run: () => window.openBookmark(waiting()) },

    { id: "sidebar", title: "Show or hide the sidebar", group: "App", words: "toggle menu leiste", keys: { key: "s", shift: true }, target: ".sidebar-toggle" },
    { id: "watches", title: "Scheduled", group: "App", words: "watches monitor schedule tasks", target: "#viewSwitchWatches" },
    { id: "all-chats", title: "All chats", group: "App", words: "history archive search verlauf archiv suche", when: () => Boolean(App.inbox?.on()), run: () => App.watch.openChats() },
    { id: "tasks", title: "Tasks", group: "App", words: "running computer aufgaben", when: () => Boolean(App.connectTasks?.connected?.()), run: () => App.watch.openTasks() },
    { id: "projects", title: "Projects", group: "App", words: "folders projekte", when: () => signedIn() && byId("sidebarProjects")?.hidden === false, run: () => App.watch.openProjects() },
    { id: "new-project", title: "New project", group: "App", words: "create projekt neu anlegen", when: () => signedIn() && byId("sidebarProjects")?.hidden === false, run: () => App.watch.openProject("", { focus: true }) },
    { id: "usage", title: "Usage", group: "App", words: "tokens cost api limits plan nutzung verbrauch kosten limit", when: signedIn, run: () => App.watch.openUsage() },
    { id: "select-chats", title: "Select chats", group: "App", words: "multiple bulk delete move mehrere löschen", when: () => Boolean(App.chatSelect?.possible()), run: () => App.chatSelect.start() },
    { id: "settle-old", title: "Settle old chats", group: "App", words: "archive clean up all aufräumen archivieren alle", when: signedIn, run: () => App.chatTidy.open() },
    { id: "archive", title: "Archived chats", group: "App", words: "settled archiv", when: signedIn, run: () => App.chatArchive.open({ opener: byId("accountIdentity") }) },
    { id: "theme", title: "Switch between light and dark", group: "App", words: "theme mode design hell dunkel", when: () => Boolean(App.theme), run: () => App.theme.flip() },
    { id: "settings", title: "Settings", group: "App", words: "preferences options einstellungen", keys: { key: "," }, target: "#editSystemPromptBtn" },
    { id: "settings-agent", title: "Settings: Agent", group: "App", words: "instructions reviewers anweisungen", when: signedIn, run: () => settings("agentSettingsSection") },
    { id: "settings-memory", title: "Settings: Memory", group: "App", words: "remember gedächtnis", when: signedIn, run: () => settings("memorySettingsSection") },
    { id: "settings-connections", title: "Settings: Connections", group: "App", words: "github google claude chatgpt", when: signedIn, run: () => settings("connectionsSettingsSection") },
    { id: "settings-display", title: "Settings: Display", group: "App", words: "font size language schrift sprache", when: signedIn, run: () => settings("displaySettingsSection") },
    { id: "settings-account", title: "Settings: Account", group: "App", words: "plan usage logout konto", when: signedIn, run: () => settings("accountSettingsSection") },
    { id: "shortcuts", title: "Keyboard shortcuts", group: "App", words: "keys hotkeys tastenkürzel hilfe", keys: { key: "/" }, run: () => showShortcuts() }
  ];

  function usable(control) {
    return Boolean(control) && !control.disabled && !control.closest("[inert]") && getComputedStyle(control).display !== "none";
  }
  function controlOf(command) {
    return [...document.querySelectorAll(command.target)]
      .filter(control => usable(control) && (!command.shown || control.checkVisibility?.() !== false)).pop() || null;
  }
  function can(command) {
    if (command.needs && !command.needs()) return false;
    return command.target ? Boolean(controlOf(command)) : !command.when || Boolean(command.when());
  }

  const available = () => list.filter(command => command.listed !== false && can(command));
  function run(id) {
    const command = list.find(item => item.id === id);
    if (!command || !can(command)) return false;
    if (command.target) controlOf(command).click();
    else command.run();
    return true;
  }
  function add(command) {
    const at = list.findIndex(item => item.id === command.id);
    if (at >= 0) list[at] = command;
    else list.push(command);
  }

  // --- Shortcuts ---------------------------------------------------------

  function keysOf({ keys } = {}) {
    if (!keys) return "";
    const key = { Escape: "Esc", ArrowUp: "↑", ArrowDown: "↓" }[keys.key] || keys.key.toUpperCase();
    if (keys.alt) return onApple ? `⌥${keys.shift ? "⇧" : ""}${key}` : ["Alt", keys.shift ? t("Shift") : "", key].filter(Boolean).join("+");
    if (onApple) return `${keys.shift ? "⇧" : ""}${keys.plain ? "" : "⌘"}${key}`;
    return [keys.plain ? "" : t("Ctrl"), keys.shift ? t("Shift") : "", key].filter(Boolean).join("+");
  }

  // On a Mac only Cmd counts: Ctrl+K deletes to the end of the line there.
  function pressed(event, keys) {
    if (String(event.key).toLowerCase() !== keys.key.toLowerCase()) return false;
    if (event.altKey || keys.alt) return Boolean(event.altKey && keys.alt && !event.metaKey && !event.ctrlKey && event.shiftKey === Boolean(keys.shift));
    const modifier = onApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (keys.plain ? event.metaKey || event.ctrlKey : !modifier) return false;
    // "/" stands on Shift+7 on a German keyboard.
    return keys.key === "/" || event.shiftKey === Boolean(keys.shift);
  }

  // Controls that do what a shortcut does, beside the command's own target.
  const ALSO = { palette: "#bookmarkSearchTrigger", "new-chat": "#topNewRunButton" };
  for (const command of list) {
    const targets = command.keys && [command.target, ALSO[command.id]].filter(Boolean).join(",");
    if (!targets) continue;
    const { key, shift } = command.keys;
    document.querySelectorAll(targets).forEach(control => {
      control.setAttribute("aria-keyshortcuts", [onApple ? "Meta" : "Control", shift && "Shift", key.toUpperCase()].filter(Boolean).join("+"));
      // Its hint names them (tooltip.js).
      control.dataset.shortcut = keysOf(command);
    });
  }

  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || App.isComposingKey(event) || event.repeat) return;
    const command = list.find(item => item.keys && pressed(event, item.keys));
    // A docked reader leaves the chat usable. Its own Escape may already
    // have closed it when the event reaches the document.
    if (!command || event.target.closest?.("dialog") || document.querySelector("dialog[open]:not(.is-docked)")) return;
    if (!can(command) || command.only?.(event) === false) return;
    event.preventDefault();
    run(command.id);
  });

  // What the message field and the lists do with keys, for the overview.
  const FIELD_KEYS = [
    ["Send", ["Enter"]],
    ["New line", ["⇧Enter", "Shift+Enter"]],
    ["Commands and your prompts", ["/"]],
    ["Your last question again", ["↑"]],
    ["Send now, while an answer is being written", ["⌘Enter", "Ctrl+Enter"]]
  ];

  let dialog = null;
  function row(name, keys) {
    const line = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = t(name);
    const value = document.createElement("dd");
    const key = document.createElement("kbd");
    key.textContent = keys;
    value.append(key);
    line.append(term, value);
    return line;
  }
  function showShortcuts() {
    if (!dialog?.isConnected) {
      dialog = document.createElement("dialog");
      dialog.id = "shortcutsDialog";
      dialog.className = "modal";
      dialog.setAttribute("aria-labelledby", "shortcutsTitle");
      dialog.innerHTML = `<div class="modal-content share-modal-content shortcuts-content">
        <button type="button" class="close close-button" aria-label="Close dialog">${App.closeIcon?.() || ""}</button>
        <h2 id="shortcutsTitle">Keyboard shortcuts</h2>
        <div class="shortcuts-body"><h3>Everywhere</h3><dl></dl><h3>Message field</h3><dl></dl></div></div>`;
      dialog.querySelector(".close-button").addEventListener("click", () => App.modalDialog.close(dialog));
      document.body.append(dialog);
    }
    const [everywhere, field] = dialog.querySelectorAll("dl");
    everywhere.replaceChildren(...list.filter(item => item.keys).map(item => row(item.title, keysOf(item))));
    field.replaceChildren(...FIELD_KEYS.map(([name, keys]) => row(name, onApple ? keys[0] : keys[1] || keys[0])));
    App.modalDialog.open(dialog, { opener: byId("questionInput") });
  }

  App.commands = Object.freeze({ add, available, run, keysOf, showShortcuts, onApple });
})();
