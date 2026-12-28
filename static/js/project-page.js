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
  let tried = "";                  // for what a chat was laid behind the page last, so that one that does not come is asked for once
  let laying = false;
  // {id, chat, lead, before, intent}: what stands behind it because the page put it there; `before` is the chat the
  // person left for the page. Any choice of theirs ends that (run-registry.js intent).
  let laid = null;
  let seed = "";                   // the words in the field when it became this project's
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
      if (task.run || (!at.has(task.device) && AT_WORK.includes(task.state))) App.connectTasks.stop(task.id);
      else if (!at.has(task.device) && task.state === "later") App.planLater?.drop(task.id);
    }
  }

  const AT_WORK = ["running", "queued", "asking"];
  // `later`: it goes on by itself once its plan is free again.
  const goesOn = state => AT_WORK.includes(state) || state === "later";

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

  const registry = () => App.runRegistry;
  const shown = () => registry().visible()?.bookmark?.id || registry().getSelectedConversationIdentity()?.bookmarkId || "";
  const still = () => Boolean(laid) && laid.intent === registry().intent();
  const lead = () => projects.canLead(id)?.id || "";
  const words = () => node("questionInput")?.value || "";
  const writing = () => Boolean(words().trim()) && words() !== seed;

  // Whether the field is that of this project. What was asked for can still load, or not come at all: the field would
  // then be that of the chat that was open before, and so would be the message. Nothing is changed under words that
  // somebody is writing here.
  function ours(main) {
    if (registry().opening() || registry().awaited()) return false;
    if (main && shown() === main.id) return true;
    const fresh = still() && laid.id === id && !laid.chat && !registry().visible() && !shown();
    return fresh && ((!main && laid.lead === lead()) || (document.body.classList.contains("is-project-laid") && writing()));
  }

  // Whether the computers have said what they are, or there is none to ask.
  const answered = () => !App.connect?.allowed?.().length || !["idle", "loading"].includes(App.connect.status());

  // Puts the project chat behind the page, or the new chat that becomes it. Nobody chose it: it changes no setting, any
  // choice comes first, and a temporary chat, which would be over with it, stays.
  function lay(main) {
    if (laying || ours(main) || registry().opening() || registry().awaited() || !answered()) return;
    if (App.temporaryChat?.current?.() || (App.temporaryChat?.armed?.() && words().trim())) return;
    // Its older chats may hold a project chat.
    if (!main && !projects.about(id).folder && !projects.hasChats(id)) return;
    const device = main ? App.connect.chat(main.id)?.device : "";
    const wanted = [id, main?.id || "", main ? App.connect.devices().some(one => one.id === device && one.online) : lead()].join(" ");
    if (tried === wanted) return;
    tried = wanted;
    const before = still() ? laid.before : shown();
    const focused = document.activeElement, field = node("questionInput");
    laying = true;
    try {
      if (main) {
        laid = { id, chat: main.id, lead: "", before, intent: registry().intent() };
        // Undefined: something else came first, so it is asked for again.
        Promise.resolve(window.openBookmark?.(main.id, { quiet: true, unasked: true }))
          .then(there => { if (there === undefined && tried === wanted) tried = ""; }, () => {}).then(() => schedule());
      } else {
        projects.startLead(id, { asks: false });
        laid = { id, chat: "", lead: lead(), before, intent: registry().intent() };
      }
    } finally { laying = false; }
    // A new chat takes the focus: a finger did not ask for the keyboard, and whoever stands elsewhere stays there.
    if (document.activeElement === field && focused !== field && (focused !== document.body || window.matchMedia("(pointer: coarse)").matches)) {
      field.blur();
      if (focused !== document.body) focused?.focus?.({ preventScroll: true });
    }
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
    document.body.classList.toggle("is-project-folder", Boolean(project.folder));
    if (beside !== `${id} ${empty}`) {
      beside = `${id} ${empty}`;
      // The list beside it shows all chats, or the same names would stand there twice. An empty project has its
      // options in its row there.
      projects.look(empty ? id : null);
    }
    lay(found.main);
    field(found.main, empty);
  }

  function field(main, empty) {
    const there = ours(main);
    if (there && !document.body.classList.contains("is-project-laid")) seed = words();
    // It came, so it may be asked for again when something takes it away.
    if (there) tried = "";
    document.body.classList.toggle("is-project-laid", there);
    document.body.classList.toggle("is-project-empty", there && empty);
  }

  // From here into one of its chats: the list looks into the project, whose row leads back.
  const into = () => projects.look(id);
  // The chat behind the page takes its place. False where that is not the project's: no message goes there.
  function show() {
    if (!ours(found?.main)) return false;
    laid = null;
    into();
    App.watch?.leave?.();
    return true;
  }
  function openMain() {
    if (!found?.main || (shown() === found.main.id && show())) return;
    into();
    window.openBookmark?.(found.main.id);
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function leave() {
    asked = tried = beside = "";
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

  node("projectPageChat")?.addEventListener("click", openMain);
  node("projectPageInner")?.addEventListener("click", event => { if (event.target.closest(".tasks-open")) into(); });
  node("projectPageDone")?.addEventListener("click", () => { unfolded = !unfolded; render(); });
  node("projectPageMenu")?.addEventListener("click", event => {
    const { folder } = projects.about(id) || {};
    projects.menu(event.currentTarget, id, { keyboard: event.detail === 0,
      place: [folder ? App.connect.deviceName(folder.device) : "", folder?.place].filter(Boolean).join(" · "),
      stop: found?.open.some(task => goesOn(task.state)) || goesOn(found?.state) ? stopAll : null });
  });
  window.addEventListener("consensio:projects", () => schedule());
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) laid = null; schedule(); });
  window.addEventListener("consensio:view-changed", event => {
    if (event.detail?.page === "project") return;
    tried = beside = "";
    document.body.classList.remove("is-project-laid");
    // The new chat was only for the page.
    if (still() && !laid.chat) projects.disarm();
    // A step back in the browser still asks for the chat before (chat-address.js), and so does the way that closed it.
    if (!window.history.state?.watchPage) setTimeout(() => { if (!isOpen()) laid = null; });
  });
  const VIEWS = ["opening", "opening-failed", "visible", "visible-cleared", "saved-view", "conversation-selected", "cleared"];
  window.addEventListener("consensio:run-registry-change", event => { if (VIEWS.includes(event.detail?.type)) schedule(); });
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.projectPage = Object.freeze({ render: () => render(), show, laying: () => laying,
    // The chat the person left for the page ("" for a new one), while another one stands there only for the page;
    // else null (chat-address.js).
    before: () => (still() ? laid.before : null) });
  render();
})();
