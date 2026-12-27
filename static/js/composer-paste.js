// The guest draft sees the first input, even before the deferred scripts.
// Intercept the paste itself, before the browser, attachments or drafts see it.
(function () {
  "use strict";
  const App = window.App;
  const key = "consensio.warnOnPaste";
  const enabled = () => {
    try { return localStorage.getItem(key) === "1"; }
    catch (_) { return false; }
  };
  const asking = App.composerDrafts.secretAsked;

  // Keep whitespace runs separated by mandatory punctuation or words: even
  // a very long near miss must never try every split of the same spaces.
  function keyLines(name, token, fieldOptional = false) {
    const start = /^[ \t]*(?:(?:#|\/\/|\/\*|[-*+•]|\d+[.)])[ \t]*)?(?:[{\[][ \t]*)?/;
    const declaration = /(?:export[ \t]+)?(?:(?:const|let|var)[ \t]+)?/;
    const field = declaration.source + String.raw`(["']?)${name.source}\1[ \t]*[:=][ \t]*`;
    const value = String.raw`(["']?)(?:[Bb]earer[ \t]+)?${token.source}\2`;
    // A matched line owns only its following break.
    const end = /(?:[ \t]*[}\]])?(?:[ \t]*(?:[,;]|\*\/))?(?:[ \t]+(?:#|\/\/).*)?[ \t]*(?:\r\n|[\r\n\u2028\u2029]|$)/;
    return new RegExp(start.source + (fieldOptional ? "(?:" + field + ")?" : field) + value + end.source,
      name.ignoreCase ? "gmi" : "gm");
  }
  const lines = keyLines(/[A-Za-z_][\w.-]*/, /(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[\w-]{20,}/, true);
  const named = keyLines(/(?:[A-Z][A-Z0-9_]*_)?(?:API_?KEY|ACCESS_?TOKEN|AUTH_?TOKEN|CLIENT_?SECRET|SECRET_?KEY|SECRET_?ACCESS_?KEY)/i,
    /[\w+/-]{20,}={0,2}/);

  let dialog, pending;
  function cancel() {
    pending = null;
    if (dialog?.open) App.modalDialog.close(dialog);
  }

  function show() {
    if (!pending || dialog?.open || !App.modalDialog) return;
    if (!dialog) {
      document.body.insertAdjacentHTML("beforeend", `<dialog class="modal confirm-dialog" aria-labelledby="pasteTitle" aria-describedby="pasteHelp">
    <div class="modal-content confirm-modal-content">
      <h2 id="pasteTitle">Possible API key in pasted text</h2>
      <p id="pasteHelp">Only detected lines can be removed. Other keys may still be saved in drafts and sent with your message.</p>
      <div class="confirm-modal-actions">
        <button class="btn-pro" value="remove">Remove detected lines</button>
        <button class="btn-free" value="keep">Paste unchanged</button>
        <button class="btn-free" value="cancel" autofocus>Cancel</button>
      </div></div></dialog>`);
      dialog = document.body.lastElementChild;
      dialog.querySelector(".confirm-modal-actions").style.flexDirection = "column";
      App.modalDialog.bind(dialog, { onClose: cancel });
      dialog.onclick = event => pending?.(event.target.value);
    }
    App.modalDialog.open(dialog);
  }

  function check(input, event, append = false, editorCurrent = null) {
    if (event.defaultPrevented || !enabled() || (!editorCurrent && asking())) return false;
    const text = event.clipboardData?.getData("text/plain");
    if (!text) return false;
    const clean = text.replace(lines, "").replace(named, "");
    if (clean === text) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pending) return true;
    const { value, selectionStart, selectionEnd } = input;
    const generation = App.authState?.generation;
    pending = choice => {
      if (!choice) return;
      cancel();
      const insert = choice === "remove" ? clean : choice === "keep" ? text : "";
      if (!insert || !input.isConnected || input.disabled || input.readOnly || input.value !== value
          || App.authState?.generation !== generation || (editorCurrent ? !editorCurrent() : asking())) return;
      if (!editorCurrent) App.composer?.expand?.();
      input.focus({ preventScroll: true });
      input.setSelectionRange(append ? value.length : selectionStart, append ? value.length : selectionEnd);
      if (editorCurrent || !App.attachments?.pasteLongText?.(insert)) App.composerKeys.insert(input, insert);
    };
    show();
    return true;
  }

  document.addEventListener("paste", event => {
    if (event.target.id === "questionInput" && !event.defaultPrevented) check(event.target, event);
  }, true);
  document.addEventListener("DOMContentLoaded", show);
  window.addEventListener("pagehide", cancel);
  App.pasteGuard = { key, enabled, check, cancel };
})();
