// Ways into the iPhone app from outside it: Siri and Shortcuts, the menu of
// its icon, a file opened with it. The app names the place in an event
// ({view: "new" | "history" | "watches", question, files}); preventDefault()
// says that the page takes it. Otherwise the app loads the page's address.
// Nothing is ever sent from here.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native) return;

  let wired = document.readyState === "complete";
  let waiting = null;

  function newChat({ question, files }) {
    if (App.nativeNavigation.current() === "watches" || !App.composer.isStartScreen()) {
      document.getElementById("newRunButton").click();
    }
    if (question) App.composerInvite.ask(question);
    else if (!files.length && !App.nativeChat?.focus()) {
      document.getElementById("questionInput")?.focus({ preventScroll: true });
    }
    if (files.length) whenAccountIsKnown(() => App.attachments.add(files.map(App.native.pickedFile), "opened"));
  }

  // Only an account may attach files, and a fresh start learns it last.
  function whenAccountIsKnown(run) {
    if (App.authState?.known) run();
    else window.addEventListener("consensio:auth-state", () => setTimeout(run), { once: true });
  }

  function enter(detail) {
    const place = { view: detail?.view, question: String(detail?.question || ""), files: [].concat(detail?.files || []) };
    if (!App.nativeNavigation || !["new", "history", "watches"].includes(place.view)) return false;
    if (!wired) {
      waiting = place;
      return true;
    }
    if (!App.nativeNavigation.reach(place.view === "new" ? "chat" : place.view)) return false;
    if (place.view === "new") newChat(place);
    return true;
  }

  document.addEventListener("DOMContentLoaded", () => {
    // After every other listener of this event: the controls are live then.
    setTimeout(() => {
      wired = true;
      if (waiting) enter(waiting);
      waiting = null;
    });
  }, { once: true });
  window.addEventListener("consens-native:enter", event => {
    if (enter(event.detail)) event.preventDefault();
  });
})();
