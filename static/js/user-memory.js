/**
 * Settings › Memory: the switches and the saved memories as one profile.
 *
 * The server is the only source: memory lives on the account, never in the
 * browser, so there is deliberately NO localStorage mirror -- a second copy
 * left behind on another device is exactly the confusion this feature is
 * meant to end.
 *
 * Memories stand in the four groups of the profile (role, focus, style,
 * constraints), newest first; one the tidy-up has not sorted yet stands in
 * a quiet last group. Each change goes to the server at once, as a
 * compare-and-swap on the list's revision: an Agent run that wrote in
 * between makes the server answer 409, and the list is read again instead
 * of being overwritten. A short field or the note of the old profile that
 * could not become a memory stays on the profile document (PUT) and is
 * shown where it belongs, until it is edited away or deleted.
 *
 * memory-history.js (Recently changed), memory-import.js and
 * memory-connections.js build on App.userMemory.
 */
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const FIELDS = ["role", "focus", "style", "constraints", "notes"];
  const GROUPS = ["role", "focus", "style", "constraints"];
  // Whole sentences per group (docs/i18n.md): the page translates each.
  const GROUP_TITLES = {
    role: "Who you are",
    focus: "What you work on",
    style: "How you want answers",
    constraints: "Things that always apply",
  };
  const GROUP_HINTS = {
    role: "Your job, your field, where you live",
    focus: "Projects, goals, what you’re learning",
    style: "Length, tone, language, format",
    constraints: "Units, sources, things to avoid",
  };
  const GROUP_ADD_LABELS = {
    role: "Add to Who you are",
    focus: "Add to What you work on",
    style: "Add to How you want answers",
    constraints: "Add to Things that always apply",
  };
  const MOVED_MESSAGES = {
    role: "Moved to Who you are",
    focus: "Moved to What you work on",
    style: "Moved to How you want answers",
    constraints: "Moved to Things that always apply",
  };
  const UNSORTED_TITLE = "Not sorted yet";
  // Below this many a glance finds a memory; from here on a search does.
  const SEARCH_FROM = 15;

  const ICONS = Object.freeze({
    move: "M4 12h13M13 7l5 5-5 5",
    delete: "M5 7h14M10 7V5h4v2m-6 0 1 12h6l1-12",
    blank: "",
  });
  const MORE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">'
    + '<circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>';

  const state = {
    saved: null,      // the profile as the server last confirmed it
    revision: null,   // its revision: the base of every compare-and-swap
    // The newer revision a field being edited is written against, once
    // "Let Agent update memory" was switched on beside it (enableAgentMemory).
    draftRevision: null,
    loaded: false,
    // The first read failed: nothing may be sent against a Memory this tab
    // never saw (the server refuses a write without its revision).
    loadFailed: false,
    loading: false,
    saving: false,
    uid: null,
    items: [],
    itemsRevision: null,
    itemsBusy: false,
    // The open edit: "item:<id>" or "field:<name>". What is typed stays in
    // editText: the list is drawn anew whenever it is read back (an Agent
    // run, a 409), and that must not undo the typing.
    editingKey: null,
    editText: null,
    editBase: null,
    // Edit was just started: the field takes the focus once. A list drawn
    // anew while the reader types elsewhere must not pull it away.
    focusEdit: false,
    addGroup: null,
    // "Write a memory yourself" left the empty start for the groups; closing the
    // add field unused goes back.
    writing: false,
    query: "",
    limits: { items: 100, item_chars: 300, field_chars: 250, notes_chars: 12000 },
    lastReview: null,
    rendered: false,
  };

  // Drawn rows and group sections, by key: a row that stays keeps its node,
  // and with it the focus, the caret and an open menu.
  const view = { sections: new Map(), rows: new Map() };
  let openMenu = null;

  function emptyProfile() {
    const profile = { enabled: true, auto_memory: false };
    FIELDS.forEach(field => { profile[field] = ""; });
    return profile;
  }

  function els() {
    return {
      section: document.getElementById("memorySettingsSection"),
      enabled: document.getElementById("memoryEnabledSwitch"),
      auto: document.getElementById("memoryAutoSwitch"),
      status: document.getElementById("memoryStatus"),
      empty: document.getElementById("memoryItemsEmpty"),
      paused: document.getElementById("memoryPausedNote"),
      itemsList: document.getElementById("memoryItemsList"),
      itemForm: document.getElementById("memoryItemAddForm"),
      itemInput: document.getElementById("memoryItemInput"),
      itemAdd: document.getElementById("memoryItemAddBtn"),
      itemsCount: document.getElementById("memoryItemsCount"),
      itemsClear: document.getElementById("clearMemoryItemsBtn"),
      itemsStatus: document.getElementById("memoryItemsStatus"),
      searchBox: document.getElementById("memorySearchBox"),
      search: document.getElementById("memorySearch"),
      searchResult: document.getElementById("memorySearchResult"),
      searchEmpty: document.getElementById("memorySearchEmpty"),
      searchEmptyText: document.getElementById("memorySearchEmptyText"),
      noteCard: document.getElementById("memoryNoteCard"),
      noteText: document.getElementById("memoryNoteText"),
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

  // The retry repeats the read that failed.
  function showLoadFailure(error, options) {
    const { status } = els();
    if (!status) return;
    status.textContent = App.userError(error, { fallback: "Memory couldn’t be loaded." }) + " ";
    status.dataset.tone = "error";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "settings-inline-btn";
    retry.dataset.memoryRetry = "load";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => load(true, { ...(options || {}), quiet: false }));
    status.append(retry);
  }

  async function api(method, body, path, { signal } = {}) {
    const user = currentUser();
    if (!user) throw new Error("Log in first.");
    const uid = user.uid;
    const token = await user.getIdToken();
    if (window.auth?.currentUser?.uid !== uid) throw new Error("Authentication changed.");
    const response = await fetch(path || "/api/my/memory", {
      method,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined,
      ...(signal ? { signal } : {}),
    });
    const data = await App.readJson(response);
    if (window.auth?.currentUser?.uid !== uid) throw new Error("Authentication changed.");
    if (!response.ok) {
      // FastAPI reports schema errors as a list of objects; as a message
      // that was "[object Object]". main.py lays the detail flat ({error,
      // code, revision}); older servers nested it as {"error": {...}},
      // plain FastAPI as {"detail": {...}}. All three are read.
      const isObject = value => value && typeof value === "object" && !Array.isArray(value);
      const structured = isObject(data.detail) ? data.detail : (isObject(data.error) ? data.error : data);
      const detail = [data.detail, structured?.message, data.error]
        .find(value => typeof value === "string" && value.trim());
      const error = App.httpError(response, data);
      if (detail) error.message = error.serverMessage = detail;
      error.code = structured?.error_code || structured?.code || error.code || "";
      error.revision = Number.isInteger(structured?.revision) ? structured.revision : null;
      throw error;
    }
    return data;
  }

  function revisionOf(result) {
    return Number.isInteger(result?.revision) ? result.revision : null;
  }

  function applyLimits(limits) {
    if (!limits || typeof limits !== "object") return;
    Object.entries(limits).forEach(([key, value]) => {
      if (Number.isFinite(Number(value)) && Number(value) > 0) state.limits[key] = Number(value);
    });
    const { itemInput } = els();
    if (itemInput) itemInput.maxLength = state.limits.item_chars;
  }

  // The server answers with the STORED profile, which carries its
  // schema_version next to the fields. PUT forbids unknown fields
  // (extra="forbid"), so an answer is never sent back unfiltered -- that is
  // what made a switch fail with 422 and jump back.
  function requestBody(profile, revision = state.revision) {
    const body = { enabled: profile?.enabled !== false, auto_memory: profile?.auto_memory === true };
    FIELDS.forEach(field => {
      body[field] = typeof profile?.[field] === "string" ? profile[field] : "";
    });
    // Compare-and-swap: the server only saves when nothing else (another
    // tab, Remember/Correct, an Undo) wrote since this tab read.
    body.expected_revision = revision;
    return body;
  }

  function writeSwitches(profile) {
    const { enabled, auto } = els();
    if (enabled) enabled.checked = profile?.enabled !== false;
    if (auto) auto.checked = profile?.auto_memory === true;
  }

  // Only an open edit of a field of the old profile is a draft: memories
  // are saved one by one, there is no form to save.
  function isDirty() {
    if (!state.saved || !state.editingKey?.startsWith("field:") || state.editText === null) return false;
    const field = state.editingKey.slice(6);
    return state.editText.trim() !== (state.saved[field] || "").trim();
  }

  function leftoverFields() {
    return GROUPS.filter(field => typeof state.saved?.[field] === "string" && state.saved[field].trim());
  }

  function noteText() {
    return typeof state.saved?.notes === "string" ? state.saved.notes.trim() : "";
  }

  function isEmptyProfile() {
    return state.loaded && !state.items.length && !leftoverFields().length && !noteText();
  }

  function syncControls() {
    const { section, enabled, auto, empty, paused } = els();
    if (!section) return;
    const signedIn = !!currentUser();
    section.dataset.signedIn = signedIn ? "true" : "false";
    const disabled = !signedIn || state.loading || state.saving || (state.loadFailed && !state.loaded);
    if (enabled) enabled.disabled = disabled;
    // Without memory in use Agent has nothing to keep it against: switching
    // it on needs "Use my memory". Switching off always works, or a switch
    // left on would stick after the pause.
    if (auto) auto.disabled = disabled || (state.saved?.enabled === false && state.saved?.auto_memory !== true);
    const isPaused = state.loaded && state.saved?.enabled === false;
    section.classList.toggle("is-paused", isPaused);
    if (paused) paused.hidden = !isPaused;
    // Nothing saved yet: one sentence on what memory is for, Agent's switch
    // as the way in and the import beside it. A guest sees the same.
    // Once something is saved, "Write a memory yourself" has done its job: a list
    // emptied later starts over at the start.
    if (state.writing && !isEmptyProfile()) state.writing = false;
    const start = !signedIn || (isEmptyProfile() && !state.writing);
    section.dataset.state = start ? "empty" : (state.loaded ? "filled" : "loading");
    if (empty) empty.hidden = !start;
    section.querySelector(".memory-enabled-row")?.toggleAttribute("hidden", start && !isPaused);
    section.querySelector(".memory-start-import")?.toggleAttribute("hidden", !start);
    section.querySelector(".memory-start-write")?.toggleAttribute("hidden", !start || !signedIn);
    ["memoryImportButton", "memoryImportStart", "memoryWriteStart", "memoryConnectButton", "memoryExportMarkdown",
      "memoryExportJson", "memoryNoteImport", "memoryNoteDelete"].forEach(id => {
      const control = document.getElementById(id);
      if (control) control.disabled = !signedIn || !state.loaded || state.saving;
    });
    section.querySelector(".memory-import-row")?.toggleAttribute("hidden", start);
    section.querySelector(".memory-export")?.toggleAttribute("hidden", start);
    syncItemControls();
  }

  // true when `state.saved` matches the server afterwards (read now, or
  // deliberately from the cache), false on an error, without an account or
  // beside an open edit that must keep its revision.
  async function load(force, options) {
    const user = currentUser();
    if (!user) {
      state.loaded = false;
      state.saved = null;
      state.uid = null;
      writeSwitches(emptyProfile());
      setStatus("Log in to set up your memory — it lives on your account, not in this browser.", "muted");
      renderAll();
      return false;
    }
    if (state.loaded && state.uid === user.uid && !force) {
      syncControls();
      return true;
    }
    // Remember/Correct/Undo read again. An edited field of the old profile
    // stays as it is and keeps its revision: its save then ends honestly in
    // a conflict instead of overwriting the newer state.
    if (options?.keepDraft && state.loaded && state.uid === user.uid && isDirty()) {
      syncControls();
      return false;
    }

    state.loading = true;
    if (!options?.quiet || !state.loaded) setStatus("", "");
    renderAll();
    try {
      const result = await api("GET");
      applyLimits(result.limits);
      if (receiveProfile(result)) state.draftRevision = null;
      state.uid = user.uid;
      state.loaded = true;
      state.loadFailed = false;
      receiveItems(result, { force: true });
      if (!options?.quiet || els().status?.querySelector("[data-memory-retry]")) setStatus("", "");
      App.memoryConnections?.panelLoaded?.();
      return true;
    } catch (error) {
      if (currentUser()?.uid !== user.uid) return false;
      state.loadFailed = true;
      showLoadFailure(error, options);
      return false;
    } finally {
      state.loading = false;
      renderAll();
    }
  }

  async function persist(profile, successMessage, options) {
    state.saving = true;
    syncControls();
    try {
      const result = await api("PUT", requestBody(profile, options?.revision ?? state.revision));
      applyLimits(result.limits);
      if (!receiveProfile(result)) {
        setStatus("Memory changed elsewhere. The latest version is loaded; please try again.", "error");
        return false;
      }
      state.draftRevision = null;
      state.loaded = true;
      if (successMessage) setStatus(successMessage, "ok");
      App.trackAppEvent?.("app_memory_saved");
      return true;
    } catch (error) {
      if (error.status === 409 && error.code === "revision_conflict") {
        // Another tab, Remember/Correct or an Undo wrote meanwhile: read the
        // newer state; nothing typed is lost (an open edit keeps its text).
        state.saving = false;
        if (await load(true, { quiet: true })) {
          setStatus("Memory changed elsewhere. The latest version is loaded; please try again.", "error");
        }
      } else {
        setStatus(App.userError(error, { fallback: "Memory couldn’t be saved. Try again." }), "error");
      }
      return false;
    } finally {
      state.saving = false;
      renderAll();
    }
  }

  // An open edit of an old field: Save writes it (PUT). Nothing else is a
  // draft any more.
  async function save() {
    if (!currentUser()) {
      setStatus("Log in to keep a memory.", "error");
      return false;
    }
    if (!state.editingKey?.startsWith("field:")) return false;
    const entry = entryFor(state.editingKey);
    return entry ? saveEdit(entry, state.editText ?? entry.text) : false;
  }

  async function toggleEnabled() {
    const { enabled } = els();
    if (!enabled) return;
    if (!currentUser()) {
      enabled.checked = !enabled.checked;
      setStatus("Log in to keep a memory.", "error");
      return;
    }
    // The switch writes the saved fields along. Not loaded (yet), it reads
    // first -- or a click would overwrite the profile with empty fields; a
    // failed read leaves the switch as it was.
    const wanted = enabled.checked;
    if (!state.loaded) {
      if (!(await load())) {
        enabled.checked = !wanted;
        return;
      }
      enabled.checked = wanted;
    }
    const next = { ...(state.saved || emptyProfile()), enabled: wanted };
    const ok = await persist(next, wanted ? "Memory is on again." : "Memory paused. Answers don’t use it.");
    if (!ok) enabled.checked = state.saved?.enabled !== false;
    else if (!wanted) App.agentMemory?.dismissNudge?.();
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
    const ok = await persist(next, wanted ? AUTO_ON_MESSAGE
      : "Agent no longer changes your memory. Saved memories stay until you delete them.");
    if (!ok) auto.checked = state.saved?.auto_memory === true;
    else App.trackAppEvent?.(wanted ? "app_auto_memory_on" : "app_auto_memory_off");
    // Settled in Settings either way: no more hint under answers.
    if (ok) App.agentMemory?.dismissNudge?.();
  }

  // The promise has to hold: the hint under an answer goes with the run
  // (agent-memory.js); reviewing and undoing stays possible here.
  const AUTO_ON_MESSAGE = "Agent can now update your memory. Review or undo any change here in Settings › Memory.";

  // The hint under an Agent answer (agent-memory.js, source "hint") and the
  // first-run dialog (first-run.js, "first_run"): switches on "Let Agent
  // update memory" without touching anything else. It never un-pauses: the
  // hint only appears for memory that is in use, and a pause the user set in
  // another tab since then must win. Reads fresh first, because a cached
  // profile from an earlier load could carry an old revision or old switches.
  async function enableAgentMemory(source = "hint") {
    const user = currentUser();
    if (!user) return false;
    // An edited field of the old profile stays as it is: read fresh beside
    // it and write the switch with the saved texts. The edit keeps the
    // revision it was started on, so its save still meets what another tab
    // saved meanwhile (keepDraft in load).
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
    const ok = await persist(next, AUTO_ON_MESSAGE, { revision });
    if (ok && draft && revision !== base) state.draftRevision = base;
    if (ok) App.trackAppEvent?.("app_auto_memory_on", { source });
    return ok;
  }

  // --- The profile -----------------------------------------------------------

  function setItemsStatus(message, tone) {
    const { itemsStatus } = els();
    if (itemsStatus) {
      itemsStatus.textContent = message || "";
      itemsStatus.dataset.tone = tone || "";
    }
    // Said where it happened: in the open edit or the add field. Anywhere
    // else an error is the notice line's.
    const note = editNote();
    if (note) {
      note.textContent = tone === "error" ? message || "" : "";
      note.dataset.tone = tone === "error" ? "error" : "";
      if (tone !== "error") syncCount();
    } else if (tone === "error" && message) {
      App.toast?.({ message, tone: "error", key: "memory-items-error" });
    }
  }

  function editNote() {
    const form = els().itemForm;
    if (state.addGroup && form && !form.hidden) return form.querySelector(".memory-edit-note");
    if (!state.editingKey) return null;
    return view.rows.get(state.editingKey)?.querySelector(".memory-edit-note") || null;
  }

  function receiveItems(result, { force = false } = {}) {
    if (!Array.isArray(result?.items)) {
      if (force) renderAll();
      return;
    }
    // Every write raises the list's revision (agent_memory.py). A read that
    // answers after a later one carries an older list: a deleted memory
    // would come back.
    if (Number.isInteger(result.items_revision) && Number.isInteger(state.itemsRevision)
      && result.items_revision < state.itemsRevision) return;
    const edited = state.editText?.trim() && entryFor(state.editingKey);
    state.items = result.items.filter(item => item && typeof item.id === "string" && typeof item.text === "string");
    if (Number.isInteger(result.items_revision)) state.itemsRevision = result.items_revision;
    applyLimits(result.limits);
    let recovered = false;
    if (state.editingKey?.startsWith("item:") && !state.items.some(item => "item:" + item.id === state.editingKey)) {
      // The other tab's deletion stands. Only an explicit Add can save the draft again.
      if (edited && state.editText.trim() !== edited.text.trim()) {
        const { itemInput, search } = els();
        state.query = "";
        if (search) search.value = "";
        state.writing = true;
        state.addGroup = edited.group || GROUPS[0];
        itemInput.value = state.editText;
        recovered = true;
      }
      state.editingKey = null;
      state.editText = null;
    }
    if ("last_review" in result) state.lastReview = result.last_review || null;
    renderAll();
    App.memoryHistory?.listChanged?.();
    if (recovered) {
      openAdd(state.addGroup);
      setItemsStatus(App.t("This memory was deleted. Choose Add to save your draft as a new memory."), "error");
    }
    return recovered;
  }

  // Profile and list revisions advance independently. A late GET or PUT
  // must not roll back switches already refreshed by another response.
  function receiveProfile(result) {
    if (!result?.memory || typeof result.memory !== "object") return false;
    const revision = revisionOf(result);
    if (revision !== null && state.revision !== null && revision < state.revision) return false;
    state.saved = result.memory;
    if (revision !== null) state.revision = revision;
    writeSwitches(state.saved);
    return true;
  }

  function entryFor(key) {
    return entries().find(entry => entry.key === key) || null;
  }

  // Every row of the profile: the saved memories, then what is left of the
  // old short fields in their group.
  function entries() {
    const rows = state.items.map((item, index) => ({
      key: "item:" + item.id, kind: "item", id: item.id, text: item.text, origin: item.origin,
      importedFrom: item.imported_from || null, group: GROUPS.includes(item.group) ? item.group : null,
      created: Date.parse(item.created_at || "") || 0, updated: Date.parse(item.updated_at || "") || 0, index,
    }));
    leftoverFields().forEach(field => rows.push({
      key: "field:" + field, kind: "field", field, text: state.saved[field].trim(), origin: "profile",
      group: field, created: -1, updated: 0, index: -1,
    }));
    return rows;
  }

  // Newest first; without dates (an older server) the latest added first.
  function ordered(list) {
    return list.slice().sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "item" ? -1 : 1;
      if (a.created !== b.created) return b.created - a.created;
      return b.index - a.index;
    });
  }

  // A coding agent's files are named: what came from there was written for
  // that agent, and the reader may want to check it. A chat assistant's
  // summary and the reader's own notes stay plain "Imported".
  const IMPORTED_FROM = { claude_code: "Imported from Claude Code", codex: "Imported from Codex" };

  function importedFrom(from) {
    return Object.prototype.hasOwnProperty.call(IMPORTED_FROM, from || "") ? IMPORTED_FROM[from] : null;
  }

  function metaParts(entry) {
    if (entry.kind === "field") return ["From your earlier profile", "It couldn’t become a memory"];
    const changed = entry.updated && entry.created && entry.updated - entry.created > 60000;
    const who = entry.origin === "agent" ? (changed ? "Updated by Agent" : "Saved by Agent")
      : entry.origin === "import" ? (importedFrom(entry.importedFrom) || "Imported")
        : (changed ? "Edited by you" : "Added by you");
    const stamp = entry.updated || entry.created;
    return [who, stamp > 0 ? App.format.date(stamp) : ""];
  }

  function button(className, label) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    if (label) node.textContent = label;
    return node;
  }

  function signature(entry, editing) {
    return JSON.stringify(editing ? ["edit", entry.kind] : [entry.text, metaParts(entry), entry.kind]);
  }

  function buildRow(li, entry) {
    const editing = state.editingKey === entry.key;
    li.className = "memory-row";
    li.dataset.key = entry.key;
    if (entry.kind === "item") li.dataset.itemId = entry.id;
    li.classList.toggle("is-editing", editing);
    li.classList.toggle("is-leftover", entry.kind === "field");
    li.dataset.signature = signature(entry, editing);
    const inner = document.createElement("div");
    inner.className = "memory-row-inner";
    if (editing) {
      inner.append(editField(entry));
      li.replaceChildren(inner);
      return;
    }
    const main = document.createElement("div");
    main.className = "memory-row-main";
    const textButton = button("memory-row-text");
    const text = document.createElement("span");
    text.className = "memory-text";
    text.setAttribute("data-i18n-skip", "");
    text.textContent = entry.text;
    textButton.append(text);
    textButton.setAttribute("aria-label", App.t("Edit memory: {text}", { text: entry.text }));
    textButton.addEventListener("click", () => startEdit(entry.key));
    const meta = document.createElement("p");
    meta.className = "memory-row-meta";
    metaParts(entry).filter(Boolean).forEach((part, index) => {
      const span = document.createElement("span");
      span.textContent = part;
      // The date is written for this reader already (App.format).
      if (index && entry.kind === "item") span.setAttribute("data-i18n-skip", "");
      meta.append(span);
    });
    main.append(textButton, meta);
    const more = button("memory-row-more");
    more.innerHTML = MORE_ICON;
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-label", App.t("Options for memory: {text}", { text: entry.text }));
    more.addEventListener("click", event => {
      event.stopPropagation();
      if (openMenu?.button === more) { closeMenu({ focus: true }); return; }
      showMenu(more, entry.key, { keyboard: event.detail === 0 });
    });
    inner.append(main, more);
    li.replaceChildren(inner);
  }

  // Grows with its text: a memory of 300 characters is read whole while it
  // is edited.
  function autosize(field) {
    if (!field) return;
    field.style.height = "auto";
    if (field.scrollHeight) field.style.height = field.scrollHeight + "px";
  }

  function editField(entry) {
    const wrap = document.createElement("div");
    wrap.className = "memory-edit";
    const input = document.createElement("textarea");
    input.className = "memory-edit-input";
    input.rows = 1;
    input.value = state.editText ?? entry.text;
    input.maxLength = entry.kind === "field" ? state.limits.field_chars : state.limits.item_chars;
    input.setAttribute("aria-label", "Edit memory");
    input.setAttribute("enterkeyhint", "done");
    input.spellcheck = true;
    const foot = document.createElement("div");
    foot.className = "memory-edit-foot";
    const note = document.createElement("span");
    note.className = "memory-edit-note";
    const cancel = button("memory-quiet-btn", "Cancel");
    cancel.dataset.edit = "cancel";
    // An emptied field is not a way to delete: Save waits for words, Delete
    // is in the menu with its own Undo.
    const saveButton = button("memory-save-btn", "Save");
    saveButton.dataset.edit = "save";
    const syncSave = () => { saveButton.disabled = !input.value.trim() || state.itemsBusy || state.saving; };
    input.addEventListener("input", () => {
      state.editText = input.value;
      autosize(input);
      syncSave();
      syncCount();
    });
    input.addEventListener("keydown", event => {
      if (App.isComposingKey(event)) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (input.value.trim()) saveEdit(entry, input.value);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelEdit({ focus: true });
      }
    });
    cancel.addEventListener("click", () => cancelEdit({ focus: true }));
    saveButton.addEventListener("click", () => saveEdit(entry, input.value));
    foot.append(note, cancel, saveButton);
    // On a phone the edit is a page of its own (settings-phone.js), and
    // Delete stands at its foot; the desktop keeps it in the row's menu.
    const remove = button("memory-edit-delete", "Delete");
    remove.addEventListener("click", () => {
      state.editingKey = null;
      state.editText = null;
      if (entry.kind === "field") deleteField(entry);
      else deleteItem(entry);
      renderItems();
    });
    wrap.append(input, foot, remove);
    requestAnimationFrame(() => { autosize(input); syncSave(); syncCount(); });
    return wrap;
  }

  // The count shows only near the limit; an error in the same place wins.
  function syncCount() {
    const note = editNote();
    if (!note || note.dataset.tone === "error") return;
    const field = state.addGroup ? els().itemInput : view.rows.get(state.editingKey)?.querySelector("textarea");
    if (!field) return;
    const max = field.maxLength > 0 ? field.maxLength : state.limits.item_chars;
    const used = field.value.length;
    note.textContent = used >= max * 0.8 ? `${App.format.number(used)}/${App.format.number(max)}` : "";
    note.dataset.full = used >= max ? "true" : "";
  }

  function sectionTitle(group) {
    return group ? GROUP_TITLES[group] : UNSORTED_TITLE;
  }

  function buildSection(group) {
    const key = group || "unsorted";
    const section = document.createElement("section");
    section.className = "memory-group";
    section.dataset.group = key;
    const titleId = "memoryGroupTitle-" + key;
    section.setAttribute("aria-labelledby", titleId);
    const title = document.createElement("h4");
    title.className = "settings-group-title memory-group-title";
    title.id = titleId;
    title.textContent = sectionTitle(group);
    const card = document.createElement("div");
    card.className = "settings-group memory-card";
    const list = document.createElement("ul");
    list.className = "memory-list";
    list.setAttribute("aria-labelledby", titleId);
    card.append(list);
    if (group) {
      const slot = document.createElement("div");
      slot.className = "memory-add-slot";
      const add = button("memory-add");
      add.dataset.group = group;
      add.setAttribute("aria-label", GROUP_ADD_LABELS[group]);
      const plus = document.createElement("span");
      plus.className = "memory-add-plus";
      plus.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "memory-add-label";
      add.append(plus, label);
      add.addEventListener("click", () => openAdd(group));
      slot.append(add);
      card.append(slot);
    } else {
      const note = document.createElement("p");
      note.className = "memory-card-note";
      card.append(note);
    }
    section.append(title, card);
    return section;
  }

  function leaveRow(li) {
    li.setAttribute("aria-hidden", "true");
    li.inert = true;
    li.classList.remove("is-new");
    const done = () => li.remove();
    if (App.motion?.leave) App.motion.leave(li, done, { token: "state" });
    else done();
  }

  function renderSkeleton(list) {
    if (list.querySelector(".memory-skeleton")) return;
    view.sections.clear();
    view.rows.clear();
    const shapes = [[3, ["72%", "54%", "81%"]], [2, ["63%", "77%"]]];
    list.replaceChildren(...shapes.map(([count, widths]) => {
      const section = document.createElement("div");
      section.className = "memory-group memory-skeleton skeleton-group";
      section.setAttribute("aria-hidden", "true");
      const title = document.createElement("span");
      title.className = "skeleton memory-skeleton-title";
      const card = document.createElement("div");
      card.className = "settings-group memory-card";
      for (let i = 0; i < count; i += 1) {
        const row = document.createElement("div");
        row.className = "memory-skeleton-row";
        const line = document.createElement("span");
        line.className = "skeleton";
        line.style.width = widths[i];
        const meta = document.createElement("span");
        meta.className = "skeleton is-meta";
        row.append(line, meta);
        card.append(row);
      }
      section.append(title, card);
      return section;
    }));
  }

  // A row or group on its way out still stands in the list; places are
  // counted without it.
  function liveChildren(parent) {
    return Array.from(parent.children).filter(child => !child.classList.contains("is-leaving"));
  }

  function renderItems() {
    const { itemsList: list, itemForm } = els();
    if (!list) return;
    if (!state.loaded) {
      closeMenu();
      if (itemForm) itemForm.hidden = true;
      if (state.loading && currentUser()) {
        list.setAttribute("aria-busy", "true");
        renderSkeleton(list);
      } else {
        list.removeAttribute("aria-busy");
        list.replaceChildren();
        view.sections.clear();
        view.rows.clear();
        state.rendered = false;
      }
      return;
    }
    list.setAttribute("aria-busy", "false");
    if (list.querySelector(".memory-skeleton")) list.replaceChildren();
    const animate = state.rendered && !App.motion?.reduced?.();

    // Typing in the open edit (or the add field) while the list is drawn
    // anew keeps the focus and the caret.
    const active = list.contains(document.activeElement) ? document.activeElement : null;
    const caret = active && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
    const focusEdit = state.focusEdit;
    state.focusEdit = false;

    const all = entries();
    const wanted = new Set(all.map(entry => entry.key));
    const groups = [...GROUPS];
    if (all.some(entry => entry.group === null)) groups.push(null);

    // Before anything is placed: a row that is gone, or goes to another
    // group, closes where it stands. Placed first, the rows after it jumped
    // up at once and it folded below them.
    view.rows.forEach((li, key) => {
      if (wanted.has(key)) return;
      view.rows.delete(key);
      if (animate) leaveRow(li);
      else li.remove();
    });

    // Sections in their fixed order; the unsorted one only while it has rows.
    groups.forEach((group, index) => {
      const key = group || "unsorted";
      let section = view.sections.get(key);
      if (!section) {
        section = buildSection(group);
        view.sections.set(key, section);
        if (animate) section.classList.add("is-new");
      }
      const spot = liveChildren(list)[index];
      if (spot !== section) list.insertBefore(section, spot || null);
    });
    view.sections.forEach((section, key) => {
      if (groups.includes(key === "unsorted" ? null : key)) return;
      view.sections.delete(key);
      if (animate && App.motion?.leave) App.motion.leave(section, () => section.remove(), { token: "state" });
      else section.remove();
    });

    // Moved to another group: a copy closes where it was (drawn open once,
    // so the fold has a height to start from), the row opens there.
    const moved = new Set();
    if (animate) {
      all.forEach(entry => {
        const li = view.rows.get(entry.key);
        const ul = view.sections.get(entry.group || "unsorted")?.querySelector(".memory-list");
        if (!li?.parentNode || !ul || li.parentNode === ul) return;
        const ghost = li.cloneNode(true);
        ghost.removeAttribute("data-key");
        ghost.classList.remove("is-new");
        li.parentNode.insertBefore(ghost, li);
        li.remove();
        ghost.getBoundingClientRect();
        leaveRow(ghost);
        moved.add(entry.key);
      });
    }

    groups.forEach(group => {
      const section = view.sections.get(group || "unsorted");
      const ul = section.querySelector(".memory-list");
      const rows = ordered(all.filter(entry => entry.group === group));
      rows.forEach((entry, index) => {
        let li = view.rows.get(entry.key);
        let arriving = moved.has(entry.key);
        if (!li) {
          li = document.createElement("li");
          buildRow(li, entry);
          view.rows.set(entry.key, li);
          arriving = animate;
        } else if (li.dataset.signature !== signature(entry, state.editingKey === entry.key)) {
          buildRow(li, entry);
        }
        const spot = liveChildren(ul)[index];
        if (spot !== li) ul.insertBefore(li, spot || null);
        if (arriving) {
          li.classList.add("is-new");
          li.classList.toggle("is-moved", moved.has(entry.key));
          li.addEventListener("animationend", () => li.classList.remove("is-new", "is-moved"), { once: true });
        }
      });
      section.classList.toggle("is-empty", !rows.length);
      section.classList.toggle("is-leftover-only", Boolean(rows.length) && rows.every(entry => entry.kind === "field"));
      const label = section.querySelector(".memory-add-label");
      if (label) label.textContent = rows.length ? "Add" : GROUP_HINTS[group];
      const cardNote = section.querySelector(".memory-card-note");
      if (cardNote) {
        cardNote.textContent = state.saved?.auto_memory
          ? "Agent sorts these into a group in its next daily tidy-up."
          : "Use ··· to move each one into a group.";
      }
    });

    placeAddForm();
    state.rendered = true;

    if (openMenu && !openMenu.button.isConnected) closeMenu();
    const openField = state.editingKey ? view.rows.get(state.editingKey)?.querySelector("textarea") : null;
    if (openField && (focusEdit || active?.classList?.contains("memory-edit-input"))) {
      requestAnimationFrame(() => {
        // A selection made before this frame must survive the initial focus.
        if (!openField.isConnected || document.activeElement === openField) return;
        openField.focus({ preventScroll: !focusEdit });
        if (caret && caret[0] !== null && active?.classList?.contains("memory-edit-input")) {
          openField.setSelectionRange(caret[0], caret[1]);
        } else if (focusEdit) {
          openField.setSelectionRange(openField.value.length, openField.value.length);
        }
      });
    } else if (active && active.isConnected && document.activeElement !== active) {
      active.focus({ preventScroll: true });
      if (caret && typeof active.setSelectionRange === "function") active.setSelectionRange(caret[0], caret[1]);
    }
    applySearch();
  }

  function renderCount() {
    const { itemsCount, itemsClear } = els();
    const count = state.items.length;
    const max = state.limits.items;
    if (itemsCount) {
      // Translated here, skipped by the page (data-i18n-skip): an open
      // pattern lives only under its context (docs/i18n.md).
      itemsCount.textContent = !state.loaded || !count ? ""
        : count >= max * 0.8 ? App.t("{count} of {max} memories", { count, max }, "memory count")
          : count === 1 ? App.t("1 memory", null, "memory count")
            : App.t("{count} memories", { count }, "memory count");
      itemsCount.dataset.full = count >= max ? "true" : "";
    }
    if (itemsClear) itemsClear.hidden = !count;
  }

  function renderNote() {
    const { noteCard, noteText: quote } = els();
    if (!noteCard) return;
    const text = state.loaded ? noteText() : "";
    noteCard.hidden = !text;
    if (quote) quote.textContent = text;
  }

  function renderAll() {
    renderItems();
    renderCount();
    renderNote();
    syncControls();
  }

  function syncItemControls() {
    const { itemsList, itemInput, itemAdd, itemsClear, search } = els();
    const disabled = !currentUser() || !state.loaded || state.itemsBusy || state.saving;
    if (itemInput) itemInput.readOnly = disabled;
    if (itemAdd) itemAdd.disabled = disabled || !itemInput?.value.trim();
    if (itemsClear) itemsClear.disabled = disabled;
    if (search) search.disabled = !state.loaded;
    // Buttons wait; a field only stops taking keys, so it keeps the focus.
    itemsList?.querySelectorAll("button").forEach(control => {
      control.disabled = disabled || (control.dataset.edit === "save"
        && !control.closest(".memory-edit")?.querySelector("textarea")?.value.trim());
    });
    itemsList?.querySelectorAll("textarea").forEach(field => { field.readOnly = disabled; });
  }

  // --- Writing ---------------------------------------------------------------

  function itemConflict() {
    setItemsStatus("Memory changed in the meantime. The list was reloaded; please try again.", "error");
  }

  async function changeItems(changes, successMessage) {
    if (!currentUser() || state.itemsBusy) return false;
    state.itemsBusy = true;
    setItemsStatus("Saving…", "muted");
    syncItemControls();
    try {
      const result = await api("POST", { changes, expected_revision: state.itemsRevision ?? 0 }, "/api/my/memory/items");
      // Adding or deleting another memory leaves an open edit open.
      if (changes.some(change => change.op === "update" && "item:" + change.id === state.editingKey && "text" in change)) {
        state.editingKey = null;
        state.editText = null;
      }
      state.itemsBusy = false;
      await acceptItems(result);
      setItemsStatus(successMessage, successMessage ? "ok" : "");
      return result || true;
    } catch (error) {
      state.itemsBusy = false;
      if (error.status === 409 && error.code === "revision_conflict") {
        const recovered = await reloadItems();
        // A failed read or a recovered draft already has its own message.
        if (recovered === false) {
          if (changes.some(change => "text" in change && "item:" + change.id === state.editingKey)) {
            state.editBase = entryFor(state.editingKey)?.text;
          }
          itemConflict();
        }
      } else if (error.code === "memory_full") {
        setItemsStatus(`Memory is full: ${state.limits.items} memories. Delete one to make room.`, "error");
      } else {
        setItemsStatus(App.userError(error, { fallback: "Memory couldn’t be saved. Try again." }), "error");
      }
      return false;
    } finally {
      state.itemsBusy = false;
      syncItemControls();
      // Refused without a redraw (a 5xx, the network): the open edit takes
      // the focus back if it lost it meanwhile; a later redraw must not.
      const lost = !document.activeElement || document.activeElement === document.body;
      if (state.focusEdit && lost) {
        (view.rows.get(state.editingKey)?.querySelector("textarea") || (state.addGroup ? els().itemInput : null))?.focus();
      }
      state.focusEdit = false;
    }
  }

  async function undoChange(changeId, handle, doneMessage) {
    if (!currentUser()) return;
    try {
      const restored = await api("POST", null, `/api/my/memory/changes/${encodeURIComponent(changeId)}/undo`);
      await acceptItems(restored);
      handle?.update?.({ message: doneMessage, action: null });
    } catch (error) {
      handle?.update?.({ message: App.userError(error, { fallback: "Memory couldn’t be restored. Try again." }), tone: "error", action: null });
    }
  }

  // A memory deleted by hand comes back with Undo, as it was (text, origin,
  // date), through the change's own undo.
  async function deleteItem(entry, { keyboard = false } = {}) {
    const neighbour = neighbourOf(entry.key);
    const result = await changeItems([{ op: "delete", id: entry.id }], "");
    if (!result) return;
    setItemsStatus("Memory deleted.", "ok");
    if (keyboard) neighbour?.focus({ preventScroll: true });
    const changeId = typeof result === "object" ? result.change_id : null;
    App.toast?.({
      message: "Memory deleted",
      key: "memory-item-deleted",
      action: changeId ? { label: "Undo", onAction: handle => undoChange(changeId, handle, "Memory restored") } : null,
    });
  }

  async function moveItem(entry, group, { keyboard = false } = {}) {
    const neighbour = neighbourOf(entry.key);
    const result = await changeItems([{ op: "update", id: entry.id, group }], "");
    if (!result) return;
    setItemsStatus(MOVED_MESSAGES[group] + ".", "ok");
    if (keyboard) {
      const moved = view.rows.get(entry.key)?.querySelector(".memory-row-more");
      if (moved) {
        moved.focus({ preventScroll: true });
        moved.scrollIntoView?.({ block: "nearest", behavior: App.motion?.reduced?.() ? "auto" : "smooth" });
      } else neighbour?.focus({ preventScroll: true });
    }
    const changeId = typeof result === "object" ? result.change_id : null;
    App.toast?.({
      message: MOVED_MESSAGES[group],
      key: "memory-item-moved",
      action: changeId ? { label: "Undo", onAction: handle => undoChange(changeId, handle, "Moved back") } : null,
    });
  }

  // Where the focus goes when a row leaves: the next row, else the one
  // before, else the group's Add.
  function neighbourOf(key) {
    const li = view.rows.get(key);
    if (!li) return null;
    const next = li.nextElementSibling || li.previousElementSibling;
    return next?.querySelector(".memory-row-text")
      || li.closest(".memory-card")?.querySelector(".memory-add") || null;
  }

  function startEdit(key) {
    if (!state.loaded || state.itemsBusy) return;
    closeMenu();
    if (state.addGroup) closeAdd();
    state.editingKey = key;
    state.editBase = entryFor(key)?.text;
    state.editText = null;
    state.focusEdit = true;
    renderItems();
    setItemsStatus("", "");
  }

  function cancelEdit({ focus = false } = {}) {
    const key = state.editingKey;
    if (!key) return;
    state.editingKey = null;
    state.editText = null;
    renderItems();
    if (focus) view.rows.get(key)?.querySelector(".memory-row-text")?.focus({ preventScroll: true });
  }

  async function saveEdit(edited, value) {
    // The row's own entry may be older than the list (read again meanwhile).
    const entry = entryFor(edited.key) || edited;
    const text = String(value || "").trim();
    if (!text) return false;
    if (text === entry.text || (entry.kind === "item" && text === state.editBase)) {
      cancelEdit({ focus: true });
      return true;
    }
    // A background read advances the list revision without replacing the
    // editor. The server can no longer detect a conflict with its old text.
    if (entry.kind === "item" && entry.text !== state.editBase) {
      state.editBase = entry.text;
      itemConflict();
      return false;
    }
    // Busy, the field stops taking keys; refused, the edit stays and has
    // the focus (changeItems).
    state.focusEdit = true;
    const ok = entry.kind === "field" ? await saveField(entry.field, text, "Updated.")
      : await changeItems([{ op: "update", id: entry.id, text: text.replace(/\s*\n+\s*/g, " ") }], "Updated.");
    if (ok && state.editingKey !== entry.key) {
      view.rows.get(entry.key)?.querySelector(".memory-row-text")?.focus({ preventScroll: true });
    }
    return Boolean(ok);
  }

  // A field of the old profile is written with the profile document; its
  // neighbours go along as they are saved.
  async function saveField(field, text, message) {
    const base = state.draftRevision ?? state.revision;
    const editing = state.editingKey === "field:" + field;
    const ok = await persist({ ...(state.saved || emptyProfile()), [field]: text }, "", { revision: base });
    if (ok) {
      if (editing) {
        state.editingKey = null;
        state.editText = null;
      }
      renderAll();
      setItemsStatus(message, "ok");
    } else {
      setItemsStatus(els().status?.textContent || "Memory couldn’t be saved. Try again.", "error");
    }
    return ok;
  }

  async function deleteField(entry) {
    const ok = await App.confirm?.({
      title: "Delete this from your earlier profile?",
      body: "It can’t be restored.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    const neighbour = neighbourOf(entry.key);
    if (state.editingKey === entry.key) {
      state.editingKey = null;
      state.editText = null;
    }
    if (await saveField(entry.field, "", "Deleted.")) neighbour?.focus({ preventScroll: true });
  }

  function openAdd(group) {
    if (!state.loaded || !GROUPS.includes(group)) return;
    closeMenu();
    if (state.editingKey) cancelEdit();
    const { itemForm, itemInput } = els();
    if (!itemForm || !itemInput) return;
    if (state.addGroup !== group) itemInput.value = "";
    state.addGroup = group;
    itemInput.placeholder = GROUP_HINTS[group];
    placeAddForm();
    autosize(itemInput);
    syncItemControls();
    itemInput.focus({ preventScroll: true });
    itemForm.scrollIntoView?.({ block: "nearest" });
  }

  function closeAdd({ focus = false } = {}) {
    const group = state.addGroup;
    const { itemForm, itemInput } = els();
    state.addGroup = null;
    if (itemInput) itemInput.value = "";
    if (itemForm) {
      itemForm.hidden = true;
      const note = itemForm.querySelector(".memory-edit-note");
      if (note) { note.textContent = ""; note.dataset.tone = ""; }
    }
    const section = group ? view.sections.get(group) : null;
    section?.querySelector(".memory-add")?.removeAttribute("hidden");
    if (state.writing && isEmptyProfile()) {
      state.writing = false;
      renderAll();
      if (focus) document.getElementById("memoryWriteStart")?.focus({ preventScroll: true });
      return;
    }
    if (focus) section?.querySelector(".memory-add")?.focus({ preventScroll: true });
  }

  function startWriting() {
    if (!state.loaded) return;
    state.writing = true;
    renderAll();
    openAdd(GROUPS[0]);
  }

  // The one add form stands in the group whose "Add" was pressed.
  function placeAddForm() {
    const { itemForm, itemsList } = els();
    if (!itemForm) return;
    view.sections.forEach(section => section.querySelector(".memory-add")?.removeAttribute("hidden"));
    const section = state.addGroup ? view.sections.get(state.addGroup) : null;
    if (!section || state.query) {
      itemForm.hidden = true;
      if (itemForm.parentNode !== itemsList?.parentNode && itemsList?.parentNode) itemsList.after(itemForm);
      return;
    }
    const slot = section.querySelector(".memory-add-slot");
    slot.querySelector(".memory-add")?.setAttribute("hidden", "");
    if (itemForm.parentNode !== slot) {
      const focused = itemForm.contains(document.activeElement) ? document.activeElement : null;
      slot.append(itemForm);
      focused?.focus({ preventScroll: true });
    }
    itemForm.hidden = false;
  }

  async function addItem(event) {
    event?.preventDefault();
    const { itemInput } = els();
    const text = (itemInput?.value || "").replace(/\s*\n+\s*/g, " ").trim();
    const group = state.addGroup;
    if (!text) return;
    state.focusEdit = true;
    if (await changeItems([{ op: "add", text, ...(group ? { group } : {}) }], "Saved.")) {
      itemInput.value = "";
      autosize(itemInput);
      syncItemControls();
      if (state.addGroup) itemInput.focus({ preventScroll: true });
    }
  }

  async function clearItems() {
    const count = state.items.length;
    if (!count || state.itemsBusy) return;
    const ok = await App.confirm?.({
      title: "Delete all memories?",
      body: count === 1 ? "Your 1 memory is deleted. This can’t be undone."
        : App.t("All {count} memories are deleted. This can’t be undone.", { count }),
      confirmLabel: "Delete all",
      danger: true,
    });
    if (!ok) return;
    state.itemsBusy = true;
    syncItemControls();
    try {
      await acceptItems(await api("DELETE", null, "/api/my/memory/items"));
      setItemsStatus("All saved memories deleted.", "ok");
      App.toast?.({ message: "All memories deleted", key: "memory-items-cleared" });
    } catch (error) {
      setItemsStatus(App.userError(error, { fallback: "Memory couldn’t be deleted. Try again." }), "error");
    } finally {
      state.itemsBusy = false;
      syncItemControls();
    }
  }

  async function reloadItems() {
    try {
      const result = await api("GET");
      if (!isDirty()) receiveProfile(result);
      return receiveItems(result);
    } catch (error) {
      setItemsStatus(App.userError(error, { fallback: "Memory couldn’t be loaded. Try again." }), "error");
    }
  }

  // The save went through, but the server could not read the list back
  // (`items_stale`): still a success; the list is read on its own.
  async function acceptItems(result) {
    if (result?.items_stale) await reloadItems();
    else receiveItems(result);
  }

  // An answer that carries the profile too (an import that took the note).
  async function acceptResult(result) {
    receiveProfile(result);
    await acceptItems(result);
    renderAll();
  }

  // --- The note of the old profile ---------------------------------------------

  async function deleteNote() {
    const ok = await App.confirm?.({
      title: "Delete your earlier note?",
      body: "It no longer goes with your questions. This can’t be undone.",
      confirmLabel: "Delete note",
      danger: true,
    });
    if (!ok) return;
    const saved = await persist({ ...(state.saved || emptyProfile()), notes: "" }, "Note deleted.");
    if (saved) document.getElementById("memoryImportButton")?.focus({ preventScroll: true });
  }

  // --- Search --------------------------------------------------------------------

  // Lower case, without accents, ß as ss; `map[i]` is where folded
  // character i stands in the original text.
  function fold(text) {
    let folded = "";
    const map = [];
    let at = 0;
    for (const char of String(text)) {
      const plain = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace("ß", "ss");
      for (let i = 0; i < plain.length; i += 1) map.push(at);
      folded += plain;
      at += char.length;
    }
    map.push(at);
    return { folded, map };
  }

  function queryWords(query) {
    return fold(query).folded.split(/\s+/).filter(Boolean);
  }

  function highlight(span, text, words) {
    if (!words.length) {
      if (span.childElementCount || span.textContent !== text) span.textContent = text;
      return;
    }
    const { folded, map } = fold(text);
    const ranges = [];
    words.forEach(word => {
      for (let at = folded.indexOf(word); at !== -1; at = folded.indexOf(word, at + word.length)) {
        ranges.push([map[at], map[at + word.length]]);
      }
    });
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    ranges.forEach(range => {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push(range.slice());
    });
    const parts = [];
    let from = 0;
    merged.forEach(([start, end]) => {
      if (start > from) parts.push(document.createTextNode(text.slice(from, start)));
      const mark = document.createElement("mark");
      mark.className = "memory-mark";
      mark.textContent = text.slice(start, end);
      parts.push(mark);
      from = end;
    });
    if (from < text.length) parts.push(document.createTextNode(text.slice(from)));
    span.replaceChildren(...parts);
  }

  function applySearch() {
    const { searchBox, search, searchResult, searchEmpty, searchEmptyText, section } = els();
    const offered = state.loaded && state.items.length + leftoverFields().length >= SEARCH_FROM;
    if (searchBox) searchBox.hidden = !offered;
    if (!offered && state.query) {
      state.query = "";
      if (search) search.value = "";
    }
    const words = queryWords(state.query);
    const searching = words.length > 0;
    section?.classList.toggle("is-filtering", searching);
    const all = entries();
    let found = 0;
    all.forEach(entry => {
      const li = view.rows.get(entry.key);
      if (!li) return;
      const match = !searching || words.every(word => fold(entry.text).folded.includes(word));
      li.hidden = !match;
      if (match) found += 1;
      const span = li.querySelector(".memory-text");
      if (span) highlight(span, entry.text, searching ? words : []);
    });
    view.sections.forEach(node => {
      node.hidden = searching && !node.querySelector(".memory-row:not([hidden]):not(.is-leaving)");
    });
    if (searchEmpty) searchEmpty.hidden = !searching || found > 0;
    if (searchEmptyText && searching && !found) {
      searchEmptyText.textContent = App.t("No memory matches “{query}”.", { query: state.query.trim() });
    }
    if (searchResult) {
      searchResult.textContent = !searching ? ""
        : found === 0 ? App.t("No memory matches “{query}”.", { query: state.query.trim() })
          : found === 1 ? "1 memory found." : App.t("{count} memories found.", { count: found });
    }
    placeAddForm();
  }

  function setQuery(value) {
    state.query = String(value || "");
    if (state.query.trim() && state.editingKey) cancelEdit();
    if (state.query.trim() && state.addGroup) closeAdd();
    applySearch();
  }

  // --- The "···" menu ----------------------------------------------------------
  // The chat menu's material (.bookmark-menu, layout.css) and keyboard
  // (App.popover.menuKeys). Inside the Settings dialog: on <body> it would
  // sit under the dialog's top layer. "Move to" fills the same menu with the
  // groups instead of opening a submenu: one popover at a time, and a phone
  // has no hover.

  function menuItem(icon, label, { role = "menuitem", action = "" } = {}) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "bookmark-menu-item";
    item.setAttribute("role", role);
    item.tabIndex = -1;
    if (action) item.dataset.action = action;
    item.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg>`;
    const text = document.createElement("span");
    text.textContent = label;
    item.append(text);
    return item;
  }

  // Below its "···" while it fits, else above; it comes out of that side
  // (App.popover.aim only guesses the side from the half of the window).
  // `size` is measured before the menu is first drawn, so its first frame
  // (@starting-style, overlays.css) already starts from the right side.
  function place(menu, anchor, [width, height] = [menu.offsetWidth, menu.offsetHeight]) {
    const bounds = anchor.getBoundingClientRect();
    const below = bounds.bottom + 4 + height <= window.innerHeight - 8;
    menu.style.left = `${Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = `${below ? bounds.bottom + 4 : Math.max(8, bounds.top - 4 - height)}px`;
    menu.style.setProperty("--popover-shift", below ? "-4px" : "4px");
    menu.style.setProperty("--popover-origin-y", below ? "0%" : "100%");
  }

  // The menu's size before it is in the page: a copy that never moves.
  function measure(menu, host) {
    const probe = menu.cloneNode(true);
    Object.assign(probe.style, { visibility: "hidden", transition: "none", left: "0", top: "0" });
    probe.setAttribute("aria-hidden", "true");
    host.append(probe);
    const size = [probe.offsetWidth, probe.offsetHeight];
    probe.remove();
    return size;
  }

  // "Move to" fills the open menu anew: it takes its new height from the
  // side it hangs from and the groups fade in, instead of a jump.
  function turnPage(menu, from) {
    if ((App.motion?.reduced?.() ?? false) || typeof menu.animate !== "function") return;
    const to = { height: menu.offsetHeight, top: parseFloat(menu.style.top) || 0 };
    if (Math.abs(to.height - from.height) < 1 && Math.abs(to.top - from.top) < 1) return;
    const timing = { duration: App.motion?.ms?.("state") ?? 200, easing: App.motion?.ease?.("standard") ?? "ease" };
    menu.classList.add("is-turning");
    const motion = menu.animate([
      { height: `${from.height}px`, top: `${from.top}px` },
      { height: `${to.height}px`, top: `${to.top}px` },
    ], timing);
    Array.from(menu.children).forEach(child => child.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, easing: App.motion?.ease?.("out") ?? "ease-out" }));
    const done = () => menu.classList.remove("is-turning");
    motion.onfinish = done;
    motion.oncancel = done;
  }

  function closeMenu({ focus = false } = {}) {
    if (!openMenu) return;
    const { menu, button: trigger, row } = openMenu;
    openMenu = null;
    if (App.popover) {
      App.popover.leave(menu, () => {
        App.popover.unregister(menu);
        menu.remove();
      });
    } else menu.remove();
    trigger.setAttribute("aria-expanded", "false");
    row?.classList.remove("has-menu");
    if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
  }

  function showMenu(trigger, key, { keyboard = false } = {}) {
    closeMenu();
    const entry = entryFor(key);
    if (!entry) return;
    const row = view.rows.get(key);
    const menu = document.createElement("div");
    menu.className = "bookmark-menu memory-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Memory options");
    menu.tabIndex = -1;
    const fill = () => {
      const parts = [];
      if (entry.kind === "item") parts.push(menuItem(ICONS.move, "Move to…", { action: "move" }));
      const remove = menuItem(ICONS.delete, "Delete", { action: "delete" });
      remove.classList.add("is-destructive");
      if (parts.length) {
        const divider = document.createElement("div");
        divider.className = "bookmark-menu-divider";
        divider.setAttribute("role", "separator");
        parts.push(divider);
      }
      parts.push(remove);
      menu.replaceChildren(...parts);
    };
    fill();
    const host = document.getElementById("systemPromptModal") || document.body;
    App.popover?.register(menu, { close: () => closeMenu() });
    App.popover?.opened(menu, { trigger });
    App.popover?.menuKeys?.(menu, { close: options => closeMenu(options), opener: trigger });
    // Measured in the words it shows (the page translates only once it is in).
    App.i18n?.translate?.(menu);
    place(menu, trigger, measure(menu, host));
    host.append(menu);
    trigger.setAttribute("aria-expanded", "true");
    row?.classList.add("has-menu");
    openMenu = { menu, button: trigger, row };

    const showPicker = fromKeys => {
      const label = document.createElement("p");
      label.className = "memory-menu-label";
      label.setAttribute("aria-hidden", "true");
      label.textContent = "Move to";
      const choices = GROUPS.filter(group => group !== entry.group).map(group => {
        const item = menuItem(ICONS.blank, GROUP_TITLES[group], { action: "group" });
        item.dataset.group = group;
        return item;
      });
      const draw = () => {
        menu.setAttribute("aria-label", "Move to");
        menu.replaceChildren(label, ...choices);
        App.i18n?.translate?.(menu);
      };
      // As a phone's sheet the groups come in as its next level, sideways.
      if (App.popover?.sheet?.() === menu) {
        App.popover.turn(menu, draw);
      } else {
        const from = { height: menu.offsetHeight, top: parseFloat(menu.style.top) || 0 };
        draw();
        place(menu, trigger);
        turnPage(menu, from);
      }
      if (fromKeys || keyboard) choices[0]?.focus({ preventScroll: true });
      else menu.focus({ preventScroll: true });
    };

    menu.addEventListener("click", event => {
      const item = event.target.closest(".bookmark-menu-item");
      if (!item) return;
      event.stopPropagation();
      const fromKeys = keyboard || event.detail === 0;
      if (item.dataset.action === "move") { showPicker(fromKeys); return; }
      closeMenu({ focus: false });
      if (item.dataset.action === "group") moveItem(entry, item.dataset.group, { keyboard: fromKeys });
      else if (item.dataset.action === "delete") {
        if (entry.kind === "field") deleteField(entry);
        else deleteItem(entry, { keyboard: fromKeys });
      }
    });
    const items = [...menu.querySelectorAll(".bookmark-menu-item")];
    if (keyboard) items[0]?.focus({ preventScroll: true });
    else menu.focus({ preventScroll: true });
  }

  // --- Export ----------------------------------------------------------------------
  // Built here from what is loaded: nothing to ask the server for, and the
  // file says what the reader sees.

  function exportFile(format) {
    const stamp = new Date();
    const day = stamp.toISOString().slice(0, 10);
    const items = ordered(entries().filter(entry => entry.kind === "item"));
    const byId = new Map(state.items.map(item => [item.id, item]));
    if (format === "json") {
      const data = {
        exported_at: stamp.toISOString(),
        source: "consens.io",
        groups: GROUPS,
        items: items.map(entry => {
          const item = byId.get(entry.id) || {};
          return { text: entry.text, group: entry.group, origin: item.origin || null,
            created_at: item.created_at || null, updated_at: item.updated_at || null };
        }),
      };
      const fields = Object.fromEntries(leftoverFields().map(field => [field, state.saved[field].trim()]));
      if (Object.keys(fields).length) data.earlier_profile = fields;
      if (noteText()) data.earlier_note = noteText();
      return { name: `consens-memory-${day}.json`, type: "application/json",
        text: JSON.stringify(data, null, 2) + "\n" };
    }
    const lines = [`# ${App.t("My memory on consens.io")}`, "",
      App.t("Exported {date}", { date: App.format.date(stamp, { year: true }) }), ""];
    [...GROUPS, null].forEach(group => {
      const rows = items.filter(entry => entry.group === group);
      const field = group && state.saved?.[group]?.trim();
      if (!rows.length && !field) return;
      lines.push(`## ${App.t(sectionTitle(group))}`, "");
      rows.forEach(entry => lines.push(`- ${entry.text}`));
      if (field) field.split("\n").filter(line => line.trim()).forEach(line => lines.push(`- ${line.trim()}`));
      lines.push("");
    });
    if (noteText()) lines.push(`## ${App.t("Your earlier note")}`, "", noteText(), "");
    return { name: `consens-memory-${day}.md`, type: "text/markdown", text: lines.join("\n") };
  }

  function download(format) {
    if (!state.loaded) return;
    const file = exportFile(format);
    App.saveFile(new Blob([file.text], { type: file.type + ";charset=utf-8" }), file.name);
    App.trackAppEvent?.("app_memory_exported", { format });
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

    const { enabled, auto, itemForm, itemInput, itemsClear, search } = els();
    enabled?.addEventListener("change", toggleEnabled);
    auto?.addEventListener("change", toggleAuto);
    itemForm?.addEventListener("submit", addItem);
    itemsClear?.addEventListener("click", clearItems);
    itemForm?.querySelector("[data-memory-add='cancel']")?.addEventListener("click", () => closeAdd({ focus: true }));
    itemInput?.addEventListener("input", () => { autosize(itemInput); syncItemControls(); syncCount(); });
    itemInput?.addEventListener("keydown", event => {
      if (App.isComposingKey(event)) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        addItem();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeAdd({ focus: true });
      }
    });
    // Leaving an empty add field closes it; a typed one stays.
    itemInput?.addEventListener("blur", () => {
      setTimeout(() => {
        if (state.addGroup && !itemInput.value.trim() && !itemForm?.contains(document.activeElement)) closeAdd();
      }, 0);
    });
    search?.addEventListener("input", () => setQuery(search.value));
    search?.addEventListener("keydown", event => {
      if (App.isComposingKey(event)) return;
      if (event.key === "Escape" && search.value) {
        event.preventDefault();
        event.stopPropagation();
        search.value = "";
        setQuery("");
      } else if (event.key === "ArrowDown" || event.key === "Enter") {
        const first = els().itemsList?.querySelector(".memory-row:not([hidden]) .memory-row-text");
        if (first) {
          event.preventDefault();
          first.focus();
        }
      }
    });
    document.getElementById("memorySearchClear")?.addEventListener("click", () => {
      if (search) search.value = "";
      setQuery("");
      search?.focus();
    });
    document.getElementById("memoryNoteDelete")?.addEventListener("click", deleteNote);
    document.getElementById("memoryNoteImport")?.addEventListener("click", event =>
      App.memoryImport?.open({ source: "note", opener: event.currentTarget }));
    ["memoryImportButton", "memoryImportStart"].forEach(id => {
      document.getElementById(id)?.addEventListener("click", event =>
        App.memoryImport?.open({ source: "text", opener: event.currentTarget }));
    });
    document.getElementById("memoryWriteStart")?.addEventListener("click", startWriting);
    document.getElementById("memoryExportMarkdown")?.addEventListener("click", () => download("markdown"));
    document.getElementById("memoryExportJson")?.addEventListener("click", () => download("json"));

    document.addEventListener("pointerdown", event => {
      if (openMenu && !openMenu.menu.contains(event.target) && !openMenu.button.contains(event.target)) closeMenu();
    }, true);
    window.addEventListener("resize", () => closeMenu(), { passive: true });
    // The list scrolled under an open menu: it follows its "···" while that
    // is in view, and closes once it is not. Closing on any scroll lost a
    // menu to a scroll still settling when it opened.
    document.addEventListener("scroll", event => {
      if (!openMenu || !(event.target instanceof Element) || !event.target.contains(openMenu.button)) return;
      const box = openMenu.button.getBoundingClientRect();
      const view = event.target.getBoundingClientRect();
      if (box.bottom <= view.top || box.top >= view.bottom) closeMenu();
      else place(openMenu.menu, openMenu.button);
    }, { passive: true, capture: true });

    // An Undo under an answer, Remember/Correct: read the list again. An
    // open edit keeps its text.
    window.addEventListener("consensio:memory-changed", () => {
      if (state.loaded) reloadItems();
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
      state.editBase = null;
      state.editingKey = null;
      state.editText = null;
      state.addGroup = null;
      state.writing = false;
      state.lastReview = null;
      state.loadFailed = false;
      state.query = "";
      if (els().search) els().search.value = "";
      closeMenu();
      App.memoryHistory?.reset?.();
      App.memoryConnections?.reset?.();
      renderAll();
      // Only drop the state, do NOT read: this event fires on every page
      // load of a signed-in account, and a fetch here would hang the read
      // the Settings opener deliberately defers onto every visit. With the
      // dialog open it reads at once -- or it would keep showing the
      // previous account's memory.
      if (settingsModalIsOpen() || !uid) {
        load();
        return;
      }
      writeSwitches(emptyProfile());
      setStatus("", "");
      syncControls();
    });

    // Settings is a dialog: read when it actually opens, instead of paying a
    // Firestore read on every page view -- and fresh every time: another
    // tab, the hint under an answer or Agent itself may have changed the
    // switches and the revision since. An open edit stays.
    document.getElementById("editSystemPromptBtn")?.addEventListener("click", () => load(true, { keepDraft: true, quiet: true }));

    writeSwitches(emptyProfile());
    renderAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }

  function snapshot() {
    return {
      loaded: state.loaded,
      profile: state.saved ? { ...state.saved } : null,
      revision: state.revision,
      items: state.items.map(item => ({ ...item })),
      itemsRevision: state.itemsRevision,
      limits: { ...state.limits },
      lastReview: state.lastReview,
    };
  }

  App.userMemory = {
    load, save, isDirty, enableAgentMemory,
    // For memory-history.js, memory-import.js and memory-connections.js.
    request: api, accept: acceptResult, reload: reloadItems, snapshot, exportFile,
    groups: GROUPS, groupTitle: group => sectionTitle(GROUPS.includes(group) ? group : null), importedFrom,
  };
})();
