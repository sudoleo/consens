// App.orderAsks: what a task of the project chat on the page asks the person,
// where they already read (docs/connect.md "Koordinierender Chat"), so that
// nobody has to go to the chat of the task for it. It is the same question on
// the same card as there (connect-hold.js): the answer goes to that chat by the
// same way, and one that was given there takes the card away here.
//
// It stands in the row of the task (order-tasks.js), and what was answered stays
// there as a line. While no row that asks is in sight it stands over the message
// field: one at a time, whoever asked first, and the project chat's own question
// before all of them. A question takes its answer in one place only. In the
// other it is `inert`, so that the row keeps its height whichever place has it.
//
// The page of the project shows all questions at once (project-page.js) and gets
// them here: `follow` reads one, `draw` puts it on the page. Loaded with the
// pages Tasks and Project.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const met = new Map();           // task -> its question that was answered here, in the order they were seen asking
  let host = null, task = null, frame = 0, shown = "";
  const slots = new Set();         // what a row of an order holds: { row, box, now, said, task }
  const readers = new Map();       // task -> { reader, one }: its question as it is read, for every place it stands in
  const words = new Map();         // task -> what was answered here, for as long as its computer has not written it down
  const unfolded = new WeakSet();  // rows whose answers are
  const heard = new Set();         // questions that were read out
  // So much of a question in sight can be read and answered where it stands.
  const SEEN = 96;
  // Scrolled past, a row does not make the card over the field flash.
  const REST_MS = 200;
  let scrolled = -Infinity, rests = 0, serial = 0;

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


  // The question a task waits with. `answered(ask)`: here, before its computer has said so.
  function follow({ id, request, since, plan }, { changed, answered }) {
    const { device, chat } = App.connect.chat(id);
    const opened = App.connectReader.open({ helper: { id: chat, request, state: "running", since, code: "", wakes: 0 }, device, changed });
    if (!opened) return null;
    opened.own = { plan };
    const { decided } = opened;
    opened.decided = (hold, more) => { answered(hold, opened.hold, more); decided(hold); };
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

  // --- In the row of the task ------------------------------------------------------------

  const node = (tag, className, parts = []) => {
    const made = Object.assign(document.createElement(tag), { className });
    made.append(...parts);
    return made;
  };
  const CHEVRON = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 2.5L9.5 7 5 11.5"/></svg>';

  // Where the question of this row stands, below its name and above its pictures.
  function row(one, line, quiet = false) {
    let slot = line._ask;
    if (!slot) {
      slot = line._ask = { row: line, box: node("div", "order-ask"), now: node("div", "agent-hold order-ask-now"), said: null, task: one };
      Object.assign(slot.now, { hidden: true, inert: true });
      slot.box.hidden = true;
      slot.box.append(slot.now);
      line.insertBefore(slot.box, line.querySelector(":scope > .task-pictures"));
      const name = line.querySelector(".tasks-name");
      name.id ||= `order-task-${++serial}`;
      slot.name = name.id;
    }
    slot.task = one;
    slots.add(slot);
    paint(slot, quiet);
    schedule();
  }

  // What the person answered this task, the oldest first.
  function given({ id, decided = [] }) {
    const own = words.get(id) || [], known = own.findLastIndex(one => decided.some(other => other.id === one.id));
    return [...decided, ...own.slice(known + 1)];
  }

  function toldLine(slot) {
    const details = node("div", "order-said-all"), words = node("span", "order-said-words"), button = node("button", "order-said-open", [words]);
    button.type = "button";
    button.insertAdjacentHTML("beforeend", CHEVRON);
    details.id = `order-said-${++serial}`;
    button.setAttribute("aria-controls", details.id);
    for (const one of [words, details]) one.dataset.i18nSkip = "";
    button.addEventListener("click", () => change(slot, () => {
      if (unfolded.has(slot.row)) unfolded.delete(slot.row); else unfolded.add(slot.row);
      fold(slot);
    }));
    slot.said = { box: node("div", "order-said", [button, details]), button, words, details, key: "" };
    slot.box.prepend(slot.said.box);
  }
  function fold({ row: line, said }) {
    said.details.hidden = !unfolded.has(line);
    said.button.setAttribute("aria-expanded", String(unfolded.has(line)));
  }
  function tell(slot, answers) {
    if (!answers.length) { slot.said?.box.remove(); slot.said = null; return; }
    if (!slot.said) toldLine(slot);
    slot.said.key = keyOf(answers);
    slot.said.words.textContent = App.t("You: {answer}", { answer: answers.at(-1).answer });
    slot.said.details.replaceChildren(...answers.map(({ question, answer }) => node("p", "", [Object.assign(node("span", "order-said-question"), { textContent: question }), Object.assign(node("span", "order-said-answer"), { textContent: answer })])));
    fold(slot);
  }
  const keyOf = answers => answers.map(one => one.id).join();

  // Its height goes little by little where it is in sight, and above what is being read the page moves with it.
  function change({ row: line, box }, apply, quiet = false) {
    const there = !quiet && line.getClientRects().length > 0, keep = there ? App.chatScroll?.preserveAbove?.(line, line.nextElementSibling) : null;
    const before = there ? box.getBoundingClientRect().height : 0;
    apply();
    if (keep) { keep(); return; }
    if (!there || App.motion?.reduced?.() || document.hidden) return;
    const after = box.getBoundingClientRect().height;
    if (Math.abs(after - before) >= 1) box.animate?.([{ height: `${before}px`, overflow: "clip" }, { height: `${after}px`, overflow: "clip" }], { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" });
  }

  function paint(slot, quiet) {
    const { task: one, now } = slot, from = page() && !slot.row.closest(".side-chat") ? readers.get(one.id) : null;
    const hold = from && met.get(one.id) !== from.one.ask && App.connectHold.open(from.reader), answers = given(one);
    const apply = () => {
      if (hold) show(now, from.reader, from.one, slot.row.querySelector(".tasks-open"));
      else if (now._hold) App.connectHold.draw(now, null, { focus: slot.row.querySelector(".tasks-open") });
      if ((slot.said?.key || "") !== keyOf(answers)) tell(slot, answers);
      slot.box.hidden = now.hidden && !slot.said;
      slot.row.classList.toggle("has-ask", !now.hidden);
      const card = now.firstElementChild, title = card?.querySelector(".agent-hold-title");
      if (title) card.setAttribute("aria-labelledby", `${slot.name} ${title.id}`);
    };
    const same = (hold ? App.holdGuard.same(now._hold, App.holdGuard.seen(hold)) : !now._hold) && (slot.said?.key || "") === keyOf(answers);
    if (same) apply(); else change(slot, apply, quiet);
  }

  // The part of the window in which the chat is read. The card over the field does not count, or it would send away
  // the row that sends it away.
  function sight() {
    const section = own()?.closest(".input-section")?.getBoundingClientRect();
    const card = host && !host.hidden ? host.getBoundingClientRect().height + (parseFloat(getComputedStyle(host).marginBottom) || 0) : 0;
    return { top: Math.max(0, document.querySelector(".app-mobile-header")?.getBoundingClientRect().bottom || 0), bottom: section?.height ? section.top + card : window.innerHeight };
  }
  function inSight({ now }, { top, bottom }, least = SEEN) {
    if (now.hidden || !now.getClientRects().length) return false;
    const box = now.getBoundingClientRect();
    return Math.min(box.bottom, bottom) - Math.max(box.top, top) >= Math.min(box.height, least);
  }

  const atField = () => Boolean(host?.firstElementChild) && !host.hidden && (host.contains(document.activeElement) || Boolean(readers.get(task?.id)?.reader.deciding));

  // Each question takes its answer in one place: where somebody is at it already, else in its row while that is in
  // sight, else over the field. Returns the tasks that have it in their row.
  function settle(waiting) {
    const around = slots.size ? sight() : null, inline = new Map();
    for (const one of waiting) {
      const mine = [...slots].filter(slot => slot.task.id === one.id && !slot.now.hidden), from = readers.get(one.id);
      if (!mine.length || !from) continue;
      if (task?.id === one.id && atField()) continue;
      const at = mine.find(slot => !slot.now.inert);
      const stays = at && (from.reader.deciding || (at.now.contains(document.activeElement) && inSight(at, around, 1)) || inSight(at, around));
      const slot = stays ? at : mine.find(other => inSight(other, around));
      if (slot) inline.set(one.id, slot);
    }
    const first = own()?.hidden ? inline.values().next().value : null;
    for (const slot of slots) {
      const active = inline.get(slot.task.id) === slot, { now } = slot;
      if (now.inert === active) {
        now.inert = !active;
        if (active) {
          App.holdGuard.settle(now);
          // What comes while it is inert is not read out.
          const alert = now.querySelector("[role=alert]");
          if (!heard.has(slot.task.ask)) alert?.replaceChildren(...alert.childNodes);
          heard.add(slot.task.ask);
        }
      }
      const keyed = slot === first;
      now.classList.toggle("is-keyed", keyed);
      if (keyed && now.firstElementChild && !now.querySelector("[data-key]")) App.composerKeys?.number(now.firstElementChild);
      if (!keyed) for (const button of now.querySelectorAll("[data-key]")) { delete button.dataset.key; button.removeAttribute("aria-keyshortcuts"); }
    }
    return inline;
  }

  // --- All of them -------------------------------------------------------------------------

  // Reads what each of these asks, and nothing else any more.
  function read(waiting) {
    for (const [id, { reader: from, one }] of readers) {
      const now = waiting.find(other => other.id === id);
      if (now?.request === one.request && now.ask === one.ask) continue;
      from.close();
      readers.delete(id);
    }
    const seen = new Set([...slots].filter(({ row: line }) => line.getClientRects().length && !line.closest(".side-chat")).map(slot => slot.task.id));
    waiting.forEach((one, index) => {
      const there = readers.get(one.id);
      if (there) { there.one = one; return; }
      // Over the field only the first of them can come.
      if (index && one.id !== task?.id && !seen.has(one.id)) return;
      const from = follow(one, { changed: schedule, answered: (ask, hold, more) => answered(one.id, ask, hold, more) });
      if (from) readers.set(one.id, { reader: from, one });
    });
  }

  function answered(id, ask, hold, more) {
    met.set(id, ask);
    if (hold?.id !== ask || hold.access || hold.halt || !more) return;
    const picked = Array.isArray(more.choices) ? more.choices : Number.isInteger(more.choice) ? [more.choice] : [];
    const answer = picked.map(index => hold.choices?.[index]).filter(Boolean).join(", ") || String(more.text || "").trim();
    if (answer) words.set(id, [...(words.get(id) || []), { id: ask, question: hold.request, answer }]);
  }

  function draw() {
    frame = 0;
    for (const slot of slots) if (!slot.row.isConnected) slots.delete(slot);
    const waiting = asking();
    read(waiting);
    for (const slot of slots) paint(slot);
    const inline = settle(waiting);
    over(waiting, inline);
    if (slots.size) App.chatScroll?.syncButton?.();
  }

  // Over the message field, which would cover a row that asks: only while none does, or somebody is at it.
  function over(waiting, inline) {
    const mine = waiting.find(one => one.id === task?.id), next = inline.size ? (atField() ? mine : null) : mine || waiting[0];
    if (task && (next?.id !== task.id || next.request !== task.request || next.ask !== task.ask)) { task = null; if (host?.firstElementChild) { leave(); return; } }
    // The chat asks something itself.
    if (!next || !own() || !own().hidden) { leave(); return; }
    task = next;
    const reader = readers.get(next.id)?.reader;
    if (!App.connectHold.open(reader)) { leave(); return; }
    const rest = REST_MS - (performance.now() - scrolled);
    if (rest > 0 && !host?.firstElementChild) { clearTimeout(rests); rests = setTimeout(schedule, rest); return; }
    shown = page();
    if (host && !host.firstElementChild) for (const run of host.getAnimations?.() || []) run.cancel();
    show(host || make(), reader, task);
    heard.add(task.ask);
    name();
    App.agentChat.fitHold(host);
  }

  function schedule(change) {
    if (!change?.steps) frame ||= requestAnimationFrame(draw);
  }
  App.connectTasks.subscribe(schedule);
  window.addEventListener("consensio:run-registry-change", () => schedule());
  window.addEventListener("consensio:view-changed", () => schedule());
  window.addEventListener("resize", () => { if (host?.hidden === false) App.agentChat.fitHold(host); if (slots.size) schedule(); });
  window.addEventListener("scroll", () => { if ([...slots].some(slot => !slot.now.hidden)) { scrolled = performance.now(); schedule(); } }, { passive: true });
  // A question stays where somebody is at it. Then it may have to go elsewhere.
  document.addEventListener("focusout", event => { if (event.target.closest?.("#orderHold, .order-ask-now")) schedule(); });
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) { words.clear(); heard.clear(); } });
  if (own() && typeof MutationObserver === "function") new MutationObserver(() => schedule()).observe(own(), { attributes: true, attributeFilter: ["hidden"] });
  schedule();
  App.orderAsks = Object.freeze({ task: () => task?.id || "", row, look: () => schedule(), follow, draw: show });
})();
