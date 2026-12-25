// =====================================================================
// plan-project.js
// App.planProject: a project's instructions on the way to a chat on the
// user's own computer (docs/connect.md "Projekte von consens"). consens gives
// them to its own agent; there the page sends them along with each message.
//
// An AI that works in the person's files does what these words say, and they
// come from the server. So before they first go to such a chat the page shows
// them once and asks (ask), again only after they changed. Words written in
// this browser were seen while writing (project-instructions.js). Nothing
// asks once the message is on its way: one that goes out by itself
// (connect-outbox.js) has nobody to answer.
//
// Exports: window.App.planProject
//   ask(projectId, {device, files})    before a message; `files`: its chat
//                                      reaches the person's files
//   words(projectId, {files})          the text for the message, "" for none,
//                                      null when it cannot be told or shown
//   saw(projectId, text)
//   follow(moved)                      brings the words to the chats of planned
//                                      tasks, whose next run no page is there
//                                      for; `moved`: ids of chats just filed,
//                                      where the user can be asked
// Needs: App.connect, App.connectKey, App.connectAccess, App.chatProjects,
// App.projectInstructions, App.confirm, App.toast at runtime.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.planProject.v1";
  let kept = null;

  // {uid, seen, without: {project id: sum of the words}, told: [device id]}
  function memory() {
    const uid = App.connect.user();
    if (kept?.uid === uid) return kept;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (_) { /* no storage */ }
    kept = { uid, seen: {}, without: {}, told: [], ...(saved?.uid === uid ? saved : {}) };
    return kept;
  }
  function keep(change) {
    const own = memory();
    change(own);
    for (const id of new Set([...Object.keys(own.seen), ...Object.keys(own.without)])) {
      if (!App.chatProjects.known(id)) { delete own.seen[id]; delete own.without[id]; }
    }
    try { localStorage.setItem(KEY, JSON.stringify(own)); } catch (_) { /* this page remembers it */ }
  }

  const sum = text => App.connectKey?.sum(text);

  async function saw(id, text) {
    const mark = await sum(text);
    if (mark) keep(own => { own.seen[id] = mark; delete own.without[id]; });
  }

  async function read(id) {
    if (!App.chatProjects.hasInstructions(id)) return "";
    return App.projectInstructions.read(id).catch(() => null);
  }

  // The second click of a double click waits for the same answer: a dialog of
  // its own would close the first as a "Leave out" nobody chose.
  const asking = new Map();
  function ask(id, { device, files }) {
    const key = [id, device, Boolean(files)].join();
    if (!asking.has(key)) asking.set(key, show(id, { device, files }).finally(() => { asking.delete(key); }));
    return asking.get(key);
  }
  async function show(id, { device, files }) {
    const computer = App.connect.devices().find(item => item.id === device);
    if (computer?.online && !computer.guides) {
      if (memory().told.includes(device)) return;
      keep(own => { own.told = [...own.told, device].slice(-20); });
      App.toast?.({ message: App.t("This project’s instructions reach chats on {computer} once consens is up to date there.", { computer: computer.name }) });
      return;
    }
    if (!files) return;
    const text = await read(id);
    const mark = text && await sum(text);
    if (!mark || memory().seen[id] === mark || memory().without[id] === mark) return;
    const yes = await App.confirm({ title: App.t("Send the instructions of “{name}” along?", { name: App.chatProjects.nameOf(id) }), body: text,
      note: App.t("This chat can work on your computer. Its AI follows what is written here."), confirmLabel: "Send along", cancelLabel: "Leave out" });
    keep(own => { own[yes ? "seen" : "without"][id] = mark; delete own[yes ? "without" : "seen"][id]; });
  }

  async function words(id, { files }) {
    const text = await read(id);
    if (!text || !files) return text;
    const mark = await sum(text);
    if (!mark) return null;
    return memory().seen[id] === mark ? text : memory().without[id] === mark ? "" : null;
  }

  // ---- Planned tasks --------------------------------------------------------

  const reachable = () => (App.connect.status() === "ready" ? App.connect.devices().filter(item => item.online && item.plans && item.guides) : []);
  const waiting = new Set();  // chats just filed, by the id they have here
  const reached = new Set();  // computers that have heard since they came on
  let going = null, again = false, unsubscribe = null;

  async function bring(device) {
    const { tasks } = await App.connect.ask(device, "GET", "/planned");
    for (const task of Array.isArray(tasks) ? tasks : []) {
      // An older program does not say which words a chat has.
      if (!task?.chat || typeof task.guide !== "string") continue;
      const chat = `pc_${device}_${task.chat}`;
      const project = App.chatProjects.guiding(chat);
      const files = App.connect.inFiles(chat, { ...task.project, ...(task.keyed === true ? { keyed: true } : {}) });
      // Only an approved browser can change what a task does.
      if (App.connectAccess?.of(device)?.key.state !== "allowed") return;
      if (project && waiting.has(chat)) await ask(project, { device, files });
      const text = project ? await words(project, { files }) : "";
      if (text === null || (text && await sum(text) || "").slice(0, 12) === task.guide) continue;
      await App.connect.ask(device, "PATCH", `/planned/${task.id}`, { project_instructions: text }, { sign: true });
    }
  }

  function follow(moved = []) {
    moved.forEach(id => waiting.add(id));
    unsubscribe ||= App.connect.subscribe(() => {
      const on = reachable().map(item => item.id);
      reached.forEach(id => { if (!on.includes(id)) reached.delete(id); });
      if (on.some(id => !reached.has(id))) follow();
    });
    again = true;
    going ||= (async () => {
      while (again && App.chatProjects.heard()) {
        again = false;
        for (const { id } of reachable()) {
          reached.add(id);
          await App.connectAccess?.refresh?.(id);
          await bring(id).catch(error => console.warn("Project instructions did not reach a planned task:", error));
        }
      }
      waiting.clear();
    })().finally(() => { going = null; });
    return going;
  }

  App.planProject = Object.freeze({ ask, words, saw, follow });
})();
