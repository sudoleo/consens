(function () {
  const config = document.getElementById("appBootstrapConfig");
  const parse = (name, fallback) => {
    try { return JSON.parse(config?.dataset?.[name] || ""); }
    catch (_) { return fallback; }
  };
  window.FIREBASE_CONFIG = {
    apiKey: config?.dataset.firebaseApiKey || "",
    authDomain: config?.dataset.firebaseAuthDomain || "",
    projectId: config?.dataset.firebaseProjectId || "",
    storageBucket: config?.dataset.firebaseStorageBucket || "",
    messagingSenderId: config?.dataset.firebaseMessagingSenderId || "",
    appId: config?.dataset.firebaseAppId || ""
  };
  window.APP_LIMITS = parse("limits", {});
  window.FREE_DEFAULT_MODELS = parse("freeModels", {});
  window.PRO_DEFAULT_MODELS = parse("proModels", {});
  window.CONSENSUS_PRESETS = parse("consensusPresets", []);
  window.DEFAULT_CONSENSUS_PRESET = parse("defaultConsensusPreset", "");
  // Die eine Familienliste der App: Antwortboxen, Picker, Sendepfad und
  // Fortschritt lesen ausschliesslich hieraus (Server = cfg.PROVIDERS).
  window.MODEL_FAMILIES = parse("modelFamilies", []);
  window.MAX_RUN_FAMILIES = Number(config?.dataset.maxRunFamilies || 6);
  // This site's public address (app/core/site.py), e.g. for the MCP server
  // URL in Settings › Memory; the page's own origin where it is missing.
  window.APP_SITE_URL = config?.dataset.siteUrl || window.location.origin;
  // Where "Continue with Apple" may show: {app, web} (apple_sign_in.py).
  window.APPLE_SIGN_IN = parse("appleSignIn", {});
  // Gmail & Calendar and Drive as every account has them (pages.py): only
  // then does a guest's (+) menu show them (agent-google.js, agent-drive.js).
  window.GOOGLE_FOR_EVERYONE = parse("googleForEveryone", {});

  // Umami loads beside the app (partials/analytics.html) and may come after
  // the first events, such as the login of a mail link: they wait for its
  // script. A blocked tracker never comes, so only a few wait.
  const EARLY_EVENTS = 20;
  const earlyEvents = [];
  document.addEventListener("load", event => {
    if (event.target?.dataset?.beforeSend !== "consensioBeforeSend") return;
    earlyEvents.splice(0).forEach(([name, data]) => window.umami?.track?.(name, data));
  }, true);
  window.trackUmamiEvent = function (eventName, eventData = {}) {
    if (!eventName) return;
    const blocked = /(email|mail|token|key|prompt|question|message|response|answer|password)/i;
    const safeData = {};
    Object.entries(eventData || {}).forEach(([key, value]) => {
      if (!key || blocked.test(key) || value == null) return;
      if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
        safeData[key] = value;
      } else if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed && trimmed.length <= 120 && !trimmed.includes("@")) safeData[key] = trimmed;
      }
    });
    if (typeof window.umami?.track === "function") window.umami.track(eventName, safeData);
    else if (earlyEvents.length < EARLY_EVENTS) earlyEvents.push([eventName, safeData]);
  };

  // The words of an empty new chat, for every account and for guests.
  window.App = window.App || {};
  window.App.askPlaceholder = () => window.App.t?.("Ask anything") ?? "Ask anything";
  // The comparison's width, kept on this device: seeded before the first
  // paint (seed) and switched in model-answer-reader.js.
  window.App.COMPARE_WIDE_KEY = "consensio.compareWide.v1";

  // ---- A sign-in link from the mail ----------------------------------------
  // /app#signin=<code> (app/services/sign_in_links.py). The code leaves the
  // address before any other script, the history or a bookmark can keep it,
  // and waits here for firebase.js, which spends it once.
  // A setup link may name just the next screen. Only the original tab knows
  // a desktop port or state. The mail code and this goal expire independently.
  const hash = window.location.hash;
  const goal = /^#(?:signin=[A-Za-z0-9_-]{43}&)?connect=(\d{10})$/.exec(hash);
  let entered = goal ? Number(goal[1]) * 1000 : hash === "#connect" ? Date.now() : 0;
  window.App.connectTarget = () => {
    const age = Date.now() - entered;
    return entered && age >= 0 && age < 600000 ? entered : 0;
  };
  function showSetup() {
    const url = window.location;
    window.history.replaceState(window.history.state, "", url.pathname + url.search + (window.App.connectTarget() ? "#connect" : ""));
  }
  window.App.forgetConnectTarget = () => {
    entered = 0;
    if (window.location.hash === "#connect") showSetup();
  };
  if (goal && hash.startsWith("#connect=")) showSetup();
  let signInCode = "";
  if (String(window.location.hash || "").startsWith("#signin=")) {
    signInCode = hash.slice("#signin=".length).split("&connect=", 1)[0].slice(0, 128);
    try {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    } catch (_) { /* the page still works; the code is spent at the first try */ }
  }
  window.App.takeSignInCode = function () {
    const code = signInCode;
    signInCode = "";
    return code;
  };
  // ---- The program on the user's computer calls ----------------------------
  // /app?connect=desktop&port&state (docs/connect.md). The values leave the
  // address before anything can keep them and wait here, unread, for
  // connect-desktop.js, which checks them.
  let desktopCall = null;
  try {
    const url = new URL(window.location.href);
    if (url.pathname === "/app" && url.searchParams.has("connect")) {
      desktopCall = {};
      for (const name of ["connect", "port", "state", "opened", "reason", "have"]) {
        desktopCall[name] = url.searchParams.getAll(name);
        url.searchParams.delete(name);
      }
      if (desktopCall.connect.length === 1 && desktopCall.connect[0] === "desktop"
        && !desktopCall.port.length && !desktopCall.state.length && !desktopCall.opened.length && !signInCode && !url.hash) {
        entered = Date.now();
        url.hash = "#connect";
        desktopCall = null;
      }
      // A sign-in link has no authority to open a local program.
      if (signInCode) desktopCall = null;
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
  } catch (_) { /* without a History API the page still works */ }
  window.App.takeDesktopCall = function () {
    const call = desktopCall;
    desktopCall = null;
    return call;
  };
  // The same /app tab reused for a link changes only its fragment; a fresh
  // page takes the code the one way above.
  window.addEventListener("hashchange", () => {
    if (String(window.location.hash || "").startsWith("#signin=")) window.location.reload();
    entered = window.location.hash === "#connect" ? Date.now() : 0;
  });

  function read(key, store = "localStorage") {
    try { return window[store].getItem(key); } catch (_) { return null; }
  }
  function readJSON(key) {
    try { return JSON.parse(read(key) || "null"); } catch (_) { return null; }
  }
  // The account a stored ID token names (its payload, unverified: only to
  // match remembered first-frame values to their account).
  function tokenUid(value) {
    try {
      const part = String(value || "").split(".")[1] || "";
      const payload = JSON.parse(window.atob(part.replace(/-/g, "+").replace(/_/g, "/")));
      const uid = payload.user_id || payload.sub;
      return typeof uid === "string" && uid ? uid : null;
    } catch (_) { return null; }
  }

  // ---- The session this page expects ---------------------------------------
  // Firebase answers only once its CDN modules ran, long after the first
  // paint. Until then this is the page's best knowledge, taken once from what
  // this browser stored: our ID token, the user Firebase keeps in
  // localStorage (firebase.js sets browserLocalPersistence) or a Google
  // sign-in on its way back from the redirect. Painting a guest first and
  // the account a second later showed two apps in one second. Once Firebase
  // has answered, the answer counts.
  const expected = (() => {
    const apiKey = config?.dataset.firebaseApiKey || "";
    const stored = readJSON(`firebase:authUser:${apiKey}:[DEFAULT]`);
    const user = stored && typeof stored.uid === "string" && stored.uid ? stored : null;
    const idToken = read("id_token");
    const redirect = read("consensio.googleRedirectPending", "sessionStorage") === "1";
    const verified = Boolean(idToken || redirect || (user && user.emailVerified !== false));
    return Object.freeze({
      account: Boolean(idToken || redirect || user),
      verified,
      uid: (user && user.uid) || tokenUid(idToken),
    });
  })();
  // Firebase asks these two who that is before anything of the account can
  // load. A guest's page never talks to them, so it opens no connection.
  if (expected.account) {
    ["https://identitytoolkit.googleapis.com", "https://securetoken.googleapis.com"].forEach(origin => {
      const link = document.createElement("link");
      link.rel = "preconnect";
      // Firebase fetches without credentials, which is its own connection.
      link.crossOrigin = "anonymous";
      link.href = origin;
      document.head.append(link);
    });
  }
  window.App.expectedSession = function () {
    const state = window.__consensioAuthState;
    if (state?.known) return { known: true, account: Boolean(state.uid), verified: Boolean(state.uid), uid: state.uid || null };
    if (document.documentElement.dataset.authUnavailable === "true") return { known: false, account: false, verified: false, uid: null };
    return { known: false, account: expected.account, verified: expected.verified, uid: expected.uid };
  };
  const guestExpected = () => !window.App.expectedSession().account;
  // A guest: nobody signed in or expected, and a login that can load (a page
  // whose login cannot load has nobody who could send, auth-bootstrap.js).
  // An unconfirmed sign-in is an account. The one rule for the first frame
  // and the app (app-init.js isGuestComposer, agent-chat.js, model-picker.js).
  window.App.isGuest = function () {
    if (window.auth?.currentUser) return false;
    if (document.documentElement.dataset.authUnavailable === "true") return false;
    return !window.App.expectedSession().account;
  };

  // Agent is open to every signed-in account (agent.py require_agent_access)
  // and the default mode, so a verified session expects Agent unless its
  // account chose another mode or this browser saw it without Agent access
  // ("agentShellExpected" is "0", written by agent-chat.js once access is
  // known). html.agent-shell-expected holds Agent's look until then
  // (agent-chat.js drops it); a failed status check keeps it while it asks
  // again (firebase.js). A guest sees Agent's composer of a new chat as an
  // account does by default and logs in on Send (composer-invite.js); a
  // guest's own choice of mode holds.
  window.App.expectsAgent = function () {
    const session = window.App.expectedSession();
    if ((window.App.runMode?.preference?.() || "agent") !== "agent") return false;
    if (window.App.isGuest()) return true;
    if (!session.verified) return false;
    return read("agentShellExpected") !== "0";
  };
  if (window.App.expectsAgent()) document.documentElement.classList.add("agent-shell-expected");
  // No session is coming (auth-bootstrap.js): the signed-out page it shows
  // has no Agent.
  window.addEventListener("consensio:auth-unavailable", () => {
    document.documentElement.classList.remove("agent-shell-expected");
  });

  // ---- What the composer said when the page was left ----------------------
  // The composer's chips are drawn by the deferred app bundle once the model
  // list has loaded; until then the template's placeholders stood there and
  // the field changed its face five times in a second. The words on screen
  // when the page was left (pagehide) are kept per account, and the first
  // frame paints them; the modules then draw the same.
  const LOOK_KEY = "consensio.firstFrame.v1";
  function rememberedLook() {
    const look = readJSON(LOOK_KEY);
    if (!look || typeof look !== "object") return null;
    const session = window.App.expectedSession();
    const owner = session.account ? session.uid : "";
    // A record of another account (or of a guest after a sign-in) stays unused.
    if (typeof look.uid !== "string" || (owner !== null && look.uid !== owner)) return null;
    return look;
  }
  function text(node) {
    return String(node?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
  }
  function rememberLook() {
    const state = window.__consensioAuthState;
    if (!state?.known) return;
    const agent = document.getElementById("agentModelDropdown");
    const look = { uid: state.uid || "", at: Date.now() };
    // Only words drawn from the loaded model list, never its placeholder:
    // the chip names the chat model, and the reviewers say their words
    // under the field (agent-mode.js renderReviewers).
    if (agent?.dataset.catalog === "ready") {
      look.agentModel = text(agent.selectedOptions?.[0]);
      // The level beside the model's name, only for a model that has one.
      const effort = document.getElementById("agentReasoningEffort");
      if (effort?.dataset.available === "true") look.agentEffort = effort.selectedOptions?.[0]?.dataset.modelLabel || text(effort.selectedOptions?.[0]);
      // The user's own plan behind that model (connect.js): its mark.
      const plan = window.App.connect?.composer?.();
      if (plan) look.plan = { plan: plan.plan, family: plan.family };
    }
    try { window.localStorage.setItem(LOOK_KEY, JSON.stringify(look)); } catch (_) { /* private mode */ }
  }
  function rememberedPlan() {
    const plan = rememberedLook()?.plan;
    return typeof plan?.plan === "string" && typeof plan.family === "string" ? { ...plan, words: "", away: false } : null;
  }
  window.App.firstFrame = Object.freeze({
    plan: rememberedPlan,
    look: rememberedLook,
    remember: rememberLook,
    // The chat model's name while the model list loads (agent-chat.js).
    agentModel: () => rememberedLook()?.agentModel || config?.dataset.agentDefaultLabel || "Loading models…",
    agentEffort: () => rememberedLook()?.agentEffort || "",
    forget() { try { window.localStorage.removeItem(LOOK_KEY); } catch (_) { /* private mode */ } },
  });
  window.addEventListener("pagehide", rememberLook);
  document.addEventListener("visibilitychange", () => { if (document.hidden) rememberLook(); });

  // ---- The question waiting in the field -----------------------------------
  // A guest or an unverified account can type before the main bundle or
  // Firebase arrives. Keep the very first edit, including clearing a draft.
  const DRAFT_KEY = "consensio.questionDraft.v1";
  const DRAFT_MAX_AGE = 24 * 60 * 60 * 1000;
  let pageDraft;
  function saveQuestionDraft(value, link = false) {
    const text = Array.from(String(value || "")).slice(0, 20000).join("");
    const record = text.trim() ? JSON.stringify({ text, at: Date.now(), ...(link ? { link } : {}) }) : null;
    try {
      if (record) window.localStorage.setItem(DRAFT_KEY, record);
      else window.localStorage.removeItem(DRAFT_KEY);
      pageDraft = undefined;
    } catch (_) { pageDraft = record; }
  }
  function waitingDraft(first = false) {
    const stored = pageDraft === undefined ? read(DRAFT_KEY) : pageDraft;
    if (!stored) return "";
    let draft;
    try { draft = JSON.parse(stored); } catch (_) { return stored; }
    if (!draft || typeof draft.text !== "string") return typeof draft === "string" ? draft : stored;
    // A link belongs to this visit only, unless the guest sent it.
    if ((first && draft.link) || !(Date.now() - Number(draft.at) <= DRAFT_MAX_AGE)) {
      saveQuestionDraft("");
      return "";
    }
    return draft.text;
  }
  window.App.saveQuestionDraft = value => saveQuestionDraft(value);
  window.App.clearQuestionDraft = () => saveQuestionDraft("");
  window.App.restoreQuestionDraft = function () {
    const input = document.getElementById("questionInput");
    if (!input || input.value.trim()) return;
    const draft = waitingDraft();
    if (!draft) return;
    input.value = draft;
    requestAnimationFrame(() => window.App.resizeQuestionInput?.());
    if (window.App.questionLink?.filled) window.App.questionLink.showStart(input);
    window.syncDemoChipState?.();
    window.updateQuestionInputAccess?.();
  };

  // ---- A question brought by the address -----------------------------------
  // /app#q=<text> is the one way in from outside: a browser's search
  // keyword (/opensearch.xml), a shortcut, later the iOS app
  // (docs/codebase-map.md §8). In the fragment it reaches no server and no
  // access log. It only fills the field and never sends: a link from anywhere
  // must not spend this reader's allowance. Read once and taken out of the
  // address right here, before Umami or a reload can see it.
  const LINK_QUESTION_MAX_CHARS = 2000;
  // Only what can be seen: a link must not make its words read otherwise
  // than they are, carry words nobody sees, or push some out of the field's
  // view. Every invisible character goes (controls, format and ignorable
  // ones: direction marks, zero widths, tag characters, variation
  // selectors), except a line break, a tab and what joins what is seen: a
  // joiner between letters (Persian, the Indic scripts) or between the parts
  // of an emoji, and the emoji style right after its emoji.
  const EMOJI_STYLE = String.fromCharCode(0xfe0f);
  const BRAILLE_BLANK = String.fromCharCode(0x2800);
  const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
  // The character before is captured, not looked behind at: Safari before
  // 16.4 cannot parse a lookbehind, and one in this bundle stops the app.
  const JOINERS = /([\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])?(\p{Join_Control}+)(?=([\p{L}\p{M}\p{Extended_Pictographic}])?)/gu;
  const STYLES = new RegExp(`([\\p{Extended_Pictographic}#*0-9])?${EMOJI_STYLE}+`, "gu");
  function visibleText(raw) {
    return raw.replace(/\r\n?/g, "\n")
      .replace(INVISIBLE, char => (char === "\n" || char === "\t" || char === EMOJI_STYLE
        || /\p{Join_Control}/u.test(char) ? char : ""))
      .replace(JOINERS, (_, before = "", joiners, after) => (before && after && joiners.length === 1 ? before + joiners : before))
      .replace(STYLES, (_, before = "") => (before ? before + EMOJI_STYLE : ""))
      // A blank that only looks like a space is one.
      .split(BRAILLE_BLANK).join(" ")
      // Blank room that would push words out of view: none at a line's end,
      // at most four blanks in a row, at most one empty line.
      .replace(/[^\S\n]+(?=\n|$)/g, "")
      .replace(/([^\S\n]{4})[^\S\n]+/g, "$1")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  // null: the fragment brings no question.
  function linkQuestion(hash) {
    // "#?q=" is what /opensearch.xml asks for: only after a "?" does Chrome
    // encode the terms as a query value ("+" a space, "%2B" a plus), the
    // way Firefox does anyway and URLSearchParams reads them.
    const fragment = String(hash || "").replace(/^#\??/, "");
    if (!/(^|&)q=/.test(fragment)) return null;
    const text = visibleText(String(new URLSearchParams(fragment).get("q") || ""));
    return Array.from(text).slice(0, LINK_QUESTION_MAX_CHARS).join("").trim();
  }
  // A question from a link that does not fit the field shows its start, with
  // the caret at its end: its last lines alone could make it read otherwise.
  // Typing scrolls to the caret as always.
  function showStart(input) {
    if (!input) return;
    const value = input.value;
    input.scrollTop = 0;
    requestAnimationFrame(() => { if (input.value === value) input.scrollTop = 0; });
  }
  const linkEntry = (() => {
    if (window.location.pathname !== "/app") return null;
    const text = linkQuestion(window.location.hash);
    if (text === null) return null;
    try {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    } catch (_) { /* no History API: the field still gets the question */ }
    return text;
  })();
  // `filled`: the question stands in the field (composer-invite.js counts
  // it, app-init.js gives it the caret). A draft keeps the field instead.
  window.App.questionLink = { parse: linkQuestion, showStart, opened: linkEntry !== null, filled: false };

  // ---- The bar of an installed app's window --------------------------------
  // Installed (/manifest.webmanifest), Chrome and Edge draw a title bar, and
  // Android a status bar, in the manifest's one colour: the light page's. In
  // such a window the bar follows the page's theme. Never in Safari: its bars
  // take their colour from the page's edges (shell.css,
  // .app-mobile-header-edge), which a theme-color would override. The
  // iPhone app is told the theme instead: its status bar and its own sheets
  // follow it.
  const installed = window.matchMedia
    && window.matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)");
  window.App.windowColour = function () {
    if (document.body && window.App.native?.can("appearance")) {
      const follows = !["dark", "light"].includes(read("theme")) && window.App.native.can("appearance-system");
      window.App.native.setAppearance(follows ? "system" : document.body.classList.contains("dark-mode") ? "dark" : "light").catch(() => {});
    }
    if (!installed?.matches || /Apple/.test(navigator.vendor || "") || !document.body) return;
    // Empty while the stylesheet still loads: app-init.js applyTheme sets it.
    const colour = getComputedStyle(document.body).getPropertyValue("--ground").trim();
    if (!colour) return;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.append(meta);
    }
    if (meta.content !== colour) meta.content = colour;
  };
  // "Open in app" moves the tab into the app's window without loading it anew.
  installed?.addEventListener?.("change", () => window.App.windowColour());

  // First-paint state. DOMContentLoaded waits for the deferred bundles (and
  // the Firebase CDN modules before them), so the browser usually paints the
  // bare template first; everything set only then slid or swapped into place
  // in front of the reader: the stored collapsed sidebar animated shut, the
  // auth buttons blinked for signed-in users. A MutationObserver runs
  // between parsing and painting, so each element gets its state as soon as
  // it exists. CSP forbids an inline script in the body for the same job.
  // Same rule as app-init.js (applyTheme), which keeps it later: the stored
  // theme, else the system's. Set only there, every dark reload painted a
  // light page first, and iPhone Safari kept that light colour in the strip
  // behind the status bar.
  let theme = read("theme");
  if (theme !== "dark" && theme !== "light") {
    theme = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
  }
  // Raw HTML (account setting raw_display, raw-display.css): on <html>, which
  // exists before anything is painted, so the designed page never shows
  // first. Kept in step when the switch or the account changes it.
  const rawDisplay = () => {
    document.documentElement.classList.toggle("raw-display", window.App.userSettings?.get?.("raw_display") === true);
  };
  rawDisplay();
  window.App.userSettings?.onChange?.("raw_display", rawDisplay);
  // /app/watches opens as the Watches page from its first frame: the chat
  // column is never painted, the page and its card skeleton are, and
  // watch.js takes over once the session is known.
  const tasksPage = window.location.pathname === "/app/tasks";
  const usagePage = window.location.pathname === "/app/usage";
  const chatsPage = window.location.pathname === "/app/chats";
  const projectsPage = window.location.pathname === "/app/projects";
  const projectPage = window.location.pathname === "/app/project";
  const watchPage = tasksPage || usagePage || chatsPage || projectsPage || projectPage || window.location.pathname === "/app/watches";
  // The Watches page as it will stand (watch-dashboard.js): the field, one
  // wide card and two, then the rows. Nothing below moves when they arrive.
  window.App.watchSkeleton = function () {
    const row = '<div class="wd-skeleton-row" aria-hidden="true"><span class="skeleton is-picture"></span>'
      + '<span class="wd-skeleton-lines"><span class="skeleton is-title"></span><span class="skeleton is-line"></span></span>'
      + '<span class="skeleton is-when"></span></div>';
    return '<div class="wd-skeleton skeleton-group" role="status" aria-label="Loading your watches">'
      + '<span class="skeleton wd-skeleton-heading" aria-hidden="true"></span>' + row.repeat(4) + '</div>';
  };
  function bookmarksSkeleton() {
    return '<div class="skeleton-group bookmarks-skeleton" role="status" aria-label="Loading chats">'
      + '<div class="skeleton-bookmark" aria-hidden="true"><span class="skeleton"></span></div>'.repeat(4)
      + '</div>';
  }
  // As firebase.js showChatOpening draws it, which takes over from it.
  function openingSkeleton() {
    const block = document.createElement("div");
    block.className = "thread-opening";
    block.setAttribute("role", "status");
    block.setAttribute("aria-label", window.App.t?.("Opening chat") ?? "Opening chat");
    block.innerHTML = '<div class="answer-skeleton skeleton-group" aria-hidden="true">'
      + '<span class="skeleton"></span>'.repeat(4) + '</div>';
    return block;
  }
  function loginSkeleton() {
    return '<span class="skeleton-group" role="status" aria-label="Loading account"><span class="skeleton login-skeleton" aria-hidden="true"></span></span>';
  }
  // A session being restored (not yet known, auth reachable): the account's
  // placeholders belong in the first frame, not after the bundles.
  function restoringAccount() {
    if (document.documentElement.dataset.authUnavailable === "true") return false;
    return !window.__consensioAuthState?.known && window.App.expectedSession().account;
  }

  // The chip a custom picker (model-picker.js) will draw, drawn now: the same
  // button in the same place, which initCustomModelPicker adopts. The native
  // select behind it is hidden the way the enhanced picker hides it.
  function seedPickerChip(wrapper, label, ariaLabel, level, plan) {
    const select = wrapper?.querySelector("select");
    if (!select || !label || select._customModelPicker || wrapper.querySelector(":scope > .model-picker-display")) return;
    wrapper.classList.add("custom-model-picker", "is-enhanced");
    select.classList.add("native-model-picker");
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "model-picker-display";
    chip.dataset.seeded = "true";
    chip.setAttribute("aria-haspopup", "listbox");
    chip.setAttribute("aria-expanded", "false");
    // Translated part by part: "{picker}: {label}" has no entry of its own.
    // The level is spoken right after the name, as it stands (WCAG 2.5.3).
    const named = level ? `${window.App.t(label)} ${window.App.t(level)}` : window.App.t(label);
    chip.setAttribute("aria-label", ariaLabel || `${window.App.t(select.getAttribute("aria-label") || "Models")}: ${named}`);
    const name = document.createElement("span");
    name.className = "model-picker-display-text";
    name.textContent = label;
    chip.append(name);
    // The chat model's reasoning level beside its name, a word space apart
    // in the text (model-picker.js).
    if (level) {
      const quiet = document.createElement("span");
      quiet.className = "model-picker-display-level";
      quiet.textContent = level;
      chip.append(" ", quiet);
    }
    const family = plan && (window.MODEL_FAMILIES || []).find(item => item.provider === plan.family);
    if (family) {
      const mark = document.createElement("span");
      mark.className = "model-picker-display-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.append(familyMark(family));
      chip.prepend(mark);
      chip.dataset.ownPlan = plan.plan;
    }
    wrapper.append(chip);
  }

  // The families that answer next: the account's stored choice
  // (compare_models, model-picker.js restoreModelSelections), else the
  // template's defaults. Drawn into the checkboxes before anything counts them.
  function seedFamilies() {
    const stored = window.App.userSettings?.get?.("compare_models") || {};
    (window.MODEL_FAMILIES || []).forEach(family => {
      const box = document.getElementById(family.checkboxId);
      const enabled = stored[family.label]?.enabled;
      if (box && typeof enabled === "boolean") box.checked = enabled;
    });
  }
  function checkedFamilies() {
    return (window.MODEL_FAMILIES || []).filter(family => document.getElementById(family.checkboxId)?.checked);
  }

  // The first frame, reviewer copies and the picker's rebuilt rows all use
  // the same local family icons. A cloned image loses its own listeners.
  document.addEventListener("error", event => {
    const image = event.target;
    if (image.tagName !== "IMG" || !image.parentElement?.matches(
      ".composer-model-icon, .model-picker-family-mark, .model-picker-preset-mark")) return;
    const provider = image.parentElement.dataset.provider;
    const src = image.getAttribute("src");
    const family = (window.MODEL_FAMILIES || []).find(item => provider ? item.provider === provider : item.icon === src);
    if (!family?.icon) return;
    const name = family.shortLabel || family.title || family.label || family.provider;
    const capitals = name.match(/[A-Z]/g);
    const fallback = document.createElement("span");
    fallback.className = "model-mark-fallback";
    fallback.setAttribute("aria-hidden", "true");
    fallback.textContent = capitals?.length > 1 ? capitals.slice(0, 2).join("") : name.slice(0, 2);
    image.replaceWith(fallback);
    image.removeAttribute("src");
    // Retry once, off the page. A second failure cannot re-enter this
    // listener or leave a broken image in place of the initials.
    window.setTimeout(() => {
      if (!fallback.isConnected) return;
      image.addEventListener("load", () => fallback.replaceWith(image), { once: true });
      image.src = family.icon;
    }, 500);
  }, true);

  // The provider marks of the start bar (agent-mode.js renderComposerMode
  // draws the same nodes and keeps them while the families stay).
  function familyMark(family) {
    if (!family.icon) return document.createTextNode(String(family.title || "").slice(0, 1));
    const image = document.createElement("img");
    image.src = family.icon;
    image.alt = "";
    ["chatgpt-logo", "grok-logo", "mono-logo"].forEach(name => {
      if (String(family.iconClass || "").split(/\s+/).includes(name)) image.classList.add(name);
    });
    return image;
  }
  function seedModelIcons(icons, plan) {
    if (icons.childElementCount) return;
    const families = plan ? (window.MODEL_FAMILIES || []).filter(family => family.provider === plan.family) : checkedFamilies();
    icons.replaceChildren(...families.map(family => {
      const mark = document.createElement("span");
      mark.className = "composer-model-icon";
      mark.dataset.provider = family.provider;
      mark.title = family.title;
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", family.title);
      mark.append(familyMark(family));
      return mark;
    }));
    icons.dataset.providers = families.map(family => family.provider).join(",");
  }
  // "6 models": Compare's chip names how many answer
  // (model-picker.js syncCustomModelPicker).
  function consensusChipLabel() {
    const count = checkedFamilies().length;
    return count === 1 ? "1 model" : `${count} models`;
  }

  let draftSeeded = false;
  const seeded = new Set();
  const SEED_KEYS = ["body", "opening", "sidebar", "auth", "input", "starters", "switch", "watches",
    "families", "agentChip", "consensusChip", "demo", "send", "icons", "bookmarks", "login", ...(tasksPage ? ["tasks"] : []), ...(usagePage ? ["usage"] : []), ...(chatsPage ? ["chats"] : []), ...(projectsPage ? ["projects"] : []), ...(projectPage ? ["project"] : [])];
  function once(key, node) {
    if (seeded.has(key) || !node) return null;
    seeded.add(key);
    return node;
  }
  function seed() {
    const agentLook = document.documentElement.classList.contains("agent-shell-expected");
    if (once("body", document.body)) {
      if (watchPage) document.body.classList.add("is-watch-view");
      // A chat's address: its thread from the first frame, the field at the
      // bottom. The start screen first would glide through the answer.
      if (window.App.chatAddress?.expected()) {
        document.body.classList.remove("is-hero");
        document.body.classList.add("chat-opening");
      }
      if (tasksPage) document.body.classList.add("is-tasks-view");
      if (usagePage) document.body.classList.add("is-usage-view");
      if (chatsPage) document.body.classList.add("is-chats-view");
      if (projectsPage) document.body.classList.add("is-projects-view");
      if (projectPage) document.body.classList.add("is-project-view");
      // This account's sidebar is an inbox (inbox.js).
      if (!guestExpected() && read("consensio.inbox.v1")) document.documentElement.classList.add("is-inbox");
      // The way to Tasks was there on the last visit (tasks-page.js).
      if (!guestExpected() && read("consensio.planTasks.v1")) document.documentElement.classList.add("has-tasks");
      // What is free on the user's computer was pinned here (computer-load.js).
      if (!guestExpected() && read("consensio.computerLoad.v1")) document.documentElement.classList.add("has-computer-load");
      if (theme === "dark") document.body.classList.add("dark-mode");
      window.App.windowColour();
      // Agent's start screen (not Compare's) is painted before auth
      // resolves; run-mode.js (earlier in this bundle) owns the stored choice.
      if (window.App?.runMode?.preference() !== "compare") {
        document.body.classList.add("agent-mode-enabled");
      }
      // A guest's composer (greeting on phones, no Compare chip, the demo
      // beside Agent's) from the first paint; app-init.js keeps the class in
      // step with the session.
      if (guestExpected()) document.body.classList.add("is-guest");
      // Agent's composer and sidebar (agent-chat.js keeps the class).
      if (agentLook) document.body.classList.add("single-agent-active");
      // A comparison opened on reload is drawn at the reader's width, not
      // widened after it (model-answer-reader.js owns the choice).
      if (read(window.App.COMPARE_WIDE_KEY) === "1") document.body.classList.add("compare-wide");
    }
    const column = once("opening", document.getElementById("appMain"));
    if (column && window.App.chatAddress?.expected()) column.prepend(openingSkeleton());
    const sidebar = once("sidebar", document.getElementById("appSidebar"));
    if (sidebar) {
      // Same rule as prefersCollapsedSidebar() in app-init.js, which keeps it
      // later: the reader's own choice, else shut for a guest and open for an
      // account.
      const overlay = window.matchMedia("(max-width: 1099px)").matches;
      const stored = read("sidebar_collapsed");
      sidebar.classList.toggle("collapsed", overlay || (stored === null ? guestExpected() : stored === "true"));
    }
    // Guests only. A stored session is being restored: firebase.js shows the
    // buttons if it turns out to be a guest after all.
    const authTopActions = once("auth", document.getElementById("authTopActions"));
    if (authTopActions && guestExpected()) authTopActions.hidden = false;
    // The composer starts with the words it will keep: Agent's new-chat line
    // (same words as agent-chat.js syncComposer), which a guest gets too
    // (app-init.js: guests type, and sign in when they send). A restored
    // session showed the template's, then "Sign in", then Consensus's, then
    // Agent's. A question that waits for the sign-in stands in it already.
    const input = once("input", document.getElementById("questionInput"));
    if (input) {
      if (agentLook || guestExpected()) input.placeholder = window.App.askPlaceholder();
      const waiting = !input.value && waitingDraft(true);
      input.addEventListener("input", event => {
        if (!event.isTrusted && !window.App.nativeChat?.isEdit(event) && !window.App.composerKeys?.isEdit?.(event)) return;
        // A signed-in draft belongs only to this field. Do not copy it to
        // shared browser storage while a remembered session is restoring.
        if (window.auth?.currentUser?.emailVerified
            || (!window.auth?.currentUser && window.App.expectedSession().verified)) {
          if (pageDraft || read(DRAFT_KEY)) saveQuestionDraft("");
        } else saveQuestionDraft(input.value);
      });
      // What already stands in the field, or waits for it, is never replaced.
      const linked = !input.value && !waiting && linkEntry ? linkEntry : "";
      if (linked) {
        window.App.questionLink.filled = true;
        // The field of a guest or of an unconfirmed address is emptied once
        // the sign-in answers and refilled from the draft (firebase.js,
        // restoreQuestionDraft): kept as one for this page (`link`, see
        // waitingDraft), the question survives that.
        if (!window.App.expectedSession().verified) {
          saveQuestionDraft(linked, true);
        }
      }
      // The account's own draft of a new chat (composer-drafts.js) comes last.
      window.App.draftFiles?.seed();
      const draft = waiting || linked || (!input.value && window.App.composerDrafts?.first()) || "";
      if (waiting || linked) window.App.composerDrafts?.prefilled(draft);
      if (draft) {
        input.value = draft;
        draftSeeded = true;
        // The autosizer measures before the first paint, with the stylesheet
        // in place (composer-autosize.js, head bundle).
        requestAnimationFrame(() => {
          window.App.sizeQuestionInput?.(input);
          if (linked) input.scrollTop = 0;
        });
      }
      // On a phone the empty start field rests as the chat's pill, docked at
      // the bottom (composer.css); composer-collapse.js keeps the state. A
      // question already in the field keeps it open. Compare's start does not
      // dock.
      if (!input.value && !watchPage && document.body.classList.contains("is-hero")
        && window.App?.runMode?.preference() !== "compare"
        && window.matchMedia("(max-width: 640px)").matches) {
        document.body.classList.add("composer-collapsed");
      }
    }
    // An account's predicted example questions from the first frame
    // (composer-starters.js): the curated ones swapped out in front of the
    // reader otherwise. Once the row is parsed: something follows the composer.
    const starters = once("starters", document.querySelector(".input-section + *") && document.getElementById("composerStarters"));
    if (starters) {
      window.App.composerStarters?.seed(starters);
      // The control is fully parsed now. Show the same models while the
      // account loads as on the first usable screen (composer-collapse.js).
      if (agentLook && !watchPage && window.matchMedia("(max-width: 640px)").matches) {
        const picker = document.getElementById("composerModelPicker");
        if (picker) document.querySelector(".hero-greeting")?.append(picker);
      }
    }
    // The switch says "Watches" before it is ever painted as "Chat".
    if (!watchPage || window.location.pathname !== "/app/watches") {
      seeded.add("switch");
      seeded.add("watches");
    }
    const tasks = tasksPage && once("tasks", document.getElementById("tasksPageBody"));
    if (tasks) document.getElementById("tasksPage").hidden = false;
    const usage = usagePage && once("usage", document.getElementById("usagePageBody"));
    if (usage) document.getElementById("usagePage").hidden = false;
    const chats = chatsPage && once("chats", document.getElementById("chatsPageBody"));
    if (chats) document.getElementById("chatsPage").hidden = false;
    const projects = projectsPage && once("projects", document.getElementById("projectsPageBody"));
    if (projects) document.getElementById("projectsPage").hidden = false;
    const project = projectPage && once("project", document.getElementById("projectPageMore"));
    if (project) {
      document.getElementById("projectPage").hidden = false;
      document.getElementById("projectPageStart").hidden = window.location.hash.length > 1;
    }
    const watches = once("switch", document.getElementById("viewSwitchWatches"));
    if (watches) {
      const chat = document.getElementById("viewSwitchConsensus");
      chat?.classList.remove("is-active");
      chat?.setAttribute("aria-pressed", "false");
      watches.classList.add("is-active");
      watches.setAttribute("aria-pressed", "true");
      watches.closest(".view-switch")?.setAttribute("data-active", "watches");
    }
    const dashBody = once("watches", document.getElementById("watchDashBody"));
    if (dashBody) {
      document.getElementById("watchDashboard").hidden = false;
      if (!dashBody.childElementCount) {
        dashBody.innerHTML = window.App.watchSkeleton();
        dashBody.setAttribute("aria-busy", "true");
      }
    }
    // The composer as the app will draw it: the
    // chips (with the chat model's reasoning level), the provider marks, the demo button and Send. Every
    // node below is parsed before the composer's end, so the first frame
    // has all of them.
    const families = window.MODEL_FAMILIES || [];
    const lastFamily = families.length ? document.getElementById(families[families.length - 1].checkboxId) : document.body;
    const area = once("families", lastFamily && document.getElementById("modelSelectionArea"));
    if (area) seedFamilies();
    const agentControls = once("agentChip", document.getElementById("agentModelsRetry") && document.getElementById("agentModelControls"));
    if (agentControls && agentLook) {
      agentControls.hidden = false;
      // agent-chat.js keeps the reasoning select hidden: it lives in the chip's menu.
      const effortWrapper = document.getElementById("agentReasoningEffort")?.parentElement;
      if (effortWrapper) effortWrapper.hidden = true;
      // The chat model's name and its reasoning level; its tooltip and full
      // name follow with the model list (model-picker.js).
      seedPickerChip(agentControls.querySelector(".agent-model-picker"), window.App.firstFrame.agentModel(),
        null, window.App.firstFrame.agentEffort(), rememberedPlan());
    }
    const consensusChip = once("consensusChip", document.querySelector(".consensus-model .select-wrapper select") && document.querySelector(".consensus-model"));
    if (consensusChip) {
      if (agentLook) consensusChip.hidden = true;
      else if (!guestExpected()) seedPickerChip(consensusChip.querySelector(".select-wrapper"), consensusChipLabel());
    }
    // "Try the demo" is a one-time offer (demo.js): gone for good once used
    // or typed past, so a reload never shows it for a moment.
    const demo = once("demo", document.querySelector(".chat-input-container .demo-chip"));
    if (demo && read("demoChipDismissed")) demo.remove();
    else if (demo) demo.hidden = false;
    // An empty field sends nothing (disabled in the template); a guest's
    // waiting question can go, and asks for the sign-in (composer-invite.js).
    const send = once("send", document.getElementById("sendButton"));
    if (send && draftSeeded && guestExpected()) {
      send.disabled = false;
      send.setAttribute("aria-disabled", "false");
    }
    const icons = once("icons", document.getElementById("composerModelIcons"));
    if (icons) {
      const plan = agentLook && rememberedPlan();
      seedModelIcons(icons, plan);
      // The reviewers' words stand before their marks in the markup (CSS
      // puts them after), so they are parsed by now.
      const label = document.getElementById("composerModelLabel");
      if (label && plan) {
        // As agent-mode.js draws it: visible under a phone's greeting only.
        document.body.classList.add("asks-own-plan");
        label.parentElement.classList.add("own-plan");
        label.textContent = { auto: "Automatic", claude: "Claude plan", gemini: "Gemini plan" }[plan.plan] || "ChatGPT plan";
        label.dataset.short = window.App.t?.(label.textContent) ?? label.textContent;
        label.hidden = false;
        label.parentElement.setAttribute("aria-label", label.textContent);
      } else if (label && agentLook) {
        const count = checkedFamilies().length;
        const setting = window.App.words.reviewerSetting();
        const words = window.App.words.reviewing(count, setting);
        label.textContent = words;
        // The short form a narrow bar shows (agent-mode.js renderReviewers).
        const short = window.App.words.reviewingShort(count, setting);
        label.parentElement.classList.toggle("reviewers-off", setting === "off");
        label.dataset.short = window.App.t?.(short) ?? short;
        label.hidden = !window.App.words.hasReviewers(count, setting);
        label.parentElement.hidden = label.hidden;
        document.body.classList.toggle("without-reviewers", label.hidden);
        label.parentElement.setAttribute("aria-label", words);
      }
    }
    // The chat list and the account footer of a session being restored.
    const bookmarks = once("bookmarks", document.getElementById("bookmarksContainer"));
    if (bookmarks && restoringAccount() && !bookmarks.childElementCount) bookmarks.innerHTML = bookmarksSkeleton();
    const login = once("login", document.getElementById("loginContainer"));
    if (login && restoringAccount() && !login.childElementCount) {
      login.hidden = false;
      login.innerHTML = loginSkeleton();
    }
    return seeded.size === SEED_KEYS.length;
  }
  if (!seed() && typeof MutationObserver === "function") {
    const observer = new MutationObserver(() => { if (seed()) observer.disconnect(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", () => observer.disconnect(), { once: true });
  }

  document.addEventListener("DOMContentLoaded", () => {
    seed();
    // A session that resolved before this point owns the UI already: the
    // restoring placeholders above never apply to it (restoringAccount).
  });
})();
