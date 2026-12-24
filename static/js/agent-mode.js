// =====================================================================
// agent-mode.js
// Body classes and answer previews of the view on screen (a Compare run, a
// saved chat, the empty start screen) and the composer controls for the
// next message. Which mode runs (Agent, Compare) is owned by run-mode.js;
// this module renders the one selector for it and the tools that apply to
// the chosen mode. The "agent-mode" names here are historical: they once
// meant the grouped Consensus run (removed from the browser), not Agent.
// Exporte: window.setAgentModeStatus, window.updateAgentModeUI,
// window.projectAgentModeRun, window.App.{renderComposerMode, agentMode}.
// Abhaengigkeiten: window.App.{modelPrefs, getModelOptionLabel,
// trackAppEvent, runMode, answerReader}.
// =====================================================================

(function () {
  // Agent's composer is on screen: chosen, or expected while its access
  // loads (agent-chat.js looksAgent). The bar and the (+) menu follow it.
  const isBeta = () => {
    const chat = window.App.agentChat;
    // Before agent-chat.js has run (a render from an earlier module), the
    // first frame's expectation stands (app-bootstrap.js).
    if (!chat) return document.documentElement.classList.contains("agent-shell-expected");
    return (chat.looksAgent?.() ?? chat.isSelected?.()) === true;
  };
  const runMode = () => window.App.runMode.effective();
  // An Agent choice whose access is still loading runs as nothing yet (Send
  // waits, agent-chat.js); its start screen is Agent's hero, not Compare's
  // answer grid, which would flash on every load until access arrives. That
  // includes the second before the sign-in itself is known (Firebase restores
  // it from storage): neither account nor guest yet, the grid came for it
  // and the field slid down and back up on every reload.
  const agentAwaited = () => {
    const state = window.App.agentChat?.modeState?.();
    if (window.App.runMode.preference() !== "agent" || state?.family) return false;
    return state?.pending === true || (!state?.canUse && !state?.guest && window.__consensioAuthState?.known !== true);
  };
  // Anything but a side-by-side comparison: the next message goes to Agent.
  const threadMode = () => runMode() !== "compare" || agentAwaited();

  // When a RunContext is selected, the run view is a projection of that frozen
  // run rather than a reflection of the controls that configure the next run.
  let projectedRunContext = null;
  // Session-only disclosure: every new run starts in the clean view.
  let modelAnswersVisible = false;

  function isTerminalResponseState(state) {
    return state === "complete" || state === "error" || state === "incomplete";
  }

  // ---- Einzelantworten als Vorschau statt als Scroll-Schacht --------------
  // Hinter "Compare answers" bekommt keine Box ihren eigenen Innen-Scroll
  // (max-height + overflow-y). Sechs private
  // Scroll-Bereiche in einer scrollenden Seite heissen: das Mausrad tut je
  // nach Zeigerposition etwas anderes, die Spalten enden auf verschiedenen
  // Hoehen, und lange Antworten sind abgeschnitten, ohne dass es jemand
  // ansagt - ausgerechnet in der Ansicht, deren einziger Zweck der Vergleich
  // ist. Stattdessen: gleich hohe Vorschauen mit Ausblendkante, und ein Knopf
  // oeffnet genau die eine Antwort ganz.
  //
  // Geklappt wird nur, was wirklich ueberlaeuft, und nie waehrend des
  // Streams: waehrend die Antwort noch waechst, will man sie wachsen sehen.
  const ANSWER_PREVIEW_HEIGHT = 300;
  const ANSWER_PREVIEW_SLACK = 48;

  function isAnswerSettled(box) {
    const content = box.querySelector(".collapsible-content");
    if (!content) return false;
    if (content.classList.contains("is-streaming")) return false;
    if (content.querySelector(".thinking-wrap")) return false;
    return isTerminalResponseState(box.dataset.responseState || "");
  }

  function answerToggleLabel(open) {
    return open ? "Show less" : "Show full answer";
  }

  function ensureAnswerToggle(box) {
    let btn = box.querySelector(".response-answer-more");
    if (btn) return btn;
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "response-answer-more";
    btn.addEventListener("click", function () {
      const open = box.dataset.answerOpen !== "1";
      box.dataset.answerOpen = open ? "1" : "0";
      const content = box.querySelector(".collapsible-content");
      const show = expanded => box.classList.toggle("is-clamped", !expanded);
      if (content && window.App.disclosure?.panel) window.App.disclosure.panel(content, open, show, { partial: true });
      else show(open);
      btn.textContent = answerToggleLabel(open);
      btn.setAttribute("aria-expanded", String(open));
      window.App?.trackAppEvent?.("app_model_answer_expanded", {
        model: box.dataset.model || box.id,
        open: open
      });
    });
    box.appendChild(btn);
    return btn;
  }

  function syncAnswerPreviews() {
    if (window.App?.answerReader) return;
    document.querySelectorAll(".response-section > .response-box").forEach(box => {
      const content = box.querySelector(".collapsible-content");
      const existing = box.querySelector(".response-answer-more");
      const eligible = modelAnswersVisible
        && !box.classList.contains("excluded")
        && isAnswerSettled(box);
      if (!content || !eligible) {
        box.classList.remove("is-clamped");
        if (existing) existing.hidden = true;
        return;
      }
      // scrollHeight bleibt auch im geklappten Zustand die volle Hoehe
      // (overflow: hidden), der Test kippt also nicht hin und her.
      const overflows = content.scrollHeight
        > ANSWER_PREVIEW_HEIGHT + ANSWER_PREVIEW_SLACK;
      if (!overflows) {
        box.classList.remove("is-clamped");
        if (existing) existing.hidden = true;
        return;
      }
      const btn = ensureAnswerToggle(box);
      const open = box.dataset.answerOpen === "1";
      btn.hidden = false;
      btn.textContent = answerToggleLabel(open);
      btn.setAttribute("aria-expanded", String(open));
      box.classList.toggle("is-clamped", !open);
    });
  }

  let answerPreviewFrame = 0;
  function scheduleAnswerPreviewSync() {
    if (answerPreviewFrame) return;
    answerPreviewFrame = window.requestAnimationFrame(() => {
      answerPreviewFrame = 0;
      syncAnswerPreviews();
    });
  }

  let answerPreviewResizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(answerPreviewResizeTimer);
    answerPreviewResizeTimer = window.setTimeout(syncAnswerPreviews, 150);
  });

  function getActiveAgentModels() {
    // The models the answer reader previews on the Compare start screen: the
    // ones the controls have chosen for the next message.
    return window.App.modelPrefs
      .filter(pref => document.getElementById(pref.checkId)?.checked)
      .map(pref => {
        const select = document.getElementById(pref.selectId);
        const responseBox = document.getElementById(pref.responseId);
        const displayedText = document.getElementById(pref.textId)?.textContent || "";
        const selectedText = window.App.getModelOptionLabel(select?.options[select.selectedIndex]) || select?.value || displayedText;
        const modelText = selectedText.trim();
        return {
          pref,
          label: pref.label,
          model: modelText,
          responseState: responseBox?.dataset?.responseState || "",
          hasAnswer: Boolean(responseBox?.querySelector(".collapsible-content")?.textContent?.trim())
        };
      });
  }

  // The one mode selector (in the (+) menu, after the ways to attach) and its
  // mirror in Settings. Both are views of App.runMode: a mode the open chat
  // cannot switch to stays visible but disabled with the reason, Agent only
  // for accounts with access. renderComposerMode runs on every run status
  // tick; the selector only changes when the mode, the open chat's family or
  // the account changes.
  //
  // One button per mode in a track (composer.css): rows with their line of
  // description in the desktop menu, two halves of a segment on a phone,
  // where the description is the button's spoken one only and a disabled
  // mode's reason stands as one quiet line under the segment.
  const MODE_ORDER = ["agent", "compare"];
  const MODE_ICONS = {
    agent: "M12 3.5 13.9 10l6.6 2-6.6 2L12 20.5 10.1 14l-6.6-2 6.6-2Z",
    compare: "M4 5h6v14H4zM14 5h6v14h-6z",
  };
  function renderModeRows(group, select, mode, available) {
    let track = group.querySelector(".attach-menu-mode-track");
    if (!track) {
      track = document.createElement("div");
      track.className = "attach-menu-mode-track";
      for (const value of MODE_ORDER) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "attach-menu-mode";
        row.dataset.value = value;
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("aria-hidden", "true");
        const path = document.createElementNS(icon.namespaceURI, "path");
        path.setAttribute("d", MODE_ICONS[value]);
        icon.append(path);
        const text = document.createElement("span");
        text.className = "attach-menu-text";
        const label = document.createElement("span");
        label.className = "attach-menu-label";
        const hint = document.createElement("span");
        hint.className = "attach-menu-hint";
        hint.id = `runModeHint-${value}`;
        hint.setAttribute("aria-hidden", "true");
        text.append(label, hint);
        row.setAttribute("aria-describedby", hint.id);
        const check = document.createElement("span");
        check.className = "attach-menu-check";
        check.setAttribute("aria-hidden", "true");
        row.append(icon, text, check);
        row.addEventListener("click", () => {
          window.App.closeAttachMenu?.();
          onRunModeChoice(value, "composer");
        });
        track.append(row);
      }
      const reason = document.createElement("p");
      reason.className = "attach-menu-mode-reason";
      reason.setAttribute("aria-hidden", "true");
      reason.hidden = true;
      group.append(track, reason);
    }
    let blocked = null;
    for (const row of track.querySelectorAll(".attach-menu-mode")) {
      const value = row.dataset.value;
      const rule = available[value];
      const copy = window.App.runMode.copy(value);
      row.hidden = value === "agent" && !rule.visible;
      row.disabled = !rule.enabled;
      row.setAttribute("aria-pressed", String(value === mode));
      row.querySelector(".attach-menu-label").textContent = copy.label;
      row.querySelector(".attach-menu-hint").textContent = rule.enabled ? copy.description : rule.reason;
      if (!row.hidden && !rule.enabled && rule.reason) blocked = { value, reason: rule.reason };
    }
    track.dataset.mode = mode;
    const reason = group.querySelector(".attach-menu-mode-reason");
    reason.hidden = !blocked;
    reason.textContent = blocked ? blocked.reason : "";
    if (blocked) reason.dataset.for = blocked.value;
    select.title = `Mode: ${window.App.runMode.copy(mode).label}`;
  }
  let runModeSignature = "";
  function renderRunModeControl() {
    const mode = runMode();
    const available = window.App.runMode.availability();
    const select = document.getElementById("runModeSelect");
    const setting = document.getElementById("runModeSetting");
    // The displayed values belong to the signature: a refused choice (Compare
    // in an Agent chat) must snap the control back to the real mode.
    const signature = JSON.stringify([mode, window.App.runMode.preference(), available,
      select?.value, setting?.value]);
    if (signature === runModeSignature) return;
    // An open Agent chat offers nothing to switch to (its family is fixed on
    // the server), nor does an account without Agent, so the group steps
    // aside instead of dead rows. Settings still holds the choice for new chats.
    const control = document.getElementById("runModeControl");
    if (control) control.hidden = !available.compare.enabled || !available.agent.visible;
    if (select) {
      for (const option of Array.from(select.options)) {
        const rule = available[option.value];
        const copy = window.App.runMode.copy(option.value);
        // A mode this version does not know (Consensus, retired) is no choice.
        if (!rule || (option.value === "agent" && !rule.visible)) { option.remove(); continue; }
        option.disabled = !rule.enabled;
        option.dataset.description = rule.enabled ? copy.description : rule.reason;
      }
      if (available.agent.visible && !select.querySelector('option[value="agent"]')) {
        const option = document.createElement("option");
        const copy = window.App.runMode.copy("agent");
        option.value = "agent";
        option.textContent = copy.label;
        if (copy.badge) option.dataset.modelBadge = copy.badge;
        option.dataset.description = available.agent.enabled ? copy.description : available.agent.reason;
        option.disabled = !available.agent.enabled;
        select.appendChild(option);
      }
      if (select.value !== mode) select.value = mode;
      if (control) renderModeRows(control, select, mode, available);
      // The models chip names who answers, and that changes with the mode.
      window.syncCustomModelPickers?.();
    }
    // Settings holds the choice for new chats, so no per-chat locks apply.
    if (setting) {
      for (const option of Array.from(setting.options)) {
        if (!available[option.value]) option.remove();
      }
      const agentOption = setting.querySelector('option[value="agent"]');
      if (available.agent.visible && !agentOption) {
        const option = document.createElement("option");
        option.value = "agent";
        option.textContent = window.App.runMode.copy("agent").label;
        setting.appendChild(option);
      } else if (!available.agent.visible && agentOption) agentOption.remove();
      const preference = window.App.runMode.preference();
      const shown = setting.querySelector(`option[value="${preference}"]`) ? preference : "compare";
      if (setting.value !== shown) setting.value = shown;
    }
    runModeSignature = JSON.stringify([mode, window.App.runMode.preference(), available,
      select?.value, setting?.value]);
  }

  function onRunModeChoice(mode, source) {
    const available = window.App.runMode.availability()[mode];
    if (!available?.enabled) { renderComposerMode(); return; }
    window.App.runMode.set(mode, { source });
  }

  // Composer controls always describe the next question. The answer reader
  // supplies a separate, frozen summary for the direct comparison on screen.
  function renderComposerMode() {
    const beta = isBeta();
    const mode = runMode();
    renderRunModeControl();
    // The temporary chat's switch and words follow the composer's state.
    window.App.temporaryChat?.sync?.();
    // Compare uses the Reasoning switch row; Agent uses the reasoning-effort
    // menu entry instead.
    const reasoningRow = document.getElementById("reasoningToggle")?.closest("label");
    if (reasoningRow) reasoningRow.hidden = beta;
    ["agentReasoningMenuOption", "agentComparisonMenuOption"].forEach(id => {
      const option = document.getElementById(id);
      if (option) option.hidden = !beta;
    });
    const upload = document.getElementById("attachUploadOption");
    if (upload) upload.disabled = false;
    const trigger = document.getElementById("attachTrigger");
    if (trigger) {
      // The mode lives in this menu unless there is nothing to switch to.
      const modeShown = document.getElementById("runModeControl")?.hidden === false;
      trigger.title = modeShown ? "Mode, files and options" : "Chat options";
      trigger.setAttribute("aria-label", trigger.title);
    }
    const tools = document.getElementById("composerTools");
    const bar = document.getElementById("composerModeBar");
    if (!tools || !bar) return;
    // One rule for every mode and width: the tools belong to the start
    // screen (the hero, or the Compare start), in the field's own row; in a
    // chat they live in the (+) menu. The bar under the field only carries
    // the status of a direct comparison on screen, never tools.
    const start = window.App.composer?.isStartScreen?.() ?? document.body.classList.contains("is-hero");
    const summary = beta ? null : window.App.answerReader?.directSummary?.();
    const counts = summary ? window.App.answerReader?.directCounts?.() : null;
    const wasHidden = tools.hidden;
    tools.hidden = !start;
    // The tools come in when they come back (a new chat, the Compare start),
    // never on the first paint, where they are simply there.
    if (wasHidden && !tools.hidden) revealBar(tools);
    bar.hidden = !summary;
    document.getElementById("composerModeDescription").textContent = window.App.runMode.copy(mode).description;
    const chosen = window.App.modelPrefs.filter(pref => document.getElementById(pref.checkId)?.checked);
    const comparisonCount = document.querySelector("#agentComparisonMenuOption .attach-menu-value");
    if (comparisonCount) comparisonCount.textContent = String(chosen.length);
    const icons = document.getElementById("composerModelIcons");
    // On the user's own plan nobody checks by themselves: the marks beside the
    // greeting are then the plan's own (renderReviewers).
    const plan = beta ? window.App.connect?.composer?.() || null : null;
    const models = plan ? window.App.modelPrefs.filter(pref => (plan.families || [plan.family]).includes(pref.provider)) : chosen;
    // Reasoning's entry in the (+) menu, the Agent's way to its level (the
    // chip shows it beside the chat model, model-picker.js). Compare has the
    // switch row there instead.
    const reasoningButton = document.getElementById("agentReasoningMenuOption");
    if (reasoningButton && beta) {
      const effort = document.getElementById("agentReasoningEffort");
      // While the model list loads, Reasoning keeps its look and opens the
      // chip's menu; it is dimmed only for a model without it or a run.
      const loading = !["ready", "failed"].includes(document.getElementById("agentModelDropdown")?.dataset.catalog);
      reasoningButton.disabled = !loading && (!effort || effort.disabled || effort.dataset.available !== "true");
      const state = document.getElementById("agentReasoningMenuState");
      const word = effort?.selectedOptions[0]?.textContent || "Auto";
      if (state && state.textContent !== window.App.t(word)) state.textContent = word;
      reasoningButton.title = !reasoningButton.disabled ? "Choose reasoning for your next chat message"
        : effort?.dataset.available === "true" ? "This model thinks at one fixed level"
          : "This model has no reasoning setting";
    }
    const labels = models.map(pref => {
      const select = document.getElementById(pref.selectId);
      return window.App.getModelOptionLabel(select?.selectedOptions[0]) || pref.label;
    });
    const key = JSON.stringify(models.map((pref, i) => [pref.key, labels[i]]));
    const providers = models.map(pref => pref.provider || pref.key).join(",");
    // The same families keep their marks (the first frame drew them,
    // app-bootstrap.js); only a model's name in the tooltip changes.
    if (icons.dataset.models !== key && icons.dataset.providers === providers
      && icons.children.length === models.length) {
      icons.querySelectorAll(".composer-model-icon").forEach((mark, i) => {
        mark.title = `${models[i].label} · ${labels[i]}`;
        mark.setAttribute("aria-label", mark.title);
      });
      icons.dataset.models = key;
    }
    if (icons.dataset.models !== key) {
      icons.replaceChildren(...models.map((pref, i) => {
        const mark = document.createElement("span");
        mark.className = "composer-model-icon";
        mark.dataset.provider = pref.provider;
        mark.title = `${pref.label} · ${labels[i]}`;
        mark.setAttribute("role", "img");
        mark.setAttribute("aria-label", mark.title);
        const original = document.getElementById(pref.responseId)?.querySelector("img");
        if (original) {
          const image = document.createElement("img");
          image.src = original.src;
          image.alt = "";
          ["chatgpt-logo", "grok-logo", "mono-logo"].forEach(name => {
            if (original.classList.contains(name)) image.classList.add(name);
          });
          mark.append(image);
        } else mark.textContent = pref.label.slice(0, 1);
        return mark;
      }));
      icons.dataset.models = key;
      icons.dataset.providers = providers;
    }
    renderReviewers(beta, start, chosen.length, plan);
    const status = document.getElementById("composerComparisonStatus");
    status.hidden = !summary;
    // The comparison on screen says how far it got. The summary comes
    // translated (directSummary), so the narrow form comes from the numbers:
    // parsed out of the words, it stayed the whole German sentence, cut off.
    status.textContent = summary ? `${summary}.` : "";
    status.title = status.textContent;
    status.dataset.compact = counts
      ? `${counts.ready}/${counts.total}${counts.unavailable ? ` · ${counts.unavailable}!` : ""}` : "";
  }

  // The reviewer button can sit under the greeting on a phone. Keep its
  // accessible name and its marks with the control, wherever it stands.
  function renderReviewers(reviewing, start, count, plan) {
    // The account's reviewers setting (Settings > Agent) says whether they
    // check at all: "Reviewers off", their marks stepped back (composer.css).
    const setting = window.App.words.reviewerSetting();
    // A phone's start screen shows no model, so the reviewers' place under the
    // greeting says there whose plan answers (composer.css .own-plan).
    const alone = Boolean(plan);
    document.body.classList.toggle("asks-own-plan", alone);
    window.App.connectAccess?.chip?.();
    const beside = alone && window.App.connectAccess?.beside();
    const words = alone ? [plan.count ? window.App.t("{count} models", { count: plan.count }) : window.App.t(window.App.connect.PROVIDERS[plan.plan].short), beside].filter(Boolean).join(" · ") : reviewing ? window.App.words.reviewing(count, setting) : "";
    // Beside it stands who checks the plan's answers (plan-checker.js).
    // Several plans asked at once: who checks depends on the answer that is taken.
    const plans = new Set((window.App.connectSeveral?.chosen?.() || []).map(one => one.plan));
    const checker = alone && plans.size < 2 ? window.App.planChecker?.view?.() : null;
    // Where the words do not fit, their short form ("3 AIs"), the same in the
    // chat and on the start screen: the marks never stand without a word on a
    // phone. An attribute is not translated by i18n.js.
    const short = alone ? words : reviewing ? window.App.words.reviewingShort(count, setting) : "";
    const title = alone ? "Choose the model for your next message" : setting === "off"
      ? "Reviewers are off: nobody checks the agent’s work. Switch them on here."
      : count < 1
        ? "No reviewer chosen: nobody checks the agent’s work. Choose them here."
      : setting === "workspace"
        ? "Reviewers follow the agent’s work once it uses its workspace, and pause it when in doubt. Choose them here."
        : "Independent reviewers follow the agent’s work and pause it when in doubt. Choose them here.";
    const shortText = window.App.t?.(short) ?? short;
    // One write, and only of a change: i18n.js translates what is written.
    const write = (node, name, value) => {
      const current = name === "text" ? node.textContent : node.getAttribute(name);
      if (current === (window.App.t?.(value) ?? value)) return;
      if (name === "text") node.textContent = value;
      else node.setAttribute(name, value);
    };
    const picker = document.getElementById("composerModelPicker");
    const label = document.getElementById("composerModelLabel");
    if (label) {
      label.hidden = !reviewing;
      if (reviewing) write(label, "text", words);
      const next = alone && window.App.connectAccess?.next?.();
      if (next?.id && next.name && beside && words.endsWith(beside)) {
        let mark = label.querySelector(".folder-art");
        if (!mark) {
          mark = document.createElement("span");
          mark.className = "folder-art";
          mark.setAttribute("aria-hidden", "true");
          mark.innerHTML = window.App.chatProjects.glyph();
          label.replaceChildren(words.slice(0, -beside.length), mark, beside);
        }
        window.App.connectFolders?.decorate?.(mark, next.device, next.id);
      } else if (label.querySelector(".folder-art")) label.textContent = words;
      if (reviewing) label.dataset.short = shortText; else delete label.dataset.short;
    }
    if (picker) {
      // In a chat only the reviewers keep their marks.
      const wasHidden = picker.hidden;
      picker.hidden = !start;
      picker.classList.toggle("own-plan", alone);
      if (wasHidden && !picker.hidden) revealBar(picker);
      picker.classList.toggle("reviewers-off", reviewing && !alone && setting === "off");
      // The name holds the words on screen (WCAG 2.5.3).
      write(picker, "aria-label", reviewing ? words : "Configure models for your next question");
      write(picker, "title", !reviewing ? "Configure models" : alone ? title : setting === "always"
        ? "Choose the reviewers of the agent’s work" : title);
    }
    const reviewers = document.getElementById("composerReviewers");
    if (!reviewers) return;
    reviewers.hidden = !checker && (!reviewing || start || alone);
    reviewers.dataset.checker = checker?.state || "";
    if (reviewers.hidden) return;
    if (checker) {
      reviewers.classList.toggle("reviewers-off", !["on", "last"].includes(checker.state));
      write(reviewers, "aria-label", checker.words);
      write(reviewers, "title", checker.title);
      const caption = document.getElementById("composerReviewersLabel");
      if (caption) {
        write(caption, "text", checker.words);
        caption.dataset.short = checker.short;
      }
      const own = document.getElementById("composerReviewerIcons");
      // consens' models show theirs, as beside its own.
      const from = checker.family === "consens" ? (window.App.modelPrefs || []).filter(pref => checker.families?.includes(pref.provider)).slice(0, 3) : null;
      const drawn = from ? `consens:${from.map(pref => pref.provider)}` : `plan:${checker.family || ""}`;
      if (own && own.dataset.models !== drawn) {
        const sign = content => {
          const mark = document.createElement("span");
          mark.className = "composer-model-icon";
          mark.setAttribute("aria-hidden", "true");
          if (typeof content === "string") mark.innerHTML = content;
          else mark.append(content);
          return mark;
        };
        // A phone shows the sign alone (composer.css); nobody has one there too.
        const nobody = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-4-6.9"></path><path d="M9 11.5l3 3 7.5-8"></path></svg>';
        own.replaceChildren(...from ? from.map(pref => sign(window.App.createModelMark({ provider: pref.provider, label: pref.label })))
          : [sign(checker.family ? window.App.createModelMark({ provider: checker.family, label: checker.name }) : nobody)]);
        own.dataset.models = drawn;
      }
      return;
    }
    reviewers.classList.toggle("reviewers-off", setting === "off");
    write(reviewers, "aria-label", words);
    // What the icons are, said beside them and in the tooltip: new users did
    // not know why a logo stood there.
    write(reviewers, "title", title);
    const caption = document.getElementById("composerReviewersLabel");
    if (caption) {
      write(caption, "text", words);
      caption.dataset.short = shortText;
    }
    // The start bar keeps the source marks in every mode.
    const marks = document.getElementById("composerModelIcons");
    const own = document.getElementById("composerReviewerIcons");
    if (marks && own && own.dataset.models !== marks.dataset.models) {
      own.replaceChildren(...Array.from(marks.children, mark => {
        const copy = mark.cloneNode(true);
        // A copy made while the original is retrying would keep the
        // initials forever. Give it its own image request.
        if (copy.querySelector(".model-mark-fallback")) {
          copy.replaceChildren(window.App.createModelMark(mark.dataset.provider));
        }
        // Named once, by the button.
        copy.removeAttribute("role");
        copy.removeAttribute("aria-label");
        copy.setAttribute("aria-hidden", "true");
        return copy;
      }));
      own.dataset.models = marks.dataset.models || "";
    }
  }

  function revealBar(bar) {
    // display:none until now, so the animation starts with the class. Where
    // CSS keeps it out (a phone), no animation ends to take the class off.
    if (!bar.getClientRects().length) return;
    bar.classList.add("is-revealing");
    bar.addEventListener("animationend", () => bar.classList.remove("is-revealing"), { once: true });
  }

  function updateAgentModeUI() {
    // config.agentMode is the persisted run field for "the consensus
    // pipeline ran"; a projected run in this module is always a Compare run
    // (false). A saved Consensus answer on screen (firebase.js reveals it
    // before calling here) keeps its answers behind "Compare answers": an
    // open saved chat runs its next message as Compare, and the view must
    // not follow that. Otherwise the view follows the choice for the next
    // message: Agent's start screen, or Compare's.
    const savedConsensusShown = !document.body.classList.contains("direct-comparison-active")
      && document.getElementById("consensusOutput")?.classList.contains("is-visible") === true;
    const enabled = projectedRunContext
      ? projectedRunContext.config?.agentMode !== false
      : savedConsensusShown || threadMode();
    const answersRow = document.getElementById("agentModeAnswersRow");
    const answersToggle = document.getElementById("agentModeAnswersToggle");
    const activeModels = getActiveAgentModels();

    // Die Einzelantworten-Disclosure ist eine der drei Aufklapp-Flaechen in
    // der Fusszeile einer gespeicherten Consensus-Antwort ("Review
    // differences · Compare answers · Sources"). Der Footer selbst wird erst
    // zusammen mit der Antwort sichtbar; innerhalb dieses Footers ist der
    // Schalter deshalb immer da.

    document.body.classList.toggle("agent-mode-enabled", enabled);
    window.App.answerReader?.syncPreview?.(threadMode(), activeModels);
    // "direct-comparison-active" beschreibt, was GERADE AUF DEM SCHIRM steht,
    // der Modus dagegen, was die NAECHSTE Nachricht tut. Umschalten behaelt
    // das angezeigte Ergebnis; erst eine neue Projektion wechselt es.
    // Hero-Desktop zeigt die Response-Boxen nur in Compare; inert/
    // aria-hidden muessen der CSS-Sichtbarkeit folgen (app-core.js).
    if (typeof window.syncHeroResponseAccess === "function") {
      window.syncHeroResponseAccess();
    }
    document.body.classList.toggle(
      "agent-mode-show-answers",
      modelAnswersVisible
    );

    if (answersRow) answersRow.hidden = false;
    if (answersToggle) {
      const answersVisible = window.App?.answerReader
        ? window.App.answerReader.isLiveOpen() : modelAnswersVisible;
      const label = answersVisible ? "Hide answers" : "Compare answers";
      answersToggle.setAttribute("aria-expanded", String(answersVisible));
      answersToggle.title = label;
      answersToggle.setAttribute("aria-label", label);
      // Gezielt das Label, nicht "das erste span": der Chip traegt auch ein
      // Icon und eine Zahl.
      const labelEl = answersToggle.querySelector(".consensus-tab-label");
      if (labelEl) {
        labelEl.textContent = label;
        // Kurzform fuer die Telefon-Leiste (siehe shell.css): dort steht das
        // Substantiv allein, damit die drei Knoepfe einzeilig bleiben.
        labelEl.dataset.short = answersVisible ? "Hide" : "Answers";
      }
    }

    // The mode selector describes the NEXT message, `enabled` the view on
    // screen. Controls follow the choice; view and body classes the run.
    renderComposerMode();

    // Nach dem Layout messen: die Boxen sind in genau diesem Aufruf sichtbar
    // geworden (agent-mode-show-answers), vorher ist ihre Hoehe 0.
    scheduleAnswerPreviewSync();
  }

  // Every change of the mode (selector, Settings, another tab) arrives here.
  // Switching keeps the result on screen, including a saved direct
  // comparison; only the next message changes.
  function onRunModeChange(event) {
    const previous = event?.detail?.previous;
    const next = event?.detail?.mode;
    if ((previous === "compare") !== (next === "compare")) {
      modelAnswersVisible = false;
      document.body.classList.add("agent-mode-transitioning");
      window.setTimeout(() => {
        document.body.classList.remove("agent-mode-transitioning");
      }, 340);
    }
    updateAgentModeUI();
    window.App?.followup?.render?.();
    if (window.App.runRegistry?.visible?.()) {
      window.App.runRegistry.renderVisible();
    }
    window.App.attachments?.refreshCompatibility?.();
  }

  // "running": a new set of answers is on its way (the Compare demo), so the
  // answers start closed and no box keeps an earlier "show full answer".
  // "idle": the view was cleared. A second argument (an error message) may
  // still be passed by callers; nothing here shows it.
  function setAgentModeStatus(status) {
    if (status === "running" || status === "idle") modelAnswersVisible = false;
    if (status === "running") {
      document.querySelectorAll(".response-box[data-answer-open]")
        .forEach(box => { delete box.dataset.answerOpen; });
    }
    updateAgentModeUI();
  }

  // The Compare run on screen (or none). Another run's answers start closed.
  function projectAgentModeRun(context) {
    const switched = (projectedRunContext?.runId || null) !== (context?.runId || null);
    projectedRunContext = context || null;
    if (switched) modelAnswersVisible = false;
    updateAgentModeUI();
  }

  function setModelAnswersVisible(visible, options = {}) {
    if (window.App?.answerReader) {
      if (visible) return window.App.answerReader.openLive();
      window.App.answerReader.close();
      return true;
    }
    const nextVisible = !!visible;
    const changed = modelAnswersVisible !== nextVisible;
    modelAnswersVisible = nextVisible;
    if (changed && options.track) {
      window.App?.trackAppEvent?.("app_agent_mode_answers_toggled", {
        visible: modelAnswersVisible
      });
    }
    updateAgentModeUI();
    if (changed && nextVisible) {
      // Derselbe dezente Reveal wie bei Differences/Sources: erst nachdem die
      // CSS-Klasse die Boxen sichtbar gemacht hat, den Anfang der ersten
      // Antwort mit "nearest" ins Bild holen.
      requestAnimationFrame(() => {
        const firstAnswer = document.querySelector(
          ".response-section > .response-box:not(.excluded)"
        );
        firstAnswer?.scrollIntoView({ block: "nearest", behavior: window.App.scrollBehavior?.() || "auto" });
      });
    }
    return changed;
  }

  const agentAnswersToggle = document.getElementById("agentModeAnswersToggle");
  if (agentAnswersToggle) {
    agentAnswersToggle.addEventListener("click", function () {
      if (window.App?.answerReader) {
        window.App.answerReader.toggleLive(this);
        updateAgentModeUI();
        return;
      }
      setModelAnswersVisible(!modelAnswersVisible, { track: true });
    });
  }

  document.getElementById("runModeSelect")?.addEventListener("change", function () {
    onRunModeChoice(this.value, "composer");
  });
  document.getElementById("runModeSetting")?.addEventListener("change", function () {
    window.App.runMode.set(this.value, { source: "settings" });
  });

  // Who checks the Agent's work (account setting reviewers, Settings > Agent).
  // What a choice gives up stands under it, whole sentences only.
  const REVIEWER_NOTES = {
    workspace: "Answers without the workspace go unreviewed and use less of your allowance.",
    off: "Nobody checks the Agent’s work or pauses it when a step goes wrong.",
  };
  // The switch in the Reviewers menu (model-picker.js) is this setting, not
  // a second one: off is "off", and on again is what it was before ("Only in
  // the workspace" stays), "always" where this page never saw it on. The
  // chosen preset is not part of it and stays as it was.
  let reviewersOn = "always";
  function switchReviewers(on) {
    const value = on ? reviewersOn : "off";
    if (!window.App.userSettings.set("reviewers", value)) return;
    window.App?.trackAppEvent?.("app_reviewers_changed", { setting: value, source: "menu" });
  }
  function renderReviewerSetting() {
    const setting = window.App.words.reviewerSetting();
    if (setting !== "off") reviewersOn = setting;
    const select = document.getElementById("reviewersSetting");
    if (select && select.value !== setting) select.value = setting;
    const note = document.getElementById("reviewersNote");
    if (note) {
      note.hidden = !REVIEWER_NOTES[setting];
      note.textContent = REVIEWER_NOTES[setting] || "";
    }
    // Without reviewers there are no findings to pass on and nobody to
    // read the user's instructions; what is written there stays for on again.
    for (const id of ["findingsToAgentSetting", "reviewerInstructionsSetting", "autoApplyCorrectionsSetting"]) {
      const row = document.getElementById(id);
      if (row) row.hidden = setting === "off" ||
        (id === "autoApplyCorrectionsSetting" && window.App.userSettings.get("findings_to_agent") === false);
    }
  }
  document.getElementById("reviewersSetting")?.addEventListener("change", function () {
    const value = ["always", "workspace", "off"].includes(this.value) ? this.value : "always";
    window.App.userSettings.set("reviewers", value);
    window.App?.trackAppEvent?.("app_reviewers_changed", { setting: value });
    renderReviewerSetting();
    renderComposerMode();
    window.syncCustomModelPickers?.();
  });
  window.App.userSettings.onChange("findings_to_agent", renderReviewerSetting);
  window.App.userSettings.onChange("reviewers", () => {
    renderReviewerSetting();
    renderComposerMode();
    window.syncCustomModelPickers?.();
  });
  renderReviewerSetting();
  window.addEventListener("consensio:run-mode-change", onRunModeChange);
  // From the (+) menu, which closes: a login dialog gives the focus back to (+).
  document.getElementById("agentReasoningMenuOption")?.addEventListener("click", function (event) {
    event.stopPropagation();
    if (isBeta()) window.App.openModelPicker?.(document.getElementById("agentModelDropdown"),
      { secondary: true, trigger: document.getElementById("attachTrigger") });
  });
  document.getElementById("agentComparisonMenuOption")?.addEventListener("click", function (event) {
    event.stopPropagation();
    if (isBeta()) window.App.openModelPicker?.(document.getElementById("consensusModelDropdown"),
      { trigger: document.getElementById("attachTrigger") });
  });
  let composerIsHero = document.body.classList.contains("is-hero");
  new MutationObserver(function () {
    if (!window.document?.body) return;
    const isHero = document.body.classList.contains("is-hero");
    if (isHero === composerIsHero) return;
    composerIsHero = isHero;
    updateAgentModeUI();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  window.App.renderComposerMode = renderComposerMode;
  window.App.switchReviewers = switchReviewers;

  window.setAgentModeStatus = setAgentModeStatus;
  window.projectAgentModeRun = projectAgentModeRun;
  window.updateAgentModeUI = updateAgentModeUI;

  window.App = window.App || {};
  window.App.agentMode = {
    // Claim- und Difference-Spruenge muessen ein verborgenes Ziel zuerst
    // idempotent aufdecken, ohne dafuer den Agent Mode umzuschalten.
    showModelAnswers() {
      return setModelAnswersVisible(true);
    }
  };
})();
