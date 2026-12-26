// Only opening the date picker needs the dialog and local-time conversion.
(function () {
  "use strict";
  const App = window.App;
  const local = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  let dialog;
  function open({ opener, keyboard, previous, change }) {
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.className = "modal confirm-dialog chat-snooze";
      dialog.setAttribute("aria-labelledby", "snoozeTitle");
      dialog.innerHTML = `
        <form class="modal-content confirm-modal-content">
          <h2 id="snoozeTitle">Snooze chat</h2>
          <p>Questions, approvals, errors and new messages bring this chat back early. No run will start.</p>
          <label><span></span><input type="datetime-local" required></label>
          <button type="button" class="chats-more">Remove reminder</button>
          <div class="confirm-modal-actions">
            <button type="button" class="btn-free confirm-cancel">Cancel</button>
            <button type="submit" class="btn-pro confirm-accept">Snooze</button>
          </div>
        </form>`;
      document.body.append(dialog);
      App.modalDialog.bind(dialog);
      dialog.querySelector(".confirm-cancel").onclick = () => App.modalDialog.close(dialog);
    }
    const input = dialog.querySelector("input"), remove = dialog.querySelector(".chats-more");
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    dialog.querySelector("label span").textContent = App.t("Return time ({zone})", { zone });
    const tomorrow = new Date(Date.now());
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const initial = previous > Date.now() ? local(new Date(previous)) : null;
    input.value = initial || local(tomorrow);
    input.setCustomValidity("");
    input.oninput = () => input.setCustomValidity("");
    remove.hidden = !previous;
    remove.onclick = () => {
      App.modalDialog.close(dialog);
      change(null);
    };
    dialog.querySelector("form").onsubmit = event => {
      event.preventDefault();
      // Reconstructing an unchanged local time can move the second autumn hour into the first.
      const date = new Date(input.value === initial ? previous : input.value);
      // A skipped hour at the spring clock change must not silently become another.
      if (!(date.getTime() > Date.now()) || local(date) !== input.value) {
        input.setCustomValidity(App.t("Choose a valid time in the future."));
        input.reportValidity();
        return;
      }
      App.modalDialog.close(dialog);
      change(date.getTime(), { previous, keyboard });
    };
    App.modalDialog.open(dialog, { opener, focus: input });
  }
  App.snoozeDialog = Object.freeze({ open });
})();
