// =====================================================================
// saved-prompts.js
// App.savedPrompts: texts the account keeps to use again
// (app/services/saved_prompts.py). They stand in the "/" menu of the message
// field (composer-slash.js), in the command palette and, on a phone, behind
// (+). Choosing one puts its text into the field; it is sent from there like
// typed words, so it can still be changed.
//
// The list is there at once from a copy in this browser and is read again
// from the server when it is a few minutes old. The copy belongs to one
// account and goes with it at logout.
//
// Exports: window.App.savedPrompts
//   list()        the prompts, [{id, name, text}]
//   load()        reads them again when the copy is old
//   use(prompt)   puts its text into the message field
//   open({ text, opener })   the dialog; with a text it starts a new prompt
// Event: "consensio:saved-prompts" on window when the list changed
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consens.savedPrompts.v1";
  const FRESH_MS = 5 * 60 * 1000;
  const MAX_TEXT = 8000;
  const t = (text, params) => App.t ? App.t(text, params) : text;
  const byId = id => document.getElementById(id);

  let uid = "";
  let prompts = [];
  let readAt = 0;
  let reading = null;
  // Changes since the page loaded: a list asked for before one is too old.
  let revision = 0;

  function copy() {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY) || "null");
      return stored?.uid === uid && Array.isArray(stored.prompts) ? stored.prompts : [];
    } catch (_) { return []; }
  }
  function keep(next) {
    prompts = next;
    try { localStorage.setItem(KEY, JSON.stringify({ uid, prompts })); } catch (_) { /* full or blocked: only this visit */ }
    if (dialog?.open && !listView.hidden) drawList();
    window.dispatchEvent(new CustomEvent("consensio:saved-prompts"));
  }

  async function call(method, path, body) {
    const user = window.auth?.currentUser;
    if (!user) throw new Error("Authentication required");
    const token = await user.getIdToken(false);
    const response = await fetch(path, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await App.readJson(response);
    if (window.auth?.currentUser !== user) throw Object.assign(new Error("Account changed"), { name: "AbortError" });
    if (!response.ok) throw App.httpError(response, data);
    return data;
  }

  function load() {
    if (!uid || reading || Date.now() - readAt < FRESH_MS) return;
    const at = revision;
    const mine = reading = call("GET", "/prompts").then(data => {
      if (reading !== mine || at !== revision || !Array.isArray(data.prompts)) return;
      readAt = Date.now();
      if (JSON.stringify(data.prompts) !== JSON.stringify(prompts)) keep(data.prompts);
    }).catch(error => console.warn("Saved prompts unavailable:", error))
      .finally(() => { if (reading === mine) reading = null; });
  }

  function use(prompt) {
    const input = byId("questionInput");
    if (!input || input.disabled) return;
    const typed = input.value.trim();
    input.value = !typed || typed.startsWith("/") ? prompt.text : `${input.value.trimEnd()}\n\n${prompt.text}`;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    App.quote?.focusComposer?.();
  }

  // --- The dialog: the list, and one prompt being written ------------------

  let dialog = null, listView = null, form = null, editing = null;
  let busy = false;

  function build() {
    dialog = document.createElement("dialog");
    dialog.id = "savedPromptsDialog";
    dialog.className = "modal memory-sheet-dialog";
    dialog.setAttribute("aria-labelledby", "savedPromptsTitle");
    dialog.innerHTML = `<div class="modal-content memory-sheet">
      <div class="memory-sheet-head"><h2 id="savedPromptsTitle"></h2>
        <button type="button" class="close close-button memory-sheet-close" aria-label="Close dialog">${App.closeIcon?.() || ""}</button></div>
      <div class="memory-sheet-body">
        <div class="prompts-list"><p class="prompts-empty">Texts you use often. Type / in the message field to insert one.</p><ul></ul></div>
        <form class="prompts-form" novalidate hidden>
          <label class="memory-field-label" for="savedPromptName">Name</label>
          <input type="text" id="savedPromptName" maxlength="60" autocomplete="off">
          <label class="memory-field-label" for="savedPromptText">Text</label>
          <textarea id="savedPromptText" rows="8" maxlength="${MAX_TEXT}"></textarea>
          <p class="memory-field-error" role="alert"></p>
        </form></div>
      <div class="memory-sheet-actions">
        <button type="button" class="memory-sheet-secondary" data-action="delete">Delete</button>
        <button type="button" class="memory-sheet-secondary" data-action="back">Back</button>
        <button type="button" class="btn memory-sheet-primary" data-action="save">Save</button>
        <button type="button" class="btn memory-sheet-primary" data-action="new">New prompt</button>
      </div></div>`;
    document.body.append(dialog);
    listView = dialog.querySelector(".prompts-list");
    form = dialog.querySelector("form");
    // A tap beside the dialog must not take a half-written prompt along.
    App.modalDialog.bind(dialog, { keepOpen: () => busy || unsaved() });
    dialog.querySelector(".memory-sheet-close").addEventListener("click", () => App.modalDialog.close(dialog));
    dialog.addEventListener("click", event => {
      const action = event.target.closest("[data-action]")?.dataset.action;
      if (action === "new") edit({ name: "", text: "" });
      else if (action === "back") showList();
      else if (action === "save") save();
      else if (action === "delete") remove(editing);
    });
    form.addEventListener("submit", event => { event.preventDefault(); save(); });
    byId("savedPromptText").addEventListener("keydown", event => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || App.isComposingKey(event)) return;
      event.preventDefault();
      save();
    });
    listView.querySelector("ul").addEventListener("click", event => {
      const row = event.target.closest("li");
      const prompt = prompts.find(item => item.id === row?.dataset.id);
      if (!prompt) return;
      if (event.target.closest(".prompt-edit")) { edit(prompt); return; }
      if (!event.target.closest(".prompt-use")) return;
      App.modalDialog.close(dialog);
      use(prompt);
    });
  }

  function unsaved() {
    if (form.hidden) return false;
    const saved = editing.id ? editing : { name: "", text: "" };
    return byId("savedPromptName").value.trim() !== saved.name || byId("savedPromptText").value.trim() !== saved.text;
  }

  function show(view) {
    const writing = view === "form";
    listView.hidden = writing;
    form.hidden = !writing;
    byId("savedPromptsTitle").textContent = !writing ? t("Your prompts") : editing.id ? t("Edit prompt") : t("New prompt");
    dialog.querySelectorAll("[data-action]").forEach(button => {
      button.hidden = { new: writing, save: !writing, back: !writing || !prompts.length, delete: !writing || !editing?.id }[button.dataset.action];
    });
  }
  function drawList() {
    listView.querySelector(".prompts-empty").hidden = prompts.length > 0;
    listView.querySelector("ul").replaceChildren(...prompts.map(prompt => {
      const row = document.createElement("li");
      row.dataset.id = prompt.id;
      const choose = document.createElement("button");
      choose.type = "button";
      choose.className = "prompt-use";
      choose.setAttribute("translate", "no");
      const name = document.createElement("span");
      name.className = "prompt-name";
      name.textContent = prompt.name;
      const text = document.createElement("span");
      text.className = "prompt-text";
      text.textContent = prompt.text.replace(/\s+/g, " ").slice(0, 160);
      choose.append(name, text);
      const change = document.createElement("button");
      change.type = "button";
      change.className = "prompt-edit";
      change.setAttribute("aria-label", t("Edit {name}", { name: prompt.name }));
      change.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4"/></svg>';
      row.append(choose, change);
      return row;
    }));
  }
  function showList() {
    editing = null;
    drawList();
    show("list");
  }
  function edit(prompt) {
    editing = { ...prompt };
    byId("savedPromptName").value = prompt.name;
    byId("savedPromptText").value = prompt.text;
    fail("");
    show("form");
    byId("savedPromptName").focus();
  }
  function fail(message) {
    form.querySelector(".memory-field-error").textContent = message;
  }

  async function save() {
    if (busy) return;
    const name = byId("savedPromptName").value.trim();
    const text = byId("savedPromptText").value.trim();
    if (!name || !text) {
      fail(t("A saved prompt needs a name and a text."));
      byId(name ? "savedPromptText" : "savedPromptName").focus();
      return;
    }
    const { id } = editing;
    const button = dialog.querySelector('[data-action="save"]');
    busy = true;
    button.disabled = true;
    button.classList.add("is-busy");
    try {
      const { prompt } = await call(id ? "PUT" : "POST", id ? `/prompts/${id}` : "/prompts", { name, text });
      revision += 1;
      keep(id ? prompts.map(item => item.id === id ? prompt : item) : [...prompts, prompt]);
      showList();
    } catch (error) {
      if (uid) fail(App.userError(error, { fallback: "The prompt couldn’t be saved. Try again." }));
    } finally {
      busy = false;
      button.disabled = false;
      button.classList.remove("is-busy");
    }
  }

  // Gone at once; Undo saves it again, at the end of the list.
  async function remove(prompt) {
    if (busy || !prompt?.id) return;
    const before = prompts;
    revision += 1;
    keep(prompts.filter(item => item.id !== prompt.id));
    showList();
    try {
      await call("DELETE", `/prompts/${prompt.id}`);
    } catch (error) {
      if (!uid || error.status === 404) return;
      keep(before);
      App.toast({ message: App.userError(error, { fallback: "The prompt couldn’t be deleted. Try again." }), tone: "error" });
      return;
    }
    App.toast({
      message: t("Prompt deleted"),
      action: { label: t("Undo"), onAction: async () => {
        const { prompt: again } = await call("POST", "/prompts", { name: prompt.name, text: prompt.text });
        revision += 1;
        keep([...prompts, again]);
      } }
    });
  }

  function open({ text = "", opener = null } = {}) {
    if (!window.auth?.currentUser) {
      App.askToLogIn?.("Log in to save prompts.", { source: "prompts", trigger: opener });
      return;
    }
    if (!dialog?.isConnected) build();
    load();
    showList();
    App.modalDialog.open(dialog, { opener: opener || byId("questionInput") });
    if (text) edit({ name: "", text: text.slice(0, MAX_TEXT) });
  }

  function adopt(next) {
    if (next === uid) return;
    uid = next;
    const entry = byId("attachPromptsOption");
    if (entry) entry.hidden = !uid;
    revision += 1;
    readAt = 0;
    reading = null;
    if (dialog?.open) App.modalDialog.close(dialog);
    if (uid) { prompts = copy(); return; }
    prompts = [];
    try { localStorage.removeItem(KEY); } catch (_) { /* blocked storage kept nothing */ }
  }
  window.addEventListener("consensio:auth-state", event => adopt(event.detail?.uid || ""));

  adopt(window.auth?.currentUser?.uid || "");

  byId("attachPromptsOption")?.addEventListener("click", event => open({ opener: byId("attachTrigger") || event.currentTarget }));

  App.savedPrompts = Object.freeze({ list: () => prompts, load, use, open });
  const field = () => byId("questionInput");
  App.commands.add({ id: "prompts", title: "Your prompts", group: "Chat", words: "saved templates vorlagen snippets", slash: "prompts",
    when: () => Boolean(uid), run: () => open() });
  App.commands.add({ id: "save-prompt", title: "Save the message as a prompt", group: "Chat", words: "template vorlage",
    when: () => Boolean(uid && field()?.value.trim() && !field().value.startsWith("/")), run: () => open({ text: field().value.trim() }) });
})();
