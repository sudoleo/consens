// App.lineNotes: comments on lines an answer changed and on parts of a running
// project (docs/connect.md, "Geänderte Zeilen kommentieren" and "Draufzeigen").
// They wait over the message field and go out with the next message, never by
// themselves.
//
//   on(box, lines, {source, path, rows})  makes the lines of a difference take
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
  const HEAD = /^\[(\d+)\] (.+), lines? (\d+)(?:-(\d+))?( before the change)?$/;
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
    return [marker, ...notes.map(({ path, first, last, before, lines, text, spot }, index) => [
      spot ? `[${index + 1}] ${oneLine(path)}, on the page ${spot.page} of “${spot.project}”` // i18n-ignore
        : `[${index + 1}] ${oneLine(path)}, ${first === last ? `line ${first}` : `lines ${first}-${last}`}${before ? " before the change" : ""}`, // i18n-ignore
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
      const [, , path, first, last, before] = head;
      if (spot) notes.push({ path, spot: { page: first, project: last }, lines: found, text: words.join("\n") });
      else notes.push({ path, first: Number(first), last: Number(last || first), before: Boolean(before), lines: found, text: words.join("\n") });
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
  const place = note => note.spot ? `${note.path} · ${note.spot.page === "/" ? note.spot.project || "/" : note.spot.page}` : `${nameOf(note.path)} · ${linesOf(note)}`;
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
  // Lines marked by a drag or with Shift, without a comment yet: {view, from, to}
  let pick = null;

  const same = (one, other) => one.source === other.source && one.path === other.path;
  const indexOf = (view, at) => view.rows.findIndex(row => row.at === at);

  // What the message says of these rows.
  function about(view, from, to) {
    const rows = view.rows.slice(from, to + 1);
    const now = rows.filter(row => row.kind !== "-");
    const numbers = now.length ? now.map(row => row.is) : rows.map(row => row.was);
    return { path: view.path, first: numbers[0], last: numbers.at(-1), before: !now.length };
  }
  const labelOf = (view, from, to) => {
    const { first, last, before } = about(view, from, to);
    return first === last ? t(before ? "Comment on removed line {line}" : "Comment on line {line}", { line: first })
      : t(before ? "Comment on removed lines {first}–{last}" : "Comment on lines {first}–{last}", { first, last });
  };

  function paint(view) {
    view.seen ||= view.box.isConnected;
    if (view.seen && !view.box.isConnected) { views.delete(view); return; }
    for (const node of view.lines.querySelectorAll(":scope > .line-note")) node.remove();
    const here = open?.view === view ? open : null;
    const range = pick?.view === view ? pick : here;
    const own = notes.filter(note => note.source && same(note, view));
    view.rows.forEach((row, index) => {
      row.node.classList.toggle("is-picked", Boolean(range) && index >= range.from && index <= range.to);
      row.node.classList.toggle("is-noted", own.some(({ at }) => row.at >= at[0] && row.at <= at[1]));
    });
    for (const note of [...own].reverse()) {
      if (here?.note === note) continue;
      const last = view.rows[indexOf(view, note.at[1])];
      if (!last) continue;
      const node = el("div", "line-note");
      const words = given(el("button", "line-note-text", note.text));
      words.type = "button";
      words.title = t("Change the comment");
      words.addEventListener("click", () => begin(view, indexOf(view, note.at[0]), indexOf(view, note.at[1]), { note, focus: true }));
      node.append(words, cross(t("Remove the comment on {place}", { place: place(note) }), () => {
        change(note, "");
        focusRow(view, view.rows.indexOf(last));
      }));
      last.node.after(node);
    }
    if (here) {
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

  // Words already written go along to the lines chosen now.
  function begin(view, from, to, { focus = false, anchor = from, note = null, text = "" } = {}) {
    if (from < 0 || to < 0) return;
    pick = null;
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
    Object.assign(open, { source: view.source, path: view.path, view, from, to, anchor });
    if (old && old !== view) paint(old);
    paint(view);
    rove(view, to);
    if (focus) open.edit.field.focus({ preventScroll: true });
    open.edit.node.scrollIntoView?.({ block: "nearest" });
  }

  function finish(words) {
    const { view, from, to, note } = open;
    const held = open.edit.node.contains(document.activeElement);
    const rows = view.rows.slice(from, to + 1);
    const made = { ...about(view, from, to), lines: excerpt(rows), text: words, source: view.source, at: [rows[0].at, rows.at(-1).at] };
    open = null;
    view.lines.querySelector(":scope > .line-note-editor")?.remove();
    const at = note ? notes.indexOf(note) : -1;
    if (!words) { if (at >= 0) notes.splice(at, 1); }
    else if (at >= 0) Object.assign(note, made);
    else notes.push(made);
    changed();
    if (held && desk?.matches) focusRow(view, to);
  }

  function on(host, lines, { source, path, rows }) {
    if (!source || !rows.length) return;
    const view = { box: host, lines, source, path, rows, at: 0, seen: false };
    const rowAt = node => {
      const found = node?.nodeType === 1 ? node : node?.parentElement;
      const row = found?.closest?.(".takes-note");
      return row && lines.contains(row) ? rows.findIndex(({ node: own }) => own === row) : -1;
    };
    host.classList.add("takes-notes");
    rows.forEach((row, index) => {
      row.node.classList.add("takes-note");
      row.button.type = "button";
      row.button.setAttribute("tabindex", "-1");
      row.button.setAttribute("aria-label", labelOf(view, index, index));
    });
    rove(view, Math.max(0, rows.findIndex(row => row.kind !== " ")));
    views.add(view);

    lines.addEventListener("click", event => {
      const index = rowAt(event.target);
      if (index < 0 || event.detail > 1) return;
      const selection = window.getSelection?.();
      // Words marked in one line are there to be copied.
      if (selection && !selection.isCollapsed && event.detail && lines.contains(selection.anchorNode)) return;
      const here = open?.view === view ? open : null;
      const touch = event.pointerType === "touch";
      if (here && index === here.from && index === here.to && !here.edit.words().trim() && event.detail) { end(); return; }
      if (pick?.view === view && index >= pick.from && index <= pick.to) begin(view, pick.from, pick.to, { focus: true });
      else if (here && (touch || event.shiftKey)) {
        begin(view, Math.min(here.anchor, index), Math.max(here.anchor, index), { focus: !touch, anchor: here.anchor, note: here.note });
      } else begin(view, index, index, { focus: !touch });
    });

    // Along the numbers a drag marks whole lines; over the words it is the
    // browser's own marking, which then stays for copying.
    lines.addEventListener("pointerdown", event => {
      if (event.button || event.pointerType === "touch") return;
      const from = rowAt(event.target);
      if (from < 0) return;
      const byNumber = Boolean(event.target.closest("button"));
      const move = moved => {
        const to = rowAt(moved.target);
        if (!byNumber || to < 0 || (to === from && !pick)) return;
        pick = { view, from: Math.min(from, to), to: Math.max(from, to) };
        paint(view);
      };
      const stop = up => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", stop);
        document.removeEventListener("pointercancel", stop);
        if (byNumber) {
          const marked = pick;
          pick = null;
          if (up.type === "pointerup" && marked && marked.from !== marked.to) begin(view, marked.from, marked.to, { focus: true });
          else paint(view);
          return;
        }
        if (up.type !== "pointerup" || open?.edit.words().trim()) return;
        const selection = window.getSelection?.();
        if (!selection || selection.isCollapsed) return;
        const ends = [rowAt(selection.anchorNode), rowAt(selection.focusNode)].sort((a, b) => a - b);
        if (ends[0] >= 0 && ends[0] !== ends[1]) begin(view, ends[0], ends[1]);
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", stop);
      document.addEventListener("pointercancel", stop);
    });

    lines.addEventListener("keydown", event => {
      const index = event.target.closest?.("button") ? rowAt(event.target) : -1;
      if (index < 0 || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape" && pick) pick = null;
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const next = Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
        const anchor = pick?.view === view ? pick.anchor : index;
        pick = event.shiftKey ? { view, anchor, from: Math.min(anchor, next), to: Math.max(anchor, next) } : null;
        focusRow(view, next);
      } else return;
      event.preventDefault();
      event.stopPropagation();
      paint(view);
    });

    if (open && same(open, view) && !open.view?.box.isConnected) {
      open.view = view;
      open.to = Math.min(open.to, rows.length - 1);
    }
    paint(view);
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
    if (account && account !== uid) { pick = null; end({ focus: false }); }
    account = uid;
  });

  App.lineNotes = Object.freeze({ on, pointed, set, list, has, clear, compose, read, span, place, fill, brief, writing: () => Boolean(open?.edit.words().trim()) });
})();
