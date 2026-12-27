// A reminder is a time on the chat, independent of its unread answer.
// Only the page that still has the same version can move or undo it.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const metaOf = id => window.bookmarksData?.find(chat => chat.id === id);
  const sleeping = id => App.inbox?.on() && metaOf(id)?.snooze_until > Date.now();
  const when = until => App.format.dateTime(until, { year: true });
  const pending = new WeakMap();
  function canSet(meta, task) {
    return Boolean(meta && App.inbox?.on() && meta.news !== "failed"
      && !["asking", "failed"].includes(task || App.inbox.standing(meta.id)?.state));
  }

  async function change(user, id, version, until, { automatic = false, previous, keyboard } = {}) {
    if (!user || window.auth?.currentUser !== user || !App.inbox.on()) return;
    try {
      const token = await user.getIdToken();
      if (window.auth.currentUser !== user || !App.inbox.on()) return;
      // A local failure can arrive while the dialog is open, without changing the server version.
      if (until !== null && !canSet(metaOf(id))) {
        App.toast({ tone: "error", message: App.t("This chat changed. Check its reminder before trying again.") });
        return;
      }
      const track = until === null ? null : App.inbox.trackReminder(id);
      const response = await fetch(`/bookmarks/${encodeURIComponent(id)}/snooze`, {
        method: "PATCH", cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ version, until }),
      });
      if (!response.ok) throw response;
      const data = await response.json();
      const meta = metaOf(id);
      // A newer change may have come down the live line before this reply.
      if (window.auth.currentUser !== user || !App.inbox.on() || !meta || meta.snooze_version > data.version) return;
      const interrupted = track?.(data.version);
      Object.assign(meta, { snooze_until: until, snooze_version: data.version });
      App.chatList.sync();
      if (!interrupted && previous !== undefined && canSet(meta)) {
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
    if (!meta?.snooze_until) return;
    // A previous dismissal can still be in flight when a reschedule succeeds.
    const sent = pending.get(meta);
    if (sent?.version === meta.snooze_version && sent?.until > Date.now()) return;
    pending.set(meta, { version: meta.snooze_version, until: Date.now() + 30000 });
    change(window.auth?.currentUser, meta.id, meta.snooze_version, null, { automatic: true });
  }

  let latest;
  async function open(id, opener, keyboard) {
    const meta = metaOf(id), user = window.auth?.currentUser;
    if (!user || !meta || !App.inbox.on()) return;
    const request = latest = {}, version = meta.snooze_version || 0;
    if (!await App.later.load("snooze-dialog") || request !== latest || user !== window.auth?.currentUser || !App.inbox.on()) return;
    const current = metaOf(id);
    if (!canSet(current) || (current.snooze_version || 0) !== version) return;
    App.snoozeDialog.open({ opener, keyboard, previous: current.snooze_until || null,
      change: (until, options) => change(user, id, version, until, options) });
  }

  App.chatSnooze = Object.freeze({ open, sleeping, dismiss, when, canSet });
})();
