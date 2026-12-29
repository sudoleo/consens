// App.orderAsks: what a task of the project chat on the page asks the person,
// over the message field of the project chat (docs/connect.md "Koordinierender
// Chat"), so that nobody has to go to the chat of the task for it. It is the
// same question on the same card as there (connect-hold.js): the answer goes to
// that chat by the same way, and one that was given there takes the card away
// here. One at a time, whoever asked first; the project chat's own question
// comes before all of them. The page of the project shows all of them at once
// (project-page.js) and gets them here: `follow` reads one, `draw` puts it on
// the page. Loaded with the pages Tasks and Project.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const met = new Map();           // task -> its question that was answered here, in the order they were seen asking
  let host = null, reader = null, task = null, frame = 0, shown = "";

  const own = () => document.getElementById("agentHold");
  // Above the field stands what the chat on the page asks, on no other page.
  const page = () => (document.body.matches(".is-watch-view, .is-project-view") ? "" : App.agentChat.openChat());

  // A question that was answered here is over before its computer has said so.
  function asking() {
    const chat = page(), given = new Set(chat ? (window.bookmarksData || []).filter(item => item?.task?.by === chat).map(item => item.id) : []);
    const now = App.connectTasks.all().filter(one => one.state === "asking" && one.ask && given.has(one.id));
    for (const id of met.keys()) if (!now.some(one => one.id === id)) met.delete(id);
    for (const one of now.sort((a, b) => a.since - b.since)) if (!met.has(one.id)) met.set(one.id, "");
    return [...met.keys()].map(id => now.find(one => one.id === id)).filter(one => met.get(one.id) !== one.ask);
  }

  function make() {
    host = Object.assign(document.createElement("div"), { id: "orderHold", className: "agent-hold", hidden: true });
    own().after(host);
    return host;
  }

  // Which of the tasks it is, and the way to it.
  function name() {
    const body = host.querySelector(".agent-hold-body");
    if (!body) return;
    let way = body.querySelector(".order-ask-task");
    if (!way) {
      way = Object.assign(document.createElement("button"), { type: "button", className: "order-ask-task", id: "orderAskTask" });
      way.dataset.i18nSkip = "";
      way.translate = false;
      way.addEventListener("click", () => window.openBookmark?.(task.id));
      body.prepend(way);
      const card = host.firstElementChild;
      card.setAttribute("aria-labelledby", `${way.id} ${card.getAttribute("aria-labelledby")}`);
      App.composerKeys?.number(card);
    }
    const words = task.title || App.t("New chat");
    if (way.textContent !== words) way.textContent = words;
  }

  function close() {
    reader?.close();
    reader = task = null;
  }

  // The question a task waits with. `answered(ask)`: here, before its computer has said so.
  function follow({ id, request, since, plan }, { changed, answered }) {
    const { device, chat } = App.connect.chat(id);
    const opened = App.connectReader.open({ helper: { id: chat, request, state: "running", since, code: "", wakes: 0 }, device, changed });
    if (!opened) return null;
    opened.own = { plan };
    const { decided } = opened;
    opened.decided = hold => { answered(hold); decided(hold); };
    opened.load();
    return opened;
  }
  // `focus`: where the keyboard goes on once a choice on the card was pressed.
  const show = (at, from, { plan }, focus = null) => App.connectHold.draw(at, from, { provider: App.connect.PROVIDERS[plan]?.name || "Agent", focus });

  // It goes as the chat's own does, and only then comes the next one.
  function leave() {
    const card = host?.firstElementChild;
    if (!card) return;
    const empty = () => { host._hold = null; host.replaceChildren(); };
    // Another chat is on the page, perhaps that of the task with the same question: nothing of this one stays over it.
    if (shown !== page()) { empty(); host.hidden = true; schedule(); return; }
    if (App.motion?.isLeaving?.(card)) return;
    const gone = () => {
      if (host.firstElementChild !== card) { schedule(); return; }
      const { height } = host.getBoundingClientRect(), { marginTop, marginBottom } = getComputedStyle(host);
      empty();
      // Its room goes little by little: nobody answers on here at once, and at the end of the page the browser would
      // move all of the chat by it in one step.
      const run = App.motion?.reduced?.() ? null : host.animate?.([{ height: `${height}px`, marginTop, marginBottom }, { height: "0px", marginTop: "0px", marginBottom: "0px" }], { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" });
      const over = () => { if (!host.firstElementChild) host.hidden = true; schedule(); };
      if (run) run.finished.then(over, over); else over();
    };
    if (host.contains(document.activeElement) && window.matchMedia("(hover: hover) and (pointer: fine)").matches) document.getElementById("questionInput")?.focus({ preventScroll: true });
    if (App.motion?.leave) App.motion.leave(card, gone); else gone();
  }

  function draw() {
    frame = 0;
    const waiting = asking(), next = waiting.find(one => one.id === task?.id) || waiting[0];
    if (task && (next?.id !== task.id || next.request !== task.request || next.ask !== task.ask)) { close(); if (host?.firstElementChild) { leave(); return; } }
    // The chat asks something itself.
    if (!next || !own() || !own().hidden) { leave(); return; }
    if (!reader) {
      reader = follow(next, { changed: schedule, answered: hold => met.set(next.id, hold) });
      if (reader) task = next;
      return;
    }
    task = next;
    if (!App.connectHold.open(reader)) { leave(); return; }
    shown = page();
    if (host && !host.firstElementChild) for (const run of host.getAnimations?.() || []) run.cancel();
    show(host || make(), reader, task);
    name();
    App.agentChat.fitHold(host);
  }

  function schedule(change) {
    if (!change?.steps) frame ||= requestAnimationFrame(draw);
  }
  App.connectTasks.subscribe(schedule);
  window.addEventListener("consensio:run-registry-change", () => schedule());
  window.addEventListener("consensio:view-changed", () => schedule());
  window.addEventListener("resize", () => { if (host?.hidden === false) App.agentChat.fitHold(host); });
  if (own() && typeof MutationObserver === "function") new MutationObserver(() => schedule()).observe(own(), { attributes: true, attributeFilter: ["hidden"] });
  schedule();
  App.orderAsks = Object.freeze({ task: () => task?.id || "", follow, draw: show });
})();
