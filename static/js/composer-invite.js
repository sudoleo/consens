// Inviting the first question. Three jobs around the composer:
//
// 1. Guests type. Their Send keeps the question (draft, app-bootstrap.js) and
//    opens the sign-in; once the new session can run it, the question goes
//    out by itself (afterAccessUpdate, called by updateQuestionInputAccess),
//    in Agent as the guest saw it, or in the mode the guest chose.
//    Closing the sign-in takes that back; the question stays in the field.
//    A guest who asked for files instead is offered the chooser after the
//    sign-in: one tap, as a browser opens it only for one. Nothing is sent.
//    Most visitors used to leave in front of a locked field.
// 2. Example questions under an empty new chat (#composerStarters), curated
//    or predicted from the newest chats (composer-starters.js). A click
//    fills the field and never sends: the reader adapts it or sends it.
// 3. Where a sent question came from (typed, example, pasted, link, or
//    "suggestion", composer-next.js), for the
//    "ask" event (app-core.js trackAsk). Never the text itself.
// 4. A question brought by /app#q= (app-bootstrap.js reads it on load) also
//    while the app is open: the browser then changes only the fragment.
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // One sign-in may take a detour through the mailbox; an hour later the
  // question is still in the field, but nothing sends it unasked.
  const PENDING_KEY = "consensio.sendAfterLogin.v1";
  const FILES_KEY = "consensio.filesAfterLogin.v1";
  const PENDING_MAX_AGE_MS = 60 * 60 * 1000;
  // A pasted AI answer is long; a pasted question of one line is "typed".
  const PASTE_MIN_CHARS = 200;
  const GUEST_SEND_LEAD = "Your question stays here. We’ll send it once you’re logged in and have given consent.";

  let source = "typed";
  let afterLogin = false;
  let intoProject = false;   // it was asked on the page of a new project
  let autoSendScheduled = false;
  let filesOffer = null;

  function field() { return document.getElementById("questionInput"); }
  function track(name, data) { App.trackAppEvent?.(name, data); }
  function readWish(key) {
    try {
      const wish = JSON.parse(localStorage.getItem(key) || "null");
      return wish && Number.isFinite(wish.at) ? wish : null;
    } catch (_) { return null; }
  }
  function writeWish(key, value) {
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
    } catch (_) { /* private mode: the question still waits in the field */ }
  }
  const readPending = () => readWish(PENDING_KEY);
  const writePending = value => writeWish(PENDING_KEY, value);

  // query-send.js asks first: true means "handled, send nothing".
  function sendAsGuest() {
    if (!App.isGuestComposer?.()) return false;
    const input = field();
    const text = input?.value || "";
    if (!text.trim()) { input?.focus({ preventScroll: true }); return true; }
    App.saveQuestionDraft?.(text);
    // The text itself: only exactly this question goes out by itself later,
    // never one typed (or cut short) after this Send. A mode the guest chose
    // in the (+) menu goes with it: the sign-in may bring an
    // account's settings that say otherwise. Unchosen, the account's own
    // mode applies (Agent by default, as the guest saw it). A temporary chat
    // is not a guest's to choose (temporary-chat.js): the switch comes with
    // the account.
    const mode = App.userSettings?.get?.("run_mode");
    writePending({ at: Date.now(), source, text, ...(mode ? { mode } : {}), ...(intoProject ? { project: true } : {}) });
    intoProject = false;
    track("app_guest_send", { source });
    App.openAuthModal?.("register", document.getElementById("sendButton"), "composer", { lead: GUEST_SEND_LEAD });
    return true;
  }

  // The guest's newest wish is a file (attachments.js showAttachmentSignIn).
  function wantFiles(source) {
    if (!App.isGuestComposer?.() || !App.openAuthModal) return;
    // An example's question is not in the draft yet: no keystroke wrote it.
    const text = field()?.value || "";
    if (text.trim()) App.saveQuestionDraft?.(text);
    writeWish(FILES_KEY, { at: Date.now(), source: ["camera", "photos"].includes(source) ? source : "files" });
  }

  // The sign-in opens for a reason (firebase.js openAuthModal): the newest
  // one counts, and what waited for an earlier one no longer happens.
  function signInOpened(reason) {
    if (reason !== "composer") writePending(null);
    if (reason !== "attachments") writeWish(FILES_KEY, null);
  }

  const FILE_ROWS = {
    camera: ["attachCameraOption", "Open camera"],
    photos: ["attachPhotosOption", "Choose photos"],
    files: ["attachUploadOption", "Choose files"],
  };
  function offerFiles() {
    if (App.reloadingAfterSignIn || document.visibilityState === "hidden" || !window.userCanAskQuestions?.()) return;
    const wish = readWish(FILES_KEY);
    if (!wish) return;
    writeWish(FILES_KEY, null);
    const row = FILE_ROWS[wish.source];
    if (!row || Date.now() - wish.at > PENDING_MAX_AGE_MS) return;
    const uid = window.auth?.currentUser?.uid;
    filesOffer = App.toast?.({ message: "You’re logged in. You can add your files now.", duration: Infinity,
      onExpire: () => { filesOffer = null; },
      action: { label: row[1], onAction() {
        filesOffer = null;
        if (uid === window.auth?.currentUser?.uid) document.getElementById(row[0])?.click();
      } } }) || null;
  }
  function endFilesOffer() {
    const offer = filesOffer;
    filesOffer = null;
    offer?.cancel();
  }

  // What the guest sent is in the field (a record without its text only
  // needs one).
  function holdsSentText(pending) {
    const text = field()?.value || "";
    return Boolean(text.trim()) && (typeof pending.text !== "string" || text === pending.text);
  }

  // The waiting question may still go out: fresh, into a new chat (a chat on
  // screen keeps the question in the field), and the field holds it.
  function sendable(pending) {
    if (Date.now() - pending.at > PENDING_MAX_AGE_MS) return false;
    const registry = App.runRegistry;
    if (registry?.visible?.() || registry?.getSelectedConversationBasis?.()) return false;
    return holdsSentText(pending);
  }

  function afterAccessUpdate(canStartRun) {
    offerFiles();
    if (autoSendScheduled || App.reloadingAfterSignIn) return;
    // A tab in the background only shares the sign-in (an email link opens a
    // new tab that signs in and reloads): the tab in front sends it, once.
    if (document.visibilityState === "hidden") return;
    const pending = readPending();
    if (!pending) return;
    // The mode the guest chose holds once an account can run the question,
    // before the send waits for that mode to be ready (Agent's model list,
    // two models). set() renders the composer, which asks here again.
    if (pending.mode && window.userCanAskQuestions?.() && App.runMode?.preference?.() !== pending.mode
        && sendable(pending) && App.runMode.set(pending.mode, { source: "guest" })) return;
    if (!canStartRun) return;
    // One try, whatever happens next.
    writePending(null);
    if (!sendable(pending)) return;
    autoSendScheduled = true;
    // Not from inside updateQuestionInputAccess, which sending calls again.
    setTimeout(() => {
      autoSendScheduled = false;
      if (App.reloadingAfterSignIn || document.hidden || !sendable(pending) || !window.userCanAskQuestions?.()) return;
      source = pending.source || "typed";
      afterLogin = true;
      if (pending.project) App.chatProjects?.begin(pending.text);
      // A send that stopped before its "ask" (a limit, a refusal) must not
      // pass its marks on to the next question.
      Promise.resolve(window.sendQuestion?.()).finally(() => {
        if (!afterLogin) return;
        afterLogin = false;
        source = "typed";
      });
    }, 0);
  }

  // Read once per sent question; the next one starts from "typed" again.
  function takeAskContext() {
    endFilesOffer();
    const context = { source };
    if (afterLogin) context.after_login = true;
    source = "typed";
    afterLogin = false;
    return context;
  }

  // The examples step back as soon as the field holds anything, however it
  // got there (draft, quote, Run again): composer.css reads
  // #questionInput:placeholder-shown, so no setter has to tell this module.
  function useStarter(button) {
    const input = field();
    if (!input || input.disabled || !button.dataset.question) return;
    input.value = button.dataset.question;
    source = "example";
    // Autosize, the demo chip, collapse and Send follow the field's input.
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (!App.nativeChat?.focus()) input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    track("app_starter_used", { starter: button.dataset.starter || "", guest: Boolean(App.isGuestComposer?.()) });
  }

  function init() {
    const input = field();
    if (input && App.initComposerAutosize) App.resizeQuestionInput = App.initComposerAutosize(input);
    input?.addEventListener("paste", event => {
      const pasted = event.clipboardData?.getData("text") || "";
      if (pasted.trim().length >= PASTE_MIN_CHARS) source = "pasted";
    });
    input?.addEventListener("input", event => {
      // Emptied by hand: what comes next is typed. Emptied by a send or a new
      // chat (no keystroke): trackAsk still has to read the source.
      if ((event.isTrusted || App.nativeChat?.isEdit(event)) && !input.value.trim()) source = "typed";
    });
    document.getElementById("composerStarters")?.addEventListener("click", event => {
      const button = event.target.closest?.(".composer-starter");
      if (button) useStarter(button);
    });
    if (App.questionLink?.filled) source = "link";
    if (App.questionLink?.opened) {
      // Umami's script loads after this bundle, app-init.js (isGuestComposer) too.
      const count = () => track("app_question_link", { filled: App.questionLink.filled, guest: Boolean(App.isGuestComposer?.()) });
      if (document.readyState === "complete") count();
      else window.addEventListener("load", count, { once: true });
    }
    window.addEventListener("hashchange", questionFromLink);
    document.addEventListener("visibilitychange", offerFiles);
    window.addEventListener("consensio:auth-state", () => { if (!window.auth?.currentUser) endFilesOffer(); });
    window.addEventListener("consensio:attachments-change", () => { if (window.pendingAttachments?.length) endFilesOffer(); });
    if (input && !input.disabled && App.composer && App.composerKeyboard
        && !document.body.classList.contains("is-watch-view")) App.composerReady?.();
  }

  // The same link while the app is open: the address bar's keyword typed in
  // this tab, later the iOS app loading it again. Nothing reloads, so the
  // question is taken here. Like a fresh start it fills only an empty field,
  // in a new chat.
  function questionFromLink() {
    const text = App.questionLink?.parse?.(window.location.hash);
    if (typeof text !== "string" || window.location.pathname !== "/app") return;
    try {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    } catch (_) { /* the fragment stays; the question still lands */ }
    const input = field();
    const filled = Boolean(text && input && !input.disabled && !input.value.trim());
    if (filled) {
      if (!document.body.classList.contains("is-hero")) document.getElementById("newRunButton")?.click();
      put(input, text);
    }
    track("app_question_link", { filled, guest: Boolean(App.isGuestComposer?.()) });
  }

  function put(input, text) {
    input.value = text;
    source = "link";
    // Autosize, the demo chip, collapse and Send follow the field's input.
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (!App.nativeChat?.focus()) input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    App.questionLink.showStart(input);
  }

  // A question the person just gave the iPhone app (native-entry.js). Unlike
  // a link's it is their own, so it joins a draft instead of giving way to it.
  function ask(question) {
    const input = field();
    const text = String(question || "").trim();
    if (!text || !input || input.disabled) return;
    const draft = input.value.trim();
    put(input, draft ? `${draft}\n\n${text}` : text);
  }

  // The waiting question stays in the field but no longer goes out by itself
  // (firebase.js: the guest closed the sign-in, or a login link from another
  // browser's request). Nor does the chooser for files offer itself.
  function forgetPending() {
    writePending(null);
    writeWish(FILES_KEY, null);
  }

  // A guest's Send already has an owner, including while the account's
  // models are still loading. early-send.js must leave that question to it.
  const waitingAfterLogin = () => autoSendScheduled || Boolean(readPending());
  App.composerInvite = { forProject: () => { intoProject = true; }, ask, began: name => { source = name; }, sendAsGuest, afterAccessUpdate,
    takeAskContext, forgetPending, waitingAfterLogin, wantFiles, signInOpened };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
