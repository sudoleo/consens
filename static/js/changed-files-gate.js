// The panel needs the words for a file before its rows arrive. A chat with
// no changes needs neither the rows nor the tools for viewing differences.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const PARTIAL = "This folder is too large to check every file.";
  // HTML collapses tabs and line breaks. Quote only for display, never for a request.
  const displayName = name => /[\u0000-\u001f"\\]|^ | $|  /.test(name) ? JSON.stringify(name).replace(/ {2,}/g, spaces => "\\u0020".repeat(spaces.length)) : name;

  // Only its rights are different: what that means for the user.
  function rights([before, after] = []) {
    const runs = value => /[1357]/.test(value || "");
    return !after ? "" : runs(after) && !runs(before) ? "Can be run now" : runs(before) && !runs(after) ? "Can’t be run anymore" : "Permissions changed";
  }

  // What a row says that neither its kind nor its lines do, "" for nothing.
  function why(file, notes) {
    if (file.back) return "Taken back";
    if (file.replaced) return "Another change was replaced";
    if (file.unsure) return "Authorship unclear";
    if (notes?.has(file.path)) return "Note";
    if (file.kind !== "changed" || file.added || file.removed) return "";
    return file.ends ? "Line endings changed" : rights(file.rights);
  }

  const pending = new WeakMap();
  function draw(anchor, view) {
    if (!anchor) return;
    pending.delete(anchor);
    anchor._changesRetry?.remove();
    delete anchor._changesRetry;
    if (App.later?.ready?.("project-files") !== false) {
      App.changedFileRows.draw(anchor, view);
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
      if (loaded) { App.changedFileRows.draw(anchor, view); return; }
      // A cached answer must still offer a way to its files after reconnecting.
      const retry = anchor._changesRetry = document.createElement("button");
      retry.type = "button";
      retry.className = "connect-btn is-quiet is-small";
      retry.textContent = App.t("Retry loading changes");
      retry.addEventListener("click", () => { if (current()) draw(anchor, view); });
      (App.answerTail?.(anchor) || anchor).after(retry);
    });
  }

  App.changedFiles = Object.freeze({ draw, why, displayName, PARTIAL });
})();
