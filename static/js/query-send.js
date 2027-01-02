// Compare: one question, the chosen models answer side by side.
// Every await/callback is bound to one RunContext from App.runRegistry; the
// shared response DOM is written only by run-view.js when that run is visible.
// Agent messages go to agent-chat.js (window.sendQuestion hands them over).
// The Consensus pipeline does not run here; it runs only on the server
// (Watches, the API, topics).
(function () {
  "use strict";

  window.App = window.App || {};
  const registry = window.App.runRegistry;
  const trackAppEvent = window.App.trackAppEvent || (() => {});

  // Familien des Laufs: window.App.modelPrefs ist die eine Quelle (Server:
  // cfg.PROVIDERS). Der eine OpenRouter-Key gilt fuer alle Familien.
  function providerDefinitions() {
    return (window.App.modelPrefs || []).map(pref => ({
      provider: pref.key,
      endpoint: pref.endpoint,
      boxId: pref.responseId,
      checkboxId: pref.checkId,
      selectId: pref.selectId,
      keyName: "openrouterKey",
      pref
    }));
  }

  function isAbortError(error) {
    return error?.name === "AbortError";
  }

  // Bookmark/turn label. "Deep Think" only survives in old bookmarks; the
  // Reasoning switch is recorded as deep_search, not as a mode.
  function getActiveMode() {
    return "Standard";
  }

  function isDemoQuery(question) {
    return String(question || "").trim().toLowerCase() === "demo";
  }

  function secureKey() {
    return globalThis.crypto?.randomUUID?.()
      || `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
  }

  function bookmarkIdForRun(runId) {
    return `b_${String(runId || "").replace(/[^A-Za-z0-9_]/g, "_").slice(0, 94)}`;
  }

  function optionLabel(select) {
    const option = select?.options?.[select.selectedIndex];
    return String(option?.dataset?.modelLabel || option?.text || select?.value || "").trim();
  }

  function selectedProviders(attachmentCount) {
    return providerDefinitions().reduce((items, definition) => {
      if (!document.getElementById(definition.checkboxId)?.checked) return items;
      const select = document.getElementById(definition.selectId);
      const modelId = String(select?.value || "").trim();
      if (!modelId) return items;
      // Die Faehigkeit gehoert zum effektiven Modell, nicht zur Familie:
      // GLM 5.3 Flash ist multimodal, GLM 5.3 text-only.
      const acceptsAttachments = typeof window.App.modelAcceptsAttachments === "function"
        ? window.App.modelAcceptsAttachments(definition.pref, modelId)
        : definition.pref.handlesAttachments !== false;
      if (attachmentCount > 0 && !acceptsAttachments) return items;
      items.push({
        ...definition,
        modelId,
        modelLabel: optionLabel(select) || definition.provider
      });
      return items;
    }, []);
  }

  function currentSystemPrompt() {
    // The account setting. Empty means the live app default supplied by
    // /prepare (also by /ask on fallback).
    const base = window.App.userSettings.get("system_prompt") || "";
    if (!base.trim()) return "";
    const now = new Date();
    const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return `Today is ${weekday}, ${date}. ${base}`;
  }

  function createUsage(deepThink, useOwnKeys) {
    return {
      key: useOwnKeys ? null : secureKey(),
      deepThink: deepThink === true,
      useOwnKeys: useOwnKeys === true,
      status: useOwnKeys ? "own_keys" : "new"
    };
  }

  function authIsCurrent(context) {
    return registry.isAuthCurrent(context);
  }

  // Only a refused or cancelled comparison can return the editable draft.
  // Never put originals in the payload, bookmark or run metadata.
  const markedDrafts = new WeakMap();
  function clearSensitiveRunData(context) {
    if (!context) return;
    markedDrafts.delete(context);
    context.credentials = null;
    context.attachments = [];
  }

  function runIsCurrent(context) {
    return registry.isExecuting(context.runId)
      && !context.controllers.query?.signal?.aborted
      && authIsCurrent(context);
  }

  // One flat refusal, whichever form the server used (App.errorFields).
  function unwrapApiError(data) {
    if (window.App.errorFields) return window.App.errorFields(data);
    const detail = data?.detail;
    if (detail && typeof detail === "object") {
      return { ...detail, error: detail.error || detail.message || "Request failed." };
    }
    return data || {};
  }

  // A refusal's own sentence, or `fallback`; never "HTTP 502" or the
  // engine's words (App.userError).
  function apiErrorMessage(data, fallback = "Something went wrong. Try again.") {
    return window.App.userError(data && typeof data === "object" ? data : String(data || ""), { fallback });
  }

  function isUsageStorageBusy(data) {
    const normalized = unwrapApiError(data);
    return String(normalized.error_code || normalized.code || "").toLowerCase() === "usage_storage_busy";
  }

  function isUsageLimit(data, message = "") {
    if (window.App.usageLimit?.isLimitError) {
      return window.App.usageLimit.isLimitError(data, message);
    }
    const normalized = unwrapApiError(data);
    const code = String(normalized.error_code || normalized.code || "").toLowerCase();
    const text = String(message || normalized.error || normalized.detail || "").toLowerCase();
    return code.includes("limit") || /usage limit|quota|used up|exhausted/.test(text);
  }

  function updateUsage(context, data) {
    const normalized = unwrapApiError(data);
    if (normalized.usage_run_status) context.usage.status = normalized.usage_run_status;
    if (normalized.is_pro_user !== undefined) {
      context.usage.isProUser = normalized.is_pro_user === true;
    }
    // Die volle Stufe, damit ein Plus-Lauf die Ansicht nicht auf Free
    // zurueckstellt (is_pro_user ist fuer Plus false).
    if (normalized.tier !== undefined) {
      context.usage.tier = window.App.normalizeTier?.(normalized.tier) || "free";
    }
    // Usage is account-level rather than view-level. The auth fence prevents
    // a late response from a previous login from repainting the next account.
    if (authIsCurrent(context)) {
      window.App.renderUsageDisplay?.(normalized, context);
      const noSavedViewSelected = !registry.visible()
        && !registry.getSelectedConversationBasis?.();
      // Wie in run-view.js: ein blosses "is_pro_user: false" ohne "tier" ist
      // kein Free-Beleg, sondern nur "nicht Pro".
      // Nur ein ausdrueckliches tier oder ein true darf die Anzeige stellen.
      const tierSignal = normalized.tier
        ?? (normalized.is_pro_user === true ? "pro" : null);
      if (tierSignal !== null
          && (registry.isVisible(context.runId) || noSavedViewSelected)) {
        window.updateUserTierUI?.(tierSignal, true);
      }
    }
  }

  async function prepareWithRetry(payload, signal) {
    let result = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await fetch("/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal
      });
      const data = await window.App.readJson(response);
      result = { response, data };
      if (response.ok || !isUsageStorageBusy(data) || attempt === 3) return result;
      await new Promise(resolve => window.setTimeout(resolve, attempt * 350));
    }
    return result;
  }

  function incompleteMessage(completion) {
    return completion === "token_limit"
      ? "This answer stopped at the output limit; its end is missing."
      : "This answer was interrupted and is incomplete.";
  }

  function contextStreamRenderer(context, provider) {
    const RENDER_INTERVAL = 120;
    let timer = null;
    let lastRender = 0;

    function render() {
      timer = null;
      lastRender = Date.now();
      if (registry.isVisible(context.runId)) registry.renderVisible();
    }

    function scheduleRender() {
      if (!registry.isVisible(context.runId)) return;
      const elapsed = Date.now() - lastRender;
      if (elapsed >= RENDER_INTERVAL) render();
      else if (!timer) timer = window.setTimeout(render, RENDER_INTERVAL - elapsed);
    }

    return {
      append(chunk) {
        if (!runIsCurrent(context)) return;
        const result = context.modelResults[provider];
        result.status = "streaming";
        result.streamText += String(chunk || "");
        scheduleRender();
      },
      markReasoning() {
        if (!runIsCurrent(context)) return;
        const result = context.modelResults[provider];
        if (!result.streamText) result.status = "reasoning";
        scheduleRender();
      },
      stop() {
        if (timer) window.clearTimeout(timer);
        timer = null;
      }
    };
  }

  function persistenceOptions(context) {
    return {
      runId: context.runId,
      bookmarkId: context.bookmark.id,
      sources: context.evidenceSources.map(source => ({ ...source })),
      attachments: context.attachmentMeta.map(item => ({ ...item })),
      auth: context.auth
    };
  }

  async function runProvider(context, providerConfig, idToken, systemPrompt) {
    const result = context.modelResults[providerConfig.provider];
    const controller = new AbortController();
    context.controllers.providers.set(providerConfig.provider, controller);
    const abortProvider = () => controller.abort();
    context.controllers.query.signal.addEventListener("abort", abortProvider, { once: true });

    const payload = {
      question: context.question,
      deep_search: context.config.deepSearch,
      system_prompt: systemPrompt,
      mode: context.mode,
      run_mode: "compare",
      model: providerConfig.modelId,
      id_token: idToken,
      useOwnKeys: context.config.useOwnKeys,
      usage_run_key: context.usage.key
    };
    if (context.attachments.length) payload.attachments = context.attachments;
    if (context.config.useOwnKeys) payload.openrouter_key = context.credentials.openrouterKey || "";

    try {
      const response = await window.streamSSERequest(
        providerConfig.endpoint,
        payload,
        controller.signal,
        { delta: contextStreamRenderer(context, providerConfig.provider) }
      );
      if (!registry.isExecuting(context.runId) || !authIsCurrent(context) || result.status === "skipped") return;
      updateUsage(context, response.data || {});
      if (!response.ok) throw window.App.httpError(response, response.data || {}, "This model didn’t answer. Try again.");
      const data = response.data || {};
      if (!data.response) throw new Error(apiErrorMessage(data, "This model returned an empty answer."));

      const prepared = window.App.prepareResponseSourcesForEvidence
        ? window.App.prepareResponseSourcesForEvidence(data.response, data.sources || [], context.evidenceSources)
        : { markdown: data.response, sources: data.sources || [], evidenceSources: context.evidenceSources };
      context.evidenceSources = prepared.evidenceSources;
      // Typed completion state (R06). Partial text stays visible, labelled.
      // A token-limit answer still counts, marked as truncated; an
      // interrupted one is incomplete.
      const completion = typeof data.completion === "string" ? data.completion : "complete";
      const usable = completion === "complete" || completion === "token_limit";
      result.status = usable ? "complete" : "incomplete";
      result.completion = completion;
      result.text = prepared.markdown;
      result.streamText = prepared.markdown;
      result.sources = prepared.sources;
      result.rawSources = Array.isArray(data.sources) ? data.sources : [];
      result.error = completion === "complete" ? null : incompleteMessage(completion);
      context.progress.completedModels += 1;
      if (result.status === "complete") context.progress.successfulModels += 1;
      else context.progress.failedModels += 1;
      registry.update(context.runId, () => {});

      // Each finished answer is saved to the comparison's bookmark as it
      // arrives. An incomplete answer is never stored as if it were a
      // finished one (R06).
      if (authIsCurrent(context) && completion === "complete") {
        const promise = window.saveBookmark?.(
          context.question,
          result.text,
          providerConfig.provider,
          context.mode,
          "",
          { ...persistenceOptions(context), modelLabel: providerConfig.modelLabel || providerConfig.modelId }
        );
        if (promise?.catch) promise.catch(() => undefined);
      }
    } catch (error) {
      if (result.status === "skipped") return;
      if (isAbortError(error)) {
        if (context.status === "canceled") result.status = "canceled";
        return;
      }
      result.status = "error";
      // The panel names the model; the line says what happened in plain words.
      result.error = window.App.userError(error, { fallback: "This model didn’t answer. Try again." });
      context.progress.completedModels += 1;
      context.progress.failedModels += 1;
      registry.update(context.runId, () => {});
    } finally {
      context.controllers.query?.signal?.removeEventListener?.("abort", abortProvider);
      context.controllers.providers.delete(providerConfig.provider);
    }
  }

  async function releaseUnusedUsage(context, { allowAfterLogout = false } = {}) {
    if (!context?.usage?.key || !["new", "reserved", "consumed"].includes(context.usage.status)) return;
    const preparing = context.phase === "prepare";
    const uncertain = context.usage.status !== "new" || context.phase === "answers";
    if (uncertain && authIsCurrent(context)) window.App.tokenBudget?.markStale?.();
    const key = context.usage.key;
    context.usage.status = "released_local";
    try {
      const token = await context.auth.user?.getIdToken?.(false);
      if (!token || (!allowAfterLogout && !authIsCurrent(context))) return;
      // The stop can beat the /prepare transaction. Only a missing receipt
      // during preparation warrants another attempt with this same key.
      for (const delay of preparing ? [0, 350, 1500] : [0]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!allowAfterLogout && !authIsCurrent(context)) return;
        const response = await fetch("/usage/run/release", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id_token: token, usage_run_key: key }),
          keepalive: true
        });
        if (response.status !== 404) break;
      }
    } catch (_) { /* The hold expires even if the close request cannot reach the server. */ }
    if (!allowAfterLogout && (uncertain || preparing) && authIsCurrent(context)) {
      try { await window.refreshUsageData?.(); } catch (_) { /* The server decides on the next send. */ }
    }
  }

  function restoreComposerAfterUnsentRun(context) {
    const message = { text: context.metadata.draftQuestion ?? context.question, quote: context.metadata.quotedContext,
      files: markedDrafts.get(context) || (context.attachments || []).map(item => ({ ...item })) };
    window.App.composerDrafts?.giveBack(context, message);
  }

  function finishFailed(context, message, data = null) {
    if (!registry.isExecuting(context.runId)) return;
    // Refused for want of the consent: the next Send asks (ai-consent.js).
    window.App.aiConsent?.refused?.(unwrapApiError(data || {}));
    const failedBeforeFanout = context.phase === "prepare";
    context.phase = "failed";
    context.error = { code: "run_failed", message: String(message || "The answer failed.") };
    context.bookmark.status = "failed";
    if (isUsageLimit(data || {}, message)) {
      updateUsage(context, data || {});
      if (registry.isVisible(context.runId)) {
        window.App.usageLimit?.show?.({ data: data || {}, source: "run", phase: "prepare" });
      }
    }
    if (failedBeforeFanout) restoreComposerAfterUnsentRun(context);
    releaseUnusedUsage(context);
    clearSensitiveRunData(context);
    registry.setStatus(context.runId, "failed", context.error);
    trackAppEvent("app_query_completed", { status: "error", selected_models: context.progress.totalModels });
    window.App.trackAnswer?.(context, "failed");
  }

  async function executeRun(context) {
    const signal = context.controllers.query.signal;
    try {
      let idToken = null;
      try { idToken = await context.auth.user?.getIdToken?.(); } catch (_) {}
      if (!runIsCurrent(context)) return;
      if (!idToken) {
        finishFailed(context, "Your session has ended. Log in again to send your question.");
        return;
      }

      const preparePayload = {
        question: context.question,
        system_prompt: context.config.systemPrompt,
        deep_search: context.config.deepSearch,
        mode: context.mode,
        // Admission: the expected cost of a typical Compare run.
        run_mode: "compare",
        // The last booking releases the hold. A partial comparison also
        // sends a close request for models that could not start.
        operations: context.config.providers.length,
        useOwnKeys: context.config.useOwnKeys,
        id_token: idToken
      };
      if (context.usage.key) preparePayload.usage_run_key = context.usage.key;

      const prepared = await prepareWithRetry(preparePayload, signal);
      if (!runIsCurrent(context)) return;
      updateUsage(context, prepared.data || {});
      if (!prepared.response.ok && isUsageStorageBusy(prepared.data)) {
        finishFailed(context, apiErrorMessage(prepared.data, "The allowance service is busy right now. Try again in a moment."), prepared.data);
        if (registry.isVisible(context.runId)) window.App.usageLimit?.showTemporaryStorageBusy?.();
        return;
      }
      if (!prepared.response.ok && isUsageLimit(prepared.data)) {
        context.usage.status = prepared.data?.usage_run_status || context.usage.status;
        finishFailed(context, apiErrorMessage(prepared.data, "You’ve used today’s allowance."), prepared.data);
        return;
      }
      // Every /ask_* refuses the same: the question goes back into the box
      // and the next Send asks (finishFailed, App.aiConsent.refused).
      if (!prepared.response.ok && unwrapApiError(prepared.data).code === "ai_consent_required") {
        finishFailed(context, apiErrorMessage(prepared.data, "Agree to sending your questions to the AI providers first."),
          prepared.data);
        return;
      }
      const effectivePrompt = prepared.response.ok && prepared.data?.system_prompt
        ? prepared.data.system_prompt
        : context.config.systemPrompt;
      if (!runIsCurrent(context)) return;

      context.phase = "answers";
      context.metadata.unsent = false;
      markedDrafts.delete(context);
      window.App.composerDrafts?.save();
      registry.update(context.runId, () => {});
      await Promise.all(context.config.providers.map(provider => runProvider(context, provider, idToken, effectivePrompt)));
      if (!registry.isExecuting(context.runId)) return;
      context.controllers.query = null;

      const successes = Object.values(context.modelResults)
        .filter(result => result.status === "complete" && String(result.text || "").trim()).length;
      if (successes === 0) {
        window.App.reportCriticalError?.({
          type: "run_failed",
          phase: "model_fanout",
          message: "All selected model requests failed.",
          details: `${context.progress.totalModels} providers failed`
        });
        finishFailed(context, "All selected model requests failed.");
        return;
      }

      // A local refusal (e.g. 429) never made a billable claim. The other
      // bookings cannot tell the server that this comparison has ended.
      if (successes < context.progress.totalModels) releaseUnusedUsage(context);
      context.phase = "done";
      context.bookmark.status = "succeeded";
      clearSensitiveRunData(context);
      registry.setStatus(context.runId, "succeeded");
      trackAppEvent("app_query_completed", { status: "success", selected_models: context.progress.totalModels });
      window.App.trackAnswer?.(context, "ok");
    } catch (error) {
      if (isAbortError(error) || !registry.isExecuting(context.runId)) return;
      // Failed before the models were asked: the message went back into the
      // box (restoreComposerAfterUnsentRun), and the sentence says so.
      const message = window.App.userError(error, { context: context.phase === "prepare" ? "send" : undefined,
        fallback: "The answers couldn’t be completed. Try again." });
      finishFailed(context, message);
      if (registry.isVisible(context.runId)) window.App.showPopup?.(message);
    }
  }

  const ATTACH_TOTAL_BYTES = Number(document.getElementById("attachmentBar")?.dataset.compareBytes);

  function attachmentBytes(attachments) {
    return attachments
      .reduce((sum, item) => {
        const data = String(item.data || "");
        const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
        return sum + Math.floor(data.length * 3 / 4) - padding;
      }, 0);
  }

  // Reading throws where the browser blocks storage: no key is stored then.
  function storedKey(name) {
    try { return String(localStorage.getItem(name) || ""); } catch (_) { return ""; }
  }

  function validateOwnKeys(providers) {
    const required = new Set(providers.map(provider => provider.keyName));
    return Array.from(required).filter(keyName => !storedKey(keyName).trim());
  }

  function comparisonAttachment(item) {
    const meta = { name: item.name, mime: item.mime, size: item.size || 0 };
    window.App.attachments?.copyIdentity?.(item, meta);
    return meta;
  }

  function beginContext(question, draftQuestion, quotedContext) {
    // Reasoning switch; kept as config.deepSearch / deep_search on the wire.
    const deepSearch = document.getElementById("reasoningToggle")?.checked === true;
    const useOwnKeys = document.getElementById("useOwnKeysSwitch")?.checked === true;
    const attachments = window.getAttachmentsPayload?.() || [];
    if (window.App.attachments?.overLimit?.(attachments)) return null;
    const originals = window.pendingAttachments?.filter(file => !file.previewOnly && file.data);
    const attachmentMeta = attachments.map(comparisonAttachment);
    // Files are open to every account; they only need one.
    if (attachments.length && !window.auth?.currentUser) {
      window.App.askToLogIn?.("Log in to send files with your question.", { trigger: document.getElementById("sendButton"), source: "attachments" });
      return null;
    }
    // The browser has already reduced photos. A larger batch could exceed
    // the JSON body limit before the server even gets to shrink them.
    if (attachmentBytes(attachments) > ATTACH_TOTAL_BYTES) {
      window.App.showPopup?.("The attachments are too large together. The limit is 6 MB per question.");
      return null;
    }
    const providers = selectedProviders(attachments.length);
    if (providers.length < 2) {
      window.App.showPopup?.("Choose at least two compatible models. Remove the attachment or select another model.");
      return null;
    }

    if (useOwnKeys && validateOwnKeys(providers).length) {
      window.App.showPopup?.("Add your OpenRouter API key before sending.");
      return null;
    }

    const authUser = window.auth?.currentUser || null;
    if (!authUser) {
      window.App.askToLogIn?.("Log in to send your question.", { trigger: document.getElementById("sendButton"), source: "send" });
      return null;
    }

    const usage = createUsage(deepSearch, useOwnKeys);
    // agentMode/autoConsensus are the persisted run fields for "the
    // Consensus pipeline ran"; a Compare run never runs it.
    const config = {
      agentMode: false,
      autoConsensus: false,
      deepSearch,
      useOwnKeys,
      providers: providers.map(provider => ({ ...provider })),
      systemPrompt: currentSystemPrompt()
    };

    // A comparison is always a new chat of its own: it continues nothing,
    // also when a saved chat is open.
    let context;
    try {
      context = registry.create({
        question,
        mode: getActiveMode(),
        config,
        basis: null,
        followup: false,
        historyTurns: [],
        bookmarkId: "",
        bookmarkTitle: question,
        usage,
        attachments,
        attachmentMeta,
        // unsent: until the models are asked (composer-drafts.js).
        metadata: { unsent: true, draftQuestion, quotedContext }
      });
    } catch (error) {
      if (error?.code === "parallel_limit") {
        window.App.showPopup?.(error.message);
        trackAppEvent("app_query_blocked", { reason: error.code });
        return null;
      }
      throw error;
    }

    if (originals?.some(file => file.markup || file.passage)) markedDrafts.set(context, originals);
    context.bookmark.id = context.bookmark.id || bookmarkIdForRun(context.runId);
    context.credentials = Object.fromEntries(
      ["openrouterKey"].map(key => [key, storedKey(key)])
    );
    config.providers.forEach(provider => {
      context.modelResults[provider.provider] = {
        provider: provider.provider,
        modelId: provider.modelId,
        modelLabel: provider.modelLabel,
        boxId: provider.boxId,
        status: "pending",
        streamText: "",
        text: "",
        sources: [],
        rawSources: [],
        error: null
      };
    });
    context.progress.totalModels = config.providers.length;
    context.controllers.query = new AbortController();
    context.cancelHook = (reason) => {
      Object.values(context.modelResults).forEach(result => {
        if (["pending", "reasoning", "streaming"].includes(result.status)) {
          result.status = "canceled";
          result.error = "Request canceled.";
        }
      });
      context.bookmark.status = "canceled";
      if (context.phase === "prepare" && reason === "user" && authIsCurrent(context) && !context.bookmark.deleted) {
        restoreComposerAfterUnsentRun(context);
      }
      clearSensitiveRunData(context);
      releaseUnusedUsage(context, { allowAfterLogout: reason === "logout" });
    };

    registry.update(context.runId, () => {});
    registry.setStatus(context.runId, "running");
    return context;
  }

  function handComposerToRun(context) {
    window.App.clearQuestionDraft?.();
    const input = document.getElementById("questionInput");
    if (input) {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      window.syncDemoChipState?.();
    }
    window.App.quote?.clear?.();
    // A read started during consent is still for the next draft.
    const originals = window.pendingAttachments?.filter(file => !file.previewOnly && file.data);
    window.App.composerDrafts?.sending?.(context, originals);
    const sentAttachments = window.App.attachments?.detachForMessage?.(originals) || context.attachmentMeta;
    context.attachmentMeta = sentAttachments.map(comparisonAttachment);
    window.App.composer?.collapse?.({ force: true });
    registry.renderVisible();
    // This is tied to the user's send gesture. Background projections never
    // invoke it, so a late run cannot steal the reader's scroll position.
    window.App.revealSentMessage?.();
  }

  // A chosen chat that still loads (firebase.js openBookmark) has the field
  // already, while the registry holds the chat before: Send waits until the
  // screen is decided. Nothing goes out when the chat does not come, or when
  // the draft changed meanwhile: it stays in the field.
  let awaitingChat = false;
  async function chatOpened() {
    if (!registry.opening()) return true;
    if (awaitingChat) return false;
    awaitingChat = true;
    const words = () => document.getElementById("questionInput")?.value || "";
    const sent = words();
    const sameDraft = window.App.composerDrafts?.guardSend?.({ restoring: Boolean(window.App.draftFiles?.restoring) });
    try {
      // An answer that runs in that chat takes words; an empty Send never
      // becomes its Stop.
      return await registry.whenOpened() && words() === sent && sameDraft?.() !== false
        && (!isRunActive() || Boolean(window.App.agentChat?.steering?.()));
    } finally {
      awaitingChat = false;
    }
  }

  // A file still being read belongs to this draft: the message waits for it
  // and goes by itself, as it stood when Send was pressed. Words written
  // behind it meanwhile belong to the next one, a file taken out stays out.
  // Not without a file that did not make it, nor once the chat is another or
  // the message itself was changed, which is said.
  const CHANGED = "You changed the message, so it has not gone out yet. Send it when it is ready.";
  let readingFiles = false, pressed = "";
  async function filesRead() {
    const notice = window.App.composerNotice;
    // Sent again, this is no longer so.
    if (notice?.current?.() === CHANGED) notice.clear();
    if (!window.App.attachments?.isImporting?.()) return true;
    if (readingFiles) return false;
    readingFiles = true;
    const input = document.getElementById("questionInput");
    pressed = input?.value || "";
    const chosen = registry.intent(), same = window.App.composerDrafts?.guardSend?.({ files: false });
    const changed = Promise.withResolvers();
    const edited = () => { if (!input.value.startsWith(pressed)) changed.resolve(false); };
    input?.addEventListener("input", edited);
    // Only a wait somebody notices says what it is for.
    let said = "";
    const timer = setTimeout(() => {
      notice?.show("Goes out as soon as the files are ready.", { tone: "info", for: document.getElementById("sendButton") });
      said = notice?.current?.();
    }, 400);
    window.updateQuestionInputAccess?.();
    try {
      if (!(await Promise.race([window.App.attachments.imported(), changed.promise])) || chosen !== registry.intent()
          || (input && !input.value.startsWith(pressed))) {
        if (chosen === registry.intent() && input?.value.trim() && !input.value.startsWith(pressed)) {
          notice?.show(CHANGED, { tone: "info", for: document.getElementById("sendButton"), duration: 8000 });
          said = "";
        }
        return false;
      }
      if (input && input.value !== pressed) stepAside(input, pressed);
      if (same?.(pressed) !== false) return true;
      wordsBack();
      return false;
    } finally {
      clearTimeout(timer);
      if (said && said === notice.current()) notice.clear();
      input?.removeEventListener("input", edited);
      readingFiles = false;
      window.updateQuestionInputAccess?.();
    }
  }
  // The words behind the message leave the field to it, and are back once it
  // is gone, or where it did not go after all (wordsBack).
  let aside = null;
  function stepAside(input, pressed) {
    wordsBack();
    const gone = () => { if (!input.value) setTimeout(wordsBack); };
    aside = { input, pressed, gone, rest: input.value.slice(pressed.length), user: window.auth?.currentUser };
    input.value = pressed;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.addEventListener("input", gone);
  }
  function wordsBack() {
    if (!aside) return;
    const { input, pressed, gone, rest, user } = aside;
    aside = null;
    input.removeEventListener("input", gone);
    if (user !== window.auth?.currentUser) return;
    const whole = Boolean(pressed) && input.value === pressed;
    input.value = whole ? pressed + rest : rest.trimStart() + input.value;
    input.setSelectionRange?.(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  window.App.wordsBack = wordsBack;
  window.App.filesRead = filesRead;
  window.App.sendWaits = () => readingFiles;
  // A picture taken out meanwhile takes its "[Image 2]" along (attachments.js).
  window.App.repress = change => { pressed = change(pressed); };

  // What the field holds, "" for nothing: two sends of the same are one gesture.
  function heldMessage() {
    const words = (document.getElementById("questionInput")?.value || "").trim();
    const quote = window.App.quote?.snapshot?.() || "";
    const files = (window.pendingAttachments || []).map(file => file.name);
    return words || quote || files.length ? JSON.stringify([words, quote, files]) : "";
  }

  // When words last went into a running response.
  let steeredAt = 0;
  // `unasked`: a waiting message goes out by itself (agent-chat.js flushQueue).
  window.sendQuestion = async function (options) {
    try { await sendHeld(options); }
    finally { wordsBack(); }
  };

  async function sendHeld({ unasked = false } = {}) {
    const shown = window.App.connect?.devices?.();
    if (window.App.dictation?.busy()) return;
    // Sent here, so here is where the reader stays: a chat clicked before and
    // still asked for (openBookmark) no longer takes the screen.
    if (!unasked && !registry.opening()) registry.stay();
    if (!(await chatOpened())) return;
    // Asked for a yes, the reader may have gone elsewhere: nothing is sent there.
    const chosen = registry.intent();
    // Where the composer stands, read before the send writes anything
    // (app-core.js glideComposer).
    window.App.anchorGlide?.();
    // The field below a project's list is that of the chat behind it (project-page.js): the message shows the chat.
    if (!unasked && heldMessage() && document.body.classList.contains("is-project-view") && !window.App.projectPage?.show()) {
      window.App.toast({ message: window.App.t("Message not sent. Your text is in the input field."), tone: "error" });
      return;
    }
    const visible = registry.visible();
    if (visible && registry.isExecuting(visible.runId)) {
      // Words in the field: Send hands them to the running response or its
      // queue (agent-chat.js steer); an empty field means Stop.
      if (window.App.agentChat?.steering?.()) {
        steeredAt = Date.now();
        await window.App.agentChat.steer({ shown });
        return;
      }
      // The second click of a double click on Send is no Stop.
      if (Date.now() - Math.max(visible.startedAt, steeredAt) < 450) return;
      registry.cancel(visible.runId, "user");
      trackAppEvent("app_query_canceled");
      return;
    }
    // After a reload the draft's files may still be on their way into the tray.
    const restoring = window.App.draftFiles?.restoring;
    if (restoring) {
      const same = window.App.composerDrafts?.guardSend?.({ restoring: true });
      await restoring;
      if (chosen !== registry.intent() || registry.visible() !== visible || same?.() === false) return;
    }
    if (!(await filesRead()) || registry.visible() !== visible) return;
    // Models or access still load: the press waits instead of getting lost.
    if (!unasked && window.App.earlySend?.hold?.()) return;
    if (!unasked && !registry.claimStartAction(heldMessage())) return;
    // A guest's question is kept and the sign-in opens; it is sent once the
    // session can run it (composer-invite.js).
    if (window.App.composerInvite?.sendAsGuest?.()) return;

    const sameDraft = window.App.composerDrafts?.guardSend?.();
    if (window.App.agentChat?.isSelected?.()) {
      if (window.updateQuestionInputAccess && !window.updateQuestionInputAccess()) return;
      if (window.validateInputText && !window.validateInputText()) return;
      // The account's first question asks once where it goes (ai-consent.js).
      const own = window.App.connect?.composer?.()?.plan;
      if (window.App.aiConsent && !(await window.App.aiConsent.ensure({ plan: own === "auto" ? window.App.connect.automatic.labels(window.App.connect.automatic.providers(window.App.agentChat.pick().device_id)) : own ? window.App.connect.PROVIDERS[own].name : "" }))) return;
      if (chosen !== registry.intent() || sameDraft?.() === false) return;
      // A Compare refusal still on screen was about the question that goes
      // now; an Agent run says its own refusal in its answer.
      window.App.usageLimit?.hide?.();
      await window.App.agentChat.send(null, { shown });
      return;
    }

    const selectedCount = window.App.getSelectedModelCount?.() || 0;
    if (selectedCount < 2) {
      window.updateQuestionInputAccess?.();
      trackAppEvent("app_query_blocked", { reason: "minimum_models", selected_models: selectedCount });
      return;
    }
    if (window.updateQuestionInputAccess && !window.updateQuestionInputAccess()) return;
    if (window.validateInputText && !window.validateInputText()) return;

    const draftQuestion = document.getElementById("questionInput")?.value || "";
    const quotedContext = window.App.quote?.snapshot?.() ?? window.App.quote?.text?.() ?? "";
    // Files without words go out under their names, as in Agent (attachments.js messageText).
    const question = String(window.App.quote?.compose?.(draftQuestion) ?? draftQuestion).trim()
      || window.App.attachments?.messageText?.() || "";
    if (!question) return;

    if (isDemoQuery(question) && !registry.getSelectedConversationBasis()) {
      window.App.state.set("lastQuestion", question, "run");
      await window.runDemoFlow?.(question);
      return;
    }

    const useOwnKeys = document.getElementById("useOwnKeysSwitch")?.checked === true;
    const deepThink = document.getElementById("reasoningToggle")?.checked === true;
    const runMode = deepThink ? "deep_think" : "compare";
    if (window.App.usageLimit?.blockIfExhausted?.({ useOwnKeys, deepThink, mode: runMode, source: "send" })) {
      trackAppEvent("app_query_blocked", { reason: "usage_limit" });
      return;
    }
    window.App.usageLimit?.hide?.();
    if (window.App.aiConsent && !(await window.App.aiConsent.ensure())) return;
    if (chosen !== registry.intent() || sameDraft?.() === false) return;

    const context = beginContext(String(question).trim(), draftQuestion, quotedContext);
    if (!context) return;
    handComposerToRun(context);
    trackAppEvent("app_query_started", {
      mode: context.mode,
      selected_models: context.progress.totalModels,
      custom_credentials: context.config.useOwnKeys,
      logged_in: true
    });
    window.App.trackAsk?.(context);
    await executeRun(context);
  }

  window.cancelCurrentQuery = function (runId = null) {
    const target = runId || registry.visible()?.runId;
    if (!target) return false;
    const context = registry.get(target);
    if (!context || !registry.isExecuting(target)) return false;
    if (!["prepare", "answers"].includes(context.phase)) return false;
    const canceled = registry.cancel(target, "user");
    if (canceled) trackAppEvent("app_query_canceled");
    return canceled;
  };

  window.isQueryRequestRunning = function (runId = null) {
    const context = registry.get(runId || onScreen()?.runId);
    return Boolean(context && registry.isExecuting(context.runId) && ["prepare", "answers"].includes(context.phase));
  };

  // The run the page shows: none while another chat loads over it.
  function onScreen() {
    return registry.opening() ? null : registry.visible();
  }

  function isRunActive() {
    const context = onScreen();
    return Boolean(context && registry.isExecuting(context.runId));
  }

  function setSendButtonRunning(running) {
    const button = document.getElementById("sendButton");
    if (!button) return;
    // Text typed while an Agent response runs: Send, not Stop (agent-chat.js).
    const steer = running ? window.App.agentChat?.steering?.() : null;
    const stop = running && !steer;
    const state = stop ? "stop" : "send";
    // Keep both glyphs in the button. A streaming update should not rebuild
    // the touch target or restart its feedback under the user's finger.
    if (button.dataset.icon !== state) button.dataset.icon = state;
    button.classList.toggle("is-cancel-action", stop);
    if (!running && window.updateQuestionInputAccess) {
      window.updateQuestionInputAccess();
      return;
    }
    if (button.disabled) button.disabled = false;
    if (button.getAttribute("aria-disabled") !== "false") button.setAttribute("aria-disabled", "false");
    const title = window.App.t(steer ? steer.title : running ? "Stop answer" : "Send question");
    if (button.title !== title) button.title = title;
    if (button.getAttribute("aria-label") !== title) button.setAttribute("aria-label", title);
  }

  function syncSendButtonRunning() {
    setSendButtonRunning(isRunActive());
  }
  window.addEventListener("consensio:run-registry-change", event => {
    if (["opening", "opening-failed"].includes(event.detail?.type)) syncSendButtonRunning();
  });

  // The finger feels the press (the native shell's App.haptic; a browser
  // has none): firm for a message that goes out, light for a stop. Read
  // before the click changes the button.
  document.addEventListener("click", event => {
    const button = event.target?.closest?.("#sendButton");
    if (!button || button.disabled || window.App.nativeChat?.submitting()) return;
    window.App.haptic?.(button.classList.contains("is-cancel-action") ? "light" : "medium");
  }, true);

  window.isRunActive = isRunActive;
  window.App.syncSendButtonRunning = syncSendButtonRunning;
})();
