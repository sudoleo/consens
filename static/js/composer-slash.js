// =====================================================================
// composer-slash.js
// What the message field does with "/" and the arrow keys.
//
// "/" as the first letter opens a list over the field: the saved prompts
// (saved-prompts.js), the skills switched on for a chat on the user's computer
// (connect-tools.js) and the commands with a slash name (commands.js). More
// letters narrow it, Enter or Tab takes the marked row, Escape puts it away
// until the field is empty again. When nothing fits, the list is gone and
// the words are a message like any other ("/etc/hosts is empty").
//
// Arrow up in an empty field brings the chat's last question back, again the
// one before it; arrow down goes forward and ends at the empty field. A
// question that was changed is the user's own text and stays.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = text => App.t ? App.t(text) : text;
  const input = document.getElementById("questionInput");
  const container = input?.closest(".chat-input-container");
  if (!container) return;

  const TERM = /^\/([^\n/]{0,40})$/;
  const MAX_ROWS = 40;
  const fold = value => String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

  let menu = null;
  let rows = [];
  let at = 0;
  let dismissed = false;

  function collect(term) {
    const prompts = (App.savedPrompts?.list() || []).map(prompt => ({
      title: prompt.name, note: prompt.text.replace(/\s+/g, " ").slice(0, 120), own: true, run: () => App.savedPrompts.use(prompt)
    }));
    const commands = App.commands.available().filter(command => command.slash).map(command => ({
      title: `/${command.slash}`, note: t(command.title), words: `${command.title} ${command.words || ""}`,
      run() {
        clear();
        App.commands.run(command.id);
      }
    }));
    // The message calls it by its name; the rest of the task follows.
    const skills = (App.connectTools?.skills() || []).map(name => ({ title: `/${name}`, note: t("Skill"), run: () => write(`/${name} `) }));
    const all = [...prompts, ...skills, ...commands];
    if (!term) return all.slice(0, MAX_ROWS);
    // The start of a word counts, not its middle: "/new" is no "renew".
    const plain = value => fold(value).replace(/[^\p{L}\p{N}]+/gu, " ");
    const starts = value => (" " + plain(value)).includes(" " + plain(term));
    const byName = all.filter(row => starts(row.title));
    return [...byName, ...all.filter(row => !byName.includes(row) && !row.own && starts(`${row.note} ${row.words}`))].slice(0, MAX_ROWS);
  }

  function clear() {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // Still a "/" and a word: the list must not come back over it.
  function write(text) {
    dismissed = true;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.setSelectionRange(text.length, text.length);
  }

  function build() {
    menu = document.createElement("div");
    menu.id = "slashMenu";
    menu.className = "slash-menu";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "Commands and your prompts");
    menu.hidden = true;
    container.append(menu);
    App.popover?.register(menu, { close, sheet: false });
    menu.addEventListener("pointerdown", event => event.preventDefault());
    menu.addEventListener("pointermove", event => {
      const row = event.target.closest(".slash-row");
      if (row && event.pointerType === "mouse" && Number(row.dataset.index) !== at) mark(Number(row.dataset.index), false);
    });
    menu.addEventListener("click", event => {
      const row = event.target.closest(".slash-row");
      if (row) take(Number(row.dataset.index));
    });
  }

  function mark(index, scroll = true) {
    menu.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    at = index;
    const row = menu.children[index];
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  }

  function draw() {
    menu.replaceChildren(...rows.map((row, index) => {
      const line = document.createElement("div");
      line.className = "slash-row";
      line.id = `slashRow${index}`;
      line.setAttribute("role", "option");
      line.dataset.index = String(index);
      const name = document.createElement("span");
      name.className = "slash-name";
      name.textContent = row.title;
      name.setAttribute("translate", "no");
      const note = document.createElement("span");
      note.className = "slash-note";
      note.textContent = row.note;
      if (row.own) note.setAttribute("translate", "no");
      line.append(name, note);
      return line;
    }));
    mark(0);
  }

  const isOpen = () => Boolean(menu && !menu.hidden);
  function close() {
    if (!isOpen()) return;
    menu.hidden = true;
    input.removeAttribute("aria-activedescendant");
    input.removeAttribute("aria-controls");
    App.popover?.closed(menu);
  }

  function sync() {
    const term = TERM.exec(input.value);
    if (!input.value) dismissed = false;
    if (!term || dismissed || document.activeElement !== input) { close(); return; }
    if (!isOpen()) App.savedPrompts?.load();
    rows = collect(fold(term[1]));
    if (!rows.length) { close(); return; }
    if (!menu) build();
    if (menu.hidden) {
      App.popover?.opened(menu, { trigger: input });
      // Over the field; under it on the start screen of a low window.
      const space = container.getBoundingClientRect();
      menu.classList.toggle("is-below", space.top < 240 && window.innerHeight - space.bottom > space.top);
      menu.hidden = false;
      input.setAttribute("aria-controls", menu.id);
    }
    draw();
  }

  function take(index) {
    const row = rows[index];
    close();
    row?.run();
  }

  // --- Earlier questions ---------------------------------------------------

  // What the user wrote in this chat, also into a running answer. The one
  // brought back, and how far back it is.
  let recalled = null;
  function questions() {
    const seen = [];
    const take = question => {
      // What was typed: a passage or a comment beside it is not brought back.
      const split = App.quote?.split?.(question);
      const text = split?.lines ? split.typed : question;
      if (text && text !== seen[seen.length - 1]) seen.push(text);
    };
    App.followup?.waitingQuestions?.().forEach(take);
    document.querySelectorAll("#threadHistory [data-question], #threadAskText[data-question], .agent-user-note[data-own] .agent-user-note-text").forEach(node => {
      if (node.closest("[hidden]") === null) take(node.dataset.question || node.textContent);
    });
    return seen;
  }
  function recall(step) {
    // The field already belongs to the selected chat while its predecessor's
    // history is still in the DOM. A page of older questions can arrive late too.
    if (App.runRegistry?.opening?.()) return false;
    const intent = App.runRegistry?.intent?.();
    const back = recalled && recalled.intent === intent && input.value === recalled.text ? recalled.back : 0;
    if (!back && (step < 0 || input.value)) return false;
    const all = questions();
    const next = back + step;
    if (next > all.length) {
      // A long chat has only its newest messages here.
      const { value } = input;
      App.followup?.further?.().then(came => {
        if (came && App.runRegistry?.intent?.() === intent && input.value === value && document.activeElement === input) recall(step);
      });
      return Boolean(value);
    }
    if (next <= 0) { recalled = null; clear(); return true; }
    const text = all[all.length - next];
    if (!text) return false;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.setSelectionRange(text.length, text.length);
    recalled = { text: input.value, back: next, intent };
    return true;
  }

  // Before the field's own Enter, which sends (app-init.js).
  container.addEventListener("keydown", event => {
    if (event.target !== input || App.isComposingKey(event) || event.altKey || event.metaKey || event.ctrlKey) return;
    let done = false;
    if (isOpen()) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) { mark((at + step + rows.length) % rows.length); done = true; }
      else if (event.key === "Escape") { dismissed = true; close(); done = true; }
      else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) { take(at); done = true; }
    } else if (!event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      done = recall(event.key === "ArrowUp" ? 1 : -1);
    }
    if (!done) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  input.addEventListener("input", sync);
  input.addEventListener("blur", close);
  window.addEventListener("consensio:saved-prompts", () => { if (isOpen()) sync(); });
})();
