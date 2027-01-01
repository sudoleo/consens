// =====================================================================
// confirm-dialog.js
// App.confirm: the app's own question before something that cannot be
// taken back, instead of the browser's grey "consens.io says" window.
// One dialog, built once, the same surface and motion as
// every other (App.modalDialog, overlays.css).
//
//   const ok = await App.confirm({
//     title: "Delete your account?",
//     body: "This removes …",           // a string; line breaks are kept
//     confirmLabel: "Delete account",   // default "OK"
//     cancelLabel: "Cancel",            // null for a read-only preview
//     danger: true,                     // the confirm button says it destroys
//     list: [{ text: "OpenAI", icon: "/static/…", iconClass: "mono-logo" }],
//                                       // optional, two columns under the text
//     note: "…",                        // optional, small print under the list
//     link: { href: "/privacy", label: "Details" },  // optional, opens in a new tab
//   });
//
// Resolves true for the confirm button, false for Cancel, Escape, the
// backdrop or a newer App.confirm. With danger, focus starts on Cancel:
// Enter alone never destroys anything.
// Loaded in the "auth" group (the overlay modules) after modal-dialog.js.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  let dialog = null;
  let pending = null;

  function build() {
    if (dialog?.isConnected) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "appConfirmDialog";
    dialog.className = "modal confirm-dialog";
    dialog.setAttribute("aria-labelledby", "appConfirmTitle");
    dialog.setAttribute("aria-describedby", "appConfirmBody");
    dialog.innerHTML = `
      <div class="modal-content confirm-modal-content">
        <small class="permission-source" data-i18n-skip hidden>consens</small>
        <h2 id="appConfirmTitle"></h2>
        <p id="appConfirmBody"></p>
        <ul id="appConfirmList" class="confirm-modal-list" data-i18n-skip hidden></ul>
        <p id="appConfirmNote" class="confirm-modal-note" hidden></p>
        <p id="appConfirmLink" class="confirm-modal-link" hidden><a target="_blank" rel="noopener"></a></p>
        <div class="confirm-modal-actions">
          <button type="button" class="btn-free confirm-cancel" data-answer="false"></button>
          <button type="button" class="btn-pro confirm-accept" data-answer="true"></button>
        </div>
      </div>`;
    document.body.append(dialog);
    App.seenOrder?.(dialog.querySelector(".confirm-modal-actions"), "(max-width: 640px)");
    App.modalDialog?.bind(dialog, { onClose: () => answer(false) });
    dialog.addEventListener("click", event => {
      const button = event.target.closest?.("[data-answer]");
      if (!button) return;
      const accepted = button.dataset.answer === "true";
      // Something final was just agreed to: the phone says so in the hand
      // (the iPhone app's haptics, native-bridge.js).
      if (accepted && dialog.classList.contains("is-danger")) {
        try { App.haptic?.("warning"); } catch (_) { /* the bridge is optional */ }
      }
      // The answer before the close: closing settles the rest as "no".
      answer(accepted);
      App.modalDialog?.close(dialog);
      if (!App.modalDialog) dialog.removeAttribute("open");
    });
    return dialog;
  }

  function answer(value) {
    if (!pending) return;
    const { resolve } = pending;
    pending = null;
    resolve(Boolean(value));
  }

  // Names (of companies, products), not words: the list is not translated.
  function fillList(element, items) {
    const list = element.querySelector("#appConfirmList");
    const rows = (Array.isArray(items) ? items : []).filter(item => item?.text).map(item => {
      const row = document.createElement("li");
      if (item.icon) {
        const icon = document.createElement("img");
        icon.src = String(item.icon);
        icon.alt = "";
        icon.className = ["confirm-modal-list-icon", item.iconClass].filter(Boolean).join(" ");
        row.append(icon);
      }
      const name = document.createElement("span");
      name.textContent = String(item.text);
      row.append(name);
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = rows.length === 0;
  }

  function confirm({ title = "", body = "", confirmLabel = "OK", cancelLabel = "Cancel", danger = false, neutral = false,
                     list = null, note = "", link = null } = {}) {
    const element = build();
    // A newer question replaces an unanswered one: that one is a "no".
    answer(false);
    element.querySelector(".permission-source").hidden = !neutral;
    element.querySelector("#appConfirmTitle").textContent = String(title);
    const text = element.querySelector("#appConfirmBody");
    text.textContent = String(body);
    text.hidden = !body;
    text.scrollTop = 0;
    fillList(element, list);
    const small = element.querySelector("#appConfirmNote");
    small.textContent = String(note || "");
    small.hidden = !note;
    const more = element.querySelector("#appConfirmLink");
    const anchor = more.querySelector("a");
    anchor.textContent = link?.label ? String(link.label) : "";
    if (link?.href) anchor.setAttribute("href", String(link.href));
    else anchor.removeAttribute("href");
    more.hidden = !(link?.href && link?.label);
    const cancel = element.querySelector(".confirm-cancel");
    const accept = element.querySelector(".confirm-accept");
    cancel.hidden = cancelLabel === null;
    cancel.textContent = cancelLabel;
    accept.textContent = confirmLabel;
    accept.classList.toggle("btn-free", neutral);
    accept.classList.toggle("btn-pro", !neutral);
    accept.classList.toggle("is-danger", Boolean(danger));
    element.classList.toggle("is-danger", Boolean(danger));
    return new Promise(resolve => {
      pending = { resolve };
      const focus = danger || neutral ? cancel : accept;
      if (App.modalDialog) {
        if (App.modalDialog.isOpen(element)) focus.focus({ preventScroll: true });
        else App.modalDialog.open(element, { focus });
      } else {
        element.setAttribute("open", "");
        focus.focus();
      }
      // A hidden dialog ignores scrollTop and keeps the previous instructions' offset.
      text.scrollTop = 0;
    });
  }

  App.confirm = confirm;
})();
