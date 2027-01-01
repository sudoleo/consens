// App.planOffer: how somebody finds out that their own plan works here
// (docs/connect.md, "Der Einstieg"): the card of a used-up allowance
// (agent-chat.js), the last row of the model menu (model-picker.js),
// /app#connect, and what plan-hint.js shows on the start screen and in the
// account menu.
//
// It also keeps the wish made on a phone, where nothing can be installed: the
// account remembers it, so the set-up opens once by itself on the computer.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, userSettings } = App;
  if (!connect || !userSettings) return;
  const { PROVIDERS } = connect;
  const OFFER_DAYS = 3;
  const WISH_DAYS = 14;
  const DAY_MS = 86400000;
  const HASH = "#connect";
  const t = (text, vars) => App.t(text, vars);

  function today() {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
  }

  // --- The menu's row: there until a plan is in use ----------------------------

  const resumeKey = "consensio.connectSetup.v1";
  const downloadKey = "consensio.connectStart.v1";
  // A reloaded download tab may never load the dialog again.
  window.addEventListener("storage", event => {
    if (event.key !== downloadKey || event.newValue !== null) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(resumeKey)), used = JSON.parse(event.oldValue);
      if (saved?.view === "wait" && saved.loadedAt && saved.loadedAt === used?.at && saved.uid === used.uid && saved.uid === connect.user()) {
        sessionStorage.removeItem(resumeKey);
        connect.changed();
      }
    } catch (_) { /* no storage */ }
  });
  function unfinished() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(resumeKey));
      return saved?.uid && saved.uid === connect.user() && saved.scope;
    } catch (_) { return false; }
  }

  function row() {
    const plans = connect.allowed();
    if (!plans.length) return null;
    const resume = unfinished();
    if (!resume && connect.inUse()) return null;
    const label = resume ? "Continue setup" : plans.length > 1 ? connect.connectLabel() : PROVIDERS[plans[0]].join;
    return { label, families: plans.map(plan => PROVIDERS[plan].family),
      run: opener => App.connectSetup?.open({ opener }) };
  }

  // --- The card of a used-up allowance -------------------------------------------

  const SPENT = new Set(["agent_tokens_exhausted", "agent_token_reservation"]);

  // The offer to somebody without a connected plan stands on three days at
  // most: by then the person has had a chance to see it.
  function due() {
    const seen = userSettings.get("plan_offer");
    return !seen || seen.last === today() || seen.days < OFFER_DAYS;
  }
  function count() {
    const seen = userSettings.get("plan_offer");
    if (seen?.last === today()) return;
    userSettings.set("plan_offer", { days: Math.min(OFFER_DAYS, (seen?.days || 0) + 1), last: today() });
  }

  function offer() {
    if (connect.status() !== "ready") return null;
    const plans = connect.allowed();
    const of = plan => ({ family: PROVIDERS[plan].family });
    const ready = connect.firstReady(plans);
    if (ready) {
      const vars = { provider: PROVIDERS[ready.plan].name };
      return { ...of(ready.plan), words: t("Your {provider} plan can answer now in a new chat.", vars),
        action: [`ask-plan:${ready.id}`, t("Ask with your {provider} plan", vars)] };
    }
    for (const plan of plans) {
      const away = connect.side(plan).parts.find(part => part.kind === "offline");
      if (away) {
        return { ...of(plan), words: t("Your {provider} plan can answer as soon as {computer} is on.",
          { provider: PROVIDERS[plan].name, computer: away.device.name }) };
      }
    }
    if (!plans.length || connect.inUse() || !due()) return null;
    if (plans.length > 1) {
      return { family: "", counts: true, words: connect.requirements(),
        action: ["connect:", t(connect.connectLabel())] };
    }
    return { ...of(plans[0]), counts: true, words: connect.requirements(),
      action: [`connect:${plans[0]}`, t(PROVIDERS[plans[0]].join)] };
  }

  // `clock`: when the allowance is full again; `kept`: the message is back in
  // the field. Null for an account without plans, which keeps the plain line.
  function card(code, { clock, kept = false } = {}) {
    if (!SPENT.has(code) || !connect.allowed().length) return null;
    const empty = code === "agent_tokens_exhausted";
    return { tone: "partial", title: empty ? "Today’s allowance is used up" : "Today’s allowance isn’t enough for this",
      body: empty ? t("It is full again at {time}.", { time: clock }) : t("Try a smaller model, or ask again from {time}.", { time: clock }),
      now: kept ? "Your message is back in the field." : "",
      actions: empty ? [] : [["choose-model", "Try a smaller model"]], offer: offer() };
  }

  function draw({ family, words, action, counts }) {
    const box = document.createElement("div");
    box.className = "plan-card-offer";
    const said = document.createElement("p");
    said.textContent = words;
    const logo = family && App.createModelMark?.(family);
    if (logo) {
      const mark = document.createElement("span");
      mark.className = "connect-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.append(logo);
      box.append(mark);
    }
    box.append(said);
    if (action) {
      const press = document.createElement("button");
      Object.assign(press, { type: "button", className: "connect-btn is-small is-light", textContent: action[1] });
      press.dataset.action = action[0];
      // Interest starts the days anew.
      if (counts) press.addEventListener("click", () => userSettings.set("plan_offer", null));
      box.append(press);
    }
    // Not while the thread is being drawn: a setting draws it again.
    if (counts) setTimeout(count, 0);
    return box;
  }

  // --- The wish ------------------------------------------------------------------

  function wish() {
    const kept = userSettings.get("plan_wish");
    if (!kept) return null;
    const age = (Date.parse(today()) - Date.parse(kept.day)) / DAY_MS;
    // A day ahead: made in another time zone.
    return age >= -1 && age <= WISH_DAYS ? kept : null;
  }
  const want = scope => userSettings.set("plan_wish", { day: today(), opened: false, ...(scope ? { scope } : {}) });
  const settle = () => { if (userSettings.get("plan_wish")) userSettings.set("plan_wish", null); };
  function opened() {
    const kept = wish();
    if (kept && !kept.opened) userSettings.set("plan_wish", { ...kept, opened: true });
  }

  // On the computer, once: only when nothing else is open and the account's
  // own values are known, so a second computer does not ask again.
  function openOnce() {
    const kept = wish();
    if (App.ignoredSignInLink || !kept || kept.opened || connect.handheld() || !userSettings.status().loaded) return;
    if (!connect.allowed().length || connect.status() !== "ready" || connect.inUse()) return;
    if (document.visibilityState === "hidden" || document.querySelector("dialog[open]") || window.location.hash === HASH) return;
    opened();
    App.connectSetup?.open({ scope: kept.scope, chooseDevice: Boolean(connect.devices().length), freshLink: true });
  }
  // The set-up is not part of the start (later.js), but it has to look for the
  // computer a phone waits for, and to answer the link a phone hands over.
  function setUpAhead() {
    if (App.reloadingAfterSignIn || connect.status() !== "ready" || !connect.allowed().length) return;
    if (window.location.hash === HASH || (connect.handheld() && wish())) App.later?.load("connect-setup");
  }

  // The start screen's line and the account menu's row: only for who has connected nothing.
  function hintAhead() {
    if (connect.status() === "ready" && connect.allowed().length && !connect.devices().length) App.later?.load("plan-hint", { quiet: true });
  }

  // --- /app#connect -----------------------------------------------------------------
  // The guest's intention lives in the link. A synced wish belongs only
  // to the signed-in person who explicitly sent setup from a phone.

  let asked = false;
  function atTheDoor() {
    if (window.location.hash !== HASH || !App.authState?.known) return;
    const user = window.auth?.currentUser;
    if (!user) {
      if (asked || App.authState.uid || !App.openAuthModal) return;
      asked = true;
      const at = App.connectTarget?.();
      if (at) setTimeout(() => {
        if (!App.connectTarget() && !window.auth?.currentUser) App.forgetConnectTarget();
      }, Math.max(0, at + 600000 - Date.now()));
      App.openAuthModal("login", null, "connect", { lead: "Log in to connect your computer." });
      return;
    }
    if (App.reloadingAfterSignIn || App.planAccess?.uid !== user.uid || connect.allowed().length) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    App.forgetConnectTarget?.();
    App.toast?.({ message: "Your own plans aren’t available for this account yet.",
      action: { label: "Switch account", onAction: () => App.switchConnectAccount?.() } });
  }

  const later = run => () => setTimeout(run, 0);
  window.addEventListener("hashchange", () => {
    asked = false;
    atTheDoor();
    if (window.location.hash !== HASH || !connect.allowed().length || connect.status() !== "ready") return;
    if (!App.later?.ready("connect-setup")) return setUpAhead();
    App.connectSetup?.openFromAddress?.();
  });
  window.addEventListener("consensio:auth-state", later(atTheDoor));
  // This module is present even when setup has never been loaded in this tab.
  function forgetSetup() {
    try { sessionStorage.removeItem(resumeKey); sessionStorage.removeItem("consensio.desktopCall.v1"); sessionStorage.removeItem("consensio.connectSwitch.v1"); } catch (_) { /* no storage */ }
    try { localStorage.removeItem(downloadKey); } catch (_) { /* no storage */ }
  }
  let owner = connect.user();
  connect.subscribe(change => {
    if (!change?.account) return;
    if (owner && owner !== connect.user()) forgetSetup();
    owner = connect.user();
  });
  connect.subscribe(later(() => { atTheDoor(); openOnce(); setUpAhead(); hintAhead(); }));
  userSettings.onChange(["plan_wish"], later(openOnce));
  setTimeout(atTheDoor, 0);

  App.planOffer = Object.freeze({ row, card, draw, wish, want, settle, opened, forgetSetup, spent: code => SPENT.has(code) });
})();
