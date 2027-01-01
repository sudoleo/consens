// App.connectSeveral: one question to several models of the user's own plans
// at once (docs/connect.md, "Several models at once"). Two halves: the choice
// in the model menu (model-picker.js draws it, agent-chat.js sends it), and
// the answers side by side in the place of the one answer, until the person
// goes on with one of them. Each answer is a chat of its own on that computer
// (connect-reader.js); the step `ask_several` names them.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // As many as the computer asks (connect/several.mjs).
  const MOST = 4;
  const STEP = "ask_several";
  const HEX = /^[0-9a-f]{32}$/;

  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    if (tag === "button") node.type = tag;
    node.append(...parts);
    return node;
  };
  function say(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  function given(tag, name) {
    const node = element(tag, name);
    node.dataset.i18nSkip = "";
    return node;
  }

  // --- The choice --------------------------------------------------------------------
  // It holds for one message, and only as long as the model in the picker is
  // one of it: whoever picks another way asks one model again.

  let ids = null;
  const select = () => document.getElementById("agentModelDropdown");
  const base = () => { const entry = App.connect?.entry?.(select()?.value); return entry?.available && entry.plan !== "auto" ? entry : null; };
  const onDevice = device => (App.connect?.groups?.() || []).flatMap(group => group.models)
    .filter(model => model.available !== false && model.device_id === device);

  function shown() {
    window.syncCustomModelPickers?.();
    App.renderComposerMode?.();
  }
  function on() {
    if (ids && !ids.includes(select()?.value)) ids = null;
    return Boolean(ids);
  }
  // Whether there is a second model to ask on the computer of the first.
  function offered() {
    const first = base();
    return Boolean(first && onDevice(first.device_id).length > 1);
  }
  function set(value) {
    ids = value && offered() ? [select().value] : null;
    shown();
  }
  // The same models once more, after a message to them came to nothing. Only
  // while the picker still has one of them and all of them can be asked.
  function again(several, device) {
    const found = several.map(one => App.connect.entry({ model_id: one.model_id, device_id: device }));
    if (found.length < 2 || !found.every(entry => entry?.available) || !found.some(({ id }) => id === select()?.value)) return;
    ids = found.map(({ id }) => id);
    shown();
  }
  const together = id => onDevice(base()?.device_id).some(model => model.id === id);
  const marked = id => on() && ids.includes(id);
  function blocked(id) {
    if (!on() || marked(id)) return false;
    return ids.length >= MOST || !together(id);
  }
  // `move(id)` puts another model into the picker when the one there leaves.
  function flip(id, move) {
    if (!on() || blocked(id)) return;
    if (!ids.includes(id)) ids = [...ids, id];
    else if (ids.length > 1) {
      const rest = ids.filter(item => item !== id);
      if (select().value === id) { ids = null; move(rest[0]); }
      ids = rest;
    }
    shown();
  }
  function chosen() {
    if (!on()) return [];
    const found = ids.map(id => App.connect.entry(id)).filter(entry => entry?.available);
    return found.length > 1 ? found : [];
  }

  // --- What a turn says about it --------------------------------------------------------

  // Named fields, short, text: as little believed as the rest from there.
  function read(settings) {
    const several = (Array.isArray(settings?.several) ? settings.several : []).slice(0, MOST)
      .filter(one => one && App.connect?.planOf?.(one.model_id)).map(one => ({
        model_id: String(one.model_id), label: String(one.label || "").slice(0, 80),
        ...(typeof one.answered_model === "string" && { answered_model: one.answered_model.slice(0, 80) }), reasoning_effort: String(one.reasoning_effort || "default").slice(0, 20),
        ...(Array.isArray(one.at) && one.at.length === 2 && one.at.every(Number.isInteger) ? { at: one.at } : {}) }));
    if (several.length < 2) return {};
    return { several, ...(HEX.test(settings.picked || "") ? { picked: settings.picked } : {}) };
  }
  const helpersIn = events => App.connectHelpers?.read(events?.findLast?.(item => item?.name === STEP)?.helpers) || [];
  const undecided = turn => Boolean(turn?.agent_settings?.several && !turn.agent_settings.picked);
  const wordsOf = (turn, index) => {
    const at = turn.agent_settings.several[index]?.at;
    return at ? String(turn.consensus || "").slice(...at) : "";
  };
  // One that broke off has words too, but cannot be taken.
  const finished = (turn, helpers, index) => (helpers[index]?.state === "done" ? wordsOf(turn, index) : "");
  // Which answer a next question to this model goes on from: the computer
  // decides the same way (connect/several.mjs fitting).
  function fitting(turn, modelId) {
    if (!undecided(turn)) return "";
    const helpers = helpersIn(turn.agent_activity);
    const index = turn.agent_settings.several.findIndex((one, place) => one.model_id === modelId && finished(turn, helpers, place));
    return helpers[index]?.id || "";
  }
  // The turn as it is once this answer is taken, until the computer says it itself.
  function taken(turn, id) {
    if (!turn?.agent_settings?.several) return null;
    const helpers = helpersIn(turn.agent_activity);
    const index = helpers.findIndex(helper => helper.id === id);
    const one = turn.agent_settings.several[index];
    const text = one && finished(turn, helpers, index);
    if (!text) return null;
    const { model_id, reasoning_effort, answered_model } = one;
    return { ...turn, status: "completed", consensus: text, agent_settings: { ...turn.agent_settings, model_id, label: App.answerModel(one).label, answered_model, reasoning_effort,
      selection: { model_id, reasoning_effort, device_id: turn.agent_settings.device_id }, picked: id } };
  }

  // --- Side by side ----------------------------------------------------------------------

  function build(view) {
    const host = element("div", "several");
    host.role = "group";
    host.ariaLabel = App.t("{count} answers", { count: view.several.length });
    host.style.setProperty("--several", view.several.length);
    const tabs = element("div", "several-tabs");
    tabs.role = "tablist";
    tabs.ariaLabel = App.t("Answers");
    const grid = element("div", "several-grid");
    host.append(tabs, grid);
    const own = { host, tabs, grid, key: view.key, device: view.device, closed: false };
    own.columns = view.several.map((one, index) => column(own, one, index));
    show(own, 0);
    return own;
  }

  function column(own, one, index) {
    const { model_id } = one;
    const plan = App.connect?.planOf?.(model_id) || "";
    const id = `several-${crypto.randomUUID().slice(0, 8)}-${index}`;
    const made = { index, plan };
    const name = () => given("span", "several-label");
    const mark = () => {
      const node = element("span", "helper-mark", App.connectHelpers.mark(plan));
      node.ariaHidden = "true";
      return node;
    };
    made.heading = name();
    made.name = element("button", "several-name", [mark(), made.heading]);
    made.name.title = App.t("Open this answer on its own");
    made.name.addEventListener("click", () => { if (made.helper) App.connectHelpers.open(made.helper, own.device, made.name, { columns: true }); });
    made.time = given("span", "helper-time");
    made.take = element("button", "connect-btn is-quiet is-small several-take", [App.t("Go on with this")]);
    made.take.addEventListener("click", () => { if (made.helper && !own.picking) own.pick?.(made.helper.id); });
    made.body = element("div", "several-body consensus-answer-body markdown-content");
    made.files = element("div", "several-files");
    made.changes = element("div", "several-changes");
    made.said = given("p", "several-said");
    made.line = given("p", "several-line");
    made.hold = element("div", "several-hold agent-hold");
    made.hold.hidden = true;
    made.node = element("section", "several-answer", [element("header", "several-head", [made.name, made.time, made.take]), made.body, made.changes, made.files, made.said, made.line, made.hold]);
    made.node.id = id;
    made.sign = element("span", "helper-sign");
    made.caption = name();
    made.tab = element("button", "several-tab", [mark(), made.caption, made.sign]);
    made.tab.id = `${id}-tab`;
    made.tab.role = "tab";
    made.tab.setAttribute("aria-controls", id);
    made.tab.addEventListener("click", () => show(own, index));
    made.tab.addEventListener("keydown", event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const next = (index + step + own.columns.length) % own.columns.length;
      show(own, next);
      own.columns[next].tab.focus();
    });
    own.tabs.append(made.tab);
    own.grid.append(made.node);
    return made;
  }

  // Where only one fits, the others wait behind their names.
  function show(own, index) {
    own.columns.forEach((one, place) => {
      one.node.toggleAttribute("data-shown", place === index);
      one.tab.ariaSelected = String(place === index);
      one.tab.tabIndex = place === index ? 0 : -1;
    });
  }

  const works = helper => !helper || helper.state === "queued" || helper.state === "running";

  function draw(own, one) {
    if (own.closed) return;
    const { helper, reader } = one;
    const saved = own.turn ? wordsOf(own.turn, one.index) : "";
    const text = saved || (reader?.turn ? String(reader.turn.consensus || "") : reader?.text) || "";
    const running = !own.turn && works(helper) && !reader?.turn;
    if (text !== one.text) {
      one.text = text;
      if (text) window.morphMarkdown(one.body, text);
      else one.body.replaceChildren();
    }
    if (helper) App.connectHelpers.keepTime(one.time, helper, own.device, { words: true });
    App.connectHelpers.sign(one.sign, own.turn && works(helper) ? "failed" : running && helper?.waiting ? "asking" : helper?.state || "queued");
    App.connectHold?.draw(one.hold, running ? reader : null, { provider: App.connect?.PROVIDERS?.[one.plan]?.name || one.label, focus: one.name });
    // Its words between two steps leave the answer's place: the newest sentence stays over the line, as in a chat with one model.
    say(one.said, running && !text ? App.agentActivity.newestSentence(reader?.events) : "");
    one.said.hidden = !one.said.textContent;
    // Under the words, so that nothing moves up when it goes.
    // While it writes, the words say that it works.
    const step = !helper ? App.t("Thinking…") : !text || (running && helper.step) ? App.connectHelpers.line(helper, own.device) : "";
    say(one.line, step || (text ? "" : App.t("No answer")));
    one.line.classList.toggle("is-live", running);
    one.line.hidden = !one.line.textContent || !one.hold.hidden;
    // An answer that is still being written can be cut short, not taken.
    one.take.hidden = !own.pick || helper?.state !== "done" || !text;
    one.take.disabled = Boolean(own.picking);
    one.node.classList.toggle("is-left", Boolean(own.picking) && own.picking !== helper?.id);
    one.name.disabled = !helper;
    if (["done", "failed"].includes(helper?.state) && !one.listed) {
      one.listed = true;
      if (helper.copy) App.projectChanges?.follow(one.changes, { chat: App.connect.chatId(own.device, helper.id) }).catch(() => {});
      App.agentWorkspace?.besideFiles?.(one.files, App.connect.chatId(own.device, helper.id)).catch(() => {});
    }
  }

  function follow(own, one, helper) {
    const before = one.helper;
    one.helper = helper;
    if (own.turn || !helper) return;
    if (!one.reader) {
      one.reader = App.connectReader?.open({ helper, device: own.device, changed: () => draw(own, one) }) || null;
      one.reader?.load();
    } else if (before !== helper) one.reader.told(helper);
  }

  function close(own) {
    own.closed = true;
    for (const one of own.columns) one.reader?.close();
  }

  // `answer`: an .agent-answer. `view`: { key, device, several, helpers, turn
  // (once it is over), pick(id), picking }, or null for an answer like any other.
  function render(answer, view) {
    if (!answer) return;
    let own = answer._several;
    if (own && (!view || own.key !== view.key || !own.host.isConnected)) {
      close(own);
      own.host.remove();
      own = answer._several = null;
    }
    answer.classList.toggle("is-several", Boolean(view));
    if (!view) return;
    if (!own) {
      own = answer._several = build(view);
      (answer.querySelector(":scope > .agent-answer-activity") || answer.firstElementChild).after(own.host);
    }
    Object.assign(own, { turn: view.turn || null, pick: view.pick || null, picking: view.picking || "" });
    own.columns.forEach((one, index) => {
      const helper = view.helpers[index];
      const column = view.several[index];
      const label = App.answerModel(helper?.label && !column.at ? { ...helper, model_id: column.model_id } : column).label;
      if (label !== one.label) {
        one.node.ariaLabel = one.heading.textContent = one.caption.textContent = one.label = label;
        one.take.ariaLabel = App.t("Go on with this: {model}", { model: label });
      }
      follow(own, one, helper);
      draw(own, one);
      // What the page has now is what was kept: nothing is left to listen for.
      if (own.turn) { one.reader?.close(); one.reader = null; }
    });
  }

  // A saved turn, in the open chat (with `pick`) or in its history.
  function renderTurn(answer, turn, { pick = null, picking = "" } = {}) {
    render(answer, undecided(turn) && turn.status !== "pending" ? { key: turn.id || turn.turn_id, device: turn.agent_settings.device_id,
      several: turn.agent_settings.several, helpers: helpersIn(turn.agent_activity), turn, pick, picking } : null);
  }

  // --- What the project does not have yet --------------------------------------------------
  // The connected anchor limits polling to the lifetime of the answer.
  // Only the project panel renders the files and transfer actions.
  const lists = new Set();
  function drop(list) {
    list.host.remove();
    lists.delete(list);
  }
  function put(body, place, wanted) {
    let list = body[place];
    if (list && list.key !== wanted?.key) {
      drop(list);
      list = body[place] = null;
    }
    if (!list && wanted) {
      list = body[place] = { ...wanted, inline: true, host: element("div", "several-missing"), after: "", soon: 0 };
      list.host.hidden = true;
      lists.add(list);
    }
    if (!list) return;
    const above = App.answerTail?.(body) || body;
    if (above !== list.host && above.nextElementSibling !== list.host) above.after(list.host);
  }
  function missing(body, turn) {
    if (!body) return;
    const id = turn && turn.status !== "pending" ? String(turn.id || turn.turn_id || "") : "";
    const own = id ? App.connect?.chat?.(turn.plan_chat) : null;
    const picked = own && turn.agent_settings?.picked;
    const helper = picked && helpersIn(turn.agent_activity).find(item => item.id === picked && item.copy);
    const chat = turn?.plan_chat, at = String(turn?.created_at || "0");
    const keyOf = what => JSON.stringify([window.auth?.currentUser?.uid, chat, id, what]);
    // Only the newest answer of a chat has the list of its own copy.
    const newest = own && App.connect.project?.(chat)?.copy && ![...lists].some(list => list.own && list.chat === chat && list.at > at);
    if (newest) for (const list of lists) if (list.own && list.chat === chat && list.turn !== id) drop(list);
    put(body, "_apart", newest ? { key: keyOf("copy"), own: true, at, chat, answer: chat, turn: id, bring: () => App.agentChat.bringOver(App.t("Combine the changes with those made in the project."), id), order: words => App.agentChat.bringOver(words, id, chat) } : null);
    // A choice the computer refused is taken back, and another one can follow in the same turn.
    put(body, "_missing", helper ? { key: keyOf(picked), chat, answer: App.connect.chatId(own.device, picked), turn: id,
      bring: () => App.agentChat.bringOver(App.t("Bring the changes from {name}’s answer into the project.", { name: helper.label }), id) } : null);
    if (!own) return;
    for (const one of lists) {
      if (one.shown && !one.host.isConnected) lists.delete(one);
      else if (one.chat === chat && at > one.after) {
        one.after = at;
        // A chat that opens draws all its answers at once.
        one.soon ||= setTimeout(() => { one.soon = 0; one.shown = true; if (lists.has(one)) look(one); });
      }
    }
  }
  // A program that can write there itself does so on the click; for an older one the chat's AI is asked.
  async function follows(host, list) {
    const { device } = App.connect.chat(list.chat);
    // Nobody clicked: a slow line or none is no news. It is asked again when the chat is drawn or the line is back.
    if (await App.later?.load("project-files", { quiet: true }) === false) throw new Error("not there yet");
    if (list.own || App.connect.devices?.().find(({ id }) => id === device)?.copies) await App.connectCopy.follow(host, list);
    else await App.projectChanges?.follow(host, { chat: list.answer, bring: list.bring, apart: list.apart, summary: list.inline && !list.apart });
  }
  function look(list) {
    list.lost = false;
    follows(list.host, list).then(() => App.connectPanel?.refresh()).catch(() => { list.after = ""; list.lost = true; });
  }
  window.addEventListener("online", () => { for (const list of lists) if (list.lost && list.host.isConnected) look(list); });
  // What of it still waits, for the panel beside the chat (connect-panel.js).
  const waiting = chat => [...lists].filter(list => list.chat === chat && list.host.isConnected && (list.host._remaining || list.host._changes?.count || list.host._copy?.summary))
    .map(list => ({ list, own: list.own === true, answer: list.answer, files: list.host._remaining ?? list.host._changes?.count ?? 0, ...list.host._copy?.summary }));

  window.addEventListener("consensio:auth-state", () => { ids = null; lists.forEach(drop); });
  App.connectSeveral = Object.freeze({ STEP, on, offered, set, again, together, marked, blocked, flip, chosen, read, helpersIn, undecided, wordsOf, fitting, taken, render, renderTurn, missing, waiting, follows });
})();
