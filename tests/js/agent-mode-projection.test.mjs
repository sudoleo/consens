import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// The run view is a projection of the selected run. When nothing is selected
// -- a saved bookmark was opened while a run keeps going -- it has to fall
// back to the controls instead of reading a run that is not there.
const BODY = `
  <button id="attachTrigger"></button>
  <div id="runModeControl" class="attach-menu-modes"><select id="runModeSelect" hidden>
    <option value="compare">Compare</option></select></div>
  <select id="runModeSetting"><option value="agent">Agent</option><option value="compare">Compare</option></select>
  <div id="composerTools">
    <p id="composerModeDescription"></p>
  </div>
  <button id="composerModelPicker" aria-label="Configure models for your next question" title="Configure models">
    <span id="composerModelLabel" hidden></span><span id="composerModelIcons"></span></button>
  <div id="composerModeBar" hidden><p id="composerComparisonStatus"></p></div>
  <label><input id="reasoningToggle" type="checkbox"></label><button id="attachUploadOption"></button>
  <button id="agentReasoningMenuOption" hidden></button><span id="agentReasoningMenuState"></span>
  <button id="agentComparisonMenuOption" hidden></button>
  <input type="checkbox" id="openaiCheck" checked>
  <select id="openaiModelSelect"><option value="gpt" data-model-label="GPT">GPT</option></select>
  <span id="openaiModelText">GPT</span>
  <div id="openaiResponse" class="response-box"><div class="collapsible-content"></div></div>
`;

// An account with Agent access in a new chat whose composer is not Agent's
// (isSelected false): the tests read the shared controls.
function boot({ mode = "agent", files = [] } = {}) {
  return loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/agent-mode.js", ...files], {
    body: BODY,
    before(window) {
      window.App = {
        modelPrefs: [{
          key: "OpenAI",
          label: "OpenAI",
          checkId: "openaiCheck",
          selectId: "openaiModelSelect",
          textId: "openaiModelText",
          responseId: "openaiResponse"
        }],
        getModelOptionLabel: option => option?.textContent || "",
        getSelectedModelCount: () => 1,
        initCustomModelPicker: vi.fn(),
        trackAppEvent: vi.fn()
      };
      window.App.agentChat = { isSelected: () => false, modeState: () => ({ family: null, canUse: true, pending: false }) };
      window.localStorage.setItem("runMode", mode);
      window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
    }
  });
}

describe("agent mode panel projection", () => {
  it('moves Beta tools into the plus menu after chat start', async () => {
    const {window, document, dom} = boot({mode: "compare"});
    window.App.agentChat = {isSelected: () => true, modeState: () => ({family: 'agent', canUse: true, pending: false})};
    window.App.openModelPicker = vi.fn();
    document.body.insertAdjacentHTML('beforeend', '<select id="agentModelDropdown"></select><select id="agentReasoningEffort" data-available="true"><option value="high">High</option></select>');
    document.body.classList.remove('is-hero');
    window.App.renderComposerMode();
    expect(document.getElementById('composerModeBar').hidden).toBe(true);
    // An open Agent chat shows Agent; Compare needs a new chat.
    const select = document.getElementById('runModeSelect');
    expect(select.value).toBe('agent');
    expect(select.querySelector('[value="compare"]').disabled).toBe(true);
    expect(select.querySelector('[value="compare"]').dataset.description).toBe('Available in a new chat');
    expect(document.getElementById('runModeControl').hidden).toBe(true);
    expect(document.getElementById('agentReasoningMenuOption').hidden).toBe(false);
    expect(document.getElementById('reasoningToggle').closest('label').hidden).toBe(true);
    select.value = 'compare';
    select.dispatchEvent(new window.Event('change'));
    expect(window.localStorage.getItem('runMode')).toBe('compare');
    expect(select.value).toBe('agent');
    // An open Agent chat names its fixed mode on the (+) trigger only.
    expect(document.getElementById('attachTrigger').title).toBe('Chat options');
    // The (+) menu's entry, the only Reasoning button (the chip shows the
    // level beside a chat model it names). The control that
    // asked travels along (a guest's login dialog gives the focus back to it).
    document.getElementById('agentReasoningMenuOption').click();
    expect(window.App.openModelPicker).toHaveBeenCalledWith(document.getElementById('agentModelDropdown'),
      {secondary: true, trigger: document.getElementById('attachTrigger')});
    expect(document.getElementById('agentReasoningMenuState').textContent).toBe('High');
    document.body.classList.add('is-hero');
    await vi.waitFor(() => expect(document.getElementById('composerTools').hidden).toBe(false));
    expect(document.getElementById('reasoningToggle').checked).toBe(false);
    window.App.agentChat.isSelected = () => false;
    window.App.agentChat.modeState = () => ({family: null, canUse: true, pending: false});
    window.App.renderComposerMode();
    expect(document.getElementById('runModeSelect').value).toBe('compare');
    expect(document.getElementById('runModeControl').hidden).toBe(false);
    // The mode is the first group of the (+) menu: two rows, the current one pressed.
    const rows = [...document.querySelectorAll('#runModeControl .attach-menu-mode')];
    expect(rows.map(row => row.dataset.value)).toEqual(['agent', 'compare']);
    expect(rows.find(row => row.dataset.value === 'compare').getAttribute('aria-pressed')).toBe('true');
    // No "Beta" badge: the Agent is the product.
    expect(rows.find(row => row.dataset.value === 'agent').querySelector('.attach-menu-label').textContent).toBe('Agent');
    expect(document.getElementById('attachTrigger').title).toBe('Mode, files and options');
    rows.find(row => row.dataset.value === 'agent').click();
    expect(window.localStorage.getItem('runMode')).toBe('agent');
    expect(rows.find(row => row.dataset.value === 'agent').getAttribute('aria-pressed')).toBe('true');
    window.App.runMode.set('compare');
    expect(document.getElementById('agentReasoningMenuOption').hidden).toBe(true);
    expect(document.getElementById('reasoningToggle').closest('label').hidden).toBe(false);
    dom.window.close();
  });

  it("uses one rule for every mode: tools and marks on the start screen, only a comparison's status under a chat", async () => {
    const { window, document, dom } = boot();
    const tools = document.getElementById('composerTools');
    const marks = document.getElementById('composerModelPicker');
    const bar = document.getElementById('composerModeBar');
    document.body.classList.add('is-hero');
    await Promise.resolve();
    for (const mode of ['compare', 'agent']) {
      window.App.runMode.set(mode);
      expect(tools.hidden).toBe(false);
      expect(marks.hidden).toBe(false);
      expect(bar.hidden).toBe(true);
    }
    document.body.classList.remove('is-hero');
    await Promise.resolve();
    for (const mode of ['compare', 'agent']) {
      window.App.runMode.set(mode);
      expect(tools.hidden).toBe(true);
      expect(marks.hidden).toBe(true);
      expect(bar.hidden).toBe(true);
    }
    // A comparison on screen keeps its status line under the field, no tools.
    window.App.answerReader = {directSummary: () => '2 of 2 ready', directCounts: () => ({ready: 2, total: 2})};
    window.App.runMode.set('compare');
    expect(bar.hidden).toBe(false);
    expect(document.getElementById('composerComparisonStatus').textContent).toBe('2 of 2 ready.');
    expect(tools.hidden).toBe(true);
    dom.window.close();
  });

  it("shows the start tools, hides them in a chat in every mode and brings them back on the start screen", async () => {
    const { window, document, dom } = boot();
    const tools = document.getElementById('composerTools');
    document.body.classList.add('is-hero');
    await Promise.resolve();
    expect(tools.hidden).toBe(false);
    document.body.classList.remove('is-hero');
    await Promise.resolve();
    expect(tools.hidden).toBe(true);
    window.App.runMode.set('compare');
    expect(tools.hidden).toBe(true);
    window.App.runMode.set('agent');
    document.body.classList.add('is-hero');
    await Promise.resolve();
    expect(tools.hidden).toBe(false);
    dom.window.close();
  });

  it("keeps the mode choice independent of a frozen run and synchronizes selector and settings", () => {
    const { window, document, dom } = boot();
    window.projectAgentModeRun({runId: 'direct', config: {agentMode: false}});
    const select = document.getElementById('runModeSelect');
    const setting = document.getElementById('runModeSetting');
    expect(select.value).toBe('agent');
    expect([...select.options].map(option => option.value)).toEqual(['compare', 'agent']);
    expect([...setting.options].map(option => option.value)).toEqual(['agent', 'compare']);
    expect(document.getElementById('composerModeBar').hidden).toBe(true);
    expect(document.getElementById('composerModeDescription').textContent).toContain('research, files and tools');
    select.value = 'compare';
    select.dispatchEvent(new window.Event('change'));
    expect(window.localStorage.getItem('runMode')).toBe('compare');
    expect(window.App.trackAppEvent).toHaveBeenCalledWith('app_run_mode_changed', {mode: 'compare', previous: 'agent', source: 'composer'});
    expect(setting.value).toBe('compare');
    expect(document.getElementById('composerModeBar').hidden).toBe(true);
    expect(document.getElementById('composerModeDescription').textContent).toBe('Answers side by side.');
    setting.value = 'agent';
    setting.dispatchEvent(new window.Event('change'));
    expect(select.value).toBe('agent');
    expect(document.getElementById('composerModeBar').hidden).toBe(true);
    dom.window.close();
  });

  it("updates selected model marks and clears stale direct-result summaries", () => {
    const {window, document, dom} = boot();
    window.App.answerReader = {directSummary: () => '1 of 2 ready · 1 unavailable'};
    window.updateAgentModeUI();
    expect(document.getElementById('composerComparisonStatus').textContent).toBe('1 of 2 ready · 1 unavailable.');
    expect(document.querySelector('.composer-model-icon').getAttribute('aria-label')).toContain('GPT');
    document.getElementById('openaiCheck').checked = false;
    window.App.answerReader.directSummary = () => null;
    window.updateAgentModeUI();
    expect(document.getElementById('composerModelIcons').children.length).toBe(0);
    expect(document.getElementById('composerComparisonStatus').hidden).toBe(true);
    dom.window.close();
  });

  // The narrow form came out of the words with an English pattern: on the
  // German page it stayed the whole sentence, cut off.
  it("builds the narrow comparison status from numbers, in any language", () => {
    const {window, document, dom} = boot();
    window.App.answerReader = {directSummary: () => '5 von 6 bereit · 1 nicht verfügbar',
      directCounts: () => ({ready: 5, total: 6, unavailable: 1})};
    window.updateAgentModeUI();
    const status = document.getElementById('composerComparisonStatus');
    expect(status.textContent).toBe('5 von 6 bereit · 1 nicht verfügbar.');
    expect(status.dataset.compact).toBe('5/6 · 1!');
    window.App.answerReader.directCounts = () => ({ready: 2, total: 2, unavailable: 0});
    window.App.answerReader.directSummary = () => '2 von 2 bereit';
    window.updateAgentModeUI();
    expect(status.dataset.compact).toBe('2/2');
    dom.window.close();
  });
  // With Agent the reviewers say what they do next to their
  // marks under the field; in a chat, where the bar steps aside, their marks
  // stand before the chip, which names the chat model (model-picker.js).
  it("gives the reviewers their own control with Agent", () => {
    const { window, document, dom } = loadScripts(["static/js/app-text.js", "static/js/user-settings.js",
      "static/js/run-mode.js", "static/js/agent-mode.js"], {
      body: BODY + `<button id="composerReviewers" hidden><span id="composerReviewerIcons"></span><span id="composerReviewersLabel"></span></button>`,
      before(window) {
        window.App = { modelPrefs: [{ key: "OpenAI", label: "OpenAI", provider: "openai", checkId: "openaiCheck",
          selectId: "openaiModelSelect", textId: "openaiModelText", responseId: "openaiResponse" }],
          getModelOptionLabel: option => option?.textContent || "", getSelectedModelCount: () => 1,
          initCustomModelPicker: vi.fn(), trackAppEvent: vi.fn() };
        window.localStorage.setItem("runMode", "agent");
        window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      }
    });
    let agent = false;
    window.App.agentChat = { isSelected: () => agent, looksAgent: () => agent,
      modeState: () => ({ family: "agent", canUse: true, pending: false }) };
    const picker = document.getElementById("composerModelPicker");
    const label = document.getElementById("composerModelLabel");
    const reviewers = document.getElementById("composerReviewers");
    document.body.classList.add("is-hero");
    window.App.renderComposerMode();
    expect(label.hidden).toBe(true);
    expect(reviewers.hidden).toBe(true);
    expect(picker.getAttribute("aria-label")).toBe("Configure models for your next question");

    agent = true;
    window.App.renderComposerMode();
    expect(label.hidden).toBe(false);
    expect(label.textContent).toBe("1 AI cross-checks");
    expect(picker.getAttribute("aria-label")).toBe("1 AI cross-checks");
    expect(picker.title).toBe("Choose the reviewers of the agent’s work");
    // The start screen has its marks before the chip: no second control.
    expect(picker.hidden).toBe(false);
    expect(reviewers.hidden).toBe(true);

    // Enter the chat while the start mark is waiting for its retry.
    const source = document.querySelector("#composerModelIcons .composer-model-icon");
    source.innerHTML = '<span class="model-mark-fallback">OA</span>';
    window.App.createModelMark = provider => Object.assign(document.createElement("img"), { src: `/${provider}.svg` });
    document.body.classList.remove("is-hero");
    window.App.renderComposerMode();
    expect(document.getElementById("composerTools").hidden).toBe(true);
    expect(picker.hidden).toBe(true);
    expect(reviewers.hidden).toBe(false);
    expect(reviewers.getAttribute("aria-label")).toBe("1 AI cross-checks");
    // In words beside the marks, and what they do in the tooltip.
    expect(document.getElementById("composerReviewersLabel").textContent).toBe("1 AI cross-checks");
    // Its short form for a narrow field, the same on the start screen.
    expect(document.getElementById("composerReviewersLabel").dataset.short).toBe("1 AI");
    expect(label.dataset.short).toBe("1 AI");
    expect(reviewers.title).toBe("Independent reviewers follow the agent’s work and pause it when in doubt. Choose them here.");
    const [mark] = reviewers.querySelectorAll(".composer-model-icon");
    expect(mark.dataset.provider).toBe("openai");
    expect(mark.querySelector("img").getAttribute("src")).toBe("/openai.svg");
    expect(source.textContent).toBe("OA");
    // Named once, by the button.
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.hasAttribute("role")).toBe(false);

    agent = false;
    window.App.renderComposerMode();
    expect(reviewers.hidden).toBe(true);
    expect(label.hidden).toBe(true);
    expect(picker.title).toBe("Configure models");
    dom.window.close();
  });

  // Nobody checks, nobody is named: the field is then the chat model's alone,
  // and the way to a reviewer is in the (+) menu.
  it.each([["the setting is off", 1, "off"], ["none is chosen", 0, "always"]])(
    "leaves the reviewers out of the field while %s", (_, count, setting) => {
      const { window, document, dom } = loadScripts(["static/js/app-text.js", "static/js/user-settings.js",
        "static/js/run-mode.js", "static/js/agent-mode.js"], {
        body: (count ? BODY : BODY.replace("checked", "")) + `<button id="composerReviewers" hidden><span id="composerReviewerIcons"></span><span id="composerReviewersLabel"></span></button>`,
        before(window) {
          window.App = { modelPrefs: [{ key: "OpenAI", label: "OpenAI", provider: "openai", checkId: "openaiCheck",
            selectId: "openaiModelSelect", textId: "openaiModelText", responseId: "openaiResponse" }],
            getModelOptionLabel: option => option?.textContent || "", initCustomModelPicker: vi.fn(), trackAppEvent: vi.fn() };
          window.localStorage.setItem("runMode", "agent");
          window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
          window.localStorage.setItem("consensio.reviewers.v1", setting);
        }
      });
      window.App.agentChat = { isSelected: () => true, looksAgent: () => true,
        modeState: () => ({ family: "agent", canUse: true, pending: false }) };
      const entry = document.getElementById("agentComparisonMenuOption");
      entry.innerHTML = '<span class="attach-menu-value"></span>';
      for (const start of [true, false]) {
        document.body.classList.toggle("is-hero", start);
        window.App.renderComposerMode();
        expect(document.getElementById("composerModelPicker").hidden).toBe(true);
        expect(document.getElementById("composerModelLabel").hidden).toBe(true);
        expect(document.getElementById("composerReviewers").hidden).toBe(true);
        expect(entry.hidden).toBe(false);
        expect(entry.classList.contains("is-beside")).toBe(false);
        expect(entry.textContent).toBe("Off");
        expect(document.body.classList.contains("without-reviewers")).toBe(true);
      }
      dom.window.close();
    });

  it("switches the reviewers setting from the menu and brings back what was on", () => {
    const load = (reviewers) => loadScripts(["static/js/app-text.js", "static/js/user-settings.js",
      "static/js/run-mode.js", "static/js/agent-mode.js"], {
      body: BODY + `<button id="composerReviewers" hidden><span id="composerReviewerIcons"></span><span id="composerReviewersLabel"></span></button>
        <select id="reviewersSetting"><option value="always">Always</option><option value="workspace">Only in the workspace</option><option value="off">Off</option></select>
        <div id="findingsToAgentSetting"></div><div id="reviewerInstructionsSetting"></div>`,
      before(window) {
        window.App = { modelPrefs: [{ key: "OpenAI", label: "OpenAI", provider: "openai", checkId: "openaiCheck",
          selectId: "openaiModelSelect", textId: "openaiModelText", responseId: "openaiResponse" }],
          getModelOptionLabel: option => option?.textContent || "", getSelectedModelCount: () => 1,
          initCustomModelPicker: vi.fn(), trackAppEvent: vi.fn() };
        window.localStorage.setItem("runMode", "agent");
        window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
        window.localStorage.setItem("pref_consensus_preset", "open");
        if (reviewers) window.localStorage.setItem("consensio.reviewers.v1", reviewers);
      }
    });
    const { window, document, dom } = load();
    window.App.agentChat = { isSelected: () => true, looksAgent: () => true,
      modeState: () => ({ family: "agent", canUse: true, pending: false }) };
    window.syncCustomModelPickers = vi.fn();
    const caption = document.getElementById("composerReviewersLabel");
    const select = document.getElementById("reviewersSetting");
    window.App.userSettings.set("reviewers", "workspace");
    window.App.renderComposerMode();
    expect(caption.textContent).toBe("1 AI checks the workspace");

    // Off is the setting's own "off": the field, Settings and the menus
    // follow at once, and the choice is the account's to keep. Switched off
    // in the control's own menu, it stays until that closes.
    const control = document.getElementById("composerReviewers");
    expect(control.hidden).toBe(false);
    control.setAttribute("aria-expanded", "true");
    window.App.switchReviewers(false);
    expect(window.App.userSettings.get("reviewers")).toBe("off");
    expect(control.hidden).toBe(false);
    expect(caption.textContent).toBe("Reviewers off");
    expect(control.classList.contains("reviewers-off")).toBe(true);
    expect(control.title).toBe("Reviewers are off: nobody checks the agent’s work. Switch them on here.");
    control.setAttribute("aria-expanded", "false");
    window.App.renderComposerMode();
    expect(control.hidden).toBe(true);
    expect(select.value).toBe("off");
    // Nobody reads the notes or the user's instructions then: their rows go.
    const rows = ["findingsToAgentSetting", "reviewerInstructionsSetting"].map(id => document.getElementById(id));
    expect(rows.map(row => row.hidden)).toEqual([true, true]);
    expect(window.syncCustomModelPickers).toHaveBeenCalled();
    expect(window.App.trackAppEvent).toHaveBeenLastCalledWith("app_reviewers_changed", { setting: "off", source: "menu" });

    // On again is what was on, "Only in the workspace" included; the
    // preset was never part of it.
    window.App.switchReviewers(true);
    expect(control.hidden).toBe(false);
    expect(window.App.userSettings.get("reviewers")).toBe("workspace");
    expect(caption.textContent).toBe("1 AI checks the workspace");
    expect(rows.map(row => row.hidden)).toEqual([false, false]);
    expect(select.value).toBe("workspace");
    expect(window.localStorage.getItem("pref_consensus_preset")).toBe("open");
    // A press that changes nothing is not counted.
    const events = window.App.trackAppEvent.mock.calls.length;
    window.App.switchReviewers(true);
    expect(window.App.trackAppEvent.mock.calls.length).toBe(events);
    dom.window.close();

    // A page that never saw them on switches them on as "Always".
    const fresh = load("off");
    fresh.window.App.agentChat = { isSelected: () => true, looksAgent: () => true,
      modeState: () => ({ family: "agent", canUse: true, pending: false }) };
    expect(fresh.window.App.userSettings.get("reviewers")).toBe("off");
    fresh.window.App.switchReviewers(true);
    expect(fresh.window.App.userSettings.get("reviewers")).toBe("always");
    fresh.dom.window.close();
  });

  it("previews the chosen models and marks the view by the run on screen", () => {
    const { window, document, dom } = boot();
    const syncPreview = vi.fn();
    window.App.answerReader = { syncPreview };
    const previewedModels = () => syncPreview.mock.lastCall[1].map(model => model.model).join(" ");

    // A Compare run on screen: its answers side by side, not a thread.
    window.projectAgentModeRun({
      runId: "run-1",
      status: "running",
      phase: "answers",
      startedAt: Date.now(),
      config: { agentMode: false, providers: [{ provider: "OpenAI", modelLabel: "Frozen model" }] },
      modelResults: { OpenAI: { status: "streaming", streamText: "half" } }
    });
    expect(previewedModels()).toContain("GPT");
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(false);
    expect(document.body.classList.contains("agent-mode-running")).toBe(false);

    // Deselecting the run must not throw: everything after this call in
    // run-view's projection (the send button) would otherwise be skipped,
    // and the bookmark restore that triggered it would abort halfway.
    expect(() => window.projectAgentModeRun(null)).not.toThrow();
    expect(previewedModels()).toContain("GPT");
    // Nothing on screen: the view follows the choice, here Agent.
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(true);
    expect(window).not.toHaveProperty("isAgentModeRunning");
    dom.window.close();
  });

  it("shows Agent's start screen, not Compare's grid, while Agent access loads", () => {
    const { window, document, dom } = boot();
    const syncPreview = vi.fn();
    window.App.answerReader = { syncPreview };
    const state = { family: null, canUse: false, pending: true };
    window.App.agentChat = { isSelected: () => false, modeState: () => state };
    window.updateAgentModeUI();
    // The next message would run as Compare until access arrives, but the
    // view waits for Agent.
    expect(window.App.runMode.effective()).toBe("compare");
    expect(syncPreview.mock.lastCall[0]).toBe(true);
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(true);
    // Before that, while the sign-in itself is unknown (neither account nor
    // guest): Agent's start screen too, no grid for that second.
    state.pending = false;
    window.__consensioAuthState = { known: false, uid: null, generation: 0 };
    window.updateAgentModeUI();
    expect(syncPreview.mock.lastCall[0]).toBe(true);
    // A refusal settles the account in Compare.
    window.__consensioAuthState = { known: true, uid: "u1", generation: 1 };
    window.updateAgentModeUI();
    expect(syncPreview.mock.lastCall[0]).toBe(false);
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(false);
    dom.window.close();
  });

  it("keeps a saved Consensus answer's answers behind its footer whatever the next mode is", () => {
    // An open saved chat runs its next message as Compare (run-mode.js);
    // the answer on screen still reads as a thread, not a side-by-side grid.
    const { window, document, dom } = boot({ mode: "compare" });
    document.body.insertAdjacentHTML("beforeend", '<div id="consensusOutput" class="consensus-output is-visible"></div>');
    window.updateAgentModeUI();
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(true);
    // A saved direct comparison is a grid, and a cleared view follows the mode.
    document.body.classList.add("direct-comparison-active");
    window.updateAgentModeUI();
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(false);
    document.body.classList.remove("direct-comparison-active");
    document.getElementById("consensusOutput").classList.remove("is-visible");
    window.updateAgentModeUI();
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(false);
    dom.window.close();
  });

  it("keeps a saved Consensus answer behind its footer from the moment it is revealed", () => {
    // firebase.js reveals the answer and draws the view right after. Had the
    // answer counted as shown only two frames later, the first open of an old
    // chat would draw Compare's view for that moment, about 20 px of blank
    // space until the next redraw.
    const { window, document, dom } = boot({ mode: "compare", files: ["static/js/consensus-footer.js"] });
    document.body.insertAdjacentHTML("beforeend", '<div id="consensusOutput" class="consensus-output is-hidden"></div>');
    // Frames as in a browser: they come later, not inside the call.
    window.requestAnimationFrame = () => 1;
    window.revealConsensusOutput();
    window.updateAgentModeUI();
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(true);
    window.hideConsensusOutput();
    window.updateAgentModeUI();
    expect(document.body.classList.contains("agent-mode-enabled")).toBe(false);
    dom.window.close();
  });

  it("keeps no 1 Hz timer running for the retired model panel", () => {
    vi.useFakeTimers();
    try {
      const { window, dom } = boot();
      const setInterval = vi.spyOn(window, "setInterval");
      window.setAgentModeStatus("running");
      window.projectAgentModeRun({
        runId: "run-2",
        status: "running",
        startedAt: Date.now(),
        config: { agentMode: false, providers: [{ provider: "OpenAI", modelLabel: "GPT" }] },
        modelResults: {}
      });
      expect(setInterval).not.toHaveBeenCalled();
      window.setAgentModeStatus("complete");
      expect(setInterval).not.toHaveBeenCalled();
      dom.window.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
