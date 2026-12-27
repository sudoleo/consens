/**
 * Import memories (#memoryImportDialog): pasted text, or the note of the old
 * profile, becomes a checklist of proposed memories; what the reader keeps
 * is saved as ONE change with one Undo.
 *
 *   paste    the text and where it is from (or nothing: the note is read
 *            on the server and counts as the reader's own notes)
 *   reading  POST /api/my/memory/import/preview -- a model reads it, which
 *            takes a while; Cancel stops waiting
 *   choose   each proposal with a box and its group; what was left out
 *            (already saved, looked like a secret) and the room left
 *   save     POST /api/my/memory/import against the revisions the preview
 *            read, so a list or note changed since meets an honest 409;
 *            each memory keeps where it came from (`imported_from`)
 *
 * App.memoryImport.open({ source: "text" | "note", opener }).
 */
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const PROMPT = "List everything you remember about me, one fact per line.";
  // Where pasted text is from (agent_memory.IMPORTED_FROM); the choice stays
  // for the next import of this visit, which is likely from the same place.
  const FROM = ["chat_assistant", "claude_code", "codex", "notes"];
  // From this many suggestions on, the sheet says how full memory will be.
  const LARGE_IMPORT = 10;

  const state = {
    source: "text",
    from: FROM[0],
    importedFrom: null, // what the preview was made with, sent again with the picks
    step: "paste",
    proposals: [],     // { text, group, keep, error }
    skipped: { duplicates: 0, secrets: 0 },
    room: 0,
    expectedRevision: null,
    expectedMemoryRevision: null,
    controller: null,
    saving: false,
    opener: null,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function dialog() {
    return $("memoryImportDialog");
  }

  function message(error, fallback) {
    // The import's own refusals carry a sentence written for this reader.
    if (error?.code && error.serverMessage && error.status < 500) return error.serverMessage;
    if (error?.code === "import_unavailable" && error.serverMessage) return error.serverMessage;
    return App.userError(error, { fallback });
  }

  function maxChars() {
    return Number(App.userMemory?.snapshot?.().limits?.import_chars) || 24000;
  }

  // A step of another height: the open sheet takes it in one soft move from
  // its top edge instead of a jump. The new height is read on the next frame
  // (before it is drawn), so what a step fills in right after it is shown
  // (renderChoices) counts.
  const resize = { pending: false, from: 0, motion: null };

  function resizeSheet(sheet) {
    if (!sheet || !dialog()?.open || resize.pending || (App.motion?.reduced?.() ?? false) || typeof sheet.animate !== "function") return;
    resize.pending = true;
    resize.from = sheet.offsetHeight;
    resize.motion?.cancel();
    requestAnimationFrame(() => {
      resize.pending = false;
      const to = sheet.offsetHeight;
      if (Math.abs(to - resize.from) < 1) return;
      const motion = sheet.animate([{ height: `${resize.from}px` }, { height: `${to}px` }], {
        duration: App.motion?.ms?.("state") ?? 200,
        easing: App.motion?.ease?.("standard") ?? "ease",
      });
      resize.motion = motion;
      motion.onfinish = motion.oncancel = () => { if (resize.motion === motion) resize.motion = null; };
    });
  }

  function setStep(step) {
    state.step = step;
    const sheet = dialog()?.querySelector(".memory-sheet");
    resizeSheet(sheet);
    if (sheet) sheet.dataset.step = step;
    dialog()?.querySelectorAll("[data-step-panel]").forEach(panel => {
      panel.hidden = panel.dataset.stepPanel !== step;
    });
    syncActions();
  }

  function selected() {
    return state.proposals.filter(proposal => proposal.keep);
  }

  function syncActions() {
    const next = $("memoryImportNext"), back = $("memoryImportBack");
    if (!next || !back) return;
    next.hidden = false;
    next.classList.remove("is-busy");
    if (state.step === "paste") {
      const text = $("memoryImportText")?.value || "";
      next.textContent = "Continue";
      next.disabled = !text.trim() || text.length > maxChars();
      back.textContent = "Cancel";
    } else if (state.step === "reading") {
      next.textContent = "Reading…";
      next.disabled = true;
      next.classList.add("is-busy");
      back.textContent = "Cancel";
    } else {
      const count = selected().length;
      if (!state.proposals.length) {
        next.textContent = "Done";
        next.disabled = false;
      } else {
        next.textContent = state.saving ? "Adding…" : count === 1 ? "Add 1 memory"
          : App.t("Add {count} memories", { count });
        next.disabled = state.saving || !count || count > state.room;
        next.classList.toggle("is-busy", state.saving);
      }
      back.textContent = state.source === "note" ? "Cancel" : "Back";
      back.disabled = state.saving;
    }
  }

  function syncCount() {
    const field = $("memoryImportText"), count = $("memoryImportCount"), error = $("memoryImportError");
    if (!field || !count) return;
    const max = maxChars(), used = field.value.length;
    count.textContent = used >= max * 0.8 ? `${App.format.number(used)}/${App.format.number(max)}` : "";
    count.dataset.full = used > max ? "true" : "";
    if (used > max && error) {
      const limit = App.format.number(max);
      error.textContent = `Paste at most ${limit} characters at a time.`;
    } else if (error && error.dataset.kind === "length") {
      error.textContent = "";
    }
    if (error) error.dataset.kind = used > max ? "length" : "";
    syncActions();
  }

  function setError(id, text) {
    const node = $(id);
    if (node) node.textContent = text || "";
  }

  // --- Reading -------------------------------------------------------------------

  async function preview({ consentAsked = false } = {}) {
    if (!App.userMemory?.request) return;
    const text = $("memoryImportText")?.value || "";
    if (state.source === "text" && !text.trim()) return;
    setError("memoryImportError", "");
    if (!(await (App.aiConsent?.ensure?.() ?? true))) {
      setError("memoryImportError", "consens.io needs your agreement before a model may read this text.");
      if (state.source === "note") close();
      return;
    }
    state.controller?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    state.controller = controller;
    setStep("reading");
    // Continue waits now; the focus goes to the way out.
    $("memoryImportBack")?.focus({ preventScroll: true });
    state.importedFrom = state.source === "note" ? "notes" : state.from;
    try {
      const body = state.source === "note" ? { source: "note" } : { text, imported_from: state.from };
      const result = await App.userMemory.request("POST", body, "/api/my/memory/import/preview",
        controller ? { signal: controller.signal } : {});
      if (state.controller !== controller) return;
      state.controller = null;
      receivePreview(result);
    } catch (error) {
      if (state.controller !== controller) return;
      state.controller = null;
      if (error?.name === "AbortError") return;
      if (!consentAsked && App.aiConsent?.refused?.(error?.data || error)) {
        setStep(state.source === "note" ? "reading" : "paste");
        preview({ consentAsked: true });
        return;
      }
      const words = message(error, "Your text couldn’t be read. Try again.");
      if (state.source === "note") {
        // Nothing to paste: say it where the choice would have been.
        state.proposals = [];
        setStep("choose");
        renderChoices();
        setError("memoryImportSummary", words);
        if (error?.code === "no_note") App.userMemory.load(true, { keepDraft: true, quiet: true });
        return;
      }
      setStep("paste");
      setError("memoryImportError", words);
      $("memoryImportText")?.focus({ preventScroll: true });
    }
  }

  function cleanGroup(group) {
    return App.userMemory?.groups?.includes(group) ? group : null;
  }

  function receivePreview(result) {
    const proposals = Array.isArray(result?.proposals) ? result.proposals : [];
    state.room = Number.isInteger(result?.room) ? result.room : (App.userMemory.snapshot().limits.items || 100);
    state.skipped = {
      duplicates: Number(result?.skipped?.duplicates) || 0,
      secrets: Number(result?.skipped?.secrets) || 0,
    };
    const snapshot = App.userMemory.snapshot();
    state.expectedRevision = Number.isInteger(result?.items_revision) ? result.items_revision : snapshot.itemsRevision;
    state.expectedMemoryRevision = Number.isInteger(result?.memory_revision) ? result.memory_revision : snapshot.revision;
    // What fits is ticked; the rest waits for one to be unticked.
    state.proposals = proposals
      .filter(proposal => proposal && typeof proposal.text === "string" && proposal.text.trim())
      .map((proposal, index) => ({ text: proposal.text.trim(), group: cleanGroup(proposal.group), keep: index < state.room, error: "" }));
    setStep("choose");
    renderChoices();
    const first = $("memoryImportList")?.querySelector("input");
    (first || $("memoryImportNext"))?.focus({ preventScroll: true });
  }

  // --- Choosing -----------------------------------------------------------------

  function summaryLines() {
    const lines = [];
    const count = state.proposals.length;
    if (!count) {
      lines.push(state.skipped.duplicates || state.skipped.secrets
        ? "Nothing new to add."
        : "No memories found in this text.");
    } else if (count > state.room) {
      lines.push(state.room === 0 ? "Memory is full. Delete some memories before you import."
        : state.room === 1 ? "There is room for 1 more memory. Choose the one to keep."
          : App.t("There is room for {room} more memories. Choose the ones to keep.", { room: state.room }));
    } else {
      lines.push(count === 1 ? "1 suggestion. Untick it if you don’t want it, or change its group."
        : App.t("{count} suggestions. Untick any you don’t want and change a group if it’s wrong.", { count }));
    }
    const { duplicates, secrets } = state.skipped;
    if (duplicates) {
      lines.push(duplicates === 1 ? "1 was already in your memory."
        : App.t("{count} were already in your memory.", { count: duplicates }));
    }
    if (secrets) {
      lines.push(secrets === 1 ? "1 passage that looks like a password or key was left out."
        : App.t("{count} passages that look like passwords or keys were left out.", { count: secrets }));
    }
    return lines;
  }

  function groupSelect(proposal, index) {
    const wrap = document.createElement("span");
    wrap.className = "settings-select";
    const select = document.createElement("select");
    select.className = "memory-proposal-group";
    wrap.append(select);
    select.setAttribute("aria-label", "Group");
    [...(App.userMemory?.groups || []), null].forEach(group => {
      const option = document.createElement("option");
      option.value = group || "";
      option.textContent = App.userMemory.groupTitle(group);
      option.selected = (proposal.group || "") === (group || "");
      select.append(option);
    });
    select.addEventListener("change", () => {
      state.proposals[index].group = select.value || null;
      state.proposals[index].error = "";
      row(index)?.classList.remove("is-invalid");
    });
    return wrap;
  }

  function row(index) {
    return $("memoryImportList")?.children[index] || null;
  }

  function renderChoices() {
    const summary = $("memoryImportSummary");
    if (summary) {
      summary.replaceChildren(...summaryLines().map(line => {
        const node = document.createElement("span");
        node.textContent = line;
        return node;
      }));
    }
    const list = $("memoryImportList");
    if (list) {
      list.hidden = !state.proposals.length;
      list.replaceChildren(...state.proposals.map((proposal, index) => {
        const item = document.createElement("li");
        item.className = "memory-proposal";
        item.classList.toggle("is-off", !proposal.keep);
        item.classList.toggle("is-invalid", Boolean(proposal.error));
        const label = document.createElement("label");
        label.className = "memory-proposal-pick";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = proposal.keep;
        const text = document.createElement("span");
        text.className = "memory-proposal-text";
        text.textContent = proposal.text;
        text.setAttribute("data-i18n-skip", "");
        label.append(box, text);
        box.addEventListener("change", () => {
          state.proposals[index].keep = box.checked;
          item.classList.toggle("is-off", !box.checked);
          syncLimit();
          syncActions();
        });
        item.append(label, groupSelect(proposal, index));
        if (proposal.error) {
          const error = document.createElement("p");
          error.className = "memory-proposal-error";
          error.textContent = proposal.error;
          item.append(error);
        }
        return item;
      }));
    }
    const noteLine = $("memoryImportNoteLine");
    if (noteLine) noteLine.hidden = state.source !== "note" || !state.proposals.length;
    syncLimit();
    syncActions();
  }

  // A large import says what it does to the whole: every memory goes along
  // with every question. Shown for the import, not per tick, so the line
  // does not come and go while the reader picks; its numbers follow the picks.
  function syncTotal() {
    const line = $("memoryImportTotal");
    if (!line) return;
    const count = selected().length;
    const max = App.userMemory?.snapshot?.().limits?.items || 100;
    line.hidden = state.proposals.length < LARGE_IMPORT || !count;
    if (line.hidden) return;
    const total = Math.min(max, max - state.room + count);
    line.textContent = count === 1
      ? App.t("After adding this one, you’ll have {total} of {max} memories. Each one goes along with every question.", { total, max })
      : App.t("After adding these {count}, you’ll have {total} of {max} memories. Each one goes along with every question.", { count, total, max });
  }

  // With less room than proposals, a box that is not ticked waits until
  // another one is unticked.
  function syncLimit() {
    const full = selected().length >= state.room;
    $("memoryImportList")?.querySelectorAll("input[type='checkbox']").forEach((box, index) => {
      box.disabled = state.saving || (!state.proposals[index]?.keep && full);
    });
    syncTotal();
  }

  // --- Saving -------------------------------------------------------------------

  async function commit() {
    const picks = selected();
    if (!picks.length || state.saving) return;
    state.saving = true;
    setError("memoryImportCommitError", "");
    state.proposals.forEach(proposal => { proposal.error = ""; });
    renderChoices();
    const note = state.source === "note";
    const body = {
      items: picks.map(proposal => ({ text: proposal.text, group: proposal.group })),
      expected_revision: state.expectedRevision ?? 0,
      clear_note: note,
      imported_from: state.importedFrom || (note ? "notes" : state.from),
    };
    if (note) body.expected_memory_revision = state.expectedMemoryRevision ?? 0;
    try {
      const result = await App.userMemory.request("POST", body, "/api/my/memory/import");
      state.saving = false;
      await App.userMemory.accept(result);
      if (result?.items_stale || (result?.note_cleared && !result?.memory)) {
        await App.userMemory.load(true, { keepDraft: true, quiet: true });
      }
      finish(result, picks.length);
    } catch (error) {
      state.saving = false;
      refused(error, picks);
    } finally {
      state.saving = false;
      if (state.step === "choose") renderChoices();
    }
  }

  function refused(error, picks) {
    const data = error?.data || {};
    if (error?.status === 409 && error.code === "revision_conflict") {
      App.userMemory.reload?.();
      const noteChanged = state.source === "note" && Number.isInteger(data.memory_revision)
        && data.memory_revision !== state.expectedMemoryRevision;
      if (Number.isInteger(data.items_revision)) state.expectedRevision = data.items_revision;
      if (noteChanged) {
        setError("memoryImportCommitError", "Your note changed in the meantime. Close this and turn it into memories again to see what it says now.");
        state.proposals = [];
        return;
      }
      if (Number.isInteger(data.memory_revision)) state.expectedMemoryRevision = data.memory_revision;
      setError("memoryImportCommitError", "Your memory changed while you were choosing. Check your picks and add them again.");
      return;
    }
    if (error?.status === 422 && Number.isInteger(data.index) && picks[data.index]) {
      picks[data.index].error = message(error, "This one can’t be saved.");
      picks[data.index].keep = data.code !== "sensitive_secret" && picks[data.index].keep;
      setError("memoryImportCommitError", "One suggestion can’t be saved. It is marked below.");
      return;
    }
    if (error?.code === "memory_full") {
      setError("memoryImportCommitError", "Memory is full. Untick some suggestions, or delete memories first.");
      return;
    }
    setError("memoryImportCommitError", message(error, "The memories couldn’t be added. Try again."));
  }

  function finish(result, count) {
    const changeId = result?.change_id || null;
    const note = Boolean(result?.note_cleared);
    close();
    if (result?.result === "unchanged" || !changeId) {
      App.toast?.({ message: "Nothing new: everything you picked was already saved.", key: "memory-imported" });
      return;
    }
    App.toast?.({
      message: count === 1 ? "1 memory imported" : App.t("{count} memories imported", { count }),
      key: "memory-imported",
      action: {
        label: "Undo",
        onAction: async handle => {
          try {
            const restored = await App.userMemory.request("POST", null, `/api/my/memory/changes/${encodeURIComponent(changeId)}/undo`);
            await App.userMemory.accept(restored);
            // The undo answers without the profile: read it for the note.
            if (note) await App.userMemory.load(true, { keepDraft: true, quiet: true });
            handle.update({ message: "Import undone", action: null });
          } catch (error) {
            handle.update({ message: App.userError(error, { fallback: "The import couldn’t be undone. Try again." }), tone: "error", action: null });
          }
        },
      },
    });
    App.trackAppEvent?.("app_memory_imported", { count, source: state.source, from: state.importedFrom });
  }

  // --- Where the text is from --------------------------------------------------
  // A segmented choice (the Connect sheet's material): one radio in the tab
  // order, arrows move and pick. Its parts are as wide as their names, so
  // the thumb is measured onto the picked one rather than a fixed share.

  function fromButtons() {
    return Array.from(document.querySelectorAll("#memoryImportFrom [role='radio']"));
  }

  function placeThumb() {
    const group = $("memoryImportFrom");
    const picked = group?.querySelector("[aria-checked='true']");
    if (!group || !picked?.offsetWidth) return;
    group.style.setProperty("--thumb-x", `${picked.offsetLeft}px`);
    group.style.setProperty("--thumb-width", `${picked.offsetWidth}px`);
    group.dataset.measured = "true";
  }

  function pickFrom(from) {
    from = FROM.includes(from) ? from : FROM[0];
    // Another tip may take another number of lines: the sheet glides to it.
    if (from !== state.from) resizeSheet(dialog()?.querySelector(".memory-sheet"));
    state.from = from;
    fromButtons().forEach(button => {
      const on = button.dataset.from === state.from;
      button.setAttribute("aria-checked", on ? "true" : "false");
      button.tabIndex = on ? 0 : -1;
    });
    const tip = $("memoryImportTip");
    if (tip) {
      tip.dataset.from = state.from;
      tip.querySelectorAll("[data-tip]").forEach(line => { line.hidden = line.dataset.tip !== state.from; });
    }
    const copy = $("memoryImportPromptCopy");
    if (copy) copy.hidden = state.from !== "chat_assistant";
    placeThumb();
  }

  // --- The sheet ----------------------------------------------------------------

  function reset(source) {
    state.controller?.abort();
    Object.assign(state, {
      source, proposals: [], skipped: { duplicates: 0, secrets: 0 }, room: 0,
      expectedRevision: null, expectedMemoryRevision: null, controller: null, saving: false, importedFrom: null,
    });
    const note = source === "note";
    const title = $("memoryImportTitle"), lead = $("memoryImportLead");
    if (title) title.textContent = note ? "Turn your note into memories" : "Import memories";
    if (lead) {
      lead.textContent = note
        ? "consens.io reads your earlier note and suggests memories. You choose which to keep; the note goes once they are saved."
        : "Paste what another assistant remembers about you, or notes about yourself. consens.io suggests memories, and you choose which to keep.";
    }
    ["memoryImportError", "memoryImportCommitError", "memoryImportSummary"].forEach(id => setError(id, ""));
    $("memoryImportList")?.replaceChildren();
    const total = $("memoryImportTotal");
    if (total) total.hidden = true;
    pickFrom(state.from);
  }

  function open({ source = "text", opener = null } = {}) {
    const element = dialog();
    if (!element || !App.modalDialog || !window.auth?.currentUser) return false;
    reset(source === "note" ? "note" : "text");
    state.opener = opener;
    if (state.source === "note") {
      setStep("reading");
    } else {
      setStep("paste");
      syncCount();
    }
    const opened = App.modalDialog.open(element, {
      opener,
      focus: () => (state.source === "note" ? $("memoryImportBack") : $("memoryImportText")),
    });
    placeThumb();
    if (state.source === "note") preview();
    return opened;
  }

  function close() {
    state.controller?.abort();
    state.controller = null;
    const element = dialog();
    if (element && App.modalDialog?.isOpen(element)) App.modalDialog.close(element);
  }

  // Focus goes back where the import was opened; a note that is gone
  // hands it to the import row.
  function afterClose() {
    state.controller?.abort();
    state.controller = null;
    const opener = state.opener;
    state.opener = null;
    if (opener && (!opener.isConnected || opener.closest("[hidden]"))) {
      requestAnimationFrame(() => $("memoryImportButton")?.focus({ preventScroll: true }));
    }
  }

  function bind() {
    const element = dialog();
    if (!element || element.dataset.bound) return;
    element.dataset.bound = "true";
    App.modalDialog?.bind(element, { onClose: afterClose });
    $("memoryImportClose")?.addEventListener("click", close);
    $("memoryImportText")?.addEventListener("input", syncCount);
    $("memoryImportText")?.addEventListener("keydown", event => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || App.isComposingKey(event)) return;
      event.preventDefault();
      if (!$("memoryImportNext")?.disabled) preview();
    });
    $("memoryImportPromptCopy")?.addEventListener("click", event =>
      App.copyText(App.t(PROMPT), event.currentTarget));
    const buttons = fromButtons();
    buttons.forEach((button, index) => {
      button.addEventListener("click", () => pickFrom(button.dataset.from));
      button.addEventListener("keydown", event => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -index, End: buttons.length - 1 - index }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        const next = buttons[(index + step + buttons.length) % buttons.length];
        pickFrom(next.dataset.from);
        next.focus();
      });
    });
    // The parts change width with the sheet (a phone turned) and once the
    // German names are in, which leaves the track as wide as it was.
    if (typeof ResizeObserver === "function" && buttons.length) {
      const watcher = new ResizeObserver(placeThumb);
      buttons.forEach(button => watcher.observe(button));
    }
    $("memoryImportNext")?.addEventListener("click", () => {
      if (state.step === "paste") preview();
      else if (state.step === "choose") {
        if (state.proposals.length) commit();
        else close();
      }
    });
    $("memoryImportBack")?.addEventListener("click", () => {
      if (state.step === "reading") {
        state.controller?.abort();
        state.controller = null;
        if (state.source === "note") { close(); return; }
        setStep("paste");
        $("memoryImportText")?.focus({ preventScroll: true });
      } else if (state.step === "choose" && state.source === "text") {
        setStep("paste");
        $("memoryImportText")?.focus({ preventScroll: true });
      } else close();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();

  App.memoryImport = { open, close };
})();
