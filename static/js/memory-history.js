/**
 * Settings › Memory › Recently changed (#memoryChanges): every change of
 * the last 30 days (GET /api/my/memory/changes, newest first) -- who made
 * it, when, and what it did, a changed sentence as a readable diff -- with
 * Undo where the server says it would still work (`undoable`).
 *
 * Read when the disclosure first opens, again whenever the list changes
 * while it is open; a change while it is closed makes the next opening
 * read. Builds on App.userMemory (user-memory.js).
 */
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // Who made a change, in the words of the panel.
  const SOURCES = {
    agent: "Agent",
    user: "You",
    edit: "You, from a chat",
    review: "Daily tidy-up",
    import: "Import",
    migration: "Moved from your profile fields",
  };
  const VERBS = { add: "Added", delete: "Deleted", update: "Changed", move: "Moved" };
  // The daily tidy-up names its latest change in the summary for a week.
  const REVIEW_SHOWN_DAYS = 7;

  const state = { loaded: false, loading: false, again: false, stale: true, changes: [], error: "", busy: "", failed: {}, focus: "" };

  function nodes() {
    return {
      details: document.getElementById("memoryChanges"),
      body: document.getElementById("memoryChangesBody"),
      hint: document.getElementById("memoryChangesHint"),
    };
  }

  function groupTitle(group) {
    return App.userMemory?.groupTitle?.(group) || "";
  }

  function span(className, text, { skip = false } = {}) {
    const node = document.createElement("span");
    if (className) node.className = className;
    node.textContent = text;
    if (skip) node.setAttribute("data-i18n-skip", "");
    return node;
  }

  // --- Diff --------------------------------------------------------------------
  // Words of the two sentences, the longest run they share kept, the rest
  // marked. Short sentences (300 characters at most): the plain table is
  // fast enough.
  // Words, spaces and punctuation apart: "shifts," keeps "shifts".
  function words(text) {
    return String(text || "").split(/(\s+|[.,;:!?()"“”„])/).filter(Boolean);
  }

  function diff(before, after) {
    const a = words(before), b = words(after);
    const table = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    const parts = [];
    const push = (kind, text) => {
      const last = parts[parts.length - 1];
      if (last && last.kind === kind) last.text += text;
      else parts.push({ kind, text });
    };
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { push("same", a[i]); i += 1; j += 1; }
      else if (table[i + 1][j] >= table[i][j + 1]) { push("del", a[i]); i += 1; }
      else { push("ins", b[j]); j += 1; }
    }
    while (i < a.length) { push("del", a[i]); i += 1; }
    while (j < b.length) { push("ins", b[j]); j += 1; }
    return parts;
  }

  // Inline where most of the sentence stayed; otherwise before over after.
  function diffNode(before, after) {
    const parts = diff(before, after);
    const kept = parts.filter(part => part.kind === "same" && part.text.trim()).reduce((sum, part) => sum + part.text.length, 0);
    const wrap = document.createElement("span");
    wrap.className = "memory-diff";
    const shown = document.createElement("span");
    shown.setAttribute("aria-hidden", "true");
    shown.setAttribute("data-i18n-skip", "");
    if (kept >= Math.max(before.length, after.length) * 0.4) {
      parts.forEach(part => {
        if (part.kind === "same") shown.append(document.createTextNode(part.text));
        else {
          const mark = document.createElement(part.kind === "del" ? "del" : "ins");
          mark.textContent = part.text;
          shown.append(mark);
        }
      });
    } else {
      wrap.classList.add("is-rewrite");
      const old = document.createElement("del");
      old.textContent = before;
      const fresh = document.createElement("ins");
      fresh.textContent = after;
      shown.append(old, fresh);
    }
    // A screen reader hears both sentences whole, not the marks.
    const spoken = span("visually-hidden", App.t("Before: {before} After: {after}", { before, after }), { skip: true });
    wrap.append(shown, spoken);
    return wrap;
  }

  // --- One change ----------------------------------------------------------------

  function opKind(op) {
    if (op.op !== "update") return op.op;
    const before = op.before || {}, after = op.after || {};
    return before.text !== after.text ? "update" : "move";
  }

  function whereNode(op, kind) {
    const where = document.createElement("span");
    where.className = "memory-op-where";
    if (kind === "move") {
      const from = groupTitle(op.before?.group ?? null), to = groupTitle(op.after?.group ?? null);
      const shown = document.createElement("span");
      shown.setAttribute("aria-hidden", "true");
      shown.append(span("", from), span("memory-op-arrow", "→"), span("", to));
      where.append(shown, span("visually-hidden", App.t("From {from} to {to}", { from: App.t(from), to: App.t(to) }), { skip: true }));
      return where;
    }
    const side = kind === "delete" ? op.before : op.after;
    if (kind === "update" && (op.before?.group ?? null) === (op.after?.group ?? null)) return null;
    where.append(span("", groupTitle(side?.group ?? null)));
    return where;
  }

  function opNode(op) {
    const kind = opKind(op);
    const row = document.createElement("li");
    row.className = "memory-op";
    row.dataset.op = kind;
    row.append(span("memory-op-verb", VERBS[kind] || VERBS.update));
    const body = document.createElement("span");
    body.className = "memory-op-body";
    if (kind === "update") {
      body.append(diffNode(op.before?.text || "", op.after?.text || ""));
    } else {
      const text = (kind === "delete" ? op.before?.text : op.after?.text) || "";
      const node = document.createElement(kind === "delete" ? "del" : "span");
      node.className = "memory-op-text";
      node.textContent = text;
      node.setAttribute("data-i18n-skip", "");
      body.append(node);
    }
    const where = whereNode(op, kind);
    if (where) body.append(where);
    row.append(body);
    return row;
  }

  function when(at) {
    const stamp = Date.parse(at || "");
    if (!Number.isFinite(stamp)) return null;
    const node = document.createElement("time");
    node.className = "memory-change-when";
    node.dateTime = new Date(stamp).toISOString();
    node.textContent = App.format.relative(stamp);
    node.title = App.format.dateTime ? App.format.dateTime(stamp) : "";
    node.setAttribute("data-i18n-skip", "");
    return node;
  }

  function changeNode(change) {
    const item = document.createElement("li");
    item.className = "memory-change";
    item.dataset.changeId = change.id;
    item.classList.toggle("is-undone", Boolean(change.undone));
    const head = document.createElement("div");
    head.className = "memory-change-head";
    const who = document.createElement("p");
    who.className = "memory-change-who";
    const named = change.source === "import" ? App.userMemory?.importedFrom?.(change.imported_from) : null;
    who.append(span("memory-change-source", named || SOURCES[change.source] || SOURCES.user));
    const stamp = when(change.at);
    if (stamp) who.append(stamp);
    if (change.undone) who.append(span("memory-change-state", "Undone"));
    head.append(who);
    if (change.undoable && !change.undone) {
      const undo = document.createElement("button");
      undo.type = "button";
      undo.className = "memory-change-undo";
      undo.textContent = state.busy === change.id ? "Undoing…" : "Undo";
      undo.disabled = Boolean(state.busy);
      undo.dataset.changeId = change.id;
      undo.setAttribute("aria-label", undoLabel(change));
      undo.addEventListener("click", () => undoChange(change));
      head.append(undo);
    }
    item.append(head);
    const ops = document.createElement("ul");
    ops.className = "memory-change-ops";
    (Array.isArray(change.ops) ? change.ops : []).forEach(op => ops.append(opNode(op)));
    item.append(ops);
    if (change.note_cleared) {
      const note = document.createElement("p");
      note.className = "memory-change-note";
      note.textContent = change.undone ? "Your earlier note came back with Undo." : "Your earlier note was removed with it.";
      item.append(note);
    }
    const failed = state.failed[change.id];
    if (failed) {
      const error = document.createElement("p");
      error.className = "memory-change-error";
      error.setAttribute("role", "alert");
      error.textContent = failed;
      item.append(error);
    }
    return item;
  }

  function undoLabel(change) {
    const count = Array.isArray(change.ops) ? change.ops.length : 0;
    const source = change.source;
    if (source === "review") return "Undo this tidy-up";
    if (source === "import") return count === 1 ? "Undo this import of 1 memory" : App.t("Undo this import of {count} memories", { count });
    if (source === "agent") return "Undo this change by Agent";
    if (source === "edit") return "Undo this change from a chat";
    return "Undo this change";
  }

  function skeleton() {
    const wrap = document.createElement("div");
    wrap.className = "memory-changes-skeleton skeleton-group";
    wrap.setAttribute("aria-hidden", "true");
    ["38%", "64%", "30%", "71%", "34%", "58%"].forEach((width, index) => {
      const line = document.createElement("span");
      line.className = "skeleton" + (index % 2 ? "" : " is-head");
      line.style.width = width;
      wrap.append(line);
    });
    return wrap;
  }

  // While "Recently changed" is open, its height follows what it shows
  // (the skeleton becomes the list, an Undo takes a change away) in one
  // soft move instead of a jump. While disclosure.js still opens it to the
  // height it measured, the new content waits for that to end; reversed,
  // it goes in at once and folds with the rest.
  let glide = null;
  let waiting = false;

  function render() {
    const { details, body } = nodes();
    renderHint();
    if (!body) return;
    const opening = details?.dataset.disclosing === "open";
    if (opening) {
      if (waiting) return;
      waiting = true;
      const until = Date.now() + 1000;
      const later = () => {
        if (details.dataset.disclosing === "open" && Date.now() < until) { requestAnimationFrame(later); return; }
        waiting = false;
        render();
      };
      requestAnimationFrame(later);
      return;
    }
    const soft = Boolean(details?.open) && !details.dataset.disclosing
      && !(App.motion?.reduced?.() ?? false) && typeof details.animate === "function";
    const from = soft ? details.getBoundingClientRect().height : 0;
    if (glide) { glide.cancel(); glide = null; }
    fill(body);
    if (!soft) return;
    const to = details.getBoundingClientRect().height;
    if (Math.abs(to - from) < 1) return;
    details.classList.add("is-resizing");
    const motion = details.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: App.motion?.ms?.("state") ?? 200,
      easing: App.motion?.ease?.("standard") ?? "ease",
    });
    glide = motion;
    const end = () => {
      if (glide === motion) glide = null;
      details.classList.remove("is-resizing");
    };
    motion.onfinish = end;
    motion.oncancel = end;
  }

  function fill(body) {
    body.setAttribute("aria-busy", state.loading ? "true" : "false");
    if (state.loading && !state.loaded) {
      body.replaceChildren(skeleton());
      return;
    }
    if (state.error && !state.loaded) {
      const line = document.createElement("p");
      line.className = "memory-changes-empty";
      line.textContent = state.error + " ";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "memory-quiet-btn";
      retry.textContent = "Try again";
      retry.addEventListener("click", () => fetchChanges());
      line.append(retry);
      body.replaceChildren(line);
      return;
    }
    if (!state.changes.length) {
      const empty = document.createElement("p");
      empty.className = "memory-changes-empty";
      empty.textContent = "No changes in the last 30 days.";
      body.replaceChildren(empty);
      return;
    }
    const focused = state.focus || (body.contains(document.activeElement) ? document.activeElement.dataset.changeId : null);
    const list = document.createElement("ol");
    list.className = "memory-change-list";
    state.changes.forEach(change => list.append(changeNode(change)));
    body.replaceChildren(list);
    // An Undo that leaves its row keeps the focus on that change.
    if (focused) {
      const row = Array.from(list.children).find(child => child.dataset.changeId === focused);
      const target = row?.querySelector(".memory-change-undo:not(:disabled)") || row;
      if (target === row && row) row.tabIndex = -1;
      target?.focus?.({ preventScroll: true });
    }
  }

  // The summary names the latest tidy-up while it is fresh; otherwise what
  // the list holds.
  function renderHint() {
    const { hint } = nodes();
    if (!hint) return;
    const review = App.userMemory?.snapshot?.().lastReview;
    const stamp = Date.parse(review?.at || "");
    const changed = review ? (review.added || 0) + (review.updated || 0) + (review.deleted || 0) : 0;
    const fresh = Number.isFinite(stamp) && Date.now() - stamp < REVIEW_SHOWN_DAYS * 86400000;
    if (!review?.change_id || review.undone || !changed || !fresh) {
      if (hint.dataset.review !== "") {
        hint.dataset.review = "";
        hint.replaceChildren(document.createTextNode("Every change from the last 30 days, with Undo."));
      }
      return;
    }
    const date = App.format.date(stamp);
    const parts = [`Last tidy-up from your chats: ${date}`];
    let n = review.added || 0;
    if (n) parts.push(`${n} added`);
    n = review.updated || 0;
    if (n) parts.push(`${n} updated`);
    n = review.deleted || 0;
    if (n) parts.push(`${n} removed`);
    const key = parts.join("|");
    if (hint.dataset.review === key) return;
    hint.dataset.review = key;
    hint.replaceChildren(...parts.map(text => span("memory-changes-part", text)));
  }

  async function fetchChanges() {
    if (!App.userMemory?.request) return;
    if (state.loading) { state.again = true; return; }
    state.loading = true;
    state.again = false;
    render();
    try {
      const data = await App.userMemory.request("GET", null, "/api/my/memory/changes");
      state.changes = Array.isArray(data?.changes) ? data.changes.filter(change => change && change.id) : [];
      state.loaded = true;
      state.stale = false;
      state.error = "";
    } catch (error) {
      state.error = App.userError(error, { fallback: "Changes couldn’t be loaded." });
    } finally {
      state.loading = false;
      render();
    }
    if (state.again) fetchChanges();
  }

  async function undoChange(change) {
    if (state.busy) return;
    state.busy = change.id;
    state.focus = change.id;
    delete state.failed[change.id];
    render();
    try {
      const result = await App.userMemory.request("POST", null, `/api/my/memory/changes/${encodeURIComponent(change.id)}/undo`);
      await App.userMemory.accept(result);
      // The undo of an import that took the note answers without the
      // profile: read it, so the note shows again.
      if (change.note_cleared) await App.userMemory.load(true, { keepDraft: true, quiet: true });
      App.toast?.({ message: "Change undone", key: "memory-change-undone" });
    } catch (error) {
      state.failed[change.id] = App.userError(error, { fallback: "This change couldn’t be undone. Try again." });
    } finally {
      state.busy = "";
    }
    await fetchChanges();
    state.focus = "";
  }

  // user-memory.js: the list was read again or changed.
  function listChanged() {
    renderHint();
    const { details } = nodes();
    if (details?.open && state.loaded) fetchChanges();
    else state.stale = true;
  }

  function reset() {
    Object.assign(state, { loaded: false, loading: false, again: false, stale: true, changes: [], error: "", busy: "", failed: {}, focus: "" });
    const { details, body } = nodes();
    if (details) details.open = false;
    body?.replaceChildren();
    renderHint();
  }

  function bind() {
    const { details } = nodes();
    if (!details || details.dataset.bound) return;
    details.dataset.bound = "true";
    // Ahead of disclosure.js (it listens on the document): the first open
    // puts the skeleton in before the height it opens to is measured, so it
    // opens softly instead of jumping when the skeleton arrives.
    details.querySelector(":scope > summary")?.addEventListener("click", () => {
      if (glide) { glide.cancel(); glide = null; }
      if (!details.open && !state.loading && (state.stale || !state.loaded)) fetchChanges();
    });
    details.addEventListener("toggle", () => {
      if (details.open && !state.loading && (state.stale || !state.loaded)) fetchChanges();
    });
    renderHint();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();

  App.memoryHistory = { listChanged, reset, refresh: fetchChanges, diff };
})();
