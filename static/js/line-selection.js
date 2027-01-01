// Row positions belong to the displayed file. Only a complete, unique excerpt can move to another revision.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  let pick = null;
  const of = view => pick?.view === view ? pick : null;
  const clear = () => { pick = null; };

  // Positions belong to a single rendering. A shortened excerpt or a gap
  // between hunks cannot establish that the whole selection is still there.
  function locate(view, note, lineChars) {
    const { rows } = view, { lines, at } = note;
    if (note.ambiguousOrigin || view.cut || !lines?.length || !at || at[1] - at[0] + 1 !== lines.length
      || lines.some(([kind, text]) => kind === "…" || (text.length === lineChars && text.endsWith("…")))) return null;
    let found = null;
    for (let from = 0; from <= rows.length - lines.length; from++) {
      if (!lines.every(([kind, text], i) => {
        const row = rows[from + i];
        return row.at === rows[from].at + i && row.kind === kind && row.text === text;
      })) continue;
      if (found) return null;
      found = { from, to: from + lines.length - 1 };
    }
    return found;
  }

  // Answer and panel may show different slices. Only the file coordinates
  // must agree, never the offsets into their respective lists.
  function align(note, matching, lineChars) {
    if (!matching.length) return;
    let position;
    for (const view of matching) {
      if (!view.ranges.has(note)) view.ranges.set(note, locate(view, note, lineChars));
      const range = view.ranges.get(note);
      const next = range && about(view, range.from, range.to);
      if (!next || (position && (next.first !== position.first || next.last !== position.last || next.before !== position.before))) {
        note.stale = true;
        return;
      }
      position = { ...next, at: [view.rows[range.from].at, view.rows[range.to].at] };
    }
    Object.assign(note, position);
    delete note.stale;
  }

  // What the message says of these rows.
  function about(view, from, to) {
    const rows = view.rows.slice(from, to + 1);
    const now = rows.filter(row => row.kind !== "-");
    const numbers = now.length ? now.map(row => row.is) : rows.map(row => row.was);
    return { path: view.path, first: numbers[0], last: numbers.at(-1), before: !now.length };
  }

  function mark(view, own, here, comment) {
    for (const node of view.lines.querySelectorAll(":scope > .line-note")) node.remove();
    const range = of(view) || here;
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
      const node = document.createElement("div");
      node.className = "line-note";
      const words = document.createElement("button");
      words.className = "line-note-text";
      const remove = comment(note, words, () => view.edit(from, to, note), () => focusRow(view, to));
      node.append(words, remove);
      view.rows[to].node.after(node);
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

  function bind(view, { begin, end, paint, labelOf, writing, current }) {
    const { lines, rows } = view;
    view.edit = (from, to, note) => begin(view, from, to, { note, focus: true });
    view.box.classList.add("takes-notes");
    rows.forEach((row, index) => {
      row.node.classList.add("takes-note");
      row.button.type = "button";
      row.button.setAttribute("tabindex", "-1");
      row.button.setAttribute("aria-label", labelOf(view, index, index));
    });
    rove(view, Math.max(0, rows.findIndex(row => row.kind !== " ")));

    const rowAt = node => {
      const found = node?.nodeType === 1 ? node : node?.parentElement;
      const row = found?.closest?.(".takes-note");
      return row && lines.contains(row) ? rows.findIndex(({ node: own }) => own === row) : -1;
    };

    lines.addEventListener("click", event => {
      const index = rowAt(event.target);
      if (index < 0 || event.detail > 1) return;
      const selection = window.getSelection?.();
      // Words marked in one line are there to be copied.
      if (selection && !selection.isCollapsed && event.detail && lines.contains(selection.anchorNode)) return;
      const here = current();
      const touch = event.pointerType === "touch";
      if (here && index === here.from && index === here.to && !here.edit.words().trim() && event.detail) { end(); return; }
      if (pick?.view === view && index >= pick.from && index <= pick.to) begin(view, pick.from, pick.to, { focus: true });
      else if (here && !here.target.stale && (touch || event.shiftKey)) {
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
        if (up.type !== "pointerup" || writing()) return;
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
  }

  App.lineSelection = Object.freeze({ of, clear, about, locate, align, bind, mark, rove, focusRow });
})();
