// App.lineNotes: comments on lines an answer changed and on parts of a running
// project (docs/connect.md, "Geänderte Zeilen kommentieren" and "Draufzeigen").
// They wait over the message field and go out with the next message, never by
// themselves.
//
//   on(box, lines, {source, noteSource?, path, rows, drafts?, cut})  makes the lines of a difference take
//        comments. `source`: the chat and the answer the difference is of,
//        rows: [{node, button, at, kind, text, was, is}], `at` its place in the
//        computer's list, was/is its number before and after the change
//   pointed(spot)  a part of a running project (project-view.js): {name, page,
//        project, facts: [line, …]}. It may wait without words of its own
//   set(notes), list(), has(), clear()    what waits over the field
//   compose(notes), read(text), span(text) the block in a message and back
//   place(note), fill(element, notes), brief(text)   how it is shown
//
// The waiting ones belong to the draft: composer-quote.js hands them on.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t?.(text, vars) ?? text.replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? "");

  // --- In the message ----------------------------------------------------------------
  // Read by the model as it stands and by this page to show it quietly. Every
  // line of an excerpt and of a comment has its own sign in front, so nothing
  // in a file or a comment can end the block or begin another one.
  const MARKER = "Comments on changed lines:"; // i18n-ignore
  const MARKERS = [MARKER, "Parts of the running project, as its page shows them:", "Comments on changed lines and parts of the running project:"]; // i18n-ignore
  const SPOT = /^\[(\d+)\] (.+), on the page (\S+) of “([^“”]*)”$/;
  const HEAD = /^\[(\d+)\] (.+), lines? (\d+)(?:-(\d+))?( before the change)?( \(outdated\))?$/;
  const EXCERPT = /^\|(?: ([-+ …]?)(.*))?$/;
  const MOST_LINES = 20;
  const LINE_CHARS = 200;
  const EXCERPT_CHARS = 1500;
  const MOST_CHARS = 2000;
  const oneLine = value => String(value ?? "").replace(/[\r\n\u2028\u2029]+/g, " ");

  function excerpt(rows) {
    const lines = [];
    let left = EXCERPT_CHARS;
    for (const { kind, text } of rows) {
      const line = oneLine(text), short = line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS - 1)}…` : line;
      left -= short.length;
      if (lines.length === MOST_LINES || left < 0) { lines.push(["…", ""]); break; }
      lines.push([kind === "+" || kind === "-" ? kind : " ", short]);
    }
    return lines;
  }

  function compose(notes) {
    if (!notes?.length) return "";
    const marker = MARKERS[!notes.some(({ spot }) => spot) ? 0 : notes.every(({ spot }) => spot) ? 1 : 2];
    return [marker, ...notes.map(({ path, first, last, before, lines, text, spot, stale }, index) => [
      spot ? `[${index + 1}] ${oneLine(path)}, on the page ${spot.page} of “${spot.project}”` // i18n-ignore
        : `[${index + 1}] ${oneLine(path)}, ${first === last ? `line ${first}` : `lines ${first}-${last}`}${before ? " before the change" : ""}${stale ? " (outdated)" : ""}`, // i18n-ignore
      ...lines.map(([sign, words]) => `| ${sign}${words}`),
      ...(text.trim() ? [`↳ ${text.trim().replace(/\r?\n/g, "\n› ")}`] : [])].join("\n"))].join("\n\n");
  }

  // The notes that begin at `at`, and where they end.
  function parse(text, at) {
    const lines = text.slice(at).split("\n");
    const notes = [];
    let line = 0, end = at;
    for (;;) {
      const spot = SPOT.exec(lines[line] ?? ""), head = spot || HEAD.exec(lines[line] ?? "");
      if (!head || Number(head[1]) !== notes.length + 1) break;
      let ahead = line + 1;
      const found = [];
      for (let match; (match = EXCERPT.exec(lines[ahead] ?? "")); ahead += 1) found.push([match[1] || " ", match[2] || ""]);
      const said = lines[ahead]?.startsWith("↳ ");
      if (!said && !spot) break;
      const words = said ? [lines[ahead].slice(2)] : [];
      if (said) for (ahead += 1; lines[ahead]?.startsWith("›"); ahead += 1) words.push(lines[ahead].slice(2));
      const [, , path, first, last, before, stale] = head;
      if (spot) notes.push({ path, spot: { page: first, project: last }, lines: found, text: words.join("\n") });
      else notes.push({ path, first: Number(first), last: Number(last || first), before: Boolean(before), ...(stale && { stale: true }), lines: found, text: words.join("\n") });
      end = at + lines.slice(0, ahead).join("\n").length;
      if (lines[ahead] !== "") break;
      line = ahead + 1;
    }
    return { notes, end };
  }

  // Where the block stands in a message: {start, end, notes}, or null.
  function span(message) {
    const text = String(message ?? "");
    const all = MARKERS.map(marker => {
      for (let at = text.lastIndexOf(marker); at >= 0; at = at ? text.lastIndexOf(marker, at - 1) : -1) {
        const from = at + marker.length + 2;
        if ((at && text.slice(at - 2, at) !== "\n\n") || text.slice(from - 2, from) !== "\n\n") continue;
        const { notes, end } = parse(text, from);
        if (notes.length) return { start: at, end, notes };
      }
      return null;
    }).filter(Boolean);
    return all.sort((one, other) => other.start - one.start)[0] || null;
  }

  // A message that ends with comments: {typed, notes}, or null.
  function read(message) {
    const text = String(message ?? "").trimEnd(), found = span(text);
    return found && found.end >= text.length ? { typed: text.slice(0, found.start).trimEnd(), notes: found.notes } : null;
  }

  // --- How it is shown -----------------------------------------------------------------
  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  // The user's words, a path and a line are never looked up as page text.
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  const nameOf = path => path.slice(path.lastIndexOf("/") + 1);
  const linesOf = ({ first, last, before }) => first === last ? t(before ? "Removed line {line}" : "Line {line}", { line: first })
    : t(before ? "Removed lines {first}–{last}" : "Lines {first}–{last}", { first, last });
  function place(note) {
    if (note.spot) return `${note.path} · ${note.spot.page === "/" ? note.spot.project || "/" : note.spot.page}`;
    const label = `${nameOf(note.path)} · ${linesOf(note)}`;
    return note.stale ? t("Outdated · {place}", { place: label }) : label;
  }
  function counted(notes) {
    const count = notes.length;
    if (notes.some(({ spot }) => spot)) return count === 1 ? t("1 part of the running project") : t("{count} comments on the project", { count });
    return count === 1 ? t("1 comment on changed lines") : t("{count} comments on changed lines", { count });
  }

  function placeNode(note, className) {
    const node = given(el("span", className, place(note)));
    // Of a part of the page all that goes along with it.
    node.title = note.spot ? note.lines.map(([, words]) => words).join("\n") : note.path;
    return node;
  }
  function fill(element, notes) {
    for (const note of notes) {
      const box = el("span", "thread-ask-note");
      box.append(placeNode(note, "thread-ask-note-place"), ...(note.text ? [given(el("span", "thread-ask-note-text", note.text))] : []));
      element.append(box);
    }
  }
  // One line for a place that has only one: the typed words, else how many
  // comments, else the passage. How a message carries them is no text to read.
  function brief(message) {
    const text = String(message ?? ""), { typed, quote, items, lines } = App.quote?.split(text) || {};
    const found = read(lines ? text.slice(0, span(text).end) : text);
    if (found) return found.typed || counted(found.notes);
    return quote ? typed.trim() || items?.[0]?.text || quote : text;
  }

  // --- The one open editor ----------------------------------------------------------------
  const desk = window.matchMedia?.("(hover: hover) and (pointer: fine)");

  function cross(label, run) {
    const button = el("button", "line-note-remove");
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = '<svg class="close-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    button.addEventListener("click", run);
    return button;
  }

  // `done(text)` gets the words, "" takes a note away; `cancel()` leaves it as it was.
  // `free`: it may stay without words.
  function editor({ label, text = "", free = false, done, cancel }) {
    const node = el("div", "line-note-editor");
    const field = given(el("textarea", "line-note-field"));
    field.rows = 1;
    field.maxLength = MOST_CHARS;
    field.value = text;
    const name = words => { field.placeholder = words; field.setAttribute("aria-label", words); };
    name(label);
    const button = (className, words, run) => {
      const made = el("button", className, words);
      made.type = "button";
      made.addEventListener("click", run);
      return made;
    };
    const save = button("line-note-save", t(text ? "Save" : "Add"), () => finish());
    const usable = () => { save.disabled = !field.value.trim() && !text && !free; };
    const grow = () => { field.style.height = "auto"; if (field.scrollHeight) field.style.height = `${field.scrollHeight}px`; };
    function finish() {
      const words = field.value.trim();
      if (words || text || free) done(words);
    }
    field.addEventListener("input", () => { usable(); grow(); });
    field.addEventListener("focus", grow);
    node.addEventListener("keydown", event => {
      // Nothing of the page's own keys: Escape there would stop the answer.
      event.stopPropagation();
      if (App.isComposingKey?.(event) || event.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); cancel(); }
      // A finger's keyboard has one Enter, and it makes lines there.
      else if (event.key === "Enter" && event.target === field && !event.shiftKey && (desk?.matches || event.metaKey || event.ctrlKey)) { event.preventDefault(); finish(); }
    });
    const actions = el("div", "line-note-actions");
    actions.append(button("line-note-cancel", t("Cancel"), () => cancel()), save);
    node.append(field, actions);
    usable();
    return { node, field, name, words: () => field.value, grow };
  }

  // --- What waits over the field ------------------------------------------------------------
  let notes = [];
  let box = null;
  // The note whose words are open there.
  let changing = null;

  const field = () => document.getElementById("questionInput");
  const has = () => notes.length > 0;
  const list = () => notes.map(note => ({ ...note }));

  function set(next) {
    notes = (Array.isArray(next) ? next : []).filter(note => note?.path && (note.text || note.spot)).map(note => ({ ...note }));
    changing = null;
    changed();
  }
  const clear = () => { if (notes.length) set([]); };
  function changed() {
    const active = [...views].filter(view => view.box.isConnected);
    for (const note of notes) if (note.source && active.length) App.lineSelection.align(note, active.filter(view => matches(note, view)), LINE_CHARS);
    App.chatList?.draftsChanged?.();
    draw();
    for (const view of views) paint(view);
    if (notes.length) App.composer?.expand?.();
    if (App.agentChat?.isSelected?.()) window.updateQuestionInputAccess?.();
  }
  function change(note, words) {
    const at = notes.indexOf(note);
    if (at < 0) return;
    if (words || note.spot) note.text = words;
    else notes.splice(at, 1);
    changed();
  }
  function remove(note) {
    notes = notes.filter(one => one !== note);
    changed();
  }

  // Foreign words: each fact is one line behind its sign, like a line of a file.
  function pointed({ name, page, project, facts }) {
    const short = (value, most) => oneLine(value).replace(/[“”]/g, '"').slice(0, most).trim();
    notes.push({ path: short(name, 120) || "…", spot: { page: short(page, 300).replace(/\s/g, "%20") || "/", project: short(project, 60) },
      lines: facts.slice(0, MOST_LINES).map(fact => [" ", oneLine(fact).slice(0, 2 * LINE_CHARS)]), text: "" });
    changed();
    return notes.at(-1);
  }

  function draw() {
    const input = field(), host = input?.closest(".chat-input-container") || input?.parentElement;
    if (!host) return;
    if (!box) {
      box = el("div", "composer-lines");
      box.id = "composerLines";
      box.setAttribute("role", "group");
    }
    if (box.nextElementSibling !== input) input.before(box);
    box.hidden = !notes.length;
    box.setAttribute("aria-label", counted(notes));
    box.replaceChildren(...notes.map(note => {
      const row = el("div", "composer-line");
      if (changing === note) {
        const close = () => { changing = null; draw(); };
        const own = editor({ label: t("Comment"), text: note.text, free: Boolean(note.spot), cancel() { close(); field().focus({ preventScroll: true }); },
          done(words) { changing = null; change(note, words); field().focus({ preventScroll: true }); } });
        row.classList.add("is-open");
        row.append(placeNode(note, "composer-line-place"), own.node);
        requestAnimationFrame(() => { own.field.focus({ preventScroll: true }); own.field.setSelectionRange(note.text.length, note.text.length); });
        return row;
      }
      const words = el("button", "composer-line-words");
      words.type = "button";
      words.title = t("Change the comment");
      words.append(placeNode(note, "composer-line-place"), given(el("span", "composer-line-text", note.text)));
      words.addEventListener("click", () => { changing = note; draw(); });
      row.append(words, cross(t("Remove the comment on {place}", { place: place(note) }), () => {
        const at = notes.indexOf(note);
        remove(note);
        (box.querySelectorAll(".line-note-remove")[Math.min(at, notes.length - 1)] || field()).focus({ preventScroll: true });
      }));
      return row;
    }));
  }

  // --- In a difference -------------------------------------------------------------------------
  // Every difference on the page: {box, lines, source, path, rows}
  const views = new Set();
  // The comment being written: {source, path, view, from, to, anchor, note?, edit}.
  // It outlives its place, so a file closed and opened again still has it.
  let open = null;
  const writing = () => Boolean(open?.edit.words().trim());

  // An editor belongs to this revision. A saved comment can move with the same excerpt.
  const same = (one, other) => one.source === other.source && one.path === other.path;
  const matches = (note, view) => note.source === view.noteSource && note.path === view.path;

  function target(view, from, to) {
    const rows = view.rows.slice(from, to + 1);
    const note = { ...App.lineSelection.about(view, from, to), source: view.noteSource, at: [rows[0].at, rows.at(-1).at], lines: excerpt(rows) };
    // A click identifies this occurrence, but a surviving duplicate cannot identify it after a redraw.
    if (!App.lineSelection.locate(view, note, LINE_CHARS)) note.ambiguousOrigin = true;
    return note;
  }

  const labelOf = (view, from, to) => {
    const { first, last, before } = App.lineSelection.about(view, from, to);
    return first === last ? t(before ? "Comment on removed line {line}" : "Comment on line {line}", { line: first })
      : t(before ? "Comment on removed lines {first}–{last}" : "Comment on lines {first}–{last}", { first, last });
  };

  function paint(view) {
    view.seen ||= view.box.isConnected;
    if (view.seen && !view.box.isConnected) { views.delete(view); return; }
    for (const node of view.lines.querySelectorAll(":scope > .line-note")) node.remove();
    const here = open?.view === view ? open : null;
    const range = App.lineSelection.of(view) || here;
    const own = notes.filter(note => !note.stale && view.ranges.get(note));
    view.rows.forEach((row, index) => {
      row.node.classList.toggle("is-picked", Boolean(range) && index >= range.from && index <= range.to);
      row.node.classList.toggle("is-noted", own.some(note => {
        const { from, to } = view.ranges.get(note);
        return index >= from && index <= to;
      }));
    });
    for (const note of [...own].reverse()) {
      if (here?.note === note) continue;
      const { from, to } = view.ranges.get(note);
      const last = view.rows[to];
      const node = el("div", "line-note");
      const words = given(el("button", "line-note-text", note.text));
      words.type = "button";
      words.title = t("Change the comment");
      words.addEventListener("click", () => begin(view, from, to, { note, focus: true }));
      node.append(words, cross(t("Remove the comment on {place}", { place: place(note) }), () => {
        change(note, "");
        focusRow(view, view.rows.indexOf(last));
      }));
      last.node.after(node);
    }
    if (here?.target.stale) {
      if (here.edit.node.parentNode !== view.lines) view.lines.append(here.edit.node);
      if (!here.warning) {
        here.warning = given(el("strong", "line-note-warning", place(here.target)));
        here.edit.node.prepend(here.warning);
      }
      here.edit.name(place(here.target));
      here.edit.grow();
    } else if (here) {
      here.warning?.remove();
      here.warning = null;
      const last = view.rows[here.to].node;
      // A field that is moved loses its focus.
      if (last.nextElementSibling !== here.edit.node) last.after(here.edit.node);
      here.edit.name(labelOf(view, here.from, here.to));
      here.edit.grow();
    }
  }

  function rove(view, index) {
    view.rows[view.at]?.button.setAttribute("tabindex", "-1");
    view.at = index;
    view.rows[index]?.button.setAttribute("tabindex", "0");
  }
  function focusRow(view, index) {
    const row = view.rows[index];
    if (!row) return;
    rove(view, index);
    row.button.focus({ preventScroll: true });
    row.button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  function end({ focus = true } = {}) {
    if (!open) return;
    const { view, edit, to } = open;
    const held = edit.node.contains(document.activeElement);
    open = null;
    edit.node.remove();
    if (!view) return;
    paint(view);
    if (focus && held) focusRow(view, to);
  }

  // Keep the original excerpt, not a row number or the discarded comparison's DOM.
  const draftKey = ({ source, path }) => JSON.stringify([source, path]);
  function park(view, switching = false) {
    if (!open?.view?.drafts || same(open, view) || (!switching && open.view.box.isConnected)) return;
    const { from, to, anchor, target, edit, note } = open;
    const text = edit.words();
    const { drafts } = open.view;
    if (!note && text.trim()) drafts.set(draftKey(open), { from, to, anchor, target, text });
    end({ focus: false });
    if (note && text.trim() && text.trim() !== note.text) change(note, text.trim());
  }

  // Words already written go along to the lines chosen now.
  function begin(view, from, to, { focus = false, anchor = from, note = null, text = "" } = {}) {
    if (from < 0 || to < 0) return;
    App.lineSelection.clear();
    // Another file can have focus when these lines arrive. Restore on the first click then.
    if (view.drafts?.has(draftKey(view))) {
      // A comparison below an answer has no panel of its own to keep its unfinished words.
      if (open?.view) open.view.drafts ||= new Map();
      park(view, true);
      if (!open) {
        attach(view);
        if (focus) open.edit.field.focus({ preventScroll: true });
        return;
      }
    }
    park(view);
    // Going on to a comment that is there already, the one begun is kept as well.
    if (note && open && !open.note && open.view && open.edit.words().trim()) finish(open.edit.words().trim());
    const before = open;
    if (before?.note && before.note !== note) {
      const words = before.edit.words().trim();
      end({ focus: false });
      if (words) change(before.note, words);
    }
    if (!open || open.note !== note) {
      const words = text || open?.edit.words() || "";
      end({ focus: false });
      const edit = editor({ label: labelOf(view, from, to), text: note?.text || "", done: finish, cancel: () => end() });
      if (!note && words) { edit.field.value = words; edit.field.dispatchEvent(new Event("input")); }
      open = { source: view.source, path: view.path, note, edit };
    }
    const old = open.view;
    Object.assign(open, { source: view.source, path: view.path, view, from, to, anchor, target: target(view, from, to) });
    if (old && old !== view) paint(old);
    paint(view);
    rove(view, to);
    if (focus) open.edit.field.focus({ preventScroll: true });
    open.edit.node.scrollIntoView?.({ block: "nearest" });
  }

  function finish(words) {
    const { view, from, to, note } = open;
    const held = open.edit.node.contains(document.activeElement);
    const made = { ...open.target, text: words };
    // A deliberate click is unambiguous in this view even for repeated lines.
    if (!made.stale) view.ranges.set(made, { from, to });
    open = null;
    view.lines.querySelector(":scope > .line-note-editor")?.remove();
    const at = note ? notes.indexOf(note) : -1;
    if (!words) { if (at >= 0) notes.splice(at, 1); }
    else if (at >= 0) notes[at] = made;
    else notes.push(made);
    changed();
    if (held && desk?.matches) focusRow(view, to);
  }

  function on(host, lines, { source, noteSource = source, path, rows, drafts, cut }) {
    if (!source) return;
    const view = { box: host, lines, source, noteSource, path, rows, drafts, cut, ranges: new WeakMap(), at: 0, seen: false };
    host.classList.add("takes-notes");
    rows.forEach((row, index) => {
      row.node.classList.add("takes-note");
      row.button.type = "button";
      row.button.setAttribute("tabindex", "-1");
      row.button.setAttribute("aria-label", labelOf(view, index, index));
    });
    rove(view, Math.max(0, rows.findIndex(row => row.kind !== " ")));
    for (const other of views) if (other.seen && !other.box.isConnected) views.delete(other);
    views.add(view);

    App.lineSelection.bind(view, { begin, end, paint, focusRow, writing, current: () => open?.view === view ? open : null });

    // project-changes builds the replacement before it removes the old view.
    if ([...views].some(other => other !== view && same(other, view) && other.box.isConnected)) {
      queueMicrotask(() => { if (host.isConnected) attach(view); });
    } else attach(view);
  }

  function attach(view) {
    const { drafts, source, path } = view;
    if (drafts && drafts === open?.view?.drafts) park(view);
    const draft = drafts?.get(draftKey(view));
    if (draft && !open) {
      drafts.delete(draftKey(view));
      const { text, ...position } = draft;
      const edit = editor({ label: place(position.target), text, done: finish, cancel: () => end() });
      open = { source, path, ...position, edit, note: null };
    }
    if (open && same(open, view) && !open.view?.box.isConnected) {
      const range = App.lineSelection.locate(view, open.target, LINE_CHARS);
      const anchor = open.anchor === open.to ? range?.to : range?.from;
      open.view = view;
      if (range) Object.assign(open, range, { anchor, target: target(view, range.from, range.to) });
      else {
        open.from = open.to = -1;
        open.target.stale = true;
      }
    }
    const matching = [...views].filter(other => same(view, other) && (other === view || other.box.isConnected));
    notes.forEach((note, index) => {
      if (!matches(note, view)) return;
      App.lineSelection.align(note, matching, LINE_CHARS);
      // Do not replace a composer editor while someone is typing in it.
      const row = box?.children[index];
      if (!row) return;
      row.querySelector(".composer-line-place").textContent = place(note);
      const remove = row.querySelector(".line-note-remove");
      if (remove) {
        remove.title = t("Remove the comment on {place}", { place: place(note) });
        remove.setAttribute("aria-label", remove.title);
      }
    });
    for (const other of matching) paint(other);
  }

  // Lines marked with the mouse keep the marking for copying; the first
  // letter typed belongs to the comment that opened under them.
  document.addEventListener("keydown", event => {
    if (!open?.view?.box.isConnected || event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || !open.view.lines.contains(selection.anchorNode)) return;
    if (document.activeElement && document.activeElement !== document.body && !open.view.box.contains(document.activeElement)) return;
    if (open.edit.node.contains(document.activeElement)) return;
    // The key itself is not touched: the browser writes it where the caret stands now.
    open.edit.field.focus({ preventScroll: true });
    event.stopPropagation();
  }, true);

  // Written for the account that was here.
  let account;
  window.addEventListener("consensio:auth-state", event => {
    const uid = event.detail?.uid || "";
    if (account && account !== uid) { App.lineSelection?.clear(); end({ focus: false }); }
    account = uid;
  });

  App.lineNotes = Object.freeze({ on, pointed, set, list, has, clear, compose, read, span, place, fill, brief, writing });
})();
