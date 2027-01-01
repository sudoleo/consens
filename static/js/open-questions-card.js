// =====================================================================
// open-questions-card.js
// App.openQuestionsCard: the questions an answer left open, under the newest
// answer of the chat on screen, and the one message that answers them. What is
// open says App.openQuestions (open-questions.js), which calls `draw`.
//
// What is picked here goes out as a message in words. It allows nothing: an
// approval has its own card (#agentHold) and its own request.
// =====================================================================
(function () {
  "use strict";
  const App = window.App;
  const OWN_CHARS = 1000;
  const CLOSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  const t = (words, vars) => App.t(words, vars);
  const byId = id => document.getElementById(id);
  const of = chat => App.openQuestions.of(chat);

  const picks = new Map();         // question id -> {option} or {own: words}, until it is sent
  const parts = new Map();         // question id -> its nodes
  const sending = new Set();       // chats whose answer is on its way out
  let card = null;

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

  function draw(chat = front()) {
    const known = new Set((window.bookmarksData || []).flatMap(entry => (entry?.questions || []).map(({ id }) => id)));
    for (const map of [picks, parts]) for (const id of map.keys()) if (!known.has(id)) map.delete(id);
    const list = of(chat), body = list.length ? place() : null;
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
    try { sent = await App.agentChat.answer(message(list), list.map(({ id }) => id), () => { sending.delete(chat); App.openQuestions.changed(); }); }
    finally {
      sending.delete(chat);
      // A tap that did not get through is no answer that waits for its button. Words of one's own are.
      for (const { id } of list) if (sent || (of(chat).length === 1 && picks.get(id)?.own === undefined)) picks.delete(id);
      App.openQuestions.changed();
    }
  }

  async function put(question) {
    const chat = front();
    picks.delete(question.id);
    if (await App.openQuestions.close(chat, [question.id])) App.toast?.({ message: "Question closed.", action: { label: "Undo", onAction: () => App.openQuestions.close(chat, [question.id], false) } });
  }

  window.addEventListener("consensio:auth-state", () => { picks.clear(); parts.clear(); sending.clear(); draw(); });

  App.openQuestionsCard = Object.freeze({ draw });
  draw();
})();
