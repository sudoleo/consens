// =====================================================================
// model-picker.js
// Modell-Auswahl + Custom-Picker-UI. In eigene IIFE gekapselt.
// Drei Teile:
//   1) Model-Selection-State: Wiederherstellen/Persistieren der pro-Provider
//      Auswahl (Dropdown + Ein/Ausschluss-Checkbox), Tier-Defaults, Reorder-
//      Animation beim Ein-/Ausschliessen.
//   2) Custom-Model-Picker: das eigene, getunte Listbox-Dropdown, das die
//      nativen <select> ueberlagert (expandedModelPicker ist modul-privat).
//   3) Presets: der Modell-Chip (#consensusModelDropdown, Name historisch)
//      zeigt primaer die Presets Daily/Open Models/High Quality
//      (window.CONSENSUS_PRESETS) plus "Custom" fuer die einzelnen Modelle.
//      Ein Preset setzt die Pruefer des Agenten (die auch compare_models
//      beantworten) und die Antwortmodelle von Compare.
//      Die Consensus-Engine waehlt niemand im Browser; ihr Wert ist nur
//      der Anker der Preset-Aufloesung. High Quality bleibt Pro-only.
//   4) Verknuepfte Picker (linkModelPicker): ein Chip, ein Menue fuer zwei
//      Selects. Agent nutzt es fuer Chatmodell + Pruefer: Uebersicht
//      mit Abschnitten, jede Zeile fuehrt in die Ebenen ihres eigenen Pickers.
//      In den Ebenen der Pruefer steht ihr Schalter: die Kontoeinstellung
//      reviewers ueber window.App.switchReviewers (agent-mode.js).
// Exporte:
//   window.restoreModelSelections, window.syncCustomModelPickers,
//   window.App.{applyTierDefaultModels, setModelSelectionState,
//   openModelPicker, collapseExpandedModelPicker, initCustomModelPicker,
//   linkModelPicker}.
// Gespeichert wird die Wahl als Kontoeinstellung (compare_models,
// consensus_model, consensus_preset) ueber window.App.userSettings.
// Abhaengigkeiten: window.App.{modelPrefs, getModelOptionLabel,
//   getSelectedModelCount, trackAppEvent, userSettings, words, switchReviewers},
//   window.updateAgentModeUI,
//   window.PRO_DEFAULT_MODELS, window.FREE_DEFAULT_MODELS.
// Das Wiring (Event-Listener, Init-Aufrufe) lebt weiterhin in initApp und
// nutzt diese Exporte ueber lokale Aliase (Uebergangsbus, siehe app-core.js).
// =====================================================================

(function (window, document) {
  const byId = id => document.getElementById(id);
  const settings = window.App.userSettings;
  const RUNNING_NOTE = "The running response keeps its settings. Changes apply to your next message.";
  const PRESET_LABEL_CLASS = "model-picker-option-label model-picker-preset-label";

  // --- GESPEICHERTE MODELLWAHL (Kontoeinstellung) ---
  // Pro Familie (Label wie "OpenAI"): enabled (ein-/ausgeschlossen) und
  // model. Ohne Eintrag gilt der Seiten- bzw. Stufen-Default.
  function storedFamilies() {
    return settings.get("compare_models") || {};
  }

  function storedFamily(pref) {
    return storedFamilies()[pref.key] || {};
  }

  function saveFamilies(changes) {
    const families = storedFamilies();
    Object.entries(changes).forEach(([label, change]) => {
      families[label] = Object.assign({}, families[label], change);
    });
    settings.set("compare_models", families);
  }

  // --- MODEL PREFERENCES WIEDERHERSTELLUNG ---

  function setPickerToValue(select, labelText, value) {
    if (!select || !value) return false;
    const option = select.querySelector(`option[value="${value}"]`);
    if (!option || option.disabled) return false;
    select.value = value;
    if (labelText) {
      const label = window.App.getModelOptionLabel(option);
      labelText.textContent = label;
      labelText.title = `Choose model: ${label}`;
    }
    return true;
  }

  function applyTierDefaultModels(isPro) {
    const defaults = isPro
      ? (window.PRO_DEFAULT_MODELS || {})
      : (window.FREE_DEFAULT_MODELS || {});
    window.App.modelPrefs.forEach(pref => {
      if (storedFamily(pref).model !== undefined) return;
      const select = byId(pref.selectId);
      const labelText = byId(pref.textId);
      setPickerToValue(select, labelText, defaults[pref.provider]);
    });
  }

  function getModelPrefByResponseId(responseId) {
    return window.App.modelPrefs.find(pref => pref.responseId === responseId) || null;
  }

  // Ein Lauf vergleicht hoechstens so viele Familien, wie der Server erlaubt
  // (cfg.MAX_RUN_FAMILIES). Mehr Familien duerfen konfiguriert sein: die
  // Auswahl bleibt eine Auswahl, sie waechst nur nicht ueber das Limit.
  function runFamilyCap() {
    return Number(window.App.maxRunFamilies) > 0 ? Number(window.App.maxRunFamilies) : 6;
  }

  function selectedFamilyCount(exceptPref) {
    return window.App.modelPrefs.filter(pref => (
      pref !== exceptPref && byId(pref.checkId)?.checked
    )).length;
  }

  function capBlocksInclusion(pref) {
    return selectedFamilyCount(pref) >= runFamilyCap();
  }

  window.App.runFamilyCap = runFamilyCap;
  window.App.capBlocksInclusion = capBlocksInclusion;

  // Provider, die der LAUFENDE Lauf bewusst ausgelassen hat (ein Modell, das
  // die mitgehenden Anhaenge nicht lesen kann). Der Block gehoert dem Lauf, nicht dem Composer:
  // beim Senden wandern die Anhaenge an die Nachricht, der Composer ist wieder
  // leer — und jede /ask-Antwort loest einen Tier-Refresh und damit
  // restoreModelSelections() aus. Ohne diesen Block schaltet der gespeicherte
  // Wert das Modell mitten im Lauf wieder ein, obwohl fuer es nie eine Anfrage
  // rausging: der Lauf wartet dann auf eine Antwort, die nie kommt.
  const runBlockedResponseIds = new Set();

  function setRunModelBlock(responseId, blocked) {
    const pref = getModelPrefByResponseId(responseId);
    if (!pref) return;

    if (blocked) {
      runBlockedResponseIds.add(responseId);
      setModelSelectionState(pref, false, {
        persist: false,
        syncCheckbox: true,
        animate: false
      });
      return;
    }

    if (!runBlockedResponseIds.delete(responseId)) return;
    // Der Block faellt: die gespeicherte Nutzerwahl gilt wieder. Ohne Eintrag
    // bleibt die aktuelle Auswahl stehen (der Composer stellt seinen gemerkten
    // Wert selbst wieder her, wenn die Dateien entfernt werden).
    const saved = storedFamily(pref).enabled;
    if (saved === undefined) return;
    setModelSelectionState(pref, saved, {
      persist: false,
      syncCheckbox: true,
      animate: false
    });
  }

  // Tier refreshes restore persisted selections after /prepare. A provider
  // disabled by the attachment compatibility gate must stay excluded during
  // that restore; otherwise the run waits for an answer whose request was
  // intentionally never started.
  function blockedForRun(pref, checkbox) {
    return runBlockedResponseIds.has(pref.responseId)
      || (!!checkbox?.disabled
        && checkbox.getAttribute("aria-describedby") === "attachmentProviderNotice");
  }

  function animateResponseReorder(box, applyStateChange) {
    // "Reduce motion" moves nothing: the boxes change places at once.
    if (!box || typeof box.animate !== "function" || window.App.motion?.reduced?.()) {
      applyStateChange();
      return;
    }

    const first = box.getBoundingClientRect();
    applyStateChange();
    const last = box.getBoundingClientRect();
    const deltaX = first.left - last.left;
    const deltaY = first.top - last.top;

    if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) return;

    box.animate(
      [
        { transform: `translate(${deltaX}px, ${deltaY}px)`, opacity: 0.86 },
        { transform: "translate(0, 0)", opacity: box.classList.contains("excluded") ? 0.72 : 1 }
      ],
      {
        duration: window.App.motion?.ms?.("state") ?? 200,
        easing: window.App.motion?.ease?.("standard") ?? "cubic-bezier(0.2, 0, 0, 1)"
      }
    );
  }

  function syncSidebarModelCount() {
    const count = window.App.modelPrefs.reduce((total, pref) => {
      return total + (byId(pref.checkId)?.checked ? 1 : 0);
    }, 0);
    const counter = byId("sidebarModelCount");
    if (counter) {
      // Whole sentences, so the German page finds each (docs/i18n.md).
      counter.textContent = count >= 2
        ? `${count} providers selected`
        : (count === 1 ? "1 provider · choose at least 2" : `${count} providers · choose at least 2`);
      counter.classList.toggle("is-invalid", count < 2);
    }
    byId("sidebarModelPicker")?.classList.toggle("is-invalid", count < 2);
  }

  // What follows a changed selection draws the whole composer, in Compare the
  // answer grid too. A lineup sets every family, so it is drawn once at its end.
  let openLineups = 0;
  let lineupChanged = false;

  function selectionChanged() {
    if (openLineups) {
      lineupChanged = true;
      return;
    }
    syncSidebarModelCount();
    window.updateQuestionInputAccess?.();
    // The composer trigger includes the selected provider count. Temporary
    // compatibility exclusions must update it just like a manual toggle.
    window.syncCustomModelPickers?.();
    window.updateAgentModeUI();
  }

  function asOneLineup(change) {
    openLineups += 1;
    try {
      return change();
    } finally {
      openLineups -= 1;
      if (!openLineups && lineupChanged) {
        lineupChanged = false;
        selectionChanged();
      }
    }
  }

  function setModelSelectionState(prefOrResponseId, isChecked, options = {}) {
    const pref = typeof prefOrResponseId === "string"
      ? getModelPrefByResponseId(prefOrResponseId)
      : prefOrResponseId;
    if (!pref) return;

    const { persist = false, syncCheckbox = true, animate = persist } = options;
    const checkbox = byId(pref.checkId);
    const box = byId(pref.responseId);
    const label = document.querySelector(`label[for='${pref.checkId}']`);
    // Eine ausdrueckliche Nutzeraktion (persist) ist staerker als der Block des
    // laufenden Laufs: wer das Modell selbst wieder anhakt, bekommt es zurueck.
    if (persist) runBlockedResponseIds.delete(pref.responseId);
    let checked = blockedForRun(pref, checkbox) ? false : !!isChecked;

    // Die siebte Familie wird abgelehnt statt eine andere still abzuwaehlen.
    // Gilt auch fuer die Wiederherstellung gespeicherter Auswahlen, damit ein
    // alter gespeicherter Stand das Limit nicht umgeht.
    if (checked && capBlocksInclusion(pref)) {
      checked = false;
      if (persist) {
        window.App.showPopup?.(
          `A run compares up to ${runFamilyCap()} models. Leave one out to add ${pref.label}.`
        );
      }
    }

    if (checkbox && syncCheckbox) {
      checkbox.checked = checked;
    }

    if (label) {
      label.classList.toggle("is-unselected", !checked);
      label.title = checked ? pref.key : `${pref.key} is excluded. Check to include it again.`;
    }

    if (box) {
      const applyBoxState = () => {
        box.classList.toggle("excluded", !checked);
        box.title = checked ? "" : `${pref.key} is excluded. Click the checkmark to include it again.`;
        const excludeBtn = box.querySelector(".exclude-btn");
        if (excludeBtn) {
          // Drawn marks, not the glyphs of a fallback font.
          excludeBtn.innerHTML = checked
            ? '<svg class="close-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
            : '<svg class="close-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 8.5l3 3 6-7"/></svg>';
          excludeBtn.title = checked ? "Exclude answer" : "Include answer";
          excludeBtn.setAttribute("aria-label", checked ? "Exclude answer" : "Include answer");
        }
        if (window.App.runRegistry?.visible?.()) {
          window.App.runRegistry.renderVisible();
        }
      };

      if (animate) {
        animateResponseReorder(box, applyBoxState);
      } else {
        applyBoxState();
      }
    }

    if (persist) {
      saveFamilies({ [pref.key]: { enabled: checked } });
      window.App.trackAppEvent("app_model_selection_changed", {
        provider: pref.key,
        enabled: checked,
        selected_models: window.App.getSelectedModelCount()
      });
    }

    selectionChanged();
  }

  window.restoreModelSelections = () => asOneLineup(() => {
    // 1. Bestehende Logik für die Chat-Boxen (OpenAI, Mistral etc.)
    const families = storedFamilies();
    window.App.modelPrefs.forEach(pref => {
      const checkbox = byId(pref.checkId);
      const select = byId(pref.selectId);
      const labelText = byId(pref.textId);
      const saved = families[pref.key] || {};

      // Checkboxen wiederherstellen
      if (checkbox) {
        const isChecked = saved.enabled === undefined ? checkbox.checked : saved.enabled;
        setModelSelectionState(pref, isChecked, { persist: false, syncCheckbox: true });
      }

      // Dropdowns wiederherstellen
      if (saved.model !== undefined && select) {
        setPickerToValue(select, labelText, saved.model);
      }
    });

    // --- Consensus wiederherstellen: Preset aufloesen oder explizite Wahl ---
    const consensusSelect = byId("consensusModelDropdown");
    if (consensusSelect) {
      const presetId = getActiveConsensusPresetId();
      if (presetId === "custom") {
        const savedConsensus = settings.get("consensus_model");
        if (savedConsensus) {
          // Prüfen, ob die Option existiert und für den User freigeschaltet ist
          const option = consensusSelect.querySelector(`option[value="${savedConsensus}"]`);
          if (option && !option.disabled) {
            consensusSelect.value = savedConsensus;
          }
        }
      } else {
        applyConsensusPreset(consensusSelect, presetId);
      }
      syncCustomModelPicker(consensusSelect);
    }
  });

  // --- PRESETS (Daily/Open Models/High Quality + Custom) ---

  function getConsensusPresets() {
    return Array.isArray(window.CONSENSUS_PRESETS) ? window.CONSENSUS_PRESETS : [];
  }

  function getDefaultConsensusPresetId() {
    const presets = getConsensusPresets();
    if (!presets.length) return "custom";
    const configured = window.DEFAULT_CONSENSUS_PRESET;
    return presets.some(preset => preset.id === configured) ? configured : presets[0].id;
  }

  // Ein Preset, das nur gezeigt wird (die Demo), ohne die Wahl des Nutzers
  // zu werden: gilt bis zum Neuladen oder zur naechsten eigenen Wahl.
  let previewPresetId = null;

  function getActiveConsensusPresetId() {
    const presets = getConsensusPresets();
    if (!presets.length) return "custom";
    if (previewPresetId && presets.some(preset => preset.id === previewPresetId)) return previewPresetId;
    const stored = settings.get("consensus_preset");
    if (stored === "custom") return "custom";
    if (stored && presets.some(preset => preset.id === stored)) {
      const preset = presets.find(entry => entry.id === stored);
      if (!preset.pro_only || window.isUserPro === true) return stored;
      return getDefaultConsensusPresetId();
    }
    // Migration: eine bereits gespeicherte explizite Modellwahl (Bestand vor
    // den Presets) bleibt als Custom-Auswahl erhalten.
    if (settings.get("consensus_model") !== undefined) return "custom";
    return getDefaultConsensusPresetId();
  }

  function resolveConsensusPresetValue(select, presetId) {
    const preset = getConsensusPresets().find(entry => entry.id === presetId);
    if (!preset || !select) return null;
    if (preset.pro_only && window.isUserPro !== true) return null;

    const consensusValue = preset.consensus_model
      || (Array.isArray(preset.candidates) ? preset.candidates[0] : null);
    const consensusOption = Array.from(select.options).find(opt =>
      opt.value === consensusValue && !opt.disabled
    );
    if (!consensusOption) return null;

    const configured = Object.entries(preset.models || {});
    if (configured.length < 2 || configured.length > runFamilyCap()) return null;
    for (const [provider, model] of configured) {
      const pref = window.App.modelPrefs.find(entry => entry.provider === provider);
      if (!pref) return null;
      const providerSelect = byId(pref.selectId);
      const option = Array.from(providerSelect?.options || []).find(opt =>
        opt.value === model && !opt.disabled
      );
      if (!option) return null;
    }
    return consensusValue;
  }

  function applyConsensusPreset(select, presetId) {
    // Kein change-Event: die Preset-Aufloesung darf die gespeicherte
    // Engine-Wahl (consensus_model) nicht ueberschreiben.
    const value = resolveConsensusPresetValue(select, presetId);
    if (!value) return null;
    const preset = getConsensusPresets().find(entry => entry.id === presetId);
    // Erst Platz schaffen, dann die bis zu sechs Preset-Familien setzen. So
    // kann ein altes Custom-Setup mit sechs anderen Familien den Cap nicht
    // waehrend der Umschaltung blockieren.
    asOneLineup(() => {
      window.App.modelPrefs.forEach(pref => {
        setModelSelectionState(pref, false, {
          persist: false,
          syncCheckbox: true,
          animate: false
        });
      });
      window.App.modelPrefs.forEach(pref => {
        const model = preset.models?.[pref.provider];
        if (!model) return;
        const providerSelect = byId(pref.selectId);
        const labelText = byId(pref.textId);
        setPickerToValue(providerSelect, labelText, model);
        setModelSelectionState(pref, true, {
          persist: false,
          syncCheckbox: true,
          animate: false
        });
      });
      select.value = value;
      selectionChanged();
    });
    return value;
  }

  function selectConsensusPreset(select, presetId) {
    const preset = getConsensusPresets().find(entry => entry.id === presetId);
    if (preset?.pro_only && window.isUserPro !== true) {
      window.App.showProFeatureModal?.(`${preset.label || "High Quality"} mode`);
      return;
    }
    setConsensusPreset(select, presetId);
    collapseExpandedModelPicker(select);
    syncCustomModelPicker(select);
  }

  function setConsensusPreset(select, presetId) {
    previewPresetId = null;
    settings.set("consensus_preset", presetId);
    applyConsensusPreset(select, presetId);
    window.App.trackAppEvent("app_consensus_preset_changed", { preset: presetId });
  }

  function previewConsensusPreset(presetId) {
    const select = byId("consensusModelDropdown");
    if (!applyConsensusPreset(select, presetId)) return false;
    previewPresetId = presetId;
    syncCustomModelPicker(select);
    return true;
  }

  // Eine ausdrueckliche Modellwahl verlaesst die Preset-Ebene. Wer ein Preset
  // verlaesst, behaelt die Aufstellung auf dem Schirm: alle Familien und die
  // Engine werden zur eigenen Wahl. Innerhalb von Custom wird nur das
  // Geaenderte gespeichert (change.family / change.engine), dazu Familien ohne
  // gespeichertes Modell. So bleibt eine gespeicherte Wahl erhalten, deren
  // Option gerade nicht angeboten wird (ein Pro-Modell, bevor die Stufe
  // bekannt ist).
  function markConsensusPresetCustom(change = {}) {
    const leavingPreset = getActiveConsensusPresetId() !== "custom";
    previewPresetId = null;
    settings.set("consensus_preset", "custom");
    const stored = storedFamilies();
    const models = {};
    window.App.modelPrefs.forEach(pref => {
      const value = byId(pref.selectId)?.value;
      const family = {};
      if (value && (leavingPreset || pref === change.family || stored[pref.key]?.model === undefined)) {
        family.model = value;
      }
      // The lineup also says who answers: an older Custom choice would
      // otherwise switch families back at the next restore. A family left
      // out only for this run (attachments) keeps its saved choice.
      const checkbox = byId(pref.checkId);
      if (leavingPreset && checkbox && !blockedForRun(pref, checkbox)) {
        family.enabled = checkbox.checked;
      }
      if (Object.keys(family).length) models[pref.key] = family;
    });
    saveFamilies(models);
    const consensus = byId("consensusModelDropdown");
    if (consensus?.value && (leavingPreset || change.engine === true || settings.get("consensus_model") === undefined)) {
      settings.set("consensus_model", consensus.value);
    }
    window.syncCustomModelPickers?.();
  }

  // Die Wahl des Kontos kam an (Server, anderer Tab, Abmelden). Familien ohne
  // gespeicherten Wert fallen erst auf den Seiten-Default zurueck, sonst
  // bliebe die Wahl eines anderen Kontos oder Geraets stehen.
  function applyAccountModelPreferences() {
    const families = storedFamilies();
    const quiet = { persist: false, syncCheckbox: true, animate: false };
    // Erst alle aus, dann ein: so blockiert der Familien-Cap keine Umstellung.
    asOneLineup(() => {
      window.App.modelPrefs.forEach(pref => setModelSelectionState(pref, false, quiet));
      window.App.modelPrefs.forEach(pref => {
        const enabled = families[pref.key]?.enabled;
        const fallback = byId(pref.checkId)?.defaultChecked === true;
        setModelSelectionState(pref, enabled === undefined ? fallback : enabled, quiet);
      });
      applyTierDefaultModels(window.isUserPro === true);
      window.restoreModelSelections();
    });
    window.syncCustomModelPickers?.();
    // Wie nach einem Stufenwechsel: Ueberschriften eines sichtbaren Laufs
    // gehoeren dessen Modellen, und Anhaenge passen zur neuen Auswahl.
    window.App.updateReasoningUI?.();
    window.App.attachments?.refreshCompatibility?.();
  }

  settings.onChange(["compare_models", "consensus_model", "consensus_preset"], detail => {
    if (detail.source !== "local" && window.App.modelPrefs) applyAccountModelPreferences();
  });

  // --- CUSTOM MODEL PICKER (eigene Listbox ueber den nativen <select>) ---

  let expandedModelPicker = null;
  // Links waiting for both pickers (linkModelPicker below).
  const pendingLinks = new Map();

  function getModelPickerState(select) {
    return select?._customModelPicker || null;
  }

  // Model and tier updates often leave the chip unchanged. Rewriting the
  // same attributes also wakes the translation observer each time.
  function syncPickerLabel(node, attribute, value) {
    const current = node.getAttribute(attribute);
    if (current !== value && current !== window.App.t(value)) node.setAttribute(attribute, value);
  }

  function syncCustomModelPicker(select) {
    const state = getModelPickerState(select);
    if (!state) return;
    // A linked companion draws into its parent's menu and has no chip of its
    // own on screen: its count is part of the parent's label.
    if (state.parent) syncCustomModelPicker(state.parent);

    const selectedOption = select.options[select.selectedIndex] || select.options[0];
    const selectedLabel = window.App.getModelOptionLabel(selectedOption);

    let displayLabel = selectedLabel;
    let displayTitle = selectedLabel;
    if (state.presets) {
      // The chip says only who answers: Compare's models side by side, or
      // the comparisons next to an Agent answer. It never says "Compare":
      // that word is the mode.
      const count = window.App.getSelectedModelCount?.() || 0;
      const countLabel = count === 1 ? "1 model" : `${count} models`;
      displayLabel = countLabel;
      displayTitle = select.dataset.comparisonOnly === "true"
        ? `${countLabel} available for independent comparisons`
        : `${countLabel} answer side by side`;
    }

    // One chip for two choices (Agent): the chat model that writes, and in
    // its tooltip and menu the reviewers ("6 AIs cross-check" stand under the
    // field, agent-mode.js renderReviewers).
    // Translated part by part: "{picker}: {label}" has no entry of its own.
    // The chat model's reasoning level stands quietly beside its name
    // ("DeepSeek V4.1 Flash Auto", Max, after ChatGPT's "GPT-6.1
    // Sol High"); Compare's chip names how many answer and has none. While
    // the list loads, the level the first frame painted (app-bootstrap.js);
    // a model without the setting shows none.
    const effort = state.secondarySelect;
    let level = "";
    if (!state.presets && effort) {
      if (effort.dataset.available === "true") level = effort.selectedOptions[0]?.dataset.modelLabel || effort.selectedOptions[0]?.textContent || "";
      else if (!["ready", "failed"].includes(select.dataset.catalog)) level = window.App.firstFrame?.agentEffort?.() || "";
    }
    // Spoken as it stands, the level right after the name, so speech input
    // finds the chip by its words (WCAG 2.5.3); the level translated on its
    // own, the sentence around it keeps its entry (docs/i18n.md).
    const spoken = name => (level ? `${name} ${window.App.t(level)}` : name);
    let ariaLabel = `${window.App.t(select.getAttribute("aria-label") || "Choose model")}: ${spoken(window.App.t(displayLabel))}`;
    // A companion still being enhanced is already this chip's word: it
    // stands from the first frame (app-bootstrap.js) and must not go for the
    // moment until the link is made. A model list that failed to load says
    // so instead ("Models unavailable"), next to its Retry.
    const pending = pendingLinks.get(select);
    if ((state.companion || pending?.companion) && select.dataset.catalog !== "failed") {
      const count = window.App.getSelectedModelCount?.() || 0;
      const linked = state.linkedAriaLabel || pending?.options?.ariaLabel || select.getAttribute("aria-label");
      // The reviewers have their own control beside it (agent-mode.js
      // renderReviewers), so the chip names the chat model that does the
      // work; while its list loads, the name the first frame painted
      // (app-bootstrap.js).
      displayLabel = select.dataset.catalog === "ready" ? selectedLabel : window.App.firstFrame?.agentModel?.() || selectedLabel;
      // With the reviewers off (Settings > Agent) or none chosen nobody cross-checks.
      const setting = window.App.words?.reviewerSetting?.();
      const off = setting === "off" || count < 1, workspace = setting === "workspace";
      displayTitle = off ? `${selectedLabel} writes the answer, without reviewers.`
        : workspace ? (count === 1 ? `${selectedLabel} writes the answer, 1 AI checks its work in the workspace.`
          : `${selectedLabel} writes the answer, ${count} AIs check its work in the workspace.`)
          : count === 1 ? `${selectedLabel} writes the answer, 1 AI cross-checks it.`
            : `${selectedLabel} writes the answer, ${count} AIs cross-check it.`;
      const model = spoken(selectedLabel);
      ariaLabel = off ? `${linked}: ${model} writes the answer, without reviewers`
        : workspace ? (count === 1 ? `${linked}: ${model} writes the answer, 1 AI checks its work in the workspace`
          : `${linked}: ${model} writes the answer, ${count} AIs check its work in the workspace`)
          : count === 1 ? `${linked}: ${model} writes the answer, 1 AI cross-checks it`
            : `${linked}: ${model} writes the answer, ${count} AIs cross-check it`;
    }

    // On the user's own plan nobody cross-checks: the chip says whose plan
    // answers, with its mark.
    const plan = planOf(select);
    let modes = [];
    const several = plan ? window.App.connectSeveral?.chosen() || [] : [];
    if (plan === "auto") {
      displayLabel = window.App.t("Automatic");
      displayTitle = ariaLabel = displayLabel;
      level = "";
      state.displayButton?.querySelector(".model-picker-display-mark")?.remove();
      if (state.displayButton) delete state.displayButton.dataset.ownPlan;
      state.displayButton?.classList.remove("is-away");
    } else if (plan) {
      const { name } = window.App.connect.PROVIDERS[plan];
      const families = [...new Set((several.length ? several.map(model => model.plan) : [plan]).map(id => window.App.connect.PROVIDERS[id].family))];
      const { t } = window.App;
      const { words = "", away = false, computer = "" } = window.App.connect.composer() || {};
      const vars = { model: selectedLabel, provider: name, computer };
      displayTitle = away ? `${t("{model} answers through your {provider} plan", vars)}. ${words}`
        : t(computer ? "{model} answers through your {provider} plan on {computer}" : "{model} answers through your {provider} plan", vars);
      ariaLabel = `${t(select.getAttribute("aria-label") || "Choose model")}: ${spoken(selectedLabel)}. ${displayTitle}`;
      if (several.length) {
        displayLabel = t("{count} models", { count: several.length });
        level = "";
        displayTitle = t("{models} answer side by side", { models: several.map(model => model.label).join(", ") });
        ariaLabel = `${t(select.getAttribute("aria-label") || "Choose model")}: ${displayLabel}. ${displayTitle}`;
      }
      const fast = fastOf(plan, window.App.connect.entry(select.value)?.device_id) === true;
      const lasting = !several.length && effort?.dataset.available === "true" && effort.value === LASTING;
      modes = [fast && "fast", lasting && "lasting"].filter(Boolean);
      if (fast) {
        displayTitle += `. ${t("Fast")}`;
        ariaLabel += `. ${t("Fast")}`;
      }
      // The sign stands for the word, also where the chip has no room for a level.
      if (lasting) level = "";
      const marks = families.join(" ");
      if (state.displayButton && state.displayButton.dataset.ownPlan !== marks) {
        state.displayButton.querySelector(".model-picker-display-mark")?.remove();
        const mark = el("span", "model-picker-display-mark");
        mark.setAttribute("aria-hidden", "true");
        mark.append(...families.map(family => window.App.createModelMark(family)));
        state.displayButton.prepend(mark);
        state.displayButton.dataset.ownPlan = marks;
      }
      state.displayButton?.classList.toggle("is-away", away);
    } else if (state.displayButton?.dataset.ownPlan && select.dataset.catalog === "ready") {
      state.displayButton.querySelector(".model-picker-display-mark")?.remove();
      delete state.displayButton.dataset.ownPlan;
      state.displayButton.classList.remove("is-away");
    }

    if (state.displayButton) {
      // The comparison models stay open to change while the chat model is
      // locked (a running message); only both locked disable the chip.
      const disabled = select.disabled && !(state.companion && !state.companion.disabled);
      if (state.displayButton.disabled !== disabled) state.displayButton.disabled = disabled;
      const text = state.displayButton.querySelector(".model-picker-display-text");
      if (text.textContent !== displayLabel && text.textContent !== window.App.t(displayLabel)) text.textContent = displayLabel;
      // Gone, not hidden, without a level: the chip's text is its words alone.
      // A word space stands between name and level: the flex chip draws
      // none, but its text reads "Name Level" like its spoken name (WCAG
      // 2.5.3; without it axe read "NameLevel").
      let levelNode = state.displayButton.querySelector(".model-picker-display-level");
      if (!level) {
        if (levelNode?.previousSibling?.nodeType === Node.TEXT_NODE) levelNode.previousSibling.remove();
        levelNode?.remove();
      } else {
        if (!levelNode) {
          levelNode = document.createElement("span");
          levelNode.className = "model-picker-display-level";
          text.after(" ", levelNode);
        }
        if (levelNode.textContent !== window.App.t(level)) levelNode.textContent = level;
      }
      if ((state.displayButton.dataset.modes || "") !== modes.join(" ")) {
        state.displayButton.querySelectorAll(".model-picker-mode-icon").forEach(icon => icon.remove());
        state.displayButton.append(...modes.map(modeIcon));
        if (modes.length) state.displayButton.dataset.modes = modes.join(" ");
        else delete state.displayButton.dataset.modes;
      }
      syncPickerLabel(state.displayButton, "title", displayTitle);
      syncPickerLabel(state.displayButton, "aria-label", ariaLabel);
      const role = state.menu.getAttribute("role");
      if (state.displayButton.getAttribute("aria-haspopup") !== role) state.displayButton.setAttribute("aria-haspopup", role);
    }

    if (!state.displayButton) syncPickerLabel(state.host, "aria-label", `Choose model: ${displayLabel}`);
    if (!state.menu.firstElementChild) return;
    // The setting is the account's: a change from Settings or another tab
    // reaches an open menu too.
    state.menu.querySelectorAll("[data-focus-key=reviewers-switch]").forEach(syncReviewersSwitch);
    state.menu.querySelectorAll("[data-focus-key=checker-switch]").forEach(syncCheckerSwitch);
    // A shared menu shows one picker's level at a time; only that picker may
    // mark its options.
    if (state.menu.dataset.owner && state.menu.dataset.owner !== select.id) return;
    state.menu.querySelectorAll(".model-picker-option[data-value]").forEach(item => {
      const isSelected = window.App.connectSeveral?.on() ? window.App.connectSeveral.marked(item.dataset.value) : item.dataset.value === select.value;
      item.classList.toggle("is-selected", isSelected);
      if (item.getAttribute("aria-selected") !== String(isSelected)) item.setAttribute("aria-selected", String(isSelected));
    });
  }

  // Who answers in a preset: one provider mark per answer model, stacked in
  // the registry order. Decorative for screen readers (name and hint carry
  // the meaning); the tooltip names the models.
  function createPresetMarks(preset, families = null) {
    const models = preset.models || {};
    const prefs = (window.App.modelPrefs || []).filter(pref => (families ? families.includes(pref.provider) : models[pref.provider]));
    if (!prefs.length || typeof window.App.createModelMark !== "function") return null;
    const stack = document.createElement("span");
    stack.className = "model-picker-preset-marks";
    stack.setAttribute("aria-hidden", "true");
    stack.title = prefs.map(pref => {
      const option = Array.from(byId(pref.selectId)?.options || [])
        .find(candidate => candidate.value === models[pref.provider]);
      return window.App.getModelOptionLabel?.(option) || pref.label;
    }).join(" · ");
    prefs.forEach(pref => {
      const mark = document.createElement("span");
      mark.className = "model-picker-preset-mark";
      mark.appendChild(window.App.createModelMark(pref.provider));
      stack.appendChild(mark);
    });
    return stack;
  }

  // The reviewers' switch, the account setting reviewers (agent-mode.js
  // App.switchReviewers), not a state of this menu: off takes them out of
  // the field, and the chosen preset stays for on again. It
  // stands at the end of the line that names them in their own levels (the
  // presets' way back, Custom's section); linked pickers are Agent's.
  function createReviewersSwitch() {
    if (typeof window.App.switchReviewers !== "function") return null;
    const control = document.createElement("button");
    control.type = "button";
    control.className = "model-picker-switch";
    control.dataset.focusKey = "reviewers-switch";
    control.setAttribute("role", "switch");
    control.setAttribute("aria-label", "Reviewers");
    syncReviewersSwitch(control);
    control.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      window.App.switchReviewers(control.getAttribute("aria-checked") !== "true");
      syncReviewersSwitch(control);
    });
    return control;
  }

  const syncReviewersSwitch = control => syncSwitch(control, window.App.words?.reviewerSetting?.() !== "off");
  // Who checks an own plan's answers is a setting of its own (plan-checker.js).
  const syncCheckerSwitch = control => syncSwitch(control, window.App.planChecker?.view?.()?.on === true);
  function syncSwitch(control, on) {
    if (control.getAttribute("aria-checked") !== String(on)) control.setAttribute("aria-checked", String(on));
    // Only a change: i18n.js translates the title it is given.
    const title = on ? "Switch the reviewers off" : "Switch the reviewers on";
    if (control.title !== (window.App.t?.(title) ?? title)) control.title = title;
  }

  function renderConsensusPresetMenu(select, state) {
    // Inside a linked menu the presets are one level below the overview.
    if (state.parent) {
      const back = renderBackRow(select, state, getModelPickerState(state.parent).companionLabel, "overview", state.parent, "level:companion");
      const control = createReviewersSwitch();
      if (control) {
        // One line, one hairline under both (components-model-picker.css).
        const head = document.createElement("div");
        head.className = "model-picker-head";
        back.replaceWith(head);
        head.append(back, control);
      }
    }

    renderPresetRows(select, state);
  }

  // The presets and "Custom": beside consens' own models, and where an own
  // plan is checked by them (drawCheckerSource), which says what a pick does.
  function renderPresetRows(select, state, { activePresetId = getActiveConsensusPresetId(), into = state.menu, who = null,
    pick = id => selectConsensusPreset(select, id),
    custom = () => { state.view = "custom"; renderCustomModelPicker(select); state.menu.querySelector("button")?.focus(); } } = {}) {
    getConsensusPresets().forEach(preset => {
      const resolved = resolveConsensusPresetValue(select, preset.id);
      const item = document.createElement("button");
      item.type = "button";
      item.className = "model-picker-option model-picker-preset-option";
      item.dataset.preset = preset.id;
      item.dataset.focusKey = `preset:${preset.id}`;
      item.setAttribute("role", "option");
      const isProLocked = !!preset.pro_only && window.isUserPro !== true;
      item.disabled = !resolved && !isProLocked;
      item.classList.toggle("is-locked", isProLocked);
      item.setAttribute("aria-disabled", String(isProLocked || !resolved));
      const isSelected = preset.id === activePresetId;
      item.classList.toggle("is-selected", isSelected);
      item.setAttribute("aria-selected", String(isSelected));

      const label = document.createElement("span");
      label.className = PRESET_LABEL_CLASS;
      // Name line: name, Pro badge, and on the right who answers.
      const head = document.createElement("span");
      head.className = "model-picker-preset-head";
      const name = document.createElement("span");
      name.className = "model-picker-preset-name";
      name.textContent = preset.label;
      head.appendChild(name);
      if (preset.pro_only) {
        const badge = document.createElement("span");
        badge.className = "pro-badge model-picker-pro-badge";
        badge.textContent = "Pro";
        head.appendChild(badge);
      }
      const marks = createPresetMarks(preset, who?.(preset));
      if (marks) head.appendChild(marks);
      label.appendChild(head);
      if (preset.hint) {
        const hint = document.createElement("span");
        hint.className = "model-picker-preset-hint";
        hint.textContent = preset.hint;
        label.appendChild(hint);
      }
      item.appendChild(label);

      item.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (isProLocked) {
          window.App.showProFeatureModal?.(`${preset.label || "High Quality"} mode`);
          return;
        }
        if (!item.disabled) pick(preset.id);
      });

      into.appendChild(item);
    });

    // "Custom" oeffnet die Aufstellung des Laufs: antwortende Provider samt
    // Modellwahl plus die Consensus-Engine (bewusst ohne Beschreibungen —
    // wer hier waehlt, kennt die Modelle).
    const customItem = document.createElement("button");
    customItem.type = "button";
    customItem.className = "model-picker-option model-picker-preset-option model-picker-custom-option";
    customItem.dataset.focusKey = "custom";
    customItem.setAttribute("role", "option");
    const customActive = activePresetId === "custom";
    customItem.classList.toggle("is-selected", customActive);
    customItem.setAttribute("aria-selected", String(customActive));

    const customLabel = document.createElement("span");
    customLabel.className = PRESET_LABEL_CLASS;
    const customName = document.createElement("span");
    customName.className = "model-picker-preset-name";
    customName.textContent = "Custom";
    customLabel.appendChild(customName);
    const customHint = document.createElement("span");
    customHint.className = "model-picker-preset-hint";
    // Active: who is chosen, as the overview row names them. The consensus
    // engine this select still carries is nobody's choice.
    const families = window.App.modelPrefs
      .filter(pref => byId(pref.checkId)?.checked)
      .map(pref => pref.label || pref.key);
    customHint.textContent = customActive && families.length ? families.join(", ") : "Choose each model yourself";
    customLabel.appendChild(customHint);
    customItem.appendChild(customLabel);

    const chevron = document.createElement("span");
    chevron.className = "model-picker-option-chevron";
    chevron.setAttribute("aria-hidden", "true");
    customItem.appendChild(chevron);

    customItem.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      custom();
    });

    into.appendChild(customItem);
  }

  // A back row returns to `targetView` of `targetSelect`: its own picker, or
  // the parent whose menu a linked companion draws into.
  function renderBackRow(select, state, label, targetView, targetSelect = select, returnKey = null) {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "model-picker-option model-picker-back-option";
    back.dataset.focusKey = `back:${targetView}`;
    const chevron = document.createElement("span");
    chevron.className = "model-picker-option-chevron is-back";
    chevron.setAttribute("aria-hidden", "true");
    back.appendChild(chevron);
    const labelEl = document.createElement("span");
    labelEl.className = "model-picker-option-label";
    labelEl.textContent = label;
    back.appendChild(labelEl);

    back.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      returnToLevel(targetSelect, targetView, returnKey);
    });

    state.menu.appendChild(back);
    return back;
  }

  function appendSectionLabel(menu, text, ...asides) {
    const label = document.createElement("div");
    label.className = "model-picker-section-label";
    const present = asides.filter(Boolean);
    if (present.length) {
      // Separate entries for the German page, not one run with markup.
      const name = document.createElement("span");
      name.textContent = text;
      label.append(name, ...present);
    } else {
      label.textContent = text;
    }
    menu.appendChild(label);
  }

  function focusPickerMenu(state) {
    const area = state.menu.querySelector('.model-picker-panel') || state.menu;
    (area.querySelector('.is-selected:not(:disabled), .is-current-group:not(:disabled)')
      || area.querySelector('button:not(:disabled)')
      || state.menu.querySelector('[role="tab"][aria-selected="true"]'))?.focus();
  }

  // Left/Right change the level: Right enters the focused row's level (a
  // provider, a linked section, Custom, a provider's models), Left takes the
  // menu's back row.
  const LEVEL_ROW = 'button[data-model-group], button[data-picker-level], .model-picker-custom-option, .model-picker-row-open, .agent-reasoning-option';
  function navigateModelGroup(select, event) {
    const state = getModelPickerState(select);
    if (!state?.grouped && !state?.companion) return false;
    if (event.target.matches('[role="tab"]')) {
      if (event.key !== 'ArrowRight') return false;
      focusPickerMenu(state);
      return true;
    }
    const target = event.key === 'ArrowRight' && event.target.matches(LEVEL_ROW)
      ? event.target : event.key === 'ArrowLeft' ? state.menu.querySelector('.model-picker-back-option') : null;
    if (!target && event.key === 'ArrowLeft') {
      const tab = state.menu.querySelector('[role="tab"][aria-selected="true"]');
      tab?.focus();
      return Boolean(tab);
    }
    if (!target || target.disabled) return false;
    target.click();
    return true;
  }

  function renderReasoningOption(select, state) {
    // Linked, the overview carries the reasoning row; one place is enough.
    if (state.companion) return;
    if (state.secondarySelect?.dataset.available !== 'true') return;
    const button = document.createElement('button'); button.type = 'button';
    button.className = 'model-picker-option agent-reasoning-option'; button.tabIndex = -1;
    if (state.menu.getAttribute('role') === 'menu') button.setAttribute('role', 'menuitem');
    button.textContent = `${window.App.t(state.secondaryLabel)} · ${window.App.t(state.secondarySelect.selectedOptions[0]?.textContent || 'Auto')} ›`;
    button.disabled = state.secondarySelect.disabled;
    button.addEventListener('click', event => {
      event.stopPropagation(); state.view = 'secondary'; renderCustomModelPicker(select);
      focusPickerMenu(state);
    });
    state.menu.append(button);
  }

  // A family's logo before its name, decorative (the name carries it). A
  // family outside the registry ("Other models") keeps an empty slot, so
  // every name starts in the same column.
  function createFamilyMark(provider) {
    const mark = document.createElement('span');
    mark.className = 'model-picker-family-mark'; mark.setAttribute('aria-hidden', 'true');
    const known = (window.App.modelPrefs || []).some(pref => pref.provider === provider);
    if (known && typeof window.App.createModelMark === 'function') mark.append(window.App.createModelMark(provider));
    return mark;
  }

  function renderModelGroups(select, state, groups) {
    state.menu.setAttribute('role', 'menu');
    for (const group of groups) {
      const options = Array.from(group.querySelectorAll('option'));
      const selected = options.find(option => option.selected);
      const button = document.createElement('button');
      button.type = 'button'; button.tabIndex = -1;
      button.className = 'model-picker-option model-picker-group-option';
      button.dataset.modelGroup = group.dataset.modelGroup;
      button.setAttribute('role', 'menuitem');
      button.setAttribute('aria-haspopup', 'listbox');
      button.classList.toggle('is-current-group', !!selected);
      button.disabled = group.disabled || options.every(option => option.disabled);
      button.setAttribute('aria-label', `${group.label}, ${options.length} models${selected ? `, selected: ${window.App.getModelOptionLabel(selected)}` : ''}`);
      const mark = createFamilyMark(group.dataset.modelGroup);
      const label = document.createElement('span');
      label.className = 'model-picker-option-label'; label.textContent = group.label;
      if (selected) label.dataset.currentModel = window.App.getModelOptionLabel(selected);
      const count = document.createElement('span');
      count.className = 'model-picker-group-count'; count.textContent = String(options.length);
      count.setAttribute('aria-hidden', 'true');
      const chevron = document.createElement('span');
      chevron.className = 'model-picker-option-chevron'; chevron.setAttribute('aria-hidden', 'true');
      button.append(mark, label, count, chevron);
      button.dataset.focusKey = `group:${group.dataset.modelGroup}`;
      button.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        enterOwnLevel(select, state, `group:${group.dataset.modelGroup}`, button);
        // Prefer an actual model over the back button on entry.
        (state.menu.querySelector('[data-value].is-selected:not(:disabled)')
          || state.menu.querySelector('[data-value]:not(:disabled)'))?.focus();
      });
      state.menu.append(button);
    }
    renderReasoningOption(select, state);
  }

  // --- The user's own plans (connect.js) ------------------------------------
  // With a plan in use the menu has two columns: the marks of Claude, ChatGPT
  // and consens, and beside them at once what is behind the chosen one. A plan
  // shows its models, where it runs and what is left of it; consens the
  // overview below, with its reviewers. Before that the overview stands alone,
  // with one row at its end that leads to the set-up (plan-offer.js row).

  function hasRail(select) {
    const { connect } = window.App;
    return select?.id === 'agentModelDropdown' && Boolean(connect?.allowed?.().length)
      && (connect.inUse() || Boolean(connect.planOf(select.value)));
  }

  // The plan of the current choice; "" for a model of consens.
  const planOf = select => (hasRail(select) && (select.value.startsWith('plan:auto#') ? 'auto' : window.App.connect.planOf(select.value))) || '';
  const consensGroups = select => Array.from(select.querySelectorAll('optgroup')).filter(group => !group.dataset.modelPlan);

  // What scrolls: the panel beside the rail; in a sheet the sheet itself.
  function scrollerOf(state) {
    return (!state.menu.hasAttribute('data-sheet') && state.menu.querySelector('.model-picker-panel')) || state.menu;
  }

  function el(tag, className, text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // A name, a computer or a number: never looked up as a text of the page.
  function given(node) {
    node.translate = false;
    node.setAttribute('data-i18n-skip', '');
    return node;
  }

  // The mark alone in the tone of the words (docs/brand.md), as the other
  // makers' marks stand here; the tile is for an app icon.
  function consensMark() {
    const mark = el('span', 'model-picker-family-mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.append(el('span', 'model-picker-consens-mark'));
    return mark;
  }

  // A list of choices, or a menu, may hold nothing else. A level that has both
  // ("Back" over its choices) keeps the choices in a list of their own, and
  // rows that only lead on are plain buttons of the dialog. Returns the lists
  // that need a name.
  function nameRoles(list) {
    if (list.querySelector('[role="listbox"]')) return [];
    const rows = [...list.querySelectorAll('button, a')];
    const all = role => rows.length > 0 && rows.every(row => row.getAttribute('role') === role);
    if (all('option') || all('menuitem')) {
      list.setAttribute('role', all('option') ? 'listbox' : 'menu');
      return [list];
    }
    const boxes = [];
    for (const row of [...list.children]) {
      if (row.getAttribute('role') === 'menuitem') row.removeAttribute('role');
      if (row.getAttribute('role') !== 'option') continue;
      let box = row.previousElementSibling;
      if (!box || box !== boxes.at(-1)) {
        box = el('div', 'model-picker-choices');
        box.setAttribute('role', 'listbox');
        row.before(box);
        boxes.push(box);
      }
      box.append(row);
    }
    return boxes;
  }

  function automaticMark() {
    const mark = el('span', 'model-picker-family-mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9Z"/></svg>';
    return mark;
  }

  // The first choice and its permission share one button. A later account
  // has its own button and can never be included by just choosing Automatic.
  async function pickAutomatic(device, { confirmed = false, include = false } = {}) {
    const { connect, agentChat, runRegistry } = window.App;
    const automatic = connect.automatic, before = runRegistry?.intent?.(), user = connect.user();
    if ((!automatic.state(device)?.on || include) && !await automatic.set(device, true, { confirmed, include })) return;
    if (before === runRegistry?.intent?.() && user === connect.user()) agentChat.pickAutomatic(device.id);
  }

  function drawAutomatic(select, state, devices) {
    const { t, connect } = window.App;
    const automatic = connect.automatic;
    const head = el('div', 'model-picker-plan-head');
    head.append(el('p', 'model-picker-plan-title', 'Automatic'));
    if (select.dataset.elsewhere === 'plans') head.append(el('p', 'model-picker-plan-note', 'Starts a new chat'));
    for (const device of devices) {
      const current = automatic.state(device);
      const active = select.value === 'plan:auto#' + device.id;
      if (devices.length > 1) head.append(given(el('strong', '', device.name)));
      const note = current?.on ? automatic.labels(current.plans) : automatic.explanation(device);
      head.append(given(el('p', 'model-picker-plan-note', note)));
      if (!active && (!current?.on || current.plans.length)) {
        const label = current?.on ? 'Use Automatic' : 'Turn on and use';
        head.append(sideAction(select, state, label, () => pickAutomatic(device, { confirmed: true }), 'automatic-' + device.id));
      }
      if (current?.left_out.length) head.append(sideAction(select, state,
        t('Include {plans}', { plans: automatic.labels(current.left_out) }), () => pickAutomatic(device, { include: true }), 'include-' + device.id));
    }
    const foot = el('div', 'model-picker-plan-rows');
    const room = connect.room();
    if (room) foot.append(valueRow('This chat', t('{share} full', { share: room.words }), 'context', () => enterOwnLevel(select, state, 'context')));
    foot.append(valueRow('Limits', '', 'limits', openLimits));
    state.menu.append(head, foot);
    syncCustomModelPicker(select);
  }

  // The level just drawn moves beside the rail.
  function setInRail(select, state) {
    const { menu } = state;
    const list = el('div', 'model-picker-list');
    list.append(...menu.childNodes);
    const named = nameRoles(list);
    const { PROVIDERS, allowed } = window.App.connect;
    const sides = [...allowed().map(id => ({ id, name: PROVIDERS[id].name, title: PROVIDERS[id].title, mark: () => createFamilyMark(PROVIDERS[id].family) })),
      { id: 'consens', name: 'consens', title: 'Models from consens', mark: consensMark }];
    if (window.App.connect.automatic?.devices().length) sides.unshift({ id: 'auto', title: 'Automatic', mark: automaticMark });
    const panel = el('div', 'model-picker-panel');
    panel.id = `${menu.id}-panel`;
    panel.setAttribute('role', 'tabpanel');
    const rail = el('div', 'model-picker-rail');
    rail.setAttribute('role', 'tablist');
    rail.setAttribute('aria-orientation', 'vertical');
    rail.setAttribute('aria-label', 'Models');
    for (const side of sides) {
      const tab = el('button', 'model-picker-side');
      const chosen = side.id === state.side;
      Object.assign(tab, { type: 'button', tabIndex: chosen ? 0 : -1, id: `${menu.id}-${side.id}` });
      tab.dataset.focusKey = `side:${side.id}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-label', side.id === 'auto' ? window.App.t(side.title) : side.title);
      if (side.id === 'auto') tab.title = window.App.t(side.title);
      tab.setAttribute('aria-selected', String(chosen));
      tab.setAttribute('aria-controls', panel.id);
      tab.append(side.mark());
      tab.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        setSide(select, side.id);
      });
      rail.append(tab);
      if (chosen) {
        panel.setAttribute('aria-labelledby', tab.id);
        named.forEach(box => box.setAttribute('aria-labelledby', tab.id));
      }
    }
    panel.append(list);
    // Tab goes from the rail to the row that matters most here.
    const row = panel.querySelector('.is-selected:not(:disabled), .is-current-group:not(:disabled)') || panel.querySelector('button:not(:disabled)');
    if (row) row.tabIndex = 0;
    menu.replaceChildren(rail, panel);
    menu.setAttribute('role', 'dialog');
    state.displayButton?.setAttribute('aria-haspopup', 'dialog');
  }

  function setSide(select, side) {
    const state = getModelPickerState(select);
    state.side = side;
    state.view = 'overview';
    state.listPosition = null;
    renderCustomModelPicker(select);
  }

  function statusLine(tone, words) {
    const line = el('p', 'model-picker-status');
    line.dataset.tone = tone;
    line.append(el('span', 'model-picker-status-dot'), given(el('span', '', words)));
    return line;
  }

  function sideAction(select, state, label, run, key = 'action') {
    const button = el('button', 'connect-btn is-quiet is-small model-picker-side-action', label);
    button.type = 'button';
    button.dataset.focusKey = `side-${key}`;
    button.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      const opener = state.displayButton;
      collapseExpandedModelPicker(select);
      run(opener);
    });
    return button;
  }

  // An option of the picker, or a model as agent-chat.js knows it.
  const nameOf = model => (model?.tagName ? window.App.getModelOptionLabel(model) : model?.label) || '';

  function usageLink(href) {
    const link = el('a', 'model-picker-option model-picker-usage-link', 'Manage usage');
    Object.assign(link, { href, target: '_blank', rel: 'noopener' });
    return link;
  }

  // A side that does not answer the next message says which model would, and
  // one tap turns to it. Returns that model, null where there is none.
  function switchSide(select, state, head) {
    const { agentChat, connect } = window.App;
    const model = !select.disabled && agentChat.pickOn(state.side);
    if (!model) return null;
    if (select.dataset.elsewhere === (state.side === 'consens' ? 'consens' : 'plans')) head.append(el('p', 'model-picker-plan-note', 'Starts a new chat'));
    head.append(sideAction(select, state, connect.PROVIDERS[state.side]?.turn || 'Switch to consens', () => agentChat.turnTo(state.side), 'switch'));
    return model;
  }

  // What ChatGPT can do beside answering: faster, for every chat of its
  // computer, and on by itself, for this chat (a level of reasoning).
  const LASTING = 'persistent';
  const MODE_ICONS = {
    fast: '<path d="M13 3.5 5.5 13.2h5.7l-.6 7.3 7.9-9.9h-5.8z"/>',
    lasting: '<path d="M12 12c-1.8-2.6-3.3-4-5.2-4a4 4 0 0 0 0 8c1.9 0 3.4-1.4 5.2-4 1.8-2.6 3.3-4 5.2-4a4 4 0 0 1 0 8c-1.9 0-3.4-1.4-5.2-4z"/>',
  };
  function modeIcon(mode) {
    const icon = el('span', 'model-picker-mode-icon');
    icon.dataset.mode = mode;
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${MODE_ICONS[mode]}</svg>`;
    return icon;
  }
  // Null where the computer does not know it.
  function fastOf(plan, device) {
    const own = plan === 'chatgpt' && device ? window.App.connectAccess?.of?.(device) : null;
    return own?.status === 'ready' && typeof own.fast === 'boolean' ? own.fast : null;
  }

  function modesRow(select, state, device) {
    const { t, connectAccess } = window.App;
    const effort = state.secondarySelect;
    const fast = fastOf(state.side, device);
    const lasting = effort?.dataset.available === 'true' && !effort.disabled && Array.from(effort.options).some(option => option.value === LASTING)
      ? effort.value === LASTING : null;
    if (fast === null && lasting === null) return null;
    const box = el('div', 'model-picker-modes');
    const mode = (key, label, words, on, run) => {
      const button = el('button', 'model-picker-mode');
      button.type = 'button';
      button.dataset.focusKey = `mode:${key}`;
      button.setAttribute('aria-pressed', String(on));
      // On, it is said under them, where the tooltip would stand.
      if (!on) button.title = t(words);
      button.append(modeIcon(key), el('span', '', label));
      button.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        run(!on);
      });
      box.append(button);
    };
    if (fast !== null) mode('fast', 'Fast', '1.5 to 2 times as fast. Most models use up your limits sooner for it.', fast, on => connectAccess.hurry(device, on));
    if (lasting !== null) {
      mode('lasting', 'Persistent', 'Works on by itself until the goal is reached, for hours if need be. Uses up your limits much sooner.', lasting, on => {
        if (on) state.beforeLasting = effort.value;
        const back = Array.from(effort.options).some(option => option.value === state.beforeLasting) ? state.beforeLasting : 'default';
        effort.value = on ? LASTING : back;
        effort.dispatchEvent(new Event('change', { bubbles: true }));
        renderCustomModelPicker(select);
      });
    }
    // Said once it is on: for what it counts, and what it costs.
    if (fast) box.append(el('p', 'model-picker-plan-note', 'Fast: all ChatGPT chats, higher usage'));
    if (lasting) box.append(el('p', 'model-picker-plan-note', 'Persistent: only this chat, much higher usage'));
    return box;
  }

  // One choice, one row, as with consens' own models: the long list of models
  // stands behind "Model". While several are being ticked, they stand there at once.
  function drawPlanSide(select, state) {
    const side = window.App.connect.side(state.side);
    const several = window.App.connectSeveral?.chosen() || [];
    const active = planOf(select) === state.side;
    let chosen = active && select.options[select.selectedIndex];
    const next = active ? select.value : window.App.agentChat.pickOn(state.side)?.id;
    const answers = side.parts.length > 0 && (active || (Boolean(next) && !window.App.connectSeveral?.on()));
    const part = side.parts.find(one => one.models.some(model => model.id === next)) || side.parts[0];
    const head = el('div', 'model-picker-plan-head');
    head.append(el('p', 'model-picker-plan-title', side.title));
    state.menu.append(head);
    if (answers) {
      head.append(statusLine(part.tone, part.words));
      if (part.help) head.append(sideAction(select, state, 'Show how', part.help, part.key));
      if (!active) chosen = switchSide(select, state, head);
    } else drawPlanModels(select, state, side, head);
    if (!side.parts.length) {
      if (side.connect) {
        head.append(given(el('p', 'model-picker-plan-note', side.connect.hint)));
        head.append(sideAction(select, state, side.connect.label, side.connect.run));
      } else {
        head.append(el('p', 'model-picker-plan-note', side.failed ? 'Your computers could not be loaded.' : 'Loading your plans…'));
      }
    }
    const foot = el('div', answers ? 'model-picker-plan-rows' : 'model-picker-plan-foot');
    if (answers) {
      const enter = view => () => enterOwnLevel(select, state, view);
      foot.append(valueRow('Model', several.length ? window.App.t('{count} models', { count: several.length }) : nameOf(chosen), 'models', enter('models')));
      if (active && part.device.online) {
        if (state.side === 'chatgpt') window.App.connectAccess?.refresh?.(part.device.id);
        const modes = !several.length && modesRow(select, state, part.device.id);
        if (modes) foot.append(modes);
      }
      const effort = active ? state.secondarySelect : null;
      if (effort?.dataset.available === 'true' && !effort.disabled) {
        foot.append(valueRow(state.secondaryLabel, window.App.t(effort.selectedOptions[0]?.textContent || 'Auto'), 'secondary', enter('secondary')));
      }
      const checker = active && window.App.planChecker?.view?.();
      if (checker) foot.append(valueRow('Reviewer', checker.value, 'checker', enter('checker')));
      if (checker && canChooseDepth(checker)) foot.append(depthRow(select, state, checker));
    }
    const room = active && answers && window.App.connect.room();
    if (room) foot.append(valueRow('This chat', window.App.t('{share} full', { share: room.words }), 'context', () => enterOwnLevel(select, state, 'context')));
    if (part) {
      const left = window.App.connect.leftOf(part.device, side.plan);
      if (!left && side.plan === 'chatgpt' && !part.kind) foot.append(el('p', 'model-picker-plan-note', 'Usage unknown'));
      foot.append(left ? valueRow(left.words, '', 'limits', openLimits, left.full) : usageLink(side.usage));
    }
    if (foot.childElementCount) state.menu.append(foot);
    syncCustomModelPicker(select);
  }

  // The models of a plan, under the computer they run on.
  function drawPlanModels(select, state, side, head = null) {
    // Said before one of them is picked, where the conversation cannot go along (agent-chat.js goes).
    const elsewhere = side.parts.length && select.dataset.elsewhere === 'plans' && el('p', 'model-picker-plan-note', 'Starts a new chat');
    if (head && elsewhere) head.append(elsewhere);
    const several = window.App.connectSeveral?.on() ? window.App.connectSeveral : null;
    side.parts.forEach((part, index) => {
      const place = head && !index ? head : head || side.parts.length > 1 ? el('div', 'model-picker-plan-head') : null;
      if (place && place !== head) state.menu.append(place);
      if (place) {
        place.append(statusLine(part.tone, part.words));
        if (part.help) place.append(sideAction(select, state, 'Show how', part.help, part.key));
      }
      const list = el('div', 'model-picker-plan-models');
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', `${window.App.t(side.title)}. ${part.words}`);
      if (several) list.setAttribute('aria-multiselectable', 'true');
      for (const model of part.models) {
        const option = Array.from(select.options).find(item => item.value === model.id);
        if (!option) continue;
        appendOption(select, state, select, option, { into: list, several });
        given(list.lastElementChild.querySelector('.model-picker-option-label'));
        // Its reason stands once, over the models it holds for.
        list.lastElementChild.querySelector('.model-picker-option-description')?.remove();
      }
      state.menu.append(list);
    });
    if (planOf(select) && side.parts.length && window.App.connectSeveral?.offered()) {
      const foot = el('div', 'model-picker-plan-foot');
      foot.append(severalRow(select));
      // Said before the question goes out: several answers draw on the same rest.
      const rest = several && window.App.limits?.ring(side.plan, currentPart(select, side).device.id);
      if (rest?.state === 'low') {
        const note = given(el('p', 'model-picker-plan-note'));
        const period = rest.window === 'five_hour' ? window.App.t('5-hour limit') : window.App.t('Weekly limit');
        note.append(el('strong', 'model-picker-limit', window.App.t('{window}: {share} left', { window: period, share: rest.left })),
          window.App.t('All selected models share this limit.'));
        foot.append(note);
      }
      state.menu.append(foot);
    }
  }

  function drawPlanModelLevel(select, state) {
    renderBackRow(select, state, 'Model', 'overview', select, 'level:models');
    drawPlanModels(select, state, window.App.connect.side(state.side));
    syncCustomModelPicker(select);
  }

  // --- Who checks an own plan's answers (plan-checker.js) -------------------
  // Two levels, like the models of consens: where the reviewer comes from, and
  // which one. There stands who gets what and which limit it uses, and until
  // that was agreed to once, the one button that starts it.

  function drawCheckerLevel(select, state) {
    const { planChecker } = window.App;
    const checker = planChecker?.view?.();
    if (!checker) return false;
    const choosing = state.view.startsWith('checker-depth:');
    const parent = choosing ? state.view.slice('checker-depth:'.length) : state.view;
    const source = checker.all.find(item => parent === `checker:${item.id}`);
    if (choosing && (source ? source.depths?.length > 1 : canChooseDepth(checker))) {
      drawDepthOptions(select, state, source || checker, parent);
    } else if (source) {
      state.view = parent;
      drawCheckerSource(select, state, checker, source);
    } else drawCheckerSources(select, state, checker);
    syncCustomModelPicker(select);
    return true;
  }

  const canChooseDepth = checker => checker?.state === 'on' && checker.depths?.length > 1;

  function drawCheckerSources(select, state, checker) {
    const { planChecker, t } = window.App;
    state.view = 'checker';
    const back = renderBackRow(select, state, 'Reviewer', 'overview', select, 'level:checker');
    if (checker.known) {
      const head = el('div', 'model-picker-head');
      back.replaceWith(head);
      const control = el('button', 'model-picker-switch');
      control.type = 'button';
      control.dataset.focusKey = 'checker-switch';
      control.setAttribute('role', 'switch');
      control.setAttribute('aria-label', 'Reviewer');
      syncCheckerSwitch(control);
      control.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        const was = control.getAttribute('aria-checked');
        planChecker.turn(was !== 'true');
        renderCustomModelPicker(select);
        // Drawn anew with its level: the knob still slides from where it was.
        const drawn = state.menu.querySelector('[data-focus-key=checker-switch]');
        if (!drawn) return;
        drawn.setAttribute('aria-checked', was);
        void drawn.offsetWidth;
        syncCheckerSwitch(drawn);
      });
      head.append(back, control);
    }
    const running = select.dataset.running === 'true' && RUNNING_NOTE;
    // The other plan turns with the one that answers: said once that is so.
    const turns = checker.turns && t('When {provider} answers, {writer} checks.', { provider: checker.name, writer: checker.writer });
    const note = running || checker.waiting || checker.apart || (checker.known ? turns : 'It’s best when a different AI checks than the one that answers.');
    if (note) state.menu.append(el('p', 'model-picker-plan-note model-picker-checker-note', note));
    for (const source of checker.all) {
      const chosen = checker.id === source.id;
      const row = el('button', 'model-picker-option model-picker-row-open model-picker-checker-source');
      row.type = 'button';
      row.tabIndex = -1;
      row.dataset.pickerLevel = `checker:${source.id}`;
      row.dataset.focusKey = `checker:${source.id}`;
      row.setAttribute('role', 'menuitem');
      row.classList.toggle('is-current-group', chosen);
      const words = el('span', PRESET_LABEL_CLASS);
      const name = given(el('span', 'model-picker-preset-name', source.name));
      if (chosen && source.model) name.append(' ', el('span', 'model-picker-checker-model', source.model.label));
      words.append(name, given(el('span', 'model-picker-preset-hint', source.hint)));
      const chevron = el('span', 'model-picker-option-chevron');
      chevron.setAttribute('aria-hidden', 'true');
      row.append(source.plan ? createFamilyMark(source.family) : consensMark(), words);
      row.append(chevron);
      row.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        enterOwnLevel(select, state, `checker:${source.id}`);
        focusPickerMenu(state);
      });
      state.menu.append(row);
    }
    if (canChooseDepth(checker)) state.menu.append(depthRow(select, state, checker));
  }

  // Who gets what and which limit it uses: read once, before agreeing.
  // Where nobody refines (plan-checker.js), nothing is said of it.
  function checkerTerms(source, writer) {
    const t = window.App.t, { name: provider } = source, refines = window.App.planChecker.refines();
    // The chosen scope is visible next to the confirmation button.
    if (source.depths?.length > 1) {
      return [...(refines ? [t('{provider} can revise the answer once based on feedback.', { provider: writer })] : []),
        source.id === 'same' ? t('This uses the same limit as the answer.') : refines ? t('Each uses its own limit.') : t('This uses your {provider} limit.', { provider })];
    }
    if (source.id === 'same') {
      return [refines ? t('{provider} reads the chat once more, checks the answer and improves it once.', { provider })
        : t('{provider} reads the chat once more and checks the answer.', { provider }), t('This uses the same limit as the answer.')];
    }
    const consens = source.id === 'consens';
    const reads = consens ? t('consens receives the chat up to each answer and checks it without your files.') : t('{provider} reads the chat and checks the answer.', { provider });
    if (!refines) return [reads, consens ? t('It uses your daily allowance.') : t('This uses your {provider} limit.', { provider })];
    return [reads, t('{provider} then improves it once.', { provider: writer }),
      consens ? t('Uses your daily allowance and {provider} limit.', { provider: writer }) : t('Each uses its own limit.')];
  }

  function drawCheckerSource(select, state, checker, source) {
    const { planChecker, connect, t } = window.App;
    given(renderBackRow(select, state, t('{provider} checks', { provider: source.name }), 'checker', select, `checker:${source.id}`));
    const agreed = planChecker.agreed(source.id);
    const place = el('div', 'model-picker-plan-head model-picker-checker-words');
    state.menu.append(place);
    const side = source.plan && connect.side(source.plan);
    const part = side && side.parts.find(item => item.device.id === connect.composer().device);
    if (source.why && source.why.kind !== 'offline' && (source.models.length || part?.help || !source.plan)) place.append(statusLine('off', source.why.kind === 'limited' ? source.hint : source.why.words.replace(/\.$/, '')));
    if (part?.help) place.append(sideAction(select, state, 'Show how', part.help, 'checker-help'));
    if (source.plan && !source.models.length) {
      if (side.connect && !part?.help) {
        place.append(given(el('p', 'model-picker-plan-note', side.connect.hint)),
          sideAction(select, state, side.connect.label, side.connect.run, 'checker-connect'));
      }
      return;
    }
    if (source.state === 'gone') place.append(statusLine('off', source.title));
    const note = words => { const line = given(el('p', 'model-picker-plan-note', words)); place.append(line); return line; };
    if (!agreed) {
      note(checkerTerms(source, checker.writer).join(' '));
    }
    if (!place.childElementCount) place.remove();
    const list = el('div', 'model-picker-plan-models');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Reviewer');
    state.menu.append(list);
    const current = !agreed || checker.id === source.id;
    const preset = getActiveConsensusPresetId();
    if (source.plan) {
      for (const model of source.models) {
        list.append(checkerOption(model.label, model.chosen && current, `checker-model:${model.id}`, () => {
          planChecker.pickModel(source.plan, model.id);
          take();
        }));
      }
    } else {
      renderPresetRows(state.companion, state, { into: list, activePresetId: current ? preset : '',
        // Without the maker that answers: who reads, not who is in the set.
        who: item => planChecker.consensFamilies(item),
        pick: id => { setConsensusPreset(state.companion, id); take(); },
        custom() {
          const companion = getModelPickerState(state.companion);
          state.visited = true;
          companion.view = 'custom';
          renderCustomModelPicker(state.companion);
          focusPickerMenu(state);
        } });
    }
    if (source.depths?.length > 1) {
      state.menu.append(depthRow(select, state, source));
      if (!agreed) state.menu.append(given(el('p', 'model-picker-plan-note model-picker-checker-note', depthNote(source.depth))));
    }
    // An own set is put together elsewhere: coming back, it still has to start.
    if (source.model && (!agreed || (preset === 'custom' && source.id === 'consens' && !current))) {
      const foot = el('div', 'model-picker-checker-start');
      const button = el('button', 'connect-btn', t('Check with {model}', { model: source.model.label }));
      button.type = 'button';
      button.dataset.focusKey = 'checker-start';
      button.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        planChecker.start(source.id);
        done();
      });
      foot.append(given(button));
      state.menu.append(foot);
    }
    // Known: the pick is the choice. New: it only moves the check, and the
    // button under it names who would start.
    function take() {
      if (!agreed) { renderCustomModelPicker(select); return; }
      planChecker.start(source.id);
      done();
    }
    // Back to the first level, where the choice now stands in its row.
    function done() {
      state.view = 'overview';
      renderCustomModelPicker(select, { back: true });
      state.menu.querySelector('[data-focus-key="level:checker"]')?.focus({ preventScroll: true });
    }
  }

  const CHECK_DEPTHS = {
    answer: ['Quick', 'Checks only the chat and the answer.'],
    work: ['Normal', 'Also checks commands and file changes at the end.'],
    along: ['Thorough', 'Checks work in stages. Sends verified errors at the next tool step and can pause risky actions.'],
  };
  const depthNote = id => window.App.t(id === 'along' && !window.App.planChecker.refines()
    ? 'Reads along live and pauses the work if there’s a risk.' : CHECK_DEPTHS[id][1]);

  function depthRow(select, state, source) {
    // When choosing a new reviewer, return to that provider without starting it.
    const row = valueRow('Review depth', window.App.t(CHECK_DEPTHS[source.depth][0]), 'checker-depth',
      () => enterOwnLevel(select, state, `checker-depth:${state.view}`, row));
    return row;
  }

  function drawDepthOptions(select, state, source, parent) {
    const key = 'level:checker-depth';
    renderBackRow(select, state, 'Review depth', parent, select, key);
    for (const id of source.depths) {
      const row = checkerOption(CHECK_DEPTHS[id][0], id === source.depth, `checker-depth:${id}`, () => {
        if (id !== source.depth) window.App.planChecker.pickDepth(id);
        returnToLevel(select, parent, key);
      }, false);
      row.classList.add('model-picker-depth-option');
      row.append(given(el('span', 'model-picker-option-description', depthNote(id))));
      state.menu.append(row);
    }
  }

  function checkerOption(label, selected, key, onPick, raw = true) {
    const row = el('button', 'model-picker-option');
    row.type = 'button';
    row.tabIndex = -1;
    row.dataset.focusKey = key;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(selected));
    row.classList.toggle('is-selected', selected);
    const words = el('span', 'model-picker-option-label', label);
    row.append(raw ? given(words) : words);
    row.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); onPick(); });
    return row;
  }

  function severalRow(select) {
    const row = el('div', 'model-picker-several');
    const name = el('span', 'model-picker-option-label', 'Ask several at once');
    name.id = 'modelPickerSeveral';
    const control = el('button', 'model-picker-switch is-several');
    control.type = 'button';
    control.dataset.focusKey = 'several';
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-labelledby', name.id);
    control.setAttribute('aria-checked', String(window.App.connectSeveral.on()));
    row.append(name, control);
    row.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      window.App.connectSeveral.set(!window.App.connectSeveral.on());
      renderCustomModelPicker(select);
    });
    return row;
  }

  // The computer whose limits are shown: the chosen model's, else the first.
  function currentPart(select, side) {
    return side.parts.find(part => part.models.some(model => model.id === select.value)) || side.parts[0] || null;
  }

  function valueRow(name, value, level, onEnter, note = '') {
    const row = el('button', 'model-picker-option model-picker-row-open model-picker-value-option');
    row.type = 'button';
    row.dataset.pickerLevel = level;
    row.dataset.focusKey = `level:${level}`;
    const chevron = el('span', 'model-picker-option-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    const words = el('span', 'model-picker-value-words');
    words.append(el('span', 'model-picker-option-label', name));
    if (note) words.append(given(el('small', 'model-picker-value-note', note)));
    row.append(words, given(el('span', 'model-picker-group-count', value)), chevron);
    row.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      onEnter();
      if (expandedModelPicker) focusPickerMenu(getModelPickerState(byId('agentModelDropdown')));
    });
    return row;
  }

  // Every limit has one place (sidebar-quota.js); the menu gives way to it.
  function openLimits() {
    const select = byId('agentModelDropdown');
    const { displayButton } = getModelPickerState(select);
    collapseExpandedModelPicker(select);
    window.App.sidebarQuota.setOpen(true, { trigger: displayButton });
    byId('sidebarQuota')?.focus({ preventScroll: true });
  }

  // What the page learns about the computers reaches an open menu too, once
  // the model list behind it has it (agent-chat.js render).
  function followPlans(select) {
    window.App.connect?.subscribe?.(() => window.setTimeout(() => {
      const state = getModelPickerState(select);
      if (expandedModelPicker !== select || state.menu.dataset.owner !== select.id) return;
      if (hasRail(select)) state.side ||= planOf(select) || 'consens';
      else if (state.view !== 'overview') return;
      renderCustomModelPicker(select);
    }));
  }

  // --- Linked pickers: one chip, one menu for two choices -----------------
  // Agent answers with one chat model and compares it with other models.
  // Both are the same question ("who answers?"), so the Agent chip carries
  // both: its menu opens on an overview with one section per choice, and
  // each row leads into that picker's own levels (provider -> model and
  // reasoning for the chat model; presets/Custom -> provider rows for the
  // comparison models). The companion keeps its select, persistence and
  // rules; it only draws into the parent's menu while linked.

  function renderLevelRow(state, { name, hint, level, disabled = false, title = "", onEnter }) {
    const row = el("button", "model-picker-option model-picker-row-open model-picker-level-option");
    row.type = "button";
    row.dataset.pickerLevel = level;
    row.dataset.focusKey = `level:${level}`;
    row.tabIndex = -1;
    row.disabled = disabled;
    if (title) row.title = title;
    const label = el("span", PRESET_LABEL_CLASS);
    const nameEl = el("span", "model-picker-preset-name", name);
    label.appendChild(nameEl);
    if (hint) {
      const hintEl = el("span", "model-picker-preset-hint", hint);
      label.appendChild(hintEl);
    }
    const chevron = el("span", "model-picker-option-chevron");
    chevron.setAttribute("aria-hidden", "true");
    row.append(label, chevron);
    row.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (!row.disabled) onEnter();
    });
    state.menu.appendChild(row);
    return row;
  }

  // The level a linked companion opens on: the way its own chip would open.
  function enterCompanion(state) {
    const companion = state.companion;
    const companionState = getModelPickerState(companion);
    if (!companionState) return;
    companionState.view = companionState.presets && getActiveConsensusPresetId() === "custom" ? "custom" : "presets";
    renderCustomModelPicker(companion);
  }

  function enterOwnLevel(select, state, view, row = null) {
    state.listPosition = row ? { key: row.dataset.focusKey, top: scrollerOf(state).scrollTop } : null;
    state.view = view;
    renderCustomModelPicker(select);
  }

  // Return to the provider that was opened, even if another is selected.
  // WebKit would otherwise centre the focused row in a still growing sheet.
  function returnToLevel(select, view, returnKey) {
    const state = getModelPickerState(select);
    const position = state.listPosition;
    state.listPosition = null;
    state.view = view;
    renderCustomModelPicker(select, { back: true });
    const origin = returnKey && Array.from(state.menu.querySelectorAll("[data-focus-key]"))
      .find(item => item.dataset.focusKey === returnKey && !item.disabled);
    if (origin && position?.key === returnKey) {
      scrollerOf(state).scrollTop = position.top;
      origin.focus({ preventScroll: true });
    } else if (origin) origin.focus();
    else if (state.grouped) focusPickerMenu(state);
  }

  // Beside the plans, consens sums up in their rows (drawPlanSide): what it
  // uses, which model answers, who checks, what is left.
  function drawConsensSide(select, state) {
    const { t, words } = window.App;
    const planned = planOf(select);
    const enter = view => () => enterOwnLevel(select, state, view);
    const head = el('div', 'model-picker-plan-head');
    head.append(el('p', 'model-picker-plan-title', 'Using consens allowance'));
    if (select.dataset.running === 'true') head.append(el('p', 'model-picker-plan-note', RUNNING_NOTE));
    const rows = el('div', 'model-picker-plan-rows');
    const groups = state.grouped ? consensGroups(select) : [];
    const chosen = planned ? switchSide(select, state, head) : select.options[select.selectedIndex];
    const model = valueRow('Model', nameOf(chosen) || t('Choose a model'), 'models', enter(groups.length ? 'groups' : 'models'));
    model.disabled = select.disabled;
    rows.append(model);
    const effort = state.secondarySelect;
    if (!planned && effort?.dataset.available === 'true') {
      const level = valueRow(state.secondaryLabel, t(effort.selectedOptions[0]?.textContent || 'Auto'), 'secondary', enter('secondary'));
      level.disabled = effort.disabled;
      rows.append(level);
    }
    const setting = words.reviewerSetting();
    const checked = valueRow('Reviewers', t(setting === 'off' ? 'Off' : words.reviewingShort(window.App.getSelectedModelCount?.() || 0, setting)), 'companion', () => enterCompanion(state));
    checked.disabled = state.companion.disabled;
    rows.append(checked);
    const left = window.App.sidebarQuota?.left();
    if (left) rows.append(valueRow(left.words, '', 'limits', openLimits, left.full));
    state.menu.append(head, rows);
  }

  function renderLinkedOverview(select, state) {
    if (hasRail(select)) { drawConsensSide(select, state); return; }
    // A menu may hold nothing but its rows; here headings and notes stand between them.
    state.menu.setAttribute("role", "dialog");
    const groups = state.grouped ? consensGroups(select) : [];
    const planned = planOf(select);
    const selected = planned ? null : select.options[select.selectedIndex];
    const group = selected?.parentElement?.tagName === "OPTGROUP" ? selected.parentElement : null;
    const locked = select.disabled;

    appendSectionLabel(state.menu, state.ownLabel);
    renderLevelRow(state, {
      name: selected ? window.App.getModelOptionLabel(selected) : "Choose a model",
      hint: group?.label || "",
      level: "models",
      disabled: locked,
      title: locked ? "The models are still loading" : "",
      onEnter: () => enterOwnLevel(select, state, groups.length ? "groups" : "models")
    });
    const effort = state.secondarySelect;
    if (!planned && effort?.dataset.available === "true") {
      renderLevelRow(state, {
        name: state.secondaryLabel,
        hint: effort.selectedOptions[0]?.textContent || "Auto",
        level: "secondary",
        disabled: effort.disabled,
        title: effort.disabled && !locked ? "This model thinks at one fixed level" : "",
        onEnter: () => enterOwnLevel(select, state, "secondary")
      });
    }
    // While a response runs, the choice is for the next message: said once,
    // quietly, so nobody wonders why the running answer did not change.
    if (select.dataset.running === "true") {
      const note = document.createElement("p");
      note.className = "model-picker-note";
      note.textContent = RUNNING_NOTE;
      state.menu.appendChild(note);
    }

    appendSectionLabel(state.menu, state.companionLabel);
    const count = window.App.getSelectedModelCount?.() || 0;
    const presetId = getActiveConsensusPresetId();
    const preset = presetId === "custom" ? null : getConsensusPresets().find(entry => entry.id === presetId);
    const families = window.App.modelPrefs
      .filter(pref => byId(pref.checkId)?.checked)
      .map(pref => pref.label || pref.key);
    const models = count === 1 ? "1 model" : `${count} models`;
    // Off, it says so; the models stay chosen for on again.
    const off = window.App.words?.reviewerSetting?.() === "off";
    renderLevelRow(state, {
      name: `${window.App.t(models)} · ${window.App.t(preset ? preset.label : "Custom")}`,
      hint: off ? "Reviewers off" : count < 1 ? "No cross-check" : families.join(", "),
      level: "companion",
      disabled: state.companion.disabled,
      onEnter: () => enterCompanion(state)
    });
    renderConnectRow(select, state);
  }

  function renderConnectRow(select, state) {
    const way = select.id === 'agentModelDropdown' && window.App.planOffer?.row();
    if (!way) return;
    const row = el('button', 'model-picker-option model-picker-row-open model-picker-connect-row');
    Object.assign(row, { type: 'button', tabIndex: -1 });
    row.dataset.focusKey = 'connect';
    row.setAttribute('aria-haspopup', 'dialog');
    const chevron = el('span', 'model-picker-option-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    row.append(...way.families.map(createFamilyMark), el('span', 'model-picker-option-label', way.label), chevron);
    row.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      const opener = state.displayButton;
      collapseExpandedModelPicker(select);
      way.run(opener);
    });
    const rule = el('div', 'model-picker-connect-rule');
    rule.setAttribute('role', 'separator');
    state.menu.append(rule, row);
  }

  // --- Custom: die ganze Aufstellung eines Laufs -------------------------
  // Custom zeigt, wer antwortet (mit Ein-/Ausschluss und Modellwahl je
  // Provider). Jede Zeile fuehrt in ihre eigene Modell-Liste und zurueck.

  function providerViewId(pref) {
    return "provider:" + pref.key;
  }

  // Views, die eine Modell-Liste zeigen: "provider:<key>".
  function isModelListView(view) {
    return String(view || "").startsWith("provider:");
  }

  function providerForView(view) {
    if (!String(view || "").startsWith("provider:")) return null;
    const key = String(view).slice("provider:".length);
    return window.App.modelPrefs.find(pref => pref.key === key) || null;
  }

  function currentOptionLabel(targetSelect) {
    const option = targetSelect?.options[targetSelect.selectedIndex];
    return option ? window.App.getModelOptionLabel(option) : "";
  }

  function chooseOption(select, option) {
    if (select.disabled || option.disabled || option.closest("optgroup")?.disabled
        || select.options[option.index] !== option) return false;
    // Agent, reasoning and individual reviewer models all persist through
    // their existing change listeners, whichever menu made the choice.
    select.selectedIndex = option.index;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  const pickValue = (select, value) => chooseOption(select, Array.from(select.options).find(item => item.value === value));

  // The models offered first: what this browser chose last, newest first. Each
  // plan in use and consens keep one place, so that no side has to be looked
  // for in the whole list.
  const SHORTLIST = 5;
  function shortlist(select) {
    const { connect, agentChat, modelPrefs } = window.App;
    const current = select.selectedOptions[0];
    const open = Array.from(select.options).filter(option => option.value && !option.disabled && !option.closest("optgroup")?.disabled);
    const bare = id => String(id || "").split("#")[0];
    const entryOf = id => open.find(option => option.value === id)
      || open.find(option => bare(option.value) === bare(id) && option.value === connect?.entry?.({ model_id: bare(id) })?.id);
    const plans = hasRail(select) ? connect.allowed().filter(plan => connect.side(plan).parts.length) : [];
    const recent = (agentChat?.recentModels?.() || []).map(entryOf).filter(Boolean);
    const sides = plans.length ? [...plans, "consens"].map(side => entryOf(agentChat.pickOn(side)?.id)) : [];
    // Before anything was chosen: a model of each family that checks as well.
    const start = recent.length + plans.length > 2 ? [] : modelPrefs.filter(pref => byId(pref.checkId)?.checked)
      .map(pref => open.find(option => option.parentElement.dataset.modelGroup === pref.provider)).slice(0, 2);
    // A model two computers offer stands here once: its row could not say which.
    const seen = new Set();
    const chosen = [current, ...sides, ...recent, ...start].filter(option => {
      if (option?.value.startsWith("plan:auto#")) return false;
      const id = option && bare(option.value);
      return id && !seen.has(id) && seen.add(id);
    }).slice(0, SHORTLIST);
    const age = option => (option === current ? -1 : recent.includes(option) ? recent.indexOf(option) : SHORTLIST);
    return chosen.sort((a, b) => age(a) - age(b));
  }

  // Only requested while opening an iOS menu. No catalogue or menu state
  // travels with typing, scrolling, or an answer streaming into the page.
  // `picks` the models, `reasoning`, `reviewers` and `limits` one row each,
  // `note` what holds while an answer runs (native-chat.js arranges them).
  function nativeModelMenu(select) {
    const state = getModelPickerState(select);
    if (!state || window.App.isGuest?.()) return {};
    const { t, getModelOptionLabel, connect } = window.App;
    const options = (target, group) => optionRows(target, group, target === state.secondarySelect);
    const result = {};
    if (!state.presets) {
      const own = planOf(select);
      const others = (state.grouped ? consensGroups(select) : []).map(group => ({
        title: t(group.label), detail: group.contains(select.selectedOptions[0]) ? currentOptionLabel(select) : "",
        disabled: group.disabled || !group.querySelector("option:not(:disabled)"),
        children: options(select, group),
      }));
      const elsewhere = side => select.dataset.elsewhere === side;
      const note = side => (elsewhere(side) ? [{ title: t("Starts a new chat"), disabled: true }] : []);
      const plans = hasRail(select) ? connect.allowed().map(connect.side).map(side => {
        const group = part => Array.from(select.querySelectorAll("optgroup")).find(item => item.dataset.modelGroup === part.key);
        if (!side.parts.length) {
          return { title: t(side.connect ? side.connect.label : side.title), detail: side.connect?.hint || "", disabled: !side.connect,
            run: () => side.connect?.run(state.displayButton) };
        }
        // One computer stands under the plan's name, several over their models.
        const one = side.parts.length === 1;
        return { title: t(side.title), detail: one ? side.parts[0].words : "", children: [...note("plans"), ...side.parts.map(part => ({
          section: true, ...(one ? {} : { title: part.words }), children: [
            ...(part.help ? [{ title: t("Show how"), run: () => part.help(state.displayButton) }] : []),
            ...(group(part) ? options(select, group(part)) : [])] }))] };
      }) : [];
      const computers = hasRail(select) ? connect.automatic?.devices() || [] : [];
      const autos = computers.flatMap(device => {
        const value = "plan:auto#" + device.id;
        const current = connect.automatic.state(device);
        return [{ title: t("Automatic"), symbol: "sparkles", identity: [select.id, value], checked: select.value === value,
          detail: computers.length > 1 ? device.name : "", run: () => pickAutomatic(device) },
          ...(current?.left_out.length ? [{ title: t("Include {plans}", { plans: connect.automatic.labels(current.left_out) }),
            run: () => pickAutomatic(device, { include: true }) }] : [])];
      });
      const all = plans.length ? [...autos, ...plans, { title: "consens", children: [...note("consens"), ...others] }]
        : others.length ? others : options(select);
      const several = window.App.connectSeveral;
      if (own && several?.offered()) {
        const now = several.chosen().length;
        // A native menu closes with every tap: the first one adds to the model in the picker.
        all.push({ title: t("Ask several at once"), detail: now ? t("{count} models", { count: now }) : "", children: plans.length
          // Two computers may offer the same model; only those of the one in the picker can be asked together.
          ? Array.from(select.querySelectorAll("optgroup[data-model-plan] option:not(:disabled)")).filter(option => several.together(option.value)).map(option => ({
            title: getModelOptionLabel(option), identity: ["several", option.value], checked: several.on() ? several.marked(option.value) : option.selected, disabled: several.blocked(option.value),
            run: () => {
              if (!several.on()) several.set(true);
              several.flip(option.value, id => pickValue(select, id));
            } })) : [] });
      }
      const limits = own && nativeLimits();
      if (limits) all.push({ section: true, children: [limits] });
      const way = window.App.planOffer?.row();
      if (way) all.push({ section: true, children: [{ title: t(way.label), symbol: "laptopcomputer", run: () => way.run(state.displayButton) }] });

      // What is left decides which one to take. In a chat that a choice would
      // leave, that it begins a new one matters more, and both do not fit.
      const left = (option, plan) => (plan
        ? connect.side(plan).parts.filter(part => part.key === option.parentElement.dataset.modelGroup).map(part => connect.leftOf(part.device, plan))[0]
        : window.App.sidebarQuota?.left?.())?.words;
      const picks = shortlist(select).map(option => {
        const plan = plans.length ? connect.planOf(option.value) : "";
        const away = elsewhere(plan ? "plans" : "consens");
        const words = plans.length && !away ? left(option, plan) : "";
        // "Claude · 86% left": with the plan's longer name the line breaks.
        const whose = !plans.length ? "" : !plan ? "consens" : words ? connect.PROVIDERS[plan].name : t(connect.PROVIDERS[plan].short);
        return { title: getModelOptionLabel(option), identity: [select.id, option.value], checked: option.selected, disabled: select.disabled,
          mark: plan ? connect.PROVIDERS[plan].family : option.parentElement.dataset.modelGroup,
          detail: [whose, away ? t("Starts a new chat") : words].filter(Boolean).join(" · "),
          run: () => chooseOption(select, option) };
      });
      result.picks = { section: true, children: [...autos, ...picks, { title: t("All models"), disabled: select.disabled, children: all }] };
      const effort = state.secondarySelect;
      if (effort?.dataset.available === "true") {
        result.reasoning = {
          title: t(state.secondaryLabel), symbol: "brain", disabled: effort.disabled,
          detail: t(effort.selectedOptions[0]?.textContent || "Auto"), children: options(effort),
        };
      }
      if (select.dataset.running === "true") {
        result.note = { title: t(RUNNING_NOTE), disabled: true };
      }
    }

    const target = state.presets ? select : state.companion;
    if (!target) return result;
    if (!state.presets && connect?.composer?.()) {
      const checker = window.App.planChecker?.view?.();
      if (checker) result.reviewers = nativeCheckerMenu(select, state, checker);
      result.limits = nativeLimits();
      return result;
    }
    const active = getActiveConsensusPresetId();
    const on = window.App.words?.reviewerSetting?.() !== "off";
    const children = [];
    if (!state.presets && window.App.switchReviewers) {
      children.push({
        title: t("Check answers"), checked: on,
        run: () => window.App.switchReviewers(!on),
      });
    }
    // The menu closes on a tap: who picks reviewers while they are off wants them.
    const asleep = children.length > 0 && !on;
    children.push(...nativePresets(target, id => {
      if (asleep && resolveConsensusPresetValue(target, id)) window.App.switchReviewers(true);
      selectConsensusPreset(target, id);
    }, asleep));
    const name = t(getConsensusPresets().find(p => p.id === active)?.label || "Custom");
    const count = window.App.getSelectedModelCount?.() || 0;
    result.reviewers = {
      title: t(state.presets ? "Models" : state.companionLabel), symbol: "checkmark.shield",
      detail: state.presets ? `${t(count === 1 ? "1 model" : count + " models")} · ${name}` : on && count ? name : t("Off"),
      disabled: target.disabled, children,
    };
    return result;
  }

  function optionRows(select, group = select, translated = false) {
    const { t, getModelOptionLabel } = window.App;
    return Array.from(group.querySelectorAll("option"), option => ({
      title: translated ? t(getModelOptionLabel(option)) : getModelOptionLabel(option),
      identity: [select.id, option.value],
      detail: [option.dataset.modelDetail, option.dataset.description, option.dataset.modelBadge].filter(Boolean).map(s => t(s)).join(" · "),
      checked: option.selected, disabled: select.disabled || option.disabled,
      run: () => chooseOption(select, option),
    }));
  }

  // What is left of the plan that answers.
  function nativeLimits() {
    const { t, connect } = window.App;
    const now = connect.composer();
    return now && { title: now.words, symbol: "gauge", detail: connect.pickedLeft(),
      children: [...connect.usageLines().map(title => ({ title, disabled: true })), { title: t("Limits"), symbol: "gauge", run: openLimits }] };
  }

  // The presets and, one level further, a lineup of one's own.
  function nativePresets(target, pick, asleep = false) {
    const { t, modelPrefs } = window.App;
    const active = getActiveConsensusPresetId();
    const presets = getConsensusPresets().map(preset => {
      const locked = preset.pro_only && window.isUserPro !== true;
      return {
        title: t(preset.label), detail: preset.hint && t(preset.hint), identity: preset.id,
        symbol: locked ? "lock" : undefined, checked: !asleep && active === preset.id,
        disabled: !locked && !resolveConsensusPresetValue(target, preset.id),
        run: () => (locked ? window.App.showProFeatureModal?.(`${preset.label || "High Quality"} mode`) : pick(preset.id)),
      };
    });
    const providers = [];
    for (const pref of modelPrefs) {
      const provider = byId(pref.selectId);
      const check = byId(pref.checkId);
      if (!provider || !check) continue;
      const included = check.checked;
      providers.push({
        title: pref.label, mark: pref.provider, detail: included ? currentOptionLabel(provider) : t("Off"),
        children: [
          { title: t("Include"), checked: included, disabled: check.disabled || (!included && capBlocksInclusion(pref)),
            run() {
              setModelSelectionState(pref, !included, { persist: true });
              markConsensusPresetCustom();
            } },
          { section: true, children: optionRows(provider) },
        ],
      });
    }
    return [{ section: true, children: presets }, { title: t("Custom"), symbol: "slider.horizontal.3", children: providers }];
  }

  // Who checks the answers of the user's own plan: one row per source with the
  // model that would read, the plan that answers itself last. Until a source
  // was agreed to, its row opens the page's sheet, which says who gets what.
  function nativeCheckerMenu(select, state, checker) {
    const { t, planChecker } = window.App;
    const setTo = getActiveConsensusPresetId();
    const preset = t(getConsensusPresets().find(item => item.id === setTo)?.label || "Custom");
    const nameOf = source => (source.plan ? source.model?.label || source.name : preset);
    const sheet = source => openModelPicker(select, { level: `checker:${source.id}` });
    const rows = ["other", "consens", "same"].map(id => checker.all.find(source => source.id === id)).filter(Boolean).map(source => ({
      title: nameOf(source), identity: ["checker", source.id], mark: source.family, checked: checker.id === source.id,
      // Whose plan it is says the mark: words only where something is in the way.
      detail: source.state === "on" ? "" : source.hint,
      run: () => (planChecker.agreed(source.id) && !["away", "gone"].includes(source.state) ? planChecker.start(source.id) : sheet(source)),
    }));
    const children = [
      ...(checker.known ? [{ title: t("Check answers"), detail: checker.apart || "", checked: checker.on, run: () => planChecker.turn(!checker.on) }] : []),
      { section: true, children: rows },
    ];
    const source = checker.all.find(item => item.id === checker.id);
    let models = [];
    if (source?.plan) {
      models = source.models.map(model => ({
        title: model.label, identity: ["checker-model", source.plan, model.id], checked: model.chosen,
        run: () => planChecker.pickModel(source.plan, model.id) }));
    } else if (source && !source.why) {
      const [presets, custom] = nativePresets(state.companion, id => setConsensusPreset(state.companion, id));
      models = [...presets.children, custom];
    }
    const depths = canChooseDepth(checker) ? checker.depths.map(id => ({
      title: t(CHECK_DEPTHS[id][0]), detail: depthNote(id), checked: checker.depth === id,
      identity: ["checker-depth", checker.plan, checker.id, checker.depth, id],
      run: () => planChecker.pickDepth(id),
    })) : [];
    // One row for both: the model already stands above, the depth is its value.
    if (models.length || depths.length) {
      const [model, depth] = [t("Model"), t("Review depth")];
      children.push({ section: true, children: [{
        title: !depths.length ? model : models.length ? t("Model and depth") : depth, symbol: "slider.horizontal.3",
        detail: depths.length ? t(CHECK_DEPTHS[checker.depth][0]) : "",
        children: [[model, models], [depth, depths]].filter(([, rows]) => rows.length)
          .map(([title, rows]) => ({ section: true, title, children: rows })),
      }] });
    }
    return { title: t("Reviewer"), symbol: "checkmark.shield", disabled: select.disabled, children,
      detail: source && checker.state === "on" ? nameOf(source) : checker.value };
  }

  function renderProviderRow(select, state, pref) {
    const providerSelect = byId(pref.selectId);
    if (!providerSelect) return;
    const checkbox = byId(pref.checkId);
    const included = checkbox ? checkbox.checked : true;

    const row = el("div", "model-picker-row");
    row.classList.toggle("is-excluded", !included);

    const toggle = el("button", "model-picker-row-toggle");
    toggle.type = "button";
    toggle.dataset.focusKey = `toggle:${pref.key}`;
    toggle.setAttribute("role", "checkbox");
    toggle.setAttribute("aria-checked", String(included));
    // A checkbox keeps its name, aria-checked says the state; the title
    // tells what a click does.
    toggle.setAttribute("aria-label", pref.label);
    const capped = !included && capBlocksInclusion(pref);
    toggle.title = included
      ? pref.label + " answers this run — click to leave it out"
      : (capped
        ? `A run compares up to ${runFamilyCap()} models — leave one out to add ${pref.label}`
        : pref.label + " is left out — click to include it");
    toggle.disabled = !!checkbox?.disabled || capped;
    toggle.innerHTML = '<span class="model-picker-row-check" aria-hidden="true"></span>';
    toggle.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (toggle.disabled) return;
      setModelSelectionState(pref, !included, { persist: true });
      markConsensusPresetCustom();
      renderCustomModelPicker(select);
    });

    const open = el("button", "model-picker-option model-picker-row-open");
    open.type = "button";
    open.dataset.focusKey = `open:${pref.key}`;
    const label = el("span", PRESET_LABEL_CLASS);
    const name = el("span", "model-picker-preset-name", pref.label);
    const hint = el("span", "model-picker-preset-hint", currentOptionLabel(providerSelect));
    label.append(name, hint);
    open.append(createFamilyMark(pref.provider), label);
    const chevron = el("span", "model-picker-option-chevron");
    chevron.setAttribute("aria-hidden", "true");
    open.appendChild(chevron);
    open.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      enterOwnLevel(select, state, providerViewId(pref), open);
    });

    row.append(toggle, open);
    state.menu.appendChild(row);
  }

  function renderCustomOverview(select, state) {
    // Keep Back, the count and the switch in reach while the list scrolls.
    const header = document.createElement("div");
    header.className = "model-picker-custom-head";
    // Opened from an own plan's reviewers it leads back there; the switch of
    // consens' own agent has no say in that.
    const visiting = state.parent && getModelPickerState(state.parent).visited === true;
    const back = visiting ? renderBackRow(select, state, "Presets", "checker:consens", state.parent) : renderBackRow(select, state, "Presets", "presets");
    back.setAttribute("aria-label", "Back to presets");
    header.append(back);
    state.menu.append(header);

    // Next to an Agent answer these models review it (and answer when the
    // agent asks them): none is a message nobody checks (Compare needs two).
    const comparisonOnly = select.dataset.comparisonOnly === "true";
    // The count has its own space from the start. A requirement
    // that appeared above the rows only below the minimum moved every row
    // under the pointer, one click before the last.
    const selectedCount = window.App.getSelectedModelCount?.() || 0;
    const minimum = comparisonOnly ? 0 : 2;
    const requirement = document.createElement("span");
    requirement.className = "model-picker-requirement";
    requirement.setAttribute("role", "status");
    requirement.classList.toggle("is-invalid", selectedCount < minimum);
    requirement.textContent = selectedCount < minimum ? `At least 2 · ${selectedCount} selected`
      : selectedCount < 1 ? "No cross-check"
        : selectedCount === 1 ? "1 model selected" : `${selectedCount} models selected`;
    appendSectionLabel(header, comparisonOnly ? "Reviewers" : "Answering models", requirement,
      state.parent && !visiting ? createReviewersSwitch() : null);
    window.App.modelPrefs.forEach(pref => renderProviderRow(select, state, pref));
  }

  // Every level change redraws the menu. Focus that was inside stays inside:
  // on the same row when the new level has it (a toggled provider), else on
  // the level's selected or first row, never on <body>.
  // On a phone the menu is a sheet: another level slides in sideways
  // (App.popover.turn), back the other way. The level drawn last is the
  // menu's, whichever picker drew it (a linked companion draws into its
  // parent's menu).
  function renderCustomModelPicker(select, { back = false } = {}) {
    const state = getModelPickerState(select);
    if (!state) return;
    const active = document.activeElement;
    const hadFocus = !!active && state.menu.contains(active);
    const focusKey = hadFocus ? active.dataset?.focusKey : null;
    // The keyboard's ring comes back only where it stood: not after a click.
    const ring = hadFocus && active.matches(":focus-visible");
    const level = `${select.id}:${state.view}`;
    const draw = () => drawModelPickerLevel(select, state);
    const moved = state.menu.__drawnLevel && state.menu.__drawnLevel !== level;
    if (hasRail(state.parent || select)) {
      // The rail stands still; a level changes beside it, and a redraw of
      // the same one keeps the reader's place.
      const top = scrollerOf(state).scrollTop;
      draw();
      scrollerOf(state).scrollTop = moved ? 0 : top;
    } else if (moved && window.App.popover?.turn) {
      window.App.popover.turn(state.menu, draw, { back });
    } else {
      draw();
    }
    state.menu.__drawnLevel = level;
    if (hadFocus && !state.menu.contains(document.activeElement)) {
      const same = focusKey
        ? Array.from(state.menu.querySelectorAll("[data-focus-key]")).find(el => el.dataset.focusKey === focusKey && !el.disabled)
        : null;
      if (same) same.focus({ preventScroll: true, focusVisible: ring });
      else focusPickerMenu(state);
    }
  }

  function drawModelPickerLevel(select, state) {
    state.menu.innerHTML = "";
    state.menu.setAttribute('role', 'listbox');
    state.menu.dataset.owner = select.id;
    const primary = state.parent || select;
    const railed = hasRail(primary);
    state.menu.classList.toggle('has-rail', railed);
    if (!railed) { drawOwnLevel(select, state); return; }
    state.menu.style.setProperty('--rail-rows', window.App.connect.menuRows());
    const owner = getModelPickerState(primary);
    // consens' reviewers, chosen for an own plan: its side stays where it is.
    if (primary === select) owner.visited = false;
    if ((primary !== select && !owner.visited) || !owner.side) owner.side = 'consens';
    const computers = window.App.connect.automatic?.devices() || [];
    if (owner.side === 'auto' && !computers.length) owner.side = window.App.connect.allowed()[0] || 'consens';
    if (owner.side === 'auto' && state.view !== 'context') drawAutomatic(select, state, computers);
    else if (String(state.view).startsWith('checker') && owner.side !== 'consens' && drawCheckerLevel(select, state)) { /* drawn */ }
    else if (owner.side === 'consens' || state.view === 'secondary' || primary !== select) drawOwnLevel(select, state);
    else if (state.view === 'models' && window.App.connect.side(owner.side).parts.length) drawPlanModelLevel(select, state);
    else if (state.view === 'context' && (owner.side === 'auto' || planOf(select) === owner.side) && window.App.connect.room()) {
      renderBackRow(select, state, 'This chat', 'overview', select, 'level:context');
      const place = el('div', 'model-picker-plan-head');
      state.menu.append(place);
      window.App.connectContext.draw(place);
      syncCustomModelPicker(select);
    } else { state.view = 'overview'; drawPlanSide(select, state); }
    if (state.view === 'overview' && primary === select) renderConnectRow(select, state);
    setInRail(primary, owner);
  }

  function drawOwnLevel(select, state) {
    if (state.companion && state.view === "overview") {
      renderLinkedOverview(select, state);
      syncCustomModelPicker(select);
      return;
    }

    const groups = state.grouped ? consensGroups(select) : [];
    const group = groups.find(item => state.view === `group:${item.dataset.modelGroup}`);
    if (groups.length && !group && state.view !== 'secondary') {
      state.view = 'groups';
      if (state.companion) {
        state.menu.setAttribute('role', 'menu');
        renderBackRow(select, state, state.ownLabel, 'overview', select, 'level:models');
      }
      renderModelGroups(select, state, groups);
      syncCustomModelPicker(select);
      return;
    }

    // Preset-Ebene: Daily/Open Models/High Quality + Custom statt der Modell-Liste.
    if (state.presets && state.view !== "custom" && !isModelListView(state.view)) {
      renderConsensusPresetMenu(select, state);
      syncCustomModelPicker(select);
      return;
    }

    if (state.presets && state.view === "custom") {
      renderCustomOverview(select, state);
      syncCustomModelPicker(select);
      return;
    }

    // Modell-Liste: die eines Providers. Ohne Preset-Ebene (die Picker in
    // den Antwortboxen) ist es unveraendert die Liste des eigenen Selects.
    const pref = state.presets ? providerForView(state.view) : null;
    const secondary = state.secondarySelect && state.view === 'secondary';
    const targetSelect = secondary ? state.secondarySelect : pref ? byId(pref.selectId)
      : state.presets ? null : select;
    if (!targetSelect) {
      state.view = "custom";
      renderCustomOverview(select, state);
      syncCustomModelPicker(select);
      return;
    }

    if (state.presets && pref) {
      renderBackRow(select, state, pref.label, "custom", select, `open:${pref.key}`);
    }
    if (group) renderBackRow(select, state, group.label, 'groups', select, `group:${group.dataset.modelGroup}`);
    // Linked, reasoning and the flat model list hang off the overview.
    if (secondary) renderBackRow(select, state, state.secondaryLabel, state.companion ? 'overview' : groups.length ? 'groups' : 'models', select, 'level:secondary');
    else if (state.companion && !group && !state.presets) renderBackRow(select, state, state.ownLabel, 'overview', select, 'level:models');

    Array.from(group ? group.querySelectorAll('option') : targetSelect.options)
      .forEach(option => appendOption(select, state, targetSelect, option, { pref, secondary }));

    if (!secondary && !group) renderReasoningOption(select, state);
    syncCustomModelPicker(select);
  }

  // One choice of `targetSelect`, drawn into the menu of `select`.
  // `several`: more than one row can be marked, and the menu stays open (connect-several.js).
  function appendOption(select, state, targetSelect, option, { pref = null, secondary = false, into = state.menu, several = null } = {}) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "model-picker-option";
    // data-value ist der Sync-Haken fuer den EIGENEN Select (siehe
    // syncCustomModelPicker). In der Liste eines fremden Provider-Selects
    // waere er eine falsche Aussage ueber die Consensus-Auswahl.
    if (targetSelect === select) item.dataset.value = option.value;
    if (secondary) item.dataset.settingValue = option.value;
    item.setAttribute("role", "option");
    const marked = several ? several.marked(option.value) : option.selected;
    item.setAttribute("aria-selected", String(marked));
    item.disabled = option.disabled || Boolean(several?.blocked(option.value));
    item.tabIndex = -1;
    item.classList.toggle("is-selected", marked);
    // A device update can redraw the menu between two arrow keys.
    item.dataset.focusKey = several ? `several:${option.value}` : `option:${targetSelect.id}:${option.value}`;
    const badges = (option.dataset.modelBadge || "")
      .split(/\s*(?:\u00c2\u00b7|\u00b7)\s*/)
      .map(badge => badge.trim())
      .filter(Boolean);
    if (!badges.length && option.classList.contains("premium-option")) {
      badges.push("Pro");
    }
    const hasProBadge = badges.some(badge => badge.toLowerCase() === "pro");
    item.classList.toggle("is-premium", option.classList.contains("premium-option") || hasProBadge);

    const label = document.createElement("span");
    label.className = "model-picker-option-label";
    label.textContent = window.App.getModelOptionLabel(option);
    item.appendChild(label);
    if (option.dataset.modelDetail) {
      const detail = document.createElement("span");
      detail.className = "model-picker-option-detail";
      detail.textContent = option.dataset.modelDetail;
      label.append(" ", detail);
    }
    if (option.dataset.description) {
      const description = document.createElement("span");
      description.className = "model-picker-option-description";
      description.textContent = option.dataset.description;
      item.appendChild(description);
    }

    badges.forEach(badgeText => {
      const badge = document.createElement("span");
      badge.className = `pro-badge model-picker-pro-badge${badgeText.toLowerCase() === "pro" ? "" : " is-neutral"}`;
      badge.textContent = badgeText;
      item.appendChild(badge);
    });

    let pointerStart = null;
    let didCommitFromPointer = false;

    function commitSelection(event) {
      event.preventDefault();
      event.stopPropagation();
      if (several) {
        several.flip(option.value, id => pickValue(select, id));
        renderCustomModelPicker(select);
        return;
      }
      if (!chooseOption(targetSelect, option)) return;

      // Ein Provider-Modell ist eine Zeile in der Aufstellung, kein Abschluss:
      // zurueck in die Uebersicht statt das Menue zu schliessen.
      if (pref) {
        returnToLevel(select, "custom", `open:${pref.key}`);
        return;
      }
      const restoreFocus = state.menu.contains(document.activeElement);
      collapseExpandedModelPicker(select);
      if (restoreFocus) (state.displayButton || state.host).focus();
    }

    item.addEventListener("pointerdown", event => {
      pointerStart = { x: event.clientX, y: event.clientY };
      didCommitFromPointer = false;
    });

    item.addEventListener("pointerup", event => {
      if (!pointerStart) return;
      const dx = Math.abs(event.clientX - pointerStart.x);
      const dy = Math.abs(event.clientY - pointerStart.y);
      pointerStart = null;
      if (dx > 8 || dy > 8) return;

      didCommitFromPointer = true;
      commitSelection(event);
    });

    item.addEventListener("click", event => {
      if (didCommitFromPointer) {
        event.preventDefault();
        event.stopPropagation();
        didCommitFromPointer = false;
        return;
      }
      commitSelection(event);
    });

    into.appendChild(item);
  }

  // `ownLevelsOnly`: close only if the select's own levels are on screen. A
  // linked menu showing the overview redraws instead (its row turns locked),
  // and one showing the companion's level stays as it is.
  function collapseExpandedModelPicker(select = expandedModelPicker, { ownLevelsOnly = false } = {}) {
    let state = getModelPickerState(select);
    if (!state) return;
    // A linked companion's menu is its parent's: closing it closes that.
    if (state.parent) {
      select = state.parent;
      state = getModelPickerState(select);
    }
    if (ownLevelsOnly && state.companion && expandedModelPicker === select) {
      if (state.menu.dataset.owner !== select.id) return;
      if (state.view === "overview") {
        renderCustomModelPicker(select);
        return;
      }
    }

    if (state.menu.classList.contains("is-open")) window.App.popover?.closed(state.menu);
    state.menu.classList.remove("is-open");
    state.host.classList.remove("is-expanded", "is-open");
    // Only a host that is itself the trigger says open or closed; a plain
    // wrapper may not carry aria-expanded (axe aria-allowed-attr).
    if (!state.displayButton) state.host.setAttribute("aria-expanded", "false");

    if (state.displayButton) {
      state.displayButton.setAttribute("aria-expanded", "false");
    }

    state.anchor?.setAttribute("aria-expanded", "false");
    // Opening the sheet can dismiss the keyboard. An empty editor may now
    // rest again, while collapse() keeps the draft or an attachment open.
    if (state.anchor?.closest(".hero-greeting")) window.App.composer?.collapse();
    const anchored = Boolean(state.anchor);
    state.anchor = null;
    // Switched off in its own menu, the reviewers' control goes with it.
    if (anchored) window.App.renderComposerMode?.();
    if (expandedModelPicker === select) {
      expandedModelPicker = null;
      composerPickerResize?.disconnect();
    }
  }

  // Fit composer menus to the visible viewport, including short windows and
  // the virtual keyboard. Keep the existing menu host and keyboard handlers.
  function fitComposerPicker(state) {
    if (!state?.menu.classList.contains('is-open') || state.menu.hasAttribute('data-sheet')
        || !state.host.closest('.chat-input-container')) return;
    // A menu opened from another control (the models under the field) comes
    // out of that control while it is on screen.
    const anchor = state.anchor?.isConnected && state.anchor.getClientRects().length ? state.anchor : null;
    const triggerElement = anchor || state.displayButton || state.host;
    const trigger = triggerElement.getBoundingClientRect();
    const parent = state.menu.offsetParent;
    if (!parent) return;
    const bounds = parent.getBoundingClientRect();
    const viewport = window.visualViewport;
    let topEdge = (viewport?.offsetTop || 0) + 12;
    // A tall menu must not put its first option under the fixed app navigation.
    document.querySelectorAll('.app-mobile-header, #viewSwitch').forEach(header => {
      const rect = header.getBoundingClientRect();
      if (rect.width && rect.height && rect.bottom < trigger.top) topEdge = Math.max(topEdge, rect.bottom + 8);
    });
    const bottomEdge = (viewport?.offsetTop || 0) + (viewport?.height || innerHeight) - 12;
    const leftEdge = (viewport?.offsetLeft || 0) + 12;
    const rightEdge = (viewport?.offsetLeft || 0) + (viewport?.width || innerWidth) - 12;
    const above = trigger.top - topEdge - 8;
    const below = bottomEdge - trigger.bottom - 8;
    const upward = above > below;
    const width = Math.min(state.menuWidth || (state.menu.classList.contains('has-rail') ? 372 : 320), rightEdge - leftEdge);
    // Opened, the menu holds still under the pointer. The Reviewers chip
    // changes its words under a click ("2 AIs" / "3 AIs"): beside Send it
    // grows to the left, in a full row (a narrow field, a wider fallback
    // font) to the right, into the chat model's picker that holds the menu.
    // Neither of its ends stands still, the end of the models at Send does.
    const models = triggerElement.closest('.composer-models');
    const still = models ? models.getBoundingClientRect().right : trigger.right;
    // With the plans beside it the menu is wider than the chip's side of the
    // field: it ends where the field ends.
    const field = state.menu.classList.contains('has-rail') && triggerElement.closest('.chat-input-container');
    const wanted = field ? field.getBoundingClientRect().right - width
      : state.menuFromRight == null ? trigger.left : still + state.menuFromRight;
    const left = Math.max(leftEdge, Math.min(wanted, rightEdge - width));
    if (state.menuFromRight == null) state.menuFromRight = left - still;
    const room = Math.max(0, upward ? above : below);
    state.menu.style.setProperty('--picker-room', `${room}px`);
    Object.assign(state.menu.style, {
      boxSizing: 'border-box',
      width: `${width}px`, maxHeight: `${Math.min(420, room)}px`,
      left: `${left - bounds.left - parent.clientLeft}px`,
      right: 'auto',
      top: upward ? 'auto' : `${trigger.bottom - bounds.top - parent.clientTop + 8}px`,
      bottom: upward ? `${bounds.bottom - parent.clientTop - trigger.top + 8}px` : 'auto'
    });
  }
  const fitOpenPicker = () => fitComposerPicker(getModelPickerState(expandedModelPicker));
  // Expansion changes the trigger's position after the initial measurement.
  // Observe only while a menu is open; absolute menus cannot resize this box.
  const composerPickerResize = typeof ResizeObserver === 'function' ? new ResizeObserver(fitOpenPicker) : null;
  window.addEventListener('resize', fitOpenPicker);
  window.addEventListener('scroll', fitOpenPicker, true);
  window.visualViewport?.addEventListener('resize', fitOpenPicker);

  // `secondary` opens the reasoning level, `level: "models"` the chat model
  // list. A linked companion opens inside its parent's menu, on its own level.
  // `trigger`: the control that asked (the login dialog gives the focus back).
  // `anchor`: the control the menu comes out of, when not the chip (the
  // models under the field and the reviewers beside the chip).
  function openModelPicker(select, { secondary = false, level = secondary ? "secondary" : null, trigger = null, anchor = null } = {}) {
    let state = getModelPickerState(select);
    // A guest cannot choose models yet. Every way into the composer's
    // pickers (the chip, Reasoning, Reviewers, a notice) is this
    // door: it asks for the login with the reason instead of opening a menu
    // whose choices need an account.
    if (state && window.App.isGuest?.() && state.host.closest(".chat-input-container")) {
      const reasoning = level === "secondary";
      window.App?.closeAttachMenu?.();
      window.App.askToLogIn?.(reasoning ? "Log in to choose the reasoning." : "Log in to choose your models.",
        { trigger: trigger || (state.parent ? getModelPickerState(state.parent) : state)?.displayButton || state.host,
          source: reasoning ? "reasoning" : "models" });
      return;
    }
    if (state?.parent) {
      if (select.disabled) return;
      select = state.parent;
      state = getModelPickerState(select);
      level = "companion";
    }
    const companionOpen = !!state?.companion && !state.companion.disabled;
    if (!select || !state) return;
    if (select.disabled && !(companionOpen && (level === null || level === "companion"))) return;

    // The iPhone greeting opens just the sheet. Unfolding its parent would
    // move the examples and field behind the sheet, then back on dismissal.
    if (state.host.closest('.chat-input-container') && !anchor?.closest('.hero-greeting')) {
      window.App.composer?.expand();
    }

    if (expandedModelPicker && expandedModelPicker !== select) {
      collapseExpandedModelPicker(expandedModelPicker);
    }

    // Genau EIN Popup im Composer: das (+)-Menue stoppt auf seinem Trigger die
    // Propagation, also erreicht es unser document-Listener nie — es muss hier
    // ausdruecklich zugemacht werden.
    window.App?.closeAttachMenu?.();

    // Einstiegs-View: aktive Preset-Nutzer sehen die Presets, Custom-Nutzer
    // landen ohne Umweg in ihrer Aufstellung. Nie in einer Modell-Liste —
    // die ist immer nur eine Ebene tiefer, die man selbst geoeffnet hat.
    if (state.presets) {
      state.view = getActiveConsensusPresetId() === "custom" ? "custom" : "presets";
    }
    if (state.secondarySelect) state.view = level === "secondary" ? 'secondary' : 'models';
    if (state.companion) {
      state.view = ["secondary", "models", "checker"].includes(level) || String(level).startsWith("checker:") ? level : "overview";
    }

    if (hasRail(select)) state.side = planOf(select) || 'consens';

    if (state.companion && level === "companion") enterCompanion(state);
    else renderCustomModelPicker(select);
    if (state.anchor && state.anchor !== anchor) state.anchor.setAttribute("aria-expanded", "false");
    state.anchor = anchor;
    anchor?.setAttribute("aria-expanded", "true");
    // One of the app's popovers (App.popover): every other menu closes, and
    // the menu comes out of its chip (overlays.css).
    if (!state.menu.classList.contains("is-open")) {
      window.App.popover?.opened(state.menu, { trigger: anchor || state.displayButton || state.host });
    }
    state.host.classList.add("is-expanded", "is-open");
    if (!state.displayButton) state.host.setAttribute("aria-expanded", "true");
    state.menu.classList.add("is-open");

    if (state.displayButton) {
      // Opened from another control, the menu is that control's: the chip
      // stays at rest.
      state.displayButton.setAttribute("aria-expanded", String(!anchor));
    }

    expandedModelPicker = select;
    composerPickerResize?.disconnect();
    const composer = state.host.closest('.input-section');
    if (composer) composerPickerResize?.observe(composer);
    state.menuFromRight = null;
    // The chip it comes out of and the box it is placed in change their
    // width under a click in the menu, without a scroll or a resize;
    // unfitted, the menu goes along with its box.
    if (composer && state.menu.offsetParent) {
      composerPickerResize?.observe(anchor || state.displayButton || state.host);
      composerPickerResize?.observe(state.menu.offsetParent);
    }
    fitComposerPicker(state);
    // A shortcut (Reasoning, Reviewers, a notice) lands inside the
    // level it named, ready for the keyboard.
    if (level) focusPickerMenu(state);
  }

  // Link `companion` into `primary`'s chip and menu, or unlink with null.
  // Either picker may not exist yet (the Agent picker is built once its
  // catalog loads); the link waits and applies when both do (pendingLinks,
  // declared above syncCustomModelPicker, which reads it).
  function linkModelPicker(primary, companion, { ownLabel = "Agent", companionLabel = "Reviewers", ariaLabel = "Models" } = {}) {
    if (!primary) return;
    const state = getModelPickerState(primary);
    const current = state?.companion || null;
    if (companion && (!state || !getModelPickerState(companion))) {
      pendingLinks.set(primary, { companion, options: { ownLabel, companionLabel, ariaLabel } });
      return;
    }
    pendingLinks.delete(primary);
    if (!state) return;
    if (current === companion) {
      if (companion) syncCustomModelPicker(primary);
      return;
    }
    if (expandedModelPicker === primary || expandedModelPicker === current || expandedModelPicker === companion) {
      collapseExpandedModelPicker(expandedModelPicker);
    }
    if (current) {
      const old = getModelPickerState(current);
      old.menu = old.ownMenu;
      old.parent = null;
      old.view = "presets";
      state.companion = null;
      state.host.classList.remove("has-linked-picker");
      state.menu.setAttribute("aria-label", state.ownAriaLabel);
      state.view = state.grouped ? "groups" : "models";
    }
    if (companion) {
      const next = getModelPickerState(companion);
      next.ownMenu ||= next.menu;
      next.menu = state.menu;
      next.parent = primary;
      state.companion = companion;
      state.ownLabel = ownLabel;
      state.companionLabel = companionLabel;
      state.linkedAriaLabel = ariaLabel;
      state.ownAriaLabel ||= state.menu.getAttribute("aria-label");
      state.menu.setAttribute("aria-label", ariaLabel);
      state.host.classList.add("has-linked-picker");
      state.view = "overview";
    }
    window.syncCustomModelPickers?.();
  }
  function applyPendingLinks(select) {
    for (const [primary, link] of [...pendingLinks]) {
      if (primary === select || link.companion === select) linkModelPicker(primary, link.companion, link.options);
    }
  }

  function initCustomModelPicker(select, options = {}) {
    if (!select || getModelPickerState(select)) return;

    const host = select.closest(".model-picker-wrapper") || select.closest(".select-wrapper") || select.closest(".agent-mode-chip");
    if (!host) return;

    host.classList.add("custom-model-picker", "is-enhanced");
    if (options.externalTrigger) {
      host.setAttribute("role", "button");
      host.setAttribute("aria-haspopup", "listbox");
      host.setAttribute("aria-expanded", "false");
    }
    host.tabIndex = options.externalTrigger ? 0 : -1;
    select.classList.add("native-model-picker");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");

    const menu = document.createElement("div");
    menu.className = "model-picker-menu";
    menu.setAttribute("role", "listbox");
    menu.id = `${select.id}-menu`;
    menu.setAttribute("aria-label", select.getAttribute("aria-label") || "Models");

    let displayButton = null;
    if (!options.externalTrigger) {
      // app-bootstrap.js may have drawn this chip into the first frame with
      // the words it will show; it becomes the picker's own.
      displayButton = host.querySelector(":scope > .model-picker-display[data-seeded]");
      if (displayButton) delete displayButton.dataset.seeded;
      else {
        displayButton = document.createElement("button");
        displayButton.innerHTML = '<span class="model-picker-display-text"></span>';
        host.appendChild(displayButton);
      }
      displayButton.type = "button";
      displayButton.className = "model-picker-display";
      displayButton.setAttribute("aria-haspopup", "listbox");
      displayButton.setAttribute("aria-expanded", "false");
      displayButton.setAttribute("aria-controls", menu.id);
      displayButton.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (expandedModelPicker === select) collapseExpandedModelPicker(select);
        else openModelPicker(select);
      });
    }

    host.appendChild(menu);
    window.App.popover?.register(menu, { close: () => collapseExpandedModelPicker(select) });
    select._customModelPicker = {
      host,
      menu,
      displayButton,
      menuWidth: options.menuWidth,
      secondarySelect: options.secondarySelect,
      secondaryLabel: options.secondaryLabel,
      grouped: !!options.grouped,
      // Preset-Ebene nur fuer den Consensus-Picker (options.presets) und nur,
      // wenn der Server Presets liefert — sonst unveraendert die Modell-Liste.
      presets: !!options.presets && getConsensusPresets().length > 0,
      view: "presets"
    };

    host.addEventListener("click", event => {
      if (menu.contains(event.target) || event.target === displayButton) return;
      event.preventDefault();
      event.stopPropagation();
      openModelPicker(select);
    });

    host.addEventListener("keydown", event => {
      if (menu.contains(event.target)) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          // Back to the control the menu came out of.
          const anchor = getModelPickerState(select).anchor;
          collapseExpandedModelPicker(select);
          (anchor?.isConnected && !anchor.hidden ? anchor : displayButton || host).focus();
        } else if (navigateModelGroup(select, event)) {
          event.preventDefault();
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          // Beside the rail each column is a list of its own; in the rail
          // the marked side shows at once.
          const column = event.target.closest(".model-picker-rail, .model-picker-panel") || menu;
          const items = Array.from(column.querySelectorAll("button:not(:disabled), a[href]"));
          const index = items.indexOf(event.target);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
          if (column.matches(".model-picker-rail") && next !== index) items[next].click();
        }
        return;
      }
      if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
        event.preventDefault();
        openModelPicker(select);
        focusPickerMenu(getModelPickerState(select));
      } else if (event.key === "Escape") {
        collapseExpandedModelPicker(select);
      }
    });

    host.addEventListener("focusout", event => {
      // activeElement is briefly <body> during pointer focus transfer. Closing
      // here via a microtask would remove the option before pointerup commits.
      if (event.relatedTarget && !host.contains(event.relatedTarget)) collapseExpandedModelPicker(select);
    });
    select.addEventListener("change", () => syncCustomModelPicker(select));
    if (select.id === "agentModelDropdown") followPlans(select);
    // Opening the menu always draws its current level. Only the chip is
    // visible at startup, so leave the options and their handlers until then.
    syncCustomModelPicker(select);
    applyPendingLinks(select);
  }

  window.syncCustomModelPickers = function () {
    document.querySelectorAll(".native-model-picker").forEach(syncCustomModelPicker);
  };

  document.addEventListener("click", function (event) {
    if (!expandedModelPicker) return;
    const state = getModelPickerState(expandedModelPicker);
    const title = expandedModelPicker.closest(".title");
    const isInsideTitle = title && title.contains(event.target);
    const isInsidePicker = state && state.host.contains(event.target);
    if (!isInsideTitle && !isInsidePicker) {
      collapseExpandedModelPicker();
    }
  });

  // --- Exporte fuer das in initApp verbliebene Wiring + andere Module ---
  window.App.selectConsensusPreset = presetId => selectConsensusPreset(byId('consensusModelDropdown'), presetId);
  window.App.previewConsensusPreset = previewConsensusPreset;
  window.App.activeConsensusPresetId = getActiveConsensusPresetId;
  window.App.applyTierDefaultModels = applyTierDefaultModels;
  window.App.setModelSelectionState = setModelSelectionState;
  window.App.setRunModelBlock = setRunModelBlock;
  window.App.openModelPicker = openModelPicker;
  window.App.nativeModelMenu = nativeModelMenu;
  window.App.collapseExpandedModelPicker = collapseExpandedModelPicker;
  window.App.initCustomModelPicker = initCustomModelPicker;
  window.App.linkModelPicker = linkModelPicker;
  window.App.markConsensusPresetCustom = markConsensusPresetCustom;
})(window, document);
