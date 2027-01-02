// App.connectPanel: the panel at the right of a chat on the user's computer
// (docs/connect.md, "Die Leiste am Chat"): what waits for them, where the chat
// works, what it changed and made, and who works on it. A row with an arrow leads one
// level down in the panel, the arrow at its top back again. It opens on its
// button and then stays while the user goes from chat to chat; on
// anything narrower than a desktop it covers the chat and closes with it.
// Beside a chat of a project it is the project's own on a desktop: narrower,
// always there and with the project's other chats alone (project-runs.js). What
// belongs to the open chat is one level down there, behind "This chat".
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const wideQuery = window.matchMedia?.("(min-width: 1200px)");
  const pageQuery = window.matchMedia?.("(max-width: 640px)");
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const NS = "http://www.w3.org/2000/svg";
  const GLYPHS = {
    balance: "M12 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9Z",
    computer: "M5.8 5h12.4A1.8 1.8 0 0 1 20 6.8v7.4a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 14.2V6.8A1.8 1.8 0 0 1 5.8 5zM2.5 19h19",
    folder: "M3.5 7.5a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.6.8l.9 1.2h6.8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z",
    out: "M13 5h6v6M19 5l-8 8M10 6H6.5a2 2 0 0 0-2 2v9.5a2 2 0 0 0 2 2H16a2 2 0 0 0 2-2V14",
    branch: "M7 8v8M17 10c0 4-10 2-10 6M9 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM19 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
    changes: "M6 4h8l4 4v12H6zM12 9v5M9.5 11.5h5M9.5 16.5h5",
    project: "M4.8 5h14.4A1.3 1.3 0 0 1 20.5 6.3v11.4a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V6.3A1.3 1.3 0 0 1 4.8 5zM3.5 9h17",
    simulator: "M9 3.5h6a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM10.8 6h2.4",
    browser: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zM3.8 12h16.4M12 3.5c2.4 2.3 3.5 5.1 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.1-3.5-8.5S9.6 5.8 12 3.5z",
    copy: "M9.5 8.5h9A1.5 1.5 0 0 1 20 10v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 8 19v-9a1.5 1.5 0 0 1 1.5-1.5zM16 5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16",
    bin: "M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 11v5M13.5 11v5",
    more: "m9 6 6 6-6 6",
    back: "m15 6-6 6 6 6",
    close: "M6 6l12 12M18 6L6 18",
    options: "M5.5 12h.01M12 12h.01M18.5 12h.01",
  };
  // Beside these the chat has no room for one more, and a side chat has words of its own in its field.
  const TAKEN = ["workspace-view-docked", "side-chat-docked"];
  // These lie over the panel, in its place.
  const OVER = ["side-chat-docked", "file-viewer-docked"];
  const NO_ROOM = [...TAKEN, ...OVER, "answer-reader-docked"];
  const stands = names => names.some(name => document.body.classList.contains(name));
  // Folded once, the files stay so in every chat.
  const FILES_KEY = "consensio.panelFiles.v1";
  const OPEN = { mac: "Open in Finder", windows: "Open in Explorer", linux: "Open folder" };

  const uid = () => window.auth?.currentUser?.uid || "";
  const wide = () => !wideQuery || wideQuery.matches;
  const works = helper => helper.state === "queued" || helper.state === "running";
  const count = number => App.format?.number?.(number) ?? number;
  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  // Names of folders, files and models: never looked up as page text.
  function given(node) {
    node.translate = false;
    node.setAttribute("data-i18n-skip", "");
    return node;
  }
  function say(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  function glyph(name) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "connect-panel-glyph");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", GLYPHS[name]);
    svg.append(path);
    return svg;
  }

  let parts = null;
  let opened = false;
  // Opened by a click on a helper: that one alone, and its way back is out.
  let alone = false;
  // Such a one on its way out: it keeps its words and its width until it is gone.
  let fading = false;
  let covering = "";
  // Beside the chat when the window became too narrow for both: "asked" or, where it had come by itself, "itself".
  let narrowed = "";
  let leaving = 0;
  let returnTo = null;
  // Nobody opened it: beside a project's chat it came, and with the project it goes.
  let itself = false;
  // The chat on the page: { chat, device, running, turns: [{id, question, helpers, changes}], latest }
  let now = null;
  // The level below: { kind, body, leave, from }
  let below = null;
  // chat id -> what its computer said of the folder: { of, here, branch }. `of` is
  // the folder it was asked about: another one, or none any more, is not that.
  const places = new Map();
  // chat id -> the newest question about it; an older answer comes too late.
  const asking = new Map();

  // --- What there is to show ---------------------------------------------------------

  function separate(turn, chat = turn.plan_chat) {
    return Boolean(chat && (turn.agent_settings?.project?.copy || turn.agent_settings?.picked || App.connect.project?.(chat)?.copy));
  }

  function readTurn(turn, chat) {
    const helpers = [];
    for (const step of turn.agent_activity || []) if (["delegate", "ask_several"].includes(step?.name)) helpers.push(...(App.connectHelpers?.read(step.helpers) || []));
    // Its own alone (`other`: somebody else's); `all` keeps the places its computer knows them by.
    const all = turn.changes?.files || [], files = all.filter(file => !file.other);
    const beside = all.length && separate(turn, chat);
    return { reason: turn.agent_settings?.balance?.reason || "", id: String(turn.id || turn.turn_id || ""), question: String(turn.question || ""), helpers: App.connectHelpers?.once(helpers) || [],
      // Keep undo and review context out of the panel’s JSON signature.
      ...(beside ? { source: () => turn } : {}),
      changes: files.length || beside ? { ...turn.changes, files, all } : null };
  }

  // With the ones before them, as far as this page has the chat (chat-pages.js).
  function turnsOf(past) {
    const turns = (past || []).filter(Boolean);
    return App.chatPages?.join(turns) || turns;
  }
  window.addEventListener("consensio:chat-pages", event => {
    if (!now || now.chat !== event.detail.chat || followed?.chat !== now.chat) return;
    now.key = null;
    follow(followed);
  });

  const projectOf = chat => App.connect?.project(chat) || { access: "own", id: "", name: "" };
  const inProject = project => project.access !== "own" && Boolean(project.id);
  const helpersOf = view => view.turns.flatMap(turn => turn.helpers);

  // The tap can reach us before the parent chat's live steps. A stale key
  // never falls back to whichever helper happens to be waiting first.
  let wanted = null;
  function showQuestion() {
    if (!wanted || !now || wanted.chat !== now.chat || !now.running === Boolean(wanted.key)) return;
    if (wanted.uid !== uid() || now.uid !== uid() || Date.now() > wanted.until) { wanted = null; return; }
    if (!wanted.key) {
      const entry = App.connectSeveral.waiting(now.chat).find(one => one.own);
      if (entry) { wanted = null; showMissing(entry, document.getElementById("connectPanelButton")); }
      return;
    }
    const helper = now.latest.helpers.find(one => one.waiting && one.request && one.questionKey === wanted.key);
    if (!helper) return;
    wanted = null;
    // A helper that disappeared from the run no longer updates its row.
    const questionTarget = () => now?.running && now.latest.helpers.find(one => one.id === helper.id);
    App.connectHelpers.open(helper, now.device, document.getElementById("connectPanelButton"), { questionTarget });
  }
  // Without a key it is the changes of that chat, once its computer has named them.
  async function openQuestion(chat, key = "") {
    if (!uid() || !App.connect?.chat?.(chat) || !/^([a-f0-9]{32})?$/.test(key)) return;
    const target = wanted = { chat, key, uid: uid(), until: Date.now() + 30000 };
    if (now?.chat !== chat || document.body.classList.contains("is-watch-view")) {
      const shown = await window.openBookmark?.(chat);
      if (target !== wanted) return;
      if (shown === false) { wanted = null; return; }
    }
    showQuestion();
  }
  for (const event of ["input", "pointerdown", "keydown"]) {
    // An opening chat fills its field and says so itself. Only what the person does counts as turning to something else.
    document.addEventListener(event, ({ isTrusted }) => { if (isTrusted) wanted = null; }, true);
  }

  // `spec`: { chat, key, past() -> the turns before, turn, events, running } of
  // the chat on the page, null for any other one. `key` tells when `past` has
  // to be read again, for that copies the whole conversation.
  let followed = null;
  function follow(spec) {
    followed = spec;
    App.browserPages?.follow(spec);
    App.simulatorPages?.follow(spec);
    const own = spec?.chat ? App.connect?.chat?.(spec.chat) : null;
    if (!own) { show(null); return; }
    const same = now?.chat === spec.chat && now.uid === uid();
    const past = same && now.key === spec.key ? now.past : turnsOf(spec.past()).map(turn => readTurn(turn, spec.chat));
    const latest = readTurn(spec.turn || { agent_activity: spec.events, agent_settings: { balance: spec.balance } }, spec.chat);
    const signature = JSON.stringify([spec.running, latest]);
    if (same && now.past === past && now.signature === signature) return;
    const turns = [...past.filter(turn => !latest.id || turn.id !== latest.id), latest];
    const ended = same && now.running && !spec.running;
    show({ chat: spec.chat, device: own.device, uid: uid(), key: spec.key, past, turns, latest, running: Boolean(spec.running), signature });
    showQuestion();
    if (!same || ended) { askPlace(now); askGit(ended); showFiles(); }
  }

  function show(next) {
    if (!next && !now) return;
    if (now?.chat !== next?.chat) {
      if (parts) {
        parts.details.open = false;
        parts.foldHelpers(true);
        delete parts.earlier.dataset.asked;
      }
      back({ still: true });
      if (opened && !wide()) shut();
    }
    now = next;
    draw();
    greet();
  }

  // ---- The project of the chat -------------------------------------------------------

  const homeOf = chat => App.chatProjects?.homeOf?.(chat) || "";
  // Beside the chat stands the project's own panel, which nobody closes.
  const lane = () => Boolean(now) && wide() && Boolean(homeOf(now.chat));
  // A project's page lays the project chat behind itself: there is no chat to stand beside yet.
  function greet() {
    if (!now || document.body.classList.contains("is-watch-view")) return;
    const home = homeOf(now.chat);
    if (!home) { if (opened && itself && !below) shut(); return; }
    if (opened || !wide() || stands(NO_ROOM)) return;
    open(null, { quiet: true });
    itself = true;
  }
  function drawRuns(home) {
    parts.runs.hidden = parts.options.hidden = !home;
    if (!home) { App.projectRuns?.follow(parts.runs, ""); return; }
    if (App.projectRuns?.follow(parts.runs, home, now.chat)) return;
    // Until its group is there, only the stand-in answers (bundles.json `provides`).
    App.later?.load("tasks", { quiet: true }).then(there => { if (there && opened && now && parts.runs.isConnected) drawRuns(homeOf(now.chat)); });
  }
  function options(from, event) {
    const home = now && homeOf(now.chat);
    if (!home) return;
    App.projectMenu.open(from, home, { keyboard: event.detail === 0, chat: true, title: parts.title,
      stop: App.projectRuns?.busy(home) ? () => App.projectPage.stopAll(home) : null });
  }
  window.addEventListener("consensio:projects", () => { if (now) { if (opened) draw(); greet(); } });
  window.addEventListener("consensio:view-changed", () => greet());

  // The branch can be another one after every answer.
  async function askPlace(view) {
    if (!online(view.device)) return;
    const { chat } = App.connect.chat(view.chat);
    const of = folderOf(view.chat), question = {};
    asking.set(view.chat, question);
    const found = await App.connect.ask(view.device, "GET", `/agent/chats/${chat}/folder`).catch(() => null);
    if (view.uid !== uid() || asking.get(view.chat) !== question) return;
    asking.delete(view.chat);
    // A program from before this route: neither the branch nor a way to open the folder.
    places.set(view.chat, { of, here: found?.here === true, missing: found?.missing === true, clears: found?.clears === true, tree: found?.tree === true, resumes: found?.resumes === true,
      stands: typeof found?.stands === "string" ? found.stands.slice(0, 200) : "", goes: typeof found?.goes === "string" ? found.goes.slice(0, 200) : "",
      // One from before the list names only the last.
      rests: (Array.isArray(found?.rests) ? found.rests : [found?.kept]).filter(name => typeof name === "string" && name).map(name => name.slice(0, 200)).slice(-5), branch: typeof found?.branch === "string" ? found.branch.slice(0, 200) : "" });
    if (now?.chat === view.chat) draw();
  }
  // Only a project of the person's stands anywhere in Git; its rows are connect-git.js. The files an answer names (named-files.js) come with it.
  let gitUnknown = false;
  function askGit(fresh) {
    gitUnknown = Boolean(now) && !App.connect.devices().some(device => device.id === now.device && device.git);
    if (now && !gitUnknown)
      App.later.load("connect-git", { quiet: true }).then(there => { if (there && now) App.connectGit.follow(now, { fresh }); });
  }
  function folderOf(chat) {
    const project = projectOf(chat);
    return inProject(project) ? project.id : "";
  }
  function placeOf(chat) {
    const place = places.get(chat);
    return place?.of === folderOf(chat) ? place : null;
  }

  const online = id => Boolean(App.connect.devices().find(device => device.id === id)?.online);

  // --- The panel ---------------------------------------------------------------------

  function button(className, content, run) {
    const node = element("button", className, content);
    node.type = "button";
    node.addEventListener("click", () => run(node));
    return node;
  }

  function header(title, more = []) {
    const close = button("agent-sidebar-close", [glyph("close")], () => leave());
    close.dataset.close = "";
    close.setAttribute("aria-label", "Close panel");
    const node = element("div", "agent-sidebar-header", [title, element("div", "agent-sidebar-actions", [...more, close])]);
    node.setAttribute("data-sheet-head", "");
    return node;
  }

  function ensure() {
    if (parts) return;
    const title = given(element("h2", "")), under = given(element("h2", ""));
    title.id = "connectPanelTitle";
    title.tabIndex = -1;
    under.id = "connectPanelLevelTitle";
    const turnBack = button("connect-panel-back", [glyph("back")], () => back());
    turnBack.setAttribute("aria-label", "Back");
    const plan = element("div", "plan-slot");
    plan.hidden = true;
    const menu = element("button", "agent-sidebar-close connect-panel-options", [glyph("options")]);
    menu.type = "button";
    menu.hidden = true;
    menu.setAttribute("aria-label", "Project options");
    menu.setAttribute("aria-haspopup", "menu");
    menu.setAttribute("aria-expanded", "false");
    menu.addEventListener("click", event => options(menu, event));
    const runs = element("div", "connect-panel-block connect-panel-runs");
    runs.hidden = true;
    const waits = element("div", "connect-panel-block"), running = element("div", "connect-panel-block"), where = element("div", "connect-panel-block"), work = element("div", "connect-panel-block");
    const said = element("span", "connect-panel-done"), segments = element("div", "agent-sidebar-segments");
    segments.setAttribute("aria-hidden", "true");
    const list = App.connectHelpers.create(), old = App.connectHelpers.create();
    // The buttons of the running ones come from helper-bar.js.
    const tools = element("span", "helpers-slot");
    tools.hidden = true;
    const earlier = element("details", "connect-panel-earlier", [element("summary", "connect-panel-fold", [element("span", ""), element("span", "chevron")]), old]);
    earlier.querySelector(".chevron").setAttribute("aria-hidden", "true");
    const files = element("div", ""), made = element("details", "connect-panel-made", [element("summary", "connect-panel-fold", [element("h3", "", ["Files"]), element("span", "chevron")]), files]);
    made.querySelector(".chevron").setAttribute("aria-hidden", "true");
    made.hidden = true;
    try { made.open = localStorage.getItem(FILES_KEY) === "open"; } catch (_) { made.open = false; }
    made.addEventListener("toggle", () => {
      try { if (made.open) localStorage.setItem(FILES_KEY, "open"); else localStorage.removeItem(FILES_KEY); } catch (_) { /* this page remembers it */ }
    });
    const expand = button("side-fold", [App.t("Helpers"), said, element("span", "chevron")], () => foldHelpers(!team.classList.contains("is-folded")));
    const team = element("section", "connect-panel-block connect-panel-team", [element("div", "connect-panel-count", [element("h3", "", [expand]), tools]), segments, list, earlier]);
    function foldHelpers(closed) {
      team.classList.toggle("is-folded", closed);
      expand.setAttribute("aria-expanded", String(!closed));
    }
    foldHelpers(true);
    const utilities = element("div", ""), git = element("div", ""), notices = element("div", "connect-panel-block");
    const details = element("details", "connect-panel-tools connect-panel-block", [
      element("summary", "connect-panel-fold", [element("h3", "", ["Tools and details"]), element("span", "chevron")]),
      utilities, where, git,
    ]);
    const more = element("div", "connect-panel-block connect-panel-more"), own = element("div", "connect-panel-own", [team, notices, running, details, work, made]);
    more.hidden = true;
    const top = element("div", "connect-panel-level", [header(title, [menu]), element("div", "connect-panel-scroll", [waits, runs, plan, more, own])]);
    const second = header(under);
    second.prepend(turnBack);
    const body = element("div", "connect-panel-scroll");
    const lower = element("div", "connect-panel-level is-below", [second, body]);
    lower.inert = true;
    const panel = element("aside", "agent-sidebar connect-panel", [top, lower]);
    Object.assign(panel, { id: "connectPanel", hidden: true, tabIndex: -1 });
    panel.setAttribute("aria-labelledby", title.id);
    const scrim = element("div", "agent-sidebar-scrim");
    scrim.hidden = true;
    scrim.setAttribute("aria-hidden", "true");
    scrim.addEventListener("click", () => leave());
    parts = { panel, scrim, top, lower, title, under, turnBack, options: menu, runs, more, own, waits, running, where, work, details, utilities, git, notices, foldHelpers, made, files, team, said, segments, list, old, earlier, body };
    panel.addEventListener("keydown", keys);
    swipe();
    // What had the focus can go while it covers the page: Escape still leads out.
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && event.target === document.body && covering === "sheet" && !event.defaultPrevented) keys(event);
    });
    document.body.append(scrim, panel);
    App.popover?.pull?.(panel, {
      backdrop: scrim,
      enabled: () => opened && Boolean(pageQuery?.matches),
      dim: fraction => {
        scrim.toggleAttribute("data-dragging", fraction !== null);
        if (fraction === null) scrim.style.removeProperty("opacity");
        else scrim.style.opacity = String(1 - fraction);
      },
      dismiss: () => {
        shut({ back: true });
        panel.style.removeProperty("translate");
        scrim.removeAttribute("data-dragging");
        scrim.style.removeProperty("opacity");
        return true;
      },
    });
    wideQuery?.addEventListener?.("change", refit);
  }
  // A window that gets narrower is no wish to have the panel over the chat.
  // It steps aside and stands there again once there is room.
  function refit() {
    if (!wide() && covering === "docked") {
      const by = itself ? "itself" : "asked";
      rest();
      narrowed = by;
    } else if (wide() && narrowed && !opened && now) {
      const by = narrowed;
      open(null, { quiet: true });
      itself = by === "itself";
    }
    place();
  }
  // A file or a side chat that opens over a helper takes its place.
  if (typeof MutationObserver === "function") {
    let covered = stands(OVER), away = onPage(), roomy = !stands(NO_ROOM);
    new MutationObserver(() => {
      if (!window.document?.body) return;
      if (away !== onPage()) { away = !away; place(); }
      const before = covered;
      covered = stands(OVER);
      if (covered && !before && opened && alone) shut();
      const free = !stands(NO_ROOM);
      if (free && !roomy) greet();
      roomy = free;
      if (covered !== before) App.helperBar?.settle();
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }
  // For the running helpers (helper-bar.js): "beside" while their section can be
  // seen beside the chat, "free" where a click could bring it there, else "".
  function room() {
    if (!now || !wide() || stands(OVER)) return "";
    return opened && !alone && !below && !lane() ? "beside" : "free";
  }

  function keys(event) {
    if (App.isComposingKey(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (below) back();
      else leave();
      return;
    }
    if (event.key !== "Tab" || wide()) return;
    const level = below ? parts.lower : parts.top;
    const stops = [...level.querySelectorAll('button:not(:disabled), summary, a[href], input, [tabindex]:not([tabindex="-1"])')].filter(node => node.getClientRects().length && !node.closest("details:not([open]) > :not(summary)"));
    if (!stops.length) return;
    const first = stops[0], last = stops.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  // `quiet`: nobody asked for it, so the focus stays where it is.
  function open(from, { quiet = false } = {}) {
    if (!now) return;
    ensure();
    settle();
    if (!quiet) App.answerReader?.close?.({ focus: false });
    opened = true;
    itself = false;
    narrowed = "";
    returnTo = from || null;
    if (projectOf(now.chat).copy) askPlace(now);
    draw();
    askGit();
    showFiles();
    if (!quiet) (below ? parts.turnBack : lane() ? parts.title : parts.top.querySelector("[data-close]")).focus({ preventScroll: true });
  }

  // A running project is opened from the chat or from here (project-view.js).
  // `spec.chat`: whose level it is. Its code may have loaded so long that another chat is open.
  function enter(from, spec) {
    if (!now || (spec.chat && spec.chat !== now.chat)) return null;
    if (!opened) open(from);
    apart(false);
    return down({ ...spec, from });
  }
  function retitle(kind, title) {
    if (below?.kind === kind) say(parts.under, title);
  }

  // Over the chat the panel makes room for a moment and keeps its level as it is.
  function rest() {
    if (!opened || wide()) return;
    opened = false;
    draw();
  }
  function wake(from) {
    if (!below || !now) return false;
    if (!opened) open(from);
    return true;
  }

  // The browser's own step back, while the panel covers the chat (chat-address.js).
  function stepBack() {
    if (!opened || !now || wide()) return false;
    if (below) back();
    else shut({ back: true });
    return true;
  }

  // The project's own stays where it is: out of a level of it leads the way back.
  function leave() {
    if (lane() && !alone) back(); else shut({ back: true });
  }

  function shut({ back: focus = false } = {}) {
    if (!opened) return;
    opened = itself = false;
    fading = alone;
    if (!alone) back({ still: true });
    draw();
    // The row can be out of sight by now, with the helpers' bar that went (helper-bar.js).
    if (focus) (returnTo?.checkVisibility?.() ?? returnTo?.isConnected ? returnTo : document.getElementById("connectPanelButton"))?.focus({ preventScroll: true });
  }

  function onPage() { return document.body.classList.contains("is-watch-view"); }

  // As the activity panel comes and goes (agent-delegation.js setPanelVisible).
  function place() {
    if (!parts) return;
    const { panel, scrim } = parts;
    // It belongs to the chat: a page such as Tasks has the whole width, and back in the chat it stands there again.
    const visible = opened && Boolean(now) && !onPage(), sheet = visible && !wide();
    App.sideLane?.("connect", visible, sheet);
    panel.classList.toggle("is-lane", visible && lane() && !alone);
    slim();
    panel.setAttribute("role", sheet ? "dialog" : "complementary");
    panel.toggleAttribute("aria-modal", sheet);
    if (sheet) panel.setAttribute("aria-modal", "true");
    const state = visible ? (sheet ? "sheet" : "docked") : "";
    if (state === covering) return;
    covering = state;
    clearTimeout(leaving);
    if (visible) {
      for (const node of [panel, scrim]) node.classList.remove("is-leaving");
      panel.hidden = false;
      scrim.hidden = !sheet;
      return;
    }
    const gone = () => {
      for (const node of [panel, scrim]) { node.classList.remove("is-leaving"); node.hidden = true; }
      settle();
    };
    if (reduced?.matches) { gone(); return; }
    for (const node of [panel, scrim]) node.classList.add("is-leaving");
    leaving = setTimeout(gone, (pageQuery?.matches ? App.motion?.ms?.("sheet-out") ?? 200 : 200) + 40);
  }

  // The project's chats need less room than what a level of theirs shows.
  function slim() {
    const on = opened && lane() && !below && !alone && !onPage(), { classList } = document.body;
    if (classList.contains("is-project-lane") === on) return;
    if (opened) App.chatScroll?.holdLine?.();
    classList.toggle("is-project-lane", on);
  }

  // --- One level down ----------------------------------------------------------------

  // Resolves to where the content of the level goes, or null while the panel is closed.
  // `head`: what stands in the place of its title, such as the tabs of the browser.
  function down({ kind, title, leave = () => {}, from = null, head = null }) {
    if (!opened || !now) return null;
    ensure();
    if (below) finish();
    below = { kind, leave, head, from: from?.isConnected && parts.top.contains(from) ? from : null };
    if (head) parts.under.after(head);
    parts.under.classList.toggle("is-spoken", Boolean(head));
    parts.lower.classList.toggle("has-tabs", Boolean(head));
    parts.body.replaceChildren();
    parts.body.dataset.kind = parts.panel.dataset.level = kind;
    parts.body.scrollTop = 0;
    say(parts.under, title);
    turn(true);
    App.browserPages?.button(now.chat, kind);
    App.simulatorPages?.button(now.chat, kind);
    if (!alone) parts.turnBack.focus({ preventScroll: true });
    App.helperBar?.settle();
    return parts.body;
  }

  function turn(deeper) {
    parts.panel.classList.toggle("is-deeper", deeper);
    parts.top.inert = deeper;
    parts.lower.inert = !deeper;
    parts.panel.setAttribute("aria-labelledby", (deeper ? parts.under : parts.title).id);
    slim();
  }

  function finish() {
    const { leave, head } = below;
    below = null;
    head?.remove();
    delete parts.panel.dataset.level;
    App.browserPages?.button(now?.chat || "", "");
    App.simulatorPages?.button(now?.chat || "", "");
    leave();
    App.helperBar?.settle();
  }

  // `still`: nobody asked to go back, the chat went or the panel closes.
  function back({ still = false } = {}) {
    if (!below) return;
    if (alone && opened) { shut({ back: !still }); return; }
    const { from } = below;
    const held = parts.lower.contains(document.activeElement);
    finish();
    turn(false);
    if (!still && held) (from?.isConnected ? from : parts.more.querySelector("button") || parts.top.querySelector("[data-close]")).focus({ preventScroll: true });
  }

  // What the panel says of a chat outside a project, beside one of a project.
  function showOwn(from) {
    const body = down({ kind: "chat", title: App.t("This chat"), from, leave: () => { parts.more.after(parts.own); parts.own.hidden = lane(); } });
    if (!body) return;
    body.append(parts.own);
    parts.own.hidden = false;
  }

  // A helper opened anywhere in the chat is read here, beside it. Its own window
  // (helper-window.js) is for where there is no room, or another view has it.
  function take(chat, title, { leave, from, opens = true }) {
    if (!now || App.connect.chat(now.chat)?.device !== App.connect.chat(chat)?.device) return null;
    if (!helpersOf(now).some(helper => App.connect.chatId(now.device, helper.id) === chat)) return null;
    if (opened && stands(OVER)) {
      if (below?.kind === "helper") back({ still: true });
      return null;
    }
    if (!opened) {
      if (!opens || !wide() || stands(TAKEN)) return null;
      open(from);
      apart(true);
      draw();
    }
    if (alone) returnTo = from || returnTo;
    return down({ kind: "helper", title, leave, from });
  }

  function apart(on) {
    // It is wider alone: the chat beside it glides to another width.
    if (opened && on !== alone) App.chatScroll?.holdLine?.();
    alone = on;
    fading = false;
    document.body.classList.toggle("is-helper-beside", on);
    if (parts) parts.turnBack.hidden = on;
    App.planBar?.settle();
    App.helperBar?.settle();
  }
  function settle() {
    if (!fading) return;
    apart(false);
    back({ still: true });
  }

  async function showChanges(from) {
    const body = down({ kind: "changes", title: App.t("Changes"), from });
    if (!body) return;
    // The same element can already belong to another chat or panel level.
    const level = below;
    const loaded = !App.later || await App.later.load("project-files");
    if (level !== below) return;
    if (!loaded) { back(); return; }
    level.draw = () => App.projectChanges.drawTurns(body, now);
    level.draw();
  }

  // The files of the answer they took that are not in their project yet.
  function showMissing(entry, from) {
    const body = enter(from, { chat: entry.list.chat, kind: "missing", title: entry.own ? App.t(entry.branch !== undefined ? "Changes" : "Working copy") : App.t("Not in your project yet") });
    if (!body) return;
    const host = element("div", "");
    body.append(host);
    // The folder may refresh before the files arrive. Only a loaded, cleared list is gone.
    below.draw = () => { if (host._copy?.found && !host._changes) back(); };
    const ask = send => (...args) => {
      if (wide()) back();
      else shut({ back: true });
      send(...args);
    };
    App.connectSeveral.follows(host, { ...entry.list, apart: true, bring: ask(entry.list.bring),
      order: entry.list.order && ask(entry.list.order) }).catch(() => { if (host.isConnected) host.append(element("p", "agent-changes-why", [App.t("This change can’t be shown right now.")])); });
  }

  // --- The first level ---------------------------------------------------------------

  // `rows`: [{key, glyph or mark, words, own?, quiet?, tail?, run?, arrow?}]. A
  // row that stays keeps its element, and with it the focus and the hover.
  function rows(host, wanted) {
    const known = host._rows ||= new Map();
    const nodes = wanted.map(row => {
      const kind = row.run ? "BUTTON" : "DIV";
      let made = known.get(row.key);
      if (made?.node.tagName !== kind) {
        const text = element("span", row.key === "balance" ? "" : "connect-panel-words"), tail = element("span", "connect-panel-tail");
        const content = [row.mark || glyph(row.glyph), text, tail, ...(row.arrow ? [glyph("more")] : [])];
        made = { text, tail, run: null, node: row.run ? button("connect-panel-row", content, node => made.run(node)) : element("div", "connect-panel-row is-still", content) };
        known.set(row.key, made);
      }
      made.run = row.run;
      if (row.own) given(made.text);
      say(made.text, row.words);
      made.text.title = row.own ? row.words : "";
      const tail = JSON.stringify(row.tail || "");
      if (made.said !== tail) {
        made.said = tail;
        made.tail.replaceChildren(...[row.tail || []].flat().map(item => (typeof item === "string" ? item : given(element("span", item.kind, [item.words])))));
      }
      return made.node;
    });
    for (const [key, made] of known) if (!nodes.includes(made.node)) known.delete(key);
    if (nodes.length !== host.children.length || nodes.some((node, index) => host.children[index] !== node)) host.replaceChildren(...nodes);
    host.hidden = !nodes.length;
  }

  function waiting(view) {
    const found = [];
    for (const helper of view.latest.helpers) {
      if (helper.waiting) found.push({ key: `ask:${helper.id}`, mark: element("span", "helper-mark", App.connectHelpers.mark(helper.plan, helper.family)),
        words: App.t("{helper} has a question", { helper: helper.title || helper.label }), own: true, arrow: true, run: node => App.connectHelpers.open(helper, view.device, node) });
    }
    return found.concat(lacking(view, false), App.connectGit?.rows(view)?.waits || []);
  }
  // An answer that was taken waits for the person. A chat keeps its own copy for as long as they like.
  function lacking(view, own) {
    return view.running ? [] : (App.connectSeveral?.waiting?.(view.chat) || []).filter(entry => entry.own === own).map(entry => ({
      key: `missing:${entry.answer}`, glyph: "changes", arrow: true, run: node => showMissing(entry, node),
      words: entry.error || (entry.branch !== undefined ? App.t("Review changes") : !entry.files ? App.t("Working copy") : entry.files === 1 ? App.t("1 file not in your project yet") : App.t("{count} files not in your project yet", { count: entry.files })) }));
  }

  function projectsOf(view) {
    if (!App.connectProjects?.able(view.chat)) return [];
    return App.connectProjects.of(view.chat).map(project => ({ key: project.id, ended: project.state === "ended", glyph: "project", words: project.title, own: true, arrow: true,
      tail: project.state === "up" ? "" : App.connectProjects.words(view.chat, project), run: node => App.projectView.open(view.chat, project.id, node) }));
  }

  function browserOf(view) {
    if (!App.browserPages?.able(view.chat)) return [];
    return [{ key: "browser", glyph: "browser", words: App.t("Browser"), arrow: true, run: node => App.browserView.open(view.chat, { from: node }) }];
  }

  function simulatorOf(view) {
    if (!App.simulatorPages?.able(view.chat)) return [];
    return [{ key: "simulator", glyph: "simulator", words: App.t("Simulator"), arrow: true, run: node => App.simulatorView.open(view.chat, { from: node }) }];
  }

  function whereabouts(view, project) {
    const device = App.connect.devices().find(item => item.id === view.device);
    const lane = App.connectAccess?.of(view.device);
    const folder = inProject(project) && lane?.folders.find(item => item.id === project.id);
    const list = [{ key: "computer", glyph: "computer", own: true, words: App.connect.deviceName(view.device), tail: device?.online ? "" : App.t("Not reachable") }];
    if (view.latest.reason) list.push({ key: "balance", glyph: "balance", own: true, words: view.latest.reason });
    // The page only knows the folder and the one it lies in, never the whole path.
    if (inProject(project)) list.push({ key: "folder", glyph: "folder", own: true, words: [folder?.place, project.name].filter(Boolean).join("/") });
    else list.push({ key: "folder", glyph: "folder", words: App.t(project.access === "all" ? "Whole computer" : "A folder of its own for this chat") });
    const missing = project.copy && placeOf(view.chat)?.missing;
    if (missing) list.push({ key: "copy", glyph: "copy", words: App.t("The working copy is missing") });
    else if (placeOf(view.chat)?.resumes) list.push({ key: "copy", glyph: "copy", words: placeOf(view.chat).goes ? App.t("The worktree was cleared away. Your next message goes on with the branch {branch}.", { branch: placeOf(view.chat).goes }) : App.t("The worktree was cleared away. Your next message gets a new one.") });
    else if (App.connectAccess?.apart(view.device, view.chat)) list.push({ key: "copy", glyph: "copy", words: App.t(placeOf(view.chat)?.tree
      ? placeOf(view.chat).clears ? "Works in a Git worktree. After some days without a message its folder is cleared away, its commits stay." : "Works in a Git worktree of its own"
      : placeOf(view.chat)?.clears ? "Works in a copy that goes by itself once your project has everything" : "Works in a copy of its own") });
    if (!project.copy && placeOf(view.chat)?.stands && placeOf(view.chat).stands !== placeOf(view.chat).goes) list.push({ key: "stands", glyph: "copy", words: App.t("Commits of the worktree are on the branch {branch}.", { branch: placeOf(view.chat).stands }) });
    for (const kept of placeOf(view.chat)?.rests || []) list.push({ key: `kept:${kept}`, glyph: "folder", words: App.t("The copy was cleared away. What only it had is in {folder}.", { folder: `consens/${kept}` }) });
    if (App.connect.sits(device) && lane?.key.state === "allowed" && placeOf(view.chat)?.here) list.push({ key: "open", glyph: "out", words: App.t(OPEN[App.connect.systemOf(device.platform)]), run: () => openFolder(view) });
    const dropping = App.connectCopy?.discarding?.(view.chat);
    if (dropping) list.push({ key: "dropping", glyph: "copy", words: dropping });
    else if (project.copy && device?.online && !view.running) list.push(missing
      ? { key: "replace", glyph: "copy", words: App.t("Create a new copy"), run: () => App.connectCopy.replace(view.chat) }
      : { key: "drop", glyph: "bin", words: App.t(placeOf(view.chat)?.tree ? "Discard the worktree" : "Discard the copy"), run: () => App.connectCopy.drop(view.chat) });
    return list;
  }

  async function openFolder(view) {
    try {
      await App.connect.ask(view.device, "POST", `/agent/chats/${App.connect.chat(view.chat).chat}/folder/open`, {}, { sign: true });
    } catch (error) {
      App.showPopup?.(App.connectAccess?.unproven(view.device, error?.code) || "Your computer couldn’t do that. Try again.");
    }
  }

  function workOf(view) {
    const list = App.connectGit?.rows(view)?.work || [];
    const { branch } = placeOf(view.chat) || {};
    if (branch && !list.length) list.push({ key: "branch", glyph: "branch", own: true, words: branch });
    const changes = view.turns.map(turn => turn.changes).filter(Boolean);
    if (changes.length) {
      // Of an answer with more files than its list has, nobody here knows the sum,
      // nor of a chat whose beginning is still with its computer.
      const unknown = Boolean(App.chatPages?.turns(view.chat)[0]?.earlier) || changes.some(({ more }) => more);
      const [added, removed] = ["added", "removed"].map(way => unknown ? 0 : changes.reduce((sum, { files }) => files.reduce((all, file) => all + file[way], sum), 0));
      list.push({ key: "changes", glyph: "changes", words: view.turns.some(turn => turn.source) ? App.t("Files by answer") : App.t("Changes"), arrow: true, run: showChanges,
        tail: [...(added ? [{ kind: "is-added", words: `+${count(added)}` }] : []), ...(removed ? [{ kind: "is-removed", words: `\u2212${count(removed)}` }] : [])] });
    }
    return list.concat(lacking(view, true));
  }

  // What it made in this chat, newest answer or not: nobody has to scroll back to the answer a file came with.
  async function showFiles() {
    if (!opened || !now) return;
    const view = now, host = element("div", "");
    const old = parts.files;
    if (old.dataset.chat !== view.chat) parts.made.hidden = true;
    host.dataset.chat = view.chat;
    parts.files = host;
    old.replaceWith(host);
    await App.agentWorkspace?.besideFiles?.(host, view.chat).catch(() => {});
    if (parts.files === host) parts.made.hidden = !host.childElementCount;
  }

  // The finished ones the user put away: among the earlier ones, after the run too.
  let folded = null;
  const order = helper => `${helper.id} ${helper.request || ""}`;
  function foldTeam(view) {
    const place = App.helperBar?.where?.(view.key) || "";
    if (place) folded = place === "hidden" ? new Set(view.latest.helpers.map(order)) : null;
    return place;
  }
  function helpersMoved() {
    if (!now) return;
    if (opened && parts) drawTeam(now);
    else foldTeam(now);
  }
  function drawTeam(view) {
    const all = view.latest.helpers, place = foldTeam(view);
    const away = Boolean(folded) && all.length > 0 && all.every(helper => !works(helper) && folded.has(order(helper)));
    // Over the field beside this panel they need no second list; over the chat it hides the field.
    const current = place && App.helperBar?.current?.(view.key);
    const prior = current ? all.filter(helper => !works(helper) && !current.some(one => one.id === helper.id)) : [];
    const helpers = away || (place === "field" && wide()) ? [] : all.filter(helper => !prior.includes(helper));
    const before = App.connectHelpers.once(view.turns.filter(turn => turn !== view.latest).reverse().flatMap(turn => turn.helpers))
      .filter(({ id }) => !all.some(helper => helper.id === id));
    before.unshift(...(away ? all : prior));
    parts.team.hidden = !helpers.length && !before.length;
    const done = helpers.filter(helper => helper.state === "done").length;
    say(parts.said, helpers.length ? App.t("{done} of {total} done", { done, total: helpers.length }) : "");
    const states = helpers.map(helper => (works(helper) ? "busy" : helper.state === "done" ? "done" : "out"));
    while (parts.segments.children.length > states.length) parts.segments.lastChild.remove();
    states.forEach((state, index) => {
      const item = parts.segments.children[index] || parts.segments.appendChild(document.createElement("i"));
      if (item.dataset.state !== state) item.dataset.state = state;
    });
    parts.segments.hidden = !helpers.length;
    App.connectHelpers.update(parts.list, helpers, view.device);
    App.connectHelpers.update(parts.old, before, view.device);
    parts.earlier.hidden = !before.length;
    say(parts.earlier.querySelector("summary > span"), App.t("Earlier"));
    // With nobody at work now the ones before are all there is.
    if (!parts.earlier.dataset.asked) parts.earlier.open = !all.length;
  }

  function draw() {
    const opener = document.getElementById("connectPanelButton");
    const offered = Boolean(now);
    if (opener) {
      opener.hidden = !offered;
      opener.setAttribute("aria-expanded", String(opened && offered && !alone));
      const asks = offered && waiting(now).length > 0;
      if (opener.classList.contains("is-asking") !== asks) opener.classList.toggle("is-asking", asks);
      const label = asks ? "Chat details. Something is waiting for you." : "Chat details";
      if (opener.dataset.label !== label) { opener.dataset.label = label; opener.setAttribute("aria-label", App.t(label)); opener.title = App.t("Chat details"); }
    }
    App.browserPages?.button(now?.chat || "", opened && offered ? below?.kind || "" : "");
    App.simulatorPages?.button(now?.chat || "", opened && offered ? below?.kind || "" : "");
    if (opened && offered) {
      ensure();
      const project = projectOf(now.chat), home = homeOf(now.chat);
      say(parts.title, App.chatProjects?.about?.(home)?.name || (inProject(project) ? project.name : App.t("This chat")));
      drawRuns(home);
      rows(parts.more, lane() ? [{ key: "chat", glyph: "options", words: App.t("This chat"), arrow: true, run: showOwn }] : []);
      if (below?.kind !== "chat") parts.own.hidden = lane();
      rows(parts.waits, waiting(now));
      const previews = projectsOf(now), location = whereabouts(now, project), work = workOf(now);
      const notice = row => row.key === "balance" || (row.key === "computer" && row.tail) ||
        (placeOf(now.chat)?.missing && (row.key === "copy" || row.key === "replace"));
      const changes = row => row.key === "changes" || row.key.startsWith("missing:");
      rows(parts.notices, location.filter(notice));
      rows(parts.running, previews.filter(row => !row.ended));
      rows(parts.utilities, [...browserOf(now), ...simulatorOf(now), ...previews.filter(row => row.ended)]);
      rows(parts.where, location.filter(row => !notice(row)));
      rows(parts.git, work.filter(row => !changes(row)));
      rows(parts.work, work.filter(changes));
      drawTeam(now);
      below?.draw?.();
    }
    place();
  }

  // --- Wiring ------------------------------------------------------------------------

  document.addEventListener("click", event => {
    const opener = event.target.closest?.("#connectPanelButton");
    // Beside a helper that stands there alone it leads to the rest of the chat's.
    if (opener && opened && alone) openHere();
    else if (opener) { if (opened && lane()) { if (!below) showOwn(opener); } else if (opened) leave(); else open(opener); }
    const browser = event.target.closest?.("#browserButton");
    if (browser && now) { if (opened && below?.kind === "browser") leave(); else App.browserView.open(now.chat, { from: browser }); }
    const phone = event.target.closest?.("#simulatorButton");
    if (phone && now) { if (opened && below?.kind === "simulator") leave(); else App.simulatorView.open(now.chat, { from: phone }); }
    if (event.target.closest?.(".connect-panel-earlier > summary")) parts.earlier.dataset.asked = "true";
  });
  document.addEventListener("consensio:reader-opening", () => shut());
  window.addEventListener("consensio:auth-state", event => {
    if (wanted && wanted.uid !== event.detail?.uid) wanted = null;
    if (now && now.uid !== (event.detail?.uid || "")) { places.clear(); asking.clear(); shut(); show(null); }
  });
  App.connect?.subscribe?.(() => setTimeout(() => {
    if (!window.document || !now) return;
    if (!placeOf(now.chat) && !asking.has(now.chat)) askPlace(now);
    if (gitUnknown) askGit();
    draw();
  }));

  App.connectProjects?.subscribe(chat => { if (now?.chat === chat) draw(); });

  // As the phone's other pages: a finger from the left edge takes the level away.
  const EDGE = 24;
  function swipe() {
    const { lower } = parts;
    let drag = null;
    lower.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch" || !event.isPrimary || !below || !pageQuery?.matches || event.clientX > EDGE) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, by: 0 };
    });
    lower.addEventListener("pointermove", event => {
      if (event.pointerId !== drag?.id) return;
      const by = event.clientX - drag.x;
      if (!drag.on && (Math.abs(event.clientY - drag.y) > Math.abs(by) || by < 0)) { drag = null; return; }
      if (!drag.on && by < 6) return;
      if (!drag.on) { drag.on = true; try { lower.setPointerCapture(drag.id); } catch (_) { /* a made-up event */ } lower.style.transition = "none"; }
      drag.by = Math.max(0, by);
      lower.style.translate = `${drag.by}px 0`;
    });
    const over = event => {
      if (event.pointerId !== drag?.id) return;
      const { on, by, at } = drag;
      drag = null;
      if (!on) return;
      lower.style.removeProperty("transition");
      void lower.offsetWidth;
      lower.style.removeProperty("translate");
      if (event.type === "pointerup" && (by > lower.clientWidth / 3 || by / Math.max(1, event.timeStamp - at) > 0.5)) back();
    };
    for (const name of ["pointerup", "pointercancel"]) lower.addEventListener(name, over);
  }

  // From outside: to the panel itself, away from a helper that stands there alone.
  function openHere() {
    if (!opened) { open(document.getElementById("connectPanelButton")); return; }
    apart(false);
    back();
    draw();
  }

  App.connectPanel = Object.freeze({ separate, follow, openQuestion, openChanges: chat => openQuestion(chat), showMissing, open: openHere, take, back, shut, enter, room, helpersMoved, retitle, rest, wake, stepBack, refresh: () => { if (now) { draw(); showQuestion(); } }, checkCopy: chat => { if (now?.chat === chat) askPlace(now); }, chat: () => now?.chat || "", isOpen: () => opened && Boolean(now),
    isAlone: () => alone, level: () => (opened && below?.kind) || "" });
})();
