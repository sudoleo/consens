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
// The questions themselves are drawn by open-questions-card.js, which comes
// once a chat has one.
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
  const MOST = 3, MOST_OPTIONS = 4, QUESTION_CHARS = 240, OPTION_CHARS = 80;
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
  let drawn = "";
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

  const front = () => App.connectTasks?.front?.() || "";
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
    const open = stands(asked) && missed !== front();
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

  // ---- The card under the answer (open-questions-card.js) -------------------------------

  const CARD = "open-questions";
  const there = () => App.later?.ready?.(CARD) !== false;
  // It could not be loaded for this chat: its answer keeps the questions as text until the page looks again.
  let missed = null, fetching = false;
  async function bring() {
    if (fetching || missed === front()) return;
    fetching = true;
    const came = await App.later.load(CARD, { quiet: true });
    fetching = false;
    missed = came ? null : front();
    draw();
  }

  function draw() {
    for (const body of document.querySelectorAll(".consensus-answer-body")) if (body._asked) complete(body);
    if (there()) App.openQuestionsCard?.draw(front()); else if (drawn) bring();
  }

  // ---- Put away ---------------------------------------------------------------------------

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

  // ---- What changes -----------------------------------------------------------------------

  // The registry speaks up with every bundle of words: only what is open counts here.
  const state = () => (window.bookmarksData || []).filter(entry => entry?.questions?.length)
    .map(entry => `${entry.id} ${openOf(entry).map(({ id }) => id).join(",")}`).join("\n");
  function changed() {
    const now = state();
    if (now !== drawn) {
      drawn = now;
      App.connectTasks?.recount?.();
      App.connectChats?.keep();
      App.nextMessage?.again?.();
    }
    draw();
  }

  for (const name of ["consensio:run-registry-change", "consensio:view-changed"]) window.addEventListener(name, () => {
    // Most pages have none, and nothing to look for with each word of an answer.
    if (drawn || (window.bookmarksData || []).some(entry => entry?.questions?.length)) changed();
  });
  window.addEventListener("online", () => { missed = null; if (drawn) changed(); });
  window.addEventListener("consensio:auth-state", () => { shut.clear(); missed = null; changed(); });

  App.openQuestions = Object.freeze({ read, of, shown, under, over, changed, close });
})();
