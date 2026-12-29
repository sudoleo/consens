// The account and the first chat rows can arrive before the renderer and
// query-send.js, and the full composer before its model list. A press in
// either stage is an intention, never a request of its own: it waits in one
// place, and only the normal Send may choose a model, ask for consent or
// start a run.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const WAIT_MS = 15000;
  let waiting = null, unsent = null, startOver = false, stand = null;
  // Follows every deferred script, also one that never came.
  document.addEventListener("DOMContentLoaded", () => { startOver = true; }, { once: true });

  const field = () => document.getElementById("questionInput");

  function sayMissing() {
    App.toast({ message: "This part couldn’t be loaded. Check your connection and try again.", tone: "error",
      action: { label: "Reload", onAction: () => location.reload() } });
  }

  function account() {
    const user = window.auth?.currentUser;
    return user?.emailVerified && App.authState?.uid === user.uid ? `${user.uid}:${App.authState.generation}` : "";
  }

  // Whose words these are: this account, this chat, this text.
  function message() {
    const registry = App.runRegistry, chat = registry.getSelectedConversationIdentity();
    return JSON.stringify([account(), chat?.chatId || chat?.bookmarkId || "", registry.visible()?.runId || "",
      registry.opening() || "", App.composerDrafts?.current?.(), field().value]);
  }

  function unchanged(taken) {
    return () => Boolean(account()) && message() === taken;
  }

  // Not sent, and nothing sends it later by itself. The line goes with the
  // words it is about.
  function sayUnsent(mine, text = "Not sent yet") {
    unsent?.end();
    if (!mine() || App.reloadingAfterSignIn || !field().value.trim() && !window.pendingAttachments?.length) return;
    const controller = new AbortController(), options = { signal: controller.signal };
    let line = null;
    const own = {
      end() {
        if (unsent !== own) return;
        unsent = null;
        controller.abort();
        line?.cancel();
      },
    };
    unsent = own;
    const check = () => { if (!mine()) own.end(); };
    line = App.toast({ message: text, duration: Infinity, onExpire: own.end,
      action: { label: "Send now", onAction() {
        const send = unsent === own && mine();
        own.end();
        // Without its promise: the line would stay busy as long as the answer runs.
        if (send) window.sendQuestion?.();
      } } });
    field().addEventListener("input", check, options);
    window.addEventListener("consensio:run-registry-change", check, options);
    window.addEventListener("consensio:auth-state", check, options);
    window.addEventListener("consensio:attachments-change", check, options);
  }

  // One press, kept until the composer can send. `allowed` is what the
  // caller asks for beyond the message staying the same.
  function wait({ allowed = () => true, sync }) {
    unsent?.end();
    const uid = App.authState.uid, intent = App.runRegistry.intent(), preference = App.runMode.preference();
    // An open chat runs in its own mode, whatever a new one would take.
    const mode = App.agentChat?.isSelected?.() ? App.runMode.effective() : preference;
    const mine = unchanged(message());
    const quote = () => JSON.stringify(App.quote?.snapshot?.() || App.quote?.has?.() || "");
    const quoted = quote(), files = [...(window.pendingAttachments || [])];
    const controller = new AbortController(), options = { signal: controller.signal };
    const kept = () => mine() && allowed() && App.runRegistry.intent() === intent;
    const sameDraft = () => kept() && quote() === quoted
      && (window.pendingAttachments || []).length === files.length
      && files.every((file, index) => window.pendingAttachments[index] === file)
      && !App.attachments?.isImporting?.() && !App.dictation?.busy?.()
      // Send would be Stop by now.
      && !window.isRunActive?.();
    const same = () => sameDraft() && preference === App.runMode.preference();
    let line = null, timeout = 0;
    const cancel = () => {
      if (waiting !== held) return;
      waiting = null;
      controller.abort();
      clearTimeout(timeout);
      line?.cancel();
      sync();
    };
    const interrupt = text => {
      if (waiting !== held) return;
      cancel();
      sayUnsent(sameDraft, text);
    };
    // What the reader changed speaks for itself; anything else is said.
    const drop = () => (kept() ? interrupt() : cancel());
    // Access and the model list both update the button. Leave their stack
    // before calling Send, which checks access again itself.
    const held = {
      cancel,
      ready(canStart) {
        if (!same()) { drop(); return; }
        const early = window.sendQuestion === stand || App.agentAccess?.uid !== uid;
        // The full composer says what stands in the way (a computer that is
        // away): waiting on would hide that.
        const blocker = !canStart && !early && App.agentChat?.isSelected?.() ? App.agentChat.sendBlocker() : null;
        if (blocker && !blocker.loading) { cancel(); return; }
        // The model may be one the account keeps and this browser has not
        // seen yet: nobody had it in view when Send was pressed.
        if (!canStart || early || !App.userSettings.status().loaded) return;
        queueMicrotask(() => {
          if (waiting !== held) return;
          if (!same() || mode !== App.runMode.effective() || document.hidden) { drop(); return; }
          cancel();
          if (!App.reloadingAfterSignIn) window.sendQuestion();
        });
      },
    };
    waiting = held;
    timeout = setTimeout(() => interrupt("Not sent yet. Check your connection."), WAIT_MS);
    line = App.toast({ message: "Will be sent when ready", action: { label: "Cancel", onAction: cancel },
      duration: Infinity, onExpire: cancel });
    field().addEventListener("input", cancel, options);
    // The chooser may still be open when the models become ready.
    document.getElementById("attachTrigger")?.addEventListener("click", cancel, options);
    // Gone to another app or tab: nothing is made up for behind the
    // reader's back, and the line waits for them.
    document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); }, options);
    window.addEventListener("pagehide", () => interrupt(), options);
    window.addEventListener("consensio:run-mode-change", drop, options);
    window.addEventListener("consensio:attachments-change", () => { if (!same()) cancel(); }, options);
    window.addEventListener("consensio:run-registry-change", () => { if (!kept()) cancel(); }, options);
    window.addEventListener("consensio:settings-loaded", () => window.updateQuestionInputAccess?.(), options);
    sync();
  }

  function start() {
    const input = field();
    const button = document.getElementById("sendButton");
    // draft-files.js reserves a visible bar until IndexedDB returns the
    // files. The full composer alone may send a draft with attachments.
    if (window.sendQuestion || !input || !button || !window.auth?.currentUser?.emailVerified
        || App.composerInvite.waitingAfterLogin() || document.getElementById("attachmentBar")?.hidden === false
        || location.pathname !== "/app" || location.hash || App.runRegistry.opening()) return;
    // The account answered after query-send.js had failed: nothing is on its
    // way that a press could wait for.
    if (startOver) { sayMissing(); return; }

    const owner = account();
    const fresh = () => Boolean(owner) && account() === owner && !location.hash && !App.runRegistry.awaited()
      && !App.runRegistry.opening() && !App.runRegistry.visible()
      && !App.runRegistry.getSelectedConversationIdentity() && !window.pendingAttachments?.length;
    const early = () => window.sendQuestion === hold;
    function sync() {
      if (!early()) { window.updateQuestionInputAccess?.(); return; }
      button.disabled = Boolean(waiting) || !input.value.trim() || !fresh();
      button.setAttribute("aria-disabled", String(button.disabled));
      const label = App.t(waiting ? "Will be sent when ready" : button.disabled ? "Write a message to send" : "Send message");
      button.title = label;
      button.setAttribute("aria-label", label);
    }
    function hold() {
      if (waiting || !early() || !fresh() || !input.value.trim()) return;
      wait({ allowed: fresh, sync });
    }
    const controller = new AbortController();
    const options = { signal: controller.signal };
    window.sendQuestion = stand = hold;
    input.addEventListener("input", sync, options);
    input.addEventListener("keydown", event => {
      if (event.defaultPrevented || !early() || !App.enterSends(event)) return;
      event.preventDefault();
      hold();
    }, options);
    button.addEventListener("click", hold, options);
    document.addEventListener("DOMContentLoaded", () => {
      controller.abort();
      if (!early()) return;
      waiting?.cancel();
      unsent?.end();
      delete window.sendQuestion;
      stand = null;
      button.disabled = true;
      button.setAttribute("aria-disabled", "true");
      sayMissing();
    }, { once: true });
    sync();
  }

  // The full composer's Send (query-send.js) while only loading stands in
  // its way (app-init.js sendLoading). True: the message waits here.
  function hold() {
    if (waiting) return true;
    if (!account() || !App.sendLoading?.()) return false;
    // This press replaces the one from before the sign-in.
    App.composerInvite?.forgetPending?.();
    wait({ sync: () => window.updateQuestionInputAccess?.() });
    return true;
  }

  App.earlySend = { start, hold, waiting: () => Boolean(waiting), ready: canStart => waiting?.ready(canStart) };
})();
