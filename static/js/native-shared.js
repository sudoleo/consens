// What another app shared with the iPhone app (docs/ios-app.md, "Aus anderen
// Apps teilen"). The app keeps it until an account can take it and says that
// something waits (`consens-native:enter` with view "shared"); the page asks
// for it, puts it into the field of a new chat beside what stands there, and
// only then does the app let go of it. Nothing is ever sent from here.
(function () {
  "use strict";
  const App = window.App;
  if (!App.native?.can("shared-items")) return;

  // A dialog that waits for an answer goes first; it says to nobody that it
  // is gone. Only while something waits.
  const AGAIN_MS = 500;
  let waiting = false, taking = false, asked = false, timer = 0;
  let account = "", arrivals = 0;

  const uid = () => (App.authState?.known && App.authState.uid) || "";
  const ready = () => Boolean(uid()) && window.userCanAskQuestions?.() !== false && !App.reloadingAfterSignIn
    && !document.getElementById("questionInput").disabled;

  const canPlace = () => !document.hidden && ready() && App.nativeNavigation?.reach("chat");

  function later() {
    clearTimeout(timer);
    timer = setTimeout(take, AGAIN_MS);
  }

  async function take() {
    clearTimeout(timer);
    if (!waiting || taking || !App.authState?.known) return;
    if (!uid()) {
      if (asked) return;
      asked = true;
      App.openAuthModal?.("login", null, "shared", { lead: "Log in to add what you shared." });
      return;
    }
    if (!canPlace()) return later();
    taking = true;
    const owner = uid();
    try {
      while (uid() === owner) {
        const before = arrivals;
        const { id, text, files } = await App.native.sharedItems("take");
        if (uid() !== owner) return;
        // An empty snapshot can predate an arrival during the read.
        if (!id && before !== arrivals) continue;
        if (!id) break;
        // Reading photos can outlast the field's availability. A disabled
        // field ignores ask(), and done would delete the only copy here.
        if (!canPlace()) return later();
        App.nativeEntry.newChat({ question: text || "", files: files || [] });
        await App.native.sharedItems("done", id);
      }
      waiting = false;
    } catch (error) {
      // It stays in the app, which offers it again when it comes to the front.
      waiting = false;
      console.warn("Taking what was shared failed:", error);
    } finally {
      taking = false;
    }
  }

  window.addEventListener("consensio:auth-state", event => {
    if (event.detail?.known === false) return;
    const now = uid();
    // Signed out, or another account: what is left was not shared for it.
    if (account && account !== now) {
      waiting = false;
      App.native.sharedItems("clear").catch(() => {});
    }
    account = now;
    if (now) setTimeout(take);
  });

  App.nativeShared = Object.freeze({
    arrived() {
      arrivals += 1;
      waiting = true;
      asked = false;
      account = uid();
      take();
    },
  });
})();
