// Git can name a folder before the file rows arrive. A chat with
// no changes needs neither the rows nor the tools for viewing differences.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // HTML collapses tabs and line breaks. Quote only for display, never for a request.
  const displayName = name => /[\u0000-\u001f"\\]|^ | $|  /.test(name) ? JSON.stringify(name).replace(/ {2,}/g, spaces => "\\u0020".repeat(spaces.length)) : name;

  function show(anchor, view) {
    const rows = App.changedFileRows;
    rows.draw(anchor, view?.turn ? rows.forTurn(view.turn, view.notes) : view);
  }
  const pending = new WeakMap();
  function draw(anchor, view) {
    if (!anchor) return;
    pending.delete(anchor);
    anchor._changesRetry?.remove();
    delete anchor._changesRetry;
    if (App.later?.ready?.("project-files") !== false) {
      show(anchor, view);
      return;
    }
    if (!view?.files?.length && !view?.others?.files.length) return;
    const user = window.auth?.currentUser, generation = App.authState?.generation;
    const request = {};
    pending.set(anchor, request);
    const current = () => pending.get(anchor) === request && anchor.isConnected &&
      user === window.auth?.currentUser && generation === App.authState?.generation;
    App.later.load("project-files", { quiet: true }).then(loaded => {
      if (!current()) return;
      if (loaded) { show(anchor, view); return; }
      // A cached answer must still offer a way to its files after reconnecting.
      const retry = anchor._changesRetry = document.createElement("button");
      retry.type = "button";
      retry.className = "connect-btn is-quiet is-small";
      retry.textContent = App.t("Retry loading changes");
      retry.addEventListener("click", () => { if (current()) draw(anchor, view); });
      (App.answerTail?.(anchor) || anchor).after(retry);
    });
  }

  App.changedFiles = Object.freeze({ draw, displayName });
})();
