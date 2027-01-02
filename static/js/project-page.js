// The page of one project (/app/project#<id>), a folder on the user's computer
// or one of their own (chat-projects.js), and without an id the one on which a
// project begins. From the top: how it stands, in one sentence; what waits for
// the person, answered right there; the newest result, large enough to judge
// it; what is at work, and behind counts what waits and what is done, also once
// it was read; and what came before, a line each. Once nothing works or waits,
// the counts stand last. A check settles what is over, as in the sidebar
// (chat-settle.js), and the newest result takes a reaction (reaction-bar.js). A result is what came of a
// chat, or the last a task posted while it still works (connect/chats_tool.mjs
// post_update): each chat has one row. What runs at set times is no part of it: it has the page
// Scheduled.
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
//   stopAll(id)    halts everything in that project
//   behind(id)     draws this project while a chat of it is still open: the
//                  finger brings the page over it (projects-page.js)
//   laying(), before()  for whoever hears that a chat was opened behind it
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // The newest result and as many before it as a glance takes in.
  const SHOWN = 5;
  // Of the tasks at work one less stands below a question, which comes first.
  const TASK_PREVIEW = 3, BELOW_ASKS = 2;
  // The lists behind a count: its button, and what that says of one and of many.
  const GROUPS = { waiting: ["projectPageWait", "1 waiting", "{count} waiting"], finished: ["projectPageDone", "1 done", "{count} done"], others: ["projectPageOther", "1 not finished", "{count} not finished"] };
  // What a tool without words of its own is said to do (agent-activity.js stepLabel). The sign beside it says as much.
  const NO_STEP = "Working on a step…";
  // Longer words stand in smaller letters: a name, and what a result says.
  const LONG_NAME = 44, LONG_WORDS = 180;
  // As many as a computer takes in one request (connect/api.mjs).
  const MOST_STOPPED = 200;
  // A computer that is on says this soon what it works on. After that it counts as out of reach.
  const HEARS_WITHIN_MS = 10000;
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
  let more = false;                // all of what came before
  let chosen = null;               // null: what waits is open while nothing works, "" keeps all lists folded
  const whole = new Set();         // the lists that show all their rows
  let quietAt = 0, listening = 0;  // since when nothing was heard of the computers, and the look at it once that is too long
  let moved = null;                // the section that has just changed its place
  let found = null;
  let drawn = "";                  // the project whose content stands on the page
  let tried = "";                  // for what a chat was laid behind the page last, so that one that does not come is asked for once
  let laying = false;
  // {id, chat, lead, before, intent}: what stands behind it because the page put it there; `before` is the chat the
  // person left for the page. Any choice of theirs ends that (run-registry.js intent).
  let laid = null;
  let seed = "";                   // the words in the field when it became this project's
  let frame = 0, stepping = 0;
  let asked = "";
  let resting = 0;
  let layout = "";
  let scrolling = 0, pending = false;

  function idOfPath() {
    try { return decodeURIComponent(window.location.hash.slice(1)); } catch (_) { return ""; }
  }

  // A computer that knows of project chats stops those first, and with them what they have begun, so that nothing new
  // begins while the others end (docs/connect.md "Koordinierender Chat"). It is told all of them: one that is quiet
  // can have a message on its way.
  function stopAll(project = id) {
    const chats = projects.chatsOf(project), at = new Map();
    const ids = [...chats.filter(chat => chat.coordinates), ...chats.filter(chat => !chat.coordinates)].map(chat => chat.id);
    for (const chat of ids) {
      const own = App.connect.chat(chat);
      if (own && App.connect.devices().find(device => device.id === own.device)?.coordinates) at.set(own.device, [...(at.get(own.device) || []), own.chat]);
    }
    for (const [device, chats] of at) stopOn(device, chats);
    // An answer that this page follows ends on it at once.
    for (const task of ids.map(App.connectTasks.get).filter(Boolean)) {
      if (task.run || (!at.has(task.device) && AT_WORK.includes(task.state))) App.connectTasks.stop(task.id);
      else if (!at.has(task.device) && task.state === "later") App.planLater?.drop(task.id);
    }
  }

  // One request after the other: the project chat is in the first.
  async function stopOn(device, chats) {
    let failed = false;
    for (let from = 0; from < chats.length; from += MOST_STOPPED) {
      try { await App.connect.request("POST", `/connect/d/${encodeURIComponent(device)}/chats/stop`, { chats: chats.slice(from, from + MOST_STOPPED) }); } catch (_) { failed = true; }
    }
    if (failed) App.showPopup?.("Your computer couldn’t do that. Try again.");
  }

  const AT_WORK = ["running", "queued", "asking"];
  const NEEDS = ["asking", "failed"];
  // `later`: it goes on by itself once its plan is free again.
  const WORKS = ["running", "queued", "later"];
  const works = item => WORKS.includes(item.state);
  const needs = item => NEEDS.includes(item.state);

  // ---- What there is ---------------------------------------------------------------

  const computerOf = item => App.connect.devices().find(device => device.id === App.connect.chat(item.id)?.device);
  // Chats of this project are somewhere on a computer and not here yet. One that is off brings none.
  const lacks = () => projects.onPage(id) && projects.absent().length > 0;
  const heardOf = devices => App.connect.status() === "ready" && App.connectTasks.heard(devices);
  // Whether the project's computers still have to say what they work on: "" they have, "soon", or "long" once they
  // should have.
  function quietness(chats) {
    const own = [projects.about(id)?.folder?.device, ...chats.map(chat => App.connect.chat(chat.id)?.device)].filter(Boolean);
    if (!(own.length || lacks()) || !App.connect.allowed?.().length || heardOf(own.length ? own : undefined)) { quietAt = 0; return ""; }
    quietAt ||= Date.now();
    const left = quietAt + HEARS_WITHIN_MS - Date.now();
    if (App.connect.status() === "failed" || left <= 0) return "long";
    listening ||= setTimeout(() => { listening = 0; schedule(); }, left);
    return "soon";
  }

  // Reading clears the live notification. Only the worker's own entry knows
  // whether it finished, stopped or failed after that.
  function lists() {
    const chats = projects.chatsOf(id).filter(chat => !App.connect.isTemporary(chat.id)), here = new Set(chats.map(chat => chat.id));
    const main = projects.leadOf(id), quiet = quietness(chats);
    const items = chats.map(chat => {
      const own = projects.standing(chat.id), task = App.connectTasks.get(chat.id), title = chat.title || chat.query || "";
      // The inbox may be holding its rows still under a finger. The task
      // stream already knows about a worker that entered the queue.
      const saved = chat.task?.state;
      const current = task?.state || own.state;
      const waiting = ["queued", "later"].includes(saved);
      const starting = saved === "running" && !current && (quiet || App.taskRows.given(chat).state === "running");
      const device = App.connect.chat(chat.id)?.device;
      const lost = Boolean(device) && WORKS.includes(current || saved) && (computerOf(chat)?.online === false || (quiet === "long" && !heardOf([device])));
      // Answered here, and its computer has not said so yet.
      const over = current === "asking" && Boolean(task?.ask) && answered.get(chat.id) === task.ask;
      if (!over) answered.delete(chat.id);
      const state = over ? "running" : lost ? "away" : projects.nowOf(chat.id, [...WORKS, ...NEEDS, "done"].includes(current) ? current : waiting || starting ? saved : "");
      return { id: chat.id, title, state, own, task, worker: chat.task, lead: chat.id === main?.id, part: here.has(App.connectTasks.partOf(chat)), gist: App.connectTasks.gist(chat.id) || own.gist || chat.gist || "",
        pictures: chat.task?.pictures || [], updates: chat.task?.updates || [], time: Math.max(own.at || 0, App.connectTasks.endedAt(chat.id), App.chatList.toTime(chat.timestamp) || 0) };
    });
    const parts = items.filter(item => item.part), lead = items.find(item => item.lead);
    // While its tasks work, the project chat only waits for them, and says how it went once all of them are over.
    const divided = parts.some(item => works(item) || item.state === "away"), halted = Boolean(lead) && projects.halted(lead.id);
    // What it said when it handed them out is no result.
    const between = Boolean(lead) && (divided || parts.some(needs) || halted);
    // It is no row here, but there is something to read.
    const news = between && lead.state === "done";
    if (between && lead.state === "done") lead.state = "";
    const asks = [...items.filter(item => item.state === "asking").sort((one, other) => (one.own.since || 0) - (other.own.since || 0)),
      ...items.filter(item => item.state === "failed").sort((one, other) => (other.own.at || 0) - (one.own.at || 0))];
    const busy = items.filter(item => works(item) && !(item.lead && divided && item.state === "running")), at = new Map(busy.map(item => [item.id, item]));
    const { running, queued } = App.taskRows.sorted(busy.map(item => ({ ...(item.task || { id: item.id, since: item.own.since || 0, ended: 0 }), state: item.state })));
    const away = items.filter(item => item.state === "away"), stands = new Set([...asks, ...busy, ...away].map(item => item.id));
    const rest = items.filter(item => !stands.has(item.id)).sort((one, other) => other.time - one.time);
    const finished = [], others = [];
    for (const item of rest) {
      if (item.lead || (!item.worker && item.state !== "done")) continue;
      const result = item.state || item.worker?.state, done = result === "done";
      const status = done ? "" : ["stopped", "failed"].includes(result) ? App.taskRows.word(item.worker) : App.t("Status unknown");
      // A separate key keeps the result among the results, with its pictures.
      (done ? finished : others).push({ ...item, key: `task ${item.id}`, state: done ? item.state || "finished" : "other",
        said: status, gist: "", pictures: [] });
    }
    // A task that brought nothing stands in the count of those that are not finished.
    const tells = item => !(between && item.lead) && (item.gist || item.pictures.length || !item.worker || item.state === "done" || item.worker.state === "done");
    const over = [...finished, ...(lead && !between ? rest.filter(item => item.lead) : [])];
    // An answer that failed or was stopped has no words. Once it was read nothing else says so.
    const broken = rest.some(item => !item.worker && item.state !== "done" && !item.gist && App.connect.chat(item.id));
    // The computer this project works on, or one with work of it, while it cannot be reached.
    const base = projects.about(id)?.folder?.device || App.connect.chat(main?.id || "")?.device;
    const gone = App.connect.devices().filter(device => device.online === false), blind = lacks() && gone.length > 0;
    const off = gone.find(device => device.id === base) || (away.length ? computerOf(away[0]) : null) || (blind && gone.length === 1 ? gone[0] : null);
    return { main, left: rest.some(item => App.taskRows.left(item.id)), asks, halted, broken, news, quiet: quiet || (blind ? "long" : ""), off, blind, since: finished.length ? Math.max(...over.map(item => item.time)) : 0, working: running.map(task => at.get(task.id)), waiting: [...queued.map(task => at.get(task.id)), ...away], finished, others,
      busy: items.some(item => works(item) || (item.state === "asking" && !App.connectTasks.rests(item.id)) || item.state === "away"),
      latest: [...rest.filter(item => tells(item) || item.updates.length).map(ended), ...items.filter(item => stands.has(item.id) && item.updates.length).map(posted)].sort((one, other) => other.time - one.time) };
  }
  // What a task posted on its way is over with its result. One that ended without words, or was stopped, has its last
  // post to say what there is. The picture is the last one, with those that were posted together with it.
  function ended(item) {
    const last = item.updates.at(-1), picture = item.pictures.at(-1), done = item.state === "done" || item.worker?.state === "done";
    const together = item.updates.findLast(update => update.pictures.includes(picture?.id));
    return { ...item, ...(last && !(done && item.gist) ? { gist: "", said: last.text } : {}), shown: together ? picturesOf(item, together) : picture ? [picture] : [] };
  }
  // Still at work or waiting for somebody: beside its own row, the last it posted.
  function posted(item) {
    const last = item.updates.at(-1);
    return { ...item, key: `news ${item.id}`, state: "", gist: "", said: last.text, time: App.chatList.toTime(last.at) || 0, shown: picturesOf(item, last) };
  }
  const picturesOf = (item, update) => update.pictures.map(id => item.pictures.find(picture => picture.id === id)).filter(Boolean);

  // ---- How it stands, in one sentence -------------------------------------------------

  const some = (count, one, many) => App.t(count === 1 ? one : many, { count: App.format.number(count) });
  // Null: nobody knows yet, and it will be said in a moment.
  function sentence({ asks, working, waiting, finished, others, halted, broken, quiet, off, blind, since, left }) {
    // While something needs the person, the project chat at work is not worth a word.
    const needs = asks.length, busy = quiet === "soon" ? 0 : needs ? working.filter(item => !item.lead).length : working.length, count = App.format.number(busy);
    if (needs === 1 && asks[0].lead) return App.t("The project chat needs you");
    if (needs && busy) {
      const both = busy === 1 ? ["1 task is working, 1 needs you", "1 task is working, {needs} need you"] : ["{count} tasks are working, 1 needs you", "{count} tasks are working, {needs} need you"];
      return App.t(both[needs === 1 ? 0 : 1], { count, needs: App.format.number(needs) });
    }
    if (needs) return some(needs, "1 task needs you", "{count} tasks need you");
    if (quiet === "soon") return null;
    if (busy === 1 && working[0].lead) return App.t("The project chat is working");
    if (busy) return some(busy, "1 task is working", "{count} tasks are working");
    if (waiting.some(item => item.state !== "away")) return waits(waiting);
    const open = waiting.length || others.length || halted || broken || blind;
    // What is all done stays so while the computer is away.
    if (open || !finished.length) {
      if (off) return App.t("{computer} isn’t reachable", { computer: App.connect.deviceName(off.id) });
      if (quiet) return App.t("Your computer isn’t reachable");
      return open ? App.t("Nothing is working right now") : "";
    }
    if (left) return App.t("All done, changes waiting");
    // Rounded, because a day is an hour shorter or longer when the clocks change.
    const start = value => new Date(value).setHours(0, 0, 0, 0), days = Math.round((start(Date.now()) - start(since)) / 86400000);
    if (days <= 0) return App.t("All done since {time}", { time: App.format.time(since) });
    if (days === 1) return App.t("All done since yesterday");
    return days <= 6 ? App.t("All done since {time}", { time: App.format.weekday(since) }) : App.t("All done on {date}", { date: App.format.date(since, { long: true }) });
  }

  function waits(waiting) {
    const count = waiting.length, spent = waiting.filter(item => item.state === "later");
    if (spent.length === count) {
      const time = Math.min(...spent.map(item => item.task?.later || item.own.later || Infinity));
      if (!Number.isFinite(time)) return App.t("Limit reached, continues by itself");
      const start = value => new Date(value).setHours(0, 0, 0, 0), days = Math.round((start(time) - start(Date.now())) / 86400000), clock = App.format.time(time);
      if (days <= 0) return App.t("Limit reached, continues at {time}", { time: clock });
      if (days === 1) return App.t("Limit reached, continues tomorrow at {time}", { time: clock });
      return App.t("Limit reached, continues on {day} at {time}", { day: days < 7 ? App.format.weekday(time) : App.format.date(time), time: clock });
    }
    if (count === 1 && waiting[0].lead) return App.t("The project chat is waiting");
    if (waiting.some(item => item.state !== "queued")) return App.t("{count} tasks are waiting", { count: App.format.number(count) });
    return some(count, "1 task is waiting to start", "{count} tasks are waiting to start");
  }

  const nameOf = item => (item.lead ? App.t("Project chat") : item.title || App.t("New chat"));

  // ---- What waits for the person -----------------------------------------------------

  // The question itself, answered as in its chat (order-asks.js). One that no button answers, a failure and a question
  // that is still on its way stand there in words and lead to the chat.
  const cards = new Map();         // chat -> {node, plain, host, reader, key}
  const answered = new Map();      // chat -> the question answered here, before its computer has said so
  const keyOf = task => `${task.request} ${task.ask}`;

  function makeCard(item) {
    const card = element("section", "project-ask"), plain = Object.assign(element("button", "project-ask-plain"), { type: "button" });
    const words = given(element("strong", "project-ask-words")), from = given(element("span", "project-from"));
    plain.append(words);
    plain.addEventListener("click", () => go(item.id));
    const host = Object.assign(element("div", "agent-hold"), { hidden: true });
    card.append(from, plain, host);
    const made = { node: card, from, plain, words, host, reader: null, key: "" };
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
    say(card.from, nameOf(item));
    say(card.words, line || App.t("Needs you"));
    follow(card, item);
    if (card.reader) {
      App.orderAsks.draw(card.host, card.reader, item.task, node("projectPageTitle"));
      const at = card.host.firstElementChild;
      const actions = at?.querySelector(".agent-hold-actions");
      actions?.classList.toggle("has-continue", Boolean(actions.querySelector(":scope > .agent-hold-continue")));
      if (at && !at._way && at.matches(".is-question")) {
        at._way = true;
        const title = at.querySelector(".agent-hold-title"), way = given(Object.assign(element("button", "project-ask-way"), { type: "button" }));
        way.addEventListener("click", () => go(item.id));
        way.append(...title.childNodes);
        title.append(way);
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
    for (const [key, card] of [...cards]) if (!asks.some(item => item.id === key)) dropCard(key, card);
    inOrder(node("projectPageAsks"), asks.map(item => {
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
      else {
        const focused = one.contains(document.activeElement) ? document.activeElement : null;
        host.insertBefore(one, at);
        focused?.focus({ preventScroll: true });
      }
    }
  }

  // ---- What is at work, and what came of the rest --------------------------------------

  const SETTLE = "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM8.5 12.3l2.4 2.4 4.6-4.9";
  const entries = new Map();       // chat, task result or individual update -> its row
  const keyFor = item => item.key || item.id;
  function makeEntry(item) {
    const row = element("li", "project-entry"), open = Object.assign(element("button", "project-entry-open"), { type: "button" });
    const sign = element("span", "project-entry-sign"), name = given(element("span", "project-from-name")), time = given(element("span", "project-entry-time"));
    const line = element("span", "project-entry-line"), words = given(element("span", "project-entry-words"));
    sign.setAttribute("role", "img");
    line.append(words);
    open.append(sign, name, time, line);
    open.addEventListener("click", () => go(item.id));
    const start = Object.assign(element("button", "project-entry-start project-pill"), { type: "button", hidden: true, textContent: App.t("Start anyway") });
    // The list it stands in was open because nothing worked. It stays open for the next one.
    start.addEventListener("click", () => { chosen = openGroup() || chosen; App.connectTasks.begin(item.id); });
    const ways = element("div", "project-entry-ways");
    row.append(open, start, ways);
    const made = { changes: null, node: row, sign, name, time, line, words, start, ways, settle: null, react: null, state: null, pictures: "" };
    entries.set(keyFor(item), made);
    return made;
  }
  const wordsNow = item => {
    if (item.said) return item.said;
    if (item.state === "away") return App.t("Waiting for {computer}", { computer: App.connect.chatComputer(item.id) });
    if (!works(item)) return item.gist ? App.connectTasks.line({ state: "done", gist: item.gist }) : "";
    const task = App.connectTasks.get(item.id);
    // Answered here a moment ago, or on its way to another plan: its own words are over.
    if (item.state === "running" && ["asking", "later"].includes(task?.state)) return "";
    if (task?.state === "running" && !task.said && App.agentActivity.stepWords(task.step) === NO_STEP) return "";
    return task ? App.connectTasks.line(task) : App.t(item.state === "running" ? "Working" : "Waiting");
  };
  function dressLine(made, item, moves) {
    const words = wordsNow(item);
    // What it is doing changes under the reader's eyes; a result does not.
    if (moves && works(item)) App.taskRows.swap(made.words, words); else say(made.words, words);
    // Once a row at work had a line it keeps the room for it: nothing below it moves with each step.
    made.stepped = works(item) && (made.stepped || Boolean(words));
    made.line.hidden = !words && !made.stepped;
  }
  // `large`: the newest result, with all it says and shows.
  function dressEntry(made, item, large) {
    const { node: row, sign } = made;
    say(made.name, nameOf(item));
    dressLine(made, item, made.state === item.state);
    // The sentence above says the same moment.
    const told = large && !found.left && !found.asks.length && !found.busy && !found.others.length && item.time === found.since;
    say(made.time, works(item) || item.state === "away" || told ? "" : App.projectsPage.timeOf(item.time));
    row.classList.toggle("is-large", large);
    row.classList.toggle("is-long", large && made.words.textContent.length > LONG_WORDS);
    row.classList.toggle("is-bare", large && made.line.hidden);
    const override = item.state === "queued" && ["memory", "easy"].includes(item.task?.short);
    if (made.start.hidden === override) made.start.hidden = !override;
    if (override) made.start.setAttribute("aria-label", App.t("Start “{chat}” anyway", { chat: nameOf(item) }));
    if (made.state !== item.state) {
      made.state = row.dataset.state = item.state;
      const running = item.state === "running", fresh = item.state === "done";
      sign.hidden = !running && !fresh;
      sign.classList.toggle("spinner", running);
      sign.classList.toggle("visually-hidden", fresh);
      sign.setAttribute("aria-label", App.t(running ? "Working" : "Done, not opened yet"));
    }
    made.changes = App.taskRows.changes(made.changes, item.id, nameOf(item), !item.key?.startsWith("news ") && App.taskRows.left(item.id));
    if (made.changes && made.changes.parentNode !== row) row.append(made.changes);
    dressWays(made, item, large);
    row.classList.toggle("is-plain", made.line.hidden);
    const pictures = works(item) ? [] : large ? item.shown : (item.shown || []).slice(-1), key = pictures.map(picture => picture.id).join(), kept = row.querySelector(".project-entry-pictures");
    const broken = kept?.querySelector(".is-failed") && App.connect.devices().find(device => device.id === App.connect.chat(item.id)?.device)?.online;
    // The newest one's open large; in a small row a press on them is one on the row, which opens the chat.
    if (kept) kept.inert = !large;
    if (made.pictures === key && !broken) return;
    made.pictures = key;
    kept?.remove();
    if (!key) return;
    const frames = element("div", "project-entry-pictures");
    frames.inert = !large;
    // Large, one pages through all the task has shown, also what was over with its result.
    const all = item.pictures, gallery = all.map(({ id, width, height, title, svg }) => ({ fileId: id, name: "picture", mime: svg ? "image/svg+xml" : "image/png", title: title || item.title, width, height, removable: false, ...(svg ? { picture: "svg" } : {}) }));
    const among = file => ({ gallery, index: gallery.findIndex(one => one.fileId === file) });
    frames.append(...pictures.map(picture => App.agentWorkspace.pictureTile(item.id, { ...picture, title: picture.title || item.title }, among, all)));
    row.append(frames);
  }
  // What is over can go. The project chat stays: it is the field at the foot, and with it the project's thread.
  const settles = item => !item.lead && !works(item) && !NEEDS.includes(item.state) && item.state !== "away" && !item.key?.startsWith("news ")
    && App.bookmarkUi?.canSettle?.(item.id) === true;
  const says = item => item.gist || item.said;
  // A running answer hears its reactions in its chat, and a computer that is off hears none.
  const reacts = item => !item.key && ["", "done"].includes(item.state) && Boolean(says(item)) && computerOf(item)?.online !== false;
  function dressWays(one, item, large) {
    const may = settles(item);
    if (may && !one.settle) {
      one.settle = Object.assign(element("button", "project-entry-settle"), { type: "button", title: App.t("Settle") });
      one.settle.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SETTLE}"/></svg>`;
      one.settle.addEventListener("click", event => settle(one, item.id, event));
      // A key held down settles one, not all of them.
      one.settle.addEventListener("keydown", event => { if (event.repeat && event.key === "Enter") event.preventDefault(); });
      one.ways.append(one.settle);
    } else if (!may && one.settle) { one.settle.remove(); one.settle = null; }
    one.settle?.setAttribute("aria-label", App.t("Settle {name}", { name: nameOf(item) }));
    const react = large && reacts(item);
    if (react && App.later?.ready("reaction-bar") === false) App.later.load("reaction-bar", { quiet: true }).then(there => { if (there) schedule(); });
    else if (react && App.reactionBar?.pill) {
      // Named by its words: another answer of the chat has no mark yet.
      const spec = { turnId: `${item.id} ${App.reactions.quoteOf(says(item))}`, tell: text => tell(item.id, text) };
      one.react = App.reactionBar.pill(one.react, spec, "project-entry-react");
      if (one.react.parentNode !== one.ways) one.ways.prepend(one.react);
    } else if (one.react) { one.react.remove(); one.react = null; }
    one.node.dataset.ways = String(one.ways.childElementCount);
  }
  // The next row comes to stand under the resting pointer: until it stands there a click at the same place is the second
  // half of a double click, not a wish.
  let deaf = null, onward = "";
  const SAME_PLACE = 12;
  function settle(one, chat, event) {
    const keyboard = event.detail === 0;
    const rows = [...node("projectPageInner").querySelectorAll(".project-entry")].filter(row => row.checkVisibility?.() !== false && row.querySelector(".project-entry-settle"));
    const at = rows.indexOf(one.node), next = rows[at + 1] || rows[at - 1];
    onward = keyboard ? [...entries].find(([, other]) => other.node === next)?.[0] || "" : "";
    if (!keyboard) deaf = { until: performance.now() + (App.motion?.ms?.("layer") ?? 320) + 60, x: event.clientX, y: event.clientY };
    App.bookmarkUi.settleChats([chat], { stay: true });
    schedule();
  }
  // What a reaction says goes to the chat of the result, where the answer to it comes.
  async function tell(chat, text) {
    await go(chat);
    return shown() === chat && !registry().opening() ? App.agentChat.tell(text) : false;
  }
  const rowsOf = (items, large = false) => items.map(item => {
    const made = entries.get(keyFor(item)) || makeEntry(item);
    dressEntry(made, item, large);
    return made.node;
  });
  function openGroup() {
    if (chosen && !found[chosen].length) chosen = null;
    return chosen ?? (!found.working.length && found.waiting.length ? "waiting" : "");
  }
  const seen = list => (whole.has(list) ? found[list] || [] : (found[list] || []).slice(0, list === "working" && found.asks.length ? BELOW_ASKS : TASK_PREVIEW));
  const results = () => (more ? found.latest : found.latest.slice(0, SHOWN));
  // An account project knows which chats it lacks. A folder project can
  // have tasks further down its computer's list without knowing their ids.
  function hasOlder(project) {
    const device = project?.folder?.device;
    return App.connectChats?.hasMore?.(device) && (device || (projects.onPage(id) && projects.absent().length));
  }
  async function older(event) {
    if (!found || !isOpen() || id !== idOfPath()) return;
    const project = projects.about(id), which = id, account = window.auth?.currentUser;
    if (!project) return;
    const current = () => isOpen() && id === which && idOfPath() === which && window.auth?.currentUser === account;
    const count = projects.chatsOf(id).length, button = event.currentTarget, held = document.activeElement === button;
    button.disabled = true;
    say(button, App.t("Loading chats…"));
    try {
      // As in search, bound a single request to look further through unrelated chats.
      for (let page = 0; page < 10 && current() && hasOlder(project); page += 1) {
        const loaded = await App.connectChats.loadMore(project.folder?.device);
        if (!loaded) {
          if (current()) App.showPopup?.("This project’s chats couldn’t be loaded. Try again.");
          break;
        }
        if (projects.chatsOf(which).length > count) break;
      }
    } finally {
      button.disabled = false;
      say(button, App.t("Look for older tasks"));
      // A disabled button loses the keyboard.
      if (held && document.activeElement === document.body) button.focus({ preventScroll: true });
      if (current()) schedule();
    }
  }
  function drawEntries() {
    const { latest, working, waiting, finished } = found, group = openGroup();
    const atWork = seen("working"), tasks = seen(group), [newest, ...before] = results();
    const wanted = new Set([...atWork, ...tasks, ...results()].map(keyFor));
    for (const [key, made] of entries) if (!wanted.has(key)) { made.node.remove(); entries.delete(key); }
    inOrder(node("projectPageNewest"), rowsOf(newest ? [newest] : [], true));
    node("projectPageNews").hidden = !newest;
    inOrder(node("projectPageWorking"), rowsOf(atWork));
    node("projectPageWorking").hidden = !atWork.length;
    const left = working.length - atWork.length, rest = node("projectPageWork");
    rest.hidden = !left;
    if (left) say(rest.firstChild, some(left, "1 more", "{count} more"));
    for (const [key, [id, one, many]] of Object.entries(GROUPS)) {
      const button = node(id), list = node(button.getAttribute("aria-controls")), count = found[key].length;
      button.hidden = !count;
      if (count) say(button.firstChild, some(count, one, many));
      button.setAttribute("aria-expanded", String(key === group));
      list.hidden = key !== group;
      if (!list.hidden) inOrder(list, rowsOf(tasks));
    }
    const counts = left || Object.keys(GROUPS).some(key => found[key].length), project = projects.about(id), older = node("projectPageOlder");
    node("projectPageTasks").querySelector(".project-counts").hidden = !counts;
    node("projectPageAll").hidden = !group || tasks.length === found[group].length;
    node("projectPageEasy").hidden = group !== "waiting" || !found.easy;
    // While something works nobody looks for what was before it.
    older.hidden = !hasOlder(project) || !(group === "finished" || group === "others" || more || (!finished.length && !working.length && !waiting.length));
    node("projectPageTasks").hidden = !counts && !atWork.length && older.hidden;
    inOrder(node("projectPageLatest"), rowsOf(before));
    node("projectPageRest").hidden = !before.length;
    node("projectPageMore").hidden = more || latest.length <= SHOWN;
    // Where nothing works or waits, the counts only lead to what is over: they stand below the results. Moved under
    // somebody's hand, their button would lose the focus.
    const part = node("projectPageTasks"), last = !atWork.length && !waiting.length, above = node(last ? "projectPageRest" : "projectPageNews");
    if (part.previousElementSibling !== above && !part.contains(document.activeElement)) { above.after(part); moved = part; }
  }
  // A row or a button can go while the keyboard is on it: it goes on at what took its place, or at the name of the project.
  function minding(change) {
    const held = document.activeElement, row = node("projectPageInner").contains(held) ? held.closest(".project-entry") : null;
    const ours = Boolean(node("projectPageInner").contains(held));
    change();
    const gone = one => !one?.isConnected || Boolean(one.closest("[hidden]"));
    const next = onward && gone(row) ? entries.get(onward) : null;
    if (gone(row)) onward = "";
    if (next?.settle) { next.settle.focus({ preventScroll: true }); return; }
    if (!ours || !gone(held) || ![held, document.body].includes(document.activeElement)) return;
    (gone(row) ? node("projectPageTitle") : row.querySelector(".project-entry-open")).focus({ preventScroll: true });
  }
  // Between two drawings only what those at work are doing moves on, and their clocks.
  function stepOn() {
    if (!isOpen() || drawn !== id) return;
    for (const item of found?.working || []) if (entries.has(item.id)) dressLine(entries.get(item.id), item, true);
  }

  // ---- Nothing jumps -----------------------------------------------------------------

  // What comes makes room little by little: what stood there glides to its new place, and where the reader has scrolled,
  // it stays where it is instead.
  let deep = false;
  function shifting(change) {
    // Never animate a group and its children together: that doubles the
    // first displacement when a worker changes group.
    const inner = node("projectPageInner"), flow = () => [...inner.querySelectorAll(".project-ask, .project-entry, .project-counts, .project-more")];
    if (deep || drawn !== id || inner.hidden || !isOpen() || document.hidden || App.projectsPage?.moving()) { change(); return; }
    const top = one => one.getBoundingClientRect().top;
    const scrolled = window.scrollY > 40;
    const moves = !scrolled && !App.motion?.reduced?.() && inner.animate;
    if (!moves && !scrolled) { change(); return; }
    const before = new Map(), hosts = new Map();
    for (const one of flow()) {
      const rect = one.getBoundingClientRect();
      if (rect.top >= window.innerHeight) break;
      if (rect.bottom > 0) { before.set(one, rect.top); hosts.set(one, one.parentNode); }
    }
    deep = true;
    moved = null;
    try { change(); } finally { deep = false; }
    if (scrolled) {
      // What went from the newest to those before it is not where the reader was, nor is a part that has another place.
      const held = [...before.keys()].find(one => one.isConnected && one.parentNode === hosts.get(one) && !moved?.contains(one) && !one.closest("[hidden]"));
      if (held) {
        const by = top(held) - before.get(held);
        if (Math.abs(by) >= 1) window.scrollBy(0, by);
      }
      return;
    }
    const timing = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("out") || "ease-out" };
    const visible = [];
    for (const one of flow()) {
      const rect = one.getBoundingClientRect();
      if (rect.top >= window.innerHeight) break;
      if (rect.bottom > 0) visible.push([one, before.has(one) ? before.get(one) - rect.top : null]);
    }
    for (const [one, by] of visible) {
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
    if (now !== id) turnTo(now);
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
    if (!project) node("projectPageChat").hidden = true;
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
    draw(project);
    lay(found.main);
    field(found.main);
  }
  function turnTo(which) {
    id = which;
    more = false;
    chosen = null;
    quietAt = 0;
    whole.clear();
    found = null;
    clear();
  }
  function draw(project) {
    found = lists();
    const title = node("projectPageTitle"), standing = node("projectPageStanding"), said = sentence(found);
    say(title, project.name);
    title.classList.toggle("is-long", project.name.length > LONG_NAME);
    say(standing, said || "");
    if (standing.hidden !== (said === "")) standing.hidden = said === "";
    const chat = node("projectPageChat"), label = App.t(found.news ? "Open project chat, new answer" : "Open project chat");
    chat.hidden = !found.main;
    chat.classList.toggle("has-news", found.news);
    if (chat.getAttribute("aria-label") !== label) { chat.setAttribute("aria-label", label); chat.title = label; }
    const device = project.folder?.device || App.connect.chat(found.main?.id || "")?.device;
    const easy = device && (App.connectAccess?.of?.(device)?.easy === true
      || found.waiting.some(({ task }) => task?.device === device && task.short === "easy"));
    found.easy = Boolean(easy && App.computerLoad?.goEasy);
    found.device = device;
    const next = JSON.stringify([found.asks, seen("working"), seen(openGroup()), results()]
      .map(group => group.map(keyFor)));
    const update = () => minding(() => {
      drawAsks(found.asks);
      drawEntries();
    });
    if (next === layout) update(); else shifting(update);
    layout = next;
    drawn = id;
  }
  function behind(which) {
    const project = projects.about(which);
    if (isOpen() || !project) return false;
    if (id !== which) turnTo(which);
    node("projectPageStart").hidden = node("projectPageEmpty").hidden = true;
    node("projectPageInner").hidden = node("projectPageMenu").hidden = false;
    draw(project);
    return true;
  }

  // Its rows are somebody's words: they go with the project, and with the account that signs out.
  function clear() {
    layout = "";
    drawn = "";
    for (const { node: card, reader } of cards.values()) { reader?.close(); card.remove(); }
    for (const made of entries.values()) made.node.remove();
    for (const map of [cards, answered, entries]) map.clear();
  }

  // Into one of its chats, from which Back leads here. Resolves once it is there.
  function go(chat) {
    const there = shown() === chat && !registry().opening();
    if (!there && touch()) {
      // The local store can take several frames. Leave the project painted
      // until the chosen chat or its own loading view can replace it.
      const from = id;
      return window.openBookmark?.(chat, { fromProject() {
        if (!isOpen() || id !== from || idOfPath() !== from) return false;
        laid = null;
        App.watch.onward(chat);
        // A different chat can already be in the local store. It will
        // measure its first turns before the app answers about the editor.
        App.nativeChat?.prepareThread?.();
        return true;
      } });
    }
    laid = null;
    App.watch.onward(chat);
    if (there) {
      App.nativeChat?.prepareThread?.();
      App.chatScroll?.opened?.({ running: works(App.connectTasks.get(chat) || {}) });
      return true;
    }
    return window.openBookmark?.(chat);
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
    clearTimeout(scrolling);
    scrolling = 0;
    pending = false;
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
    if (!isOpen()) return;
    if (scrolling) { pending = true; return; }
    // Steps come many times a second: they write into the rows that are there.
    if (change.steps || change.tick) { stepping ||= requestAnimationFrame(() => { stepping = 0; stepOn(); }); return; }
    if (!frame && isOpen()) frame = requestAnimationFrame(render);
  }

  // A programmatic correction during iOS momentum stops that momentum.
  // Coalesce the updates, never a choice of project or a direct send.
  window.addEventListener("scroll", () => {
    if (!isOpen() || !touch()) return;
    clearTimeout(scrolling);
    scrolling = setTimeout(() => {
      scrolling = 0;
      if (pending) { pending = false; schedule(); }
    }, 120);
  }, { passive: true });

  // WebKit can blur on touch-down, then deliver the click to an update as
  // the keyboard moves away. The first tap outside an empty editor dismisses it.
  let dismissing = false;
  document.addEventListener("pointerdown", event => {
    dismissing = event.pointerType === "touch" && isOpen() && !words().trim()
      && document.activeElement === node("questionInput") && Boolean(event.target.closest?.("#projectPageInner"))
      && !event.target.closest(".project-counts, .project-ask, .project-entry-start, .project-more");
  }, true);
  node("projectPageInner")?.addEventListener("click", event => {
    if (!dismissing || !event.detail || !event.target.closest?.(".project-entry-open")) return;
    dismissing = false;
    event.preventDefault();
    event.stopPropagation();
    node("questionInput")?.blur();
  }, true);

  for (const type of ["pointerdown", "click"]) {
    node("projectPageInner")?.addEventListener(type, event => {
      if (event.pointerType === "touch" || !deaf || performance.now() >= deaf.until || (type === "click" && !event.detail)
        || Math.hypot(event.clientX - deaf.x, event.clientY - deaf.y) > SAME_PLACE) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }

  node("projectPageBack")?.addEventListener("click", () => App.watch.openProjects({ anew: false }));
  node("projectPageChat")?.addEventListener("click", () => {
    if (isOpen() && id === idOfPath() && found?.main) go(found.main.id);
  });
  node("projectPageEasy")?.addEventListener("click", async event => {
    const button = event.currentTarget, device = found?.device, held = document.activeElement === button;
    if (!device || !isOpen() || id !== idOfPath()) return;
    button.disabled = true;
    try {
      const trouble = await App.computerLoad.goEasy(device, false);
      if (!trouble && found?.device === device) button.hidden = true;
      App.toast?.(trouble ? { message: trouble, tone: "error" }
        : { message: App.t("Go easy is off on {computer}.", { computer: App.connect.deviceName(device) }) });
    } finally {
      button.disabled = false;
      if (held && [button, document.body].includes(document.activeElement)) (button.hidden ? node("projectPageTitle") : button).focus({ preventScroll: true });
    }
  });
  const current = () => Boolean(found) && isOpen() && id === idOfPath();
  for (const [key, [button]] of Object.entries(GROUPS)) {
    node(button)?.addEventListener("click", () => {
      if (!current()) return;
      chosen = openGroup() === key ? "" : key;
      whole.delete(key);
      minding(drawEntries);
    });
  }
  // The button goes, so the keyboard goes on with the first row it brought.
  function unfold(list, open) {
    const from = node(list).children.length;
    open();
    drawEntries();
    (node(list).children[from]?.querySelector("button") || node("projectPageTitle")).focus({ preventScroll: true });
  }
  node("projectPageWork")?.addEventListener("click", () => { if (current()) unfold("projectPageWorking", () => whole.add("working")); });
  node("projectPageAll")?.addEventListener("click", () => {
    const group = current() && openGroup();
    if (group) unfold(node(GROUPS[group][0]).getAttribute("aria-controls"), () => whole.add(group));
  });
  node("projectPageOlder")?.addEventListener("click", older);
  node("projectPageMore")?.addEventListener("click", () => { if (current()) unfold("projectPageLatest", () => { more = true; }); });
  node("projectPageMenu")?.addEventListener("click", event => {
    const { folder } = projects.about(id) || {};
    App.projectMenu.open(event.currentTarget, id, { keyboard: event.detail === 0, chat: Boolean(found?.main),
      place: [folder ? App.connect.deviceName(folder.device) : "", folder?.place].filter(Boolean).join(" · "),
      stop: found?.busy ? () => stopAll() : null });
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

  App.projectPage = Object.freeze({ render: () => render(), stopAll, target, show, leaves, gone, behind, laying: () => laying,
    // The chat the person left for the page ("" for a new one), while another one stands there only for the page;
    // else null (chat-address.js).
    before: () => (still() ? laid.before : null) });
  render();
})();
