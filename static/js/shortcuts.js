// The overview of the keyboard shortcuts.
//
// Exports: window.App.shortcuts
//   open(commands)   commands: [title, keys] of each command that has keys
(function () {
  "use strict";
  const App = window.App;
  const t = text => App.t(text);

  // What the message field and the lists do with keys.
  const FIELD_KEYS = [
    ["Send", ["Enter"]],
    ["New line", ["⇧Enter", "Shift+Enter"]],
    ["Commands and your prompts", ["/"]],
    ["Your last question again", ["↑"]],
    ["Send now, while an answer is being written", ["⌘Enter", "Ctrl+Enter"]]
  ];

  let dialog = null;
  function row(name, keys) {
    const line = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = t(name);
    const value = document.createElement("dd");
    const key = document.createElement("kbd");
    key.textContent = keys;
    value.append(key);
    line.append(term, value);
    return line;
  }
  function open(commands) {
    if (!dialog?.isConnected) {
      dialog = document.createElement("dialog");
      dialog.id = "shortcutsDialog";
      dialog.className = "modal";
      dialog.setAttribute("aria-labelledby", "shortcutsTitle");
      dialog.innerHTML = `<div class="modal-content share-modal-content shortcuts-content">
        <button type="button" class="close close-button" aria-label="Close dialog">${App.closeIcon?.() || ""}</button>
        <h2 id="shortcutsTitle">Keyboard shortcuts</h2>
        <div class="shortcuts-body"><h3>Everywhere</h3><dl></dl><h3>Message field</h3><dl></dl></div></div>`;
      dialog.querySelector(".close-button").addEventListener("click", () => App.modalDialog.close(dialog));
      document.body.append(dialog);
    }
    const [everywhere, field] = dialog.querySelectorAll("dl");
    everywhere.replaceChildren(...commands.map(item => row(...item)));
    field.replaceChildren(...FIELD_KEYS.map(([name, keys]) => row(name, App.commands.onApple ? keys[0] : keys[1] || keys[0])));
    App.modalDialog.open(dialog, { opener: document.getElementById("questionInput") });
  }

  App.shortcuts = Object.freeze({ open });
})();
