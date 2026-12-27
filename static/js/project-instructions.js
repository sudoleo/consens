// =====================================================================
// project-instructions.js
// App.projectInstructions: what the user writes for every chat of a project
// (app/services/chat_projects.py; the server gives it to the Agent with each
// message). One dialog with one field, a sheet on a phone, opened from
//   - the project's menu (chat-projects.js),
//   - the glyph at the top right of a chat the instructions apply to,
//   - on a phone, whose bar has no room for that glyph, the chat's own menu
//     (firebase.js).
// The list only says whether a project has instructions; the text is loaded
// when the dialog opens and kept for this page, so it opens at once again.
//
// Exports: window.App.projectInstructions
//   open(projectId, {opener, text})   ``text``: words that were not saved
//   show(projectId)   the project of the visible chat or of the new one
//                     (chat-list.js), null for none
//   read(projectId)   the text for a chat on the user's computer
//                     (plan-project.js), at most FRESH_MS old
//   current()         that project, or null (commands.js)
//   reset()           logout
// Needs: App.chatProjects, App.modalDialog, App.toast.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const LIMIT = 8000;
  // The counter appears this close to the limit.
  const NEAR = 400;
  const FRESH_MS = 60000;
  const GLYPH = "M14 3.5H7.5A1.5 1.5 0 0 0 6 5v14a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 18 19V7.5ZM14 3.5v4h4M9 12h6M9 15.5h6";

  const phone = window.matchMedia?.("(max-width: 640px)");
  const texts = new Map();    // project id -> its text as this page knows it
  const heard = new Map();    // project id -> when the server said so last
  const versions = new Map(); // project id -> number of its last save
  let ui = null;
  let view = null;            // {id, base, loading} of the open dialog
  let shown = null;
  let button = null;

  function path(id) {
    return `/projects/${encodeURIComponent(id)}/instructions`;
  }

  // ---- The dialog ------------------------------------------------------------

  function build() {
    if (ui?.dialog.isConnected) return ui;
    const dialog = document.createElement("dialog");
    dialog.id = "projectInstructionsDialog";
    dialog.className = "modal confirm-dialog project-instructions-dialog";
    dialog.setAttribute("aria-labelledby", "projectInstructionsTitle");
    dialog.setAttribute("aria-describedby", "projectInstructionsFor");
    dialog.innerHTML = `
      <form class="modal-content confirm-modal-content" novalidate>
        <h2 id="projectInstructionsTitle">Instructions</h2>
        <p id="projectInstructionsFor" data-i18n-skip></p>
        <textarea id="projectInstructionsInput" maxlength="${LIMIT}" aria-labelledby="projectInstructionsTitle"
          placeholder="For example: Prices in euros. I drive a 1998 Golf."></textarea>
        <span class="project-instructions-count" data-i18n-skip></span>
        <div class="confirm-modal-actions">
          <button type="button" class="btn-free confirm-cancel">Cancel</button>
          <button type="submit" class="btn-pro confirm-accept">Save</button>
        </div>
      </form>`;
    document.body.append(dialog);
    ui = { dialog, field: dialog.querySelector("textarea"), line: dialog.querySelector("p"),
      count: dialog.querySelector(".project-instructions-count") };
    App.modalDialog.bind(dialog, {
      // A press beside the dialog or a pull on the sheet drops nothing that
      // was written; Cancel and Escape do.
      keepOpen: () => Boolean(view) && ui.field.value.trim() !== view.base,
      onClose: () => { view = null; },
    });
    ui.field.addEventListener("input", tally);
    ui.field.addEventListener("keydown", event => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || App.isComposingKey(event)) return;
      event.preventDefault();
      submit();
    });
    dialog.querySelector("form").addEventListener("submit", event => { event.preventDefault(); submit(); });
    dialog.querySelector(".confirm-cancel").addEventListener("click", () => App.modalDialog.close(dialog));
    return ui;
  }

  function tally() {
    const length = ui.field.value.length;
    ui.count.textContent = length >= LIMIT - NEAR ? `${App.format?.number?.(length) ?? length} / ${App.format?.number?.(LIMIT) ?? LIMIT}` : "";
  }

  function fill(text) {
    ui.field.value = text;
    tally();
  }

  // Until the words are here the field only waits: what is typed into it
  // meanwhile would be saved in place of them.
  function wait(loading) {
    view.loading = loading;
    ui.field.readOnly = loading;
    ui.field.setAttribute("aria-busy", String(loading));
  }

  function open(id, { opener = null, text = null } = {}) {
    const projects = App.chatProjects;
    if (!projects?.known(id)) return;
    build();
    const known = texts.has(id) ? texts.get(id) : projects.hasInstructions(id) ? null : "";
    const current = view = { id, base: known ?? "", loading: false };
    ui.line.textContent = App.t("For every chat in {name}", { name: projects.nameOf(id) });
    fill(text ?? known ?? "");
    wait(known === null);
    App.modalDialog.open(ui.dialog, { opener, focus: ui.field });
    const version = versions.get(id);
    projects.request("GET", path(id)).then(data => {
      // Saved again before this answer came: it tells of the words before.
      if (versions.get(id) !== version) return;
      const stored = String(data.instructions || "");
      took(id, stored);
      if (view !== current) return;
      seen(id, stored);
      const untouched = ui.field.value.trim() === current.base;
      current.base = stored;
      wait(false);
      if (untouched && text === null && ui.field.value !== stored) fill(stored);
    }).catch(error => {
      if (error.stale || view !== current) return;
      if (projects.lost(id, error) || current.loading) {
        App.modalDialog.close(ui.dialog);
        if (projects.known(id)) App.showPopup?.("The instructions couldn’t be loaded. Try again.");
      }
    });
  }

  function took(id, stored) {
    texts.set(id, stored);
    heard.set(id, Date.now());
    App.chatProjects.setInstructions(id, Boolean(stored));
  }

  const seen = (id, text) => { if (text && App.connect?.devices?.().length) App.planProject?.saw(id, text); };

  // Words known from before serve when the server cannot be asked right now.
  async function read(id) {
    if (texts.has(id) && Date.now() - (heard.get(id) || 0) < FRESH_MS) return texts.get(id);
    const version = versions.get(id);
    try {
      const data = await App.chatProjects.request("GET", path(id));
      if (versions.get(id) === version) took(id, String(data.instructions || ""));
    } catch (error) {
      if (!error.stale && App.chatProjects.lost(id, error)) return "";
      if (!texts.has(id)) throw error;
    }
    return texts.get(id);
  }

  function submit() {
    if (!view || view.loading) return;
    const { id, base } = view;
    const text = ui.field.value.trim();
    App.modalDialog.close(ui.dialog);
    if (text !== base) save(id, text, base);
  }

  async function save(id, text, before) {
    const projects = App.chatProjects;
    const version = (versions.get(id) || 0) + 1;
    versions.set(id, version);
    const keep = value => took(id, value);
    keep(text);
    seen(id, text);
    try {
      await projects.request("PUT", path(id), { instructions: text });
      App.trackAppEvent?.("app_project_instructions_saved", { set: Boolean(text) });
      if (App.connect?.devices?.().some(device => device.plans)) projects.guide();
    } catch (error) {
      if (error.stale || versions.get(id) !== version) return;
      keep(before);
      if (projects.lost(id, error)) return;
      console.warn("Project instructions save failed:", error);
      App.toast?.({ message: "The instructions couldn’t be saved.", tone: "error",
        action: { label: "Try again", onAction: () => open(id, { text }) } });
    }
  }

  // ---- In the chat -------------------------------------------------------------

  function topButton() {
    if (button?.isConnected) return button;
    const group = document.querySelector(".app-top-actions");
    if (!group) return null;
    button = document.createElement("button");
    button.type = "button";
    button.id = "projectInstructionsButton";
    // The bare glyph of the group (layout.css).
    button.className = "temporary-chat-button";
    button.setAttribute("aria-label", "Project instructions");
    button.title = "Project instructions";
    button.setAttribute("aria-haspopup", "dialog");
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${GLYPH}"/></svg>`;
    button.hidden = true;
    button.addEventListener("click", () => open(shown, { opener: button }));
    group.prepend(button);
    return button;
  }

  function show(id = shown) {
    shown = id && App.chatProjects?.known(id) ? id : null;
    const visible = Boolean(shown) && !phone?.matches && App.chatProjects.hasInstructions(shown);
    if (!visible && !button) return;
    const node = topButton();
    if (node && node.hidden === visible) node.hidden = !visible;
  }
  phone?.addEventListener?.("change", () => show());

  function reset() {
    if (ui && App.modalDialog.isOpen(ui.dialog)) App.modalDialog.close(ui.dialog);
    texts.clear();
    heard.clear();
    versions.clear();
    show(null);
  }

  App.projectInstructions = Object.freeze({ open, show, read, current: () => shown, reset, icon: GLYPH });
})();
