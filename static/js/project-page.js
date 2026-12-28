// The page of one project (/app/project#<id>), a folder on the user's computer
// or one of their own (chat-projects.js): one line for each open chat, what
// waits for the person first, and what is over folded into one line.
//
// Behind it lies the project chat, which hands out tasks (docs/connect.md
// "Koordinierender Chat"), or the new chat that becomes it: the field at the
// foot is that chat's own composer (tasks.css), so its model, its draft and
// its Stop are the ones of the chat. Sending shows the chat (query-send.js).
// Rows from task-rows.js; watch.js puts the page in the chat's place. Loaded
// with the page Tasks.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Of what is over: more than anybody reads at once.
  const SHOWN = 30;
  // As many as a computer takes in one request (connect/api.mjs).
  const MOST_STOPPED = 200;
  const projects = App.chatProjects;
  const node = id => document.getElementById(id);
  const isOpen = () => node("projectPage")?.hidden === false;
  function say(at, words) {
    if (at.textContent !== words) at.textContent = words;
  }

  let id = "";
  let unfolded = false;
  let found = null;
  let list = null;
  let over = null;
  let behind = "";                 // what was laid behind the page last
  let laying = false;
  let frame = 0;
  let asked = "";
  let beside = "";                 // for what the list of all chats was set last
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

  // One word for each: what it needs, not what it does.
  const LIMITS = ["limit_reached", "quota"];
  const WORDS = { asking: "Needs you", failed: "Failed", running: "Working", queued: "Waiting", later: "Waiting" };
  const word = task => App.t(task.state === "failed" && LIMITS.includes(task.code) ? "Limit reached" : WORDS[task.state] || "Waiting");

  function lists() {
    const chats = projects.chatsOf(id).filter(chat => !App.connect.isTemporary(chat.id));
    const main = projects.leadOf(id);
    const tasks = new Map(chats.map(chat => [chat.id, App.connectTasks.get(chat.id)]).filter(([, task]) => task));
    const open = App.taskRows.sorted([...tasks.values()].filter(task => task.id !== main?.id));
    const ended = open.done.map(task => task.id);
    const quiet = chats.filter(chat => chat.id !== main?.id && (!tasks.has(chat.id) || ended.includes(chat.id)));
    return { main, any: chats.length > 0, state: main && tasks.get(main.id)?.state || "",
      open: [...open.you.sort((one, other) => (one.state === "failed") - (other.state === "failed")), ...open.running, ...open.queued],
      over: quiet.map(chat => ({ id: chat.id, state: "rest", title: chat.title || chat.query || "", plan: "", ended: App.chatList.toTime(chat.timestamp) || 0 })) };
  }

  // The chat whose composer stands below the list. It is opened without leaving the page, and never over words that
  // somebody is writing there.
  function lay(main) {
    const wanted = `${id} ${main?.id || ""}`;
    if (behind === wanted || laying) return;
    if (behind.startsWith(`${id} `) && node("questionInput")?.value.trim()) return;
    behind = wanted;
    laying = true;
    try {
      if (main) window.openBookmark?.(main.id, { quiet: true, unasked: true });
      else projects.startLead(id, { asks: false });
    } finally { laying = false; }
    // The new chat takes the focus; a finger did not ask for the keyboard.
    if (window.matchMedia("(pointer: coarse)").matches) node("questionInput")?.blur();
  }

  function render(steps = null) {
    frame = 0;
    stepped = new Set();
    if (!isOpen()) return;
    const now = idOfPath();
    if (now !== id) { id = now; unfolded = false; }
    const project = projects.about(id);
    const missing = !project && known();
    node("projectPageEmpty").hidden = !missing;
    node("projectPageInner").hidden = !project;
    if (missing) say(node("projectPageEmpty"), away() ? App.t("This project appears once {computer} is reachable.", { computer: away().name }) : App.t("This project isn’t here anymore."));
    if (!project) { leave(); return; }
    // An older chat of the project may stand in no page of the list yet.
    if (asked !== id) { asked = id; Promise.resolve(projects.bring(id)).then(() => schedule()); }
    list ||= App.taskRows.list(node("projectPageBody"), [["open", ""]], { state: word });
    over ||= App.taskRows.list(node("projectPageOver"), [["over", ""]], { state: task => App.inbox?.when(task.ended) || "" });
    if (steps) return;
    found = lists();
    say(node("projectPageTitle"), project.name);
    list.draw({ open: found.open });
    const done = node("projectPageDone");
    done.hidden = !found.over.length;
    say(done.firstElementChild, App.t(found.over.length === 1 ? "1 done" : "{count} done", { count: found.over.length }));
    done.setAttribute("aria-expanded", String(unfolded));
    node("projectPageOver").hidden = !unfolded;
    over.draw({ over: unfolded ? found.over.slice(0, SHOWN) : [] });
    const chat = node("projectPageChat");
    chat.hidden = !found.main;
    // It is no row of the list, so what it waits for shows at the way to it.
    chat.toggleAttribute("data-asks", ["asking", "failed"].includes(found.state));
    // Not before its older chats came: they may be all there is.
    const empty = !found.any && !found.main && (Boolean(project.folder) || projects.hasChats(id));
    document.body.classList.toggle("is-project-empty", empty);
    document.body.classList.toggle("is-project-folder", Boolean(project.folder));
    if (beside !== `${id} ${empty}`) {
      beside = `${id} ${empty}`;
      // The list beside it shows all chats, or the same names would stand there twice. An empty project has its
      // options in its row there.
      projects.look(empty ? id : null);
    }
    lay(found.main);
    // Not before: the field would be that of the chat that was open last.
    document.body.classList.add("is-project-laid");
  }

  // From here into one of its chats: the list looks into the project, whose row leads back.
  const into = () => projects.look(id);
  function show() {
    into();
    App.watch?.leave?.();
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function leave() {
    asked = behind = beside = "";
    list?.draw({ open: [] });
    over?.draw({ over: [] });
    document.body.classList.remove("is-project-laid", "is-project-empty", "is-project-folder");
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

  node("projectPageChat")?.addEventListener("click", show);
  node("projectPageInner")?.addEventListener("click", event => { if (event.target.closest(".tasks-open")) into(); });
  node("projectPageDone")?.addEventListener("click", () => { unfolded = !unfolded; render(); });
  node("projectPageMenu")?.addEventListener("click", event => {
    const { folder } = projects.about(id) || {};
    projects.menu(event.currentTarget, id, { keyboard: event.detail === 0,
      place: [folder ? App.connect.deviceName(folder.device) : "", folder?.place].filter(Boolean).join(" · "),
      stop: found?.open.some(task => ["running", "queued", "asking"].includes(task.state)) || ["running", "queued", "asking"].includes(found?.state) ? stopAll : null });
  });
  window.addEventListener("consensio:projects", () => schedule());
  window.addEventListener("consensio:auth-state", () => schedule());
  window.addEventListener("consensio:view-changed", event => { if (event.detail?.page === "project") return;
    behind = beside = "";
    document.body.classList.remove("is-project-laid");
  });
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.projectPage = Object.freeze({ render: () => render(), show, laying: () => laying });
  render();
})();
