// Auth identity/generation owner. Firebase supplies provider callbacks; this
// module owns the race-prevention state consumed by bookmarks and app views.
(function () {
  window.App = window.App || {};
  let uid = null;
  let generation = 0;
  let known = false;
  // Until Firebase has answered: the account this browser remembers as signed
  // in here (app-bootstrap.js). What it kept of that account may be shown
  // meanwhile, and nothing of it is late once Firebase names the same one.
  const session = window.App.expectedSession?.();
  let expecting = (session?.verified && !session.known && session.uid) || null;

  function snapshot() {
    return Object.freeze({ known, uid, generation });
  }

  function syncCompatibilityState() {
    window.__consensioAuthState = snapshot();
  }

  function setIdentity(nextUid) {
    const normalized = nextUid || null;
    if (normalized !== uid) {
      uid = normalized;
      if (normalized !== expecting) generation += 1;
    }
    expecting = null;
    syncCompatibilityState();
    return generation;
  }

  // A bare "signed in on this browser" hint for the server: with it, opening
  // consens.io goes straight to /app instead of the landing page (see
  // routers/pages.py landing). It carries no identity; the login itself
  // stays in Firebase's browser storage.
  const APP_HINT = "consens_app";

  function rememberSignedIn(signedIn) {
    try {
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = signedIn
        ? `${APP_HINT}=1; Max-Age=31536000; Path=/; SameSite=Lax${secure}`
        : `${APP_HINT}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
    } catch (_) {
      // Cookies blocked: the landing page simply stays the entry point.
    }
  }

  function publish(nextUid) {
    known = true;
    expecting = null;
    uid = nextUid || null;
    rememberSignedIn(!!uid);
    syncCompatibilityState();
    window.dispatchEvent(new CustomEvent("consensio:auth-state", {
      detail: window.__consensioAuthState
    }));
  }

  function isCurrent(expectedUid, expectedGeneration, providerUid) {
    return expectedGeneration === generation
      && !!expectedUid
      && (expecting
        ? expecting === expectedUid && (!providerUid || providerUid === expectedUid)
        : uid === expectedUid && providerUid === expectedUid);
  }
  window.addEventListener("consensio:auth-unavailable", () => { expecting = null; });

  syncCompatibilityState();
  window.App.authState = Object.freeze({
    get uid() { return uid; },
    get generation() { return generation; },
    get known() { return known; },
    get expecting() { return expecting; },
    setIdentity,
    publish,
    isCurrent,
    snapshot
  });
})();

