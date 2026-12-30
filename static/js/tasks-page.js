// The page Tasks (/app/tasks): everything the user's computers work on, in
// one list (docs/connect.md, "Many tasks at once"): what waits for the
// person, what runs, what is in line, what is done today. The tasks and
// their words come from connect-tasks.js, their rows from task-rows.js;
// watch.js puts the page in the chat's place.
// Loaded when the page is first opened; tasks-button.js has the way in.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const SHOWN_DONE = 20;
  const GROUPS = [["you", "Needs you", App.taskRows.CONTINUE], ["running", "Working"], ["queued", "Waiting"], ["done", "Done"]];
  let list = null;
  let frame = 0;
  let waiting = 0;
  // The rows to write anew where only a step changed, null for the whole page.
  let stepped = null;

  const page = () => document.getElementById("tasksPage");
  const body = () => document.getElementById("tasksPageBody");
  const isOpen = () => Boolean(page() && !page().hidden);
  function say(node, words) {
    if (node.textContent !== words) node.textContent = words;
  }

  function lists() {
    const tasks = App.connectTasks.connected() ? App.connectTasks.all() : [];
    const known = new Set(tasks.map(task => task.id));
    const earlier = App.connectTasks.connected() ? App.taskRows.seen((window.bookmarksData || [])
      .filter(item => App.connect.chat(item?.id) && !known.has(item.id) && !App.connect.isTemporary(item.id))) : [];
    const found = App.taskRows.sorted([...tasks, ...earlier]);
    return { ...found, done: App.connectTasks.connected() ? found.done.slice(0, SHOWN_DONE) : [] };
  }

  // What is left of each plan, of the computer that has it at hand.
  function left() {
    return App.connect.allowed().map(plan => {
      const device = App.connect.devices().find(item => item.online && App.connect.leftOf(item, plan));
      // On a phone the line wraps between two plans, not inside "67 % left".
      return device ? `${App.connect.PROVIDERS[plan].name} ${App.connect.leftOf(device, plan).words}`.replaceAll(" ", "\u00a0") : "";
    }).filter(Boolean).join(" · ");
  }

  function render(steps = null) {
    frame = 0;
    stepped = new Set();
    if (!isOpen() || !body()) return;
    list ||= App.taskRows.list(body(), GROUPS);
    if (steps) { list.step(steps); return; }
    const found = lists();
    const none = !list.draw(found);
    clearTimeout(waiting);
    waiting = App.taskRows.whenFree(found.you, schedule);
    document.getElementById("tasksPageEmpty").hidden = !none;
    if (none) say(document.getElementById("tasksPageEmpty"), App.t(emptyWords()));
    say(document.getElementById("tasksPageLeft"), App.connectTasks.connected() ? left() : "");
    App.connectStrain?.draw();
  }

  function emptyWords() {
    if (App.connectTasks.connected()) {
      const [plan, more] = App.connect.allowed().filter(id => App.connect.devices().some(device => device.providers?.[id] && device.providers[id].state !== "absent"));
      return !plan || more ? App.connect.ofSeveral("Nothing is running. What Claude and ChatGPT do on your computer shows up here.", "Nothing is running. What your plans do on your computer shows up here.") : App.connect.PROVIDERS[plan].idle;
    }
    // Until the account and its computers are known, the page says nothing.
    if (window.__consensioAuthState?.known !== true || ["idle", "loading"].includes(App.connect?.status?.()) && App.connect?.allowed?.().length) return "";
    return "Connect your computer in the settings to give it several tasks at once.";
  }

  // Several changes at once are drawn once, with the next frame.
  function schedule(change = {}) {
    if (change.steps) change.steps.forEach(id => stepped?.add(id));
    else stepped = null;
    if (!frame && isOpen()) frame = requestAnimationFrame(() => render(stepped));
  }
  window.addEventListener("consensio:auth-state", () => schedule());
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.tasksPage = Object.freeze({ render: () => render() });
  render();
})();
