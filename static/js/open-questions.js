// =====================================================================
// open-questions.js
// App.openQuestions: what an answer leaves for the person to decide, under
// the newest answer of its chat. The model does not wait for it. A question
// is over once it was answered or put away, never because it was read.
//
// The chat's entry (window.bookmarksData `questions`) is the one place that
// says what is open: app/services/agent_questions.py for a chat at consens,
// connect/questions.mjs for one on the user's computer. Every sign takes it
// from there, through App.connectTasks (`over`).
//
// What is picked here goes out as a message in words. It allows nothing: an
// approval has its own card (#agentHold) and its own request.
//
// The answer also has its questions as text, for whoever cannot show them
// (a copy, a shared page, another app). That text is left out while they
// stand below to be answered (`shown`, `under`).
//
//   read(raw)          the questions of an entry, believed as little as anything a model wrote
//   of(chat)           what is open there and was not answered on this page
//   shown(turn, text)  the answer's text without what stands below it
//   under(body, turn)  the answer `turn` stands in `body`
//   over(tasks)        puts the chats that wait for an answer into the tasks (connect-tasks.js)
//   changed()          an entry, a message or the chat on screen changed
//   close(chat, ids)   puts them away without a word
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const MOST = 3, MOST_OPTIONS = 4, QUESTION_CHARS = 240, OPTION_CHARS = 80, OWN_CHARS = 1000;
  const CLOSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  const t = (words, vars) => App.t(words, vars);
  const byId = id => document.getElementById(id);
  const record = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const text = (value, most) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");

  function read(raw) {
    return (Array.isArray(raw) ? raw : []).slice(0, MOST).filter(record).map(one => ({
      id: /^[0-9a-f]{8}$/.test(one.id) ? one.id : "", question: text(one.question, QUESTION_CHARS),
      options: (Array.isArray(one.options) ? one.options : []).slice(0, MOST_OPTIONS).map(option => text(option, OPTION_CHARS)).filter(Boolean),
      ...(one.recommended === true ? { recommended: true } : {}) })).filter(one => one.id && one.question && one.options.length > 1);
  }

  // ---- What is open ----------------------------------------------------------------

  const entryOf = chat => (window.bookmarksData || []).find(item => item?.id === chat) || null;
  // Put away here, and its home has not said so yet.
  const shut = new Set();
  const ENDED = ["failed", "canceled"];

  // Answered by a message of this page that is on its way: the sign goes with the tap, not with the reply to it.
  function answered(chat) {
    const ids = new Set(shut);
    for (const run of App.runRegistry?.list?.() || []) {
      if (run.bookmark?.id !== chat) continue;
      if (!ENDED.includes(run.status)) for (const id of run.metadata?.settles || []) ids.add(id);
      for (const item of run.metadata?.queue || []) for (const id of item.answers || []) ids.add(id);
    }
    for (const id of App.connectOutbox?.answers?.(chat) || []) ids.add(id);
    return ids;
  }
  function openOf(entry) {
    if (!entry?.questions?.length) return [];
    const over = answered(entry.id);
    return entry.questions.filter(({ id }) => !over.has(id));
  }
  const of = chat => openOf(chat ? entryOf(chat) : null);

  function over(tasks) {
    for (const entry of window.bookmarksData || []) {
      const [first] = openOf(entry), task = tasks.get(entry.id);
      if (!first || ["asking", "failed"].includes(task?.state)) continue;
      const since = App.chatList?.toTime?.(entry.timestamp) || 0;
      // `behind`: how the chat stands apart from that, "" for one at rest.
      tasks.set(entry.id, { device: "", run: "", request: "", plan: App.connect?.author?.(entry.id) || "", label: "", since, ended: since,
        code: "", gist: "", resets_at: "", step: null, said: "", title: entry.title || entry.query || "", ...task,
        id: entry.id, state: "asking", behind: task?.state || "", ask: "", questions: [], asks: first.question });
    }
    return tasks;
  }

  // ---- The text at the end of the answer ---------------------------------------------

  const stands = asked => {
    const ids = Array.isArray(asked?.ids) ? asked.ids : [];
    return Boolean(asked?.text) && ids.length > 0 && of(front()).some(({ id }) => ids.includes(id));
  };
  function shown(turn, words) {
    const asked = turn?.open_questions;
    return stands(asked) && typeof words === "string" && words.endsWith(asked.text) ? words.slice(0, -asked.text.length).trimEnd() : words;
  }
  function under(body, turn) {
    if (!body) return;
    const asked = turn?.open_questions?.text ? turn.open_questions : null;
    if (body._asked?.text !== asked?.text) body._askedText = null;
    body._asked = asked;
    draw();
  }
  // Once nothing of it is open any more the answer reads as it was written. Only its end is added:
  // rendered anew it would lose the marks of its review.
  function complete(body) {
    const asked = body._asked, written = body.dataset.markdown || "";
    if (!asked || App.streamReveal?.pending?.(body)) return;
    const open = stands(asked);
    if (open && body._askedText) {
      body._askedText.forEach(node => node.remove());
      body._askedText = null;
      if (written.endsWith(asked.text)) body.dataset.markdown = written.slice(0, -asked.text.length).trimEnd();
    } else if (!open && !body._askedText && written && !written.endsWith(asked.text)) {
      const rest = document.createElement("div");
      window.injectMarkdown?.(rest, asked.text, []);
      body._askedText = [...rest.childNodes];
      body.append(...body._askedText);
      body.dataset.markdown = `${written}\n\n${asked.text}`;
    }
  }

  // ---- The questions under the answer --------------------------------------------------

  const picks = new Map();         // question id -> {option} or {own: words}, until it is sent
  const parts = new Map();         // question id -> its nodes
  const sending = new Set();       // chats whose answer is on its way out
  let card = null, drawn = "";

  const front = () => App.connectTasks?.front?.() || "";
  const coarse = () => window.matchMedia?.("(pointer: coarse)").matches === true;
  const answerOf = id => { const pick = picks.get(id); return pick ? (pick.own ?? pick.option ?? "").trim() : ""; };

  function element(tag, className, words) {
    const node = document.createElement(tag);
    node.className = className;
    if (words !== undefined) node.textContent = words;
    if (tag === "button") node.type = "button";
    return node;
  }
  // The model wrote it: shown as it is, never translated and never as markup.
  function given(node) {
    node.dataset.i18nSkip = "";
    node.translate = false;
    return node;
  }

  function make(question) {
    const node = element("div", "open-question"), words = given(element("p", "open-question-words", question.question));
    const answers = element("div", "open-question-answers"), close = element("button", "open-question-close");
    node.setAttribute("role", "group");
    words.id = `open-question-${question.id}`;
    node.setAttribute("aria-labelledby", words.id);
    close.innerHTML = CLOSE;
    close.setAttribute("aria-label", t("Close this question"));
    close.title = t("Close this question");
    close.addEventListener("click", () => put(question));
    const options = question.options.map((option, index) => {
      const button = element("button", "open-question-answer");
      button.append(given(element("span", "", option)));
      if (index === 0 && question.recommended) button.append(" ", element("small", "", t("recommended")));
      button._option = option;
      button.addEventListener("click", () => choose(question.id, { option }));
      return button;
    });
    const other = element("button", "open-question-answer is-other", t("Other answer…"));
    other.addEventListener("click", () => write(question.id));
    const own = element("div", "open-question-own"), field = element("textarea", "open-question-field");
    Object.assign(field, { rows: 1, maxLength: OWN_CHARS, placeholder: t("Your answer") });
    field.setAttribute("aria-labelledby", words.id);
    own.hidden = true;
    own.append(field);
    field.addEventListener("input", () => { picks.set(question.id, { own: field.value }); fit(field); draw(); });
    field.addEventListener("keydown", event => {
      if (App.isComposingKey?.(event)) return;
      if (event.key === "Enter" && !event.shiftKey && !coarse()) { event.preventDefault(); if (answerOf(question.id)) send(); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); picks.delete(question.id); draw(); other.focus({ preventScroll: true }); }
    });
    answers.append(...options, other);
    node.append(words, close, answers, own);
    return { node, options, other, own, field, close };
  }
  function fit(field) {
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }

  function dress(question, several, busy) {
    const made = parts.get(question.id) || make(question), pick = picks.get(question.id);
    parts.set(question.id, made);
    for (const button of made.options) {
      const on = pick?.own === undefined && pick?.option === button._option;
      button.classList.toggle("is-chosen", on);
      // One question is answered by the click itself: there is nothing to stay pressed.
      if (several) button.setAttribute("aria-pressed", String(on)); else button.removeAttribute("aria-pressed");
      button.disabled = busy;
    }
    const writes = pick?.own !== undefined;
    made.other.hidden = writes;
    made.other.disabled = made.close.disabled = made.field.disabled = busy;
    if (made.own.hidden === writes) made.own.hidden = !writes;
    if (writes && made.field.value !== pick.own) made.field.value = pick.own;
    return made.node;
  }

  // Under the newest answer that stands. While the next one is written they stay where they are: nothing
  // that can be pressed moves with each of its lines.
  function place() {
    const live = byId("agentAnswerBody"), busy = App.agentChat?.answering?.() === true;
    if (!busy && live?.textContent.trim() && !live.closest("[hidden]")) return live;
    const before = [...document.querySelectorAll(".thread-history-answer .consensus-answer-body")].filter(body => !body.closest(".agent-answer-activity"));
    return before.at(-1) || (busy ? null : live);
  }

  function draw() {
    for (const body of document.querySelectorAll(".consensus-answer-body")) if (body._asked) complete(body);
    const chat = front(), list = of(chat), body = list.length ? place() : null;
    if (!body || App.streamReveal?.pending?.(body) || App.runRegistry?.opening?.()) { remove(); return; }
    if (!card) {
      card = element("div", "open-questions");
      card.setAttribute("role", "region");
      card.setAttribute("aria-label", t("Open questions"));
      card._send = element("button", "open-questions-send");
      card._send.addEventListener("click", send);
    }
    const held = card.contains(document.activeElement) ? document.activeElement : null;
    const busy = sending.has(chat), several = list.length > 1, nodes = list.map(question => dress(question, several, busy));
    const ready = list.filter(({ id }) => answerOf(id)).length;
    // A single option goes out with its click; words of one's own need the button.
    const sends = several ? ready > 0 : picks.get(list[0].id)?.own !== undefined;
    if (sends) {
      const label = !several || ready === list.length ? t("Send") : t("Send {count} of {total}", { count: ready, total: list.length });
      if (card._send.textContent !== label) card._send.textContent = label;
      card._send.disabled = busy || !ready;
      nodes.push(card._send);
    }
    if (nodes.length !== card.children.length || nodes.some((node, index) => card.children[index] !== node)) card.replaceChildren(...nodes);
    if (card._body !== body) { if (card._body) delete card._body._asks; card._body = body; }
    delete body._asks;
    const end = App.answerTail?.(body) || body;
    if (end.nextElementSibling !== card) end.after(card);
    body._asks = card;
    for (const question of list) { const { field, own } = parts.get(question.id); if (!own.hidden) fit(field); }
    if (held && held !== document.activeElement && held.isConnected && !held.disabled) held.focus({ preventScroll: true });
  }
  function remove() {
    if (!card) return;
    const held = card.contains(document.activeElement);
    if (card._body) delete card._body._asks;
    card.remove();
    card._body = null;
    // On a phone the field would bring up the keyboard over the answer that comes.
    if (held && !coarse()) byId("questionInput")?.focus({ preventScroll: true });
  }

  // ---- Answering ------------------------------------------------------------------------

  function choose(id, pick) {
    const list = of(front());
    if (!list.some(question => question.id === id)) { draw(); return; }
    const before = picks.get(id);
    // The same once more takes it back, where nothing has gone out yet.
    if (list.length > 1 && before?.own === undefined && before?.option === pick.option) picks.delete(id); else picks.set(id, pick);
    if (list.length > 1) { draw(); return; }
    send();
  }
  function write(id) {
    picks.set(id, { own: "" });
    draw();
    parts.get(id)?.field.focus({ preventScroll: true });
  }

  // In words the model and the history can read: what was asked, and what was said to it.
  const message = list => list.map(({ id, question }) => `${question}\n→ ${answerOf(id)}`).join("\n\n");

  async function send() {
    const chat = front(), list = of(chat).filter(({ id }) => answerOf(id));
    if (!list.length || sending.has(chat)) return;
    sending.add(chat);
    draw();
    let sent = false;
    try { sent = await App.agentChat.answer(message(list), list.map(({ id }) => id), () => { sending.delete(chat); changed(); }); }
    finally {
      sending.delete(chat);
      // A tap that did not get through is no answer that waits for its button. Words of one's own are.
      for (const { id } of list) if (sent || (of(chat).length === 1 && picks.get(id)?.own === undefined)) picks.delete(id);
      changed();
    }
  }

  async function settle(chat, ids, closed) {
    const user = window.auth?.currentUser, token = await user.getIdToken();
    const url = App.connect?.chat?.(chat) ? `/agent/chats/${encodeURIComponent(chat)}/questions` : `/bookmarks/${encodeURIComponent(chat)}/questions`;
    const response = await (App.connect?.fetch ?? fetch)(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ids, closed }) });
    const data = await response.json().catch(() => ({}));
    if (user !== window.auth?.currentUser) return false;
    // Answered or closed on another page: what is open there counts here as well.
    if (!response.ok && data.code !== "questions_changed") throw new Error("not taken");
    if (data.bookmark?.id) App.bookmarkUi?.changed?.(data.bookmark);
    return response.ok;
  }
  async function close(chat, ids, closed = true) {
    for (const id of ids) if (closed) shut.add(id); else shut.delete(id);
    changed();
    try { return await settle(chat, ids, closed); } catch (_) {
      App.showPopup?.("That didn’t work. Try again.");
      return false;
    } finally {
      for (const id of ids) shut.delete(id);
      changed();
    }
  }
  async function put(question) {
    const chat = front();
    picks.delete(question.id);
    if (await close(chat, [question.id])) App.toast?.({ message: "Question closed.", action: { label: "Undo", onAction: () => close(chat, [question.id], false) } });
  }

  // ---- What changes -----------------------------------------------------------------------

  // The registry speaks up with every bundle of words: only what is open counts here.
  const state = () => (window.bookmarksData || []).filter(entry => entry?.questions?.length)
    .map(entry => `${entry.id} ${openOf(entry).map(({ id }) => id).join(",")}`).join("\n");
  function changed() {
    const now = state();
    if (now !== drawn) {
      drawn = now;
      const known = new Set((window.bookmarksData || []).flatMap(entry => (entry?.questions || []).map(({ id }) => id)));
      for (const map of [picks, parts]) for (const id of map.keys()) if (!known.has(id)) map.delete(id);
      App.connectTasks?.recount?.();
      App.connectChats?.keep();
      App.nextMessage?.again?.();
    }
    draw();
  }

  for (const name of ["consensio:run-registry-change", "consensio:view-changed"]) window.addEventListener(name, () => {
    // Most pages have none, and nothing to look for with each word of an answer.
    if (drawn || card?.isConnected || (window.bookmarksData || []).some(entry => entry?.questions?.length)) changed();
  });
  window.addEventListener("consensio:auth-state", () => { picks.clear(); parts.clear(); shut.clear(); sending.clear(); changed(); });

  App.openQuestions = Object.freeze({ read, of, shown, under, over, changed, close });
})();
