// A reminder is a time on the chat, independent of its unread answer.
// Only the page that still has the same version can move or undo it.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const metaOf = id => window.bookmarksData?.find(chat => chat.id === id);
  const sleeping = id => App.inbox?.on() && metaOf(id)?.snooze_until > Date.now();
  const when = until => App.format.dateTime(until, { year: true });
  const pending = new WeakMap();

  async function change(user, id, version, until, { automatic = false, previous, keyboard } = {}) {
    if (!user || window.auth?.currentUser !== user || !App.inbox.on()) return;
    try {
      const token = await user.getIdToken();
      if (window.auth.currentUser !== user) return;
      const response = await fetch(`/bookmarks/${encodeURIComponent(id)}/snooze`, {
        method: "PATCH", cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ version, until }),
      });
      if (!response.ok) throw response;
      const data = await response.json();
      const meta = metaOf(id);
      // A newer change may have come down the live line before this reply.
      if (window.auth.currentUser !== user || !meta || meta.snooze_version > data.version) return;
      Object.assign(meta, { snooze_until: until, snooze_version: data.version });
      App.chatList.sync();
      if (previous !== undefined) {
        const notice = App.undoNotice.show({
          text: App.t("Snoozed until {time}", { time: when(until) }),
          onAction: () => change(user, id, data.version, previous > Date.now() ? previous : null),
        });
        if (keyboard) notice.focusAction();
      }
    } catch (error) {
      if (window.auth.currentUser !== user) return;
      if (error.status === 409) App.bookmarkUi?.compare?.();
      if (!automatic) App.toast({ tone: "error", message: error.status === 409
        ? App.t("This chat changed. Check its reminder before trying again.")
        : App.t("Couldn’t change the reminder. Try again.") });
    }
  }

  // A due reminder is dismissed separately from /seen, even on a chat
  // without unread answers. Multiple windows may be looking at it.
  function dismiss(meta) {
    if (!meta?.snooze_until || pending.get(meta) > Date.now()) return;
    pending.set(meta, Date.now() + 30000);
    change(window.auth?.currentUser, meta.id, meta.snooze_version, null, { automatic: true });
  }

  const local = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  let dialog;
  function open(id, opener, keyboard) {
    const meta = metaOf(id), user = window.auth?.currentUser;
    if (!user || !meta || !App.inbox.on()) return;
    const previous = meta.snooze_until || null, version = meta.snooze_version || 0;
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
    input.value = local(previous > Date.now() ? new Date(previous) : tomorrow);
    input.setCustomValidity("");
    input.oninput = () => input.setCustomValidity("");
    remove.hidden = !previous;
    remove.onclick = () => {
      App.modalDialog.close(dialog);
      change(user, id, version, null);
    };
    dialog.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const date = new Date(input.value);
      // A skipped hour at the spring clock change must not silently become another.
      if (!(date.getTime() > Date.now()) || local(date) !== input.value) {
        input.setCustomValidity(App.t("Choose a valid time in the future."));
        input.reportValidity();
        return;
      }
      App.modalDialog.close(dialog);
      change(user, id, version, date.getTime(), { previous, keyboard });
    };
    App.modalDialog.open(dialog, { opener, focus: input });
  }
  App.chatSnooze = Object.freeze({ open, sleeping, dismiss, when });
})();
