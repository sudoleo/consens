// The page of one project (/app/project#<id>), a folder on the user's computer
// or one of their own (chat-projects.js): its chats by how they stand, what
// waits for the person first, and above them its project chat, which hands out
// tasks (docs/connect.md "Koordinierender Chat"). The field there is the way to
// that chat, not a second composer. Rows from task-rows.js; watch.js puts the
// page in the chat's place. Loaded with the page Tasks.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const SHOWN = 8;
  // As many as a computer takes in one request (connect/api.mjs).
  const MOST_STOPPED = 200;
  const projects = App.chatProjects;
  const node = id => document.getElementById(id);
  const isOpen = () => node("projectPage")?.hidden === false;
  function say(at, words) {
    if (at.textContent !== words) at.textContent = words;
  }

  let id = "";
  let all = false;                 // every older chat, not only the newest
  let found = null;
  let list = null;
  let lead = null;
  let frame = 0;
  let waiting = 0;
  let asked = "";
  let stepped = null;

  function idOfPath() {
    try { return decodeURIComponent(window.location.hash.slice(1)); } catch (_) { return ""; }
  }

  // A computer that knows of project chats stops those first, and with them what they have begun, so that nothing new
  // begins while the others end (docs/connect.md "Koordinierender Chat"). It is told all of them: one that is quiet
  // can have a message on its way.
  function stopAll() {
    const ids = projects.chatsOf(id).map(chat => chat.id), at = new Map();
    for (const chat of ids) {
      const own = App.connect.chat(chat);
      if (own && App.connect.devices().find(device => device.id === own.device)?.coordinates) at.set(own.device, [...(at.get(own.device) || []), own.chat]);
    }
    for (const [device, chats] of at) {
      App.connect.request("POST", `/connect/d/${encodeURIComponent(device)}/chats/stop`, { chats: chats.slice(0, MOST_STOPPED) })
        .catch(() => App.showPopup?.("Your computer couldn’t do that. Try again."));
    }
    // An answer that this page follows ends on it at once.
    for (const task of ids.map(App.connectTasks.get).filter(Boolean)) {
      if (task.run || (!at.has(task.device) && ["running", "queued", "asking"].includes(task.state))) App.connectTasks.stop(task.id);
    }
  }

  // Beside the running ones, or beside what is in line while none runs.
  const stop = shown => ({ label: "Stop all", from: 1, for: tasks => (shown() ? tasks : []), run: stopAll });
  const GROUPS = [
    ["you", "Waiting for you", App.taskRows.CONTINUE],
    ["running", "Running", stop(() => true)],
    ["queued", "Up next", stop(() => !found.running.length)],
    ["done", "Done"],
    ["rest", "Earlier", { label: "Show all", from: 1, for: () => found.more, run: () => { all = true; render(); } }],
  ];

  function lists() {
    const chats = projects.chatsOf(id).filter(chat => !App.connect.isTemporary(chat.id));
    const main = projects.leadOf(id);
    const tasks = new Map(chats.map(chat => [chat.id, App.connectTasks.get(chat.id)]).filter(([, task]) => task));
    const quiet = chats.filter(chat => !tasks.has(chat.id));
    const seen = App.taskRows.seen(quiet.filter(chat => App.connect.chat(chat.id)));
    const today = new Set(seen.map(chat => chat.id));
    const rest = quiet.map(chat => ({ id: chat.id, state: "rest", title: chat.title || chat.query || "", plan: App.connect.author(chat.id),
      ended: App.chatList.toTime(chat.timestamp) || 0, gist: App.connectTasks.gist(chat.id) }));
    const others = one => one.id !== main?.id, older = rest.filter(one => others(one) && !today.has(one.id));
    return { main: main && (tasks.get(main.id) || rest.find(one => one.id === main.id)), any: chats.length > 0,
      ...App.taskRows.sorted([...tasks.values(), ...seen].filter(others)),
      rest: all ? older : older.slice(0, SHOWN), more: all ? [] : older.slice(SHOWN) };
  }

  function head(project) {
    say(node("projectPageTitle"), project.name);
    say(node("projectPagePlace"), [project.folder ? App.connect.deviceName(project.folder.device) : "", project.folder?.place].filter(Boolean).join(" · "));
    const art = node("projectPageArt");
    if (art.dataset.of !== project.id) {
      art.dataset.of = project.id;
      art.className = "folder-art";
      art.innerHTML = projects.folderGlyph();
    }
    if (project.folder) App.connectFolders.decorate(art, project.folder.device, project.folder.id);
    node("projectPageGuide").hidden = Boolean(project.folder);
    node("projectPageNew").hidden = false;
  }

  // The project chat, and the way to it. Nothing is offered that no computer can do right now.
  function drawLead(main, name) {
    lead ||= App.taskRows.list(node("projectPageLead"), [["lead", "Project chat"]], { name: "Project chat" });
    lead.draw({ lead: main ? [main] : [] });
    const possible = Boolean(main || projects.canLead(id));
    node("projectPageAsk").hidden = !possible;
    node("projectPageAsk").classList.toggle("is-under", Boolean(main));
    say(node("projectPageAskWords"), main ? App.t("Another task…") : App.t("What should get done in {name}?", { name }));
    node("projectPageHint").hidden = Boolean(main) || !possible;
  }

  function render(steps = null) {
    frame = 0;
    stepped = new Set();
    if (!isOpen()) return;
    const now = idOfPath();
    if (now !== id) { id = now; all = false; }
    const project = projects.about(id);
    const missing = !project && known();
    node("projectPageEmpty").hidden = !missing;
    node("projectPageInner").hidden = !project;
    if (missing) say(node("projectPageEmpty"), away() ? App.t("This project appears once {computer} is reachable.", { computer: away().name }) : App.t("This project isn’t here anymore."));
    if (!project) { leave(); return; }
    // An older chat of the project may stand in no page of the list yet.
    if (asked !== id) { asked = id; projects.look(id); }
    list ||= App.taskRows.list(node("projectPageBody"), GROUPS);
    if (steps) { for (const part of [list, lead]) part?.step(steps); return; }
    found = lists();
    head(project);
    drawLead(found.main, project.name);
    list.draw(found);
    clearTimeout(waiting);
    waiting = App.taskRows.whenFree([...found.you, ...(found.main ? [found.main] : [])], schedule);
    node("projectPageNone").hidden = found.any;
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function leave() {
    asked = "";
    found = { running: [], more: [] };
    clearTimeout(waiting);
    list?.draw(Object.fromEntries(GROUPS.map(([key]) => [key, []])));
    lead?.draw({ lead: [] });
  }

  // The computer a folder lies on, while it cannot say anything of it.
  const away = () => (id.includes("/") && App.connect?.devices?.().find(device => device.id === id.split("/")[0] && !device.online)) || null;

  // Whether what is not there by now is gone or away: the account and its computers have answered.
  const known = () => window.__consensioAuthState?.known === true && (!window.__consensioAuthState.uid
    || (projects.heard() && (!id.includes("/") || !App.connect?.allowed?.().length || (App.connect.status() === "ready" && (Boolean(away()) || App.connectTasks.connected())))));

  function schedule(change = {}) {
    if (change.steps) change.steps.forEach(one => stepped?.add(one));
    else stepped = null;
    if (!frame && isOpen()) frame = requestAnimationFrame(() => render(stepped));
  }

  node("projectPageAsk")?.addEventListener("click", async () => {
    const main = projects.leadOf(id);
    if (!main) { projects.startLead(id); return; }
    await window.openBookmark?.(main.id);
    node("questionInput")?.focus({ preventScroll: true });
  });
  node("projectPageNew")?.addEventListener("click", () => projects.newChat(id));
  node("projectPageGuide")?.addEventListener("click", event => App.projectInstructions?.open(id, { opener: event.currentTarget }));
  window.addEventListener("consensio:projects", () => schedule());
  window.addEventListener("consensio:auth-state", () => schedule());
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.projectPage = Object.freeze({ render: () => render() });
  render();
})();
