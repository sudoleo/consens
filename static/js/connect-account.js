// The same sheet survives signing out and signing in as someone else.
(function () {
  "use strict";
  const App = window.App;
  function attach(dialog, sheet) {
    if (sheet.querySelector(".connect-account")) return;
    const row = document.createElement("div");
    row.className = "connect-account";
    const address = document.createElement("bdi");
    const note = document.createElement("span");
    note.className = "connect-relay";
    note.textContent = "Apple forwards mail to you at this address.";
    address.setAttribute("data-i18n-skip", "");
    const change = document.createElement("button");
    change.type = "button";
    change.textContent = "Switch account";
    change.addEventListener("click", () => App.switchConnectAccount?.());
    row.append(address, change, note);
    sheet.classList.add("with-account");
    sheet.append(row);
    function refresh() {
      const user = window.auth?.currentUser;
      if (user && dialog.open) App.forgetConnectTarget?.();
      const relay = /@privaterelay\.appleid\.com$/i.test(user?.email || "");
      address.textContent = user?.email || "";
      row.hidden = !user;
      note.hidden = !relay;
    }
    refresh();
    dialog.addEventListener("toggle", refresh);
    window.addEventListener("consensio:auth-state", refresh);
  }
  // The dialog may also be created by an older setup bundle.
  document.addEventListener("beforetoggle", event => {
    if (event.newState !== "open" || event.target.id !== "connectDialog") return;
    const sheet = event.target.querySelector(".connect-sheet");
    if (sheet) attach(event.target, sheet);
  }, true);
  App.connectAccount = Object.freeze({ attach });
})();
