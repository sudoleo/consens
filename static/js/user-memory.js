/**
 * Das nutzereigene Gedaechtnis in den Einstellungen.
 *
 * Der Server ist die einzige Quelle: das Profil liegt am Konto, nicht im
 * Browser. Deshalb gibt es hier bewusst KEINEN localStorage-Spiegel -- ein
 * zweiter Stand, der nach einem Geraetewechsel still danebenliegt, waere genau
 * die Verwirrung, die dieses Feature aufloesen soll.
 *
 * Der Schalter speichert immer den zuletzt GESPEICHERTEN Textstand, nie den
 * Entwurf in den Feldern: sonst committet ein Klick auf "Use my memory"
 * nebenbei einen halb getippten Satz.
 */
(function () {
  "use strict";

  const FIELDS = ["role", "focus", "style", "constraints", "notes"];
  const FIELD_INPUT_IDS = {
    role: "memoryRoleInput",
    focus: "memoryFocusInput",
    style: "memoryStyleInput",
    constraints: "memoryConstraintsInput",
    notes: "memoryNotesInput"
  };

  const state = {
    saved: null,      // letzter vom Server bestaetigter Stand
    revision: null,   // Revision von `saved`; Basis fuer Compare-and-swap
    // "Keep my draft": die neuere Revision, gegen die nur Save den Entwurf
    // schreibt. Ein Schalter schickt `saved` und bleibt bei `revision`, sonst
    // ersetzte er den neueren Stand still durch den alten.
    draftRevision: null,
    loaded: false,
    // The first read failed: nothing typed may be sent against a Memory this
    // tab never saw (the server refuses a Save without its revision).
    loadFailed: false,
    loading: false,
    saving: false,
    uid: null,
    items: [],          // gespeicherte Einzel-Erinnerungen (Agent oder Nutzer)
    itemsRevision: null,
    itemsBusy: false,
    editingId: null,
    // What is typed into the open edit: the list is drawn anew whenever it is
    // read back (an Agent run, a 409), and that must not undo the typing.
    editText: null,
    // Edit was just pressed: the new field takes the focus once. A list drawn
    // anew while the reader types elsewhere must not pull it away.
    focusEdit: false,
    confirmClear: false,
    maxItems: 100,
    lastReview: null    // letzte taegliche Aufraeum-Runde (memory_review.py), nur Zahlen
  };

  function emptyProfile() {
    const profile = { enabled: true, auto_memory: false };
    FIELDS.forEach(field => { profile[field] = ""; });
    return profile;
  }

  function els() {
    const inputs = {};
    FIELDS.forEach(field => {
      inputs[field] = document.getElementById(FIELD_INPUT_IDS[field]);
    });
    return {
      section: document.getElementById("memorySettingsSection"),
      enabled: document.getElementById("memoryEnabledSwitch"),
      auto: document.getElementById("memoryAutoSwitch"),
      itemsList: document.getElementById("memoryItemsList"),
      itemsEmpty: document.getElementById("memoryItemsEmpty"),
      itemForm: document.getElementById("memoryItemAddForm"),
      itemInput: document.getElementById("memoryItemInput"),
      itemAdd: document.getElementById("memoryItemAddBtn"),
      itemsCount: document.getElementById("memoryItemsCount"),
      itemsClear: document.getElementById("clearMemoryItemsBtn"),
      itemsStatus: document.getElementById("memoryItemsStatus"),
      reviewLine: document.getElementById("memoryReviewLine"),
      saveBtn: document.getElementById("saveMemoryBtn"),
      clearBtn: document.getElementById("clearMemoryBtn"),
      status: document.getElementById("memoryStatus"),
      inputs
    };
  }

  function currentUser() {
    const user = window.auth?.currentUser;
    return user && user.uid ? user : null;
  }

  function setStatus(message, tone) {
    const { status } = els();
    if (!status) return;
    status.textContent = message || "";
    status.dataset.tone = tone || "";
  }

  // Ein veralteter Save verliert nie den Entwurf. Der Nutzer entscheidet:
  // neueren Stand laden (Entwurf verwerfen) oder den Entwurf bewusst ueber den
  // neueren Stand speichern.
  function showConflict(error) {
    const { status } = els();
    if (!status) return;
    const uid = state.uid;
    const latest = error.revision;
    status.textContent = window.App.userError(error, { fallback: "Memory changed elsewhere." }) + " ";
    status.dataset.tone = "error";
    const reload = document.createElement("button");
    reload.type = "button";
    reload.className = "settings-inline-btn";
    reload.dataset.memoryConflict = "reload";
    reload.textContent = "Load latest";
    reload.addEventListener("click", () => load(true));
    status.append(reload);
    if (latest !== null) {
      const keep = document.createElement("button");
      keep.type = "button";
      keep.className = "settings-inline-btn";
      keep.dataset.memoryConflict = "keep";
      keep.textContent = "Keep my draft";
      keep.addEventListener("click", () => {
        if (state.uid !== uid || currentUser()?.uid !== uid) return;
        state.draftRevision = latest;
        setStatus("Your draft will replace the newer Memory when you press Save.", "muted");
        syncControls();
      });
      status.append(" ", keep);
    }
  }

  // The retry repeats the read that failed: "Load latest" means dropping the
  // draft, the opening of Settings keeps it.
  function showLoadFailure(error, options) {
    const { status } = els();
    if (!status) return;
    status.textContent = window.App.userError(error, { fallback: "Memory couldn’t be loaded." }) + " ";
    status.dataset.tone = "error";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "settings-inline-btn";
    retry.dataset.memoryRetry = "load";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => load(true, { ...(options || {}), quiet: false }));
    status.append(retry);
  }

  async function api(method, body, path) {
    const user = currentUser();
    if (!user) throw new Error("Log in first.");
    const uid = user.uid;
    const token = await user.getIdToken();
    if (window.auth?.currentUser?.uid !== uid) throw new Error("Authentication changed.");
    const response = await fetch(path || "/api/my/memory", {
      method,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await window.App.readJson(response);
    if (window.auth?.currentUser?.uid !== uid) throw new Error("Authentication changed.");
    if (!response.ok) {
      // FastAPI meldet Schema-Fehler als Liste von Objekten. Als Fehlertext
      // stand dort sonst "[object Object]" im Statusstreifen.
      // main.py lays the detail flat ({error, code, revision}); older servers
      // nested it as {"error": {...}}, plain FastAPI as {"detail": {...}}.
      // Accept all three so conflicts work in production.
      const isObject = value => value && typeof value === "object" && !Array.isArray(value);
      const structured = isObject(data.detail) ? data.detail : (isObject(data.error) ? data.error : data);
      const detail = [data.detail, structured?.message, data.error]
        .find(value => typeof value === "string" && value.trim());
      const error = window.App.httpError(response, data);
      if (detail) error.message = error.serverMessage = detail;
      error.code = structured?.error_code || error.code || "";
      error.revision = Number.isInteger(structured?.revision) ? structured.revision : null;
      throw error;
    }
    return data;
  }

  function revisionOf(result) {
    return Number.isInteger(result?.revision) ? result.revision : null;
  }

  function applyLimits(limits) {
    const notes = document.getElementById("memoryNotesInput");
    const max = Number(limits?.notes_chars);
    if (notes && Number.isFinite(max) && max > 0) notes.maxLength = max;
    updateCounts();
  }

  // Der Server antwortet mit dem GESPEICHERTEN Profil, und das traegt neben den
  // Feldern auch seine `schema_version`. Die PUT-Schnittstelle verbietet
  // unbekannte Felder (extra="forbid"), also darf eine Serverantwort nie
  // ungefiltert zurueckgeschickt werden -- genau das liess den Schalter mit 422
  // scheitern und die Checkbox zurueckspringen.
  function requestBody(profile, revision = state.revision) {
    const body = { enabled: profile?.enabled !== false, auto_memory: profile?.auto_memory === true };
    FIELDS.forEach(field => {
      body[field] = typeof profile?.[field] === "string" ? profile[field] : "";
    });
    // Compare-and-swap: der Server speichert nur, wenn seit dem Laden nichts
    // anderes (zweiter Tab, Remember/Correct, Undo) geschrieben hat.
    body.expected_revision = revision;
    return body;
  }

  function readForm() {
    const { enabled, inputs } = els();
    // Der Agent-Schalter speichert sofort; das Formular traegt nur den
    // gespeicherten Stand weiter, nie einen halben Klick.
    const profile = { enabled: enabled ? !!enabled.checked : true, auto_memory: state.saved?.auto_memory === true };
    FIELDS.forEach(field => {
      profile[field] = (inputs[field]?.value || "").trim();
    });
    return profile;
  }

  function writeForm(profile) {
    const { enabled, auto, inputs } = els();
    if (enabled) enabled.checked = profile.enabled !== false;
    if (auto) auto.checked = profile.auto_memory === true;
    FIELDS.forEach(field => {
      if (inputs[field]) inputs[field].value = profile[field] || "";
    });
    updateCounts();
  }

  // Die kurzen Felder zeigen den Zaehler erst nahe ihrer Grenze. Bei der grossen
  // Notebox ist die Kapazitaet selbst relevante Information und bleibt sichtbar.
  const COUNT_VISIBLE_RATIO = 0.8;

  function updateCounts() {
    document.querySelectorAll("[data-memory-count-for]").forEach(node => {
      const input = document.getElementById(node.dataset.memoryCountFor);
      if (!input) return;
      const max = Number(input.getAttribute("maxlength")) || 0;
      const used = (input.value || "").length;
      const always = node.dataset.alwaysVisible === "true";
      const near = always || (max > 0 && used >= max * COUNT_VISIBLE_RATIO);
      node.textContent = near ? `${window.App.format.number(used)}/${window.App.format.number(max)}` : "";
      node.dataset.near = near ? "true" : "";
      node.dataset.full = max && used >= max ? "true" : "";
    });
  }

  function isDirty() {
    if (!state.saved) return false;
    const form = readForm();
    return FIELDS.some(field => (form[field] || "") !== (state.saved[field] || ""));
  }

  function syncControls() {
    const { section, enabled, saveBtn, clearBtn, inputs } = els();
    if (!section) return;
    const signedIn = !!currentUser();
    section.dataset.signedIn = signedIn ? "true" : "false";

    const disabled = !signedIn || state.loading || state.saving || (state.loadFailed && !state.loaded);
    if (enabled) enabled.disabled = disabled;
    const { auto } = els();
    // Ohne gelesenes Memory kann der Agent nichts abgleichen: einschalten geht
    // nur, solange "Use my memory" an ist. Ausschalten geht immer, sonst hinge
    // ein noch eingeschalteter Schalter nach der Pause fest.
    if (auto) auto.disabled = disabled || (state.saved?.enabled === false && state.saved?.auto_memory !== true);
    syncItemControls();
    FIELDS.forEach(field => {
      if (inputs[field]) inputs[field].disabled = disabled;
    });
    if (clearBtn) clearBtn.disabled = disabled;
    if (saveBtn) {
      saveBtn.disabled = disabled || (state.loaded && !isDirty());
      saveBtn.textContent = state.saving ? "Saving…" : "Save memory";
    }
  }

  // true, wenn `state.saved` danach dem Server entspricht (frisch geladen oder
  // bewusst aus dem Cache), false bei Fehler, ohne Konto oder stehendem Entwurf.
  async function load(force, options) {
    const user = currentUser();
    if (!user) {
      state.loaded = false;
      state.saved = null;
      state.uid = null;
      writeForm(emptyProfile());
      setStatus("Log in to set up your memory — it lives on your account, not in this browser.", "muted");
      syncControls();
      return false;
    }
    if (state.loaded && state.uid === user.uid && !force) {
      syncControls();
      return true;
    }
    // Remember/Correct/Undo laden nach. Ein ungespeicherter Entwurf bleibt
    // dabei stehen und behaelt seine alte Revision: der naechste Save endet
    // dann ehrlich im Konflikt, statt den KI-Stand still zu ueberschreiben.
    if (options?.keepDraft && state.loaded && state.uid === user.uid && isDirty()) {
      if (!options?.quiet) setStatus("Memory was updated elsewhere. Save to review the conflict, or load the latest version.", "muted");
      syncControls();
      return false;
    }

    state.loading = true;
    setStatus("Loading…", "muted");
    syncControls();
    try {
      const result = await api("GET");
      const profile = result.memory || emptyProfile();
      applyLimits(result.limits);
      state.saved = profile;
      state.revision = revisionOf(result);
      state.draftRevision = null;
      state.uid = user.uid;
      state.loaded = true;
      writeForm(profile);
      receiveItems(result);
      state.loadFailed = false;
      setStatus("", "");
      return true;
    } catch (error) {
      if (currentUser()?.uid !== user.uid) return false;
      state.loadFailed = true;
      showLoadFailure(error, options);
      return false;
    } finally {
      state.loading = false;
      syncControls();
    }
  }

  async function persist(profile, successMessage, options) {
    const rewriteFields = options?.rewriteFields !== false;
    state.saving = true;
    syncControls();
    try {
      const result = await api("PUT", requestBody(profile, options?.revision ?? state.revision));
      const saved = result.memory || emptyProfile();
      applyLimits(result.limits);
      state.saved = saved;
      state.revision = revisionOf(result);
      state.draftRevision = null;
      state.loaded = true;
      if (rewriteFields) {
        // Der Server normalisiert (Whitespace, Laenge, Rahmenmarken). Zurueck-
        // schreiben, damit das Feld zeigt, was tatsaechlich gespeichert ist.
        writeForm(saved);
      } else {
        // Nur der Schalter wurde geschrieben. Die Textfelder bleiben, wie der
        // Nutzer sie gerade hat -- ein Klick auf "Use my memory" darf einen
        // halb getippten Satz weder speichern noch wegwerfen.
        const { enabled, auto } = els();
        if (enabled) enabled.checked = saved.enabled !== false;
        if (auto) auto.checked = saved.auto_memory === true;
      }
      setStatus(successMessage, "ok");
      window.App?.trackAppEvent?.("app_memory_saved");
      return true;
    } catch (error) {
      if (error.status === 409 && error.code === "revision_conflict") {
        // Felder bleiben unveraendert: der Entwurf gehoert dem Nutzer.
        showConflict(error);
      } else {
        setStatus(window.App.userError(error, { fallback: "Memory couldn’t be saved. Try again." }), "error");
      }
      return false;
    } finally {
      state.saving = false;
      syncControls();
    }
  }

  async function save() {
    if (!currentUser()) {
      setStatus("Log in to keep a memory.", "error");
      return;
    }
    const profile = readForm();
    const empty = FIELDS.every(field => !profile[field]);
    await persist(profile, empty ? "Memory cleared." : "Saved. Your next run starts with this.",
      { revision: state.draftRevision ?? state.revision });
  }

  async function toggleEnabled() {
    const { enabled } = els();
    if (!enabled) return;
    if (!currentUser()) {
      enabled.checked = !enabled.checked;
      setStatus("Log in to keep a memory.", "error");
      return;
    }
    // Der Schalter schreibt den gespeicherten Textstand mit. Ist der (noch)
    // nicht geladen, erst nachladen -- sonst wuerde ein Klick auf den Schalter
    // das vorhandene Profil mit lauter leeren Feldern ueberschreiben; scheitert
    // das Nachladen, bleibt der Schalter, wie er war. load() schreibt das
    // Formular neu, deshalb steht der Wunsch des Nutzers vorher fest und wird
    // danach wieder gesetzt.
    const wanted = enabled.checked;
    if (!state.loaded) {
      if (!(await load())) {
        enabled.checked = !wanted;
        return;
      }
      enabled.checked = wanted;
    }
    const next = { ...(state.saved || emptyProfile()), enabled: wanted };
    const ok = await persist(
      next,
      wanted ? "Memory is on again." : "Memory paused. Runs go out without it.",
      { rewriteFields: false }
    );
    if (!ok) enabled.checked = !wanted;
    else if (!wanted) window.App?.agentMemory?.dismissNudge?.();
  }

  async function toggleAuto() {
    const { auto } = els();
    if (!auto) return;
    if (!currentUser()) {
      auto.checked = !auto.checked;
      setStatus("Log in to keep a memory.", "error");
      return;
    }
    const wanted = auto.checked;
    if (!state.loaded) {
      if (!(await load())) {
        auto.checked = !wanted;
        return;
      }
      auto.checked = wanted;
    }
    const next = { ...(state.saved || emptyProfile()), auto_memory: wanted };
    const ok = await persist(
      next,
      wanted ? AUTO_ON_MESSAGE
        : "Agent no longer changes your memory. Saved memories stay until you delete them.",
      { rewriteFields: false }
    );
    if (!ok) auto.checked = !wanted;
    else window.App?.trackAppEvent?.(wanted ? "app_auto_memory_on" : "app_auto_memory_off");
    // Settled in Settings either way: no more hint under answers.
    if (ok) window.App?.agentMemory?.dismissNudge?.();
  }

  // Die Zusage muss stimmen: der Hinweis unter der Antwort verschwindet mit dem
  // Ende des Laufs (agent-memory.js), nachpruefen und rueckgaengig machen geht
  // dauerhaft nur hier in den Einstellungen.
  const AUTO_ON_MESSAGE = "Agent can now update your memory. Review or undo any change here in Settings › Memory.";

  // The hint under an Agent answer (agent-memory.js, source "hint") and the
  // first-run dialog (first-run.js, "first_run"): switches on "Let Agent
  // update memory" without touching the text fields. It never un-pauses: the
  // hint only appears for memory that is in use, and a pause the user set in
  // another tab since then must win. Reads fresh first, because a cached
  // profile from an earlier load could carry an old revision or old switches.
  async function enableAgentMemory(source = "hint") {
    const user = currentUser();
    if (!user) return false;
    // An unsaved draft in Settings stays as it is: read fresh beside it and
    // write the switch with the saved texts. The draft keeps the revision it was written on, so its
    // Save still meets what another tab saved meanwhile (keepDraft in load).
    const draft = state.loaded && state.uid === user.uid && isDirty();
    let saved, revision;
    if (draft) {
      try {
        const result = await api("GET");
        saved = result.memory || emptyProfile();
        revision = revisionOf(result);
      } catch (_) {
        return false;
      }
    } else {
      if (!(await load(true, { keepDraft: true, quiet: true }))) return false;
      saved = state.saved;
      revision = state.revision;
    }
    if (saved?.enabled === false) return false;
    if (saved?.auto_memory === true) return true;
    const base = state.draftRevision ?? state.revision;
    const next = { ...(saved || emptyProfile()), auto_memory: true };
    const ok = await persist(next, AUTO_ON_MESSAGE, { rewriteFields: false, revision });
    if (ok && draft && revision !== base) state.draftRevision = base;
    if (ok) window.App?.trackAppEvent?.("app_auto_memory_on", { source });
    return ok;
  }

  // --- Gespeicherte Erinnerungen ---------------------------------------------
  // Jede Aenderung geht sofort an den Server (Compare-and-swap auf die
  // Listen-Revision). Hat ein Agent-Lauf dazwischen geschrieben, antwortet der
  // Server 409; die Liste wird neu geladen statt still ueberschrieben.

  function setItemsStatus(message, tone) {
    const { itemsStatus } = els();
    if (!itemsStatus) return;
    itemsStatus.textContent = message || "";
    itemsStatus.dataset.tone = tone || "";
  }

  function receiveItems(result) {
    if (!Array.isArray(result?.items)) return;
    // Every write raises the list's revision (agent_memory.py). A read that
    // answers after a later one carries an older list: a deleted memory
    // would come back.
    if (Number.isInteger(result.items_revision) && Number.isInteger(state.itemsRevision)
      && result.items_revision < state.itemsRevision) return;
    state.items = result.items;
    if (Number.isInteger(result.items_revision)) state.itemsRevision = result.items_revision;
    if (Number.isInteger(result.limits?.items)) state.maxItems = result.limits.items;
    const { itemInput } = els();
    if (itemInput && Number.isInteger(result.limits?.item_chars)) itemInput.maxLength = result.limits.item_chars;
    if (state.editingId && !state.items.some(item => item.id === state.editingId)) state.editingId = null;
    if ("last_review" in result) state.lastReview = result.last_review || null;
    renderItems();
    renderReview();
  }

  // The daily review (memory_review.py) tidies the memory from the chats a
  // few hours after the last message. Nothing of it shows in a chat; here
  // one line names its latest change for a week, with one Undo for all of it.
  const REVIEW_SHOWN_DAYS = 7;

  function renderReview() {
    const { reviewLine } = els();
    if (!reviewLine) return;
    const review = state.lastReview;
    const stamp = Date.parse(review?.at || "");
    const changed = review ? (review.added || 0) + (review.updated || 0) + (review.deleted || 0) : 0;
    const fresh = Number.isFinite(stamp) && Date.now() - stamp < REVIEW_SHOWN_DAYS * 86400000;
    if (!review?.change_id || review.undone || !changed || !fresh) {
      reviewLine.hidden = true;
      reviewLine.replaceChildren();
      return;
    }
    const date = window.App.format.date(stamp);
    const parts = [`Last tidy-up from your chats: ${date}`];
    let n = review.added || 0;
    if (n) parts.push(`${n} added`);
    n = review.updated || 0;
    if (n) parts.push(`${n} updated`);
    n = review.deleted || 0;
    if (n) parts.push(`${n} removed`);
    const nodes = [];
    parts.forEach((text, index) => {
      if (index) nodes.push(document.createTextNode("·"));
      const span = document.createElement("span");
      span.textContent = text;
      nodes.push(span);
    });
    const undo = itemButton("Undo", () => undoReview(review.change_id), "Undo the latest tidy-up");
    undo.disabled = !currentUser() || state.itemsBusy;
    reviewLine.replaceChildren(...nodes, undo);
    reviewLine.hidden = false;
  }

  async function undoReview(changeId) {
    if (!currentUser() || state.itemsBusy) return;
    state.itemsBusy = true;
    syncItemControls();
    try {
      const restored = await api("POST", null, `/api/my/memory/changes/${encodeURIComponent(changeId)}/undo`);
      await acceptItems(restored);
      setItemsStatus("Tidy-up undone.", "ok");
    } catch (error) {
      setItemsStatus(window.App.userError(error, { fallback: "Memory couldn’t be restored. Try again." }), "error");
    } finally {
      state.itemsBusy = false;
      syncItemControls();
    }
  }

  function itemDate(item) {
    const stamp = Date.parse(item.updated_at || item.created_at || "");
    return Number.isFinite(stamp) ? window.App.format.date(stamp, { year: true }) : "";
  }

  function itemButton(label, handler, ariaLabel) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "settings-inline-btn";
    button.textContent = label;
    if (ariaLabel) button.setAttribute("aria-label", ariaLabel);
    button.addEventListener("click", handler);
    return button;
  }

  function renderItems() {
    const { itemsList, itemsEmpty, itemsCount, itemInput } = els();
    if (!itemsList) return;
    // Typing in the open edit while the list is drawn anew: the new field
    // takes over the focus and the caret.
    const typing = itemsList.querySelector(".is-editing")?.contains(document.activeElement)
      ? itemsList.querySelector(".is-editing input") : null;
    const caret = typing ? [typing.selectionStart, typing.selectionEnd] : null;
    const focusEdit = state.focusEdit || Boolean(typing);
    state.focusEdit = false;
    itemsList.replaceChildren(...state.items.map(item => {
      const row = document.createElement("li");
      row.className = "settings-memory-item";
      row.dataset.itemId = item.id;
      if (state.editingId === item.id) {
        row.classList.add("is-editing");
        const input = document.createElement("input");
        input.type = "text";
        input.value = state.editText ?? item.text;
        input.maxLength = itemInput?.maxLength > 0 ? itemInput.maxLength : 300;
        input.setAttribute("aria-label", "Edit memory");
        // An emptied field is not a way to delete: Save waits for words,
        // Delete is its own button with its own Undo.
        const save = itemButton("Save", () => saveEdit(item, input.value));
        const syncSave = () => { save.disabled = !input.value.trim() || state.itemsBusy; };
        input.addEventListener("input", () => { state.editText = input.value; syncSave(); });
        input.addEventListener("keydown", event => {
          if (event.key === "Enter" && !window.App.isComposingKey?.(event)) {
            event.preventDefault();
            if (input.value.trim()) saveEdit(item, input.value);
          }
          if (event.key === "Escape") { event.preventDefault(); state.editingId = null; renderItems(); }
        });
        row.append(input, save,
          itemButton("Cancel", () => { state.editingId = null; renderItems(); }));
        requestAnimationFrame(syncSave);
        if (focusEdit) {
          requestAnimationFrame(() => {
            if (!input.isConnected) return;
            input.focus();
            if (caret && caret[0] !== null) input.setSelectionRange(caret[0], caret[1]);
          });
        }
        return row;
      }
      const body = document.createElement("div");
      body.className = "settings-memory-item-body";
      const text = document.createElement("span");
      text.className = "settings-memory-item-text";
      text.setAttribute("data-i18n-skip", "");
      text.textContent = item.text;
      const meta = document.createElement("small");
      meta.className = "settings-memory-item-meta";
      meta.textContent = [item.origin === "agent" ? "Saved by Agent" : "Added by you", itemDate(item)]
        .filter(Boolean).join(" · ");
      body.append(text, meta);
      row.append(body,
        itemButton("Edit", () => {
          state.editingId = item.id;
          state.editText = null;
          state.focusEdit = true;
          renderItems();
        }, `Edit memory: ${item.text}`),
        itemButton("Delete", () => deleteItem(item), `Delete memory: ${item.text}`));
      return row;
    }));
    if (itemsEmpty) itemsEmpty.hidden = state.items.length > 0;
    if (itemsCount) {
      const count = state.items.length;
      const max = state.maxItems;
      // Translated here, skipped by the page (data-i18n-skip): an open pattern
      // like "{count} saved" lives only under its context (docs/i18n.md).
      itemsCount.textContent = !count ? ""
        : count >= max * 0.8 ? window.App.t("{count} of {max} saved", { count, max }, "memory count")
          : window.App.t("{count} saved", { count }, "memory count");
    }
    syncItemControls();
  }

  function syncItemControls() {
    const { itemsList, itemInput, itemAdd, itemsClear } = els();
    const disabled = !currentUser() || !state.loaded || state.itemsBusy;
    if (itemInput) itemInput.disabled = disabled;
    if (itemAdd) itemAdd.disabled = disabled;
    if (itemsClear) {
      itemsClear.hidden = !state.items.length;
      itemsClear.disabled = disabled;
      // Zwei Klicks statt eines Browser-Dialogs: der erste fragt, der zweite loescht.
      itemsClear.textContent = state.confirmClear ? "Delete all saved memories?" : "Delete all";
      itemsClear.dataset.confirm = state.confirmClear ? "true" : "";
    }
    itemsList?.querySelectorAll("button, input").forEach(control => { control.disabled = disabled; });
    els().reviewLine?.querySelectorAll("button").forEach(control => { control.disabled = disabled; });
  }

  async function changeItems(changes, successMessage) {
    if (!currentUser() || state.itemsBusy) return false;
    state.itemsBusy = true;
    setItemsStatus("Saving…", "muted");
    syncItemControls();
    try {
      const result = await api("POST", { changes, expected_revision: state.itemsRevision ?? 0 }, "/api/my/memory/items");
      // Adding or deleting another memory leaves an open edit open.
      if (changes.some(change => change.op === "update" && change.id === state.editingId)) state.editingId = null;
      await acceptItems(result);
      setItemsStatus(successMessage, successMessage ? "ok" : "");
      return result || true;
    } catch (error) {
      if (error.status === 409 && error.code === "revision_conflict") {
        await reloadItems();
        setItemsStatus("Memory changed in the meantime. The list was reloaded; please try again.", "error");
      } else {
        setItemsStatus(window.App.userError(error, { fallback: "Memory couldn’t be saved. Try again." }), "error");
      }
      return false;
    } finally {
      state.itemsBusy = false;
      syncItemControls();
      // Refused without a redraw (a 5xx, the network), the open edit is
      // enabled again but lost the focus while it was disabled. Nothing else
      // took it meanwhile, so it gets it back; a later redraw must not.
      const lost = !document.activeElement || document.activeElement === document.body;
      if (state.focusEdit && lost) els().itemsList?.querySelector(".is-editing input")?.focus();
      state.focusEdit = false;
    }
  }

  // A memory deleted by hand can be taken back, like a change by Agent: the
  // notice line offers Undo, which restores it as it was (text, origin,
  // date) through the change's own undo.
  async function deleteItem(item) {
    const result = await changeItems([{ op: "delete", id: item.id }], "");
    if (!result) return;
    setItemsStatus("", "");
    const changeId = typeof result === "object" ? result.change_id : null;
    window.App?.toast?.({
      message: "Memory deleted",
      key: "memory-item-deleted",
      action: changeId ? { label: "Undo", onAction: handle => undoDelete(changeId, handle) } : null,
    });
  }

  async function undoDelete(changeId, handle) {
    if (!currentUser()) return;
    try {
      const restored = await api("POST", null, `/api/my/memory/changes/${encodeURIComponent(changeId)}/undo`);
      await acceptItems(restored);
      handle.update({ message: "Memory restored", action: null });
    } catch (error) {
      handle.update({ message: window.App.userError(error, { fallback: "Memory couldn’t be restored. Try again." }), tone: "error", action: null });
    }
  }

  function saveEdit(item, value) {
    const text = String(value || "").trim();
    if (!text) return Promise.resolve(false);
    if (text === item.text) {
      state.editingId = null;
      renderItems();
      return Promise.resolve(true);
    }
    // Busy, the field is disabled and loses the focus; refused, the edit
    // stays and gets it again (changeItems).
    state.focusEdit = true;
    return changeItems([{ op: "update", id: item.id, text }], "Updated.");
  }

  async function addItem(event) {
    event?.preventDefault();
    const { itemInput } = els();
    const text = (itemInput?.value || "").trim();
    if (!text) return;
    if (await changeItems([{ op: "add", text }], "Saved.")) itemInput.value = "";
  }

  async function clearItems() {
    clearTimeout(state.confirmTimer);
    if (!state.confirmClear) {
      state.confirmClear = true;
      syncItemControls();
      state.confirmTimer = setTimeout(() => { state.confirmClear = false; syncItemControls(); }, 5000);
      return;
    }
    state.confirmClear = false;
    state.itemsBusy = true;
    syncItemControls();
    try {
      await acceptItems(await api("DELETE", null, "/api/my/memory/items"));
      setItemsStatus("All saved memories deleted.", "ok");
    } catch (error) {
      setItemsStatus(window.App.userError(error, { fallback: "Memory couldn’t be deleted. Try again." }), "error");
    } finally {
      state.itemsBusy = false;
      syncItemControls();
    }
  }

  async function reloadItems() {
    try {
      receiveItems(await api("GET"));
    } catch (error) {
      setItemsStatus(window.App.userError(error, { fallback: "Memory couldn’t be loaded. Try again." }), "error");
    }
  }

  // The save went through, but the server could not read the list back
  // (`items_stale`): it is still a success; fetch the list separately.
  async function acceptItems(result) {
    if (result?.items_stale) await reloadItems();
    else receiveItems(result);
  }

  function clearFields() {
    const { inputs } = els();
    FIELDS.forEach(field => {
      if (inputs[field]) inputs[field].value = "";
    });
    updateCounts();
    // Bewusst nicht sofort speichern: Loeschen soll dieselbe bestaetigte
    // Handlung sein wie jede andere Aenderung.
    setStatus("Cleared. Press Save to apply.", "muted");
    syncControls();
  }

  function settingsModalIsOpen() {
    const modal = document.getElementById("systemPromptModal");
    // A <dialog>: `open`, not the display, which stays set while it fades out.
    if (modal && "open" in modal) return Boolean(modal.open);
    return !!modal && getComputedStyle(modal).display !== "none";
  }

  function bind() {
    if (window.__userMemoryBound) return;
    const { section } = els();
    if (!section) return;
    window.__userMemoryBound = true;

    const { enabled, saveBtn, clearBtn, inputs } = els();
    saveBtn?.addEventListener("click", save);
    clearBtn?.addEventListener("click", clearFields);
    enabled?.addEventListener("change", toggleEnabled);
    els().auto?.addEventListener("change", toggleAuto);
    els().itemForm?.addEventListener("submit", addItem);
    els().itemsClear?.addEventListener("click", clearItems);
    // Undo unter einer Antwort: nur die Liste nachziehen. Ein ungespeicherter
    // Entwurf in den Textfeldern bleibt unberuehrt.
    window.addEventListener("consensio:memory-changed", () => {
      if (state.loaded) reloadItems();
    });
    FIELDS.forEach(field => {
      inputs[field]?.addEventListener("input", () => {
        updateCounts();
        syncControls();
      });
    });

    window.addEventListener("consensio:auth-state", event => {
      const uid = event.detail?.uid || null;
      if (uid === state.uid) return;
      state.loaded = false;
      state.saved = null;
      state.revision = null;
      state.draftRevision = null;
      state.uid = null;
      state.items = [];
      state.itemsRevision = null;
      state.editingId = null;
      state.lastReview = null;
      state.loadFailed = false;
      renderItems();
      renderReview();
      // Nur den Stand verwerfen, NICHT nachladen: dieses Ereignis feuert bei
      // jedem Seitenaufruf eines eingeloggten Kontos. Ein Fetch hier haette den
      // Read, den der Modal-Oeffner bewusst aufschiebt, an jeden Aufruf
      // gehaengt. Steht das Fenster gerade offen, wird sofort nachgezogen --
      // sonst zeigte es weiter das Profil des vorigen Kontos.
      if (settingsModalIsOpen() || !uid) {
        load();
        return;
      }
      writeForm(emptyProfile());
      setStatus("", "");
      syncControls();
    });

    // Die Einstellungen sind ein Modal: laden, wenn es tatsaechlich geoeffnet
    // wird, statt bei jedem Seitenaufruf einen Firestore-Read zu bezahlen --
    // und dann jedes Mal frisch: ein anderer Tab, der Hinweis unter einer
    // Antwort oder Agent selbst koennen Schalter und Revision seitdem
    // geaendert haben. Ein ungespeicherter Entwurf bleibt stehen.
    document.getElementById("editSystemPromptBtn")?.addEventListener("click", () => load(true, { keepDraft: true, quiet: true }));

    writeForm(emptyProfile());
    syncControls();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }

  window.App = window.App || {};
  window.App.userMemory = { load, save, isDirty, enableAgentMemory };
})();
