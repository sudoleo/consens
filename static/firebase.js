import { initializeApp } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-app.js";
import { getAuth, initializeAuth, signInWithEmailAndPassword, signInWithCustomToken, signOut, onAuthStateChanged, sendPasswordResetEmail, sendEmailVerification, onIdTokenChanged } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js";
import {
  GoogleAuthProvider,
  OAuthProvider,
  reauthenticateWithPopup,
  updateProfile,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  indexedDBLocalPersistence,
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js";

// Loaded as part of the content-addressed head group. Keeping this dependency
// in bundles.json means source mode cannot serve a stale nested module import.
const {
  showEmailVerificationGate,
  hideEmailVerificationGate,
} = window.App.emailVerification;

const googleProvider = new GoogleAuthProvider();
// Optional: Kontoauswahl erzwingen
googleProvider.setCustomParameters({ prompt: "select_account" });
const appleProvider = new OAuthProvider("apple.com");
appleProvider.addScope("email");
appleProvider.addScope("name");

if (!window.FIREBASE_CONFIG || !window.FIREBASE_CONFIG.apiKey) {
  console.error("[FATAL] FIREBASE_CONFIG fehlt/leer. Abbruch (kein Auto-Init).", window.FIREBASE_CONFIG);
  const el = document.getElementById("loginError");
  if (el) el.textContent = "Init failed: Missing Firebase config.";
}

// Initialisiere Firebase mit der globalen Konfiguration, die aus dem HTML kommt
const app = initializeApp(window.FIREBASE_CONFIG);

// getAuth brings Firebase's pop-up resolver, and on a phone the SDK loads that
// one's scripts and iframe (apis.google.com) before it says who is signed in.
// The iPhone app never opens a pop-up or a redirect: Google signs in through
// the app (startAppGoogleSignIn), and an app that cannot hides the button. A
// call added there that needs one passes browserPopupRedirectResolver itself.
// The first storage is where setPersistence below keeps the session. getAuth
// moves it to IndexedDB while it starts (and leaves it there on the admin
// pages), so the second one must be searched too, or that person is logged out.
const auth = window.App?.native
  ? initializeAuth(app, { persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence] })
  : getAuth(app);
// Google's sign-in window and Firebase's own mails (password reset) in the
// page's language (i18n.js sets App.lang on a German page).
if (window.App?.lang === "de") auth.languageCode = "de";
window.auth = auth;

function trackAppEvent(eventName, eventData = {}) {
  if (typeof window.trackUmamiEvent === "function") {
    window.trackUmamiEvent(eventName, eventData);
  }
}

// Core events (docs/analytics.md): "signup" for a new account, "login" for
// a returning one. Google tells the two apart; the auth_* events stay as
// the detailed record of each attempt.
// A first Google sign-in creates the account, so both timestamps match.
// (Read from metadata rather than getAdditionalUserInfo: the test doubles of
// the auth module export only what the app already imports.)
function trackProviderSignIn(result, method) {
  let isNew = false;
  try {
    const meta = result?.user?.metadata || {};
    const created = Date.parse(meta.creationTime), last = Date.parse(meta.lastSignInTime);
    isNew = Number.isFinite(created) && Number.isFinite(last) && Math.abs(last - created) < 60000;
  } catch (_) {}
  trackAppEvent(isNew ? "signup" : "login", { method });
}
const trackGoogleSignIn = result => trackProviderSignIn(result, "google");
const trackAppleSignIn = result => trackProviderSignIn(result, "apple");

// Der Bestaetigungslink soll nicht in einer Firebase-Sackgasse enden, sondern
// zurueck in die App fuehren — dort steht die getippte Frage noch im Feld.
function verificationEmailSettings() {
  return {
    url: `${window.location.origin}/app?verified=1`,
    handleCodeInApp: false,
  };
}

function sendVerificationMail(user) {
  return sendEmailVerification(user, verificationEmailSettings());
}

// Firebase haelt emailVerified aus dem zuletzt geholten Token. Wer den Link
// gerade in einem anderen Tab geklickt hat, ist also serverseitig laengst
// bestaetigt, waehrend das lokale Objekt noch "false" sagt. reload() holt den
// echten Stand; das erzwungene Token loest onIdTokenChanged neu aus und die
// App faehrt ohne Neuladen in den verifizierten Zustand.
async function refreshVerificationState() {
  const current = auth.currentUser;
  if (!current) return false;
  await current.reload();
  if (!auth.currentUser?.emailVerified) return false;
  await auth.currentUser.getIdToken(true);
  return true;
}

// The recheck under way ({ uid, done }). reload() fires onIdTokenChanged
// again (Firebase, User.reload): a run that rechecked once more would loop
// without end, each time clearing the composer, drawing the strip anew and
// dropping the server session. A run that comes while the account's
// recheck is under way leaves the page to the run that started it.
let verificationRecheck = null;
function recheckVerification() {
  const uid = auth.currentUser?.uid || "";
  if (verificationRecheck?.uid !== uid) {
    const done = refreshVerificationState().finally(() => {
      if (verificationRecheck?.done === done) verificationRecheck = null;
    });
    verificationRecheck = { uid, done };
  }
  return verificationRecheck.done;
}

// Logging out asks first, with the app's own question (App.confirm,
// confirm-dialog.js); the "Log out" entry of the account menu only calls
// openLogoutConfirm().
async function performLogout() {
  if (performLogout.inProgress) return;
  performLogout.inProgress = true;
  trackAppEvent("auth_logout_click");
  try {
    // Settings changed in the last moment still need the account's token;
    // sent beside the session cleanup, waited for at most 3 s. What does not
    // arrive is dropped with the account's values on sign-out.
    const settingsSent = window.App.userSettings.flush({ timeoutMs: 3000 });
    // A chat deleted a moment ago (its Undo still offered) is deleted now,
    // with this account's token; so is a project (chat-projects.js) and
    // whatever the Watches page still holds (commitPending).
    const deletesSent = Promise.race([
      Promise.allSettled([settleUndoableBookmarkDeletes(), window.App?.chatProjects?.settle?.(),
        window.App?.watchDashboard?.commitPending?.()]),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
    // Clear the HttpOnly server session before dropping the Firebase identity.
    // If this request fails, keeping Firebase signed in avoids presenting a
    // false "logged out" state while the cookie could still authorize calls.
    const response = await fetch("/auth/session", {
      method: "DELETE",
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!response.ok) throw new Error(`Session cleanup failed (${response.status})`);
    // An open temporary chat ends with the session, while the account's
    // token still deletes it (temporary-chat.js); a logout that failed above
    // leaves it on screen.
    const temporaryLeft = Promise.race([window.App?.temporaryChat?.leave?.("logout"),
      new Promise(resolve => setTimeout(resolve, 3000))]);

    // Abort while the Firebase identity is still available. Cancel hooks can
    // then release prepared-but-unconsumed usage reservations with the run's
    // bound token; clearAll after signOut removes the remaining projections.
    window.App?.runRegistry?.cancelAll?.("logout");
    await settingsSent;
    await deletesSent;
    await temporaryLeft;
    // This browser is no longer allowed on the user's computers and gets no
    // more of the account's notifications.
    await Promise.race([Promise.allSettled([window.App?.connectAccess?.leave?.(), window.App?.push?.leave?.()]), new Promise(resolve => setTimeout(resolve, 3000))]);
    endedSession.leave();
    await signOut(auth);
    setActiveAuthIdentity(null);
    resetLoadedRunAfterLogout();
    clearAuthenticatedUiState();
    clearLocalProviderKeys();
    return true;
  } catch (error) {
    endedSession.stay();
    console.error("Logout failed:", error);
    window.App?.toast?.({ message: "You couldn’t be logged out. You’re still logged in. Try again.", tone: "error" });
  } finally {
    performLogout.inProgress = false;
  }
}

// The session was ended elsewhere (password changed, account blocked, logged
// out in another tab): the page turned into a guest's without a word.
// ``leaving``: the reader ended it here, by a logout or a deletion.
const LEFT_KEY = "consensio.loggedOut";
const endedSession = {
  leaving: false,
  notice: null,
  leave() {
    this.leaving = true;
    try { localStorage.setItem(LEFT_KEY, "1"); } catch { /* onPurpose() */ }
  },
  stay() {
    this.leaving = false;
    forgetStored(LEFT_KEY);
  },
  // A logout in one tab is meant for every tab of the browser: nothing typed
  // is kept in them. The same where nobody can say (no storage).
  onPurpose() {
    if (this.leaving) return true;
    try { return localStorage.getItem(LEFT_KEY) !== null; } catch { return true; }
  },
  note(previousUid, wordsKept) {
    if (previousUid && !this.leaving) {
      this.notice = window.App?.toast?.({ message: wordsKept ? "Your session has ended. Log in again to get your draft back."
        : "Your session has ended. Log in again.", tone: "error" });
    }
    this.leaving = false;
  },
  signedIn() {
    forgetStored(LEFT_KEY);
    this.notice?.dismiss?.();
    this.notice = null;
  },
};

async function openLogoutConfirm() {
  const confirmed = await window.App.confirm({
    title: "Log out of consens.io?",
    body: "You can log back in any time. Your chats stay saved to your account.",
    confirmLabel: "Log out",
  });
  if (confirmed) performLogout();
}

// Keep only a still-live local desktop request, never a pairing or
// permission of the previous account. Use the normal full logout.
window.App.switchConnectAccount = async (restore = window.App.connectDesktop?.afterSwitch?.()) => {
  const user = auth.currentUser;
  if (!user || !await window.App.confirm({
    title: "Switch your consens account?",
    body: "This logs you out in every tab and removes this browser’s access to your computers. Setup will continue after you log in.",
    list: [{ text: user.email }],
    confirmLabel: "Switch account",
  }) || auth.currentUser !== user) return;
  if (await performLogout() && !auth.currentUser) {
    const lang = window.App.lang === "de" ? "?lang=de" : "?lang=en";
    window.history.replaceState(window.history.state, "", "/app" + lang + (restore?.() ? "" : "#connect"));
    window.location.reload();
  }
};

function resetLoadedRunAfterLogout({ keepInput = false } = {}) {
  // A response belongs to the authenticated session that loaded it. Abort
  // active streams first so a late SSE event cannot render it again after the
  // DOM and share/bookmark context have been cleared.
  window.App?.runRegistry?.clearAll?.("logout");
  window.clearResponseBoxes?.({ silent: true, keepInput });
  window.clearPreparedBookmarkShareResult?.();
  window.App.state.set("currentEvidenceSources", [], "evidence");
  window.App.state.set("consensusCitationMeta", null, "consensus");
  window.App?.bookmarkSession?.reset?.();
  window.App?.sharedModal?.close?.();
  window.App?.watch?.resetAfterLogout?.();
  document.body.classList.add("is-hero");
  window.syncHeroResponseAccess?.();
}

// Standard-Persistenz global setzen (beim Laden, nicht im Click-Handler)
setPersistence(auth, browserLocalPersistence)
  .catch(() => setPersistence(auth, browserSessionPersistence))
  .catch(err => {
    console.error("[Auth] Failed to set persistence:", err);
  });

function renderMarkdownSafe(md) {
  const text = md || "";
  if (typeof window.marked?.parse !== "function" || typeof window.DOMPurify?.sanitize !== "function") {
    const node = document.createElement("div");
    node.textContent = text;
    window.App?.reportCriticalError?.({
      type: "dependency_unavailable",
      phase: "markdown_render",
      message: "Markdown renderer unavailable; displaying unformatted text.",
      details: "bookmark markdown"
    });
    return node.innerHTML;
  }
  const html = window.marked.parse(text);
  return window.DOMPurify.sanitize(html, {
    // nur sichere Protokolle für Links erlauben
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:)/i
  });
}

// Kontostand: ein Tokenkonto pro Tag fuer alle Modi. Es lebt in
// App.tokenBudget (token-budget.js); /user_status und /usage liefern es als
// `token_budget`, genau wie jede Lauf-Antwort.

let bookmarksLoaded = false;
// The position of the account's line at which the first page was read.
let bookmarksReadAt = "";
let bookmarksNextCursor = null;
let bookmarksThrough = null;
let bookmarksLoading = false;
let bookmarksLoadRequestId = 0;
// The rows drawn from this browser's copy of the list (kept-chats.js), as long
// as the server has not confirmed them.
let keptBookmarks = null;
let openedBookmarkId = null;
const bookmarkDetailCache = new Map();
// Every request for a chat gets the next number. Two for the same chat can be
// on their way at once: the answer to the later one counts, whichever comes last.
let bookmarkAsks = 0;
let bookmarkDetailAsked = 0;
// The chats opened last, as they were shown (detail plus transcript), newest
// last: switching back shows one at once and checks it in the background
// (openBookmark). Every save of a chat drops its entry.
const bookmarkViewCache = new Map();
const BOOKMARK_VIEW_CACHE_SIZE = 10;
// The chat whose row is pressed (loadBookmarkAhead).
let bookmarkAhead = null;
// How often a chat is known to have changed on the server since this page
// loaded: a view asked for before the last time is asked for once more.
const bookmarkChanges = new Map();
const BOOKMARK_AHEAD_MS = 5000;
const authState = window.App.authState;
let accountMenuDocumentClickHandler = null;

window.addEventListener("consensio:run-registry-change", event => {
  // A run picked up again in the background is on nobody's screen.
  if (event.detail?.type === "created" && event.detail.runId !== event.detail.visibleRunId) return;
  if (["created", "visible", "visible-cleared", "saved-view", "cleared"].includes(event.detail?.type)) {
    // Whatever the view shows now, it is no longer a chat still loading.
    if (!window.App.runRegistry.opening()) hideChatOpening();
    // Share/Watch rehydration is view-owned just like bookmark detail loading.
    // A late result from saved view A must not replace the result id projected
    // by live run B.
    clearPreparedBookmarkShareResult();
  }
  if (event.detail?.type === "opening-failed") giveViewBack();
});

function publishAuthState(uid) {
  authState.publish(uid);
}

function clearAccountMenuDocumentListener() {
  if (!accountMenuDocumentClickHandler) return;
  document.removeEventListener("click", accountMenuDocumentClickHandler);
  accountMenuDocumentClickHandler = null;
}

function setActiveAuthIdentity(uid) {
  return authState.setIdentity(uid);
}

// Whose page this is: the account signed in, or until Firebase has answered
// the one this browser expects (auth-session-state.js).
function sessionUid() {
  return auth.currentUser?.uid || authState.expecting || null;
}
// Resolves once Firebase has said who is signed in.
let announceAccount;
const accountDecided = new Promise(resolve => { announceAccount = resolve; });

function isCurrentAuthenticatedUser(uid, generation) {
  return authState.isCurrent(uid, generation, auth.currentUser?.uid);
}

function setBookmarksAccess(isLoggedIn) {
  const section = document.querySelector(".bookmarks-section");
  const searchHead = document.querySelector(".sidebar-head");
  const searchTrigger = document.getElementById("bookmarkSearchTrigger");
  const search = document.getElementById("chatSearch");
  section?.classList.toggle("is-locked", !isLoggedIn);
  if (searchTrigger) {
    searchTrigger.disabled = !isLoggedIn;
    searchTrigger.setAttribute("aria-disabled", String(!isLoggedIn));
  }
  if (search) {
    search.disabled = !isLoggedIn;
    if (!isLoggedIn) search.value = "";
  }
  if (!isLoggedIn) {
    searchHead?.classList.remove("is-searching");
    searchTrigger?.setAttribute("aria-expanded", "false");
  }
}

const LEGACY_PROVIDER_KEY_STORAGE = [
    "openaiKey",
    "mistralKey",
    "anthropicKey",
    "geminiKey",
    "deepseekKey",
    "grokKey",
];

// With storage blocked in the browser, touching localStorage throws. One of
// these runs while this module loads: uncaught, it took the sign-in with it.
function forgetStored(key) {
  try { localStorage.removeItem(key); } catch (_) { /* nothing is stored then */ }
}

function clearLegacyProviderKeys() {
  LEGACY_PROVIDER_KEY_STORAGE.forEach(forgetStored);
}

function clearLocalProviderKeys() {
  ["openrouterKey", ...LEGACY_PROVIDER_KEY_STORAGE]
    .forEach(key => {
      forgetStored(key);
      const input = document.getElementById(key);
      if (input) input.value = "";
    });
}

// Einmalige Migration für bereits eingeloggte Nutzer, die seit der
// OpenRouter-Umstellung noch keinen Logout ausgeführt haben.
clearLegacyProviderKeys();

function clearAuthenticatedUiState() {
  window.App?.runRegistry?.clearAll?.("auth_reset");
  clearAccountMenuDocumentListener();
  forgetStored("id_token");
  window.App?.usageRun?.clear?.();
  window.App.state.set("isUserPro", false, "userTier");
  window.App.tokenBudget?.clear?.();
  window.App?.aiConsent?.clear?.();
  window.App?.dictation?.setAccount(null);
  if (window.App) window.App.earlyAgentModels = null;

  ["watchUsageDisplay", "countdownDisplay"]
    .forEach(id => {
      const node = document.getElementById(id);
      if (node) node.textContent = "";
    });
  window.App?.sidebarQuota?.setOpen?.(false);
  window.App?.sidebarQuota?.sync?.();

  const container = document.getElementById("bookmarksContainer");
  if (container) container.innerHTML = "";
  keptBookmarks = null;
  window.App?.keptChats?.forgetList?.();
  bookmarksLoaded = false;
  bookmarksNextCursor = null;
  bookmarksThrough = null;
  bookmarksLoading = false;
  bookmarksLoadRequestId += 1;
  openedBookmarkId = null;
  bookmarkDetailCache.clear();
  bookmarkViewCache.clear();
  bookmarkAhead = null;
  window.bookmarksData = [];
  window.App.accountLineFrom = null;
  window.App.accountLine?.end();
  window.App?.chatProjects?.reset?.();
  window.App?.chatArchive?.reset?.();
  // Its number stands in the menu whether or not the archive was ever opened.
  window.App?.archiveCount?.reset?.();
  window.App?.inbox?.reset();
  window.App?.composerStarters?.clear?.();
  // The composer words remembered for the next first frame were this
  // account's (app-bootstrap.js), as is a status check still waiting.
  window.App?.firstFrame?.forget?.();
  clearStatusRetry();
  setBookmarksAccess(false);
}

// A status check that fails for a moment (network, a deploy, the tier
// service) must not swap Agent for Consensus under the reader for the rest of
// the session. The account then stays "being checked": Agent's
// composer stands (agent-chat.js expectingAgent), nothing is sent, the composer
// says so once a check has failed, and the check runs again by itself with a
// growing pause, at once when the browser is back online or the tab returns,
// or on "Try now". Only a refusal (4xx) settles it as no Agent; a timeout
// (408), "too early" (425) or the rate limit (429, /user_status allows
// 20 a minute) is a moment too.
const STATUS_RETRY_MS = [2000, 5000, 8000, 15000, 30000, 60000];
const STATUS_MOMENT = new Set([408, 425, 429]);
let statusRetry = null;

function clearStatusRetry() {
  if (statusRetry) window.clearTimeout(statusRetry.timer);
  statusRetry = null;
  if (window.App) window.App.agentAccessCheck = null;
}

// `error`: why the check got no answer, so that the notice names the connection when it is that.
function scheduleStatusRetry(user, generation, attempt, error = null) {
  if (statusRetry) window.clearTimeout(statusRetry.timer);
  const delay = STATUS_RETRY_MS[Math.min(attempt, STATUS_RETRY_MS.length - 1)];
  const run = async () => {
    if (statusRetry?.run !== run) return;
    window.clearTimeout(statusRetry.timer);
    if (!isCurrentAuthenticatedUser(user.uid, generation)) { clearStatusRetry(); return; }
    let token = null, refused = null;
    try { token = await user.getIdToken(); } catch (error) { refused = error; }
    if (statusRetry?.run !== run) return;
    if (!isCurrentAuthenticatedUser(user.uid, generation)) { clearStatusRetry(); return; }
    if (!token) { scheduleStatusRetry(user, generation, attempt + 1, refused); return; }
    await checkUserStatusOnLoad(user, token, generation, attempt + 1);
  };
  statusRetry = { uid: user.uid, run, timer: window.setTimeout(run, delay) };
  window.App.agentAccessCheck = { uid: user.uid, failed: true, attempt, network: ["offline", "unreachable"].includes(window.App.userError?.kind?.(error)) };
  window.App.agentChat?.render?.();
  window.updateQuestionInputAccess?.();
}

// The first page of chats comes back by itself in the same way. It is asked
// for unseen: the list's error stands until the chats are there.
let firstBookmarksRetry = null;

function scheduleFirstBookmarks(user, generation, attempt = 0) {
  window.clearTimeout(firstBookmarksRetry?.timer);
  const run = async () => {
    if (firstBookmarksRetry?.run !== run) return;
    window.clearTimeout(firstBookmarksRetry.timer);
    firstBookmarksRetry = null;
    const wanted = () => !bookmarksLoaded && isCurrentAuthenticatedUser(user.uid, generation);
    if (!wanted()) return;
    let page = null;
    try { page = await requestBookmarkPage(await user.getIdToken()); } catch (_) { /* asked again below */ }
    if (!wanted()) return;
    const status = page?.response.status;
    if (page?.response.ok && !bookmarksLoading) {
      const loaded = await loadBookmarks({ firstPage: page });
      if (loaded && wanted()) firstBookmarksHere(user.uid);
    } else if (status >= 400 && status < 500 && !STATUS_MOMENT.has(status)) return;
    if (wanted() && !firstBookmarksRetry) scheduleFirstBookmarks(user, generation, attempt + 1);
  };
  firstBookmarksRetry = { run, timer: window.setTimeout(run, STATUS_RETRY_MS[Math.min(attempt, STATUS_RETRY_MS.length - 1)]) };
}

function retryStart() {
  statusRetry?.run();
  firstBookmarksRetry?.run();
}

window.App.retryAccountStatus = retryStart;
window.addEventListener("online", retryStart);
document.addEventListener("visibilitychange", () => { if (!document.hidden) retryStart(); });

// A connection that went quiet names no error: without an end the start would
// wait on it for minutes. Longer than the server waits for its database
// (storage_patience.py); the body has the same time again.
const ANSWER_MS = 30000;
function inTime(ask, read) {
  return window.App.withRequestDeadline(async (signal, touch) => {
    const response = await ask(signal);
    touch();
    return read(response);
  }, { timeoutMs: ANSWER_MS });
}

// This module runs before the deferred app bundle, whose start (app-init.js)
// sets the tier to Free; user-tier.js, the account mark and the agent modules
// do not exist before it. A status that answered first was overwritten there
// and a Pro account stayed Free in that tab. The requests leave at once;
// their answers apply after DOMContentLoaded, which
// follows every deferred script.
const appStarted = new Promise(resolve => {
  if (document.readyState === "complete") resolve();
  else document.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
});

async function checkUserStatusOnLoad(user, token, generation, attempt = 0) {
  if (!user || !token) return false;
  let loaded = false;
  let refused = false;
  let trouble = null;

  try {
    const ask = signal => fetch("/user_status", {
      method: "GET",
      signal,
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      }
    });
    const { response, data } = await inTime(
      signal => window.App.earlyRequests?.take("/user_status", user.uid, () => ask(signal)) ?? ask(signal),
      async response => ({ response, data: response.ok ? await response.json() : null }));
    if (!isCurrentAuthenticatedUser(user.uid, generation)) return;

    // A refusal is an answer; a server or network error is not.
    refused = response.status >= 400 && response.status < 500 && !STATUS_MOMENT.has(response.status);
    if (response.ok) {
      await appStarted;
      if (!isCurrentAuthenticatedUser(user.uid, generation)) return;

      loaded = true;
      clearStatusRetry();
      // The operator's own browsers leave the Umami numbers (docs/analytics.md).
      if (data.is_admin === true) window.consensioAnalytics?.excludeOperator?.();
      // Token and cost figures (.admin-only) are for the operator only.
      document.body.classList.toggle("viewer-is-admin", data.is_admin === true);
      // The account's workspace (Linux computer for the Agent): vm_time comes
      // only with it. Its settings, restore and composer button follow.
      document.body.classList.toggle("viewer-has-workspace", Boolean(data.vm_time));
      window.App.vmTime = data.vm_time || null;
      // Only such an account ever needs the live view; it takes up a takeover
      // from before a reload by itself.
      if (data.vm_time) window.App.later?.load("workspace-view", { quiet: true });
      // Which of the user's own plans (Claude, ChatGPT) may be used here;
      // toggles body.viewer-has-plans (connect.js).
      window.App.planAccess = { uid: user.uid, plans: data.connect || data.plans || null };
      window.App.connect?.setAccess?.(user.uid, window.App.planAccess.plans);
      window.App.workspaceView?.syncSettings?.();
      // Whether its sidebar is an inbox (inbox.js).
      window.App.inbox?.setAccess(user.uid, data.inbox === true);
      // 1. Konto sofort zeigen: das Tokenkonto des Tages.
      window.App.state.set("isUserPro", data.is_pro, "userTier");
      window.App.tokenBudget?.apply?.(data.token_budget, { uid: user.uid, authoritative: true });

      // 2. UI AKTUALISIEREN

      // "is_pro" ist kein vollstaendiger Status: es heisst nur
      // "Frontier-Modelle" und ist fuer Plus false.
      // Wer hier weiterhin nur das Flag durchreicht, macht aus jedem
      // Plus-Konto beim Laden ein Free-Konto. /user_status liefert "tier".
      const tier = data.tier ?? data.is_pro;
      window.App.agentAccess = { uid: user.uid, allowed: data.agent_access === true };
      window.App.mcpAccount = data.mcp_enabled ? user.uid : "";
      window.App.agentMcp?.sync();
      // Whether its questions may go to the AI providers yet (ai-consent.js).
      window.App.aiConsent?.set?.(user.uid, data.ai_consent);
      window.App.dictation?.setAccount(user.uid, data.dictation, data.audio_consent, data.ai_consent);

      // A) Der saubere Weg (falls vorhanden):
      if (typeof window.updateUserTierUI === "function") {
          window.updateUserTierUI(tier, true);
      }
      // Die Stufe des KONTOS -- getrennt von der Stufe auf dem Schirm, die ein
      // geoeffneter Lauf mitbringt. Sie faerbt das Konto-Kuerzel.
      window.App?.accountTier?.set?.(tier);
      // Premium Agent models unlock with the tier, which arrives after access.
      window.App.agentChat?.render?.();

      // B) FALLBACK -- nur wenn es den sauberen Weg oben nicht gibt. Liefe er
      // immer, schriebe er das Ergebnis von updateUserTierUI wieder um: Plus
      // verloere sein Badge und bekaeme den Free-Hinweis.
      if (typeof window.updateUserTierUI !== "function") {
        const badge = document.getElementById("proBadge");
        const upgradeLink = document.getElementById("upgradeLink");
        const isPro = data.is_pro === true;
        if (badge) badge.style.display = isPro ? "inline-block" : "none";
        if (upgradeLink) upgradeLink.style.display = isPro ? "none" : "inline";
        document.querySelectorAll('.premium-option').forEach(option => {
          option.disabled = !isPro;
          option.textContent = option.textContent
            .replace(/^Pro:\s*/i, '')
            .replace(' (Pro only)', '')
            .trim();
          if (option.disabled && option.selected) option.parentNode.selectedIndex = 0;
        });
      }
    }
  } catch (error) {
    trouble = error;
    console.error("Fehler beim User-Status Check:", error);
  }
  // Not answered: asked again (see STATUS_RETRY_MS). Refused: no Agent for
  // this session; the mode selector then shows Consensus, so nothing is sent
  // differently unseen.
  if (isCurrentAuthenticatedUser(user.uid, generation) && window.App?.agentAccess?.uid !== user.uid) {
    if (!loaded && !refused) {
      scheduleStatusRetry(user, generation, attempt, trouble);
    } else {
      clearStatusRetry();
      window.App.agentAccess = { uid: user.uid, allowed: false };
      window.App.agentChat?.render?.();
    }
  }
  return loaded;
}

// Also refreshes the session cookie used when returning to private links.
async function confirmRegistration(token) {
  try {
    return await inTime(signal => fetch("/confirm-registration", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: token })
    }), async res => {
      if (!res.ok) console.warn("Registration Check Failed:", await res.json());
      return res.ok;
    });
  } catch (err) {
    console.error("Error during confirm-registration:", err);
    return false;
  }
}

// A plain first page uses the same early modules as the kept rows. Plan
// chats, projects and inbox ordering also need the app and its access check.
// Keep failures on that path too, so all retry controls are available.
async function loadFirstBookmarks(user, token, generation) {
  const firstPage = requestBookmarkPage(token);
  const page = await firstPage.catch(() => null);
  const data = page?.data;
  if (!page?.response.ok || !data || keptPlanChats || data.inbox || data.projects?.length
      || Object.keys(data.plan_chats || {}).length) await appStarted;
  if (bookmarksLoaded || !isCurrentAuthenticatedUser(user.uid, generation)) return;
  const loaded = await loadBookmarks({ firstPage });
  await appStarted;
  if (loaded && isCurrentAuthenticatedUser(user.uid, generation)) {
    firstBookmarksHere(user.uid);
  } else if (isCurrentAuthenticatedUser(user.uid, generation)) {
    scheduleFirstBookmarks(user, generation);
  }
}

// However late the list came: only from here on does the page hear of what
// happens on the account's other devices.
function firstBookmarksHere(uid) {
  bookmarksLoaded = true;
  followAccount(uid);
  setTimeout(saveKeptBookmarks, 1000);
}

// The Agent's model list, asked for beside the status check. It lies unused
// until that check has allowed Agent, and agent-chat.js (loadModels) takes it
// only for the very user and generation named here. null: it asks itself.
function requestAgentModels(user, token, generation) {
  const ask = () => fetch("/agent/models", { headers: { "Authorization": "Bearer " + token } });
  const answer = (window.App.earlyRequests?.take("/agent/models", user.uid, ask) ?? ask())
    .then(async response => (response.ok ? { response, data: await response.json() } : null))
    .catch(() => null);
  window.App.earlyAgentModels = { user, generation, answer };
}

// The signed-in user object (with its uid + auth generation) whose UI this
// tab already set up. Firebase keeps the same User instance across its token
// refreshes; a new sign-in brings a new one.
let initializedAuthSession = null;

onIdTokenChanged(auth, async (user) => {
  const loginContainer = document.getElementById("loginContainer");
  const usageOptions   = document.getElementById("usageOptions");
  const previousAuthUid = authState.uid;
  const displayedUid = previousAuthUid || authState.expecting;
  // A first guest result can arrive in the middle of typing. Preserve the
  // actual textarea (selection, composition, whitespace). A logout or an
  // account switch still clears the previous session unconditionally.
  const keepInput = !displayedUid && !authState.known;
  const generation = setActiveAuthIdentity(user?.emailVerified ? user.uid : null);
  announceAccount();

  if (user) {
    // Unbestaetigt: kein Token persistieren, keine authentifizierten Calls —
    // aber auch KEIN Rauswurf. Der Nutzer bleibt angemeldet, sieht die
    // App und den Bestaetigungs-Streifen. Ausgeloggt zu werden, waehrend man
    // im Postfach sucht, war der teuerste Moment im ganzen Funnel.
    if (!user.emailVerified) {
      // Kann sein, dass der Link gerade geklickt wurde und nur das lokale
      // Objekt veraltet ist. Ergibt der frische Stand "bestaetigt", laeuft
      // dieser Handler gleich noch einmal — dann durch den verifizierten Ast.
      // Das reload() dieser Nachpruefung loest ihn auch unbestaetigt neu aus:
      // dann richtet der Lauf, der sie gestartet hat, die Seite ein.
      if (verificationRecheck?.uid === user.uid) return;
      let becameVerified = false;
      try {
        becameVerified = await recheckVerification();
      } catch (_) {
        // Offline oder gedrosselt: dann eben der Streifen.
      }
      if (becameVerified) return;
      // reload() hat den Handler womoeglich schon neu ausgeloest (dann
      // bestaetigt): der neuere Lauf gehoert der Seite, dieser raeumt nichts ab.
      if (generation !== authState.generation) return;

      try { localStorage.removeItem("id_token"); } catch (_) {}
      resetLoadedRunAfterLogout({ keepInput });
      clearAuthenticatedUiState();
      if (previousAuthUid) clearLocalProviderKeys();
      window.App.userSettings.stop();
      fetch("/auth/session", {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store"
      }).catch(() => {});
      showEmailVerificationGate({
        email: user.email || "",
        onResend: () => {
          trackAppEvent("auth_verification_resend");
          return sendVerificationMail(auth.currentUser || user);
        },
        onRecheck: async () => {
          const verified = await recheckVerification();
          trackAppEvent("auth_verification_recheck", { verified });
          return verified;
        },
        onSignOut: () => {
          trackAppEvent("auth_verification_gate_sign_out");
          signOut(auth).catch(error => console.error("Sign-out from verification gate failed:", error));
        },
      });
      trackAppEvent("auth_verification_gate_shown");
      if (typeof window.updateQuestionInputAccess === "function") {
        window.updateQuestionInputAccess();
      }
      // resetLoadedRunAfterLogout() hat den Composer eben geleert; die Frage,
      // auf die dieser Nutzer wartet, gehoert wieder hinein.
      window.App?.restoreQuestionDraft?.();
      if (usageOptions) usageOptions.style.display = "none";
      setBookmarksAccess(false);
      if (loginContainer) {
        loginContainer.innerHTML = "";
        loginContainer.hidden = true;
      }
      // Die Gast-Buttons oben rechts waeren hier tote Knoepfe (openAuthModal
      // steigt bei bestehender Session aus). Der Ausweg steht im Streifen.
      const unverifiedTopActions = document.getElementById("authTopActions");
      if (unverifiedTopActions) unverifiedTopActions.hidden = true;
      publishAuthState(null);
      return;
    }

    hideEmailVerificationGate();
    // Signed in (also on the way back from Google's redirect): the dialog
    // has done its job.
    closeAuthModal();

    if (displayedUid && displayedUid !== user.uid) {
      resetLoadedRunAfterLogout();
      clearAuthenticatedUiState();
      clearLocalProviderKeys();
      window.App.userSettings.stop();
    }

    // ab hier nur noch verifizierte Nutzer
    let token;
    try {
      token = await user.getIdToken(/* forceRefresh= */ false);
    } catch (_) {
      if (!isCurrentAuthenticatedUser(user.uid, generation)) return;
      document.documentElement.dataset.authUnavailable = "true";
      // This callback can run before the deferred app/popup module. Keep a
      // persistent, usable recovery control in the already parsed auth shell.
      if (loginContainer) {
        loginContainer.replaceChildren();
        loginContainer.hidden = false;
        const message = document.createElement("p");
        message.setAttribute("role", "status");
        message.textContent = "Your session could not be refreshed. Check your connection and reload.";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "btn";
        retry.textContent = "Reload";
        retry.addEventListener("click", () => window.location.reload());
        loginContainer.append(message, retry);
      }
      const watchUsage = document.getElementById("watchUsageDisplay");
      if (watchUsage) watchUsage.textContent = "—";
      window.App.tokenBudget?.markStale?.();
      const bookmarks = document.getElementById("bookmarksContainer");
      if (bookmarks?.querySelector(".skeleton")) bookmarks.replaceChildren();
      return;
    }
    if (!isCurrentAuthenticatedUser(user.uid, generation)) return;
    delete document.documentElement.dataset.authUnavailable;
    try { localStorage.setItem("id_token", token); } catch (_) {}
    if (typeof window.updateQuestionInputAccess === "function") {
      window.updateQuestionInputAccess();
    }

    const registration = confirmRegistration(token);
    // Private links need the session cookie before navigating away.
    if (SIGNED_IN_RETURN) {
      const sessionCookieSet = await registration;
      if (!isCurrentAuthenticatedUser(user.uid, generation)) return;
      if (sessionCookieSet) {
        window.location.replace(SIGNED_IN_RETURN);
        return;
      }
    }

    // Firebase refreshes the ID token hourly and fires this handler again
    // for the same session. The session cookie above needs the new token;
    // status, usage, bookmarks, watches and the account menu are current.
    // Reloading them cost Firestore reads every hour in every open tab and
    // redrew the account menu under the user's pointer.
    const sessionKey = { user, key: `${user.uid}:${generation}` };
    if (initializedAuthSession?.user === user && initializedAuthSession.key === sessionKey.key) return;

    // Settings, chats, models and status each use their own bearer token.
    // Apply them as they arrive, without adding the cookie request to the
    // critical path. Keep the cookie barrier for the rest of sign-in.
    window.App.userSettings.start({ uid: user.uid, getToken: () => user.getIdToken() });
    window.App.earlySend?.start();
    const chats = bookmarksLoaded ? null : loadFirstBookmarks(user, token, generation);
    if (window.App.expectsAgent?.()) requestAgentModels(user, token, generation);
    const [statusLoaded] = await Promise.all([checkUserStatusOnLoad(user, token, generation), registration]);
    if (!isCurrentAuthenticatedUser(user.uid, generation)) return;
    // The status check has drawn the composer: a list it did not take is not needed.
    window.App.earlyAgentModels = null;

    // 2) /usage carries the same tier and token account as /user_status; it
    // is only the second chance when that request failed.
    if (!statusLoaded) fetchUsageData(token, user.uid, generation);

    // 3) Bookmarks einmal pro Login laden
    await chats;
    if (!isCurrentAuthenticatedUser(user.uid, generation)) return;
    setBookmarksAccess(true);
    // The sidebar's watch count: the list the sign-in already loads (watch.js
    // on the auth state, the Watches page) is taken as it is; only a missing
    // one is fetched. A forced reload here was a second list request on
    // every sign-in.
    window.App?.watch?.loadState?.().catch(() => {});

    // 4) Usage-UI anzeigen
    if (usageOptions) {
      usageOptions.style.display = "block";
    }

    // Account-Reiter in den Settings einblenden. Die Sichtbarkeit des PANELS
    // gehoert allein dem Tab-Controller (app-ui.js); hier wird nur der Reiter
    // selbst freigegeben. Ein inline gesetztes display wuerde den Controller
    // sonst uebersteuern.
    window.App?.settingsTabs?.setTabAvailable?.("accountSettingsSection", true);

    // View-Switch-Pill ist immer sichtbar (auch ausgeloggt) — hier nichts tun.
    // Auth-Buttons oben rechts sind nur für Gäste.
    const authTopActions = document.getElementById("authTopActions");
    if (authTopActions) authTopActions.hidden = true;
    if (loginContainer) loginContainer.hidden = false;

    // 5) E‑Mail & Logout als Popup (öffnet aus der Sidebar-Fußzeile nach oben).
    // Echte Buttons statt span/a ohne href: nur so sind Öffner und Einträge
    // per Tab erreichbar — Logout gibt es nur hier.
    // Wie ein Apple-Monogramm: Vor- und Nachname ergeben zwei Buchstaben,
    // ohne Namen (E-Mail-Konto) bleibt es beim ersten Zeichen der Adresse.
    // Array.from statt charAt: ein Emoji am Anfang bleibt ein ganzes Zeichen.
    const displayName = (user.displayName || "").trim();
    const nameParts = displayName.split(/\s+/).filter(Boolean);
    const firstChar = text => Array.from(text)[0] || "";
    const emailInitial = (nameParts.length > 1
      ? firstChar(nameParts[0]) + firstChar(nameParts[nameParts.length - 1])
      : firstChar(displayName || user.email)).toUpperCase();
    clearAccountMenuDocumentListener();
    loginContainer.innerHTML = `
      <div class="email-container">
        <button type="button" id="emailIcon" class="email-icon" aria-haspopup="menu" aria-expanded="false" aria-controls="emailPopup" aria-label="Open account menu"></button>
        <div id="emailPopup" aria-label="Account" class="email-popup" role="menu" popover="manual" hidden>
          <div class="account-card" role="none" data-i18n-skip>
            <span id="accountCardMark" class="email-icon" aria-hidden="true"></span>
            <span class="account-card-name" data-tooltip-overflow></span>
            <span id="accountTierLabel" class="account-card-plan"></span>
            <span class="account-card-email" data-tooltip-overflow></span>
          </div>
          <!-- A phone does not show this menu: its rows are in Settings
               (the overview and Account, settings-phone.js). -->
          <div class="bookmark-menu-divider" role="separator"></div>
          <button type="button" id="archivedChatsButton" class="bookmark-menu-item" role="menuitem" tabindex="-1" data-archive-count><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 4h18v4H3zM5 8v11h14V8M10 12h4"/></svg><span>Archived chats</span><span class="archive-count" data-i18n-skip></span></button>
          <button type="button" id="sharedLinksButton" class="bookmark-menu-item" role="menuitem" tabindex="-1"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 15V4m-4 4 4-4 4 4M5 13v6h14v-6"/></svg><span>Shared links</span></button>
          <button type="button" id="watchedLinksButton" class="bookmark-menu-item" role="menuitem" tabindex="-1"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg><span>Scheduled</span></button>
          <div class="bookmark-menu-divider" role="separator"></div>
          <!-- The landing page for someone signed in: opening consens.io
               itself leads into the app (routers/pages.py), and the app
               shows no brand to click. "?home" says the page is meant. -->
          <a id="websiteLink" class="bookmark-menu-item" role="menuitem" tabindex="-1" href="/?home" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5s1.1-6.1 3.4-8.5z"/></svg><span>Website</span></a>
          <div class="bookmark-menu-divider" role="separator"></div>
          <button type="button" id="logoutButton" class="bookmark-menu-item" role="menuitem" tabindex="-1"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 5H5v14h5M15.5 8l4 4-4 4M19 12H10"/></svg><span>Log out</span></button>
        </div>
      </div>
    `;
    // Nutzerdaten nie in Markup interpolieren.
    const emailIcon = document.getElementById("emailIcon");
    const emailPopup = document.getElementById("emailPopup");
    emailIcon.textContent = emailInitial;
    document.getElementById("accountCardMark").textContent = emailInitial;
    // Ohne Namen steht die Adresse an seiner Stelle, nicht zweimal.
    emailPopup.querySelector(".account-card-name").textContent = displayName || user.email;
    emailPopup.querySelector(".account-card-email").textContent = displayName ? user.email : "";
    emailPopup.querySelector(".account-card").classList.toggle("is-nameless", !displayName);
    // innerHTML hat #emailIcon gerade ersetzt: die Klasse, die die Kontostufe
    // traegt, ist mit dem alten Knoten weg und muss neu gesetzt werden.
    window.App?.accountTier?.render?.();

    // The name beside the initial opens the same menu (sidebar footer).
    const accountIdentity = document.getElementById("accountIdentity");
    const logoutButton = document.getElementById("logoutButton");
    const sharedLinksButton = document.getElementById("sharedLinksButton");
    const archivedChatsButton = document.getElementById("archivedChatsButton");
    const watchedLinksButton = document.getElementById("watchedLinksButton");
    const accountMenuItems = () => Array.from(emailPopup.querySelectorAll('[role="menuitem"]'));
    // Wer das Menue geoeffnet hat, bekommt beim Schliessen per Escape den Fokus
    // zurueck (Kuerzel oder die Adresse in der Fusszeile).
    let accountMenuOpener = emailIcon;

    function focusAccountMenuItem(index) {
      const items = accountMenuItems();
      if (!items.length) return;
      items[(index + items.length) % items.length].focus();
    }

    // One of the app's popovers (App.popover): opening it closes any other
    // menu or card, and it comes out of the control that opened it. Never a
    // sheet: a phone has no account row.
    window.App.popover?.register(emailPopup, { close: () => setAccountMenuOpen(false), sheet: false });

    // In the top layer, as the sidebar would cut off what is wider than it:
    // over the account row, wherever that stands now.
    function liftAccountMenu() {
      const row = emailIcon.closest(".sidebar-account").getBoundingClientRect();
      emailPopup.style.setProperty("--account-menu-left", `${row.left}px`);
      emailPopup.style.setProperty("--account-menu-bottom", `${document.documentElement.clientHeight - row.top}px`);
      emailPopup.showPopover?.();
    }

    function setAccountMenuOpen(isOpen, { opener = null, focus = null } = {}) {
      if ((!emailPopup.hidden) !== isOpen) {
        if (isOpen && opener) accountMenuOpener = opener;
        if (isOpen) window.App.popover?.opened(emailPopup, { trigger: accountMenuOpener });
        else window.App.popover?.closed(emailPopup);
        emailPopup.hidden = !isOpen;
        if (isOpen) {
          window.App.planHint?.menuRow(emailPopup, accountMenuOpener, () => setAccountMenuOpen(false));
          liftAccountMenu();
          window.App.archiveCount?.show();
        } else emailPopup.hidePopover?.();
        emailIcon.setAttribute("aria-expanded", String(isOpen));
        if (accountIdentity) accountIdentity.setAttribute("aria-expanded", String(isOpen));
      }
      if (isOpen && focus === "first") focusAccountMenuItem(0);
      if (isOpen && focus === "last") focusAccountMenuItem(-1);
      if (!isOpen && focus === "opener") accountMenuOpener?.focus();
    }

    function toggleAccountMenu(opener) {
      const willOpen = emailPopup.hidden;
      setAccountMenuOpen(willOpen, { opener, focus: willOpen ? "first" : null });
    }

    function handleAccountOpenerKeydown(e, opener) {
      if (e.key === "Escape" && !emailPopup.hidden) {
        e.preventDefault();
        setAccountMenuOpen(false, { focus: "opener" });
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setAccountMenuOpen(true, { opener, focus: e.key === "ArrowDown" ? "first" : "last" });
      }
    }

    if (accountIdentity) {
      // Der Name, wo es einen gibt (Google), sonst der Teil der Adresse vor
      // dem @: die ganze Adresse passte in die Zeile nie und endete in "...".
      // Vollstaendig steht sie im Tooltip und oben im Menue.
      accountIdentity.textContent = displayName || user.email.split("@")[0];
      accountIdentity.title = user.email;
      accountIdentity.setAttribute("aria-label", window.App.t("Account menu for {email}", { email: user.email }));
      accountIdentity.setAttribute("aria-expanded", "false");
      accountIdentity.hidden = false;
      accountIdentity.onclick = e => { e.stopPropagation(); toggleAccountMenu(accountIdentity); };
      accountIdentity.onkeydown = e => handleAccountOpenerKeydown(e, accountIdentity);
    }
    const accountPlanLine = document.getElementById("accountPlanLine");
    if (accountPlanLine) accountPlanLine.hidden = false;

    // Ein <button> loest Enter/Leertaste selbst als click aus.
    emailIcon.addEventListener("click", e => {
      e.stopPropagation();
      toggleAccountMenu(emailIcon);
    });
    emailIcon.addEventListener("keydown", e => handleAccountOpenerKeydown(e, emailIcon));

    // Menue-Tastatur: Pfeile wandern (mit Umlauf), Home/End springen, Escape
    // schliesst und gibt den Fokus zurueck, Tab verlaesst das Menue.
    emailPopup.addEventListener("keydown", e => {
      const items = accountMenuItems();
      const index = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        focusAccountMenuItem(index < 0 ? (step > 0 ? 0 : -1) : index + step);
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        focusAccountMenuItem(e.key === "Home" ? 0 : -1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAccountMenuOpen(false, { focus: "opener" });
      } else if (e.key === "Tab") {
        setAccountMenuOpen(false);
      }
    });

    // Übersicht der geteilten Consensus-Links direkt aus dem User-Menü öffnen.
    // stopPropagation: der umschließende #loginContainer hat einen eigenen
    // Klick-Handler (für Gäste öffnet er den Login).
    if (sharedLinksButton) {
      sharedLinksButton.addEventListener("click", e => {
        e.stopPropagation();
        setAccountMenuOpen(false);
        if (typeof window.openShareDialog === "function") {
          window.openShareDialog("list");
        }
      });
    }

    // The settled chats (chat-archive.js): found, opened, unarchived there.
    if (archivedChatsButton) {
      archivedChatsButton.addEventListener("click", e => {
        e.stopPropagation();
        setAccountMenuOpen(false);
        window.App?.chatArchive?.open?.({ opener: accountMenuOpener });
      });
    }

    if (watchedLinksButton) {
      watchedLinksButton.addEventListener("click", e => {
        e.stopPropagation();
        setAccountMenuOpen(false);
        window.openWatchDashboard?.();
      });
    }

    // A link among buttons: the click goes on to the page, the menu closes
    // behind it, and Space opens it as it presses a button.
    const websiteLink = document.getElementById("websiteLink");
    websiteLink.addEventListener("click", e => {
      e.stopPropagation();
      setAccountMenuOpen(false);
    });
    websiteLink.addEventListener("keydown", e => {
      if (e.key !== " ") return;
      e.preventDefault();
      websiteLink.click();
    });

    logoutButton.addEventListener("click", e => {
      // stopPropagation: Klick soll den loginContainer-Handler nicht treffen.
      e.stopPropagation();
      setAccountMenuOpen(false);
      openLogoutConfirm();
    });

    accountMenuDocumentClickHandler = e => {
      if (!loginContainer.contains(e.target)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener("click", accountMenuDocumentClickHandler);
    initializedAuthSession = sessionKey;
    endedSession.signedIn();
    publishAuthState(user.uid);

    } else {
        // Cleanup bei Logout
        initializedAuthSession = null;
        hideEmailVerificationGate();
        const wordsKept = !endedSession.onPurpose() && window.App?.composerDrafts?.setAside?.() === true;
        resetLoadedRunAfterLogout({ keepInput });
        clearAuthenticatedUiState();
        if (previousAuthUid) clearLocalProviderKeys();
        endedSession.note(previousAuthUid, wordsKept);
        window.App.userSettings.stop();
        fetch("/auth/session", {
          method: "DELETE",
          credentials: "same-origin",
          cache: "no-store"
        }).catch(() => {});
        if (typeof window.updateQuestionInputAccess === "function") {
          window.updateQuestionInputAccess();
        }
        // Restore a waiting draft only if the field is still empty.
        window.App?.restoreQuestionDraft?.();
        loginContainer.innerHTML = "";
        loginContainer.hidden = true;

        // Gäste: Login/Sign-up-Buttons oben rechts einblenden (View-Switch
        // bleibt sichtbar; Watches bittet beim Klick um Login).
        const authTopActionsOff = document.getElementById("authTopActions");
        if (authTopActionsOff) authTopActionsOff.hidden = false;

        const upgradeLinkOff = document.getElementById("upgradeLink");
        if (upgradeLinkOff) upgradeLinkOff.style.display = "none";
        const accountIdentityOff = document.getElementById("accountIdentity");
        if (accountIdentityOff) {
          accountIdentityOff.hidden = true;
          accountIdentityOff.textContent = "";
          accountIdentityOff.onclick = null;
          for (const name of ["title", "aria-label"]) accountIdentityOff.removeAttribute(name);
        }
        const accountPlanLineOff = document.getElementById("accountPlanLine");
        if (accountPlanLineOff) accountPlanLineOff.hidden = true;

        if (usageOptions) usageOptions.style.display = "none";

        window.App?.settingsTabs?.setTabAvailable?.("accountSettingsSection", false);

        // A) Badge verstecken (Direkter Zugriff)
        const badge = document.getElementById("proBadge");
        if (badge) badge.style.display = "none";

        // B) Kein Konto, kein Kontostand.
        window.App.tokenBudget?.clear?.();

        // C) Premium Modelle wieder sperren
        const premiumOptions = document.querySelectorAll('.premium-option');
        premiumOptions.forEach(option => {
            option.disabled = true;
            option.textContent = option.textContent
                .replace(/^Pro:\s*/i, '')
                .replace(' (Pro only)', '')
                .trim();

            // Falls ausgewählt (Cache-Problem), zurücksetzen auf Standard
            if (option.selected) {
                option.parentNode.selectedIndex = 0;
            }
        });

        if (typeof window.updateUserTierUI === "function") {
            window.updateUserTierUI(false, false); // tier=false, isLoggedIn=false
        }
        window.App?.accountTier?.set?.("free");
        document.body.classList.remove("viewer-is-admin", "viewer-has-workspace");
        window.App.planAccess = null;
        window.App.connect?.reset?.();
        window.App.vmTime = null;
        window.App.workspaceView?.syncSettings?.();
        publishAuthState(null);
        // Only now is the session known to be gone. The field was drawn
        // above while the page still expected the account this browser
        // remembered (app-bootstrap.js expectedSession): an ended session
        // (password changed elsewhere, account disabled, a Google sign-in
        // that came back without a user) left it grey and locked under
        // "Log in" until a reload.
        if (typeof window.updateQuestionInputAccess === "function") {
          window.updateQuestionInputAccess();
        }
      }
    });

async function fetchUsageData(token, uid, generation) {
  try {
    const response = await fetch("/usage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: token })
    });
    if (!isCurrentAuthenticatedUser(uid, generation)) return false;
    const data = await response.json();
    await appStarted;
    if (!response.ok || !isCurrentAuthenticatedUser(uid, generation)) return false;

    // /usage is an authoritative tier snapshot too. This lets a Pro account
    // recover in the same session when the earlier /user_status request had a
    // transient failure.
    const isPro = data.is_pro === true;
    // Auch hier gilt: "is_pro" allein macht aus Plus ein Free-Konto.
    const tier = data.tier ?? isPro;
    window.App.state.set("isUserPro", isPro, "userTier");
    if (typeof window.updateUserTierUI === "function") {
      window.updateUserTierUI(tier, true);
    }
    window.App?.accountTier?.set?.(tier);
    window.App.agentChat?.render?.();
    // /usage is authoritative: after the UTC reset or an admin reset the
    // account may legitimately go back up. token-budget.js is in the head
    // group, so it exists before any module response arrives.
    window.App.tokenBudget?.apply?.(data.token_budget, { uid, authoritative: true });
    return true;
  } catch (err) {
    if (isCurrentAuthenticatedUser(uid, generation)) {
      console.error("Error when retrieving the quota:", err);
    }
    return false;
  }
}

window.refreshUsageData = async function () {
  const requestUser = auth.currentUser;
  if (!requestUser) return false;
  const requestUid = requestUser.uid;
  const requestGeneration = authState.generation;
  try {
    const token = await requestUser.getIdToken(false);
    if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return false;
    return await fetchUsageData(token, requestUid, requestGeneration);
  } catch (error) {
    if (isCurrentAuthenticatedUser(requestUid, requestGeneration)) {
      console.error("Could not refresh usage after UTC reset:", error);
    }
    return false;
  }
};

// ---------------------------------------------------------------------------
// Login / sign-up dialog (#loginModal in index.html, style in auth-modal.css)
//
// The dialog decides whether a newcomer stays. One form with two tabs (Log in
// | Sign up), Google first, every action shows that it is working, errors sit
// next to the control that caused them, and Enter submits.
// ---------------------------------------------------------------------------

const REMEMBERED_EMAIL_KEY = "consensio.authEmail";
const REDIRECT_KEY = "consensio.googleRedirectPending";
// An app saved to the iPhone home screen (navigator.standalone exists only on
// iOS) keeps its own storage, and a link from the mail opens Safari: a login
// there never reaches the app's window. There the mail sets a password (the
// app's earlier way), and the login link is not offered. The iPhone app is
// the same until it opens consens.io links itself (docs/ios-app.md).
const HOME_SCREEN_APP = navigator.standalone === true
  || Boolean(window.App?.native && !window.App.native.can("universal-links"));
// Google refuses to sign in inside an app's web view; the iPhone app offers
// it once it signs in with Google itself (docs/ios-app.md).
const GOOGLE_SIGN_IN_UNAVAILABLE = Boolean(window.App?.native && !window.App.native.can("sign-in.google"));
// Same rule as RegisterRequest in app/api/routers/auth.py.
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const NETWORK_ERROR_MESSAGE = "Network error. Please check your internet connection and try again.";
const WRONG_CREDENTIALS_MESSAGE = GOOGLE_SIGN_IN_UNAVAILABLE
  ? "Email or password is not correct."
  : "Email or password is not correct. Signed up with Google? Use “Continue with Google” above.";

const AUTH_MODE_COPY = {
  login: { title: "Log in to consens.io", lead: "Pick up where you left off." },
  register: {
    title: "Create your free account",
    lead: "Ask once and see where leading AI models agree and where they don’t.",
  },
};
// Opened for a reason (a guest's Send): that reason replaces the lead on both
// tabs until the dialog closes.
let authContextLead = "";
// What a refused sign-in link said (LINK_FAILURE_LEADS): it stands over Log
// in, where a new link is one click away, until one is sent, the reader
// turns to Sign up, or the dialog closes.
let linkFailureLead = "";

function mapFirebaseLoginError(error) {
  // SDK 9.22 predates Firebase's e-mail enumeration protection: a wrong
  // password arrives as auth/internal-error carrying INVALID_LOGIN_CREDENTIALS.
  const message = String(error?.message || "");
  switch (error?.code) {
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
      return WRONG_CREDENTIALS_MESSAGE;
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/user-disabled":
      return "This account is blocked. Write to contact@consens.io if this is a mistake.";
    case "auth/too-many-requests":
      return "Too many attempts to log in. Wait a few minutes or reset your password.";
    case "auth/network-request-failed":
      return NETWORK_ERROR_MESSAGE;
    default:
      if (/INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/.test(message)) {
        return WRONG_CREDENTIALS_MESSAGE;
      }
      return "Logging in didn’t work. Try again.";
  }
}

function mapPasswordResetError(error) {
  switch (error?.code) {
    case "auth/invalid-email":
    case "auth/missing-email":
      return "Enter a valid email address.";
    case "auth/too-many-requests":
      return "Too many requests. Wait a few minutes and try again.";
    case "auth/network-request-failed":
      return NETWORK_ERROR_MESSAGE;
    default:
      return "The password couldn’t be reset. Try again.";
  }
}

function mapGoogleSignInError(error) {
  switch (error?.code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
    case "auth/user-cancelled":
      return "The Google window closed before you were logged in. Try again, or use your email below.";
    case "auth/popup-blocked":
      return "Your browser blocked the Google window. Allow pop-ups for consens.io and try again, or use your email below.";
    case "auth/web-storage-unsupported":
    case "auth/operation-not-supported-in-this-environment":
      return "This browser blocks what logging in with Google needs. Open consens.io in Safari or Chrome, or use your email below.";
    case "auth/user-disabled":
      return "This account is blocked. Write to contact@consens.io if this is a mistake.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a few minutes and try again.";
    case "auth/network-request-failed":
      return NETWORK_ERROR_MESSAGE;
    default:
      return "Logging in with Google didn’t work this time. Try again, or use your email below.";
  }
}

function mapAppleSignInError(error) {
  switch (error?.code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
    case "auth/user-cancelled":
      return "The Apple window closed before you were logged in. Try again, or use your email below.";
    case "auth/popup-blocked":
      return "Your browser blocked the Apple window. Allow pop-ups for consens.io and try again, or use your email below.";
    case "auth/account-exists-with-different-credential":
      return "There is already an account with this email address. Log in the way you did before.";
    case "auth/user-disabled":
    case "auth/too-many-requests":
    case "auth/network-request-failed":
      return mapGoogleSignInError(error);
    default:
      return "Logging in with Apple didn’t work this time. Try again, or use your email below.";
  }
}

// --- Environment --------------------------------------------------------

function isCoarsePointer() {
  return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
}

function isMobileBrowser() {
  const ua = navigator.userAgent || "";
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

// Google refuses OAuth inside embedded app browsers ("disallowed_useragent"),
// and their pop-ups go nowhere. Visitors from a LinkedIn post land exactly
// there, so they get a way out instead of a dead Google button.
function inAppBrowserName() {
  const ua = navigator.userAgent || "";
  if (/LinkedInApp/i.test(ua)) return "LinkedIn";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return "Facebook";
  if (/musical_ly|BytedanceWebview|TikTok/i.test(ua)) return "TikTok";
  if (/Snapchat/i.test(ua)) return "Snapchat";
  if (/\bLine\//.test(ua)) return "LINE";
  if (/; wv\)/.test(ua)) return "app";
  return "";
}

// Firebase's sign-in helpers are served from this very origin when
// FIREBASE_AUTH_DOMAIN names this host (app/api/routers/firebase_auth_proxy.py).
// Only then does the redirect flow survive Safari's storage partitioning, so
// only then do phones get the redirect instead of a pop-up tab.
function authDomainIsFirstParty() {
  return String(window.FIREBASE_CONFIG?.authDomain || "") === window.location.host;
}

function prefersRedirect() {
  return authDomainIsFirstParty() && isMobileBrowser();
}

function passwordSetupSettings() {
  const lang = window.App.lang === "de" ? "&lang=de" : "&lang=en";
  const target = window.App.connectTarget?.();
  const back = target ? lang + "#connect=" + Math.floor(target / 1000) : "";
  return { url: `${window.location.origin}/app?setup=1${back}`, handleCodeInApp: false };
}

function rememberEmail(email) {
  try { localStorage.setItem(REMEMBERED_EMAIL_KEY, email); } catch (_) {}
}

function rememberedEmail() {
  try { return localStorage.getItem(REMEMBERED_EMAIL_KEY) || ""; } catch (_) { return ""; }
}

function forgetRememberedEmail() {
  try { localStorage.removeItem(REMEMBERED_EMAIL_KEY); } catch (_) {}
}

// A fresh page starts the signed-in app from a clean slate (a guest's demo
// run does not belong to the account) and keeps the page the user was on.
async function continueSignedIn() {
  // The hand feels it went through before the page reloads (nothing outside
  // the app).
  window.App.haptic?.("success");
  // A guest's question waiting for this sign-in goes out on the fresh page,
  // not in this one while it unloads (composer-invite.js).
  window.App.reloadingAfterSignIn = true;
  // The fresh page paints the account from its first frame
  // (app-bootstrap.js reads the stored token): without it the Google sign-in
  // came back as a guest page that turned into the app a second later.
  try {
    const user = auth.currentUser;
    if (user?.emailVerified) localStorage.setItem("id_token", await user.getIdToken());
  } catch (_) { /* the fresh page still finds the session, one frame later */ }
  const url = new URL(window.location.href);
  url.searchParams.delete("setup");
  const setup = window.App.connectTarget?.() && !window.App.connectDesktop?.pending?.();
  if (setup) {
    // A fragment-only replace stays in the guest document. Sign-in needs
    // a fresh page even when the mail and /app have the same path.
    window.history.replaceState(window.history.state, "", url.pathname + url.search + "#connect");
    window.location.reload();
  } else window.location.replace(url.pathname + url.search);
}

// --- Elements -----------------------------------------------------------

const formEl = document.getElementById("loginForm");
const titleEl = document.getElementById("authTitle");
const leadEl = document.getElementById("authLead");
const tabsEl = document.getElementById("authTabs");
const tabLoginEl = document.getElementById("authTabLogin");
const tabRegisterEl = document.getElementById("authTabRegister");
const singleMailNoteEl = document.getElementById("singleMailNote");

const emailEl = document.getElementById("loginEmail");
const passEl = document.getElementById("loginPassword");
const passFieldEl = document.getElementById("loginPasswordField");
const passRevealEl = document.getElementById("loginPasswordReveal");
const forgotRowEl = document.getElementById("forgotPasswordRow");
const forgotBtn = document.getElementById("forgotPasswordButton");

const loginBtn = document.getElementById("loginButton");
const confirmRegisterBtn = document.getElementById("confirmRegisterButton");
const sendLinkBtn = document.getElementById("sendLinkButton");
const altRowEl = document.getElementById("authAltRow");
const emailLinkBtn = document.getElementById("emailLinkButton");
const passwordModeBtn = document.getElementById("passwordModeButton");
const loginNoticeEl = document.getElementById("loginNotice");
const loginErr = document.getElementById("loginError");
const registerErr = document.getElementById("registerError");

const googleBtn = document.getElementById("googleLoginButton");
const googleLabelEl = document.getElementById("googleLoginLabel");
const googleErr = document.getElementById("googleError");
const appleBtn = document.getElementById("appleLoginButton");
const appleLabelEl = document.getElementById("appleLoginLabel");
const appleErr = document.getElementById("appleError");
// Only where the server can also end Apple's tokens again (apple_sign_in.py).
// An app's own browser has no window for it.
const APPLE_SIGN_IN_OFFERED = window.App?.native
  ? window.APPLE_SIGN_IN?.app === true && window.App.native.can("sign-in.apple")
  : window.APPLE_SIGN_IN?.web === true && !inAppBrowserName();
appleBtn.hidden = !APPLE_SIGN_IN_OFFERED;
const inAppNoticeEl = document.getElementById("inAppBrowserNotice");
const inAppNameEl = document.getElementById("inAppBrowserName");
const inAppHintEl = document.getElementById("inAppBrowserHint");
const inAppOpenEl = document.getElementById("inAppOpenBrowser");
const inAppCopyEl = document.getElementById("inAppCopyLink");
// Without either the email form stands alone, with no "or with email" above it.
if (GOOGLE_SIGN_IN_UNAVAILABLE) {
  googleBtn.hidden = true;
  document.getElementById("oauthDivider").hidden = !APPLE_SIGN_IN_OFFERED;
}

const registrationSuccessEl = document.getElementById("registrationSuccess");
const registrationSuccessEmailEl = document.getElementById("registrationSuccessEmail");
const registrationMailboxEl = document.getElementById("registrationMailboxLink");
const registrationResendBtn = document.getElementById("registrationResendButton");
const registrationChangeBtn = document.getElementById("registrationChangeButton");
const registrationStatusEl = document.getElementById("registrationStatus");
const registrationSetupTextEl = document.getElementById("registrationSetupText");
const registrationLoginBtn = document.getElementById("registrationLoginButton");
const linkConfirmEl = document.getElementById("linkConfirm");
const linkConfirmBtn = document.getElementById("linkConfirmButton");

let lastRegisteredEmail = "";
// The tab that sent the link ("register" or "link"): "Use a different
// address" goes back to it.
let lastLinkMode = "register";
let resendTimer = 0;
// Returning to the same tab and address can already mean a different request.
let mailRevision = 0;
let formRevision = 0;
let showingResetNotice = false;

function resetMailRequests() {
  mailRevision++;
  if (confirmRegisterBtn.disabled) setRegisterPending(false);
  if (sendLinkBtn.disabled) setButtonPending(sendLinkBtn, false);
  forgotBtn.disabled = false;
}

function leaveAuthForm() {
  formRevision++;
  window.clearInterval(resendTimer);
  resetMailRequests();
}

// --- Small state helpers -----------------------------------------------

function setButtonPending(button, isPending, pendingLabel) {
  if (!button) return;
  if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent.trim();
  button.disabled = isPending;
  button.setAttribute("aria-busy", String(isPending));
  button.textContent = isPending ? pendingLabel : button.dataset.idleLabel;
}

function setIdleLabel(button, label) {
  button.dataset.idleLabel = label;
  if (!button.disabled) button.textContent = label;
}

function setRegisterPending(isPending) {
  setButtonPending(confirmRegisterBtn, isPending, "Sending link…");
}

function setGooglePending(isPending, label = "Waiting for Google…") {
  googleBtn.disabled = isPending;
  googleBtn.setAttribute("aria-busy", String(isPending));
  googleLabelEl.textContent = isPending ? label : "Continue with Google";
}

function setApplePending(isPending, label = "Waiting for Apple…") {
  appleBtn.disabled = isPending;
  appleBtn.setAttribute("aria-busy", String(isPending));
  appleLabelEl.textContent = isPending ? label : "Continue with Apple";
}

function clearFieldErrors() {
  loginErr.textContent = "";
  registerErr.textContent = "";
  for (const field of [emailEl, passEl]) {
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-errormessage");
  }
}

function clearAuthMessages() {
  clearFieldErrors();
  googleErr.textContent = "";
  appleErr.textContent = "";
  showingResetNotice = false;
  loginNoticeEl.textContent = "";
}

formEl.addEventListener("input", event => {
  if (formEl.hidden) return;
  if (event.target === emailEl) {
    resetMailRequests();
    if (showingResetNotice) loginNoticeEl.textContent = "";
    clearFieldErrors();
  } else if (event.target === passEl && (passEl.hasAttribute("aria-invalid") || emailEl.hasAttribute("aria-invalid"))) {
    clearFieldErrors();
  }
});

function showFieldError(target, field, message) {
  target.textContent = message;
  field.setAttribute("aria-invalid", "true");
  field.setAttribute("aria-errormessage", target.id);
  field.focus();
}

function hidePassword() {
  passEl.type = "password";
  passRevealEl.textContent = "Show";
  passRevealEl.setAttribute("aria-pressed", "false");
}

// Three modes of one form: "login" (password), "link" (a sign-in link by
// mail, under the Log in tab) and "register".
function setMode(mode) {
  const current = mode === "register" || mode === "link" ? mode : "login";
  const isRegister = current === "register";
  leaveAuthForm();
  formEl.dataset.mode = current;
  formEl.hidden = false;
  tabsEl.hidden = false;
  registrationSuccessEl.hidden = true;
  linkConfirmEl.hidden = true;
  setRegisterPending(false);
  setButtonPending(loginBtn, false);
  setButtonPending(sendLinkBtn, false);
  setIdleLabel(sendLinkBtn, "Email me a link");
  hidePassword();

  const copy = AUTH_MODE_COPY[isRegister ? "register" : "login"];
  if (isRegister) linkFailureLead = "";
  titleEl.textContent = copy.title;
  leadEl.textContent = linkFailureLead || authContextLead || copy.lead;
  [[tabLoginEl, !isRegister], [tabRegisterEl, isRegister]].forEach(([tab, selected]) => {
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });

  passFieldEl.hidden = current !== "login";
  emailEl.enterKeyHint = current === "login" ? "next" : "go";
  forgotRowEl.hidden = current !== "login";
  singleMailNoteEl.classList.toggle("u-display-none", !isRegister);
  confirmRegisterBtn.classList.toggle("u-display-none", !isRegister);
  loginBtn.classList.toggle("u-display-none", current !== "login");
  sendLinkBtn.classList.toggle("u-display-none", current !== "link");
  altRowEl.hidden = isRegister || HOME_SCREEN_APP;
  emailLinkBtn.hidden = current !== "login";
  passwordModeBtn.hidden = current !== "link";
  clearAuthMessages();
}

function selectAuthTab(mode) {
  if (formEl.dataset.mode === mode && !formEl.hidden) return;
  // Sign up and the link hide the password row: the dialog follows its
  // fields with one height movement instead of jumping (App.watchUi.smoothHeight).
  const smooth = window.App?.watchUi?.smoothHeight;
  const box = formEl.closest(".auth-modal");
  if (smooth && box) smooth(box, () => setMode(mode));
  else setMode(mode);
  trackAppEvent("auth_mode_changed", { mode });
}

tabLoginEl.addEventListener("click", () => selectAuthTab("login"));
tabRegisterEl.addEventListener("click", () => selectAuthTab("register"));
tabsEl.addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === "ArrowLeft" || event.key === "Home" ? tabLoginEl : tabRegisterEl;
  selectAuthTab(next === tabLoginEl ? "login" : "register");
  next.focus();
});

// The address is often filled in already: then the next step is the button.
emailLinkBtn.addEventListener("click", () => {
  selectAuthTab("link");
  (emailEl.value.trim() ? sendLinkBtn : emailEl).focus();
});
passwordModeBtn.addEventListener("click", () => {
  selectAuthTab("login");
  (emailEl.value.trim() ? passEl : emailEl).focus();
});

passRevealEl.addEventListener("click", () => {
  const show = passEl.type === "password";
  passEl.type = show ? "text" : "password";
  passRevealEl.textContent = show ? "Hide" : "Show";
  passRevealEl.setAttribute("aria-pressed", String(show));
  passEl.focus();
});

// In password mode the phone offers Next on the email field. Let Enter
// submit a filled pair (including autofill) and leave composition to the IME.
emailEl.addEventListener("keydown", event => {
  if (event.key !== "Enter" || window.App?.isComposingKey?.(event) || formEl.dataset.mode !== "login") return;
  if (!passEl.value && EMAIL_PATTERN.test(emailEl.value.trim())) {
    event.preventDefault();
    passEl.focus();
  }
});
formEl.addEventListener("submit", event => {
  event.preventDefault();
  if (formEl.dataset.mode === "register") handleRegister();
  else if (formEl.dataset.mode === "link") handleSendLink();
  else handleEmailLogin();
});

// --- Sign up and the sign-in link -----------------------------------------
//
// Both send the same mail through /register: one button in it logs in
// (app/services/sign_in_links.py). Existing and new addresses get the same
// answer, so the form never tells a stranger whether an address has an
// account.

const MAILBOXES = [
  [/^(gmail|googlemail)\.com$/, "Gmail", "https://mail.google.com/mail/u/0/#inbox"],
  [/^(outlook|hotmail|live|msn)\.[a-z.]+$/, "Outlook", "https://outlook.live.com/mail/0/inbox"],
  [/^(yahoo|ymail)\.[a-z.]+$/, "Yahoo Mail", "https://mail.yahoo.com/"],
  [/^(icloud|me|mac)\.com$/, "iCloud Mail", "https://www.icloud.com/mail"],
  [/^gmx\.[a-z.]+$/, "GMX", "https://www.gmx.net/"],
  [/^web\.de$/, "WEB.DE", "https://web.de/"],
  [/^t-online\.de$/, "Telekom Mail", "https://email.t-online.de/"],
];

function mailboxFor(email) {
  const domain = String(email).split("@").pop().toLowerCase();
  const hit = MAILBOXES.find(([pattern]) => pattern.test(domain));
  return hit ? { name: hit[1], url: hit[2] } : null;
}

async function requestSignInLink(email) {
  try {
    const response = await fetch("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, ...(HOME_SCREEN_APP ? { password_setup: true } : {}),
        ...(window.App?.connectTarget?.() || window.App?.connectDesktop?.pending?.() ? { connect: "setup" } : {}) })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.status === "check_inbox") return { ok: true };
    if (response.status === 429) {
      return { ok: false, message: "Too many attempts. Wait a minute and try again." };
    }
    if (response.status === 422) {
      return { ok: false, message: "Check the email address. It looks incomplete." };
    }
    return {
      ok: false,
      message: typeof data.detail === "string"
        ? data.detail
        : "We couldn’t send the link right now. Try again in a moment.",
    };
  } catch (error) {
    console.error("Sign-in link request failed:", error);
    return { ok: false, networkError: true, message: "We couldn’t send the link. Check your connection and try again." };
  }
}

async function handleRegister() {
  if (confirmRegisterBtn.disabled) return;
  clearAuthMessages();
  const email = (emailEl.value || "").trim();
  if (!email) {
    showFieldError(registerErr, emailEl, "Enter your email address.");
    return;
  }
  if (!EMAIL_PATTERN.test(email)) {
    showFieldError(registerErr, emailEl, "Check the email address. It looks incomplete.");
    return;
  }
  trackAppEvent("auth_register_started");
  setRegisterPending(true);
  // Never try caller-chosen credentials here: that would reveal whether the
  // backend had just created the account.
  const revision = mailRevision;
  const result = await requestSignInLink(email);
  if (revision !== mailRevision) return;
  setRegisterPending(false);
  if (result.ok) {
    rememberEmail(email);
    showRegistrationSuccess(email, "register");
    trackAppEvent("auth_register_result", { status: "success" });
    trackAppEvent("signup", { method: "email" });
  } else {
    registerErr.textContent = result.message;
    trackAppEvent("auth_register_result", { status: "error" });
  }
}

async function handleSendLink() {
  if (sendLinkBtn.disabled) return;
  clearAuthMessages();
  const email = (emailEl.value || "").trim();
  if (!email) {
    showFieldError(loginErr, emailEl, "Enter your email address.");
    return;
  }
  if (!EMAIL_PATTERN.test(email)) {
    showFieldError(loginErr, emailEl, "Check the email address. It looks incomplete.");
    return;
  }
  trackAppEvent("auth_link_requested");
  setButtonPending(sendLinkBtn, true, "Sending link…");
  const revision = mailRevision;
  const result = await requestSignInLink(email);
  if (revision !== mailRevision) return;
  setButtonPending(sendLinkBtn, false);
  if (result.ok) {
    rememberEmail(email);
    showRegistrationSuccess(email, "link");
    trackAppEvent("auth_link_request_result", { status: "success" });
  } else {
    loginErr.textContent = result.message;
    trackAppEvent("auth_link_request_result", { status: "error" });
  }
}

function startResendCooldown(seconds) {
  window.clearInterval(resendTimer);
  let left = seconds;
  const render = () => {
    registrationResendBtn.disabled = left > 0;
    registrationResendBtn.textContent = left > 0 ? `Send again in ${left} s` : "Send the link again";
  };
  render();
  if (left <= 0) return;
  resendTimer = window.setInterval(() => {
    left -= 1;
    render();
    if (left <= 0) window.clearInterval(resendTimer);
  }, 1000);
}

function showRegistrationSuccess(email, mode) {
  lastRegisteredEmail = email;
  lastLinkMode = mode;
  linkFailureLead = "";
  titleEl.textContent = "Check your inbox";
  leadEl.textContent = HOME_SCREEN_APP ? "One step left to your account."
    : window.App?.composerInvite?.waitingAfterLogin() ? "Open the link in this browser to continue with your question."
    : "Open the link and you’re in.";
  registrationSuccessEmailEl.textContent = email;
  const mailbox = mailboxFor(email);
  registrationMailboxEl.hidden = !mailbox;
  if (mailbox) {
    registrationMailboxEl.href = mailbox.url;
    registrationMailboxEl.textContent = `Open ${mailbox.name}`;
  }
  registrationStatusEl.textContent = "";
  formEl.hidden = true;
  tabsEl.hidden = true;
  registrationSuccessEl.hidden = false;
  passEl.value = "";
  startResendCooldown(30);
  registrationSuccessEl.focus({ preventScroll: true });
}

registrationMailboxEl.addEventListener("click", () => {
  trackAppEvent("auth_register_open_inbox", { provider: registrationMailboxEl.textContent.replace(/^Open /, "") });
});

registrationResendBtn.addEventListener("click", async () => {
  if (!lastRegisteredEmail || registrationResendBtn.disabled) return;
  registrationResendBtn.disabled = true;
  registrationStatusEl.textContent = "Sending…";
  const revision = mailRevision;
  const result = await requestSignInLink(lastRegisteredEmail);
  if (revision !== mailRevision) return;
  registrationStatusEl.textContent = result.ok ? "Sent again. It can take a minute to arrive." : result.message;
  startResendCooldown(result.ok ? 60 : result.networkError ? 0 : 20);
  trackAppEvent("auth_register_resend", { status: result.ok ? "success" : "error" });
});

registrationChangeBtn.addEventListener("click", () => {
  setMode(lastLinkMode);
  emailEl.value = lastRegisteredEmail;
  emailEl.focus();
  emailEl.select();
});

if (!HOME_SCREEN_APP) {
  registrationLoginBtn.textContent = "Try another way to log in";
  registrationLoginBtn.hidden = false;
}
registrationLoginBtn.addEventListener("click", () => {
  setMode("login");
  if (lastRegisteredEmail) emailEl.value = lastRegisteredEmail;
  (emailEl.value ? passEl : emailEl).focus();
});

function handleForgotPassword() {
  clearAuthMessages();
  const email = (emailEl.value || "").trim();
  trackAppEvent("auth_password_reset_started");
  if (!EMAIL_PATTERN.test(email)) {
    showFieldError(loginErr, emailEl, "Enter your email address above, then tap “Forgot password?” again.");
    return;
  }
  const revision = mailRevision;
  const showSent = () => {
    if (revision !== mailRevision) return;
    rememberEmail(email);
    showingResetNotice = true;
    loginNoticeEl.textContent =
      `If an account exists for ${email}, a link to set a new password is on its way. Check your spam folder too.`;
    trackAppEvent("auth_password_reset_result", { status: "success" });
  };
  forgotBtn.disabled = true;
  sendPasswordResetEmail(auth, email, passwordSetupSettings())
    .catch(error => {
      if (revision !== mailRevision) return;
      // The way back into the app is a convenience; the e-mail is not.
      if (/continue-uri|unauthorized-domain/.test(error?.code || "")) return sendPasswordResetEmail(auth, email);
      throw error;
    })
    .then(showSent)
    .catch(error => {
      if (revision !== mailRevision) return;
      // "No such account" gets the same answer as a sent link.
      if (error?.code === "auth/user-not-found") {
        showSent();
        return;
      }
      loginErr.textContent = mapPasswordResetError(error);
      trackAppEvent("auth_password_reset_result", { status: "error" });
    })
    .finally(() => { if (revision === mailRevision) forgotBtn.disabled = false; });
}

forgotBtn.addEventListener("click", handleForgotPassword);

// --- Log in with e-mail ---------------------------------------------------

async function handleEmailLogin() {
  if (loginBtn.disabled) return;
  clearAuthMessages();
  const email = (emailEl.value || "").trim();
  const password = passEl.value;
  if (!email) {
    showFieldError(loginErr, emailEl, "Enter your email address.");
    return;
  }
  if (!EMAIL_PATTERN.test(email)) {
    showFieldError(loginErr, emailEl, "Check the email address. It looks incomplete.");
    return;
  }
  if (!password) {
    showFieldError(loginErr, passEl, "Please enter your password.");
    return;
  }
  const revision = formRevision;
  trackAppEvent("auth_email_login_started");
  setButtonPending(loginBtn, true, "Logging in…");
  try {
    const { user } = await signInWithEmailAndPassword(auth, email, password);
    forgetRememberedEmail();
    if (!user.emailVerified) {
      // Unbestaetigt heisst nicht "raus": das Modal geht zu, die App
      // ist da, und der Streifen (onIdTokenChanged) erklaert den einen
      // fehlenden Schritt inklusive Resend.
      try { localStorage.removeItem("id_token"); } catch (_) {}
      setButtonPending(loginBtn, false);
      closeAuthModal();
      trackAppEvent("auth_email_login_result", { status: "unverified" });
      return;
    }
    const token = await user.getIdToken();
    try { localStorage.setItem("id_token", token); } catch (_) {}
    trackAppEvent("auth_email_login_result", { status: "success" });
    trackAppEvent("login", { method: "email" });
    continueSignedIn();
  } catch (error) {
    if (revision !== formRevision) return;
    setButtonPending(loginBtn, false);
    if (emailEl.value.trim() !== email || passEl.value !== password) return;
    // Compared before it is shown: the German page translates the text a
    // moment later, so the text on screen would never match.
    const message = mapFirebaseLoginError(error);
    loginErr.textContent = message;
    if (message === WRONG_CREDENTIALS_MESSAGE) {
      passEl.setAttribute("aria-invalid", "true");
      passEl.setAttribute("aria-errormessage", loginErr.id);
    }
    trackAppEvent("auth_email_login_result", { status: "error" });
  }
}

// --- Continue with Google -------------------------------------------------

function syncInAppBrowserNotice(emphasize = false) {
  const name = inAppBrowserName();
  inAppNoticeEl.hidden = !name;
  if (!name) return false;
  inAppNameEl.textContent = name === "app" ? "this app" : `the ${name} app`;
  const android = /Android/i.test(navigator.userAgent || "");
  inAppOpenEl.hidden = !android;
  if (android) {
    const path = window.App.connectTarget?.() || window.App.connectDesktop?.pending?.()
      ? "/app?connect=desktop" + (window.App.lang === "de" ? "&lang=de" : "&lang=en")
      : window.location.pathname + window.location.search;
    inAppOpenEl.href = `intent://${window.location.host}${path}`
      + "#Intent;scheme=https;package=com.android.chrome;end";
  }
  inAppHintEl.textContent = android
    ? "Open consens.io in Chrome, or use your email below."
    : "Use the app’s ••• menu and choose “Open in browser”, or use your email below.";
  inAppNoticeEl.classList.toggle("is-emphasized", emphasize);
  return true;
}

inAppCopyEl.addEventListener("click", () => {
  const link = window.App.connectTarget?.() || window.App.connectDesktop?.pending?.()
    ? `${window.location.origin}/app${window.App.lang === "de" ? "?lang=de" : "?lang=en"}#connect`
    : `${window.location.origin}${window.location.pathname}`;
  const done = label => {
    inAppCopyEl.textContent = label;
    window.setTimeout(() => { inAppCopyEl.textContent = "Copy link"; }, 2400);
  };
  trackAppEvent("auth_in_app_copy_link");
  if (!navigator.clipboard?.writeText) {
    done(link);
    return;
  }
  navigator.clipboard.writeText(link).then(() => done("Link copied"), () => done(link));
});

function prepareRedirect() {
  const target = window.App.connectTarget?.();
  if (target) {
    const url = new URL(window.location.href);
    url.hash = "connect=" + Math.floor(target / 1000);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }
}

// A different auth domain can lose the session on the way back. Leave
// sending the mail to a deliberate click, even with a prefilled address.
function blockedPopup() {
  if (!authDialog()?.open || formEl.hidden) return;
  setMode(HOME_SCREEN_APP ? "register" : "link");
  leadEl.textContent = "Your browser blocked the pop-up. Log in by email here.";
  if (!isCoarsePointer()) emailEl.focus();
}

function startGoogleRedirect() {
  prepareRedirect();
  try { sessionStorage.setItem(REDIRECT_KEY, "1"); } catch (_) {}
  setGooglePending(true, "Opening Google…");
  signInWithRedirect(auth, googleProvider).catch(error => {
    try { sessionStorage.removeItem(REDIRECT_KEY); } catch (_) {}
    setGooglePending(false);
    googleErr.textContent = mapGoogleSignInError(error);
    trackAppEvent("auth_google_login_result", { status: "error", flow: "redirect", code: error?.code || "unknown" });
  });
}

// In the iPhone app Google's page opens in Safari's sheet (Google refuses
// the app's web view), and the app hands back Google's ID token. Firebase
// checks it as it would a pop-up's: the session stays the web SDK's.
function startAppGoogleSignIn() {
  trackAppEvent("auth_google_login_started", { flow: "app" });
  setGooglePending(true);
  window.App.native.signInWithGoogle()
    .then(idToken => signInWithCredential(auth, GoogleAuthProvider.credential(idToken)))
    .then(result => {
      trackAppEvent("auth_google_login_result", { status: "success", flow: "app" });
      trackGoogleSignIn(result);
      setGooglePending(true, "Signing you in…");
      continueSignedIn();
    })
    .catch(error => {
      const code = error?.code === "cancelled" ? "auth/user-cancelled" : error?.code;
      setGooglePending(false);
      googleErr.textContent = mapGoogleSignInError({ code });
      trackAppEvent("auth_google_login_result", { status: "error", flow: "app", code: code || "unknown" });
    });
}

function handleGoogleSignIn() {
  if (googleBtn.disabled) return;
  clearAuthMessages();
  if (window.App?.native?.can("sign-in.google")) {
    startAppGoogleSignIn();
    return;
  }
  const inApp = inAppBrowserName();
  if (inApp) {
    syncInAppBrowserNotice(true);
    trackAppEvent("auth_google_login_blocked", { browser: inApp });
    return;
  }
  if (prefersRedirect()) {
    trackAppEvent("auth_google_login_started", { flow: "redirect" });
    startGoogleRedirect();
    return;
  }
  trackAppEvent("auth_google_login_started", { flow: "popup" });
  setGooglePending(true);
  // signInWithPopup runs synchronously inside the click: one await before it
  // and Safari no longer counts the click and blocks the window.
  signInWithPopup(auth, googleProvider)
    .then(result => {
      trackAppEvent("auth_google_login_result", { status: "success", flow: "popup" });
      trackGoogleSignIn(result);
      setGooglePending(true, "Signing you in…");
      continueSignedIn();
    })
    .catch(error => {
      if (error?.code === "auth/popup-blocked" && authDomainIsFirstParty()) {
        trackAppEvent("auth_google_login_result", { status: "popup_blocked_redirect", flow: "popup" });
        startGoogleRedirect();
        return;
      }
      if (error?.code === "auth/popup-blocked") {
        setGooglePending(false);
        blockedPopup();
        return;
      }
      console.warn("Google sign-in failed:", error?.code || error);
      setGooglePending(false);
      googleErr.textContent = mapGoogleSignInError(error);
      trackAppEvent("auth_google_login_result", { status: "error", flow: "popup", code: error?.code || "unknown" });
    });
}

googleBtn.addEventListener("click", handleGoogleSignIn);

// --- Continue with Apple ----------------------------------------------------

function appleSignedIn(result, flow) {
  trackAppEvent("auth_apple_login_result", { status: "success", flow });
  trackAppleSignIn(result);
  setApplePending(true, "Signing you in…");
}

function appleFailed(error, flow) {
  const code = error?.code === "cancelled" ? "auth/user-cancelled" : error?.code;
  setApplePending(false);
  appleErr.textContent = mapAppleSignInError({ code });
  trackAppEvent("auth_apple_login_result", { status: "error", flow, code: code || "unknown" });
}

// In the iPhone app iOS shows its own sheet, and Firebase checks the token.
async function startAppAppleSignIn() {
  const { idToken, nonce, name } = await window.App.native.signInWithApple();
  const result = await signInWithCredential(auth, appleProvider.credential({ idToken, rawNonce: nonce }));
  // Apple says the name once, and only to the app: Firebase never hears it.
  if (name && result?.user && !result.user.displayName) {
    await updateProfile(result.user, { displayName: name }).catch(() => {});
  }
  return result;
}

function startAppleRedirect() {
  prepareRedirect();
  try { sessionStorage.setItem(REDIRECT_KEY, "apple"); } catch (_) {}
  setApplePending(true, "Opening Apple…");
  signInWithRedirect(auth, appleProvider).catch(error => {
    try { sessionStorage.removeItem(REDIRECT_KEY); } catch (_) {}
    appleFailed(error, "redirect");
  });
}

function handleAppleSignIn() {
  if (appleBtn.disabled) return;
  clearAuthMessages();
  const native = Boolean(window.App?.native);
  const flow = native ? "app" : prefersRedirect() ? "redirect" : "popup";
  trackAppEvent("auth_apple_login_started", { flow });
  if (flow === "redirect") { startAppleRedirect(); return; }
  setApplePending(true);
  // The pop-up opens inside the click, as Google's does.
  (native ? startAppAppleSignIn() : signInWithPopup(auth, appleProvider))
    .then(result => {
      appleSignedIn(result, flow);
      continueSignedIn();
    })
    .catch(error => {
      if (error?.code === "auth/popup-blocked" && authDomainIsFirstParty()) { startAppleRedirect(); return; }
      if (!native && error?.code === "auth/popup-blocked") {
        setApplePending(false);
        blockedPopup();
        return;
      }
      appleFailed(error, flow);
    });
}

appleBtn.addEventListener("click", handleAppleSignIn);

// --- Opening and closing ----------------------------------------------------

// The dialog is a native <dialog> opened through App.modalDialog
// (modal-dialog.js): the page behind is inert, Tab stays inside, Escape and
// the close button close it, focus goes back to whoever opened it, and it
// fades in and out like every other dialog (overlays.css). The backdrop
// closes it only for a deliberate click there, and never once something is
// typed (a dragged text selection ends its click on the backdrop).
function authDialog() {
  return document.getElementById("loginModal");
}

function authDialogHasTyping() {
  const modal = authDialog();
  return Boolean(modal && Array.from(modal.querySelectorAll("input"))
    .some(input => !["checkbox", "radio", "hidden"].includes(input.type) && input.value.trim()));
}

function bindAuthDialog(modal) {
  window.App.modalDialog?.bind(modal, {
    keepOpen: authDialogHasTyping,
    onClose: () => {
      leaveAuthForm();
      // Closed by hand, not by a sign-in: a guest's question stays in the
      // field and no longer goes out by itself. With the mail on its way the
      // sign-in goes on in the mailbox.
      if (!auth.currentUser && registrationSuccessEl.hidden) {
        window.App.composerInvite?.forgetPending?.();
        window.App.forgetConnectTarget?.();
        window.App.connectDesktop?.cancelPending?.();
      }
      authContextLead = "";
      linkFailureLead = "";
      pendingLinkCode = "";
      hidePassword();
    },
  });
}

function showAuthModal(mode, trigger) {
  const modal = authDialog();
  if (!modal) return;
  if (mode) setMode(mode);
  syncInAppBrowserNotice();
  // On a phone a focused field opens the keyboard, which covers the Google
  // button before the user has chosen a way in. Without the form (opened
  // from a sign-in mail) there is no field to start in.
  const initialFocus = (isCoarsePointer() || formEl.hidden
    ? document.getElementById("loginModalContent")
    : emailEl) || document.getElementById("closeLoginModal");
  bindAuthDialog(modal);
  if (modal.open) {
    initialFocus?.focus({ preventScroll: true });
    return;
  }
  if (window.App.modalDialog) {
    window.App.modalDialog.open(modal, { opener: trigger || null, focus: initialFocus });
  } else {
    modal.setAttribute("open", "");
    initialFocus?.focus({ preventScroll: true });
  }
}

function closeAuthModal() {
  const modal = authDialog();
  if (!modal?.open) return;
  if (window.App.modalDialog) window.App.modalDialog.close(modal);
  else {
    modal.removeAttribute("open");
    leaveAuthForm();
    authContextLead = "";
    linkFailureLead = "";
    hidePassword();
  }
}

// Klick auf den Login-Bereich: Öffne das Modal, wenn nicht angemeldet.
// Eingeloggt passiert hier bewusst NICHTS - das User-Icon öffnet sein eigenes
// Popup (stopPropagation), Logout läuft ausschließlich über den bestätigten
// Logout-Button im Popup.
document.getElementById("loginContainer").addEventListener("click", event => {
  if (!auth.currentUser) {
    showAuthModal("login", event.currentTarget);
    trackAppEvent("auth_modal_open");
  }
});

// Auth-Buttons oben rechts (nur ausgeloggt sichtbar): öffnen das Modal direkt
// im passenden Modus — "Sign up" landet ohne Umweg im Registrierungsformular.
function openAuthModal(mode, trigger, source, { lead = "" } = {}) {
  if (auth.currentUser) return;
  authContextLead = lead;
  if (lead) window.App.composerInvite?.signInOpened?.(source);
  showAuthModal(mode, trigger);
  trackAppEvent("auth_modal_open", source ? { mode, source } : { mode });
}

// Demo end, the locked attachment menu and a guest's Send
// (composer-invite.js) open the same dialog.
window.App.openAuthModal = openAuthModal;

document.getElementById("authTopLoginBtn")?.addEventListener("click", event => openAuthModal("login", event.currentTarget));
document.getElementById("authTopSignupBtn")?.addEventListener("click", event => openAuthModal("register", event.currentTarget));
// A guest's foot of the phone drawer (shell.css shows it there only).
document.getElementById("drawerLoginButton")?.addEventListener("click", event => openAuthModal("login", event.currentTarget));

document.getElementById("closeLoginModal").addEventListener("click", closeAuthModal);
// Standard: beim Öffnen im Login-Modus
setMode("login");
if (HOME_SCREEN_APP) {
  singleMailNoteEl.textContent = "No password needed yet. We’ll email you a link to set one.";
  registrationSetupTextEl.hidden = false;
  registrationLoginBtn.hidden = false;
}

// --- Coming back ---------------------------------------------------------

// Back from Google's or Apple's redirect: the dialog shows that sign-in is finishing,
// onIdTokenChanged takes over, and a failure lands next to its button.
(function resumeRedirect() {
  let pending = "";
  try {
    pending = sessionStorage.getItem(REDIRECT_KEY) || "";
    sessionStorage.removeItem(REDIRECT_KEY);
  } catch (_) {}
  if (!pending) return;
  showAuthModal("login");
  if (pending === "apple") {
    setApplePending(true, "Signing you in…");
    getRedirectResult(auth)
      .then(result => {
        if (!result?.user) { setApplePending(false); return; }
        appleSignedIn(result, "redirect");
        setApplePending(false);
        closeAuthModal();
      })
      .catch(error => appleFailed(error, "redirect"));
    return;
  }
  setGooglePending(true, "Signing you in…");
  getRedirectResult(auth)
    .then(result => {
      setGooglePending(false);
      if (!result?.user) return; // came back without choosing an account
      trackAppEvent("auth_google_login_result", { status: "success", flow: "redirect" });
      trackGoogleSignIn(result);
      closeAuthModal();
    })
    .catch(error => {
      setGooglePending(false);
      googleErr.textContent = mapGoogleSignInError(error);
      trackAppEvent("auth_google_login_result", { status: "error", flow: "redirect", code: error?.code || "unknown" });
    });
})();

// A private Watch page opens only with its owner's session cookie, which a
// mail app or another browser lacks. Its links and its "Log in to view"
// button come here as /app?next=/s/...; once signed in (or at once, when this
// browser is signed in already) the auth handler above goes back. Only
// same-origin page paths are accepted, never a full URL or "//host".
const SIGNED_IN_RETURN = (() => {
  const next = new URL(window.location.href).searchParams.get("next") || "";
  return /^\/s\/[A-Za-z0-9_-]{1,240}$/.test(next) ? next : "";
})();
(function askToSignInForPrivatePage() {
  if (!SIGNED_IN_RETURN) return;
  let handled = false;
  onAuthStateChanged(auth, user => {
    if (handled) return;
    handled = true;
    if (user) return;
    showAuthModal("login");
    loginNoticeEl.textContent = "Log in to open your private watch page.";
  });
})();

// A Watch's mail or Telegram message links its chat as /app?chat=<bookmark>
// (notification_delivery._agent_chat_url): once signed
// in, the chat opens; signed out, the login comes first.
(function openChatFromLink() {
  // A login on this page reloads it to a bare /app (continueSignedIn), a
  // Google login on a phone leaves through a redirect and comes back to one:
  // the chat waits in this tab for ten minutes.
  const KEY = "consensio:open-chat";
  const valid = value => /^[A-Za-z0-9_]{1,100}$/.test(value || "");
  const url = new URL(window.location.href);
  const fromLink = url.searchParams.get("chat") || "";
  if (url.searchParams.has("chat")) {
    url.searchParams.delete("chat");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }
  let bookmarkId = "";
  if (valid(fromLink)) {
    bookmarkId = fromLink;
    try { sessionStorage.setItem(KEY, JSON.stringify({ id: fromLink, at: Date.now() })); } catch (_) { /* private mode */ }
  } else {
    try {
      const kept = JSON.parse(sessionStorage.getItem(KEY) || "null");
      if (kept && valid(kept.id) && Date.now() - Number(kept.at) < 10 * 60 * 1000) bookmarkId = kept.id;
      else sessionStorage.removeItem(KEY);
    } catch (_) { /* nothing kept */ }
  }
  if (!bookmarkId) return;
  let handled = false;
  let signedInHere = false;
  onAuthStateChanged(auth, user => {
    if (handled) return;
    if (!user) {
      if (!fromLink) return;
      signedInHere = true;
      showAuthModal("login");
      loginNoticeEl.textContent = "Log in to open this chat.";
      return;
    }
    handled = true;
    // Signed in on this page: Firebase reports it before continueSignedIn()
    // reloads, and the fresh page opens the chat from KEY.
    if (!signedInHere) {
      try { sessionStorage.removeItem(KEY); } catch (_) { /* private mode */ }
    }
    // The sign-in took its time: what was opened or sent meanwhile stays.
    const registry = window.App.runRegistry;
    if (registry.awaited() || registry.visible() || registry.getSelectedConversationIdentity()) return;
    window.openBookmark?.(bookmarkId);
  });
})();

// Back from the password-setup e-mail (continueUrl /app?setup=1, see
// app/services/registration.py): open the login with the address filled in.
(function resumePasswordSetup() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("setup")) return;
  url.searchParams.delete("setup");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  let handled = false;
  onAuthStateChanged(auth, user => {
    if (handled) return;
    handled = true;
    if (user) return;
    showAuthModal("login");
    const email = rememberedEmail();
    if (email && !emailEl.value) emailEl.value = email;
    loginNoticeEl.textContent = "Your password is set. Log in to start.";
    if (email && !isCoarsePointer()) passEl.focus({ preventScroll: true });
    trackAppEvent("auth_setup_return");
  });
})();

// Back from a sign-in mail (/app#signin=<code>; app-bootstrap.js has taken
// the code out of the address). The page first asks whose link it is, which
// spends nothing. In the browser that asked for the link (the same address
// is remembered) it logs in at once; anywhere else the dialog names the
// account and logs in only after "Log in". A page that loads the link and
// clicks nothing, such as a mail scanner, leaves it usable. A refused link
// says so in one sentence, with the button for a new one.
const LINK_FAILURE_LEADS = {
  invalid: "This link has expired or was already used.",
  error: "Logging in didn’t work this time.",
};
let pendingLinkCode = "";

// One height movement for every change of the dialog's face.
function changeAuthView(change) {
  const smooth = window.App?.watchUi?.smoothHeight;
  const box = formEl.closest(".auth-modal");
  if (smooth && box && authDialog()?.open) smooth(box, change);
  else change();
}

function showLinkLanding() {
  formEl.hidden = true;
  tabsEl.hidden = true;
  registrationSuccessEl.hidden = true;
  linkConfirmEl.hidden = false;
  authContextLead = "";
  linkFailureLead = "";
  titleEl.textContent = "Your email link";
  leadEl.textContent = "";
  setButtonPending(linkConfirmBtn, true, "One moment…");
}

function showLinkFailure(reason) {
  pendingLinkCode = "";
  changeAuthView(() => {
    linkFailureLead = LINK_FAILURE_LEADS[reason] || LINK_FAILURE_LEADS.error;
    setMode("link");
    setIdleLabel(sendLinkBtn, "Email me a new link");
    const requested = rememberedEmail();
    if (requested && !emailEl.value) emailEl.value = requested;
  });
  if (!isCoarsePointer()) (emailEl.value ? sendLinkBtn : emailEl).focus({ preventScroll: true });
}

async function postLinkCode(path, code) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ code }),
  });
  return { response, data: await response.json().catch(() => ({})) };
}

async function checkSignInLink(code) {
  showLinkLanding();
  showAuthModal(null);
  let reason = "error";
  try {
    const { response, data } = await postLinkCode("/auth/email-link/account", code);
    if (response.ok && typeof data.email === "string") {
      if (data.email.toLowerCase() === rememberedEmail().trim().toLowerCase()) {
        redeemSignInLink(code);
        return;
      }
      pendingLinkCode = code;
      changeAuthView(() => {
        leadEl.textContent = `Log in as ${data.email}?`;
        setButtonPending(linkConfirmBtn, false);
      });
      if (!isCoarsePointer()) linkConfirmBtn.focus({ preventScroll: true });
      trackAppEvent("auth_link_result", { status: "confirm" });
      return;
    }
    if (response.status === 400) reason = "invalid";
  } catch (error) {
    console.warn("Sign-in link check failed:", error?.code || error);
  }
  trackAppEvent("auth_link_result", { status: reason });
  showLinkFailure(reason);
}

async function redeemSignInLink(code) {
  pendingLinkCode = "";
  setButtonPending(linkConfirmBtn, true, "Signing you in…");
  let reason = "error";
  try {
    const { response, data } = await postLinkCode("/auth/email-link", code);
    if (response.ok && typeof data.token === "string") {
      // A guest's waiting question goes out on the reloaded page
      // (continueSignedIn), not in this one while the sign-in lands.
      window.App.reloadingAfterSignIn = true;
      await signInWithCustomToken(auth, data.token);
      forgetRememberedEmail();
      trackAppEvent("auth_link_result", { status: "success", first: data.first === true });
      // A first sign-in was counted as "signup" when the link was asked for.
      if (data.first !== true) trackAppEvent("login", { method: "email_link" });
      continueSignedIn();
      return;
    }
    if (response.status === 400) reason = "invalid";
  } catch (error) {
    console.warn("Sign-in link failed:", error?.code || error);
  }
  window.App.reloadingAfterSignIn = false;
  trackAppEvent("auth_link_result", { status: reason });
  showLinkFailure(reason);
}

linkConfirmBtn.addEventListener("click", () => {
  if (!pendingLinkCode || linkConfirmBtn.disabled) return;
  // Not asked for here, for this address: a question a guest left waiting
  // in this browser stays in the field, but does not go out by itself into
  // this account.
  window.App.composerInvite?.forgetPending?.();
  redeemSignInLink(pendingLinkCode);
});

(function signInFromLink() {
  const code = window.App.takeSignInCode?.() || "";
  if (!code) return;
  let handled = false;
  onAuthStateChanged(auth, user => {
    if (handled) return;
    handled = true;
    // A confirmed session is never switched by a link; an unconfirmed one
    // may go on through its link.
    if (user?.emailVerified) {
      window.App.ignoredSignInLink = true;
      window.App.forgetConnectTarget?.();
      window.App.toast?.({ message: "You’re already logged in." });
      trackAppEvent("auth_link_result", { status: "already_signed_in" });
      return;
    }
    checkSignInLink(code);
  });
})();

// --- Account löschen (DSGVO Art. 17) ---
// Apple wants its access ended with the account, and only the person can hand
// over what that takes: a last confirmation in Apple's window. Closing it stops
// the deletion; anything else that goes wrong there does not.
async function appleProof() {
  if (!auth.currentUser.providerData?.some(({ providerId }) => providerId === "apple.com") || !APPLE_SIGN_IN_OFFERED) return null;
  try {
    if (window.App?.native) return { code: (await window.App.native.signInWithApple()).code };
    const result = await reauthenticateWithPopup(auth.currentUser, appleProvider);
    return { access_token: OAuthProvider.credentialFromResult(result)?.accessToken };
  } catch (error) {
    if (["cancelled", "auth/popup-closed-by-user", "auth/cancelled-popup-request", "auth/user-cancelled"].includes(error?.code)) return false;
    return null;
  }
}

// The app asks once, in its own dialog (App.confirm), and says how it went
// in the notice line (App.toast). After a deletion the line is read before
// the page leaves for the start page.
const ACCOUNT_DELETED_READ_MS = 2400;
document.getElementById("deleteAccountBtn")?.addEventListener("click", async event => {
  const button = event.currentTarget;
  if (!auth.currentUser) {
    window.App.toast({ message: "Log in first.", tone: "error" });
    return;
  }
  const confirmed = await window.App.confirm({
    title: "Delete your account permanently?",
    body: "This removes your account, your chats and all data stored about you. This can’t be undone.",
    confirmLabel: "Delete account",
    danger: true,
  });
  if (!confirmed || !auth.currentUser) return;
  button.disabled = true;
  const apple = await appleProof();
  button.disabled = false;
  if (apple === false) {
    window.App.toast({ message: "Nothing was deleted. Confirm with Apple to delete your account." });
    return;
  }
  if (!auth.currentUser) return;

  const failed = error => {
    trackAppEvent("auth_account_deletion_result", { status: "error" });
    window.App.toast({ message: window.App.userError(error, { fallback: "Your account couldn’t be deleted. Try again or write to contact@consens.io." }), tone: "error" });
  };
  const leave = () => window.setTimeout(() => { window.location.href = "/?landing=1"; }, ACCOUNT_DELETED_READ_MS);
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Deleting…";
  trackAppEvent("auth_account_deletion_started");
  try {
    const token = await auth.currentUser.getIdToken(true);
    const res = await fetch("/delete_account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: token, ...(apple ? { apple } : {}) })
    });
    const data = await window.App.readJson(res).catch(() => ({}));
    if (res.status === 202 && data.cleanup_pending === true) {
      trackAppEvent("auth_account_deletion_result", { status: "cleanup_pending" });
      try { localStorage.removeItem("id_token"); } catch {}
      window.App.userSettings.stop();
      window.App.toast({ message: data.message || "Your account is blocked. Remaining data cleanup is queued and will be retried automatically.", duration: Infinity });
      endedSession.leave();
      await signOut(auth).catch(() => {});
      leave();
    } else if (res.ok && data.status === "deleted" && data.cleanup_pending !== true) {
      trackAppEvent("auth_account_deletion_result", { status: "success" });
      try { localStorage.removeItem("id_token"); } catch {}
      window.App.userSettings.stop();
      window.App.toast({ message: "Your account and data have been deleted.", tone: "success", duration: Infinity });
      // Der Auth-Account existiert nicht mehr; lokale Session beenden und zur Startseite
      endedSession.leave();
      signOut(auth).catch(() => {});
      leave();
    } else {
      failed(window.App.httpError(res, data));
    }
  } catch (err) {
    console.error("Account deletion failed:", err);
    failed(err);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = label;
    }
  }
});

// The sidebar shows the whole name; the row's CSS ellipsis cuts it where the
// space ends.
function bookmarkLabelText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function bookmarkDisplayQuestion(bookmark) {
  return String(bookmark?.query || "").trim();
}

// Der Sidebar-Name ist der gespeicherte Titel (zuerst die ERSTE Frage der
// Unterhaltung, dann ein erzeugter oder umbenannter Name) und bleibt bei
// Follow-ups stehen; `query` ist die zuletzt gestellte Frage und wandert mit
// jedem Follow-up weiter. Aeltere Bookmarks ohne gespeicherten Titel fallen
// auf die Frage zurueck.
function bookmarkDisplayTitle(bookmark) {
  return String(bookmark?.title || "").trim() || bookmarkDisplayQuestion(bookmark);
}

function bookmarkIdForQuestion(question) {
  const bytes = new TextEncoder().encode(String(question || ""));
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/[^a-zA-Z0-9]/g, "_").slice(0, 50);
}

window.App = window.App || {};
window.App.bookmarkSession = {
  activeId: null,

  restore(bookmarkId) {
    const value = String(bookmarkId || "").trim();
    this.activeId = /^[A-Za-z0-9_]{1,100}$/.test(value) ? value : null;
    return this.activeId;
  },

  currentId() {
    return this.activeId;
  },

  reset() {
    this.activeId = null;
  }
};

// Familien eines Bookmarks: dieselbe Quelle wie die App (window.App.modelPrefs,
// gespeist aus cfg.PROVIDERS). Bookmarks aelterer Laeufe kennen nur die
// Familien, die es damals gab -- fehlende Schluessel sind einfach leer.
function bookmarkModelKeys() {
  return (window.App?.modelPrefs || []).map(pref => pref.key);
}

function bookmarkModelAnswerCount(bookmark) {
  const responses = bookmark?.responses && typeof bookmark.responses === "object" ? bookmark.responses : {};
  return bookmarkModelKeys().filter(name => String(responses[name] || "").trim()).length;
}

// Ein Direktvergleich (Compare) legt Modellantworten ab und nie einen
// Consensus — daran, nicht an der heute gewaehlten Betriebsart (run-mode.js),
// ist er beim Laden zu erkennen. Ein abgebrochener Consensus-Lauf faellt in
// dieselbe Kategorie: seine Antworten sind alles, was es zu zeigen gibt.
function isDirectComparisonBookmark(bookmark) {
  const consensus = String(bookmark?.responses?.consensus || "").trim();
  return !consensus && bookmarkModelAnswerCount(bookmark) > 0;
}

// The day a saved answer is cited with. A bookmark carries only `timestamp`
// (its save, in whatever form the server sends it: chat-list.js toTime);
// without one, today.
function bookmarkCitationDate(bookmark) {
  const named = bookmark?.created_at || bookmark?.createdAt || bookmark?.created_at_iso;
  if (named) return named;
  const saved = window.App?.chatList?.toTime?.(bookmark?.timestamp);
  return new Date(Number.isFinite(saved) ? saved : Date.now()).toISOString();
}

function bookmarkMeta(bookmark) {
  const responses = bookmark?.responses && typeof bookmark.responses === "object" ? bookmark.responses : {};
  // Older bookmarks may still carry a "source_verification" snapshot of the
  // removed contradiction source check; it is no model answer and stays unread.
  const modelCount = Object.entries(responses).filter(([key, value]) =>
    !["consensus", "differences", "differences_data", "source_verification"].includes(key) && String(value || "").trim()
  ).length;
  return {
    id: bookmark?.id || "",
    query: bookmarkDisplayQuestion(bookmark),
    title: bookmarkDisplayTitle(bookmark),
    // Generated, or given by the person (Rename): either one stays.
    title_source: ["generated", "user"].includes(bookmark?.title_source) ? bookmark.title_source : "",
    mode: bookmark?.mode || "",
    model_label: bookmark?.model_label || "",
    timestamp: bookmark?.timestamp || null,
    // Pin in the row menu (chat-list.js puts the chat on top). A save that
    // does not say leaves the pin as it was (upsertBookmarkMeta).
    pinned: typeof bookmark?.pinned === "boolean" ? bookmark.pinned : undefined,
    pinned_at: bookmark?.pinned === true ? bookmark.pinned_at || null : null,
    // The project the chat sits in (chat-projects.js). A save that does not
    // say leaves it as it was (upsertBookmarkMeta).
    // For a chat on the user's computer only that module knows it.
    project_id: window.App?.connect?.chat?.(bookmark?.id) ? window.App.chatProjects?.placeOf(bookmark.id) ?? null
      : typeof bookmark?.project_id === "string" ? bookmark.project_id
      : bookmark?.project_id === null ? null : undefined,
    has_consensus: bookmark?.responses && typeof bookmark.responses === "object"
      ? Boolean(String(responses.consensus || "").trim())
      : bookmark?.has_consensus === true,
    model_count: Number(bookmark?.model_count ?? modelCount) || 0,
    source_count: Number(bookmark?.source_count ?? bookmark?.sources?.length) || 0,
    attachment_count: Number(bookmark?.attachment_count ?? bookmark?.attachments?.length) || 0,
    // An answer nobody has read yet, and when the last one was (inbox.js).
    ...(bookmark?.news ? { news: bookmark.news, news_turn: bookmark.news_turn || "", gist: bookmark.gist || "", ...(bookmark.news_spent === true ? { news_spent: true } : {}) } : {}),
    ...(bookmark?.snooze_version ? { snooze_until: bookmark.snooze_until, snooze_version: bookmark.snooze_version } : {}),
    ...(bookmark?.seen_at ? { seen_at: bookmark.seen_at } : {}),
    // What its answers left to decide (open-questions.js).
    ...(bookmark?.questions?.length ? { questions: bookmark.questions } : {}),
    // The project chat, which hands out tasks (chat-projects.js leadOf), and one of those.
    ...(bookmark?.coordinates === true ? { coordinates: true, orders: bookmark.orders || [], order: bookmark.order || "" } : {}),
    ...(bookmark?.task ? { task: bookmark.task } : {}),
    // When a chat on the user's computer began (chat-projects.js mainOf).
    ...(bookmark?.began ? { began: bookmark.began } : {}),
    // And what it is about in a few words, for the project it begins.
    ...(bookmark?.topic ? { topic: bookmark.topic } : {}),
  };
}

function upsertBookmarkMeta(bookmark, {
  page = null,
  prepend = true,
  runId = null,
  writeType = "model",
  requestUid = sessionUid(),
  nameIt = true
} = {}) {
  const meta = bookmarkMeta(bookmark);
  if (!meta.id) return;
  if (!bookmarkWriteAllowed(requestUid, meta.id)) return;
  // Keep the local row disabled while the surrounding run (and its queued
  // persistence writes) is still in flight.
  if (runId && window.App.runRegistry?.get?.(runId)) {
    window.App.runRegistry.update(runId, context => {
      context.bookmark.latestMeta = meta;
      context.bookmark.id = meta.id;
      context.bookmark.title = bookmarkDisplayTitle(meta) || context.bookmark.title;
      if (writeType === "consensus") context.persistence.consensusWrite = true;
    }, { render: false, eventType: "persistence" });
  }
  if (!window.bookmarksData) window.bookmarksData = [];
  const existingIndex = page ? (page.positions.get(meta.id) ?? -1)
    : window.bookmarksData.findIndex(item => item.id === meta.id);
  // A saved write changed the chat: its remembered view is out of date.
  if (nameIt) bookmarkViewCache.delete(meta.id);
  if (existingIndex >= 0) {
    const existing = window.bookmarksData[existingIndex];
    if (existing.snooze_version > (meta.snooze_version || 0)) {
      Object.assign(meta, { snooze_until: existing.snooze_until, snooze_version: existing.snooze_version });
    }
    if (meta.pinned === undefined) Object.assign(meta, { pinned: existing.pinned, pinned_at: existing.pinned_at });
    if (meta.project_id === undefined) meta.project_id = existing.project_id ?? null;
    if (!meta.began && existing.began) meta.began = existing.began;
    window.bookmarksData[existingIndex] = meta;
    updateBookmarkDOM(meta);
  } else {
    // One that begins here has been written to once. Its computer says it exactly with the next list.
    if (runId && !meta.began && meta.timestamp && window.App?.connect?.chat?.(meta.id)) meta.began = meta.timestamp;
    if (prepend) window.bookmarksData.unshift(meta);
    else {
      page?.positions.set(meta.id, window.bookmarksData.length);
      window.bookmarksData.push(meta);
    }
    addBookmarkToDOM(meta, { prepend, page });
  }
  if (runId) window.App.bookmarkUi?.finalizeRun?.(window.App.runRegistry?.get?.(runId));
  // A save confirmed by the server names its conversation once; the list
  // load never does (older chats keep their question as the name).
  // A plan's chat lives on the user's computer: consens neither names it nor
  // learns from it.
  const ours = !window.App?.connect?.chat?.(meta.id);
  if (nameIt && ours && !KEPT_TITLE_SOURCES.has(meta.title_source)) requestBookmarkTitle(meta.id, requestUid);
  // A saved chat may change what the next new chat suggests.
  if (nameIt && ours) window.App.composerStarters?.refresh?.();
}

// Asks the server for a short topic title (chat_titles.py) and swaps it in
// when it arrives. One request per bookmark and session; a failure leaves
// the question as the name.
const bookmarkTitleRequests = new Set();
async function requestBookmarkTitle(bookmarkId, requestUid) {
  const user = auth.currentUser;
  const key = `${requestUid}:${bookmarkId}`;
  if (!bookmarkId || !user || user.uid !== requestUid || bookmarkTitleRequests.has(key)) return;
  bookmarkTitleRequests.add(key);
  const generation = authState.generation;
  try {
    const idToken = await user.getIdToken(false);
    if (!isCurrentAuthenticatedUser(requestUid, generation)) return;
    const response = await fetch("/bookmarks/" + encodeURIComponent(bookmarkId) + "/title", {
      method: "POST",
      headers: { "Authorization": "Bearer " + idToken }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !isCurrentAuthenticatedUser(requestUid, generation)) return;
    if (data.bookmark?.title_source === "generated") applyBookmarkTitle(data.bookmark);
  } catch (error) {
    console.warn("Bookmark title unavailable:", error);
  }
}

// A name that outlives later saves: generated, or given by the person
// (Rename in the row menu).
const KEPT_TITLE_SOURCES = new Set(["generated", "user"]);

function applyBookmarkTitle(named, source = "generated") {
  if (!bookmarkWriteAllowed(auth.currentUser?.uid || null, named.id)) return;
  const title = bookmarkDisplayTitle(named);
  const entry = (window.bookmarksData || []).find(item => item.id === named.id);
  if (entry) Object.assign(entry, { title, title_source: source });
  // Every run of the chat, a running follow-up too, and the open chat's
  // basis: a follow-up sent next takes its name from there and would show
  // the old one in the sidebar while it ran.
  window.App.runRegistry?.retitle?.(named.id, title, { source });
  window.App.chatProjects?.titled?.(named.id, title, source, named.topic);
  // The name settles in place of the question instead of switching.
  for (const label of document.querySelectorAll(`.bookmark[data-id="${named.id}"] > p`)) {
    if (label.textContent === bookmarkLabelText(title)) continue;
    label.textContent = bookmarkLabelText(title);
    if (source === "generated" && label.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      label.animate([{ opacity: 0 }, { opacity: 1 }], { duration: window.App?.motion?.ms?.("state") ?? 200, easing: window.App?.motion?.ease?.("out") ?? "ease-out" });
    }
  }
  document.querySelectorAll(`.bookmark[data-id="${named.id}"] .bookmark-menu-button`)
    .forEach(control => labelBookmarkMenu(control, bookmarkLabelText(title)));
  window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "");
}

let lastBookmarkSaveNotice = { key: "", shownAt: 0 };
const bookmarkWriteChains = new Map();
const deletedBookmarkKeys = new Set();
const deletingBookmarks = new Map();

function bookmarkMutationKey(uid, bookmarkId) {
  return `${String(uid || "")}:${String(bookmarkId || "")}`;
}

function bookmarkWriteAllowed(uid, bookmarkId) {
  return !deletedBookmarkKeys.has(bookmarkMutationKey(uid, bookmarkId));
}

function snapshotBookmarkValue(value) {
  if (value === undefined) return undefined;
  try { return structuredClone(value); } catch (_) {}
  try { return JSON.parse(JSON.stringify(value)); } catch (_) { return null; }
}

function enqueueBookmarkWrite(
  requestUid,
  requestGeneration,
  bookmarkId,
  operation,
  runId = null,
  { allowStaleAuth = false } = {}
) {
  if (runId && window.App.runRegistry?.get?.(runId)) {
    window.App.runRegistry.update(runId, context => {
      context.persistence.pendingWrites += 1;
      context.bookmark.writes += 1;
    }, { render: false, eventType: "persistence" });
  }
  // Generation fences decide whether an operation may start or update UI, but
  // the server resource is owned by uid+bookmarkId across login generations.
  // A rapid logout/re-login of the same account must still drain an older
  // in-flight fetch before a new write/delete to that document begins.
  const queueKey = `${requestUid}:${bookmarkId}`;
  const previous = bookmarkWriteChains.get(queueKey) || Promise.resolve();
  const current = previous
    // A failed model snapshot must not prevent the authoritative consensus
    // snapshot behind it from repairing/completing the same bookmark.
    .catch(() => undefined)
    .then(() => {
      if (!allowStaleAuth && !isCurrentAuthenticatedUser(requestUid, requestGeneration)) return;
      return operation();
    });
  bookmarkWriteChains.set(queueKey, current);
  return current.finally(() => {
    if (bookmarkWriteChains.get(queueKey) === current) {
      bookmarkWriteChains.delete(queueKey);
    }
    if (runId && window.App.runRegistry?.get?.(runId)) {
      window.App.runRegistry.update(runId, context => {
        context.persistence.pendingWrites = Math.max(0, context.persistence.pendingWrites - 1);
        context.bookmark.writes = Math.max(0, context.bookmark.writes - 1);
      }, { render: false, eventType: "persistence" });
      window.App.bookmarkUi?.finalizeRun?.(window.App.runRegistry.get(runId));
    }
  });
}

function showBookmarkSaveError(status, detail, scope = "") {
  const normalizedDetail = String(detail || "").trim();
  let message = "This chat couldn’t be saved.";
  if (normalizedDetail === "Bookmark limit reached.") {
    message = "Your saved chats are full. Delete an old chat to save new ones.";
  } else if (normalizedDetail === "Bookmark storage limit reached.") {
    message = "Your chat storage is full. Delete old chats to save new ones.";
  } else if (normalizedDetail === "Bookmark is too large.") {
    message = "This answer is too large to keep in your chats.";
  } else if (status === 429) {
    message = "Chats can’t be saved right now. Wait a minute and try again.";
  }

  // Ein Lauf speichert mehrere Modellantworten parallel. Derselbe Fehler
  // darf deshalb genau einmal sichtbar werden, nicht als Popup-Kaskade.
  const key = `${scope}:${status}:${message}`;
  const now = Date.now();
  if (lastBookmarkSaveNotice.key === key && now - lastBookmarkSaveNotice.shownAt < 600_000) {
    return;
  }
  lastBookmarkSaveNotice = { key, shownAt: now };
  window.App?.showPopup?.(message);
}

async function saveBookmark(question, response, modelName, mode, previousQuestion = "", runOptions = null) {
  const modelLabel = String(runOptions?.modelLabel || "").trim() || null;
  const boundRunId = String(runOptions?.runId || "").trim() || null;
  const requestUser = runOptions?.auth?.user || auth.currentUser;
  if (!requestUser) return;
  const requestUid = runOptions?.auth?.uid || requestUser.uid;
  const requestGeneration = runOptions?.auth?.generation ?? authState.generation;
  const bookmarkId = runOptions?.bookmarkId
    || window.App.bookmarkSession?.currentId?.()
    || bookmarkIdForQuestion(question);
  const waitForDeleteOutcome = !bookmarkWriteAllowed(requestUid, bookmarkId);
  // Snapshot before entering the queue. A later bookmark/view switch cannot
  // change the payload of this run while it waits behind an earlier write.
  const sources = Array.isArray(runOptions?.sources)
    ? runOptions.sources.map(source => ({ ...source }))
    : (window.currentEvidenceSources || []).map(source => ({ ...source }));
  const attachmentsMeta = Array.isArray(runOptions?.attachments)
    ? runOptions.attachments.map(item => ({ ...item }))
    : (window.lastQuestionAttachmentsMeta || []).map(item => ({ ...item }));
  return enqueueBookmarkWrite(requestUid, requestGeneration, bookmarkId, async () => {
    if (waitForDeleteOutcome && !bookmarkWriteAllowed(requestUid, bookmarkId)) return;
    const id_token = await requestUser.getIdToken(false);
    if (!id_token || !isCurrentAuthenticatedUser(requestUid, requestGeneration)) return;

    try {
      const res = await fetch("/bookmark", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_token,
          question,
          response,
          modelName,
          modelLabel,
          mode,
          bookmarkId: bookmarkId || null,
          previousQuestion,
          sources: sources,
          attachments: attachmentsMeta
        })
      });
      if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return;
      const data = await res.json();
      if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return;

      if (!res.ok) {
        // The server's sentence (`error`) names the limit.
        const errorDetail = window.App?.errorFields?.(data)?.error || data.detail || "";
        console.error("Error saving bookmark:", errorDetail);
        if (boundRunId) {
          window.App.runRegistry?.notePersistence?.(boundRunId, {
            status: "error",
            error: { type: "model", status: res.status, detail: errorDetail || "Chat save failed" }
          });
        }
        if (!boundRunId || window.App.runRegistry?.isVisible?.(boundRunId)) {
          showBookmarkSaveError(res.status, errorDetail, `${bookmarkId}:${question}`);
        }
        return;
      }

      if (data.bookmark) {
          if (!boundRunId) window.App.bookmarkSession?.restore?.(data.bookmark.id);
          upsertBookmarkMeta(data.bookmark, {
            runId: boundRunId,
            writeType: "model",
            requestUid
          });
          if (openedBookmarkId === data.bookmark.id) {
            bookmarkDetailCache.clear();
            bookmarkDetailCache.set(data.bookmark.id, data.bookmark);
          }
      }

    } catch (error) {
      console.error("Error in saveBookmark:", error);
      if (boundRunId) {
        window.App.runRegistry?.notePersistence?.(boundRunId, {
          status: "error",
          error: { type: "model", detail: error?.message || "Chat save failed" }
        });
      }
    }
  }, boundRunId);
}

window.saveBookmark = saveBookmark;

window.acceptPersistedConsensusBookmark = function (bookmarkMeta, conversation = null) {
  const runId = String(conversation?.runId || "").trim() || null;
  const requestUid = conversation?.auth?.uid || auth.currentUser?.uid || null;
  if (!bookmarkMeta?.id || !requestUid) return false;
  upsertBookmarkMeta(bookmarkMeta, {
    runId,
    writeType: "consensus",
    requestUid
  });
  if (!runId) window.App.bookmarkSession?.restore?.(bookmarkMeta.id);
  return true;
};

let bookmarkShareResultVersion = 0;
window.currentBookmarkShareResultPromise = null;
window.currentBookmarkShareResultContext = null;
// Why the last preparation of the chat on screen failed, in the server's
// words where it gave any: Share and Watch say it instead of a dead button.
window.currentBookmarkShareResultError = "";
const BOOKMARK_SHARE_RESULT_FAILED = "This chat couldn’t be prepared. Try again.";

window.clearPreparedBookmarkShareResult = function () {
  bookmarkShareResultVersion += 1;
  window.currentBookmarkShareResultPromise = null;
  window.currentBookmarkShareResultContext = null;
  window.currentBookmarkShareResultError = "";
  window.App.state.set("lastShareResultId", null, "share");
};

// The prepared ID of the chat on screen expired on the server (Share
// answered 404): the next resolve prepares it again. False when nothing on
// screen could be prepared again (share-dialog.js).
window.forgetPreparedShareResult = function () {
  if (!window.currentBookmarkShareResultContext) return false;
  bookmarkShareResultVersion += 1;
  window.currentBookmarkShareResultPromise = null;
  window.currentBookmarkShareResultError = "";
  window.App.state.set("lastShareResultId", null, "share");
  return true;
};

// `bookmark` is the chat as shown, `stored` the bookmark document as loaded.
function prepareBookmarkShareResult(bookmark, stored = bookmark) {
  window.clearPreparedBookmarkShareResult();
  const bookmarkId = bookmark?.id;
  const consensusText = bookmark?.responses?.consensus;
  if (!auth.currentUser || !bookmarkId || window.App?.connect?.chat?.(bookmarkId) || !String(consensusText || "").trim()) {
    return null;
  }
  // An Agent chat shares the answer on screen by its turn (share-dialog.js):
  // a finished turn never changes, so no version needs binding.
  if (bookmark.mode === "Agent" || bookmark.execution_mode === "agent") {
    window.currentBookmarkShareResultContext = {
      bookmarkId,
      chatId: String(bookmark.chat_id || ""),
      turnId: String(bookmark.turn_id || "")
    };
    return window.currentBookmarkShareResultContext;
  }
  // Bind the exact snapshot on screen. The same bookmark document can advance
  // to a newer follow-up while this saved view remains visible; the server must
  // reject preparing that newer revision for an older view. The server hashes
  // the document as it stores it (_bookmark_share_version), never the
  // transcript turn the view shows: that turn's texts come NFKC-folded and its
  // differences without a Resolve result. The turn on screen stays bound, so a
  // view of another turn than the one the document names is refused.
  const bound = { ...stored, turn_id: bookmark.turn_id };
  window.currentBookmarkShareResultContext = {
    bookmarkId,
    stored: bound,
    versionParts: bookmarkShareVersionParts(bound)
  };
  return window.currentBookmarkShareResultContext;
}

function stableBookmarkJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableBookmarkJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => (
      `${JSON.stringify(key)}:${stableBookmarkJson(value[key])}`
    )).join(",")}}`;
  }
  const json = JSON.stringify(value);
  return json === undefined ? "null" : json;
}

function bookmarkShareVersionParts(bookmark) {
  const responses = bookmark?.responses && typeof bookmark.responses === "object"
    ? bookmark.responses : {};
  return [
    String(bookmark?.query || ""),
    String(responses.consensus || ""),
    String(bookmark?.chat_id || ""),
    String(bookmark?.turn_id || ""),
    String(bookmark?.share_result_id || ""),
    stableBookmarkJson(responses.differences_data ?? null)
  ];
}

async function bookmarkShareVersion(parts) {
  if (!globalThis.crypto?.subtle || typeof TextEncoder !== "function") return "";
  const bytes = new TextEncoder().encode(JSON.stringify(Array.isArray(parts) ? parts : []));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function requestBookmarkShareResult() {
  const context = window.currentBookmarkShareResultContext;
  if (!context || !auth.currentUser) return null;
  const version = bookmarkShareResultVersion;
  const requestUser = auth.currentUser;
  const requestUid = requestUser.uid;
  const requestGeneration = authState.generation;
  const bookmarkId = context.bookmarkId;
  const agentTurn = Boolean(context.turnId);
  const expectedVersion = agentTurn ? "" : await bookmarkShareVersion(context.versionParts);
  if (version !== bookmarkShareResultVersion) return null;
  // Why it failed, in the server's words: the Share dialog says it.
  context.error = null;
  window.currentBookmarkShareResultError = "";
  const promise = enqueueBookmarkWrite(requestUid, requestGeneration, bookmarkId, async () => {
    try {
      if (version !== bookmarkShareResultVersion
          || !bookmarkWriteAllowed(requestUid, bookmarkId)) return null;
      const idToken = await requestUser.getIdToken(false);
      if (!idToken || !isCurrentAuthenticatedUser(requestUid, requestGeneration)) return null;
      const response = agentTurn
        ? await fetch(`/agent/chats/${encodeURIComponent(context.chatId)}/turns/${encodeURIComponent(context.turnId)}/share-result`, {
          method: "POST",
          headers: { Authorization: `Bearer ${idToken}` }
        })
        : await fetch("/bookmark/consensus/share-result", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id_token: idToken, bookmarkId, expectedVersion })
        });
      const data = await window.App.readJson(response).catch(() => ({}));
      if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return null;
      if (!response.ok) throw window.App.httpError(response, data, "This chat couldn’t be prepared for sharing. Try again.");
      const resultId = String(data.result_id || "") || null;
      // An Agent answer is no Consensus result: lastShareResultId (the
      // Share dialog's default) stays a Consensus one; the promise keeps the ID.
      if (version === bookmarkShareResultVersion && !agentTurn) {
        window.App.state.set("lastShareResultId", resultId, "share");
      }
      // The server noted the result on the chat: shared again after a
      // detour, it is sent with the version it has now. So is the chat on
      // screen once this result expires and it is prepared again.
      if (resultId && !agentTurn) {
        patchCachedBookmark(bookmarkId, { share_result_id: resultId });
        context.versionParts = bookmarkShareVersionParts({ ...context.stored, share_result_id: resultId });
      }
      return version === bookmarkShareResultVersion ? resultId : null;
    } catch (error) {
      if (version === bookmarkShareResultVersion) {
        context.error = error;
        console.error("Error preparing bookmarked consensus for share/watch:", error);
        window.currentBookmarkShareResultError = window.App.userError(error, { fallback: BOOKMARK_SHARE_RESULT_FAILED });
      }
      return null;
    }
  });
  window.currentBookmarkShareResultPromise = promise;
  const resultId = await promise;
  if (!resultId && version === bookmarkShareResultVersion) {
    window.currentBookmarkShareResultPromise = null;
    window.currentBookmarkShareResultError ||= BOOKMARK_SHARE_RESULT_FAILED;
  }
  return resultId;
}

window.resolveCurrentShareResultId = async function () {
  if (window.lastShareResultId) return window.lastShareResultId;
  if (window.currentBookmarkShareResultPromise) {
    return await window.currentBookmarkShareResultPromise;
  }
  return await requestBookmarkShareResult();
};

function bookmarkModelPresentation() {
  return (window.App?.modelPrefs || []).map(pref => ({
    provider: pref.key,
    textId: pref.textId,
    citationLabel: pref.citationLabel || pref.key
  }));
}

function applyBookmarkModelPresentation(bookmark) {
  const responses = bookmark?.responses && typeof bookmark.responses === "object"
    ? bookmark.responses
    : {};
  const storedLabels = bookmark?.model_labels && typeof bookmark.model_labels === "object"
    ? bookmark.model_labels
    : {};
  const citationModels = [];

  bookmarkModelPresentation().forEach(({ provider, textId, citationLabel }) => {
    if (!String(responses[provider] || "").trim()) return;

    // model_labels is the immutable run provenance saved with the consensus.
    // Only change the response heading: selects/localStorage remain the source
    // of truth for the next run and must never be rewritten while browsing history.
    const storedLabel = typeof storedLabels[provider] === "string"
      ? storedLabels[provider].trim()
      : "";
    const visibleLabel = storedLabel || "Model not recorded";
    const labelEl = document.getElementById(textId);
    if (labelEl) {
      labelEl.textContent = visibleLabel;
      labelEl.title = storedLabel
        ? `Model used for this saved answer: ${storedLabel}`
        : "The exact model wasn’t recorded for this older chat.";
    }
    citationModels.push(storedLabel ? `${citationLabel}: ${storedLabel}` : citationLabel);
  });

  return citationModels;
}

function normalizeConversationTurn(turn) {
  if (!turn || !turn.question) return null;
  const agent = turn.execution_mode === "agent";
  // An Agent answer that stands while its reviewers still work: the server
  // sends it in its place when another turn is the one followed as running
  // (routers/bookmarks.py _transcript_turn).
  const reviewing = agent && turn.status === "pending" && turn.agent_answer_fixed === true && turn.consensus;
  if (!(agent && turn.status === "failed")
      && !(turn.status === "completed" && turn.consensus) && !reviewing) return null;
  return { ...turn, consensus: turn.consensus || "", turn_id: turn.id || turn.turn_id || "" };
}

function bookmarkFallbackTurn(bookmark) {
  const question = bookmarkDisplayQuestion(bookmark);
  const responses = bookmark?.responses && typeof bookmark.responses === "object"
    ? bookmark.responses
    : {};
  const consensus = String(responses.consensus || "").trim();
  if (!question || !consensus) return null;

  const storedLabels = bookmark?.model_labels && typeof bookmark.model_labels === "object"
    ? bookmark.model_labels
    : {};
  const sources = Array.isArray(bookmark?.sources) ? bookmark.sources : [];
  const modelAnswers = {};
  bookmarkModelPresentation().forEach(({ provider }) => {
    const answer = String(responses[provider] || "").trim();
    if (!answer) return;
    modelAnswers[provider] = {
      provider,
      model_label: String(storedLabels[provider] || provider),
      answer,
      sources
    };
  });
  return {
    turn_id: String(bookmark?.turn_id || ""),
    status: "completed",
    question,
    attachments: Array.isArray(bookmark?.attachments) ? bookmark.attachments : [],
    mode: String(bookmark?.mode || ""),
    consensus_model: String(bookmark?.consensus_model || ""),
    consensus,
    differences: String(responses.differences || ""),
    differences_data: responses.differences_data || null,
    sources,
    model_answers: modelAnswers
  };
}

function materializeConversationBookmark(bookmark, conversationTurns) {
  // One without a place stays behind those the list has before it: an old one, or
  // one stopped here a moment ago (agent-chat.js stoppedHere), which comes last.
  let place = 0;
  const turns = (Array.isArray(conversationTurns) ? conversationTurns : [])
    .map(normalizeConversationTurn)
    .filter(Boolean)
    .map(turn => { const own = Number(turn.position ?? place); place = Math.max(place, own); return [own, turn]; })
    .sort(([left], [right]) => left - right)
    .map(([, turn]) => turn);
  if (!turns.length) {
    return {
      bookmark,
      historyTurns: [],
      currentTurn: bookmarkFallbackTurn(bookmark)
    };
  }

  const currentTurn = turns[turns.length - 1];
  // The document's structured differences belong to the turn it names and
  // can carry a Resolve result that turn lacks; its share takes them the
  // same way (bookmarks.py).
  const storedDifferences = bookmark?.responses?.differences_data;
  const ownDifferences = currentTurn.turn_id && currentTurn.turn_id === String(bookmark?.turn_id || "")
    && storedDifferences && typeof storedDifferences === "object" && !Array.isArray(storedDifferences)
    ? storedDifferences : null;
  const responses = {
    consensus: currentTurn.consensus || "",
    differences: currentTurn.differences || "",
    differences_data: ownDifferences || currentTurn.differences_data || null,
  };
  const modelLabels = {};
  Object.entries(currentTurn.model_answers || {}).forEach(([provider, item]) => {
    responses[provider] = typeof item === "string" ? item : String(item?.answer || "");
    const label = typeof item === "object" ? String(item?.model_label || "").trim() : "";
    if (label) modelLabels[provider] = label;
  });
  return {
    bookmark: {
      ...bookmark,
      query: currentTurn.question,
      mode: currentTurn.mode || bookmark.mode || "",
      // Die Anhaenge des Turns schlagen die des Dokuments: das Dokument kennt
      // nur die zuletzt gespeicherte Frage, der Turn kennt seine eigene. Ohne
      // diese Reihenfolge zeigte ein Chat, dessen letzte Frage ohne Datei
      // auskam, die Datei der vorigen Frage — oder gar keine. Aeltere Chats
      // haben nichts am Turn stehen; fuer sie bleibt das Dokument die
      // einzige Quelle, und es beschreibt genau diese Frage.
      attachments: (Array.isArray(currentTurn.attachments) && currentTurn.attachments.length)
        ? currentTurn.attachments
        : (Array.isArray(bookmark.attachments) ? bookmark.attachments : []),
      responses,
      sources: Array.isArray(currentTurn.sources) ? currentTurn.sources : [],
      consensus_model: currentTurn.consensus_model || bookmark.consensus_model || "",
      model_labels: modelLabels,
      chat_id: bookmark.chat_id,
      turn_id: currentTurn.turn_id,
      previous_question: turns.length > 1 ? turns[turns.length - 2].question : "",
      previous_turn: turns.length > 1 ? turns[turns.length - 2] : null
    },
    historyTurns: turns.slice(0, -1),
    currentTurn
  };
}

// One page of a chat's transcript, by bookmark ID alone. ``cursor`` is the one
// the page before named.
async function loadConversationPage(bookmarkId, { cursor = "", limit, request: { user, uid, generation } }) {
  const idToken = await user.getIdToken(false);
  const sameAccount = () => {
    if (!isCurrentAuthenticatedUser(uid, generation)) throw new Error("The account changed while this chat was loading.");
  };
  sameAccount();
  const path = "/bookmarks/" + encodeURIComponent(bookmarkId)
    + "/conversation?order=newest&limit=" + limit
    + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  // A chat of the user's own plan is asked for at their computer (connect.js).
  const ask = signal => {
    const request = [path, { signal, headers: { "Authorization": "Bearer " + idToken } }];
    return window.App?.connect?.fetch?.(...request) ?? fetch(...request);
  };
  // A proxy's page in front of a restarting server is no JSON: its status
  // still decides whether the chat is asked again.
  const { response, data } = await inTime(
    signal => window.App?.earlyRequests?.take(path, uid, () => ask(signal)) ?? ask(signal),
    async response => ({ response, data: await window.App.readJson(response) }));
  sameAccount();
  if (!response.ok) {
    const error = new Error(data.detail || (window.App?.connect?.chat?.(bookmarkId) && data.error) || "This chat couldn’t be loaded.");
    error.retryable = response.status === 429 || response.status >= 500;
    error.gone = response.status === 403 || response.status === 404;
    error.code = data.code || "";
    throw error;
  }
  const next = data.has_more ? String(data.next_cursor || "") : "";
  if (!Array.isArray(data.turns) || (data.has_more && !next)) throw new Error("This chat’s conversation was incomplete.");
  return { data, next };
}
const conversationRequest = () => ({ user: auth.currentUser, uid: auth.currentUser.uid, generation: authState.generation });

// What a chat opens with, and what is fetched at once further up.
const FIRST_TURNS = 20;
const MORE_TURNS = 50;
// Enough above the newest answer for the page to stand on, also where most of
// the first page's turns are not shown (a comparison never finished).
const ENOUGH_TURNS = 4;

// The newest part of a chat's transcript: it loads beside the bookmark detail
// instead of after it. The caller checks `chatId` against the detail's chat. A
// bookmark without a chat answers with no chat and no turns. Where earlier
// turns are left, the oldest one says so (chat-pages.js).
// ``reached(turns)``: false while a turn is missing that has to be there from
// the start, the one the chat was left at or a search has found.
async function loadBookmarkConversationOnce(bookmarkId, reached = () => true) {
  if (!auth.currentUser) return { chatId: "", turns: [], running: null };
  const request = conversationRequest();
  let chatId = null;
  let turns = [];
  const seenTurnIds = new Set();
  const seenCursors = new Set();
  // An Agent turn still running (another tab, another device): agent-chat.js
  // follows it (followRunning). The newest page names it.
  let running = null;
  // The user's mail, calendar or files are in it: this browser keeps no copy.
  let google = false;
  // Messages their computer cannot read any more.
  let damaged = 0;
  let cursor = "";
  // A program from before this order sends the chat from its start, and all of
  // it is read as it always was.
  let fromTheEnd = null;
  do {
    const { data, next } = await loadConversationPage(bookmarkId, { cursor, limit: cursor ? MORE_TURNS : FIRST_TURNS, request });
    const pageChat = String(data.chat_id || "");
    if (chatId !== null && pageChat !== chatId) {
      throw new Error("This chat didn’t match its saved conversation.");
    }
    chatId = pageChat;
    fromTheEnd ??= data.order === "newest";
    if (SERVER_ID.test(chatId)) window.App.agentMcp?.remember(chatId, data.mcp_servers);
    if (data.running && typeof data.running === "object" && !(fromTheEnd && cursor)) running = data.running;
    if (data.google_data === true) google = true;
    damaged += Number(data.damaged) || 0;
    const page = (Array.isArray(data.turns) ? data.turns : []).filter(turn => {
      const turnId = String(turn?.id || turn?.turn_id || "");
      if (turnId && seenTurnIds.has(turnId)) return false;
      if (turnId) seenTurnIds.add(turnId);
      return true;
    });
    turns = fromTheEnd ? [...page, ...turns] : [...turns, ...page];
    if (next && seenCursors.has(next)) {
      throw new Error("This chat’s conversation repeated a page.");
    }
    if (next) seenCursors.add(next);
    cursor = next;
  } while (cursor && !(fromTheEnd && turns.filter(normalizeConversationTurn).length >= ENOUGH_TURNS && reached(turns)));
  if (cursor) {
    // Only turns that are shown can carry the mark.
    turns = turns.filter(normalizeConversationTurn);
    turns[0] = { ...turns[0], earlier: { chat: bookmarkId, chatId, cursor } };
  }
  return { chatId: chatId || "", turns, running, google, damaged };
}
// The turns before a chat's oldest one here (chat-pages.js), as its view has them.
async function loadEarlierPage(bookmarkId, cursor) {
  const { data, next } = await loadConversationPage(bookmarkId, { cursor, limit: MORE_TURNS, request: conversationRequest() });
  return { chatId: data.chat_id, turns: data.turns.map(normalizeConversationTurn).filter(Boolean), cursor: next };
}
async function loadBookmarkConversation(bookmarkId) {
  try {
    return await loadBookmarkConversationOnce(bookmarkId, turns => !turnMissing(bookmarkId, turns));
  } catch (error) {
    // A disconnected computer needs time to reconnect. Only an opening
    // without a local copy waits for it (openChosenBookmark).
    if (!error?.retryable || error.code === "device_offline") throw error;
    return await loadBookmarkConversationOnce(bookmarkId, turns => !turnMissing(bookmarkId, turns));
  }
}

// Chat and turn IDs the server issues (chat_store.py): 32 hex characters.
const SERVER_ID = /^[0-9a-f]{32}$/;
const isChatId = id => SERVER_ID.test(String(id || "")) || Boolean(window.App?.connect?.chat?.(id));

// A saved Agent turn is already rendered by agent-chat.js when the registry
// selects it. Clear the previous comparison without parsing a second copy
// of the answer and all reviewer transcripts into hidden panels.
function renderSavedResponses(bookmark, displayQuestion, continuationTurn) {
  const agent = bookmark.mode === "Agent" && window.App.agentChat?.isSelected?.();
  const renderContent = (container, text) => {
    if (!container) return;
    if (agent || !text) {
      if (container.hasChildNodes()) container.replaceChildren();
    } else if (window.injectMarkdown) {
      window.injectMarkdown(container, text);
    } else if (typeof renderMarkdownSafe === "function") {
      container.innerHTML = renderMarkdownSafe(text);
    } else {
      container.textContent = text;
    }
  };

  for (const pref of window.App.modelPrefs || []) {
    const box = document.getElementById(pref.responseId);
    renderContent(box?.querySelector(".collapsible-content"), bookmark.responses[pref.key]);
  }
  window.resetConsensusInsights?.();
  const response = document.getElementById("consensusResponse");
  window.resetCredibilityFrame?.(response?.querySelector(".consensus-differences"));
  const body = window.App.consensusBodyEl(response);
  const differences = response?.querySelector(".consensus-differences p");
  const text = bookmark.responses.consensus || "";
  if (agent) {
    body?.replaceChildren();
    differences?.replaceChildren();
    window.hideConsensusOutput?.();
    window.App.consensusFooter?.clear?.();
    window.updateAgentModeUI?.();
    return;
  }

  // Claim marks need the answer in place. Only older answers with [S1]
  // tags carry source references, never a bare number in Consensus prose.
  body.dataset.sourceReferences = /\[S\d/i.test(text) ? "legacy" : "none";
  renderContent(body, text);
  const data = bookmark.responses.differences_data;
  const included = bookmarkModelKeys().filter(name => (bookmark.responses[name] || "").trim()).length;
  if (!data || typeof data !== "object" || !window.renderConsensusInsights?.(data, included, { sources: [] })) {
    // Older chats can have only the free-text analysis.
    window.App.differencesPanel?.expandForFallback?.();
    const detail = bookmark.responses.differences || "";
    window.applyCredibilityFrame?.(differences, detail);
    renderContent(differences, window.colorizeCredibility?.(detail) ?? detail);
  }
  if (text.trim()) {
    window.revealConsensusOutput?.();
    window.updateAgentModeUI?.();
    window.App.consensusFooter?.render?.();
    window.App.followup?.showExchange?.(displayQuestion, text, continuationTurn);
  } else {
    window.hideConsensusOutput?.();
  }
}

function loadSingleBookmarkUI(sourceBookmark, conversationTurns = [], options = {}) {
    const materialized = materializeConversationBookmark(sourceBookmark, conversationTurns);
    const bookmark = materialized.bookmark;
    let bookmarkCitationModels = [];
    const displayQuestion = bookmarkDisplayQuestion(bookmark);
    // Ein Bookmark bringt seine eigene Ansicht mit: ein Direktvergleich laedt
    // als Direktvergleich zurueck (Composer oben, die Antworten darunter),
    // ein gefuehrter Lauf als Thread. Die gewaehlte Betriebsart (run-mode.js)
    // sagt nur, was der NAECHSTE Lauf tun wird.
    const directComparison = isDirectComparisonBookmark(bookmark);
    // Ein geladenes Bookmark zeigt sofort Antworten und startet daher nie im
    // zentrierten Leerzustand.
    if (directComparison) {
        window.enterDirectComparisonView?.();
    } else {
        window.exitHeroMode?.();
    }
    window.App?.followup?.reset?.();
    window.App?.bookmarkSession?.restore?.(sourceBookmark?.id);
    // What this page has of its earlier turns stays with them.
    if (materialized.historyTurns.length) {
      window.App?.chatPages?.learn(sourceBookmark?.id || "", [...materialized.historyTurns, materialized.currentTurn]);
    }
    // One step, never emptied first: turns already on the page stay
    // (thread-history.js renderStoredTurns).
    window.App?.followup?.renderStoredTurns?.(materialized.historyTurns.length
        ? materialized.historyTurns
        : (bookmark?.previous_turn ? [bookmark.previous_turn] : []), { chatId: bookmark?.chat_id || "" });
    // The chat's entry has the answer already while its reviewers still work,
    // and the transcript names the same message as running: who follows it
    // must know it for that one (agent-chat.js cameBefore).
    const running = options.running;
    const continuationTurn = running?.id && running.id === materialized.currentTurn?.turn_id
      ? { ...materialized.currentTurn, client_request_id: running.client_request_id } : materialized.currentTurn;
    // A chat the server owns (server IDs for chat and turn): an Agent chat
    // continues from it (agent-chat.js reads basis.chatId).
    const authoritativeChatRestored = Boolean(continuationTurn
      && isChatId(bookmark.chat_id)
      && SERVER_ID.test(String(continuationTurn.turn_id || "")));
    window.App?.runRegistry?.showSavedView?.(
      { type: "bookmark", bookmarkId: sourceBookmark?.id || "" },
      {
        bookmarkId: sourceBookmark?.id || "",
        chatId: authoritativeChatRestored ? bookmark.chat_id : "",
        turnId: authoritativeChatRestored ? continuationTurn?.turn_id : "",
        question: displayQuestion,
        consensus: String(bookmark?.responses?.consensus || ""),
        executionMode: bookmark.mode === "Agent" ? "agent" : "consensus",
        currentTurn: continuationTurn || null,
        historyTurns: materialized.historyTurns || [],
        continuationUnavailable: !continuationTurn,
        title: bookmarkDisplayTitle(bookmark),
        bookmarkMeta: bookmarkMeta(sourceBookmark)
      },
      { unasked: options.unasked === true }
    );
    window.App?.setAppTitle?.(displayQuestion);
    // Its newest turn still runs, started in another tab or on another
    // device: this tab follows it and shows its pause card (agent-chat.js).
    if (options.running && isChatId(bookmark.chat_id)) {
      window.App?.agentChat?.followRunning?.({ chatId: bookmark.chat_id, bookmarkId: sourceBookmark?.id || "", turn: options.running });
    }
    // Never let Share/Watch target a run that was displayed previously.
    // A consensus bookmark gets a reusable server-side snapshot on Share/Watch.
    prepareBookmarkShareResult(bookmark, sourceBookmark);

    // --- Quellen wiederherstellen ---
    // 1. In den App-State, damit injectMarkdown (markdown-stream.js) darauf zugreifen kann
    window.App.state.set("currentEvidenceSources", bookmark.sources || [], "evidence");

    // 2. Die Quellen-Liste (unten im UI) visuell rendern (falls die Funktion existiert)
    if (window.renderEvidenceSources) {
        window.renderEvidenceSources(bookmark.sources || []);
    }

    if (bookmark && bookmark.responses) {
        renderSavedResponses(bookmark, displayQuestion, continuationTurn);

        // Der Reasoning-Schalter beschreibt den NAECHSTEN Lauf und bleibt beim
        // Laden eines Bookmarks unangetastet -- auch fuer alte Bookmarks mit
        // mode "Deep Think" (Deep Think gibt es nicht mehr).

        // Historische Modellnamen erst nach allen Mode-Synchronisierungen
        // anwenden, weil updateReasoningUI sonst wieder die aktuelle Picker-
        // Auswahl in die Antworttitel schreiben würde.
        bookmarkCitationModels = applyBookmarkModelPresentation(bookmark);
        
        // Die Frage steht über der Antwort; das Eingabefeld unten hält den
        // Entwurf dieses Chats (composer-drafts.js). Das gilt auch für den Direktvergleich: er
        // führt keinen Thread, aber die Frage gehört trotzdem auf den Schirm.
        if (bookmark.query) {
            window.App?.setThreadQuestion?.(displayQuestion);
            window.App.state.set("lastQuestion", displayQuestion, "run");
        }

        // Anhänge des Bookmarks als Vorschau-Chips anzeigen (nur Metadaten,
        // die Dateien selbst sind nicht gespeichert und werden nicht mitgesendet)
        if (typeof window.showBookmarkAttachments === "function") {
            window.showBookmarkAttachments(bookmark.attachments || []);
        }
    }
    // WebKit can paint the first answer before ResizeObserver folds its
    // question. Measure at the final width, before chatScroll places it.
    if (document.documentElement.classList.contains("native-chat") && !document.body.classList.contains("is-watch-view")) {
      window.App.syncQuestionFold?.(document.getElementById("threadAsk"), document.getElementById("threadAskText"));
    }
    if (directComparison) window.App?.answerReader?.showDirectBookmark?.(bookmark);
    // === Citation-Meta immer nach dem Rendern setzen ===
    try {
        let includedModels = bookmarkCitationModels;

        if (!includedModels.length && typeof window.getIncludedModelNamesForCitation === "function") {
            // liest aus dem DOM (nur Boxen mit Inhalt & nicht "excluded")
            includedModels = window.getIncludedModelNamesForCitation();
        }

        window.App.state.set("consensusCitationMeta", {
            question: displayQuestion,
            includedModels: includedModels,
            consensusModel: bookmark.consensus_model || "",
            url: window.location.href.split("#")[0],
            dateISO: bookmarkCitationDate(bookmark)
        }, "consensus");
    } catch (err) {
        console.warn("Could not rebuild consensusCitationMeta from bookmark:", err);
        window.App.state.set("consensusCitationMeta", null, "consensus");
    }
    if (options.conversationLoadFailed) {
        // Only an Agent chat continues; a saved Consensus chat is read-only,
        // so its message promises no follow-up context.
        const message = chatsWithoutMessages.has(sourceBookmark?.id)
          ? "The messages of this chat are gone. You can read what is left, or delete the chat."
          : bookmark.mode !== "Agent"
          ? "Some earlier messages of this chat could not be displayed."
          : authoritativeChatRestored
          ? "Some earlier messages could not be displayed. Follow-ups still use the saved chat context."
          : "The full saved conversation could not be loaded. Only the visible answer is available as follow-up context.";
        window.App?.showPopup?.(message);
    }
}

function renderBookmarksLoadMore(retry = false) {
  document.getElementById("bookmarksLoadMore")?.remove();
  if (!bookmarksNextCursor) return;
  const container = document.getElementById("bookmarksContainer");
  if (!container) return;
  const button = document.createElement("button");
  button.type = "button";
  button.id = "bookmarksLoadMore";
  button.className = "bookmarks-load-more";
  if (retry) button.dataset.retry = "";
  button.textContent = retry ? "Try again" : "Load more";
  button.addEventListener("click", () => loadBookmarks({ append: true }));
  container.appendChild(button);
}

function restoreRegistryRunRows() {
  const currentUid = auth.currentUser?.uid || null;
  (window.App.runRegistry?.list?.() || []).forEach(context => {
    if (!currentUid || context.auth?.uid !== currentUid) return;
    if (context.bookmark?.deleted || context.bookmark?.deleting) return;
    if (context.bookmark?.uiReady && context.bookmark?.latestMeta) {
      replacePendingBookmarkWithReady(context.bookmark.latestMeta, context.runId);
    } else {
      window.App.runView?.ensureRunRow?.(context);
    }
  });
}

function renderBookmarksLoadError(container) {
  if (!container) return;
  // The rows from last time (drawKeptBookmarks) still say more than none.
  if (!keptBookmarks) container.replaceChildren(...[...container.children].filter(node => window.App?.connect?.chat?.(node.dataset.id)));
  restoreRegistryRunRows();
  const state = document.createElement("div");
  state.className = "bookmarks-load-error";
  const message = document.createElement("p");
  message.textContent = "Your chats couldn’t be loaded.";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "bookmarks-load-more";
  retry.textContent = "Try again";
  retry.addEventListener("click", async () => {
    if (await loadBookmarks()) firstBookmarksHere(sessionUid());
  });
  state.append(message, retry);
  container.appendChild(state);
}

// The list as this browser saw it last (kept-chats.js) stands there before
// Firebase or the server has said a word. The first page confirms it row by
// row (confirmKeptBookmarks): what stays does not move.
function drawKeptBookmarks() {
  const container = document.getElementById("bookmarksContainer");
  const skeleton = container?.querySelector(".bookmarks-skeleton");
  const kept = !bookmarksLoaded && skeleton && authState.expecting ? window.App.keptChats?.list() : null;
  if (!kept) return;
  window.App.chatProjects?.adopt?.(kept.projects, { kept: true, placed: kept.placed });
  // Projects alone are kept, too, once every chat is settled: no row creates the list then.
  window.bookmarksData ||= [];
  appendBookmarkPage(kept.chats);
  const ids = new Set(kept.chats.map(chat => chat.id));
  keptBookmarks = new Set(window.bookmarksData.filter(meta => ids.has(meta.id)));
  skeleton.remove();
  window.App.chatList?.sync?.();
  syncActiveBookmark();
}
// `items`: the first page. A kept row the server did not name again is gone,
// unless it stands in the project whose page is open and whose chats are still on their way.
function confirmKeptBookmarks(items) {
  const unconfirmed = keptBookmarks;
  keptBookmarks = null;
  const projects = window.App.chatProjects;
  const stays = meta => !unconfirmed.has(meta)
    || Boolean(meta.project_id && projects?.onPage(meta.project_id) && projects.known(meta.project_id) && !projects.hasChats(meta.project_id));
  const gone = new Set(window.bookmarksData.filter(meta => !stays(meta)).map(meta => meta.id));
  const place = new Map(items.map((item, index) => [item.id, index]));
  window.bookmarksData = window.bookmarksData.filter(meta => !gone.has(meta.id))
    .sort((a, b) => (place.get(a.id) ?? items.length) - (place.get(b.id) ?? items.length));
  document.querySelectorAll("#bookmarksContainer .bookmark:not(.run-entry, .is-pending)").forEach(row => {
    if (gone.has(row.dataset.id)) row.remove();
    // Its place by the time the server names, as in a list that just loaded.
    else if (!window.App?.connect?.chat?.(row.dataset.id)) delete row.dataset.listTime;
  });
}
// Kept for the next start as it stands when the page is left, and once it has
// loaded: a phone may end the page without a word.
function saveKeptBookmarks() {
  if (!bookmarksLoaded || !auth.currentUser || authState.uid !== auth.currentUser.uid) return;
  window.App.keptChats?.saveList((window.bookmarksData || []).filter(meta => !undoableBookmarkDeletes.has(meta.id)
    && bookmarkWriteAllowed(auth.currentUser.uid, meta.id)));
}
window.addEventListener("pagehide", saveKeptBookmarks);
document.addEventListener("visibilitychange", () => { if (document.hidden) saveKeptBookmarks(); });

// Rows a page must add to the list the reader sees before it counts as
// loaded; past BOOKMARK_EXTRA_PAGES more pages, "Load more" takes over.
const BOOKMARK_MIN_NEW_ROWS = 8;
const BOOKMARK_EXTRA_PAGES = 2;
function shownBookmarkRows(container) {
  return [...(container?.children || [])].filter(node => node.classList.contains("bookmark")
    && !node.classList.contains("is-folded") && !node.classList.contains("is-undo-pending")
    && node.style.display !== "none").length;
}

// One synchronous page, one index. Runs can settle or be removed between
// requests, so neither the array positions nor the row set outlive the page.
function appendBookmarkPage(items) {
  if (!items.length) return;
  const page = {
    positions: new Map((window.bookmarksData || []).map((meta, index) => [meta.id, index])),
    rows: new Set(Array.from(document.querySelectorAll("#bookmarksContainer .bookmark"), row => row.dataset.id)),
  };
  for (const item of items) upsertBookmarkMeta(item, { prepend: false, nameIt: false, page });
}

async function requestBookmarkPage(idToken, cursor = null) {
  // 35 statt 30: auf einem grossen Monitor stand der "Load more"-Button
  // sonst dauerhaft unter einer Liste, die ohnehin komplett sichtbar war.
  const path = "/bookmarks?limit=35" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  const ask = signal => fetch(path, { signal, headers: { "Authorization": "Bearer " + idToken } });
  return inTime(signal => window.App.earlyRequests?.take(path, authState.uid, () => ask(signal)) ?? ask(signal),
    async response => ({ response, data: await response.json() }));
}

// firstPage: the first page as already asked for (loadFirstBookmarks).
async function loadBookmarks({ append = false, loadAll = false, firstPage = null } = {}) {
  if (!auth.currentUser || bookmarksLoading) return false;
  const requestUser = auth.currentUser;
  const requestUid = requestUser.uid;
  const requestGeneration = authState.generation;
  const requestId = ++bookmarksLoadRequestId;
  // A search can start before even the first cursor is known. It joins
  // this load and asks it to continue to the end of the list.
  let finish;
  const loading = {
    all: loadAll || Boolean(document.getElementById("chatSearch")?.value.trim()),
    changed: new Set(bookmarksInChange.keys()),
    done: new Promise(resolve => { finish = resolve; }),
  };
  bookmarksLoading = loading;
  const container = document.getElementById("bookmarksContainer");
  const moreButton = append && document.getElementById("bookmarksLoadMore");
  if (moreButton) {
    moreButton.disabled = true;
    moreButton.textContent = "Loading chats…";
  }
  let loadedPages = 0;
  // The list as the pages that came draw it: "Load more" goes on from the
  // last of them.
  const settle = (retry = false) => {
    renderBookmarksLoadMore(retry);
    syncActiveBookmark();
    window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "");
    // The example questions predicted from the newest chats (composer-starters.js).
    if (!append) window.App.composerStarters?.refresh?.();
  };
  try {
    const idToken = await requestUser.getIdToken(false);
    if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return false;
    let cursor = append ? bookmarksNextCursor : null;
    if (!append) {
      // The chats on the user's computers load beside this list and stay.
      // So do the ones kept from last time, until the first page is there.
      if (!keptBookmarks) window.bookmarksData = (window.bookmarksData || []).filter(item => window.App?.connect?.chat?.(item?.id));
      bookmarksNextCursor = null;
      bookmarksThrough = null;
      // Keep the first-paint placeholder until the metadata actually arrives.
      const skeleton = container?.querySelector(".bookmarks-skeleton");
      const kept = [...(container?.children || [])].filter(node => window.App?.connect?.chat?.(node.dataset.id));
      if (container && !keptBookmarks) container.replaceChildren(...(skeleton ? [skeleton] : []), ...kept);
      container?.querySelector(".bookmarks-load-error")?.remove();
      restoreRegistryRunRows();
    }
    const cursors = new Set();
    let extraPages = 0, more = false;
    do {
      if (cursor) cursors.add(cursor);
      const before = loading.all || keptBookmarks ? 0 : shownBookmarkRows(container);
      const { response, data } = await (firstPage || requestBookmarkPage(idToken, cursor));
      firstPage = null;
      if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return false;
      if (!response.ok) throw new Error(data.detail || `Your chats couldn’t be loaded (${response.status}).`);
      if (!Array.isArray(data.bookmarks) || cursors.has(data.next_cursor)) throw new Error("Incomplete chat list");
      if (Array.isArray(data.projects)) window.App.chatProjects?.adopt?.(data.projects, { placed: data.plan_chats });
      const skeleton = container?.querySelector(".bookmarks-skeleton");
      const shown = append ? null : new Set([...(container?.children || [])].filter(node => node.getClientRects().length));
      // The pinned chats come with the first page whatever their age; one
      // that comes again with its own page keeps its one row.
      // So do those the inbox shows (inbox.js).
      // A pin, rename or restore can finish while this older page is on its way.
      const current = item => !loading.changed.has(item.id);
      const page = [...(data.pinned || []), ...(data.inbox || []), ...data.bookmarks].filter(current);
      window.App.inbox?.keep(data.settled?.filter(current));
      appendBookmarkPage(page);
      if (keptBookmarks) confirmKeptBookmarks(page);
      if (!append && !loadedPages) bookmarksReadAt = String(data.changes || "");
      // Date headings and pinned rows in place before the page fades in,
      // so the headings arrive with their rows (chat-list.js).
      // A search can still be loading pages. New rows must match the
      // current term before the browser paints them.
      if (loading.all) window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "", { pending: true });
      else {
        // Its time is over: what waited beside it (chat-list.js) comes with the page.
        skeleton?.setAttribute("aria-hidden", "true");
        window.App.chatList?.sync?.();
      }
      if (!append && container) revealLoadedBookmarks(container, skeleton, shown);
      else skeleton?.remove();
      bookmarksNextCursor = data.next_cursor || null;
      bookmarksThrough = window.App.chatList?.toTime?.(data.page_through) ?? null;
      cursor = bookmarksNextCursor;
      loadedPages += 1;
      // A page of settled chats shows almost nothing: the next one comes
      // too, a few at most, so "Load more" never looks like a button that
      // does nothing.
      const sparse = !loading.all && Boolean(cursor) && extraPages < BOOKMARK_EXTRA_PAGES
        && shownBookmarkRows(container) - before < BOOKMARK_MIN_NEW_ROWS;
      if (sparse) extraPages += 1;
      more = Boolean(cursor) && (loading.all || sparse);
    } while (more);
    settle();
    return true;
  } catch (error) {
    if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return false;
    console.error("Error in loadBookmarks:", error);
    // A page that came after another of this load (settled chats)
    // failed: the rows of the first stay, and "Load more" asks
    // for the rest again. The search says it looked through only
    // some of the chats.
    if (loadedPages) {
      settle(true);
      if (loading.all) window.App?.showPopup?.("More chats couldn’t be loaded.");
      return true;
    }
    if (!append || !window.bookmarksData?.length) renderBookmarksLoadError(container);
    else {
      renderBookmarksLoadMore(true);
      window.App?.showPopup?.("More chats couldn’t be loaded.");
    }
    return false;
  } finally {
    if (requestId === bookmarksLoadRequestId) bookmarksLoading = false;
    finish(requestId === bookmarksLoadRequestId && loadedPages > 0 && !bookmarksNextCursor);
  }
}

// The first page takes over from the placeholder in place: the skeleton
// fades out where it stood while the real rows fade in over it. Swapping
// grey bars for 35 rows in one frame read as a jolt at the end of loading.
function revealLoadedBookmarks(container, skeleton, shown) {
  const rows = [...container.children].filter(row => !shown.has(row) && row !== skeleton);
  const quiet = !container.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (quiet || !rows.length || !skeleton?.isConnected) {
    skeleton?.remove();
    if (quiet) return;
  } else {
    // Out of the flow at its exact place, so the rows take its slot now.
    const top = skeleton.getBoundingClientRect().top - container.getBoundingClientRect().top - container.clientTop;
    skeleton.removeAttribute("role");
    Object.assign(skeleton.style, { position: "absolute", top: `${top}px`, left: "0", right: "0", pointerEvents: "none" });
    container.style.position = "relative";
    const fade = skeleton.animate([{ opacity: 1 }, { opacity: 0 }], { duration: window.App?.motion?.ms?.("state") ?? 200, easing: window.App?.motion?.ease?.("out") ?? "ease-out", fill: "forwards" });
    fade.finished.catch(() => {}).then(() => {
      skeleton.remove();
      if (!container.querySelector(".bookmarks-skeleton")) container.style.position = "";
    });
  }
  // Only what is on screen settles in; the rows below the fold just appear.
  rows.slice(0, 16).forEach((row, index) => row.animate(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: window.App?.motion?.ms?.("state") ?? 200, delay: Math.min(index, 10) * 16, easing: window.App?.motion?.ease?.("out") ?? "ease-out", fill: "backwards" }
  ));
}

async function loadBookmarkDetail(bookmarkId) {
  if (!auth.currentUser) throw new Error("Authentication required");
  if (bookmarkDetailCache.has(bookmarkId)) return bookmarkDetailCache.get(bookmarkId);
  const requestUser = auth.currentUser;
  const requestUid = requestUser.uid;
  const requestGeneration = authState.generation;
  const changes = bookmarkChangesOf(bookmarkId);
  const asked = ++bookmarkAsks;
  const idToken = await requestUser.getIdToken(false);
  if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) {
    throw new Error("The account changed while this chat was loading.");
  }
  // A chat of the user's own plan is asked for at their computer (connect.js).
  const path = "/bookmarks/" + encodeURIComponent(bookmarkId);
  const ask = signal => {
    const request = [path, { signal, headers: { "Authorization": "Bearer " + idToken } }];
    return window.App?.connect?.fetch?.(...request) ?? fetch(...request);
  };
  const { response, data } = await inTime(
    signal => window.App?.earlyRequests?.take(path, requestUid, () => ask(signal)) ?? ask(signal),
    async response => ({ response, data: await response.json() }));
  if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) {
    throw new Error("The account changed while this chat was loading.");
  }
  if (!response.ok) {
    throw Object.assign(new Error(data.detail || "This chat couldn’t be loaded."),
      { gone: response.status === 403 || response.status === 404, denied: response.status === 403 });
  }
  // Old already when it arrives: nobody else gets to see it.
  if (bookmarkChangesOf(bookmarkId) === changes && !(bookmarkDetailCache.has(bookmarkId) && bookmarkDetailAsked > asked)) {
    bookmarkDetailAsked = asked;
    bookmarkDetailCache.clear();
    bookmarkDetailCache.set(bookmarkId, data.bookmark);
  }
  return data.bookmark;
}

// The chat on screen is marked in the list (shell.css .bookmark.is-active):
// at once when its row is chosen, and from then on by what the view shows.
function activeBookmarkId() {
  const registry = window.App.runRegistry;
  const visible = registry?.visible?.();
  if (visible) return visible.bookmark?.id || "";
  return registry?.getSelectedConversationIdentity?.()?.bookmarkId || "";
}
function markedBookmarkId() {
  return pendingRow?.wanted() ? pendingRow.id : window.App.runRegistry?.opening?.() || activeBookmarkId();
}
function markBookmarkRow(row, button, bookmarkId = markedBookmarkId()) {
  const active = Boolean(bookmarkId) && row.dataset.id === bookmarkId;
  if (row.classList.contains("is-active") === active && button.hasAttribute("aria-current") === active) return;
  row.classList.toggle("is-active", active);
  if (active) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
}
function syncActiveBookmark(bookmarkId = markedBookmarkId()) {
  const container = document.getElementById("bookmarksContainer");
  if (!container) return;
  // A run can report progress many times a second. Only the old and
  // new selection can change, even with thousands of loaded chats.
  const current = ".bookmark.is-active";
  const selector = bookmarkId ? current + ', .bookmark[data-id="' + CSS.escape(bookmarkId) + '"]' : current;
  container.querySelectorAll(selector).forEach(row => {
    // A live run is a button itself. Saved chats have a separate title button.
    markBookmarkRow(row, row.querySelector(':scope > p[role="button"]') || row, bookmarkId);
  });
}
window.addEventListener("consensio:run-registry-change", () => syncActiveBookmark());

// Hide the previous thread so a failed load can give it back. The list
// may name the very first question. On the phone, where the newest one
// can fill the screen, keep the same neutral placeholder as a cold start.
function showChatOpening(bookmarkId) {
  const column = document.querySelector(".container");
  if (!column) return;
  hideChatOpening();
  const block = document.createElement("div");
  block.className = "thread-opening";
  block.setAttribute("role", "status");
  block.setAttribute("aria-label", "Opening chat");
  let question = "";
  if (!inNativeChat()) {
    const meta = (window.bookmarksData || []).find(item => item.id === bookmarkId);
    question = String(meta?.query || window.App.runRegistry.findByBookmarkId(bookmarkId)?.question || "").replace(/\s+/g, " ").trim();
  }
  if (question) {
    const ask = document.createElement("div");
    ask.className = "thread-ask";
    const bubble = document.createElement("div");
    bubble.className = "thread-ask-bubble";
    const text = document.createElement("div");
    text.className = "thread-ask-text thread-opening-question";
    text.textContent = question;
    bubble.append(text);
    ask.append(bubble);
    block.append(ask);
  }
  const lines = document.createElement("div");
  lines.className = "answer-skeleton skeleton-group";
  lines.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i += 1) {
    const line = document.createElement("span");
    line.className = "skeleton";
    lines.append(line);
  }
  block.append(lines);
  column.prepend(block);
  window.exitHeroMode?.();
  document.body.classList.add("chat-opening");
  // Watches or Tasks opened over the chat scroll in the same window.
  if (!document.body.classList.contains("is-watch-view")) window.scrollTo({ top: 0, left: window.scrollX, behavior: "instant" });
}
// A chat takes the place of the empty page. After loading lines they fade where
// they stood, and what the screen shows of the chat rises in, once it stands in
// its place; a chat that was there before any line only fades in, briefly. Only the
// parts of a turn move. Its own box is what the page is placed by
// (chat-scroll.js, reading-place.js).
function chatArrives() {
  const App = window.App, lines = document.querySelector(".container > .thread-opening .answer-skeleton");
  if (!inNativeChat() || !document.body.classList.contains("chat-opening")
    || !lines?.animate || App.motion?.reduced?.() !== false) return () => {};
  const { left, top, width } = lines.getBoundingClientRect(), opacity = Number(getComputedStyle(lines).opacity);
  if (!width) return () => {};
  const motion = opacity ? { opacity: [0, 1], translate: ["0 14px", "0 0"] } : { opacity: [0, 1] };
  const timing = opacity ? { duration: App.motion.ms("page"), easing: App.motion.ease("slide") }
    : { duration: App.motion.ms("state"), easing: App.motion.ease("out") };
  return () => {
    if (opacity) {
      Object.assign(lines.style, { position: "fixed", left: `${left}px`, top: `${top}px`, width: `${width}px`, margin: "0", animation: "none", pointerEvents: "none" });
      document.body.append(lines);
      const gone = () => lines.remove();
      lines.animate({ opacity: [opacity, 0] }, { duration: App.motion.ms("state"), easing: App.motion.ease("out"), fill: "forwards" }).finished.then(gone, gone);
    }
    // Held at their first frame until the page with the chat is painted.
    // WebKit leaves a box taller than the screen blank while it moves: there
    // each paragraph rises by itself.
    const parts = [], screen = window.innerHeight;
    const rise = (node, whole) => {
      const box = node.getBoundingClientRect();
      if (!box.height || box.bottom <= 0 || box.top >= screen) return;
      if (!whole || (box.height > screen / 2 && node.children.length)) {
        for (const part of node.children) rise(part, true);
        return;
      }
      parts.push(node.animate(motion, timing));
      parts.at(-1).pause();
    };
    document.querySelectorAll("#threadHistory > .thread-history-turn, #threadAsk, #agentAnswer").forEach(turn => rise(turn, false));
    nextPaint().then(() => parts.forEach(part => part.play()));
  };
}
function hideChatOpening() {
  document.body.classList.remove("chat-opening");
  document.querySelectorAll(".container > .thread-opening").forEach(block => block.remove());
}
// The chosen chat does not come (run-registry.js "opening-failed"): the view
// before it stands again, the start screen where there was none. A chat that
// began to load took the start screen off the page.
function giveViewBack() {
  const registry = window.App.runRegistry;
  const loading = document.body.classList.contains("chat-opening");
  hideChatOpening();
  if (loading && !registry.visible?.() && !registry.getSelectedConversationIdentity?.()) {
    document.body.classList.add("is-hero");
    window.syncHeroResponseAccess?.();
  } else if (loading) {
    // The loading lines stood at the top. Who was reading goes on where they were.
    window.App.chatScroll?.opened?.({ unasked: true });
  }
}

// Chats of consens whose entry is there and whose messages are not: loading
// again brings nothing back (agent-chat.js says so in the field).
const chatsWithoutMessages = new Set();

// Detail and transcript of one chat, requested side by side. A transcript
// that is missing, broken or belongs to another chat falls back to the saved
// continuation data.
async function loadBookmarkView(bookmarkId) {
  if (authState.expecting && !auth.currentUser) await accountDecided;
  const asked = ++bookmarkAsks;
  const conversation = loadBookmarkConversation(bookmarkId).catch(error => ({ error }));
  const bookmark = await loadBookmarkDetail(bookmarkId);
  const result = await conversation;
  let turns = [];
  let running = null;
  let conversationLoadFailed = false;
  let google = false;
  let settling = false;
  let damaged = 0;
  chatsWithoutMessages.delete(bookmarkId);
  if (bookmark?.chat_id) {
    // consens keeps nothing of a plan's chat to show in its place.
    if (result.error && window.App?.connect?.chat?.(bookmarkId)) throw result.error;
    if (result.error || String(result.chatId || "") !== String(bookmark.chat_id)) {
      conversationLoadFailed = true;
      if (result.error?.gone) chatsWithoutMessages.add(bookmarkId);
      console.warn("Could not load full bookmark conversation; using saved continuation data.",
        result.error || new Error("This chat didn’t match its saved conversation."));
    } else {
      turns = result.turns;
      running = result.running || null;
      google = result.google === true;
      damaged = result.damaged || 0;
      const stopped = running && window.App?.agentChat?.stoppedHere?.(running);
      if (stopped) {
        turns = [...turns, stopped];
        running = null;
        settling = true;
      }
    }
  }
  return { bookmark, turns, conversationLoadFailed, running, asked, google, settling, damaged };
}
function bookmarkChangesOf(bookmarkId) { return bookmarkChanges.get(bookmarkId) || 0; }
// {bookmarkId, turnId}: the message a chat is being opened at (chat-search.js).
let bookmarkTurnWanted = null;
// The turn a chat is to be opened at, "" once it is among ``turns``: it can
// stand further up than the newest page reaches.
function turnMissing(bookmarkId, turns) {
  const turnId = bookmarkTurnWanted?.bookmarkId === bookmarkId ? bookmarkTurnWanted.turnId
    : window.App.readingPlace?.turnOf?.(bookmarkId, turns[turns.length - 1]);
  return turnId && !turns.some(turn => String(turn.id || turn.turn_id) === turnId) ? turnId : "";
}
function noteBookmarkChange(bookmarkId) {
  bookmarkChanges.set(bookmarkId, bookmarkChangesOf(bookmarkId) + 1);
  bookmarkDetailCache.delete(bookmarkId);
}
// The chat as it is now: whoever asked before its last known change (its answer
// ended while the view was on its way) asks once more. `outdated` where that
// did not work: better than nothing, but never kept nor drawn over a newer one.
async function loadCurrentBookmarkView(bookmarkId, { ahead = null, changes = bookmarkChangesOf(bookmarkId) } = {}) {
  let view = await (ahead ? ahead.catch(error => {
    if (error?.code === "device_offline" && window.App.runRegistry?.opening() === bookmarkId) throw error;
    return loadBookmarkView(bookmarkId);
  }) : loadBookmarkView(bookmarkId));
  while (bookmarkChangesOf(bookmarkId) !== changes && bookmarkWriteAllowed(sessionUid(), bookmarkId)) {
    changes = bookmarkChangesOf(bookmarkId);
    bookmarkDetailCache.delete(bookmarkId);
    try {
      view = await loadBookmarkView(bookmarkId);
    } catch (error) {
      if (error.gone) throw error;
      return { ...view, outdated: true };
    }
  }
  return view;
}
// The chat on screen ends with a message stopped here that the server has not
// closed yet: it is asked for again until it has, and then drawn as it was saved.
const SETTLE_MS = [300, 700, 1500, 3000, 6000];
let settle = null;
function checkOnceSettled(bookmarkId, view) {
  if (activeBookmarkId() !== bookmarkId) return;
  clearTimeout(settle?.timer);
  const tried = settle?.bookmarkId === bookmarkId ? settle.tried : 0;
  settle = null;
  if (!view.settling || tried >= SETTLE_MS.length) return;
  const mine = settle = { bookmarkId, tried: tried + 1, timer: setTimeout(async () => {
    // Asked again there meanwhile, a run shows the chat, and more of it.
    if (activeBookmarkId() === bookmarkId && !window.App.runRegistry.visible()) await checkShownBookmark(bookmarkId, view);
    if (settle === mine) settle = null;
  }, SETTLE_MS[tried]) };
}
// ``opened``: somebody has opened the chat here (connect-kept.js).
function rememberBookmarkView(bookmarkId, view, { opened = true } = {}) {
  if (!bookmarkWriteAllowed(sessionUid(), bookmarkId)) return;
  bookmarkViewCache.delete(bookmarkId);
  checkOnceSettled(bookmarkId, view);
  if (view.conversationLoadFailed || view.outdated || view.settling) return;
  // Connect lists the pending question separately. Its arrival must not
  // prevent the preceding answers from reaching the offline copy.
  window.App.connectKept?.[opened ? "keep" : "update"](bookmarkId, view.turns);
  window.App.keptChats?.keep(bookmarkId, view);
  bookmarkViewCache.set(bookmarkId, view);
  while (bookmarkViewCache.size > BOOKMARK_VIEW_CACHE_SIZE) {
    bookmarkViewCache.delete(bookmarkViewCache.keys().next().value);
  }
}
// The mouse button is down on a chat's row: it is asked for now, and the
// click that follows finds it on its way. Not on hover, as the server answers
// 30 chats a minute; and not under a finger, which may be about to scroll.
function loadBookmarkAhead(bookmarkId) {
  const uid = sessionUid();
  if (!uid || !bookmarkWriteAllowed(uid, bookmarkId) || bookmarkViewCache.has(bookmarkId) || activeBookmarkId() === bookmarkId
    || window.App.runRegistry?.findByBookmarkId?.(bookmarkId) || window.App.connectChats?.isAway?.(bookmarkId)) return;
  const view = loadBookmarkView(bookmarkId);
  view.catch(() => {});
  bookmarkAhead = { bookmarkId, uid, view, changes: bookmarkChangesOf(bookmarkId), at: Date.now() };
}
async function takeBookmarkView(bookmarkId) {
  const ahead = bookmarkAhead?.bookmarkId === bookmarkId ? bookmarkAhead : null;
  bookmarkAhead = null;
  const fresh = ahead?.uid === sessionUid() && Date.now() - ahead.at < BOOKMARK_AHEAD_MS;
  // Pressed but not opened then: what it left behind may be old by now.
  if (ahead && !fresh) bookmarkDetailCache.delete(bookmarkId);
  return loadCurrentBookmarkView(bookmarkId, fresh ? { ahead: ahead.view, changes: ahead.changes } : {});
}
// A task on the user's own computer has ended in a chat that is not on
// screen (connect-tasks.js): its answer is there before the chat is opened.
async function keepBookmarkAhead(bookmarkId) {
  noteBookmarkChange(bookmarkId);
  const uid = auth.currentUser?.uid;
  const generation = authState.generation;
  const elsewhere = () => activeBookmarkId() !== bookmarkId && !window.App.runRegistry?.findByBookmarkId?.(bookmarkId);
  if (!uid || !bookmarkWriteAllowed(uid, bookmarkId) || !elsewhere()) return;
  try {
    const view = await loadCurrentBookmarkView(bookmarkId);
    if (isCurrentAuthenticatedUser(uid, generation) && bookmarkWriteAllowed(uid, bookmarkId) && elsewhere()) {
      rememberBookmarkView(bookmarkId, view, { opened: false });
    }
  } catch (_) { /* opening it asks again, and says what is wrong */ }
}
// What the server just changed on a chat (its name, its share result): the
// chat seen a moment ago takes it over. Dropping it instead redrew the chat on
// its next opening (a typed follow-up gone) and left the old name in the
// detail cache; keeping it unchanged sent a stale share version (409).
function patchCachedBookmark(bookmarkId, patch) {
  const view = bookmarkViewCache.get(bookmarkId);
  if (view?.bookmark) {
    view.bookmark = { ...view.bookmark, ...patch };
    window.App.keptChats?.keep(bookmarkId, view);
  }
  const detail = bookmarkDetailCache.get(bookmarkId);
  if (detail) bookmarkDetailCache.set(bookmarkId, { ...detail, ...patch });
}
// What a chat's view is made of, to tell whether a background check found
// anything new. ``count``: only its newest turns, as many as the other view
// has: how far back each was read says nothing.
function bookmarkViewSignature(view, count = Infinity) {
  return JSON.stringify([view.bookmark?.timestamp || null, view.bookmark?.title || "", view.bookmark?.responses?.consensus?.length || 0,
    view.bookmark?.share_result_id || "",
    (view.turns || []).slice(-count).map(turn => [turn.id || turn.turn_id, turn.status, turn.agent_review?.status, String(turn.consensus || "").length]),
    view.running?.id || null]);
}

// Once the next frame is on screen; at once in a hidden page, which has none.
const nextPaint = () => new Promise(resolve => {
  if (document.hidden) resolve();
  else window.requestAnimationFrame(() => setTimeout(resolve));
});
// The app with its own field. "native-chat" alone is not enough: it is away while
// Scheduled, Tasks or Projects stand behind History, and a chat opened from there jerked.
function inNativeChat() {
  const root = document.documentElement?.classList;
  return Boolean(root?.contains("native-chat") || (root?.contains("native-tabs-ready") && window.App.nativeChat?.available?.()));
}
// Once History is on its way out. A slide counts its time from the moment it is
// asked for: with a chat to draw, or a page seen for the first time, its first
// picture shows the list already half gone. Held until that page is painted, it
// starts at its start, and the chat is built when it runs. Two frames: after one,
// the page is often drawn but not yet on screen, and the first step is a jump.
async function historySlides() {
  const slide = document.getElementById("appSidebar")?.getAnimations?.().find(one => one.transitionProperty === "transform");
  slide?.pause();
  await nextPaint();
  await nextPaint();
  // Taken back meanwhile, by a finger or another tap.
  if (slide?.playState !== "paused") return;
  slide.currentTime = slide.effect.getTiming().delay;
  slide.play();
  if (document.hidden) return;
  await slide.ready.catch(() => {});
  await nextPaint();
}

// Only a confirmed deletion, never a row absent from a page (it may be archived).
function forgetDeletedBookmark(id, announce = false) {
  const App = window.App;
  noteBookmarkChange(id);
  bookmarkViewCache.delete(id);
  App.chatPages?.forget(id);
  App.keptChats?.deleted(id, announce);
  App.keptChats?.forget(id);
  App.inbox?.gone(id);
  App.chatArchive?.gone(id);
}

// Whether an error says that the chat itself is no longer there. The computer
// of a plan's chat says so by name: a refusal on the way to it is no word on
// the chat, and what this browser kept of it stays.
const chatIsGone = (bookmarkId, error) => (window.App.connect?.chat?.(bookmarkId) ? error.code === "chat_not_found" : error.gone === true);
// Its row and what was kept of it go, and the page leaves it, with a clean
// address (chat-address.js) instead of a step. True when it was on screen, and
// is said to be gone, unless ``quiet``.
function dropGoneBookmark(bookmarkId, { quiet = false, denied = false } = {}) {
  const registry = window.App.runRegistry;
  const onComputer = Boolean(window.App.connect?.chat?.(bookmarkId));
  // A local deletion (including a settled Undo) already fenced the chat.
  const rescue = !registry.isBlocked(bookmarkId);
  deletedBookmarkKeys.add(bookmarkMutationKey(sessionUid(), bookmarkId));
  forgetDeletedBookmark(bookmarkId);
  window.App.connectChats?.forget?.(bookmarkId);
  if (registry.opening() === bookmarkId) registry.failOpening();
  const run = registry.visible();
  const shown = activeBookmarkId() === bookmarkId && !(run && registry.isExecuting(run.runId));
  if (shown) {
    // Blocked means deleted by the person here, and then a message that waits
    // for that computer goes too (connect-outbox.js lost). This one was not.
    if (!onComputer) registry.blockBookmarkMutation(bookmarkId);
    // A different chat may still be loading. It keeps its field, but cannot
    // fall back to this chat if it fails.
    leaveDeletedChat({ unasked: true });
  }
  // The field must have changed hands before its former contents are taken
  // from the parked draft. Earlier edits may already be parked in another view.
  if (!denied) window.App.composerDrafts?.drop(bookmarkId, { rescue });
  if (!shown) return false;
  if (!quiet) window.App?.showPopup?.(onComputer ? "This chat is no longer on your computer." : "This chat no longer exists.");
  return true;
}
// The chat on screen, asked for once more: only a change since ``shown`` draws
// it again, without moving the reader.
// ``opened``: its copy was drawn just now, for this opening. Resolves to false
// when nobody could say how the chat stands.
const UNREAD_MS = 1500;
async function checkShownBookmark(bookmarkId, shown, { opened = false, request = null } = {}) {
  const openedAt = performance.now();
  // Its computer is away, and what this browser kept of it stays.
  const unchecked = () => window.App.connectKept?.unchecked(bookmarkId, shown?.savedAt || shown?.bookmark?.timestamp);
  if (window.App.connectChats?.isAway?.(bookmarkId)) { unchecked(); return false; }
  const registry = window.App.runRegistry;
  const uid = sessionUid();
  const generation = authState.generation;
  const sameAccount = () => isCurrentAuthenticatedUser(uid, generation);
  const shownRun = registry.visible();
  if (!request) bookmarkDetailCache.delete(bookmarkId);
  try {
    const fresh = await (request || takeBookmarkView(bookmarkId));
    // A chat chosen meanwhile may still fail and leave this one on screen.
    await registry.whenDecided();
    // Another check of it may have ended meanwhile.
    const latest = bookmarkViewCache.get(bookmarkId) || shown;
    // Left, a run took it over, or a newer view of it is there already.
    const stillShown = activeBookmarkId() === bookmarkId && registry.visible() === shownRun
      && !(shownRun && registry.isExecuting(shownRun.runId)) && !(latest?.asked > fresh.asked)
      && sameAccount() && bookmarkWriteAllowed(uid, bookmarkId);
    // A transcript that failed to load says nothing new: the full view on
    // screen stays, and so does its cache entry.
    if (!stillShown || fresh.conversationLoadFailed || fresh.outdated) return !fresh.conversationLoadFailed;
    const both = Math.min(fresh.turns?.length || 0, latest?.turns?.length || 0) || Infinity;
    // A computer may correct an answer without changing its length or the list timestamp.
    const corrected = latest?.savedAt && fresh.turns.some((turn, index) => turn.consensus !== latest.turns.at(index - fresh.turns.length)?.consensus);
    if (!shown || corrected || bookmarkViewSignature(fresh, both) !== bookmarkViewSignature(latest, both)) {
      if (opened && performance.now() - openedAt < UNREAD_MS) window.App.agentReview?.unread(document.getElementById("agentAnswerBody"));
      loadSingleBookmarkUI(fresh.bookmark, fresh.turns, { conversationLoadFailed: fresh.conversationLoadFailed,
        running: fresh.running, unasked: true });
    }
    window.App.connectKept?.checked?.(bookmarkId);
    rememberBookmarkView(bookmarkId, fresh);
    return true;
  } catch (error) {
    if (!sameAccount()) return true;
    if (chatIsGone(bookmarkId, error)) {
      if (!dropGoneBookmark(bookmarkId, error) && registry.awaited()) {
        await registry.whenDecided();
        if (sameAccount()) dropGoneBookmark(bookmarkId, error);
      }
      return true;
    }
    unchecked();
    console.warn("Could not check the opened chat for changes.", error);
    return false;
  }
}

// A second choice can reach the screen before the first store read returns.
let pendingRow = null;

// Resolves to true once the chat is on screen, to false when it cannot be
// opened, and to undefined when something else was chosen meanwhile.
// ``quiet``: an address asks (chat-address.js), and a chat that is gone or
// somebody else's needs no word. ``unasked``: the page itself asks (a
// load, a turn that ended), nobody chose: any choice comes first.
// Such an opening closes nothing that was opened by hand: no menu, no page
// over the chat, no refusal under the field.
// ``turnId``: a message that has to be there once the chat is.
window.openBookmark = (bookmarkId, options = {}) => window.App.runRegistry.choose(bookmarkId,
  wanted => openChosenBookmark(bookmarkId, wanted, options), options);
let openingTrouble = null;
// A chat that only the missing network kept closed opens once there is one
// again: who tapped it has said what they want. Until then it is asked for
// unseen, and the chat on screen stays as it is. Whoever chooses something
// else, begins to write or closes the line has moved on.
const ONCE_BACK_MS = [1000, 2000, ...Array(40).fill(3000), 10000];
function openOnceBack(bookmarkId, options) {
  const App = window.App, registry = App.runRegistry;
  const uid = sessionUid(), generation = authState.generation, intent = registry.intent();
  let timer = 0, tries = 0, asking = false, over = false;
  const field = document.getElementById("questionInput");
  const moved = () => registry.intent() !== intent || !isCurrentAuthenticatedUser(uid, generation);
  const stop = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    window.removeEventListener("online", ask);
    document.removeEventListener("visibilitychange", ask);
    field?.removeEventListener("input", stop);
    line?.dismiss?.();
  };
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(ask, ONCE_BACK_MS[Math.min(tries++, ONCE_BACK_MS.length - 1)]);
  };
  async function ask() {
    if (over || asking) return;
    if (moved()) { stop(); return; }
    // Shown again, it asks at once.
    if (document.hidden) return;
    asking = true;
    let cut = false;
    try {
      const view = await takeBookmarkView(bookmarkId);
      if (!over && !moved()) rememberBookmarkView(bookmarkId, view, { opened: false });
    } catch (error) { cut = noNetwork(error); } finally { asking = false; }
    if (over) return;
    if (moved()) { stop(); return; }
    if (cut) { wait(); return; }
    // There, or refused for another reason: opening it shows the chat or says why.
    stop();
    window.openBookmark(bookmarkId, options);
  }
  const line = App.showPopup?.("No connection. This chat opens by itself as soon as it’s back.", { duration: Infinity, onExpire: stop,
    action: { label: "Try again", onAction: () => window.openBookmark(bookmarkId, options) } });
  window.addEventListener("online", ask);
  document.addEventListener("visibilitychange", ask);
  field?.addEventListener("input", stop);
  wait();
  return { dismiss: stop };
}
const noNetwork = error => ["offline", "unreachable"].includes(window.App.userError?.kind?.(error));
async function openChosenBookmark(bookmarkId, wanted, { quiet = false, unasked = false, turnId = "", fromProject = null }) {
  const registry = window.App.runRegistry;
  if (!unasked) openingTrouble?.dismiss?.();
  bookmarkTurnWanted = turnId ? { bookmarkId, turnId } : null;
  if (!bookmarkWriteAllowed(sessionUid(), bookmarkId)) return false;
  // Both kept and fresh rows can be clicked before the renderer runs.
  // A deferred script already sees readyState "interactive" at this point.
  if (!window.App.chatScroll) {
    const uid = sessionUid();
    // The row says at once that it was chosen, and what is typed meanwhile
    // is this chat's (composer-drafts.js), not the new one's.
    registry.beginOpening(bookmarkId);
    await appStarted;
    if (!wanted() || sessionUid() !== uid || !bookmarkWriteAllowed(uid, bookmarkId)) return undefined;
  }
  // The chat on screen gets its new answer by itself: no skeleton takes the
  // place of what is being read, and a chat that stands there whole keeps
  // the reader where they are.
  const standing = unasked && activeBookmarkId() === bookmarkId;
  const known = () => bookmarkViewCache.has(bookmarkId) || registry.findByBookmarkId(bookmarkId);
  // This browser may have it from last time, of consens or of the user's own
  // plan; the server or the computer is asked meanwhile. Never for the one on
  // screen, which is already as new as that.
  const own = Boolean(window.App.connect?.chat?.(bookmarkId));
  const keeper = own ? window.App.connectKept : window.App.keptChats;
  const underMenu = window.innerWidth < 1100 && Boolean(document.querySelector(".sidebar.active"));
  const fromWatches = document.body.classList.contains("is-watch-view");
  const addressed = unasked && registry.opening?.() === bookmarkId;
  // The device knows that nothing can be loaded: no loading lines that would
  // be gone in the next moment. What this browser has still opens.
  const cutOff = window.navigator?.onLine === false && !own;
  const nativeOpening = !cutOff && !fromProject && (!unasked || addressed) && inNativeChat()
    && activeBookmarkId() !== bookmarkId && !window.App.connectChats?.isAway?.(bookmarkId);
  const fromHistory = nativeOpening && !unasked && underMenu;
  const closeMenu = () => { if (!unasked && !fromHistory) window.App.chatScroll?.closeMenu?.(); };
  const leave = () => {
    window.App.readingPlace?.leaving(bookmarkId);
    if (!unasked && !fromProject) window.App.watch?.leave?.();
  };
  // The drawer can slide independently of WebKit once the first frame is
  // committed. From a notification, give the field to the destination just
  // as early. An unreachable computer still needs its check before leaving.
  let firstFrame;
  const started = nativeOpening ? performance.now() : 0;
  if (nativeOpening) {
    leave();
    registry.beginOpening(bookmarkId);
    if (!addressed || !document.body.classList.contains("chat-opening")) showChatOpening(bookmarkId);
    if (fromHistory) {
      window.App.chatScroll.closeMenu();
      firstFrame = historySlides();
    }
  }
  if (!standing && keeper && !known()) {
    const uid = sessionUid(), generation = authState.generation;
    if (bookmarkAhead?.bookmarkId !== bookmarkId) loadBookmarkAhead(bookmarkId);
    // The row answers the click before the browser's store does.
    if (!unasked && !nativeOpening && !window.App.connectChats?.isAway?.(bookmarkId)) {
      pendingRow = { id: bookmarkId, wanted };
      syncActiveBookmark(bookmarkId);
    }
    let kept;
    try { kept = await keeper.view(bookmarkId); }
    finally { if (pendingRow?.wanted === wanted) pendingRow = null; }
    if (!wanted() || (own ? generation !== authState.generation : uid && !isCurrentAuthenticatedUser(uid, generation))) {
      syncActiveBookmark();
      return undefined;
    }
    if (kept && !known()) bookmarkViewCache.set(bookmarkId, kept);
  }
  // On a computer that is away and never opened here, it says so and stays closed (connect-chats.js).
  if (!standing && window.App.connectChats?.isAway?.(bookmarkId) && !known()) {
    const reached = await window.App.connectChats.reach(bookmarkId, wanted);
    if (!wanted()) return undefined;
    if (!reached) return false;
  }
  if (cutOff && !unasked && !known()) {
    registry.failOpening();
    syncActiveBookmark();
    closeMenu();
    openingTrouble = openOnceBack(bookmarkId, { turnId, fromProject });
    return false;
  }
  if (firstFrame) {
    await firstFrame;
    if (!wanted()) return undefined;
  }
  if (!bookmarkWriteAllowed(sessionUid(), bookmarkId)) { bookmarkViewCache.delete(bookmarkId); return false; }
  if (fromProject && !fromProject()) { syncActiveBookmark(); return undefined; }
  if (!nativeOpening) {
    leave();
    syncActiveBookmark(bookmarkId);
  }
  const liveContext = registry.findByBookmarkId(bookmarkId);
  // Picked up after a reload, it knows none of the turns before it: the chat
  // opens as it is saved, and the run goes on in it.
  const joins = liveContext?.metadata?.historyMissing === true && !(unasked && registry.isVisible(liveContext.runId)) ? liveContext : null;
  const join = () => {
    if (!joins || !registry.isExecuting(joins.runId)) return false;
    registry.goOnFromSaved(joins.runId);
    return registry.show(joins.runId, { unasked });
  };
  if (liveContext && !joins) {
    // Its run shows it already.
    if (unasked && registry.isVisible(liveContext.runId)) return true;
    window.App.usageLimit?.hide?.();
    registry.show(liveContext.runId, { unasked });
    // A follow-up can have just the last page of the chat. The search hit
    // must stand before opened() measures it, even when no bookmark is read.
    if (turnId && turnId !== liveContext.metadata.agentTurnId && turnId !== liveContext.completedBasis?.turnId) {
      const intent = registry.intent();
      closeMenu();
      await window.App.followup?.reach?.(turnId).catch(() => {});
      if (registry.intent() !== intent || !registry.isVisible(liveContext.runId)) return undefined;
    }
    window.App.chatScroll?.opened?.({ unasked: unasked || fromHistory });
    trackAppEvent("app_bookmark_opened", { source: "run_registry" });
    return true;
  }
  const requestUid = sessionUid();
  const requestGeneration = authState.generation;
  const shownRun = registry.visible();
  const whole = standing && !shownRun;
  // A run that took the standing chat over meanwhile shows more.
  const viewIsCurrent = () => wanted() && (!standing || registry.visible() === shownRun)
    && isCurrentAuthenticatedUser(requestUid, requestGeneration)
    && bookmarkWriteAllowed(requestUid, bookmarkId);
  // The refusal of an unsent question (usage-limit.js) belongs to the view
  // it was refused in, not to the chat drawn in its place.
  const show = view => {
    if (!unasked) window.App.usageLimit?.hide?.();
    const arrive = chatArrives();
    hideChatOpening();
    openedBookmarkId = bookmarkId;
    loadSingleBookmarkUI(view.bookmark, view.turns, { conversationLoadFailed: view.conversationLoadFailed, running: view.running, unasked });
    const joined = join();
    if (view.damaged && !unasked) window.App?.showPopup?.("Some messages of this chat are damaged on your computer and can’t be shown.");
    // One reads first: on a phone the field rests as the small line, unless
    // this chat's draft stands in it (composer-drafts.js).
    if (!standing) window.App.composer?.collapse?.();
    if (fromProject) window.App.nativeChat?.prepareThread?.();
    if (!whole) window.App.chatScroll?.opened?.({ unasked: unasked || fromHistory, running: joined || Boolean(view.running) });
    arrive();
  };
  // A chat seen a moment ago is there at once and checked in the background;
  // only a change since then redraws it, without moving the reader.
  // A run that joins it keeps what it is given, so that has to be the latest.
  let cached = joins ? null : bookmarkViewCache.get(bookmarkId);
  // Not where the message it is opened at is further up than this page has it.
  const missing = cached && turnMissing(bookmarkId, cached.turns || []);
  if (missing && window.App.chatPages?.has(bookmarkId, missing) === false) {
    bookmarkViewCache.delete(bookmarkId);
    cached = null;
  }
  if (cached) {
    bookmarkViewCache.delete(bookmarkId);
    bookmarkViewCache.set(bookmarkId, cached);
    // The chat on screen again (its row, or "…" → Share) is not drawn anew:
    // a typed follow-up, its quote and its files stay. A view that failed to
    // load is never cached, so its row still loads it again.
    const onScreen = openedBookmarkId === bookmarkId && activeBookmarkId() === bookmarkId
      && !document.querySelector(".container > .thread-opening");
    // Mobile web keeps the selected row visible while it builds a long chat.
    if (onScreen) closeMenu();
    else if (underMenu && !inNativeChat()) {
      registry.beginOpening(bookmarkId);
      await nextPaint();
      if (!viewIsCurrent()) return undefined;
      // Its answer may have come in that frame (keepBookmarkAhead).
      cached = bookmarkViewCache.get(bookmarkId) || cached;
    }
    // A notification often arrives one message ahead of the local copy.
    // Use the time before the loading lines appear for the same check we
    // would do after drawing it. A slow connection never holds the copy
    // past that point, and its reply is still used exactly once.
    let request = null;
    if (nativeOpening && !onScreen) {
      bookmarkDetailCache.delete(bookmarkId);
      request = takeBookmarkView(bookmarkId);
      const remaining = (window.App.motion?.ms?.("press") ?? 80) - (performance.now() - started);
      let timer;
      const fresh = await Promise.race([
        request.catch(() => null),
        new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, remaining)); }),
      ]);
      clearTimeout(timer);
      if (!viewIsCurrent()) return undefined;
      cached = bookmarkViewCache.get(bookmarkId) || cached;
      if (fresh && !fresh.conversationLoadFailed && !fresh.outdated && !(cached.asked > fresh.asked)) {
        show(fresh);
        window.App.connectKept?.checked?.(bookmarkId);
        rememberBookmarkView(bookmarkId, fresh);
        trackAppEvent("app_bookmark_opened");
        return true;
      }
    }
    if (!onScreen) show(cached);
    else {
      registry.stay();
      if (fromWatches && !unasked) window.App.chatScroll?.opened?.();
    }
    trackAppEvent("app_bookmark_opened", { source: "cache" });
    await checkShownBookmark(bookmarkId, cached, { opened: !onScreen, request });
    return true;
  }
  const row = document.querySelector(`.bookmark:not(.run-entry)[data-id="${bookmarkId}"]`);
  // From here on the field is this chat's; what is sent waits for it.
  if (!whole && !nativeOpening) registry.beginOpening(bookmarkId);
  if (!standing && !nativeOpening) {
    row?.classList.add("is-loading");
    showChatOpening(bookmarkId);
  }
  // Nobody knows how long this one takes: the menu leaves at once.
  closeMenu();
  try {
    const view = await takeBookmarkView(bookmarkId).catch(async error => {
      // The relay can be reached before the device list knows that Connect
      // is restarting. Respect its Retry-After (connect_relay.refusal_headers).
      if (error?.code !== "device_offline" || standing || !viewIsCurrent()) throw error;
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (!viewIsCurrent()) throw error;
      return loadCurrentBookmarkView(bookmarkId);
    });
    if (!viewIsCurrent()) return undefined;
    show(view);
    rememberBookmarkView(bookmarkId, view);
    trackAppEvent("app_bookmark_opened");
    return true;
  } catch (error) {
    if (!viewIsCurrent()) return undefined;
    // Without what came before it, its running answer is still the best there is.
    if (!chatIsGone(bookmarkId, error) && join()) {
      hideChatOpening();
      window.App.chatScroll?.opened?.({ unasked: unasked || fromHistory, running: true });
      return true;
    }
    if (chatIsGone(bookmarkId, error)) {
      if (dropGoneBookmark(bookmarkId, error)) return false;
    } else registry.failOpening();
    if (quiet && error.gone) return false;
    if (standing) {
      // Its computer cannot be asked: it is once it is back.
      window.App.connectKept?.unchecked(bookmarkId);
      console.warn("Could not load the new answer of the chat on screen.", error);
      return false;
    }
    console.error("Error opening bookmark:", error);
    // The tabs are places of their own: whoever tapped a row there gets its
    // list back, not a start screen nobody asked for.
    const tabs = nativeOpening && !unasked ? window.App.nativeNavigation : null;
    if (tabs?.current() === "chat") {
      if (fromHistory) tabs.reach("history");
      else if (fromWatches) tabs.reach("watches");
    }
    const fallback = "This chat couldn’t be opened. Try again.";
    if (error.gone && !window.App?.connect?.chat?.(bookmarkId)) window.App?.showPopup?.("This chat no longer exists.");
    else if (!unasked && noNetwork(error)) openingTrouble = openOnceBack(bookmarkId, { turnId, fromProject });
    // The chat is one click away again, while the start screen stands where it was to be.
    else openingTrouble = window.App?.showPopup?.(window.App?.userError?.(error, { fallback }) || fallback, { tone: "error", duration: 12000,
      action: { label: "Try again", onAction: () => window.openBookmark(bookmarkId, { turnId, fromProject }) } });
    return false;
  } finally {
    row?.classList.remove("is-loading");
    // A newer choice took over the view: its own opening stays.
    if (!wanted() && !document.querySelector(".container > .thread-opening")) syncActiveBookmark();
  }
};

// A fully loaded list needs one synchronous filter pass and no busy state.
window.loadAllBookmarkMetadata = function () {
  if (bookmarksLoading) {
    bookmarksLoading.all = true;
    return bookmarksLoading.done;
  }
  if (!bookmarksNextCursor) return null;
  const request = loadBookmarks({ append: true, loadAll: true });
  return bookmarksLoading ? bookmarksLoading.done : request;
};

window.loadBookmarks = loadBookmarks;

// ``request``: how the deletion is sent, for several chats at once
// (deleteBookmarks); resolves with {ok, status, data}.
async function deleteBookmark(bookmarkId, { request = null } = {}) {
  const requestUser = auth.currentUser;
  if (!requestUser) return;
  const requestUid = requestUser.uid;
  const requestGeneration = authState.generation;
  const mutationKey = bookmarkMutationKey(requestUid, bookmarkId);
  if (deletingBookmarks.has(mutationKey)) return deletingBookmarks.get(mutationKey);
  // Fence immediately. Earlier model/consensus/share writes drain first in
  // the same queue; anything started after this click is rejected, so no late
  // callback can recreate the document after DELETE.
  deletedBookmarkKeys.add(mutationKey);
  window.App.runRegistry?.blockBookmarkMutation?.(bookmarkId);
  window.App.runRegistry?.cancelActionsForBookmark?.(bookmarkId, "bookmark_deleted");
  const contexts = (window.App.runRegistry?.list?.() || []).filter(item => item.bookmark?.id === bookmarkId);
  contexts.forEach(context => { context.bookmark.deleting = true; });
  // A message stopped a moment ago may not have its entry saved yet
  // (settleStoppedRunBookmark): the server then deletes its chat by this
  // id, and the stop's late save finds the chat gone.
  const chatId = contexts.map(context => context.metadata?.chatId).find(Boolean) || "";
  const metaIndex = (window.bookmarksData || []).findIndex(item => item.id === bookmarkId);
  const meta = window.bookmarksData?.[metaIndex];
  window.bookmarksData = (window.bookmarksData || []).filter(item => item.id !== bookmarkId);
  const rows = Array.from(document.querySelectorAll(`.bookmark[data-id="${bookmarkId}"]`)).map(row => {
    const saved = { row, parent: row.parentNode, next: row.nextSibling, animation: null };
    const height = row.getBoundingClientRect().height;
    const style = getComputedStyle(row);
    row.classList.add('is-deleting');
    if (row.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      saved.animation = row.animate([
        { height: `${height}px`, opacity: 1, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom, marginBottom: style.marginBottom, transform: 'translateX(0)' },
        { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', marginBottom: '0px', transform: 'translateX(-8px)' }
      ], { duration: window.App?.motion?.ms?.("state") ?? 200, easing: window.App?.motion?.ease?.("out") ?? 'ease-out', fill: 'forwards' });
      saved.animation.onfinish = () => row.remove();
    } else row.remove();
    return saved;
  });
  const restore = () => {
    if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return;
    contexts.forEach(context => { context.bookmark.deleting = false; });
    if (meta && !window.bookmarksData.some(item => item.id === bookmarkId)) {
      window.bookmarksData.splice(Math.min(metaIndex, window.bookmarksData.length), 0, meta);
    }
    rows.forEach(({ row, parent, next, animation }) => {
      if (animation) { animation.onfinish = null; animation.cancel(); }
      row.classList.remove('is-deleting', 'is-undo-pending');
      if (!document.querySelector(`.bookmark[data-id="${bookmarkId}"]`) && parent?.isConnected) {
        parent.insertBefore(row, next?.parentNode === parent ? next : null);
      }
    });
    window.filterBookmarks?.(document.getElementById('chatSearch')?.value || '');
  };

  const deletion = enqueueBookmarkWrite(requestUid, requestGeneration, bookmarkId, async () => {
    let requestStarted = false;
    try {
      const id_token = await requestUser.getIdToken(false);
      if (!id_token) {
        deletedBookmarkKeys.delete(mutationKey);
        window.App.runRegistry?.unblockBookmarkMutation?.(bookmarkId);
        restore();
        if (isCurrentAuthenticatedUser(requestUid, requestGeneration)) window.App?.showPopup?.('This chat couldn’t be deleted. Try again.');
        return;
      }
      requestStarted = true;
      // keepalive: a deletion whose Undo the closing tab let happen
      // (visibilitychange) still arrives.
      const res = request ? await request()
        : window.App?.connect?.chat?.(bookmarkId)
        ? await window.App.connect.fetch("/chats/" + encodeURIComponent(bookmarkId), { method: "DELETE", keepalive: true,
          headers: { "Authorization": "Bearer " + id_token } })
        : await fetch("/bookmark", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id_token, bookmarkId, ...(chatId ? { chatId } : {}) }),
          keepalive: true
        });
      const data = request ? {} : await res.json().catch(() => ({}));
      if (data.folder_kept) window.App?.showPopup?.("The chat is deleted. Its folder stays on your computer because there are files in it.");

      if (!res.ok) {
        restore();
        // A received 4xx proves that this request did not commit. A transport
        // failure or 5xx is ambiguous: the idempotent DELETE may already have
        // committed and only its response was lost. Keep the tombstone in that
        // case so queued/later saves cannot recreate the document.
        if (res.status >= 400 && res.status < 500) {
          deletedBookmarkKeys.delete(mutationKey);
          window.App.runRegistry?.unblockBookmarkMutation?.(bookmarkId);
          if (isCurrentAuthenticatedUser(requestUid, requestGeneration)) window.App?.showPopup?.('This chat couldn’t be deleted. Try again.');
        } else {
          if (isCurrentAuthenticatedUser(requestUid, requestGeneration)) window.App?.showPopup?.(
            "It’s not certain this chat was deleted. Delete it again or reload before you continue it."
          );
        }
        console.error("Error deleting bookmark:", data.detail);
        return;
      }

      // The user intent and server mutation remain valid after logout, but UI
      // from an old auth generation must not repaint a newly signed-in view.
      if (!isCurrentAuthenticatedUser(requestUid, requestGeneration)) return;

      // Lokales Array und DOM aktualisieren.
      window.bookmarksData = window.bookmarksData.filter(b => b.id !== bookmarkId);
      // A deleted chat's topic must not stay among the predicted examples.
      window.App.composerStarters?.refresh?.();
      forgetDeletedBookmark(bookmarkId, true);
      window.App.connectKept?.forget(bookmarkId);
      window.App.chatProjects?.left(bookmarkId);
      window.App.connectOutbox?.drop(bookmarkId);
      if (openedBookmarkId === bookmarkId) openedBookmarkId = null;
      (window.App.runRegistry?.list?.() || [])
        .filter(context => context.bookmark?.id === bookmarkId)
        .forEach(context => {
          if (window.App.runRegistry.isExecuting(context.runId)) {
            window.App.runRegistry.cancel(context.runId, "bookmark_deleted");
          }
          window.App.runRegistry.update(context.runId, current => {
            current.bookmark.deleted = true;
            current.bookmark.deleting = false;
            current.bookmark.latestMeta = null;
            current.bookmark.uiReady = true;
          }, { render: false, eventType: "persistence" });
        });
      const selectedBasis = window.App.runRegistry?.getSelectedConversationBasis?.();
      if (selectedBasis?.bookmarkId === bookmarkId) {
        window.App.runRegistry?.clearVisible?.({ unasked: true });
        window.clearResponseBoxes?.({ silent: true, keepInput: true, keepRunSelection: true });
      }
      window.App.composerDrafts?.drop(bookmarkId);
      document.querySelectorAll(`.bookmark[data-id="${bookmarkId}"]`).forEach(el => el.remove());
      // Only its own: the chat on screen may be another one, and its Share
      // is prepared once, when it opens.
      if (window.currentBookmarkShareResultContext?.bookmarkId === bookmarkId) {
        window.clearPreparedBookmarkShareResult?.();
      }
      trackAppEvent("app_bookmark_deleted");
    } catch (error) {
      restore();
      if (!requestStarted) {
        deletedBookmarkKeys.delete(mutationKey);
        window.App.runRegistry?.unblockBookmarkMutation?.(bookmarkId);
        if (isCurrentAuthenticatedUser(requestUid, requestGeneration)) window.App?.showPopup?.('This chat couldn’t be deleted. Try again.');
      } else {
        if (isCurrentAuthenticatedUser(requestUid, requestGeneration)) window.App?.showPopup?.(
          "It’s not certain this chat was deleted. Delete it again or reload before you continue it."
        );
      }
      console.error("Error in deleteBookmark:", error);
    }
  }, null, { allowStaleAuth: true }).finally(() => deletingBookmarks.delete(mutationKey));
  deletingBookmarks.set(mutationKey, deletion);
  return deletion;
}
window.deleteBookmark = deleteBookmark;

// Several chats (chat-select.js, which asked first): each goes through
// deleteBookmark's fence, and those whose turn it is at the same moment share
// one request. A chat that still has a run on this page goes alone: its
// deletion may have to name the chat (chatId).
function deleteBookmarks(bookmarkIds) {
  let waiting = null;
  const together = bookmarkId => {
    if (!waiting) {
      const batch = waiting = { ids: [] };
      batch.outcome = new Promise(resolve => setTimeout(resolve, 60)).then(() => {
        waiting = null;
        return window.App.chatSelect.send("delete", batch.ids);
      });
    }
    waiting.ids.push(bookmarkId);
    // A refusal may have come after the deletion: as uncertain as a 5xx. Only
    // of a computer that cannot be reached is it certain that nothing happened.
    return waiting.outcome.then(outcome => (outcome.done.has(bookmarkId) ? { ok: true, status: 200 }
      : { ok: false, status: window.App.connectArchive?.why([bookmarkId]) ? 409 : 500 }));
  };
  const running = new Set((window.App.runRegistry?.list?.() || []).map(context => context.bookmark?.id));
  if (bookmarkIds.includes(activeBookmarkId())) leaveDeletedChat();
  return Promise.allSettled(bookmarkIds.map(id => deleteBookmark(id,
    bookmarkIds.length > 1 && !running.has(id) ? { request: () => together(id) } : {})));
}

function updateBookmarkDOM(bookmark) {
  const row = document.querySelector(`.bookmark:not(.run-entry)[data-id="${bookmark.id}"]`);
  const label = row?.querySelector(":scope > p");
  if (label) label.textContent = bookmarkLabelText(bookmarkDisplayTitle(bookmark));
  const control = row?.querySelector(".bookmark-menu-button");
  if (control) labelBookmarkMenu(control, label?.textContent);
}

// ---- A chat row --------------------------------------------------------
// The title is the row's control (role="button", Enter or Space opens it);
// a pointer may press anywhere on the row. "…" opens a small menu with Pin,
// Rename, Move to project, Share, Download, Select, Settle and Delete; a deleted chat can be
// taken back for a few seconds, a settled one waits in the archive. One
// delegated listener serves every row, so a run row that turns into a saved
// one in place keeps working.
const BOOKMARK_MENU_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>';
const BOOKMARK_MENU_ITEMS = [
  ["pin", "Pin", "M12 16v5M8.5 3h7M10 3v5.5L6.5 13v3h11v-3L14 8.5V3"],
  ["rename", "Rename", "M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4"],
  // The project a chat stands in (chat-projects.js).
  ["move", "Move to project", "move"],
  ["unproject", "Remove from project", "remove"],
  // On a phone only: elsewhere a glyph in the chat says so (project-instructions.js).
  ["instructions", "Project instructions", "instructions"],
  // Where a pointer has the browser's own menu replaced (chat-address.js; Cmd or Ctrl and a middle click do it too).
  ["tab", "Open in a new tab", "M14 4h6v6M20 4l-8 8M10 5H5v14h14v-5"],
  ["share", "Share", "M12 15V4m-4 4 4-4 4 4M5 13v6h14v-6"],
  // The whole chat as a file (chat-download.js).
  ["download", "Download as Markdown", "M12 4v11m-4-4 4 4 4-4M5 13v6h14v-6"],
  // Several chats at once from here on (chat-select.js).
  ["select", "Select", "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z"],
  ["snooze", "Snooze chat", "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2"],
  // Done with it: out of the list, into the archive (settleBookmark).
  ["settle", "Settle", "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM8.5 12.3l2.4 2.4 4.6-4.9"],
  ["delete", "Delete", "M5 7h14M10 7V5h4v2m-6 0 1 12h6l1-12"],
];
const BOOKMARK_UNDO_MS = 5000;

// Share only offers a chat with a saved answer to share: a Consensus or
// an Agent answer (its turn, share-dialog.js), or a chat on the user's own
// computer (plan-share.js). A direct
// comparison has none and leaves Share out instead of opening a dialog that
// can only say no; so does a row whose chat is not in the list.
function bookmarkShareable(meta) {
  return meta?.has_consensus === true || Boolean(window.App?.connect?.chat?.(meta?.id));
}

function labelBookmarkMenu(control, title) {
  control.setAttribute("aria-label", title ? window.App.t("Chat options: {title}", { title }) : "Chat options");
  control.title = "More";
}

function setBookmarkTitleControl(label) {
  label.setAttribute("role", "button");
  label.tabIndex = 0;
  // A title the row cuts off is shown whole on a rest (tooltip.js).
  label.setAttribute("data-tooltip-overflow", "");
}

function createReadyBookmarkRow(bookmark, runId = null) {
  const div = document.createElement("div");
  div.className = "bookmark";
  div.dataset.id = bookmark.id;
  if (runId) div.dataset.runId = runId;
  // Die Frage kommt als freier Nutzertext und darf nie als HTML interpretiert
  // werden - deshalb textContent statt Template-Interpolation in innerHTML.
  const label = document.createElement("p");
  label.textContent = bookmarkLabelText(bookmarkDisplayTitle(bookmark));
  setBookmarkTitleControl(label);
  div.append(label, createBookmarkMenuButton(label.textContent));
  markBookmarkRow(div, label);
  // A chat whose deletion can still be taken back stays out of sight.
  if (undoableBookmarkDeletes.has(bookmark.id)) div.classList.add("is-undo-pending");
  return div;
}

function createBookmarkMenuButton(title) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "bookmark-menu-button";
  button.innerHTML = BOOKMARK_MENU_ICON;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  labelBookmarkMenu(button, title);
  return button;
}

// The row whose chat was already on screen when it was last clicked.
let bookmarkClickedOpen = null;
// The chat's row a pointer is on, if a click there opens the chat.
function openableRow(target) {
  if (target.closest(".bookmark-menu-button, .bookmark-settle-button, .bookmark-rename-input")) return null;
  const row = target.closest("#bookmarksContainer .bookmark");
  return row?.dataset.id && !row.matches(".run-entry, .is-pending, .is-deleting, .is-renaming") ? row : null;
}
document.addEventListener("pointerdown", event => {
  if (event.pointerType !== "mouse" || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const row = window.App.chatSelect?.active?.() ? null : openableRow(event.target);
  if (!row) return;
  // Found by its words: it opens at that message.
  const turnId = window.App.chatSearch?.hitOf(row)?.turn_id;
  bookmarkTurnWanted = turnId ? { bookmarkId: row.dataset.id, turnId } : null;
  loadBookmarkAhead(row.dataset.id);
});
document.addEventListener("click", event => {
  const container = document.getElementById("bookmarksContainer");
  if (!container?.contains(event.target)) return;
  const menuButton = event.target.closest(".bookmark-menu-button");
  if (menuButton) {
    event.stopPropagation();
    if (openBookmarkMenu?.button === menuButton) closeBookmarkMenu();
    else showBookmarkMenu(menuButton, { keyboard: event.detail === 0 });
    return;
  }
  const row = openableRow(event.target);
  if (!row || event.detail === 2) return;
  bookmarkClickedOpen = row.classList.contains("is-active") ? row : null;
  if (!window.App.chatSearch?.open(row.dataset.id)) window.openBookmark(row.dataset.id);
});
document.addEventListener("keydown", event => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const label = event.target.closest?.("#bookmarksContainer .bookmark:not(.run-entry, .is-pending) > p[role='button']");
  if (!label || label.closest(".is-renaming")) return;
  event.preventDefault();
  const id = label.parentElement.dataset.id;
  if (!window.App.chatSearch?.open(id)) window.openBookmark(id);
});

// A double click names the open chat, as in a list of files. On any other chat
// it only opens it: who opens by double click would type the next message into its name.
document.addEventListener("dblclick", event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || window.App.chatSelect?.active?.()) return;
  const row = window.matchMedia("(hover: hover) and (pointer: fine)").matches ? openableRow(event.target) : null;
  if (!row || row !== bookmarkClickedOpen) return;
  event.preventDefault();
  startBookmarkRename(row);
});

// The menu lives on <body>, so the list's scrolling and soft edge never cut
// it; it sits at the "…" it came from and closes like any menu: Escape, a
// press elsewhere, Tab, or the list scrolling away under it.
let openBookmarkMenu = null;
// What a chat's menu offers now, beside its row and in the iPhone app's open chat.
function bookmarkMenuRows(bookmarkId, task) {
  const meta = (window.bookmarksData || []).find(item => item.id === bookmarkId);
  const projects = window.App.chatProjects;
  const inProject = projects?.known?.(meta?.project_id) === true;
  const own = window.App?.connect?.chat?.(bookmarkId);
  const rows = BOOKMARK_MENU_ITEMS.filter(([action]) => {
    if (own && !["pin", "rename", "tab", "share", "move", "unproject", "instructions", "download", "select", "settle", "delete"].includes(action)) return false;
    switch (action) {
      case "tab": return Boolean(window.App.chatAddress) && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
      case "share": return bookmarkShareable(meta);
      case "snooze": return window.App.chatSnooze?.canSet(meta, task) === true;
      case "settle": return canSettle(bookmarkId);
      case "select": return Boolean(projects && meta);
      case "move": return Boolean(projects && meta) && projects.choices().some(project => project.id !== meta.project_id);
      case "download": return Boolean(meta);
      case "unproject": return Boolean(projects && meta) && inProject;
      case "instructions": return inProject && projects.hasInstructions(meta.project_id) && window.App.popover?.phone?.() === true;
      default: return true;
    }
  });
  return { meta, rows };
}
// `row`: whose menu it is where the control stands elsewhere, at the chat's name over the chat (chat-title.js).
// `rename` then takes the place of the field in the list, which may be closed.
function showBookmarkMenu(button, { keyboard = false, row = button.closest(".bookmark"), rename = null } = {}) {
  closeBookmarkMenu();
  // A menu still on its way out gives way to the new one at once.
  document.querySelectorAll(".bookmark-menu.is-leaving").forEach(menu => menu.remove());
  if (!row?.dataset.id) return;
  const away = !row.contains(button);
  const menu = document.createElement("div");
  menu.className = "bookmark-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", button.getAttribute("aria-label") || "Chat options");
  const { meta, rows } = bookmarkMenuRows(row.dataset.id, row.dataset.task);
  const projects = window.App.chatProjects;
  // On a phone the menu lies over the row it belongs to: there it says which
  // (overlays.css shows it in the sheet only). Its own name says it aloud.
  const name = document.createElement("p");
  name.className = "bookmark-menu-name";
  name.setAttribute("aria-hidden", "true");
  name.setAttribute("translate", "no");
  name.dataset.i18nSkip = "";
  name.textContent = row.querySelector(":scope > p")?.textContent || "";
  if (name.textContent) menu.append(name);
  for (const [action, label, glyph] of rows) {
    // It marks rows of the list.
    if (action === "select" && away) continue;
    const path = projects?.icons?.[glyph] || (glyph === "instructions" ? window.App.projectInstructions?.icon : glyph);
    const item = document.createElement("button");
    item.type = "button";
    item.className = `bookmark-menu-item${action === "delete" ? " is-destructive" : ""}`;
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    item.dataset.action = action;
    item.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
    const text = document.createElement("span");
    text.textContent = action === "pin" && meta?.pinned === true ? "Unpin" : label;
    item.append(text);
    menu.append(item);
  }
  // One of the app's popovers: it closes any other menu and comes out of
  // its "…" (App.popover, overlays.css), and leaves the same way.
  window.App.popover?.register(menu, { close: () => closeBookmarkMenu() });
  window.App.popover?.opened(menu, { trigger: button });
  document.body.append(menu);
  const bounds = button.getBoundingClientRect();
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const below = bounds.bottom + 4 + height <= window.innerHeight - 8;
  menu.style.left = `${Math.max(8, Math.min(away ? bounds.left : bounds.right - width, window.innerWidth - width - 8))}px`;
  menu.style.top = `${below ? bounds.bottom + 4 : Math.max(8, bounds.top - 4 - height)}px`;
  menu.classList.toggle("opens-up", !below);
  button.setAttribute("aria-expanded", "true");
  if (!away) row.classList.add("has-menu");
  openBookmarkMenu = { menu, button, row };
  // Read at every key: "Move to project" fills the menu anew (chat-projects.js).
  const menuItems = () => [...menu.querySelectorAll(".bookmark-menu-item")];
  window.App.popover?.menuKeys?.(menu, { items: menuItems, close: options => closeBookmarkMenu(options), opener: button });
  menu.addEventListener("click", event => {
    const item = event.target.closest(".bookmark-menu-item");
    if (!item) return;
    event.stopPropagation();
    const bookmarkId = row.dataset.id;
    // The same menu turns into the list of projects.
    if (item.dataset.action === "move") {
      projects?.showPicker?.({ menu, button, row, ids: [row.dataset.id], keyboard: event.detail === 0,
        close: options => closeBookmarkMenu(options) });
      return;
    }
    // Rename takes the focus into its field; Settle and Delete take the row
    // away and hand it to their Undo.
    closeBookmarkMenu({ focus: !["rename", "settle", "delete"].includes(item.dataset.action) });
    if (item.dataset.action === "rename") (rename || startBookmarkRename)(row);
    // A click without a pointer (detail 0) came from the keyboard.
    else runBookmarkAction(item.dataset.action, bookmarkId, { trigger: button, keyboard: event.detail === 0 });
  });
  // Keyboard users land on the first item; after a pointer press the menu
  // itself holds focus, so the arrow keys still reach the items.
  menu.tabIndex = -1;
  if (keyboard) menuItems()[0]?.focus({ preventScroll: true });
  else menu.focus({ preventScroll: true });
}
function runBookmarkAction(action, bookmarkId, { trigger = null, keyboard = false } = {}) {
  const meta = (window.bookmarksData || []).find(item => item.id === bookmarkId);
  switch (action) {
    case "pin": pinBookmark(bookmarkId, meta?.pinned !== true); break;
    case "unproject": window.App.chatProjects?.move?.(bookmarkId, null, { keyboard }); break;
    case "instructions": window.App.projectInstructions?.open(meta?.project_id, { opener: trigger }); break;
    case "tab": window.App.chatAddress.openTab(bookmarkId); break;
    case "share": shareBookmark(bookmarkId); break;
    case "download": window.App.chatDownload?.save(bookmarkId); break;
    case "select": window.App.chatSelect?.start(bookmarkId); break;
    case "snooze": window.App.chatSnooze.open(bookmarkId, trigger, keyboard); break;
    case "settle": settleBookmarks([bookmarkId], { keyboard }); break;
    case "delete": deleteBookmarkRow(bookmarkId, { trigger, keyboard }); break;
  }
}
function deleteBookmarkRow(bookmarkId, { trigger = null, keyboard = false } = {}) {
  if (window.App?.connect?.chat?.(bookmarkId)) deletePlanChat(bookmarkId, trigger);
  else deleteBookmarkWithUndo(bookmarkId, { keyboard });
}
// Only `full` can be triggered by distance. A Delete that needs confirmation
// keeps its row in sight behind the question.
window.App.chatRow = Object.freeze({
  // The menu of a chat's row, at a control outside the list.
  menu(bookmarkId, button, options = {}) {
    if (openBookmarkMenu?.button === button) { closeBookmarkMenu(); return; }
    const row = document.querySelector(`#bookmarksContainer .bookmark[data-id="${CSS.escape(bookmarkId)}"]`);
    if (row) showBookmarkMenu(button, { ...options, row });
  },
  rename(bookmarkId, value) {
    const label = document.querySelector(`#bookmarksContainer .bookmark[data-id="${CSS.escape(bookmarkId)}"] > p`);
    saveBookmarkName(label, bookmarkId, value);
  },
  // The open chat's menu in the iPhone app (native-chat.js).
  offers(bookmarkId) {
    const { meta, rows } = bookmarkMenuRows(bookmarkId);
    if (!meta) return null;
    return { name: bookmarkLabelText(bookmarkDisplayTitle(meta)), project: meta.project_id || "", pinned: meta.pinned === true,
      actions: rows.map(([action]) => action).filter(action => action !== "select"),
      run: (action, options) => runBookmarkAction(action, bookmarkId, options) };
  },
  actions(bookmarkId, trigger = null) {
    const meta = (window.bookmarksData || []).find(item => item.id === bookmarkId);
    if (!meta) return [];
    const pinned = meta.pinned === true;
    const glyph = Object.fromEntries(BOOKMARK_MENU_ITEMS.map(([action, , path]) => [action, path]));
    return [
      { action: "pin", label: pinned ? "Unpin" : "Pin", path: glyph.pin, run: () => pinBookmark(bookmarkId, !pinned) },
      { action: "delete", label: "Delete", path: glyph.delete,
        leaves: !window.App.connect?.chat?.(bookmarkId) && Boolean(window.App.undoNotice?.show),
        run: () => deleteBookmarkRow(bookmarkId, { trigger }) },
      ...(canSettle(bookmarkId) ? [{ action: "settle", label: "Settle", path: glyph.settle, full: true, run: () => settleBookmarks([bookmarkId]) }] : []),
    ];
  },
});
function closeBookmarkMenu({ focus = false } = {}) {
  if (!openBookmarkMenu) return;
  const { menu, button, row } = openBookmarkMenu;
  openBookmarkMenu = null;
  if (window.App.popover) {
    window.App.popover.leave(menu, () => {
      window.App.popover.unregister(menu);
      menu.remove();
    });
  } else menu.remove();
  button.setAttribute("aria-expanded", "false");
  row.classList.remove("has-menu");
  if (focus && button.isConnected) button.focus({ preventScroll: true });
}
document.addEventListener("pointerdown", event => {
  if (openBookmarkMenu && !openBookmarkMenu.menu.contains(event.target) && !openBookmarkMenu.button.contains(event.target)) {
    closeBookmarkMenu();
  }
}, true);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && openBookmarkMenu && !openBookmarkMenu.menu.contains(event.target)) closeBookmarkMenu({ focus: true });
});
window.addEventListener("resize", () => closeBookmarkMenu(), { passive: true });
document.addEventListener("scroll", event => {
  if (openBookmarkMenu && event.target instanceof Element && event.target.contains(openBookmarkMenu.row)) closeBookmarkMenu();
}, { passive: true, capture: true });

// Rename in place: the title becomes a field of the same size; Enter or
// leaving it saves, Escape keeps the old name.
function startBookmarkRename(row) {
  const label = row.querySelector(":scope > p");
  const bookmarkId = row.dataset.id;
  if (!label || !bookmarkId || row.classList.contains("is-renaming")) return;
  const previous = label.textContent;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "bookmark-rename-input";
  input.value = previous;
  input.maxLength = 120;
  input.setAttribute("aria-label", "Chat name");
  input.autocomplete = "off";
  input.spellcheck = false;
  row.classList.add("is-renaming");
  label.hidden = true;
  label.after(input);
  input.focus({ preventScroll: true });
  input.select();
  let finished = false;
  const finish = save => {
    if (finished) return;
    finished = true;
    const value = input.value.replace(/\s+/g, " ").trim();
    input.remove();
    label.hidden = false;
    row.classList.remove("is-renaming");
    if (document.activeElement === document.body || !document.activeElement) label.focus({ preventScroll: true });
    if (!save || !value || value === previous) return;
    saveBookmarkName(label, bookmarkId, value);
  };
  input.addEventListener("keydown", event => {
    event.stopPropagation();
    if (window.App.isComposingKey(event)) return;
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    else if (event.key === "Escape") { event.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
}

// The new name stands there at once; a refusal puts the old one back.
// A chat of a project has no `label` in the list.
function saveBookmarkName(label, bookmarkId, value) {
  const previous = label?.textContent;
  if (label) label.textContent = bookmarkLabelText(value);
  renameBookmark(bookmarkId, value).then(named => {
    if (named) applyBookmarkTitle(named, "user");
  }).catch(error => {
    console.warn("Bookmark rename failed:", error);
    if (label?.isConnected && label.textContent === bookmarkLabelText(value)) label.textContent = previous;
    window.App?.showPopup?.("This chat couldn’t be renamed. Try again.");
  });
}

async function renameBookmark(bookmarkId, title) {
  const user = auth.currentUser;
  if (!user) throw new Error("Authentication required");
  const requestUid = user.uid, generation = authState.generation;
  const idToken = await user.getIdToken(false);
  if (!isCurrentAuthenticatedUser(requestUid, generation)) return null;
  // A chat of the user's own plan is asked for at their computer (connect.js).
  const request = ["/bookmarks/" + encodeURIComponent(bookmarkId) + "/title", {
    method: "PATCH",
    headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
    body: JSON.stringify({ title })
  }];
  const response = await (window.App?.connect?.fetch?.(...request) ?? fetch(...request));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Rename failed (${response.status})`);
  if (!isCurrentAuthenticatedUser(requestUid, generation)) return null;
  patchCachedBookmark(bookmarkId, { title: String(data.bookmark?.title || title), title_source: "user" });
  return data.bookmark || null;
}

// Pin moves the chat to the top of the list at once (chat-list.js); the
// server keeps it there for the next visit. A refusal puts it back.
async function pinBookmark(bookmarkId, pinned) {
  const user = auth.currentUser;
  const entry = (window.bookmarksData || []).find(item => item.id === bookmarkId);
  if (!user || !entry) return;
  const before = { pinned: entry.pinned === true, pinned_at: entry.pinned_at || null };
  Object.assign(entry, { pinned, pinned_at: pinned ? new Date().toISOString() : null });
  window.App.chatList?.sync?.();
  const requestUid = user.uid, generation = authState.generation;
  const settled = changingBookmarks([bookmarkId]);
  try {
    const idToken = await user.getIdToken(false);
    if (!isCurrentAuthenticatedUser(requestUid, generation)) return;
    // A chat of the user's own plan is asked for at their computer (connect.js).
    const request = ["/bookmarks/" + encodeURIComponent(bookmarkId) + "/pin", {
      method: "PATCH",
      headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
      body: JSON.stringify({ pinned })
    }];
    const response = await (window.App?.connect?.fetch?.(...request) ?? fetch(...request));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || `Pin failed (${response.status})`);
    if (!isCurrentAuthenticatedUser(requestUid, generation)) return;
    if (data.bookmark) Object.assign(entry, { pinned: data.bookmark.pinned === true, pinned_at: data.bookmark.pinned_at || null });
  } catch (error) {
    console.warn("Bookmark pin failed:", error);
    if (!isCurrentAuthenticatedUser(requestUid, generation)) return;
    Object.assign(entry, before);
    window.App?.showPopup?.(pinned ? "This chat couldn’t be pinned. Try again." : "This chat couldn’t be unpinned. Try again.");
  } finally {
    settled();
  }
  window.App.chatList?.sync?.();
}

// ---- What another tab or device did (account-line.js) -----------------------
// A chat this page is changing itself: the word of it waits for the answer, so
// that an older one never puts the row back for a moment.
const bookmarksInChange = new Map();
const heldBookmarkChanges = new Map();
function changingBookmarks(ids) {
  if (bookmarksLoading) ids.forEach(id => bookmarksLoading.changed.add(id));
  ids.forEach(id => bookmarksInChange.set(id, (bookmarksInChange.get(id) || 0) + 1));
  return () => ids.forEach(id => {
    const left = bookmarksInChange.get(id) - 1;
    if (left > 0) { bookmarksInChange.set(id, left); return; }
    bookmarksInChange.delete(id);
    const held = heldBookmarkChanges.get(id);
    heldBookmarkChanges.delete(id);
    // After whoever asked has taken the answer over.
    if (held) setTimeout(() => takeBookmarkChange(held));
  });
}
// Chats that leave the list or come back to it (sidebar-glide.js).
function glideRows(change) {
  const changed = () => { change(); window.App.chatList?.sync?.(); };
  if (window.App.sidebarGlide) window.App.sidebarGlide.run(changed, { rows: true });
  else changed();
}
function takeBookmarksOffList(ids) {
  const rows = [...document.querySelectorAll("#bookmarksContainer .bookmark:not(.run-entry)[data-id]")]
    .filter(row => ids.includes(row.dataset.id));
  window.bookmarksData = (window.bookmarksData || []).filter(item => !ids.includes(item.id));
  glideRows(() => rows.forEach(row => row.remove()));
  return rows;
}
const listTime = meta => window.App.chatList?.toTime?.(meta?.timestamp) ?? 0;
function takeBookmarkChange(bookmark) {
  const { id } = bookmark;
  if (!bookmarksLoaded || !bookmarkWriteAllowed(sessionUid(), id) || undoableBookmarkDeletes.has(id) || settlingBookmarks.has(id)) return;
  if (bookmarksInChange.has(id)) { heldBookmarkChanges.set(id, bookmark); return; }
  const known = (window.bookmarksData || []).find(item => item.id === id);
  // A new chat of this page's own: its run brings the row (finalizeRun). Its
  // name can come while the first answer is still written.
  if (!known && window.App.runRegistry?.list?.().some(run => run.bookmark?.id === id && !run.bookmark.uiReady)) {
    if (bookmark.title_source) applyBookmarkTitle(bookmark, bookmark.title_source);
    return;
  }
  // The cursor covers hidden archived rows as well. A restore at the boundary
  // will never be in the next page. Include timestamp ties and deduplicate by id.
  if (!known && !bookmarksLoading && !bookmark.archived && bookmarksNextCursor && bookmarksThrough !== null
      && bookmark.pinned !== true && !bookmark.news && !bookmark.snooze_until && !bookmark.questions && listTime(bookmark) < bookmarksThrough) return;
  if (bookmarksLoading) bookmarksLoading.changed.add(id);
  if (bookmark.archived === true) {
    // Whoever reads it here goes on reading: the archive opens it as well.
    window.App.inbox?.keep([bookmark]);
    if (known) takeBookmarksOffList([id]);
    window.App.chatList?.sync?.();
    return;
  }
  if (known && bookmark.title_source && bookmarkDisplayTitle(bookmark) !== bookmarkDisplayTitle(known)) {
    applyBookmarkTitle(bookmark, bookmark.title_source);
    patchCachedBookmark(id, { title: bookmark.title, title_source: bookmark.title_source });
  }
  if (!known || listTime(known) !== listTime(bookmark)) noteBookmarkChange(id);
  addListRows([bookmark]);
}
// Deleted on another page. A run of this page that works in it ends by itself.
function dropBookmarkElsewhere(bookmarkId) {
  if (!bookmarkWriteAllowed(sessionUid(), bookmarkId)) return;
  undoableBookmarkDeletes.get(bookmarkId)?.notice?.settle?.();
  if (!bookmarkRunExecuting(bookmarkId)) takeBookmarksOffList([bookmarkId]);
  dropGoneBookmark(bookmarkId);
  window.App.chatList?.sync?.();
}
// The server cannot say what changed while this page was away: its first page
// is read once more, and only what differs is touched. Resolves to null when it
// could not be read, else to whether the chat on screen has a new answer.
async function compareBookmarks(shownId = "") {
  const user = auth.currentUser;
  if (!user || !bookmarksLoaded) return { shownChanged: false };
  const uid = user.uid, generation = authState.generation;
  const asked = new Map((window.bookmarksData || []).map(meta => [meta.id, meta]));
  let data;
  try {
    const answer = await requestBookmarkPage(await user.getIdToken(false));
    if (!answer.response.ok) return null;
    data = answer.data;
  } catch (_) {
    return null;
  }
  if (!isCurrentAuthenticatedUser(uid, generation)) return { shownChanged: false };
  if (Array.isArray(data.projects)) window.App.chatProjects?.renew?.(data.projects, { placed: data.plan_chats });
  const page = data.bookmarks || [];
  const rows = [...(data.pinned || []), ...(data.inbox || []), ...page];
  window.App.inbox?.keep(data.settled);
  const named = new Map(rows.map(row => [row.id, row]));
  // Everything newer than the page's last chat stands on it, or left the list.
  const oldest = !data.next_cursor ? -Infinity : page.length ? listTime(page.at(-1)) : Infinity;
  const gone = (window.bookmarksData || []).filter(meta => asked.get(meta.id) === meta && !named.has(meta.id)
    && !window.App.connect?.chat?.(meta.id) && !bookmarkRunExecuting(meta.id)
    && (meta.pinned === true || listTime(meta) > oldest)).map(meta => meta.id);
  const before = asked.get(shownId), now = named.get(shownId);
  const shownChanged = Boolean(shownId) && !window.App.connect?.chat?.(shownId)
    && (gone.includes(shownId) || Boolean(before && now && listTime(before) !== listTime(now)));
  if (gone.length) takeBookmarksOffList(gone);
  rows.filter(row => JSON.stringify(bookmarkMeta(row)) !== JSON.stringify(asked.get(row.id))).forEach(takeBookmarkChange);
  window.App.chatList?.sync?.();
  return { shownChanged };
}
// Heard from here on (account-line.js), from the position the first page was
// read at.
function followAccount(uid) {
  window.App.accountLineFrom = { uid, changes: bookmarksReadAt };
  window.App.accountLine?.begin(uid, bookmarksReadAt);
  window.App.later?.load?.("account-line", { quiet: true });
}

// A chat whose run is still going is not done yet, and its answer would
// bring it straight back (persistence_guard._reopen_settled): no Settle.
function bookmarkRunExecuting(bookmarkId) {
  const registry = window.App.runRegistry;
  return (registry?.list?.() || []).some(context => context.bookmark?.id === bookmarkId
    && registry.isExecuting?.(context.runId));
}

// The same answer for the menu, the check beside it (chat-settle.js) and the
// command: a chat of this list, at rest here and on its computer.
function canSettle(bookmarkId) {
  return (window.bookmarksData || []).some(item => item.id === bookmarkId) && !settlingBookmarks.has(bookmarkId)
    && !bookmarkRunExecuting(bookmarkId)
    && !["running", "queued", "asking"].includes(window.App.connectTasks?.get?.(bookmarkId)?.state)
    && (!window.App.connect?.chat?.(bookmarkId) || window.App.connectArchive?.can(bookmarkId) === true);
}

async function sendBookmarkArchived(bookmarkId, archived) {
  const user = auth.currentUser;
  if (!user) throw Object.assign(new Error("Authentication required"), { stale: true });
  const requestUid = user.uid, generation = authState.generation;
  const idToken = await user.getIdToken(false);
  if (!isCurrentAuthenticatedUser(requestUid, generation)) throw Object.assign(new Error("Account changed"), { stale: true });
  const request = ["/bookmarks/" + encodeURIComponent(bookmarkId) + "/archive", {
    method: "PATCH",
    headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
    body: JSON.stringify({ archived })
  }];
  const response = await (window.App?.connect?.fetch?.(...request) ?? fetch(...request));
  const data = await response.json().catch(() => ({}));
  if (!isCurrentAuthenticatedUser(requestUid, generation)) throw Object.assign(new Error("Account changed"), { stale: true });
  if (!response.ok || !data.bookmark) {
    throw Object.assign(new Error(data.detail || `Archive failed (${response.status})`), { status: response.status });
  }
  return data.bookmark;
}

// The same for one chat or several: resolves with {missing, failed} (Sets of
// ids), throws for another account ({stale}).
async function sendArchived(ids, archived) {
  if (ids.length > 1) return window.App.chatSelect.send(archived ? "archive" : "unarchive", ids);
  const outcome = { missing: new Set(), failed: new Set() };
  try {
    await sendBookmarkArchived(ids[0], archived);
  } catch (error) {
    if (error.stale) throw error;
    console.warn("Bookmark archive failed:", error);
    // Gone meanwhile (deleted in another tab): nothing to put back.
    outcome[error.status === 404 ? "missing" : "failed"].add(ids[0]);
  }
  return outcome;
}

// Settle: the chats are done. They leave the list for the archive ("Archived
// chats" in the account menu, chat-archive.js), where they can still be
// found, opened and unarchived; "Chat settled · Undo" takes them back at
// once. Unlike Delete nothing waits for the Undo: the archive keeps
// everything. A chat on screen is left, as after Delete.
const settlingBookmarks = new Set();
// One chat after the other is still one line with one Undo: what the line on
// screen takes back.
let settledLately = null;
// ``stay``: the focus goes on through the list instead of to the Undo.
async function settleBookmarks(bookmarkIds, { keyboard = false, stay = false } = {}) {
  const entries = (window.bookmarksData || []).filter(item => bookmarkIds.includes(item.id)
    && !settlingBookmarks.has(item.id) && !bookmarkRunExecuting(item.id));
  if (!auth.currentUser || !entries.length) return;
  const ids = entries.map(item => item.id);
  ids.forEach(id => settlingBookmarks.add(id));
  const openId = takeBookmarksOffList(ids).find(row => row.classList.contains("is-loading"))?.dataset.id
    || ids.find(id => id === activeBookmarkId()) || "";
  if (openId) leaveDeletedChat();
  const left = window.App.runRegistry?.intent?.();
  window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "");
  let outcome = null;
  try {
    outcome = await sendArchived(ids, true);
  } catch (_) {
    return;
  } finally {
    ids.forEach(id => settlingBookmarks.delete(id));
  }
  const settled = entries.filter(item => !outcome.failed.has(item.id) && !outcome.missing.has(item.id));
  window.App.archiveCount?.mark(settled.map(item => item.id), true);
  window.App.inbox?.keep(settled);
  let trouble = "";
  if (outcome.failed.size) {
    returnSettledBookmarks(entries.filter(item => outcome.failed.has(item.id)), { reopen: openId, since: left, unasked: true });
    trouble = window.App.connectArchive?.why([...outcome.failed]) || (ids.length === 1 ? "This chat couldn’t be settled. Try again."
      : settled.length ? "Some chats couldn’t be settled. Try again." : "These chats couldn’t be settled. Try again.");
    if (!settled.length) {
      window.App?.showPopup?.(trouble);
      return;
    }
  }
  if (!settled.length) {
    window.App?.showPopup?.(ids.length === 1 ? "This chat no longer exists." : "These chats no longer exist.");
    return;
  }
  trackAppEvent("app_bookmark_settled", { count: settled.length });
  // Those that join a message still standing are named as it began.
  const named = window.App.inbox?.landed?.({ again: Boolean(settledLately) }) || settledLately?.named === true;
  const lately = settledLately = { entries: [...(settledLately?.entries || []), ...settled], reopen: openId || settledLately?.reopen || "", named };
  const n = lately.entries.length;
  const over = () => { if (settledLately === lately) settledLately = null; };
  const notice = window.App.toast?.({
    key: "settled",
    onExpire: over,
    // Those that stayed are named, and the Undo is for the others.
    ...(trouble ? { tone: "error" } : {}),
    message: trouble || (named ? (n > 1 ? window.App.t("{n} chats now in All chats", { n }) : "Now in All chats")
      : (n > 1 ? window.App.t("{n} chats settled", { n }) : "Chat settled")),
    action: { label: "Undo", onAction: () => { over(); return undoSettle(lately.entries, { reopen: lately.reopen, keyboard }); } },
  });
  if (keyboard && !stay) notice?.focusAction?.();
}

async function undoSettle(entries, options) {
  const since = window.App.runRegistry?.intent?.();
  let outcome = null;
  try {
    outcome = await sendArchived(entries.map(item => item.id), false);
  } catch (_) {
    return;
  }
  const back = entries.filter(item => !outcome.failed.has(item.id) && !outcome.missing.has(item.id));
  // One deleted meanwhile is not in the archive either.
  window.App.archiveCount?.mark(entries.filter(item => !outcome.failed.has(item.id)).map(item => item.id), false);
  if (back.length) returnSettledBookmarks(back, { ...options, since });
  if (back.length < entries.length) {
    window.App?.showPopup?.(window.App.connectArchive?.why([...outcome.failed]) || (entries.length === 1 ? "This chat couldn’t be unarchived. Try again."
      : "Some chats couldn’t be unarchived. You’ll find them under Archived chats."));
  }
}

// Chats back in the list where their pin, project and date put them
// (chat-list.js), and the one Settle had left (``reopen``) on screen again,
// unless something else was chosen since then.
function returnSettledBookmarks(metas, { reopen = "", keyboard = false, since, unasked = false } = {}) {
  glideRows(() => addListRows(metas));
  if (metas.some(meta => meta.id === reopen) && since === window.App.runRegistry?.intent?.()
      && !window.App.runRegistry?.visible?.() && document.body.classList.contains("is-hero")) {
    window.openBookmark(reopen, { unasked });
  }
  if (keyboard) {
    document.querySelector(`#bookmarksContainer .bookmark[data-id="${metas[0].id}"] .bookmark-menu-button`)?.focus({ preventScroll: true });
  }
}

// The archive's Unarchive: resolves with the chat's list entry, null for
// another account, and throws when the server refused (status 404: the chat
// is gone).
async function unarchiveBookmark(bookmarkId) {
  const requestUid = auth.currentUser?.uid || null, generation = authState.generation;
  const bookmark = await sendBookmarkArchived(bookmarkId, false);
  if (!isCurrentAuthenticatedUser(requestUid, generation)) return null;
  window.App.archiveCount?.mark([bookmarkId], false);
  const meta = bookmarkMeta(bookmark);
  returnSettledBookmarks([meta]);
  return meta;
}

// Share works on the chat on screen: it opens first (at once when it was
// seen a moment ago), then the share dialog.
async function shareBookmark(bookmarkId) {
  await window.openBookmark(bookmarkId);
  // Another chat was chosen while this one opened or was checked.
  if (activeBookmarkId() !== bookmarkId || window.App.runRegistry?.awaited?.()) return;
  if (window.App?.connect?.chat?.(bookmarkId)) { window.App.answerShare?.newest(); return; }
  // A chat whose Agent run is on screen opens no saved view to prepare:
  // Share takes the answer of that run, by its turn (share-dialog.js).
  const run = window.App.runRegistry?.visible?.();
  if (run?.bookmark?.id === bookmarkId && run.config?.executionMode === "agent") {
    window.App.answerShare?.open({ chatId: run.metadata?.chatId, turnId: run.consensus?.completedTurn?.id });
    return;
  }
  window.openShareDialog?.();
}

// A deleted chat leaves the list at once and "Chat deleted · Undo" offers
// it back for a few seconds; only then is it deleted on the server. Nothing
// is fenced or cancelled while it can still come back. A new run, a hidden
// page or signing out deletes it at once, so the chat limit and the page
// lifetime never hold it back.
const undoableBookmarkDeletes = new Map();
function collapseBookmarkRow(row) {
  const done = () => { row.classList.add("is-undo-pending"); row.style.removeProperty("overflow"); };
  // The iPhone tray has already cleared the screen. Only the gap remains.
  if (row.dataset.swipe === "out") { glideRows(done); return; }
  if (!row.animate || matchMedia("(prefers-reduced-motion: reduce)").matches || !row.getClientRects().length) { done(); return; }
  const height = row.getBoundingClientRect().height;
  const style = getComputedStyle(row);
  row.style.overflow = "hidden";
  const animation = row.animate([
    { height: `${height}px`, minHeight: "0px", opacity: 1, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom, marginBottom: style.marginBottom },
    { height: "0px", minHeight: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", marginBottom: "0px" }
  ], { duration: window.App?.motion?.ms?.("state") ?? 200, easing: window.App?.motion?.ease?.("out") ?? "ease-out" });
  animation.onfinish = done;
  row._collapse = animation;
}
function expandBookmarkRow(row) {
  row._collapse?.cancel();
  row._collapse = null;
  row.classList.remove("is-undo-pending");
  row.style.removeProperty("overflow");
  insertBookmarkRowSoftly(row);
}
// A row that joins the list opens its place instead of pushing the rows
// below by a whole row in one frame.
function insertBookmarkRowSoftly(row) {
  if (!row.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // Measured in the frame the row first shows in, after everything else the
  // send wrote: read at once, it forced the half-built thread's layout in
  // the middle of the click.
  requestAnimationFrame(() => {
    if (!row.isConnected || !row.getClientRects().length) return;
    const height = row.getBoundingClientRect().height;
    if (!height) return;
    const style = getComputedStyle(row);
    row.animate([
      { height: "0px", minHeight: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", overflow: "hidden" },
      { height: `${height}px`, minHeight: "0px", opacity: 1, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom, overflow: "hidden" }
    ], { duration: window.App?.motion?.ms?.("state") ?? 200, easing: window.App?.motion?.ease?.("out") ?? "cubic-bezier(.22, 1, .36, 1)" });
  });
}
function leaveDeletedChat({ unasked = false } = {}) {
  window.App.runRegistry?.clearVisible?.({ unasked });
  window.clearResponseBoxes?.({ silent: true, keepInput: true, keepRunSelection: true });
  window.App?.setAppTitle?.();
  window.App?.setThreadQuestion?.("");
  // A pending choice still has its loading view. giveViewBack handles a failure.
  if (unasked && window.App.runRegistry?.opening?.()) return;
  const enterHero = () => { document.body.classList.add("is-hero"); window.syncHeroResponseAccess?.(); };
  if (window.App?.glideComposer) window.App.glideComposer(enterHero);
  else enterHero();
}
function deleteBookmarkWithUndo(bookmarkId, { keyboard = false } = {}) {
  if (!auth.currentUser || !bookmarkId || undoableBookmarkDeletes.has(bookmarkId)) return;
  if (!window.App?.undoNotice?.show) { deleteBookmark(bookmarkId); return; }
  const rows = [...document.querySelectorAll(`#bookmarksContainer .bookmark[data-id="${bookmarkId}"]`)];
  // A chat still loading (its row clicked a moment ago) is the one on screen
  // too: its load is dropped, so it never opens under "Chat deleted · Undo"
  // and empties the view once the deletion is sent.
  const loading = rows.some(row => row.classList.contains("is-loading"));
  const wasOpen = loading || activeBookmarkId() === bookmarkId;
  const entry = { promise: null };
  undoableBookmarkDeletes.set(bookmarkId, entry);
  rows.forEach(collapseBookmarkRow);
  if (wasOpen) leaveDeletedChat();
  window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "");
  entry.notice = window.App.undoNotice.show({
    text: "Chat deleted",
    actionLabel: "Undo",
    duration: BOOKMARK_UNDO_MS,
    onAction() {
      undoableBookmarkDeletes.delete(bookmarkId);
      document.querySelectorAll(`#bookmarksContainer .bookmark[data-id="${bookmarkId}"]`).forEach(expandBookmarkRow);
      window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "");
      if (wasOpen && !window.App.runRegistry?.visible?.() && document.body.classList.contains("is-hero")) window.openBookmark(bookmarkId);
      // Back where the keyboard was: the restored chat's menu button.
      if (keyboard) document.querySelector(`#bookmarksContainer .bookmark[data-id="${bookmarkId}"] .bookmark-menu-button`)?.focus({ preventScroll: true });
    },
    onExpire() {
      undoableBookmarkDeletes.delete(bookmarkId);
      entry.promise = deleteBookmark(bookmarkId);
    },
  });
  // The menu closed without handing focus back: a keyboard reader would
  // never reach Undo in its few seconds.
  if (keyboard) entry.notice?.focusAction?.();
}
// A chat on the user's computer is asked about first: nothing at consens could
// bring it back, and what it leaves there is worth knowing.
async function deletePlanChat(bookmarkId, trigger) {
  const computer = window.App.connect?.chatComputer?.(bookmarkId) || "";
  const agreed = await window.App.confirm({ title: "Delete this chat?", danger: true, confirmLabel: "Delete chat",
    body: window.App.t(window.App.connect?.project?.(bookmarkId)?.tree
      ? "It is deleted from {computer}. Commits of its worktree stay on their branch in your project. Files nobody has committed are kept there."
      : "It is deleted from {computer}. Files the chat made stay in its folder there.", { computer }) });
  if (!agreed) { trigger?.focus?.({ preventScroll: true }); return; }
  if (activeBookmarkId() === bookmarkId) leaveDeletedChat();
  deleteBookmark(bookmarkId);
}
// Settles every deletion still waiting for its Undo; resolves once each was sent.
function settleUndoableBookmarkDeletes() {
  const entries = [...undoableBookmarkDeletes.values()];
  entries.forEach(entry => entry.notice?.settle());
  return Promise.allSettled(entries.map(entry => entry.promise).filter(Boolean));
}
window.addEventListener("consensio:run-registry-change", event => {
  if (event.detail?.type === "created" && undoableBookmarkDeletes.size) settleUndoableBookmarkDeletes();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && undoableBookmarkDeletes.size) settleUndoableBookmarkDeletes();
});

function replacePendingBookmarkWithReady(bookmark, runId = null) {
  if (!bookmark?.id) return;
  const row = runId
    ? document.querySelector(`.bookmark.run-entry[data-run-id="${runId}"]`)
    : document.querySelector(`.bookmark[data-id="${bookmark.id}"]`);
  if (row?.classList.contains("run-entry")) { settleRunRow(row, bookmark, runId); return; }
  const readyRow = createReadyBookmarkRow(bookmark, runId);
  if (row) row.replaceWith(readyRow);
  else {
    document.getElementById("bookmarksContainer")?.prepend(readyRow);
    insertBookmarkRowSoftly(readyRow);
  }
}

// A finished run's row becomes the saved row in place: same node, same
// height, its title kept. Replacing it moved the list by 2 px and switched
// colour and length in one frame.
function settleRunRow(row, bookmark, runId) {
  const hadFocus = row === document.activeElement;
  row.classList.remove("run-entry", "is-pending", ...[...row.classList].filter(name => name.startsWith("run-status-")));
  ["role", "tabindex", "aria-label", "title", "aria-current"].forEach(name => row.removeAttribute(name));
  row.dataset.id = bookmark.id;
  if (runId) row.dataset.runId = runId;
  let label = row.querySelector(":scope > p");
  if (!label) { label = document.createElement("p"); row.prepend(label); }
  const title = bookmarkLabelText(bookmarkDisplayTitle(bookmark));
  if (label.textContent !== title) label.textContent = title;
  setBookmarkTitleControl(label);
  row.querySelector(":scope > .run-entry-status")?.remove();
  if (!row.querySelector(":scope > .bookmark-menu-button")) row.append(createBookmarkMenuButton(title));
  if (undoableBookmarkDeletes.has(bookmark.id)) row.classList.add("is-undo-pending");
  syncActiveBookmark();
  if (hadFocus) label.focus({ preventScroll: true });
}

function addBookmarkToDOM(bookmark, { prepend = true, page = null } = {}) {
  const container = document.getElementById("bookmarksContainer");
  if (!container) return;

  // Prüfen, ob das Bookmark schon existiert (Update-Fall), um Duplikate zu vermeiden.
  // Ein Pending-Eintrag bleibt dabei absichtlich gesperrt.
  const existing = page ? page.rows.has(bookmark.id) : document.querySelector(`.bookmark[data-id="${bookmark.id}"]`);
  if (existing) {
    if (page) updateBookmarkDOM(bookmark);
    return;
  }
  page?.rows.add(bookmark.id);

  const div = createReadyBookmarkRow(bookmark);

  if (prepend) container.prepend(div);
  else container.appendChild(div);

  // A chat saved while the list is open opens its place softly; the first
  // page of a list load has its own fade (revealLoadedBookmarks).
  if (prepend) insertBookmarkRowSoftly(div);
}

function finalizeRegistryRunBookmark(context) {
  if (!context || context.status !== "succeeded") return false;
  if (context.bookmark?.uiReady) return true;
  if (context.persistence?.pendingWrites > 0) return false;
  const meta = context.bookmark?.latestMeta;
  if (!meta?.id) return false;
  // Agent-mode success is only a complete bookmark once the authoritative
  // consensus snapshot has returned. Direct comparisons intentionally have
  // no consensus and become ready after their model writes drain.
  if (context.config?.agentMode !== false && !context.persistence?.consensusWrite) return false;
  window.App.runRegistry?.update?.(context.runId, current => {
    current.bookmark.uiReady = true;
    current.bookmark.status = "ready";
    current.persistence.status = "saved";
  }, { render: false, eventType: "persistence" });
  replacePendingBookmarkWithReady(meta, context.runId);
  return true;
}

// Chats that come outside the pages (a project's, chat-projects.js): each
// once, placed by chat-list.js, filtered like the rest.
function addListRows(items) {
  appendBookmarkPage(Array.isArray(items) ? items : []);
  syncActiveBookmark();
  window.filterBookmarks?.(document.getElementById("chatSearch")?.value || "");
}

// A stopped Agent message (agent-chat.js keepStoppedChat): the server saves
// its chat's entry with the stopped turn, so the run's row is that entry at
// once, with the menu a reload gives it. A chat already in the list keeps
// its saved details.
function settleStoppedRunBookmark(bookmark, runId) {
  const meta = bookmarkMeta(bookmark);
  if (!meta.id || !bookmarkWriteAllowed(auth.currentUser?.uid || null, meta.id)) return;
  if (!window.bookmarksData) window.bookmarksData = [];
  const saved = window.bookmarksData.find(item => item.id === meta.id);
  if (!saved) window.bookmarksData.unshift(meta);
  replacePendingBookmarkWithReady(saved || meta, runId);
}

window.App.bookmarkUi = Object.freeze({
  markBookmarkRow,
  finalizeRun: finalizeRegistryRunBookmark,
  settleStopped: settleStoppedRunBookmark,
  addListRows,
  // A chat the server just made (chat-branch.js): its row, first in the list.
  added: bookmark => upsertBookmarkMeta(bookmark),
  // The registry notifies connect-tasks synchronously. The row must already
  // have the computer's id when that listener looks up its running task.
  adoptRunId(context, id) {
    window.App.runRegistry?.update?.(context.runId, run => {
      run.bookmark.id = id;
      const row = document.querySelector(`.bookmark[data-run-id="${CSS.escape(context.runId)}"]`);
      if (row) row.dataset.id = id;
    });
  },
  // The page All chats (chats-page.js): the next page of the list, and whether there is one.
  more: () => loadBookmarks({ append: true }),
  hasMore: () => Boolean(bookmarksNextCursor),
  // Every chat used since then is in the list: -Infinity for all there are, Infinity while nobody knows.
  reaches: () => (bookmarksNextCursor ? bookmarksThrough ?? Infinity : bookmarksLoading ? Infinity : -Infinity),
  keepAhead: keepBookmarkAhead,
  withoutMessages: bookmarkId => chatsWithoutMessages.has(bookmarkId),
  // The archive (chat-archive.js).
  unarchive: bookmarkId => unarchiveBookmark(bookmarkId),
  deleteChat: bookmarkId => deleteBookmark(bookmarkId),
  // Several at once (chat-select.js).
  canSettle,
  settleChats: (bookmarkIds, options) => settleBookmarks(bookmarkIds, options),
  deleteChats: bookmarkIds => deleteBookmarks(bookmarkIds),
  replacePendingBookmarkWithReady,
  insertSoftly: insertBookmarkRowSoftly,
  versionForParts: bookmarkShareVersion,
  versionParts: bookmarkShareVersionParts,
  // For the chats on the user's computers: the chat as it is now, and taking
  // that over (connect-kept.js), the chat on screen asked for again or drawn from the
  // turns this page has (connect-outbox.js, agent-chat.js), one that is gone.
  latest(bookmarkId) {
    bookmarkDetailCache.delete(bookmarkId);
    return loadCurrentBookmarkView(bookmarkId);
  },
  remember: rememberBookmarkView,
  earlierPage: loadEarlierPage,
  refresh(bookmarkId) {
    if (activeBookmarkId() !== bookmarkId || window.App.runRegistry?.isExecuting?.(window.App.runRegistry.visible()?.runId)) return Promise.resolve();
    return checkShownBookmark(bookmarkId, window.App.runRegistry?.visible?.() ? null : bookmarkViewCache.get(bookmarkId));
  },
  async restore(basis) {
    const registry = window.App.runRegistry;
    const shownAt = registry.intent();
    const id = basis.bookmarkId, uid = sessionUid();
    // The turns are the page's own, so nobody is asked: what keeps a message
    // waiting is often that there is no way to the server.
    const bookmark = bookmarkDetailCache.get(id)
      || (window.App.connect?.chat?.(id) && await loadBookmarkDetail(id).catch(() => null))
      || { ...(window.bookmarksData || []).find(item => item.id === id), id, chat_id: basis.chatId, mode: "Agent" };
    if (uid === sessionUid() && shownAt === registry.intent() && !registry.awaited()) loadSingleBookmarkUI(bookmark, [...(basis.historyTurns || []), basis.currentTurn].filter(Boolean), { unasked: true });
  },
  gone: bookmarkId => dropGoneBookmark(bookmarkId, { quiet: true }),
  // Another tab or device did it (account-line.js).
  changed: takeBookmarkChange,
  goneElsewhere: dropBookmarkElsewhere,
  compare: compareBookmarks,
  changing: changingBookmarks,
  invalidate(bookmarkId) {
    noteBookmarkChange(String(bookmarkId || ""));
    bookmarkViewCache.delete(String(bookmarkId || ""));
  },
  canWrite(bookmarkId, uid = sessionUid()) {
    return bookmarkWriteAllowed(uid, bookmarkId);
  }
});

// After everything it draws with. The chats on the user's own computers are
// kept by a module of the app bundle (connect-chats.js): where there are any,
// the whole list waits for them, so that nothing moves in afterwards.
let keptPlanChats = false;
try { keptPlanChats = Boolean(localStorage.getItem("consensio.planChats.v1")); } catch (_) { /* no storage, no list */ }
if (keptPlanChats) appStarted.then(drawKeptBookmarks);
else drawKeptBookmarks();
