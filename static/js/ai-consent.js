// =====================================================================
// ai-consent.js
// App.aiConsent: before an account's first question goes to the AI
// providers, it agrees once (app/services/ai_consent.py; App Store
// guideline 5.1.2(i), and the web asks the same). The question is the
// last step of the first-run dialog (first-run.js), which also sets the
// account up; its choices are written only with the yes.
//
//   set(uid, given)   firebase.js after /user_status (its ai_consent)
//   clear()           on sign-out
//   ensure()          window.sendQuestion awaits it before Agent or Compare,
//                     as do dictation, a Watch's start (watch-composer.js, agent-watch.js)
//                     and Remember/Correct memory (memory-edit.js):
//                     true = send; false = closed without a yes (the draft stays)
//   ensure({ certain: true, plan })   before a message to the user's own
//                     plan (agent-chat.js): it goes to their computer, past
//                     the server's gate, so only a yes that is known sends it.
//                     `plan` alone picks the dialog's words (query-send.js)
//   refused(fields)   a refusal with code ai_consent_required (agent-chat.js
//                     failRun, query-send.js finishFailed, the three above):
//                     the next Send asks
//
// Not known yet (no status, or a status without the field) asks nothing:
// the server is the gate; its refusal makes the next Send ask.
// Loaded in the "auth" group after first-run.js; used at runtime only.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const REQUIRED = "ai_consent_required";
  let account = { uid: "", given: null };
  let asking = null;

  function currentUid() {
    return window.auth?.currentUser?.uid || "";
  }

  function set(uid, given) {
    account = { uid: String(uid || ""), given: typeof given === "boolean" ? given : null };
  }

  function clear() {
    account = { uid: "", given: null };
  }

  function needed() {
    return account.given === false && account.uid !== "" && account.uid === currentUid();
  }

  // The providers of the registry's model families with their logos
  // (window.MODEL_FAMILIES, config.get_model_families): the dialog names
  // what actually runs.
  function providers() {
    const families = Array.isArray(window.MODEL_FAMILIES) ? window.MODEL_FAMILIES : [];
    return families
      .map(family => ({ text: family.citationLabel || family.label, icon: family.icon, iconClass: family.iconClass }))
      .filter(item => item.text);
  }

  async function record(uid, signal) {
    const user = window.auth?.currentUser;
    if (!user || user.uid !== uid) return false;
    try {
      return await App.withRequestDeadline(async requestSignal => {
        const token = await user.getIdToken();
        if (currentUid() !== uid) return false;
        const response = await fetch("/api/my/ai-consent", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          signal: requestSignal,
        });
        return response.ok;
      }, { signal });
    } catch (_) {
      return false;
    }
  }

  // `plan`: the name of the user's own plan that answers. The yes is the same
  // one, so the dialog says that it holds for consens' models too; how much
  // of a review to show is no question for an answer without one.
  async function ask(plan) {
    const uid = account.uid;
    // The providers are every family the app may use; a question goes to
    // only some, and the dialog says so. Not "only the ones you chose": the
    // chat's title and other helpers run on models of their own
    // (privacy.html #providers).
    const choice = await App.firstRun.ask({ providers: providers(), onAgree: signal => record(uid, signal),
      ...(plan ? { steps: ["consent"], lead: App.t("Your question goes to {provider} through your computer. If you pick a model from consens later, your yes holds there too.", { provider: plan }) } : {}) });
    if (!choice || currentUid() !== uid || account.uid !== uid) return false;
    account.given = true;
    if (!plan) App.firstRun.apply(choice);
    return currentUid() === uid && account.uid === uid;
  }

  function ensure({ certain = false, plan = "" } = {}) {
    if (certain) {
      const uid = currentUid();
      if (!uid) return Promise.resolve(false);
      if (account.uid !== uid) account = { uid, given: null };
      if (account.given === null) account.given = false;
      if (needed() && !App.firstRun) return Promise.resolve(false);
    }
    if (!needed() || !App.firstRun) return Promise.resolve(true);
    // A second Send while the question is open waits for the same answer.
    asking = asking || ask(plan).finally(() => { asking = null; });
    return asking;
  }

  function refused(fields) {
    const code = String(fields?.code || fields?.error_code || "");
    if (code !== REQUIRED) return false;
    const uid = currentUid();
    if (uid) account = { uid, given: false };
    return true;
  }

  App.aiConsent = { set, clear, needed, ensure, refused, providers };
})();
