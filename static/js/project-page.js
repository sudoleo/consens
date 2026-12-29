// The page of one project (/app/project#<id>), a folder on the user's computer
// or one of their own (chat-projects.js), and without an id the one on which a
// project begins. From the top: what waits for the person, answered right
// there; what is done and was not looked at yet; one line for all that is at
// work, which opens to the tasks themselves; the chats of before.
//
// Behind it lies the project chat, which hands out tasks (docs/connect.md
// "Koordinierender Chat"), or the new chat that begins in the project: the
// field at the foot is that chat's own composer (tasks.css), so its model, its
// draft and its Stop are the ones of the chat. Sending shows the chat
// (query-send.js), and Back leads from there to this page.
// Loaded with the page Tasks; watch.js puts it in the chat's place.
//
// Exports: window.App.projectPage
//   render()       draws the project of the address
//   show()         the message of the field goes out: its chat takes the
//                  page's place. False where that is not the project's
//   leaves(id)     that project goes: all projects stand there instead.
//                  Returns the way back for its Undo, null where another page is
//   gone()         the page is out of sight, also the last of its way out
//   laying(), before()  for whoever hears that a chat was opened behind it
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Of the chats of before, more than anybody reads at once.
  const SHOWN = 30;
  // Of what is done, so many stand there with their picture.
  const BLOCKS = 3;
  // As many as a computer takes in one request (connect/api.mjs).
  const MOST_STOPPED = 200;
  // The questions on the page are followed that much longer once it is left, so that the way back finds them drawn.
  const READ_ON_MS = 60000;
  const projects = App.chatProjects;
  const node = id => document.getElementById(id);
  const element = (tag, className) => Object.assign(document.createElement(tag), { className });
  const isOpen = () => node("projectPage")?.hidden === false;
  function say(at, words) {
    if (at.textContent !== words) at.textContent = words;
  }
  // The person's or a model's own words.
  function given(at) {
    at.dataset.i18nSkip = "";
    at.translate = false;
    return at;
  }

  let id = null;                   // null until the page was open
  let unfolded = false;            // what is at work stands there task by task
  let more = false;                // all the chats of before
  let found = null;
  let list = null, counter = null;
  let drawn = "";                  // the project whose content stands on the page
  let tried = "";                  // for what a chat was laid behind the page last, so that one that does not come is asked for once
  let laying = false;
  // {id, chat, lead, before, intent}: what stands behind it because the page put it there; `before` is the chat the
  // person left for the page. Any choice of theirs ends that (run-registry.js intent).
  let laid = null;
  let seed = "";                   // the words in the field when it became this project's
  let frame = 0;
  let asked = "";
  let resting = 0;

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
  const NEEDS = ["asking", "failed"];
  // `later`: it goes on by itself once its plan is free again.
  const WORKS = ["running", "queued", "later"];
  const works = item => WORKS.includes(item.state);
  const needs = item => NEEDS.includes(item.state);

  // ---- What there is ---------------------------------------------------------------

  // The chats of the project by what they need from the person, each in one place only.
  function lists() {
    const chats = projects.chatsOf(id).filter(chat => !App.connect.isTemporary(chat.id)), here = new Set(chats.map(chat => chat.id));
    const main = projects.leadOf(id);
    const items = chats.map(chat => {
      const own = projects.standing(chat.id), task = App.connectTasks.get(chat.id), title = chat.title || chat.query || "";
      const state = [...WORKS, ...NEEDS, "done"].includes(own.state) ? own.state : "";
      return { id: chat.id, title, state, own, task, part: here.has(App.connectTasks.partOf(chat)), pictures: chat.task?.pictures || [], time: App.chatList.toTime(chat.timestamp) || 0,
        row: { ...(task || { id: chat.id, plan: "", since: own.since || 0, ended: 0, code: "" }), title, state } };
    });
    const parts = items.filter(item => item.part), lead = items.find(item => item.id === main?.id), others = items.filter(item => !item.part);
    // While its tasks work, the project chat only waits for them, and says how it went once all of them are over.
    const divided = parts.some(works);
    if (lead?.state === "done" && (divided || parts.some(needs) || projects.halted(lead.id))) lead.state = "";
    const asks = [...items.filter(item => item.state === "asking").sort((one, other) => (one.own.since || 0) - (other.own.since || 0)),
      ...items.filter(item => item.state === "failed").sort((one, other) => (other.own.at || 0) - (one.own.at || 0))];
    const { running, queued } = App.taskRows.sorted(items.filter(item => works(item) && !(item === lead && divided)).map(item => item.row));
    const done = items.filter(item => item.state === "done" && (!item.part || projects.isNews(item.id)))
      .sort((one, other) => (other.own.at || other.time) - (one.own.at || one.time));
    if (lead?.state === "done") lead.pictures = parts.sort((one, other) => one.time - other.time).flatMap(item => item.pictures.map(picture => ({ ...picture, chat: item.id })));
    const news = done.slice(0, BLOCKS), rest = done.slice(BLOCKS);
    const stands = new Set([...asks, ...news].map(item => item.id)), working = [...running, ...queued];
    return { main, asks, news, working,
      tasks: [...working, ...rest.filter(item => item.part).map(item => ({ ...item.row, state: "rest", how: "done" }))],
      busy: items.some(item => works(item) || item.state === "asking"),
      earlier: others.filter(item => !stands.has(item.id) && !working.some(task => task.id === item.id))
        .sort((one, other) => (other.state === "done") - (one.state === "done") || other.time - one.time) };
  }

  // ---- What waits for the person -----------------------------------------------------

  // The question itself, answered as in its chat (order-asks.js). One that no button answers, a failure and a question
  // that is still on its way stand there in words and lead to the chat.
  const cards = new Map();         // chat -> {node, plain, host, reader, key}
  const answered = new Map();      // chat -> the question answered here, before its computer has said so
  const keyOf = task => `${task.request} ${task.ask}`;

  function makeCard(item) {
    const card = element("section", "project-ask"), plain = Object.assign(element("button", "project-ask-plain"), { type: "button" });
    const words = given(element("strong", "project-ask-words")), why = given(element("span", "project-ask-why"));
    plain.append(words, why);
    plain.addEventListener("click", () => go(item.id));
    const host = Object.assign(element("div", "agent-hold"), { hidden: true });
    card.append(plain, host);
    card.dataset.flow = `ask ${item.id}`;
    const made = { node: card, plain, words, why, host, reader: null, key: "" };
    cards.set(item.id, made);
    return made;
  }
  function follow(card, item) {
    const { task } = item, key = task?.ask && item.state === "asking" && App.connect.chat(item.id) ? keyOf(task) : "";
    if (card.key === key) return;
    card.key = key;
    card.reader?.close();
    card.reader = key ? App.orderAsks.follow(task, { changed: () => schedule(), answered: hold => { answered.set(item.id, hold); schedule(); } }) : null;
  }
  function dressCard(card, item) {
    const line = item.state === "asking" ? (item.task ? App.connectTasks.line(item.task) : item.own.asks) : item.task ? App.connectTasks.line(item.task) : App.t(item.own.spent ? "Today’s allowance is used up" : "The answer couldn’t be completed.");
    const asks = item.state === "asking" && line && line !== App.t("Needs you");
    say(card.words, asks ? line : item.title || App.t("New chat"));
    say(card.why, asks ? "" : line || App.t("Needs you"));
    card.why.hidden = !card.why.textContent;
    follow(card, item);
    if (card.reader) {
      App.orderAsks.draw(card.host, card.reader, item.task, node("projectPageTitle"));
      // A yes to a command says nothing of what it is for.
      const at = card.host.firstElementChild;
      if (at && !at._way) {
        at._way = true;
        const title = at.querySelector(".agent-hold-title"), way = given(Object.assign(element("button", ""), { type: "button" }));
        way.addEventListener("click", () => go(item.id));
        if (at.matches(".is-question")) {
          way.className = "project-ask-way";
          way.append(...title.childNodes);
          title.append(way);
        } else {
          way.className = "order-ask-task";
          way.textContent = item.title || App.t("New chat");
          at.querySelector(".agent-hold-body").prepend(way);
        }
      }
    } else if (!card.host.hidden) card.host.hidden = true;
    card.plain.hidden = !card.host.hidden;
  }
  function rest() {
    for (const card of cards.values()) {
      card.reader?.close();
      Object.assign(card, { reader: null, key: "" });
      Object.assign(card.host, { hidden: true, _hold: null }).replaceChildren();
    }
  }
  function dropCard(key, card) {
    cards.delete(key);
    card.reader?.close();
    const held = card.node.contains(document.activeElement);
    const gone = () => { shifting(() => card.node.remove()); };
    if (held) node("projectPageTitle").focus({ preventScroll: true });
    card.node.inert = true;
    if (App.motion?.leave && card.node.isConnected) App.motion.leave(card.node, gone); else gone();
  }
  function drawAsks(asks) {
    const wanted = asks.filter(item => !(item.state === "asking" && item.task?.ask && answered.get(item.id) === item.task.ask));
    for (const key of answered.keys()) if (!asks.some(item => item.id === key && item.state === "asking")) answered.delete(key);
    for (const [key, card] of [...cards]) if (!wanted.some(item => item.id === key)) dropCard(key, card);
    inOrder(node("projectPageAsks"), wanted.map(item => {
      const card = cards.get(item.id) || makeCard(item);
      dressCard(card, item);
      return card.node;
    }));
  }

  // Moved only where it does not stand yet: what is taken out of the page loses its focus.
  function inOrder(host, nodes) {
    let at = host.firstElementChild;
    for (const one of nodes) {
      while (at && App.motion?.isLeaving?.(at)) at = at.nextElementSibling;
      if (at === one) at = at.nextElementSibling;
      else host.insertBefore(one, at);
    }
  }

  // ---- What is done ------------------------------------------------------------------

  const blocks = new Map();        // chat -> its block
  // The first sentence of the answer says what came of it, the next words stand quietly below. An answer that is a
  // drawing or data has none.
  function wordsOf(item) {
    const line = App.connectTasks.line({ state: "done", gist: item.task?.gist || item.own.gist || "" });
    const named = item.title || App.t("New chat");
    if (!line || [App.t("Picture"), App.t("Code")].includes(line)) return [named, line];
    const [first, ...rest] = App.agentActivity.sentences(line);
    return [first.replace(/([^.…])\.$/, "$1"), rest.join(" ")];
  }
  function drawNews(news) {
    const host = node("projectPageNews");
    for (const [key, block] of blocks) if (!news.some(item => item.id === key)) { block.node.remove(); blocks.delete(key); }
    inOrder(host, news.map(item => {
      let block = blocks.get(item.id);
      if (!block) {
        const at = element("article", "project-news"), title = element("h2", "project-news-title"), open = given(Object.assign(element("button", "project-news-open"), { type: "button" }));
        const words = element("span", ""), state = element("span", "visually-hidden"), line = given(element("p", "project-news-line"));
        state.textContent = ` · ${App.t("Done")}`;
        open.append(words, state);
        open.addEventListener("click", () => go(item.id));
        title.append(open);
        at.append(title, line);
        at.dataset.flow = `news ${item.id}`;
        block = { node: at, words, line, picture: "" };
        blocks.set(item.id, block);
      }
      const [title, line] = wordsOf(item), picture = item.pictures.at(-1);
      say(block.words, title);
      say(block.line, line);
      block.line.hidden = !line;
      const kept = block.node.querySelector(".project-news-picture");
      const broken = kept?.querySelector(".is-failed") && App.connect.devices().find(device => device.id === App.connect.chat(picture?.chat || item.id)?.device)?.online;
      if (block.picture !== (picture?.id || "") || broken) {
        block.picture = picture?.id || "";
        kept?.remove();
        if (picture) {
          const frame = element("div", "project-news-picture");
          // The whole block opens the chat, in which the picture can be looked at.
          frame.inert = true;
          frame.append(App.agentWorkspace.pictureTile(picture.chat || item.id, { ...picture, title: picture.title || item.title }, () => null, []));
          block.node.prepend(frame);
        }
      }
      return block.node;
    }));
  }

  // ---- What is at work, and the chats of before ------------------------------------------

  function drawWork({ working, tasks }) {
    node("projectPageWork").hidden = !working.length;
    if (!working.length) unfolded = false;
    else App.taskRows.tally(counter, working);
    counter.setAttribute("aria-expanded", String(unfolded));
    node("projectPageTasks").hidden = !unfolded;
    list.draw({ open: unfolded ? tasks : [] });
  }

  const lines = new Map();         // chat -> its row
  function drawEarlier(earlier) {
    const shown = more ? earlier : earlier.slice(0, SHOWN), wanted = new Set(shown.map(item => item.id));
    for (const [key, row] of lines) if (!wanted.has(key)) { row.remove(); lines.delete(key); }
    inOrder(node("projectPageEarlier"), shown.map(item => {
      let row = lines.get(item.id);
      if (!row) {
        row = element("li", "project-chat");
        const open = Object.assign(element("button", "project-chat-open"), { type: "button" });
        open.append(given(element("span", "project-chat-name")), given(element("span", "project-chat-day")));
        open.addEventListener("click", () => go(item.id));
        row.append(open);
        lines.set(item.id, row);
      }
      const [name, day] = row.firstChild.children;
      say(name, item.title || App.t("New chat"));
      say(day, item.state === "done" ? App.t("Done") : App.projectsPage.dayOf(item.time));
      return row;
    }));
    node("projectPageEarlier").hidden = !shown.length;
    node("projectPageMore").hidden = shown.length === earlier.length;
  }

  // ---- Nothing jumps -----------------------------------------------------------------

  // What comes makes room little by little: what stood there glides to its new place, and where the reader has scrolled,
  // it stays where it is instead.
  let deep = false;
  function shifting(change) {
    const inner = node("projectPageInner"), flow = () => [...inner.querySelectorAll("[data-flow]")];
    if (deep || drawn !== id || inner.hidden) { change(); return; }
    const top = one => one.getBoundingClientRect().top;
    const before = new Map(flow().filter(one => one.getClientRects().length).map(one => [one, top(one)])), scrolled = window.scrollY > 40;
    const held = scrolled ? [...before].find(([, at]) => at >= 0)?.[0] : null;
    deep = true;
    try { change(); } finally { deep = false; }
    if (held?.isConnected) { const by = top(held) - before.get(held); if (Math.abs(by) >= 1) window.scrollBy(0, by); return; }
    if (App.motion?.reduced?.() || document.hidden || !inner.animate) return;
    const timing = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
    const moves = flow().filter(one => one.getClientRects().length).map(one => [one, before.has(one) ? before.get(one) - top(one) : null]);
    for (const [one, by] of moves) {
      if (by === null) one.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      else if (Math.abs(by) >= 1) one.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], timing);
    }
  }

  // ---- The chat behind it ------------------------------------------------------------

  const registry = () => App.runRegistry;
  const shown = () => registry().visible()?.bookmark?.id || registry().getSelectedConversationIdentity()?.bookmarkId || "";
  const still = () => Boolean(laid) && laid.intent === registry().intent();
  const lead = () => (id ? projects.canLead(id)?.id || "" : "new");
  const words = () => node("questionInput")?.value || "";
  const writing = () => Boolean(words().trim()) && words() !== seed;
  const touch = () => window.matchMedia("(pointer: coarse)").matches;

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
  const reached = () => !App.connect?.allowed?.().length || !["idle", "loading"].includes(App.connect.status());

  // Puts the project chat behind the page, or the new chat that becomes it. Nobody chose it: it changes no setting, any
  // choice comes first, and a temporary chat, which would be over with it, stays. A new project somebody asked for.
  function lay(main) {
    if (laying || ours(main) || registry().opening() || registry().awaited()) return;
    if (id && (!reached() || App.temporaryChat?.current?.() || (App.temporaryChat?.armed?.() && words().trim()))) return;
    // Its older chats may hold a project chat.
    if (id && !main && !projects.about(id).folder && !projects.hasChats(id)) return;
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
        if (id) projects.startLead(id); else projects.startNew();
        laid = { id, chat: "", lead: lead(), before, intent: registry().intent() };
      }
    } finally { laying = false; }
    // A new project is there to be written. Everywhere else the new chat takes the focus only from nobody, and a
    // finger never asked for the keyboard.
    if (!id && !touch()) { requestAnimationFrame(() => { if (isOpen() && !id && laid) field?.focus({ preventScroll: true }); }); return; }
    if (document.activeElement === field && focused !== field && (focused !== document.body || touch())) {
      field.blur();
      if (focused !== document.body) focused?.focus?.({ preventScroll: true });
    }
  }

  // The field in the one line that a chat has it in, whether a chat is behind the page or a new one (composer.css).
  function shape(own) {
    if (document.body.classList.contains("is-project-field") === own) return;
    document.body.classList.toggle("is-project-field", own);
    if (!own && document.body.classList.contains("is-project-sending")) {
      // The next frame has the chat's width. The native editor needs no web measurement.
      requestAnimationFrame(() => { if (!isOpen()) App.resizeQuestionInput?.(); });
    } else App.resizeQuestionInput?.();
  }

  function field(main) {
    const there = ours(main);
    if (there && !document.body.classList.contains("is-project-laid")) seed = words();
    // It came, so it may be asked for again when something takes it away.
    if (there) tried = "";
    document.body.classList.toggle("is-project-laid", there);
    shape(there && Boolean(id));
    // The words in it (agent-chat.js).
    if (there) App.agentChat?.syncComposer?.();
  }

  // ---- The page ------------------------------------------------------------------------

  function render() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!isOpen()) return;
    const now = idOfPath();
    if (now !== id) { id = now; unfolded = more = false; found = null; clear(); }
    const project = id ? projects.about(id) : null;
    // Its message did not go out: back on the page the project begins once more.
    if (id && !project && known() && window.history.state?.begins) {
      window.history.replaceState({ ...window.history.state, begins: false }, "", window.location.pathname);
      id = "";
    }
    const missing = Boolean(id) && !project && known();
    node("projectPageStart").hidden = Boolean(id);
    node("projectPageEmpty").hidden = !missing;
    node("projectPageInner").hidden = !project;
    node("projectPageMenu").hidden = !project;
    if (document.body.classList.contains("is-project-new") === Boolean(id)) {
      document.body.classList.toggle("is-project-new", !id);
      App.agentChat?.renderShell?.();
    }
    if (missing) say(node("projectPageEmpty"), away() ? App.t("This project appears once {computer} is reachable.", { computer: away().name }) : App.t("This project isn’t here anymore."));
    if (id && !project) { asked = tried = ""; clear(); document.body.classList.remove("is-project-laid"); shape(false); return; }
    if (!id) { lay(null); field(null); return; }
    // An older chat of the project may stand in no page of the list yet.
    if (asked !== id) {
      const which = asked = id;
      const waiting = !project.folder && !projects.hasChats(id);
      Promise.resolve(projects.bring(id)).then(() => {
        // Only a missing chat list holds the field back. A cached list or a
        // folder already had its turn below. Changes announce themselves.
        if (waiting && isOpen() && which === id && idOfPath() === which) render();
      });
    }
    if (!list) {
      list = App.taskRows.list(node("projectPageTasks"), [["open", ""]], { state: App.taskRows.word, signed: () => true });
      counter = App.taskRows.counter("projectPageTasks");
      counter.addEventListener("click", () => { unfolded = !unfolded; shifting(() => drawWork(found)); });
      node("projectPageWork").prepend(counter);
    }
    found = lists();
    say(node("projectPageTitle"), project.name);
    shifting(() => {
      drawAsks(found.asks);
      drawNews(found.news);
      drawWork(found);
      drawEarlier(found.earlier);
    });
    drawn = id;
    lay(found.main);
    field(found.main);
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function clear() {
    drawn = "";
    for (const { node: card, reader } of cards.values()) { reader?.close(); card.remove(); }
    for (const block of blocks.values()) block.node.remove();
    for (const row of lines.values()) row.remove();
    for (const map of [cards, answered, blocks, lines]) map.clear();
    list?.draw({ open: [] });
  }

  // Into one of its chats, from which Back leads here.
  function go(chat) {
    const there = shown() === chat && !registry().opening();
    laid = null;
    App.watch.onward(chat);
    if (!there) window.openBookmark?.(chat);
  }

  // The empty string is the page where the first message creates a project.
  function target() {
    return isOpen() && id === idOfPath() && document.body.classList.contains("is-project-laid") && ours(found?.main) ? id : null;
  }
  // The chat behind the page takes its place only if it belongs to this project.
  function show() {
    if (target() === null) return false;
    const chat = shown();
    carry();
    if (!id && window.auth?.currentUser) {
      // Called as its chat will be, also by a file or a passage without words.
      const said = App.quote?.compose?.(words()) ?? words(), made = projects.begin((App.lineNotes?.brief(said) ?? said).trim() || App.attachments?.messageText?.());
      window.history.replaceState({ ...window.history.state, begins: true }, "", `${window.location.pathname}#${encodeURIComponent(made)}`);
    } else if (!id) App.composerInvite?.forProject();
    laid = null;
    App.watch.onward(chat);
    return true;
  }
  // The words go up from the field to where they stand in the chat, as the field goes to its place there (app-core.js
  // glideComposer).
  const COMES_WITHIN_MS = 1500;
  // The words over the field of a new project go as those of the other start screen do.
  function fadeStart() {
    const start = node("projectPageStart"), at = start.getBoundingClientRect();
    if (!start.animate || App.motion?.reduced?.()) return;
    const left = start.cloneNode(true);
    left.querySelectorAll("[id]").forEach(one => one.removeAttribute("id"));
    Object.assign(left, { id: "", className: "project-start-left", inert: true });
    left.setAttribute("aria-hidden", "true");
    Object.assign(left.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px` });
    document.body.append(left);
    left.animate([{ opacity: 1 }, { opacity: 0 }], { duration: App.motion?.ms?.("state") ?? 180, easing: App.motion?.ease?.("in") || "ease-in", fill: "forwards" }).finished
      .finally(() => left.remove());
  }
  function carry() {
    const said = words().trim().slice(0, 40), from = node("questionInput")?.getBoundingClientRect().top, until = performance.now() + COMES_WITHIN_MS;
    // The start screen lies between this page and a new chat.
    document.body.classList.add("is-project-sending");
    if (!id) fadeStart();
    const over = () => document.body.classList.remove("is-project-sending");
    const look = () => {
      const bubble = document.querySelector("#threadAsk:not([hidden]) > .thread-ask-bubble");
      if (!said || !bubble?.textContent.includes(said)) { if (performance.now() < until) requestAnimationFrame(look); else over(); return; }
      const by = from - bubble.getBoundingClientRect().top, timing = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
      if (by > 0 && bubble.animate && !App.motion?.reduced?.()) bubble.animate([{ translate: `0 ${by}px`, opacity: 0 }, { opacity: 1, offset: .3 }, { translate: "0 0", opacity: 1 }], timing);
      setTimeout(over, timing.duration);
    };
    requestAnimationFrame(look);
  }

  function gone() {
    if (isOpen() || App.projectsPage?.moving()) return;
    document.body.classList.remove("is-project-laid", "is-project-new");
    shape(false);
    clearTimeout(resting);
    resting = setTimeout(() => { if (!isOpen()) rest(); }, READ_ON_MS);
    App.connectAccess?.chip();
    App.agentChat?.renderShell?.();
    // The new chat was only for the page.
    if (!still() || laid.chat || laid.id === null) return;
    laid.id = null;
    projects.disarm();
  }
  function leaves(which) {
    if (!isOpen() || which !== id) return null;
    App.watch.openProjects({ anew: false });
    return ({ focus = false } = {}) => App.watch.openProject(which, { focus });
  }

  // The computer a folder lies on, while it cannot say anything of it.
  const away = () => (id.includes("/") && App.connect?.devices?.().find(device => device.id === id.split("/")[0] && !device.online)) || null;

  // Whether what is not there by now is gone or away: the account and its computers have answered.
  const known = () => window.__consensioAuthState?.known === true && (!window.__consensioAuthState.uid
    || (projects.heard() && (!id.includes("/") || !App.connect?.allowed?.().length || (App.connect.status() === "ready" && (Boolean(away()) || App.connectTasks.connected())))));

  function schedule(change = {}) {
    // Project rows show status, never the live step text or elapsed time.
    if (!change.steps && !change.tick && !frame && isOpen()) frame = requestAnimationFrame(render);
  }

  node("projectPageBack")?.addEventListener("click", () => App.watch.openProjects({ anew: false }));
  node("projectPageMore")?.addEventListener("click", () => { more = true; drawEarlier(found.earlier); });
  // Its rows open their chat themselves (task-rows.js); from here that is one step further.
  node("projectPageTasks")?.addEventListener("click", event => {
    const row = event.target.closest(".tasks-open")?.closest("[data-task-id]");
    if (!row) return;
    event.stopPropagation();
    go(row.dataset.taskId);
  }, true);
  node("projectPageMenu")?.addEventListener("click", event => {
    const { folder } = projects.about(id) || {};
    App.projectMenu.open(event.currentTarget, id, { keyboard: event.detail === 0, chat: Boolean(found?.main),
      place: [folder ? App.connect.deviceName(folder.device) : "", folder?.place].filter(Boolean).join(" · "),
      stop: found?.busy ? stopAll : null });
  });
  window.addEventListener("consensio:projects", () => schedule());
  window.addEventListener("consensio:auth-state", event => { if (!event.detail?.uid) { laid = null; clear(); } schedule(); });
  window.addEventListener("consensio:view-changed", event => {
    tried = "";
    if (event.detail?.page === "project") { render(); return; }
    gone();
    // A step back in the browser still asks for the chat before (chat-address.js), and so does the way that closed it.
    if (!window.history.state?.watchPage) setTimeout(() => { if (!isOpen()) laid = null; });
  });
  const VIEWS = ["opening", "opening-failed", "visible", "visible-cleared", "saved-view", "conversation-selected", "cleared"];
  window.addEventListener("consensio:run-registry-change", event => { if (VIEWS.includes(event.detail?.type)) schedule(); });
  App.connectTasks.subscribe(schedule);
  App.connect?.subscribe?.(() => schedule());

  App.projectPage = Object.freeze({ render: () => render(), target, show, leaves, gone, laying: () => laying,
    // The chat the person left for the page ("" for a new one), while another one stands there only for the page;
    // else null (chat-address.js).
    before: () => (still() ? laid.before : null) });
  render();
})();
