// App.changedFiles: the files an answer changed, as rows under it; a row opens
// what changed in its file. It knows no route and no chat: whoever has such a
// list gives it with the ways to more of it.
//
//   draw(anchor, view)   under `anchor`, the answer's text; null takes it away
//   view: {key, files: [{path, kind: "added"|"changed"|"deleted", added, removed, lines, kept?}], more,
//          undo: "ready"|"undone"|"", note?: "large"|"space"|"shared",
//          lines(index) -> Promise of {lines: [[" "|"+"|"-"|"@", text]], from, cut},
//          onUndo(), onRedo() -> Promise of the new {files, more, undo, note}, or null when nothing was done,
//          trouble(error) -> why it did not work, in the user's language}
//
// Paths and lines are the user's files: only ever text, never translated.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const NS = "http://www.w3.org/2000/svg";
  // So many rows stand at once; one more row than that is no reason to hide any.
  const FIRST = 6;
  const MOST_LINES = 3000;
  const MARKS = {
    code: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5.5l-3 13",
    page: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6",
    picture: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5M15.5 9h.01",
    undo: "M9 7 4.5 11.5 9 16M5 11.5h9a5 5 0 0 1 0 10h-2",
    redo: "m15 7 4.5 4.5L15 16M19 11.5h-9a5 5 0 0 0 0 10h2",
    more: "m9 6 6 6-6 6",
  };
  const TYPES = [[/\.(png|jpe?g|gif|webp|avif|svg|heic|ico)$/i, "picture"],
    [/\.(m?[jt]sx?|py|rb|go|rs|swift|kt|java|c|h|cpp|cs|php|sh|css|s[ac]ss|html?|json|ya?ml|toml|sql|vue|svelte)$/i, "code"]];
  let ids = 0;

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function mark(name, className) {
    const drawing = document.createElementNS(NS, "svg");
    drawing.setAttribute("viewBox", "0 0 24 24");
    drawing.setAttribute("aria-hidden", "true");
    drawing.setAttribute("class", className);
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", MARKS[name]);
    drawing.append(path);
    return drawing;
  }
  function stat(added, removed) {
    const box = given(el("span", "changed-files-stat"));
    const part = (className, sign, count, words) => {
      const number = el("span", className);
      const spoken = el("span", "visually-hidden", t(words, { count }));
      const seen = el("span", "", `${sign}${App.format?.number?.(count) ?? count}`);
      seen.setAttribute("aria-hidden", "true");
      number.append(seen, spoken);
      box.append(number);
    };
    if (added) part("is-added", "+", added, "Lines added: {count}");
    if (removed) part("is-removed", "\u2212", removed, "Lines removed: {count}");
    return box;
  }

  // Numbers count from `from`; a gap ("@") says where both sides go on.
  function diff(data) {
    const box = given(el("div", "file-diff"));
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    const table = el("div", "file-diff-lines");
    const at = value => String(value ?? "").trim().split(/\s+/).map(Number).filter(Number.isFinite);
    let [before = 1, after = before] = at(data.from);
    const lines = Array.isArray(data.lines) ? data.lines : [];
    for (const line of lines.slice(0, MOST_LINES)) {
      const kind = String(line?.[0] ?? " "), text = String(line?.[1] ?? "");
      if (kind === "@") {
        [before = before, after = before] = at(text);
        if (table.childElementCount) table.append(el("div", "file-diff-gap"));
        continue;
      }
      const row = el("div", `file-diff-line${kind === "+" ? " is-added" : kind === "-" ? " is-removed" : ""}`);
      const sign = el("span", "file-diff-sign", kind === "-" ? "\u2212" : kind === "+" ? "+" : "");
      row.append(el("span", "file-diff-number", String(kind === "-" ? before : after)), sign, el("code", "file-diff-text", text || " "));
      if (kind !== "+") before += 1;
      if (kind !== "-") after += 1;
      table.append(row);
    }
    box.append(table);
    if (data.cut || lines.length > MOST_LINES) box.append(el("p", "file-diff-cut", t("The rest is not shown here.")));
    return box;
  }

  function item(view, state, file, index) {
    const undone = view.undo === "undone" && !file.kept;
    const opens = file.lines && !undone;
    const node = el("li", `changed-files-item is-${file.kind}`);
    const row = el(opens ? "button" : "div", "changed-files-file");
    const cut = file.path.lastIndexOf("/") + 1;
    const name = given(el("span", "changed-files-name"));
    name.append(el("span", "changed-files-base", file.path.slice(cut)));
    if (cut) name.append(el("span", "changed-files-folder", file.path.slice(0, cut - 1)));
    name.title = file.path;
    row.append(mark(TYPES.find(([type]) => type.test(file.path))?.[1] || "page", "changed-files-mark"), name);
    const word = view.undo === "undone" && file.kept ? "Kept" : undone ? "" : file.kind === "added" ? "New" : file.kind === "deleted" ? "Deleted" : "";
    if (word) row.append(el("span", "changed-files-kind", word));
    if (!undone && (file.added || file.removed)) row.append(stat(file.added, file.removed));
    node.append(row);
    if (!opens) return node;
    row.type = "button";
    row.append(mark("more", "changed-files-more"));
    row.setAttribute("aria-expanded", "false");
    const show = data => {
      const box = diff(data);
      box.id = `file-diff-${++ids}`;
      box.setAttribute("aria-label", t("Changes in {file}", { file: file.path }));
      row.setAttribute("aria-controls", box.id);
      row.setAttribute("aria-expanded", "true");
      node.classList.add("is-open");
      node.append(box);
    };
    const shut = () => {
      node.classList.remove("is-open");
      row.setAttribute("aria-expanded", "false");
      row.removeAttribute("aria-controls");
      node.querySelector(".file-diff")?.remove();
      node.querySelector(".changed-files-words")?.remove();
    };
    row.addEventListener("click", async () => {
      if (node.classList.contains("is-open")) { shut(); state.open.delete(index); return; }
      if (row.getAttribute("aria-busy")) return;
      shut();
      // The row opens once, at its full height, when the lines are here.
      let data = state.lines.get(index);
      if (!data) {
        row.setAttribute("aria-busy", "true");
        try {
          data = await view.lines(index);
          state.lines.set(index, data);
        } catch (error) {
          if (error?.name !== "AbortError") node.append(words(view.trouble(error)));
          return;
        } finally { row.removeAttribute("aria-busy"); }
      }
      if (!node.isConnected || node.classList.contains("is-open")) return;
      state.open.add(index);
      show(data);
    });
    if (state.open.has(index) && state.lines.has(index)) show(state.lines.get(index));
    return node;
  }

  function words(text) {
    const line = given(el("p", "changed-files-words", text));
    line.setAttribute("role", "status");
    return line;
  }

  // What stays as it is when the rest goes back, and why.
  function remark(view) {
    if (view.undo === "undone") {
      const newer = view.files.filter(file => file.kept === "newer").length, large = view.files.filter(file => file.kept === "large").length;
      return [newer === 1 ? t("One file stayed as it is because it was changed again since.") : newer ? t("{count} files stayed as they are because they were changed again since.", { count: newer }) : "",
        large === 1 ? t("One file stayed as it is because it is too large.") : large ? t("{count} files stayed as they are because they are too large.", { count: large }) : ""].filter(Boolean).join(" ");
    }
    if (view.undo) return "";
    if (view.note === "shared") return t("Another chat worked in this folder at the same time, so this can’t be undone here.");
    return view.note === "large" ? t("The files are too large to be undone here.") : view.note === "space" ? t("There is too little space on the computer to undo this.") : "";
  }

  function fill(box, view, state) {
    const undone = view.undo === "undone";
    const { files } = view;
    const count = files.length + view.more;
    box.classList.toggle("is-undone", undone);
    const head = el("div", "changed-files-head");
    const title = given(el("h4", "changed-files-title", undone ? t("Changes undone") : count === 1 ? t("1 file changed") : t("{count} files changed", { count })));
    title.id = `changed-files-${++ids}`;
    box.setAttribute("aria-labelledby", title.id);
    head.append(title);
    const sum = name => files.reduce((all, file) => all + file[name], 0);
    if (!undone && !view.more) head.append(stat(sum("added"), sum("removed")));
    if (view.undo) {
      const label = undone ? "Redo" : "Undo";
      const turn = el("button", "changed-files-undo");
      turn.type = "button";
      turn.setAttribute("aria-label", t(undone ? "Redo the changes" : "Undo the changes"));
      turn.append(mark(undone ? "redo" : "undo", "changed-files-glyph"), el("span", "", label));
      turn.addEventListener("click", async () => {
        if (state.busy) return;
        state.busy = true;
        turn.setAttribute("aria-busy", "true");
        box.querySelector(":scope > .changed-files-words")?.remove();
        let next = null;
        try { next = await (undone ? view.onRedo() : view.onUndo()); } catch (error) {
          if (error?.name !== "AbortError") head.after(words(view.trouble(error)));
        }
        state.busy = false;
        turn.removeAttribute("aria-busy");
        if (!next) return;
        const held = box.contains(document.activeElement);
        state.lines.clear();
        state.open.clear();
        Object.assign(view, { more: 0, note: undefined }, next);
        state.signature = signed(view);
        fill(box, view, state);
        if (held) box.querySelector(".changed-files-undo")?.focus({ preventScroll: true });
      });
      head.append(turn);
    }
    const list = el("ul", "changed-files-list");
    list.setAttribute("role", "list");
    const whole = state.whole || files.length <= FIRST + 1;
    const rows = (whole ? files : files.slice(0, FIRST)).map((file, index) => item(view, state, file, index));
    list.append(...rows);
    const said = remark(view);
    const rest = [];
    if (!whole) {
      const all = given(el("button", "changed-files-all", t("Show all {count} files", { count: files.length })));
      all.type = "button";
      all.addEventListener("click", () => {
        state.whole = true;
        list.append(...files.slice(FIRST).map((file, index) => item(view, state, file, index + FIRST)));
        const next = list.children[FIRST];
        all.remove();
        const target = next.querySelector("button") || next;
        if (target === next) next.tabIndex = -1;
        target.focus({ preventScroll: true });
      });
      rest.push(all);
    }
    if (view.more) rest.push(given(el("p", "changed-files-note", view.more === 1 ? t("One more file was changed.") : t("{count} more files were changed.", { count: view.more }))));
    if (said) rest.push(given(el("p", "changed-files-note", said)));
    box.replaceChildren(head, list, ...rest);
  }

  const signed = view => JSON.stringify([view.key, view.files, view.more, view.undo, view.note]);

  function draw(anchor, view) {
    const old = anchor?._changedFiles;
    if (!anchor) return;
    if (!view?.files?.length) { old?.box.remove(); delete anchor._changedFiles; return; }
    const signature = signed(view);
    const state = old?.key === view.key ? old : { key: view.key, box: el("section", "changed-files"), lines: new Map(), open: new Set() };
    if (old && old !== state) old.box.remove();
    if (state.signature !== signature && !state.busy) {
      state.signature = signature;
      state.lines.clear();
      state.open.clear();
      fill(state.box, { ...view }, state);
    }
    anchor._changedFiles = state;
    const above = App.answerTail?.(anchor) || anchor; // the box itself once it stands
    if (above !== state.box && above.nextElementSibling !== state.box) above.after(state.box);
  }

  App.changedFiles = Object.freeze({ draw });
})();
