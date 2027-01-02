// =====================================================================
// user-settings.js
// Account settings: the choices that follow an account to every device --
// run mode, Agent model and preferences, the Compare and Consensus
// models, the system prompt and the display options.
//
// The server keeps them per account (GET/PATCH /api/my/settings,
// app/services/user_settings.py). This browser keeps a copy under the
// localStorage keys listed below, so the first paint already matches and a
// guest keeps a choice as well. Modules read and write these settings ONLY
// through App.userSettings; the storage keys are this module's business.
// Theme, sidebar, drafts, the own OpenRouter key and seen hints stay in the
// browser on purpose and are not handled here.
//
// Sync rules (docs/codebase-map.md, "Kontoeinstellungen"):
//   * Once an account has saved settings, the server's values apply. A
//     change made on this page before the server answered is sent instead;
//     one kept from an earlier page ("pending", stored per account across
//     reloads) only if the account has not changed that setting since.
//   * An account that never saved settings receives this browser's values
//     once, unless they belong to another account. The first sync of a
//     browser also fills the settings the account does not have yet.
//   * Signing out removes the account's values from this browser.
//
// Loaded first in the render-blocking head bundle: run-mode.js reads it
// before the first paint. Legacy storage formats are migrated on read, here
// and nowhere else. No DOM access.
// Exports: window.App.userSettings
// Event:   "consensio:settings-change" on window,
//          detail {names, source, previous}; source is "local" (this page
//          changed it), "agent" (this page applied the Agent's settings
//          card: saved like "local", but every owner module shows it),
//          "first_run" (the dialog before the first question, the same
//          way), "server", "tab" (another tab) or "signout".
// =====================================================================

(function () {
  "use strict";

  const EVENT = "consensio:settings-change";
  const APPLIED_ELSEWHERE = new Set(["agent", "first_run"]);
  const ENDPOINT = "/api/my/settings";
  const SYNC_KEY = "consensio.settingsSync.v1";
  // Set once this browser synced with any account (see load()).
  const SEEDED_KEY = "consensio.settingsSeeded";
  const FLUSH_DELAY_MS = 400;
  const REQUEST_TIMEOUT_MS = 15000;
  const RETRY_DELAYS_MS = [2000, 10000, 60000, 300000];

  // The same rules as app/services/user_settings.py (a test compares them):
  // a value the browser accepts is one the server stores.
  const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,159}$/;
  const FAMILY_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/;
  const PRESET_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const REASONING_EFFORT = /^(default|none|minimal|low|medium|high|xhigh|max)$/;
  const MAX_COMPARE_FAMILIES = 16;
  const MAX_SYSTEM_PROMPT_CHARS = 12000;
  const MAX_SYSTEM_PROMPT_BYTES = 32000;
  const MAX_REVIEWER_INSTRUCTIONS_CHARS = 1000;

  // ---- Storage --------------------------------------------------------------
  // localStorage, with an in-page overlay for values it refused (private
  // mode, blocked storage, a full quota): the choice then holds for this page.
  const overlay = new Map();

  function readKey(key) {
    if (overlay.has(key)) return overlay.get(key);
    try { return window.localStorage.getItem(key); } catch (_) { return null; }
  }

  function writeKey(key, value) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      overlay.delete(key);
    } catch (_) {
      overlay.set(key, value);
    }
  }

  function storedKeys() {
    const keys = new Set();
    try {
      for (let index = 0; index < window.localStorage.length; index++) {
        const key = window.localStorage.key(index);
        if (typeof key === "string") keys.add(key);
      }
    } catch (_) { /* only the overlay */ }
    overlay.forEach((value, key) => { if (value === null) keys.delete(key); else keys.add(key); });
    return Array.from(keys);
  }

  function parseJson(raw) {
    if (raw === null) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  // Order-independent comparison of stored values.
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (!isPlainObject(value)) return value === undefined ? null : value;
    const sorted = {};
    Object.keys(value).sort().forEach(key => { sorted[key] = canonical(value[key]); });
    return sorted;
  }

  function same(left, right) {
    return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
  }

  // ---- Settings -------------------------------------------------------------
  // Each setting: read() -> value or undefined (not chosen), write(value or
  // null), normalize(input) -> value, null (back to the default) or
  // undefined (not a valid value), owns(key) -> whether a storage key is its.

  function keyed(keys, setting) {
    return Object.assign({ owns: key => keys.includes(key) }, setting);
  }

  function booleanSetting(key) {
    return keyed([key], {
      read() {
        const stored = readKey(key);
        return stored === "true" ? true : (stored === "false" ? false : undefined);
      },
      write(value) { writeKey(key, value === null ? null : String(value)); },
      normalize: value => (typeof value === "boolean" ? value : undefined),
    });
  }

  function patternSetting(key, pattern) {
    return keyed([key], {
      read() {
        const stored = readKey(key);
        return stored !== null && pattern.test(stored) ? stored : undefined;
      },
      write(value) { writeKey(key, value); },
      normalize: value => (typeof value === "string" && pattern.test(value) ? value : undefined),
    });
  }

  // run_mode ---------------------------------------------------------------
  const RUN_MODE_KEY = "runMode";
  // "consensus" is a retired mode: a stored one reads as unchosen
  // (the default, Agent), here and on the server (user_settings.py).
  const RUN_MODES = ["compare", "agent"];

  const runMode = keyed([RUN_MODE_KEY], {
    read() {
      const stored = readKey(RUN_MODE_KEY);
      return RUN_MODES.includes(stored) ? stored : undefined;
    },
    write(value) { writeKey(RUN_MODE_KEY, value); },
    normalize: value => (RUN_MODES.includes(value) ? value : undefined),
  });

  // agent_model ------------------------------------------------------------
  const AGENT_MODEL_KEY = "consensio.agentModel.v1";
  // The pick as an older version kept it, per account: agent_settings_<uid>.
  const AGENT_MODEL_LEGACY_PREFIX = "agent_settings_";

  // The model is the pick; a level the app no longer knows falls back to
  // the model's own default instead of dropping the pick.
  function agentModelValue(value) {
    if (!isPlainObject(value) || typeof value.model_id !== "string" || !MODEL_ID.test(value.model_id)) return undefined;
    const effort = typeof value.reasoning_effort === "string" && REASONING_EFFORT.test(value.reasoning_effort)
      ? value.reasoning_effort : "default";
    return { model_id: value.model_id, reasoning_effort: effort };
  }

  const agentModel = keyed([AGENT_MODEL_KEY], {
    read: () => agentModelValue(parseJson(readKey(AGENT_MODEL_KEY))),
    write(value) { writeKey(AGENT_MODEL_KEY, value === null ? null : JSON.stringify(value)); },
    normalize: agentModelValue,
  });

  // compare_models ---------------------------------------------------------
  // Per family label (OpenAI, Gemini, ...): included or not, and the model.
  const FAMILY_CHECK_PREFIX = "pref_check_";
  const FAMILY_SELECT_PREFIX = "pref_select_";
  const CONSENSUS_MODEL_KEY = "pref_select_consensus";
  const CONSENSUS_PRESET_KEY = "pref_consensus_preset";

  function familyKey(key) {
    if (typeof key !== "string" || key === CONSENSUS_MODEL_KEY) return null;
    if (key.startsWith(FAMILY_CHECK_PREFIX)) return { field: "enabled", label: key.slice(FAMILY_CHECK_PREFIX.length) };
    if (key.startsWith(FAMILY_SELECT_PREFIX)) return { field: "model", label: key.slice(FAMILY_SELECT_PREFIX.length) };
    return null;
  }

  function compareFamilies(value) {
    if (!isPlainObject(value)) return undefined;
    const labels = Object.keys(value);
    if (labels.length > MAX_COMPARE_FAMILIES) return undefined;
    // No prototype: a label such as "constructor" stays an ordinary entry.
    const families = Object.create(null);
    for (const label of labels) {
      const family = value[label];
      if (!FAMILY_LABEL.test(label) || !isPlainObject(family)) return undefined;
      if (Object.keys(family).some(field => field !== "enabled" && field !== "model")) return undefined;
      const clean = {};
      if (family.enabled !== undefined && family.enabled !== null) {
        if (typeof family.enabled !== "boolean") return undefined;
        clean.enabled = family.enabled;
      }
      if (family.model !== undefined && family.model !== null) {
        if (typeof family.model !== "string" || !MODEL_ID.test(family.model)) return undefined;
        clean.model = family.model;
      }
      if (Object.keys(clean).length) families[label] = clean;
    }
    return Object.keys(families).length ? families : null;
  }

  const compareModels = {
    owns: key => familyKey(key) !== null,
    read() {
      const families = Object.create(null);
      storedKeys().forEach(key => {
        const parsed = familyKey(key);
        if (!parsed || !FAMILY_LABEL.test(parsed.label)) return;
        const stored = readKey(key);
        let value;
        if (parsed.field === "enabled" && (stored === "true" || stored === "false")) value = stored === "true";
        else if (parsed.field === "model" && stored !== null && MODEL_ID.test(stored)) value = stored;
        else return;
        families[parsed.label] = Object.assign(families[parsed.label] || {}, { [parsed.field]: value });
      });
      return Object.keys(families).length ? families : undefined;
    },
    write(value) {
      const wanted = new Map();
      Object.entries(value || {}).forEach(([label, family]) => {
        if (typeof family.enabled === "boolean") wanted.set(FAMILY_CHECK_PREFIX + label, String(family.enabled));
        if (family.model) wanted.set(FAMILY_SELECT_PREFIX + label, family.model);
      });
      storedKeys().forEach(key => { if (familyKey(key) && !wanted.has(key)) writeKey(key, null); });
      wanted.forEach((stored, key) => { if (readKey(key) !== stored) writeKey(key, stored); });
    },
    normalize: compareFamilies,
  };

  // system_prompt ----------------------------------------------------------
  const SYSTEM_PROMPT_KEY = "systemPrompt";
  // Built-in defaults the app once wrote itself. They are not a choice: the
  // server's configured prompt applies instead (removed once, resetOnce()).
  const SYSTEM_PROMPT_LEGACY_DEFAULTS = [
    "Please answer thoroughly and precisely, explaining your reasoning and covering the relevant details. Do not oversimplify. Do not ask any follow-up or clarifying questions; answer directly with the information available.",
    "Please respond briefly and precisely, focusing only on the essentials.",
    "Please respond briefly and precisely, focusing only on the essentials. No follow-up questions.",
    "Please answer thoroughly and precisely, explaining your reasoning and covering the relevant details. Do not oversimplify.",
  ];

  // UTF-8 bytes as the server counts them; -1 for a lone surrogate, which
  // the server cannot store as text.
  function utf8Length(text) {
    let bytes = 0;
    for (const char of text) {
      const code = char.codePointAt(0);
      if (code >= 0xD800 && code <= 0xDFFF) return -1;
      bytes += code < 0x80 ? 1 : (code < 0x800 ? 2 : (code < 0x10000 ? 3 : 4));
    }
    return bytes;
  }

  function systemPromptValue(value) {
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    if (!text) return null;
    const bytes = utf8Length(text);
    if (text.length > MAX_SYSTEM_PROMPT_CHARS || bytes < 0 || bytes > MAX_SYSTEM_PROMPT_BYTES) return undefined;
    return text;
  }

  const systemPrompt = keyed([SYSTEM_PROMPT_KEY], {
    read() {
      const text = systemPromptValue(readKey(SYSTEM_PROMPT_KEY));
      return typeof text === "string" ? text : undefined;
    },
    write(value) { writeKey(SYSTEM_PROMPT_KEY, value); },
    normalize: systemPromptValue,
  });

  // reviewer_instructions --------------------------------------------------
  const REVIEWER_INSTRUCTIONS_KEY = "consensio.reviewerInstructions.v1";

  function reviewerInstructionsValue(value) {
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    if (!text) return null;
    if (text.length > MAX_REVIEWER_INSTRUCTIONS_CHARS || utf8Length(text) < 0) return undefined;
    return text;
  }

  const reviewerInstructions = keyed([REVIEWER_INSTRUCTIONS_KEY], {
    read() {
      const text = reviewerInstructionsValue(readKey(REVIEWER_INSTRUCTIONS_KEY));
      return typeof text === "string" ? text : undefined;
    },
    write(value) { writeKey(REVIEWER_INSTRUCTIONS_KEY, value); },
    normalize: reviewerInstructionsValue,
  });

  // agreement_display ------------------------------------------------------
  const AGREEMENT_DISPLAY_KEY = "consensio.agreementDisplay.v1";
  // Its predecessor, a switch: "false" is the "summary" level.
  const AGREEMENT_SCORE_LEGACY_KEY = "consensio.showAgreementScore.v1";
  const AGREEMENT_DISPLAY_MODES = ["full", "summary", "off"];

  const agreementDisplay = keyed([AGREEMENT_DISPLAY_KEY, AGREEMENT_SCORE_LEGACY_KEY], {
    read() {
      const stored = readKey(AGREEMENT_DISPLAY_KEY);
      const legacy = readKey(AGREEMENT_SCORE_LEGACY_KEY);
      if (legacy !== null) {
        writeKey(AGREEMENT_SCORE_LEGACY_KEY, null);
        if (!AGREEMENT_DISPLAY_MODES.includes(stored) && legacy === "false") {
          writeKey(AGREEMENT_DISPLAY_KEY, "summary");
          return "summary";
        }
      }
      return AGREEMENT_DISPLAY_MODES.includes(stored) ? stored : undefined;
    },
    write(value) { writeKey(AGREEMENT_DISPLAY_KEY, value); },
    normalize: value => (AGREEMENT_DISPLAY_MODES.includes(value) ? value : undefined),
  });

  // consensus_highlights ---------------------------------------------------
  // One choice in the UI, two keys in storage: hidden, or which checks.
  const MARKERS_VISIBLE_KEY = "consensio.showConsensusMarkers.v1";
  const HIGHLIGHT_MODE_KEY = "consensio.consensusHighlightMode.v1";
  const HIGHLIGHT_FILTERS = ["all", "contradictions", "concerns", "critical"];

  const consensusHighlights = keyed([MARKERS_VISIBLE_KEY, HIGHLIGHT_MODE_KEY], {
    read() {
      if (readKey(MARKERS_VISIBLE_KEY) === "false") return "none";
      const mode = readKey(HIGHLIGHT_MODE_KEY);
      return HIGHLIGHT_FILTERS.includes(mode) ? mode : undefined;
    },
    write(value) {
      writeKey(MARKERS_VISIBLE_KEY, value === null ? null : String(value !== "none"));
      writeKey(HIGHLIGHT_MODE_KEY, value === null || value === "none" ? null : value);
    },
    normalize: value => (value === "none" || HIGHLIGHT_FILTERS.includes(value) ? value : undefined),
  });

  // plan_offer, plan_wish ---------------------------------------------------
  // What plan-offer.js remembers of the way to an own plan: on how many days
  // the offer stood, and the day the set-up was wanted on a phone.
  const PLAN_OFFER_DAYS = 3;

  function calendarDay(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(value + "T00:00:00Z");
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
  }

  function planOfferValue(value) {
    if (!isPlainObject(value) || !Number.isInteger(value.days) || value.days < 1 || value.days > PLAN_OFFER_DAYS
      || !calendarDay(value.last)) return undefined;
    return { days: value.days, last: value.last };
  }

  function planWishValue(value) {
    if (!isPlainObject(value) || !calendarDay(value.day)) return undefined;
    const { scope } = value;
    if (scope !== undefined && !["chatgpt", "claude", "gemini", "both"].includes(scope)) return undefined;
    return { day: value.day, opened: value.opened === true, ...(scope ? { scope } : {}) };
  }

  function jsonSetting(key, normalize) {
    return keyed([key], {
      read: () => normalize(parseJson(readKey(key))),
      write(value) { writeKey(key, value === null ? null : JSON.stringify(value)); },
      normalize,
    });
  }

  const DEFINITIONS = Object.freeze({
    run_mode: runMode,
    agent_model: agentModel,
    cloud_model: patternSetting("consensio.cloudModel.v1", MODEL_ID),
    compare_models: compareModels,
    consensus_model: patternSetting(CONSENSUS_MODEL_KEY, MODEL_ID),
    consensus_preset: patternSetting(CONSENSUS_PRESET_KEY, PRESET_ID),
    system_prompt: systemPrompt,
    agreement_display: agreementDisplay,
    consensus_highlights: consensusHighlights,
    claim_counts: booleanSetting("consensio.showClaimCounts.v1"),
    // Off unless true: consensus-insights.js sets body.marks-underlined.
    mark_lines: booleanSetting("consensio.markLines.v1"),
    // On unless false: letter-clouds.js reads it.
    letter_animations: booleanSetting("consensio.letterAnimations.v1"),
    // On unless false: stream-reveal.js reads it.
    stream_animation: booleanSetting("consensio.streamAnimation.v1"),
    // Off unless true: app-bootstrap.js sets html.raw-display (raw-display.css).
    raw_display: booleanSetting("consensio.rawDisplay.v1"),
    // Off unless true: agent-activity.js shows the Agent's live lines in
    // full (every thought, command and output) instead of its calm line.
    detailed_progress: booleanSetting("consensio.detailedProgress.v1"),
    suggest_next: booleanSetting("consensio.suggestNext.v1"),
    // On unless false: whether Watches and tasks may send mail at all. The
    // server asks for it before each one, watch-dashboard.js has the switch.
    watch_emails: booleanSetting("consensio.watchEmails.v1"),
    // Who checks the Agent's work: "always" (the default), "workspace" or
    // "off". agent-chat.js sends it with every message, agent-mode.js says
    // it beside the composer's reviewers.
    reviewers: patternSetting("consensio.reviewers.v1", /^(always|workspace|off)$/),
    // On unless false: the reviewers' solid findings reach the Agent, which
    // corrects its answer or says why it stands. agent-chat.js sends it with
    // each message where it is on, like reviewers.
    findings_to_agent: booleanSetting("consensio.findingsToAgent.v1"),
    auto_apply_corrections: booleanSetting("consensio.autoApplyCorrections.v1"),
    // The user's own words to the reviewers, none unless written (Settings >
    // Agent, reviewer-instructions.js). agent-chat.js sends them with each
    // message whose work is reviewed.
    reviewer_instructions: reviewerInstructions,

    // To checks by consens of every answer, the terms of a single one, and the tasks it may check (plan-review.js).
    plan_check_confirmed: booleanSetting("consensio.planCheckConfirmed.v1"),
    plan_check_read: booleanSetting("consensio.planCheckRead.v1"),
    plan_check_tasks: patternSetting("consensio.planCheckTasks.v1", /^[\da-f]{32}(,[\da-f]{32}){0,99}$/),
    plan_offer: jsonSetting("consensio.planOffer.v1", planOfferValue),
    plan_wish: jsonSetting("consensio.planWish.v1", planWishValue),
    // Set once the start screen's line about own plans was put away (plan-hint.js).
    plan_hint_hidden: booleanSetting("consensio.planHintHidden.v1"),
    // OpenAI's one message after the first sign-in (connect-setup.js).
    plan_welcomed: booleanSetting("consensio.planWelcomed.v1"),
    // Who checks the answers of the user's own plans (plan-checker.js),
    // nobody until chosen; what was agreed to; and with which models.
    plan_checker: patternSetting("consensio.planChecker.v2", /^(other|same|consens|off)$/),
    plan_checker_known: patternSetting("consensio.planCheckerKnown.v1", /^(other|same|consens)(,(other|same|consens)){0,2}$/),
    plan_checker_depth: patternSetting("consensio.planCheckerDepth.v1", /^(answer|work|along)$/),
    plan_checker_claude: patternSetting("consensio.planCheckerClaude.v1", /^[\w.:-]{1,80}$/),
    plan_checker_chatgpt: patternSetting("consensio.planCheckerChatgpt.v1", /^[\w.:-]{1,80}$/),
    plan_checker_gemini: patternSetting("consensio.planCheckerGemini.v1", /^[\w.:-]{1,80}$/),
  });
  const NAMES = Object.freeze(Object.keys(DEFINITIONS));

  function definition(name) {
    const found = Object.prototype.hasOwnProperty.call(DEFINITIONS, name) ? DEFINITIONS[name] : null;
    if (!found) throw new Error("Unknown account setting: " + name);
    return found;
  }

  // ---- Sync state ----------------------------------------------------------
  // {uid, getToken, loaded, foreign, ready, loading, inflight, staleAnswer}
  let session = null;
  const touched = new Set(); // changed on this page before its account answered
  let flushTimer = null;
  let retryTimer = null;
  let retryAttempt = 0;

  // ---- One-time reset (2026-10-12) ------------------------------------------
  // With the move to account settings every browser starts once from the
  // defaults for the mode (Agent) and the models (the app's default preset,
  // Daily): stored Compare choices and lineups from earlier versions held
  // retired model IDs and would otherwise be uploaded to the account. Choices
  // made after the reset stay. The keys listed here are the run mode, its
  // earlier forms and marks, and the Compare/Consensus model choice.
  const RESET_KEY = "consensio.settingsReset";
  const RESET_MARK = "2026-10-12";
  const RESET_KEYS = [RUN_MODE_KEY, "agentMode", "autoConsensus", CONSENSUS_MODEL_KEY, CONSENSUS_PRESET_KEY];
  // A tab of the previous version still open would otherwise read a stored
  // "consensus" without this mark as unchosen and turn it into Agent.
  const PREVIOUS_RUN_MODE_MARK = ["runModeDefault", "agent-2026-10-02"];

  function resetOnce() {
    if (readKey(RESET_KEY) === RESET_MARK) return;
    storedKeys().forEach(key => {
      if (RESET_KEYS.includes(key) || familyKey(key)) writeKey(key, null);
    });
    const prompt = systemPromptValue(readKey(SYSTEM_PROMPT_KEY));
    if (prompt === undefined || prompt === null || SYSTEM_PROMPT_LEGACY_DEFAULTS.includes(prompt)) {
      writeKey(SYSTEM_PROMPT_KEY, null);
    }
    writeKey(PREVIOUS_RUN_MODE_MARK[0], PREVIOUS_RUN_MODE_MARK[1]);
    writeKey(RESET_KEY, RESET_MARK);
  }

  // ---- Retired settings ----------------------------------------------------
  // A setting that no longer exists leaves nothing behind in this browser:
  // agent_preferences (the Agent's way of working and its comparison
  // options) is gone: the Agent has one mode for every account. The
  // account's copy is the server's to drop (user_settings.py);
  // a value it still sends is not a setting here and is ignored.
  const RETIRED_KEYS = ["consensio.agentPreferences.v2", "consensio.agentPreferences.v1"];

  function dropRetired() {
    storedKeys().forEach(key => { if (RETIRED_KEYS.includes(key)) writeKey(key, null); });
  }

  // Nothing here may stop the head bundle: every later module needs
  // App.userSettings. A setting that cannot be read starts as unknown.
  function readSafely(name) {
    try { return DEFINITIONS[name].read(); } catch (error) {
      console.error(`Could not read the setting "${name}":`, error);
      return undefined;
    }
  }
  try { resetOnce(); } catch (error) { console.error("Settings reset failed:", error); }
  try { dropRetired(); } catch (error) { console.error("Retired settings could not be removed:", error); }

  // ---- What this page last saw, and change events --------------------------
  // Reading every setting once here also runs the legacy migrations before
  // any module asks.
  const known = new Map(NAMES.map(name => [name, canonical(readSafely(name))]));

  function refresh(names, source) {
    const changed = [];
    const previous = {};
    names.forEach(name => {
      const value = canonical(readSafely(name));
      if (same(value, known.get(name))) return;
      previous[name] = known.get(name) === null ? undefined : known.get(name);
      known.set(name, value);
      changed.push(name);
    });
    if (changed.length) {
      window.dispatchEvent(new CustomEvent(EVENT, { detail: { names: changed, source, previous } }));
    }
    return changed;
  }

  // Account sync reads the definitions directly. Opening a chat must never
  // publish its lineup as a new default or rewrite another chat's choice.
  const reviewerKeys = ["reviewers", "compare_models", "consensus_preset", "consensus_model",
    "plan_checker", "plan_checker_depth", "plan_checker_claude", "plan_checker_chatgpt", "plan_checker_gemini"];
  const reviewKey = uid => "consensio.chatReviewers.v1:" + uid;
  const choices = new Map();
  let current = null, owner = "";
  const capture = () => Object.fromEntries(reviewerKeys.map(name => [name, get(name) ?? null]));
  function historyOf(uid) {
    const rows = parseJson(readKey(reviewKey(uid)));
    return Array.isArray(rows) ? rows.filter(row => Array.isArray(row) && typeof row[0] === "string" && isPlainObject(row[1])) : [];
  }
  function keep(choice) {
    if (!choice.id || choice.temporary) return;
    const rows = historyOf(owner).filter(([id]) => id !== choice.id);
    writeKey(reviewKey(owner), JSON.stringify([[choice.id, choice.values], ...rows.slice(0, 99)]));
  }
  function forChat(id, fallback = false) {
    if (!id || !owner) return;
    if (choices.has(id)) return choices.get(id).values;
    const saved = historyOf(owner).find(row => row[0] === id)?.[1];
    if (!saved && fallback) return Object.fromEntries(reviewerKeys.map(name => [name, readSafely(name) ?? null]));
    if (saved) return Object.fromEntries(reviewerKeys.map(name =>
      [name, saved[name] == null ? null : DEFINITIONS[name].normalize(saved[name]) ?? null]));
  }
  // A run exists before its chat id does. Its first send can finish creating
  // the chat while an entirely different one is on screen.
  function remember(id, values, temporary) {
    if (!owner || !id || choices.has(id)) return;
    const saved = !temporary && forChat(id);
    const choice = { id, values: saved || values || capture(), temporary };
    choices.set(id, choice);
    if (!saved) keep(choice);
  }
  function showReviewers(uid, run, basis) {
    if (uid && uid !== owner) {
      choices.clear();
      current = null;
      owner = uid;
    }
    if (uid && run?.auth?.uid && run.auth.uid !== uid) return;
    const id = run?.metadata?.chatId || run?.basis?.chatId || (!run && basis?.chatId);
    const seed = run?.metadata?.chatReviewers;
    if (uid && (id ? current?.id === id : seed && current?.values === seed)) return;
    if (!current && (!uid || (!id && !seed))) return;
    const previous = capture();
    current = null;
    if (uid && id) {
      remember(id, seed, run?.config?.temporary || basis?.temporary);
      current = choices.get(id);
    } else if (uid && seed) current = { values: seed };
    const names = reviewerKeys.filter(name => !same(previous[name], get(name)));
    if (names.length) window.dispatchEvent(new CustomEvent(EVENT, { detail: { names, previous, source: "chat" } }));
  }

  function clearReviewers() {
    const uid = session?.uid || owner || syncRecord().owner;
    if (uid) writeKey(reviewKey(uid), null);
    current = null;
    choices.clear();
    owner = "";
  }

  // Consent belongs to one account. Until the next one's settings are here, this browser still holds the last one's.
  function foreignConsent(name) {
    const { owner } = syncRecord(), uid = window.auth?.currentUser?.uid || session?.uid;
    return /^plan_check_/.test(name) && !touched.has(name) && owner && uid && owner !== uid;
  }

  function get(name) {
    if (foreignConsent(name)) return undefined;
    if (current && reviewerKeys.includes(name)) {
      const value = current.values[name];
      // The model picker edits a copy before calling set.
      return value == null ? undefined : name === "compare_models" ? canonical(value) : value;
    }
    return definition(name).read();
  }

  // Whether set() would take this value (null or undefined: the default).
  function accepts(name, value) {
    return value === null || value === undefined || definition(name).normalize(value) !== undefined;
  }

  // A change the user made on this page. null or undefined: back to the
  // default. options.derived marks a correction the app makes itself (a
  // model that left the list): before the account answered it stays on this
  // page, so it can never win over the account's own value. options.source
  // "agent" (the Agent's settings card, agent-settings.js) or "first_run"
  // (the dialog before the first question, first-run.js): another module
  // applied it, and the modules that own the setting apply it as they do a
  // change from the account.
  function set(name, value, options = {}) {
    const setting = definition(name);
    const next = value === null || value === undefined ? null : setting.normalize(value);
    if (next === undefined) {
      console.warn(`Ignored an invalid value for the setting "${name}".`);
      return false;
    }
    const changedHere = current && reviewerKeys.includes(name) && !same(current.values[name], next);
    if (changedHere) {
      current.values[name] = next;
      keep(current);
    }
    if (same(setting.read(), next) && !foreignConsent(name)) {
      if (!changedHere) return false;
      window.dispatchEvent(new CustomEvent(EVENT, { detail: { names: [name], source: "local" } }));
      return true;
    }
    setting.write(next);
    if (session?.loaded) {
      addPending(session.uid, [name]);
    } else if (options.derived !== true) {
      touched.add(name);
      // Kept for the account this browser belongs to, also when this page
      // never reaches it (offline, an expired session).
      const owner = session ? session.uid : syncRecord().owner;
      if (owner) addPending(owner, [name]);
    }
    refresh([name], APPLIED_ELSEWHERE.has(options.source) ? options.source : "local");
    scheduleFlush();
    return true;
  }

  function onChange(names, handler) {
    const wanted = Array.isArray(names) ? names : [names];
    wanted.forEach(definition);
    const listener = event => {
      if (event.detail.names.some(name => wanted.includes(name))) handler(event.detail);
    };
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }

  // A page restored from the back/forward cache missed the storage events.
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(NAMES, "tab"); });

  // Another tab wrote one of the keys: storage is shared, the event is not.
  window.addEventListener("storage", event => {
    let shared = false;
    try { shared = event.storageArea === window.localStorage; } catch (_) { /* storage blocked */ }
    if (!shared || event.key === SYNC_KEY) return;
    const names = event.key === null ? NAMES : NAMES.filter(name => DEFINITIONS[name].owns(event.key));
    if (names.length) refresh(names, "tab");
  });

  // ---- Sync with the account -------------------------------------------------
  // The record: whose values this browser holds (owner), the changes not yet
  // confirmed by that account (pending) and the newest account revision this
  // browser knows (base). `foreign`: until that account answered, only the
  // pending ones are its own.
  function syncRecord() {
    const raw = parseJson(readKey(SYNC_KEY));
    const record = isPlainObject(raw) ? raw : {};
    return {
      owner: typeof record.owner === "string" && record.owner ? record.owner : null,
      pending: Array.isArray(record.pending) ? record.pending.filter(name => NAMES.includes(name)) : [],
      base: Number.isInteger(record.base) && record.base > 0 ? record.base : 0,
      foreign: record.foreign === true,
    };
  }

  function saveSyncRecord(owner, pending, base, foreign) {
    writeKey(SYNC_KEY, JSON.stringify({ owner, pending: Array.from(new Set(pending)), base, ...(foreign ? { foreign } : {}) }));
  }

  function addPending(owner, names) {
    const record = syncRecord();
    if (record.owner === owner) saveSyncRecord(owner, record.pending.concat(names), record.base, record.foreign);
    else {
      // What the last account agreed to must not pass for this one's, on a later page either.
      NAMES.filter(foreignConsent).forEach(name => DEFINITIONS[name].write(null));
      saveSyncRecord(owner, names, 0, record.owner !== null);
    }
  }

  function isCurrent(candidate) {
    return session !== null && session === candidate;
  }

  function transient(message) {
    return Object.assign(new Error(message), { permanent: false });
  }

  async function request(candidate, method, body, keepalive) {
    const token = await candidate.getToken();
    if (!isCurrent(candidate)) throw Object.assign(new Error("The account changed."), { stale: true });
    const headers = { "Authorization": "Bearer " + token };
    if (body) headers["Content-Type"] = "application/json";
    // A request that hangs must not hold back every later one. A keepalive
    // request outlives the page and is left alone.
    const controller = !keepalive && typeof AbortController === "function" ? new AbortController() : null;
    // A request from earlyRequests does not use this signal. Bound the wait
    // independently, including the body after the headers arrived.
    let timer;
    const timeout = keepalive ? null : new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(transient("Settings request timed out."));
      }, REQUEST_TIMEOUT_MS);
    });
    const bounded = promise => timeout ? Promise.race([promise, timeout]) : promise;
    try {
      const ask = () => fetch(ENDPOINT, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        keepalive: keepalive === true,
        signal: controller ? controller.signal : undefined,
      });
      const early = method === "GET" ? window.App.earlyRequests?.take(ENDPOINT, candidate.uid, ask) : null;
      const response = await bounded(early ?? ask());
      if (!response.ok) {
        // A token that expired, a rate limit and a server fault pass; anything
        // else (a malformed request, an account being deleted) will not on retry.
        const status = response.status;
        throw Object.assign(new Error(`Settings request failed (${status})`), {
          permanent: status !== 401 && status !== 408 && status !== 429 && status < 500,
        });
      }
      // A saved change counts as saved even when its answer cannot be read.
      return await bounded(response.json()).catch(() => null);
    } finally {
      clearTimeout(timer);
    }
  }

  // The account's state as GET and PATCH report it, or null.
  function serverState(data) {
    if (!isPlainObject(data) || !isPlainObject(data.settings) || !Number.isInteger(data.revision) || data.revision < 0) {
      return null;
    }
    return {
      settings: data.settings,
      revision: data.revision,
      fieldRevisions: isPlainObject(data.field_revisions) ? data.field_revisions : {},
      rejected: Array.isArray(data.rejected) ? data.rejected.filter(name => NAMES.includes(name)) : [],
    };
  }

  function scheduleRetry(candidate, action) {
    clearTimeout(retryTimer);
    const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (isCurrent(candidate)) action(candidate);
    }, delay);
  }

  function apply(name, value) {
    const setting = DEFINITIONS[name];
    const next = value === null || value === undefined ? null : setting.normalize(value);
    if (!same(setting.read(), next === undefined ? null : next)) setting.write(next === undefined ? null : next);
  }

  // One load at a time per account (the online event, retries).
  function load(candidate) {
    if (!candidate.loading) {
      candidate.loading = fetchAccount(candidate).finally(() => { candidate.loading = null; });
    }
    return candidate.loading;
  }

  async function fetchAccount(candidate) {
    let state;
    try {
      state = serverState(await request(candidate, "GET"));
      if (!state) throw transient("The account’s settings could not be read.");
    } catch (error) {
      if (isCurrent(candidate) && !error.stale && !error.permanent) scheduleRetry(candidate, load);
      return false;
    }
    if (!isCurrent(candidate)) return false;
    const record = syncRecord();
    const own = record.owner === candidate.uid;
    // Older than what another tab already confirmed: ask once more. A second
    // older answer is taken as it is (the account may have been reset).
    if (own && state.revision < record.base && !candidate.staleAnswer) {
      candidate.staleAnswer = true;
      return fetchAccount(candidate);
    }
    retryAttempt = 0;
    adopt(candidate, state, record, own);
    candidate.loaded = true;
    refresh(NAMES, "server");
    window.dispatchEvent(new Event("consensio:settings-loaded"));
    send({});
    return true;
  }

  // Merge the account's state into this browser (see the rules above).
  function adopt(candidate, state, record, own) {
    const local = name => DEFINITIONS[name].read();
    const keep = new Set(touched);
    if (own) {
      record.pending.forEach(name => {
        const changed = Number(state.fieldRevisions[name]) || 0;
        if (changed <= record.base) keep.add(name);
      });
    }
    // The first sync of a browser that never synced with any account.
    const firstSync = !own && readKey(SEEDED_KEY) !== "1";
    const newAccount = state.revision === 0;
    NAMES.forEach(name => {
      if (keep.has(name)) return;
      const remote = state.settings[name];
      if (!candidate.foreign && local(name) !== undefined
        && (newAccount || (firstSync && (remote === undefined || remote === null)))) {
        keep.add(name);
        return;
      }
      apply(name, remote);
    });
    // This account's own Agent pick from before the sync existed.
    const legacyKey = AGENT_MODEL_LEGACY_PREFIX + candidate.uid;
    const legacy = agentModelValue(parseJson(readKey(legacyKey)));
    if (legacy && local("agent_model") === undefined) {
      agentModel.write(legacy);
      keep.add("agent_model");
    }
    writeKey(legacyKey, null);
    saveSyncRecord(candidate.uid, Array.from(keep), state.revision);
    writeKey(SEEDED_KEY, "1");
    touched.clear();
  }

  function scheduleFlush() {
    if (!session?.loaded) return;
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { flushTimer = null; send({}); }, FLUSH_DELAY_MS);
  }

  // Send pending changes now. keepalive lets the request outlive the page;
  // timeoutMs stops the wait (not the request) for a caller that cannot wait
  // longer, such as the logout.
  function flush(options = {}) {
    const sending = send(options);
    if (!options.timeoutMs) return sending;
    return Promise.race([sending, new Promise(resolve => setTimeout(() => resolve(false), options.timeoutMs))]);
  }

  function send(options) {
    clearTimeout(flushTimer);
    flushTimer = null;
    const candidate = session;
    if (!candidate?.loaded) return Promise.resolve(false);
    // One request at a time; what changed meanwhile goes in the next one.
    if (candidate.inflight) return candidate.inflight.then(() => send(options));
    const record = syncRecord();
    if (record.owner !== candidate.uid || !record.pending.length) return Promise.resolve(true);
    const sent = {};
    record.pending.forEach(name => {
      const value = DEFINITIONS[name].read();
      sent[name] = value === undefined ? null : value;
    });
    candidate.inflight = request(candidate, "PATCH", { settings: sent }, options.keepalive)
      .then(data => {
        if (!isCurrent(candidate)) return false;
        retryAttempt = 0;
        const state = serverState(data);
        if (state && state.rejected.length) {
          console.warn("Settings the account did not take:", state.rejected.join(", "));
        }
        settle(candidate, sent, state);
        return true;
      }, error => {
        if (!isCurrent(candidate) || error.stale) return false;
        if (error.permanent) {
          console.warn("Settings were not saved to the account:", error.message);
          settle(candidate, sent, null);
        } else {
          scheduleRetry(candidate, () => send({}));
        }
        return false;
      })
      .finally(() => {
        candidate.inflight = null;
        // Changes made meanwhile, or by another tab while this request ran.
        if (isCurrent(candidate) && !retryTimer && syncRecord().pending.length) scheduleFlush();
      });
    return candidate.inflight;
  }

  // A sent value leaves the pending list (also one the account refused: it
  // stays on this page only). A setting that changed while the request ran
  // goes (back) on it: another tab may have sent the newer value already and
  // been overtaken by this older request.
  function settle(candidate, sent, state) {
    const latest = syncRecord();
    if (latest.owner !== candidate.uid) return;
    const pending = new Set(latest.pending);
    Object.keys(sent).forEach(name => {
      if (same(DEFINITIONS[name].read(), sent[name])) pending.delete(name);
      else pending.add(name);
    });
    const base = state ? Math.max(latest.base, state.revision) : latest.base;
    saveSyncRecord(candidate.uid, Array.from(pending), base);
  }

  // The signed-in, verified account of this page (firebase.js). getToken
  // returns a fresh ID token.
  function start(options) {
    const uid = options?.uid;
    const getToken = options?.getToken;
    if (typeof uid !== "string" || !uid || typeof getToken !== "function") return Promise.resolve(false);
    if (session?.uid === uid) {
      session.getToken = getToken;
      return session.ready;
    }
    clearTimers();
    // Changes made for another account on this page are not this account's.
    if (session) {
      touched.clear();
      clearReviewers();
    }
    const record = syncRecord();
    session = { uid, getToken, loaded: false, foreign: record.foreign || (record.owner !== null && record.owner !== uid),
      loading: null, inflight: null, staleAnswer: false };
    session.ready = load(session);
    return session.ready;
  }

  // Signed out: the account's values leave this browser. A guest's own
  // values (never synced) stay.
  function stop() {
    clearTimers();
    clearReviewers();
    session = null;
    touched.clear();
    if (syncRecord().owner === null) return;
    NAMES.forEach(name => DEFINITIONS[name].write(null));
    writeKey(SYNC_KEY, null);
    refresh(NAMES, "signout");
  }

  function clearTimers() {
    clearTimeout(flushTimer);
    clearTimeout(retryTimer);
    flushTimer = null;
    retryTimer = null;
    retryAttempt = 0;
  }

  // Best effort when the page goes away; whatever does not arrive stays
  // pending and is sent on the next visit.
  window.addEventListener("pagehide", () => { flush({ keepalive: true }); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush({ keepalive: true });
  });
  window.addEventListener("online", () => {
    if (!session) return;
    clearTimeout(retryTimer);
    retryTimer = null;
    if (session.loaded) send({});
    else load(session);
  });

  window.App = window.App || {};
  window.App.userSettings = Object.freeze({
    EVENT,
    NAMES,
    get,
    chatReviewers: { capture, show: showReviewers, remember, forChat },
    set,
    accepts,
    onChange,
    start,
    stop,
    flush,
    ready: () => session?.ready,
    status: () => ({
      uid: session?.uid || null,
      loaded: session?.loaded === true,
      pending: session ? syncRecord().pending : [],
    }),
  });
})();
