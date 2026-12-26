// The account and the first chat rows can arrive before the renderer and
// query-send.js. A press here is an intention, never a request of its own.
// Only the normal Send may choose a model, ask for consent or start a run.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  let waiting = null, startOver = false;
  // Follows every deferred script, also one that never came.
  document.addEventListener("DOMContentLoaded", () => { startOver = true; }, { once: true });

  function sayMissing() {
    App.toast({ message: "This part couldn’t be loaded. Check your connection and try again.", tone: "error",
      action: { label: "Reload", onAction: () => location.reload() } });
  }

  function start() {
    const field = document.getElementById("questionInput");
    const button = document.getElementById("sendButton");
    // draft-files.js reserves a visible bar until IndexedDB returns the
    // files. The full composer alone may send a draft with attachments.
    if (window.sendQuestion || !field || !button || !window.auth?.currentUser?.emailVerified
        || App.composerInvite.waitingAfterLogin() || document.getElementById("attachmentBar")?.hidden === false
        || location.pathname !== "/app" || location.hash || App.runRegistry.opening()) return;
    // The account answered after query-send.js had failed: nothing is on its
    // way that a press could wait for.
    if (startOver) { sayMissing(); return; }

    const { uid, generation } = App.authState;
    const owner = () => window.auth?.currentUser?.emailVerified && window.auth.currentUser.uid === uid
      && App.authState.uid === uid && App.authState.generation === generation;
    const fresh = () => owner() && !location.hash && !App.runRegistry.awaited()
      && !App.runRegistry.opening() && !App.runRegistry.visible()
      && !App.runRegistry.getSelectedConversationIdentity() && !window.pendingAttachments?.length;
    const early = () => window.sendQuestion === hold;
    function sync() {
      if (!early()) return;
      button.disabled = Boolean(waiting) || !field.value.trim() || !fresh();
      button.setAttribute("aria-disabled", String(button.disabled));
      const label = App.t(waiting ? "Loading…" : button.disabled ? "Write a message to send" : "Send message");
      button.title = label;
      button.setAttribute("aria-label", label);
    }

    function hold() {
      if (waiting || !early() || !fresh() || !field.value.trim()) return;
      const text = field.value, intent = App.runRegistry.intent(), mode = App.runMode.preference();
      const controller = new AbortController();
      const options = { signal: controller.signal };
      const same = () => fresh() && App.runRegistry.intent() === intent && field.value === text
        && mode === App.runMode.preference() && !App.quote?.has?.() && !App.attachments?.isImporting?.();
      const cancel = () => {
        if (waiting !== held) return;
        waiting = null;
        controller.abort();
        clearTimeout(timeout);
        line?.cancel();
        sync();
      };
      // Access and the model list both update the button. Leave their stack
      // before calling Send, which checks access again itself.
      const held = {
        cancel,
        ready(canStart) {
          if (!same()) { cancel(); return; }
          // The full composer says what stands in the way (a computer that is
          // away): waiting on would hide that behind "Loading…".
          const blocker = !canStart && !early() && App.agentAccess?.uid === uid && App.agentChat?.isSelected?.()
            ? App.agentChat.sendBlocker() : null;
          if (blocker && !blocker.loading) { cancel(); return; }
          // The model may be one the account keeps and this browser has not
          // seen yet: nobody had it in view when Send was pressed.
          if (!canStart || early() || App.agentAccess?.uid !== uid || !App.userSettings.status().loaded) return;
          queueMicrotask(() => {
            if (waiting !== held) return;
            cancel();
            if (same() && mode === App.runMode.effective() && !document.hidden && !App.reloadingAfterSignIn) {
              window.sendQuestion();
            }
          });
        }
      };
      waiting = held;
      const timeout = setTimeout(() => {
        cancel();
        if (owner()) App.toast({ message: "This part couldn’t be loaded. Check your connection and try again.", tone: "error" });
      }, 15000);
      const line = App.toast({ message: "Loading…", action: { label: "Cancel", onAction: cancel },
        duration: Infinity, onExpire: cancel });
      field.addEventListener("input", cancel, options);
      // The chooser may still be open when the models become ready.
      document.getElementById("attachTrigger")?.addEventListener("click", cancel, options);
      window.addEventListener("pagehide", cancel, options);
      window.addEventListener("consensio:run-mode-change", cancel, options);
      window.addEventListener("consensio:attachments-change", cancel, options);
      window.addEventListener("consensio:settings-loaded", () => window.updateQuestionInputAccess?.(), options);
      sync();
    }
    const controller = new AbortController();
    const options = { signal: controller.signal };
    window.sendQuestion = hold;
    field.addEventListener("input", sync, options);
    field.addEventListener("keydown", event => {
      if (event.defaultPrevented || !early() || !App.enterSends(event)) return;
      event.preventDefault();
      hold();
    }, options);
    button.addEventListener("click", hold, options);
    document.addEventListener("DOMContentLoaded", () => {
      controller.abort();
      if (!early()) return;
      waiting?.cancel();
      delete window.sendQuestion;
      button.disabled = true;
      button.setAttribute("aria-disabled", "true");
      sayMissing();
    }, { once: true });
    sync();
  }
  App.earlySend = { start, ready: canStart => waiting?.ready(canStart) };
})();
