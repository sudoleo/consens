// App.connectStrain: a computer of the user's that runs short of memory
// (docs/connect.md, "Wenn der Rechner kämpft"). The page Tasks says so in one
// quiet line, with what consens has done about it already, and offers to spare
// the computer from now on (computer-load.js). A chat only hears of it when it
// is concerned itself: its message waits, or something of its own was ended.
// A click shows who holds the memory. connect-tasks.js hears
// it from the computer and loads this file with the first word of it.
//
// The same line says when the backups there have grown (connect/growth.mjs),
// in every chat on that computer: nobody but the user ever deletes them.
//
// The names of the user's other programs are read for that view alone. They
// are asked for with the signature of an allowed device and kept nowhere.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectTasks: tasks } = App;
  if (!connect || !tasks) return;
  const t = (words, vars) => App.t(words, vars);
  const GB = 1024 ** 3, MB = 1024 ** 2;

  // computer or chat -> what of it the user has put away: it comes back with something new.
  const hidden = new Map();
  let bar = null;
  let host = null;
  let ui = null;
  // {device, turn, data, failed}: the view while it is open.
  let view = null;

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function press(className, label, run) {
    const button = el("button", className, label);
    button.type = "button";
    button.addEventListener("click", run);
    return button;
  }
  const write = (node, words) => { if (node.textContent !== words) node.textContent = words; };

  const size = bytes => (bytes >= GB * 0.96 ? `${App.format.number(bytes / GB, { digits: 1 })} GB` : `${App.format.number(Math.max(1, Math.round(bytes / MB)))} MB`);

  // --- The words -----------------------------------------------------------------

  // With only one computer nobody needs its name to know which one is meant.
  function place(device) {
    const own = connect.devices().find(item => item.id === device);
    const mac = connect.devices().length < 2 && connect.systemOf(own?.platform || "") === "mac";
    return { mac, computer: connect.deviceName(device) };
  }

  // On the page Tasks: what is, and what consens did about it.
  function sentences(device, strain) {
    const last = strain.ended?.at(-1);
    const done = last ? (last.kind === "project" ? t("consens stopped a project that used {size}.", { size: size(last.bytes) }) : t("consens ended a command that used {size}. The answer goes on.", { size: size(last.bytes) }))
      : strain.freed ? t("consens freed {size}.", { size: size(strain.freed) }) : "";
    return [shortage(device, strain), done].filter(Boolean).join(" ");
  }
  // Above the field there is room for a few words: the answer itself says the rest.
  // `waits`: why the message on screen has not begun, "" where it has.
  function brief(waits, last) {
    if (waits === "folder") return t("Another chat is using this folder. You can stop it in Tasks.");
    if (waits) return waits === "easy" ? t("Going easy on your computer") : t("Low on memory");
    return last.kind === "project" ? t("Project using {size} stopped", { size: size(last.bytes) }) : t("Command using {size} ended", { size: size(last.bytes) });
  }
  function shortage(device, strain) {
    const { mac, computer } = place(device);
    return strain?.level === "critical" ? (mac ? t("Your Mac is almost out of memory.") : t("{computer} is almost out of memory.", { computer }))
      : mac ? t("Your Mac is low on memory.") : t("{computer} is low on memory.", { computer });
  }

  // What the user has put away is this very message, and a worse one is another.
  const mark = strain => JSON.stringify([strain.since || "", strain.level || "", strain.ended?.length || 0]);

  function lineOf(className) {
    const node = el("div", `computer-strain ${className}`);
    const dot = el("span", "computer-strain-dot");
    dot.setAttribute("aria-hidden", "true");
    const words = given(el("span", "computer-strain-words"));
    words.setAttribute("role", "status");
    const start = press("computer-strain-act", "Start anyway", () => tasks.begin(node._chat));
    const easy = press("computer-strain-act", "Go easy on this computer", () => spare(node._device, easy));
    const off = press("computer-strain-act", "Stop limiting parallel work", () => spare(node._device, off, false));
    const more = press("computer-strain-act is-quiet", "Details", () => open(node._device, more));
    const saved = press("computer-strain-act", "Show backups", () => showSaved(node._device));
    const hide = press("computer-strain-hide", "", () => {
      hidden.set(node._key, node._mark);
      // For every page, until much more has come. Without an answer it is put away here alone.
      if (!saved.hidden) connect.ask(node._device, "POST", "/recovery", { later: true }).catch(() => {});
      draw();
    });
    hide.setAttribute("aria-label", "Hide");
    hide.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
    const acts = el("span", "computer-strain-acts");
    const show = press("computer-strain-act", "View tasks", () => App.watch.openTasks());
    acts.append(start, off, easy, more, show, saved);
    node.append(dot, words, acts, hide);
    node.hidden = true;
    return Object.assign(node, { _parts: { words, start, off, easy, more, show, saved, hide } });
  }

  // Everywhere else a word about the backups leads to their row in the settings:
  // there a device is allowed first as well. It comes once the computer is heard.
  async function showSaved(device = "") {
    if (!await App.openSettings("connectionsSettingsSection")) return;
    const settings = document.getElementById("ownPlansSettings");
    if (App.settingsPhone?.active()) document.querySelector('[data-settings-open-page="ownPlansSettings"]')?.click();
    for (let i = 0; i < 20; i += 1) {
      const rows = [...settings.querySelectorAll(".connect-backups")], row = rows.find(one => one.querySelector(`[data-focus$="${device}"]`)) || rows[0];
      if (row && (row.querySelector("button") || i > 10)) { row.scrollIntoView({ block: "center" }); return; }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  const grown = device => { const { bytes } = tasks.saved?.(device) || {}; return bytes > 0 ? bytes : 0; };
  function savedWords(device) {
    const vars = { size: size(grown(device)), computer: connect.deviceName(device) };
    return connect.devices().length < 2 ? t("Your backups have grown to about {size}. Delete what you no longer need, then empty the trash.", vars)
      : t("The backups on {computer} have grown to about {size}. Delete what you no longer need, then empty the trash.", vars);
  }

  // From now on, before it gets short (docs/connect.md, "Rechner schonen").
  async function spare(device, button, on = true) {
    button.disabled = true;
    try {
      const trouble = await App.computerLoad.goEasy(device, on);
      App.toast?.(trouble ? { message: trouble, tone: "error" } : { message: t(on
        ? "consens is now going easy on {computer}. You can turn that off under Limits."
        : "Go easy is off on {computer}.", { computer: connect.deviceName(device) }) });
    } finally { button.disabled = false; }
  }

  // Shows the line, or takes it away when the user has put exactly this away.
  function fill(node, { device, chat = "", waits = "", words, now, saved = false }) {
    const key = chat || device;
    if (hidden.get(key) === now && !waits) { node.hidden = true; return; }
    const strain = tasks.strain(device);
    const { start, off, easy, more, hide } = node._parts;
    Object.assign(node, { _device: device, _chat: chat, _key: key, _mark: now });
    node.toggleAttribute("data-waits", Boolean(waits));
    node.toggleAttribute("data-saved", saved);
    node._parts.saved.hidden = !saved;
    node.dataset.level = saved || waits === "easy" ? "easy" : strain?.level || "tight";
    write(node._parts.words, words);
    start.hidden = !waits || waits === "folder";
    node._parts.show.hidden = waits !== "folder";
    off.hidden = waits !== "easy" || !App.computerLoad?.goEasy;
    easy.hidden = saved || Boolean(chat) || strain?.easy !== false || !App.computerLoad?.goEasy;
    more.hidden = saved || waits === "easy" || waits === "folder";
    // What waits is the user's own message: that is not put away.
    hide.hidden = Boolean(waits);
    node.hidden = false;
  }

  // Above the field, in a chat that is concerned itself.
  function drawBar() {
    const id = document.body.classList.contains("is-hero") ? "" : tasks.front();
    const own = id ? connect.chat(id) : null;
    const task = own ? tasks.get(id) : null;
    const waits = task?.state === "queued" ? task.short || "" : "";
    const ended = own && !waits ? (tasks.strain(own.device)?.ended || []).filter(item => item.chat === own.chat) : [];
    const saved = own && !waits && !ended.length && grown(own.device) > 0;
    if (!waits && !ended.length && !saved) { if (bar) bar.hidden = true; return; }
    if (!bar?.isConnected) {
      const field = document.querySelector(".input-section > .chat-input-container");
      if (!field) return;
      bar = lineOf("agent-composer-notice");
      (document.getElementById("agentHold") || field).before(bar);
    }
    if (saved) return void fill(bar, savedLine(own.device));
    const now = JSON.stringify([tasks.strain(own.device)?.since || "", ended.map(({ bytes }) => bytes)]);
    fill(bar, { device: own.device, chat: id, waits, words: brief(waits, ended.at(-1)), now });
  }

  // Put away in one place it is in all of them, and said again once the computer does.
  const savedLine = device => ({ device, chat: `saved ${device}`, words: savedWords(device), now: "saved", saved: true });

  // On the page Tasks: one line for each computer that struggles, and for one with many backups.
  function drawPage() {
    const page = document.getElementById("tasksPage");
    if (!page || page.hidden) return;
    const ids = connect.devices().map(({ id }) => id);
    const struggling = [...ids.filter(tasks.strain).map(device => { const strain = tasks.strain(device); return { device, words: sentences(device, strain), now: mark(strain) }; }), ...ids.filter(grown).map(savedLine)];
    if (!host) {
      if (!struggling.length) return;
      host = el("div", "computer-strain-list");
      page.querySelector(".tasks-head").after(host);
    }
    while (host.children.length > struggling.length) host.lastChild.remove();
    while (host.children.length < struggling.length) host.append(lineOf(""));
    struggling.forEach((line, i) => fill(host.children[i], line));
  }

  function draw() {
    for (const { id } of connect.devices()) if (!grown(id)) hidden.delete(`saved ${id}`);
    drawBar();
    drawPage();
  }

  // --- The view ------------------------------------------------------------------

  function build() {
    const dialog = el("dialog", "modal strain-dialog");
    dialog.id = "strainDialog";
    dialog.setAttribute("aria-labelledby", "strainTitle");
    const sheet = el("div", "modal-content strain-sheet");
    const title = given(el("h2", "strain-title"));
    title.id = "strainTitle";
    title.tabIndex = -1;
    const close = press("close-button strain-close", "", () => App.modalDialog.close(dialog));
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg class="close-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    const lead = given(el("p", "strain-lead"));
    const own = el("ul", "strain-list is-own");
    const others = el("ul", "strain-list is-theirs");
    const state = el("p", "strain-state");
    state.setAttribute("role", "status");
    const more = el("section", "strain-section");
    const heading = el("h3", "strain-heading", "Other programs");
    heading.id = "strainOthers";
    more.setAttribute("aria-labelledby", heading.id);
    const note = el("p", "strain-note");
    const allow = press("connect-btn is-quiet is-small strain-allow", "Show other programs", () => read({ allow: true }));
    more.append(heading, others, note, allow);
    const first = el("section", "strain-section");
    const mine = el("h3", "strain-heading", "consens");
    mine.id = "strainOwn";
    mine.dataset.i18nSkip = "";
    first.setAttribute("aria-labelledby", mine.id);
    first.append(mine, own);
    sheet.append(title, close, lead, state, first, more);
    dialog.append(sheet);
    document.body.append(dialog);
    ui = { dialog, sheet, title, lead, state, first, own, more, others, note, allow };
    App.modalDialog.bind(dialog, { onClose: () => { view = null; ui.own.replaceChildren(); ui.others.replaceChildren(); } });
  }

  const KINDS = { browser: "Browser of the AI", ready: "Ready for your next message", program: "The consens app" };
  function nameOf({ kind, title }) {
    if (kind === "chat") return title || t("Temporary chat");
    return kind === "project" ? title || t("Project") : t(KINDS[kind]);
  }
  const ABOUT = { chat: "Chat", project: "Project" };
  // What a process calls itself, where nobody knows it by that name.
  const KNOWN = [
    [/^(launchd_sim|simulator|coresimulator\w*)$/i, "iOS Simulator"], // i18n-ignore: a name
    [/^node$/i, "Node.js"], [/^python[\d.]*$/i, "Python"], [/^java$/i, "Java"],
    [/^(swift-frontend|swift-build|clang|xcodebuild)$/i, "Xcode"], // i18n-ignore: a name
    [/^(com\.apple\.virtualization\S*|qemu-system\S*|vmmem\w*)$/i, "Virtual machine"],
  ];
  function programName(name) {
    const known = KNOWN.find(([pattern]) => pattern.test(name))?.[1];
    return known ? t(known) : name.replace(/\.(exe|app)$/i, "");
  }

  // `most`: the largest of all in the view, so that every bar has the same measure.
  function row(item, stop, most) {
    const node = el("li", "strain-row");
    const name = given(el("span", "strain-name", stop === undefined ? programName(item.name) : nameOf(item)));
    const copy = el("span", "strain-copy");
    copy.append(name);
    if (ABOUT[item.kind]) copy.append(el("span", "strain-about", ABOUT[item.kind]));
    const amount = given(el("span", "strain-size", size(item.bytes)));
    const share = el("span", "limit-bar strain-share");
    share.setAttribute("aria-hidden", "true");
    const fill = el("i");
    fill.style.setProperty("--p", `${Math.max(1, Math.round(100 * item.bytes / most))}%`);
    share.append(fill);
    // Whatever else can be done with one stands beside Stop.
    const acts = el("span", "strain-acts");
    if (stop) {
      const button = press("strain-stop", "Stop", async () => {
        button.disabled = true;
        const here = view;
        try {
          await stop();
          // Its end takes a moment, and until then it would still be in the list.
          await new Promise(resolve => setTimeout(resolve, 900));
        } catch (_) { App.toast?.({ message: t("That didn’t work. Try again.") }); }
        if (view === here) read();
      });
      button.setAttribute("aria-label", t("Stop “{chat}”", { chat: name.textContent }));
      button.dataset.i18nSkip = "";
      button.textContent = t("Stop");
      acts.append(button);
    }
    node.append(copy, acts, amount, share);
    return node;
  }

  function stopOf(item) {
    const { device } = view;
    const chat = item.kind === "chat" ? connect.chatId(device, item.id) : item.kind === "project" ? connect.chatId(device, item.chat) : "";
    if (item.kind === "chat" && item.request) return () => connect.ask(device, "POST", `/agent/chats/${item.id}/requests/${encodeURIComponent(item.request)}/stop`, {});
    if (item.kind === "project" && chat) return () => App.connectProjects.stop(chat, item.id);
    if (["browser", "ready"].includes(item.kind)) return () => connect.ask(device, "POST", "/load/free", { kind: item.kind });
    return null;
  }

  function show() {
    const { data, failed, allowed } = view;
    const { mac, computer } = place(view.device);
    write(ui.title, mac ? t("Memory on your Mac") : t("Memory on {computer}", { computer }));
    ui.state.hidden = Boolean(data);
    ui.state.textContent = data ? "" : failed ? "The computer didn’t answer. Try again in a moment." : "Taking a look…";
    ui.first.hidden = ui.more.hidden = !data;
    const strain = tasks.strain(view.device);
    const others = data?.others || [];
    write(ui.lead, [strain ? shortage(view.device, strain) : "", others.length ? t("Quitting a large program helps the most.") : ""].filter(Boolean).join(" "));
    ui.lead.hidden = !ui.lead.textContent;
    if (!data) return;
    const most = Math.max(1, ...data.items.concat(others).map(({ bytes }) => bytes));
    ui.own.replaceChildren(...data.items.map(item => row(item, stopOf(item), most)));
    ui.first.hidden = !data.items.length;
    ui.others.replaceChildren(...others.map(item => row(item, undefined, most)));
    // What helps the most stands first. The focus is on the title or a Stop, and moving a section that holds neither keeps it.
    if (others.length && ui.first.nextSibling) ui.sheet.append(ui.first);
    else if (!others.length && ui.more.nextSibling) ui.sheet.append(ui.more);
    ui.others.hidden = !others.length;
    ui.note.hidden = Boolean(others.length);
    ui.note.textContent = allowed ? "Nothing large is open." : "Only a device you allowed there can see their names.";
    ui.allow.hidden = allowed;
  }

  async function read({ allow = false } = {}) {
    const here = view, turn = ++here.turn, { device } = here;
    const on = () => view === here && here.turn === turn;
    const access = App.connectAccess;
    try {
      if (allow) await access.ready(device);
      else if (access?.of(device) && access.of(device).key.state !== "allowed") await access.refresh(device);
      if (!on()) return;
      const allowed = access?.of(device)?.key.state === "allowed";
      const ask = others => connect.ask(device, "POST", "/load", others ? { others: true } : {}, { sign: others });
      // An allowance taken back meanwhile still leaves what is consens' own.
      const data = await ask(allowed).catch(error => (allowed ? ask(false) : Promise.reject(error)));
      if (!on()) return;
      Object.assign(here, { data: { items: list(data.items), others: list(data.others) }, allowed: allowed && Array.isArray(data.others), failed: false });
    } catch (_) {
      if (!on()) return;
      here.failed = true;
    }
    show();
  }
  const list = raw => (Array.isArray(raw) ? raw : []).filter(item => item && typeof item === "object" && Number.isFinite(item.bytes)).slice(0, 60)
    .map(item => ({ ...item, name: String(item.name || "").slice(0, 80), title: String(item.title || "").slice(0, 200) }));

  function open(device, opener) {
    if (!ui) build();
    view = { device, turn: 0, data: null, failed: false, allowed: false };
    show();
    App.modalDialog.open(ui.dialog, { opener, focus: () => ui.title });
    read();
  }

  tasks.subscribe(change => { if (!change?.steps && !change?.tick) draw(); });
  connect.subscribe?.(change => {
    if (change?.account) { hidden.clear(); if (ui?.dialog.open) App.modalDialog.close(ui.dialog); }
    draw();
  });
  window.addEventListener("consensio:run-registry-change", draw);
  App.connectStrain = Object.freeze({ draw, open, saved: showSaved });
  draw();
})();
