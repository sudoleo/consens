// =====================================================================
// first-run.js
// App.firstRun: the dialog a new account sees before its first question
// goes out (ai-consent.js asks through it). Two short steps:
//
//   setup     how much of a review to show and whether to use memory
//   consent   who answers and the agreement to send the question there
//
// onAgree saves consent while the sheet is still open. A failed save keeps
// the draft and the choices here. Closing the sheet never sends a question.
//
//   const choice = await App.firstRun.ask({ providers });
//     null                the X, Escape or the backdrop: nothing was agreed
//     { view, memory, audio? }    audio is present only for an explicit opt-in
//   App.firstRun.apply(choice)   writes the choice to the account
//
// A view is a reading habit, not a list of features: someone who has not
// seen an answer yet cannot judge "highlights" or "detailed progress", but
// can say how much they want to see. Both choices have an answer already,
// so two clicks take a person in a hurry through.
//
// There is no "Not now" button: a way out beside the way on invites people
// to leave before they have seen an answer. The X says no just as well.
// Loaded in the "auth" group after confirm-dialog.js and before
// ai-consent.js; styles in first-run.css.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // null: the app's default (user_settings.py), so a later change of that
  // default reaches these accounts too.
  const VIEWS = Object.freeze({
    answer: Object.freeze({ consensus_highlights: "critical", detailed_progress: null }),
    doubts: Object.freeze({ consensus_highlights: null, detailed_progress: null }),
    all: Object.freeze({ consensus_highlights: "all", detailed_progress: true }),
  });
  const DEFAULT_VIEW = "doubts";
  const CLOSE_ICON = '<svg class="close-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M4 4l8 8M12 4l-8 8"/></svg>';

  let dialog = null;
  let pending = null;

  function t(text, params) {
    return App.t ? App.t(text, params) : text;
  }

  function viewText(view) {
    if (view === "answer") return [t("Brief"), t("Only the most important objections are marked.")];
    if (view === "all") return [t("All details"), t("Follow each step and see where models agree, too.")];
    return [t("Objections"), t("See corrections and where the models disagree.")];
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // The two amounts share one place, so the correction moves no words.
  // The accessible example describes the result, never the transient error.
  function scene() {
    const stage = element("div", "first-run-stage");
    stage.setAttribute("role", "img");
    const example = element("div", "first-run-example");
    example.setAttribute("aria-hidden", "true");
    const price = element("span", "first-run-price");
    price.append(element("span", "is-old", t("€75")), element("span", "is-new", t("€70")));
    const line = element("p", "first-run-answer");
    line.append(price, " ", element("span", "first-run-mark", t("including fees")), ".");
    const status = element("div", "first-run-status");
    const phases = element("span", "first-run-phases");
    phases.append(
      element("span", "is-step", t("Checking the total…")),
      element("span", "is-done", t("One model says the fees are extra.")),
      element("span", "is-brief", t("Total corrected")));
    status.append(element("span", "first-run-reviewers"), phases);
    example.append(element("p", "first-run-ask", t("Two tickets at €35 each. How much in total?")), line, status);
    stage.append(example);
    return stage;
  }

  function closeButton() {
    const button = element("button", "close close-button");
    button.type = "button";
    button.setAttribute("aria-label", t("Close"));
    button.innerHTML = CLOSE_ICON;
    return button;
  }

  function option(id, title, detail) {
    const row = element("label", "first-run-memory");
    const words = element("span", "first-run-memory-words");
    words.append(element("strong", "", title), element("small", "", detail));
    const toggle = element("span", "switch");
    const input = element("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.id = id;
    toggle.append(input, element("span", "slider"));
    row.append(words, toggle);
    return row;
  }

  function build() {
    if (dialog?.isConnected) return dialog;
    dialog = element("dialog", "modal confirm-dialog first-run-dialog");
    dialog.id = "firstRunDialog";
    const content = element("div", "modal-content confirm-modal-content first-run-content");

    const setup = element("div", "first-run-step");
    setup.dataset.step = "setup";
    const pitch = element("h2", "", t("How much do you want to see?"));
    pitch.id = "firstRunSetupTitle";
    pitch.tabIndex = -1;
    const views = element("div", "first-run-views");
    views.setAttribute("role", "radiogroup");
    views.setAttribute("aria-labelledby", pitch.id);
    Object.keys(VIEWS).forEach(key => {
      const [name, says] = viewText(key);
      const row = element("label", "first-run-view");
      const input = element("input");
      input.type = "radio";
      input.name = "firstRunView";
      input.value = key;
      input.setAttribute("aria-description", says);
      row.append(input, element("span", "", name));
      views.append(row);
    });
    const sample = scene();
    const caption = element("p", "first-run-caption");
    caption.setAttribute("aria-live", "polite");

    const memory = option("firstRunMemory", t("Use memory"),
      t("Remember your preferences for future chats."));
    const next = element("button", "btn-pro first-run-next");
    next.type = "button";
    setup.append(pitch, views, caption, sample, memory, next);

    const consent = element("div", "first-run-step");
    consent.dataset.step = "consent";
    const head = element("div", "first-run-head");
    const back = element("button", "first-run-back");
    back.type = "button";
    back.setAttribute("aria-label", t("Go back"));
    back.innerHTML = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
    const title = element("h2", "", t("Who gets your question?"));
    title.id = "firstRunConsentTitle";
    title.tabIndex = -1;
    head.append(back, title);
    const body = element("p", "first-run-lead", t("Your question only goes to the models working on it."));
    const providers = element("details", "first-run-providers");
    const summary = element("summary");
    summary.append(element("span", "first-run-logos"), element("span", "first-run-providers-more", t("AI providers")));
    const list = element("ul", "confirm-modal-list");
    list.setAttribute("data-i18n-skip", "");
    providers.append(summary, list);
    const note = element("p", "confirm-modal-note");
    const anchor = element("a", "", t("More in the privacy notice"));
    anchor.href = "/privacy#providers";
    anchor.target = "_blank";
    anchor.rel = "noopener";
    note.append(anchor);
    const accept = element("button", "btn-pro confirm-accept");
    accept.type = "button";
    const audio = option("firstRunAudioConsent", t("Allow dictation (optional)"), "");
    audio.id = "firstRunAudio";
    const error = element("p", "first-run-error");
    error.setAttribute("role", "alert");
    consent.append(head, body, providers, note, audio, error, accept);

    content.append(closeButton(), setup, consent);
    dialog.append(content);
    document.body.append(dialog);

    App.modalDialog?.bind(dialog, { onClose: () => answer(null) });
    views.addEventListener("change", () => {
      showView();
      App.haptic?.("selection");
    });
    [memory, audio].forEach(row => row.addEventListener("change", () => App.haptic?.("light")));
    const move = step => {
      const draw = () => showStep(step);
      if (App.popover?.turn) App.popover.turn(content, draw, { back: step === "setup" });
      else draw();
      content.scrollTop = 0;
      (step === "setup" ? pitch : title).focus({ preventScroll: true });
    };
    next.addEventListener("click", () => {
      if (!dialog.classList.contains("has-consent")) return finish(chosen());
      move("consent");
    });
    back.addEventListener("click", () => move("setup"));
    dialog.querySelector(".close-button").addEventListener("click", () => finish(null));
    accept.addEventListener("click", async () => {
      const request = pending;
      if (!request || request.controller) return;
      const choice = chosen();
      if (!request.onAgree) return finish(choice);
      request.controller = new AbortController();
      saving(true);
      const ok = await request.onAgree(request.controller.signal);
      if (pending !== request || !dialog.open) return;
      request.controller = null;
      saving(false);
      if (ok) return finish(choice);
      error.textContent = t("Your consent could not be saved. Try again.");
      accept.scrollIntoView({ block: "nearest" });
    });
    return dialog;
  }

  // The answer before the close: closing settles the rest as a no.
  function finish(value) {
    answer(value);
    if (App.modalDialog) App.modalDialog.close(dialog);
    else dialog.close();
  }

  function chosen() {
    const view = dialog.querySelector('input[name="firstRunView"]:checked')?.value;
    return {
      view: Object.prototype.hasOwnProperty.call(VIEWS, view) ? view : DEFAULT_VIEW,
      memory: dialog.querySelector("#firstRunMemory").checked,
      ...(dialog.querySelector("#firstRunAudioConsent").checked ? { audio: true } : {}),
    };
  }

  function showView() {
    const { view } = chosen();
    dialog.dataset.view = view;
    dialog.querySelector(".first-run-caption").textContent = viewText(view)[1];
    dialog.querySelector(".first-run-stage").setAttribute("aria-label", view === "answer"
      ? t("Example: two tickets at €35 each cost €70.")
      : t("Example: the total is corrected to €70. One model says the fees are extra."));
  }

  function saving(busy) {
    const accept = dialog.querySelector(".confirm-accept");
    accept.disabled = busy;
    accept.textContent = busy ? t("Saving…") : t("Agree and start");
    dialog.querySelector(".first-run-error").textContent = "";
    dialog.querySelector(".first-run-back").disabled = busy;
    dialog.querySelector("#firstRunAudioConsent").disabled = busy;
  }

  function showStep(step) {
    dialog.dataset.step = step;
    dialog.querySelector(".first-run-content").querySelectorAll(".first-run-step").forEach(panel => {
      panel.hidden = panel.dataset.step !== step;
    });
    dialog.setAttribute("aria-labelledby", step === "consent" ? "firstRunConsentTitle" : "firstRunSetupTitle");
  }

  function fillProviders(items) {
    const rows = (Array.isArray(items) ? items : []).filter(item => item?.text).map(item => {
      const row = element("li");
      if (item.icon) {
        const icon = element("img", ["confirm-modal-list-icon", item.iconClass].filter(Boolean).join(" "));
        icon.src = String(item.icon);
        icon.alt = "";
        row.append(icon);
      }
      row.append(element("span", "", String(item.text)));
      return row;
    });
    const providers = dialog.querySelector(".first-run-providers");
    providers.querySelector("ul").replaceChildren(...rows);
    const logos = rows.map(row => row.querySelector("img")?.cloneNode()).filter(Boolean);
    providers.querySelector(".first-run-logos").replaceChildren(...logos);
    // The example shows a small selection of the same logos.
    dialog.querySelector(".first-run-reviewers").replaceChildren(...logos.slice(0, 3).map(logo => logo.cloneNode()));
    // Without logos there is no row to stand for the names: show them.
    providers.open = logos.length < rows.length;
  }

  function answer(value) {
    if (!pending) return;
    const { resolve, controller } = pending;
    controller?.abort();
    pending = null;
    resolve(value);
  }

  // steps: both by default; ["consent"] asks only for the agreement (its
  // answer then carries the default view), ["setup"] only the two choices.
  function ask({ providers = [], steps = ["setup", "consent"], onAgree } = {}) {
    const node = build();
    answer(null);
    fillProviders(providers);
    node.querySelector(`input[name="firstRunView"][value="${DEFAULT_VIEW}"]`).checked = true;
    node.querySelector("#firstRunMemory").checked = false;
    const setup = steps.includes("setup");
    const consent = steps.includes("consent");
    const audio = node.querySelector("#firstRunAudio");
    audio.hidden = !consent || !App.dictation?.offerConsent();
    audio.querySelector("input").checked = false;
    if (!audio.hidden) audio.querySelector("small").textContent = App.dictation.disclosure();
    node.classList.toggle("has-consent", consent);
    node.querySelector(".first-run-next").textContent = consent ? t("Next") : t("Done");
    node.querySelector(".first-run-back").hidden = !setup;
    node.querySelector(".first-run-content").scrollTop = 0;
    saving(false);
    showView();
    showStep(setup ? "setup" : "consent");
    return new Promise(resolve => {
      pending = { resolve, onAgree };
      const focus = node.querySelector(setup ? "#firstRunSetupTitle" : "#firstRunConsentTitle");
      if (App.modalDialog) App.modalDialog.open(node, { focus });
      else node.showModal();
    });
  }

  function apply(choice) {
    const view = VIEWS[choice?.view];
    if (!view) return;
    Object.entries(view).forEach(([name, value]) => {
      if (value !== null) App.userSettings?.set?.(name, value, { source: "first_run" });
    });
    // What the dialog promises in every view, the agent correcting its
    // answer with the reviewers' findings, is the default (findings_to_agent).
    if (choice.memory) App.userMemory?.enableAgentMemory?.("first_run");
    App.trackAppEvent?.("app_first_run", { view: choice.view, memory: choice.memory === true });
  }

  App.firstRun = { VIEWS, DEFAULT_VIEW, ask, apply };
})();
