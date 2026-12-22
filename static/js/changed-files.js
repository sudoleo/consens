// App.changedFiles: the files an answer changed, as rows under it; a row opens
// what changed in its file. It knows no route and no chat: whoever has such a
// list gives it with the ways to more of it.
//
//   draw(anchor, view)   under `anchor`, the answer's text; null takes it away
//   view: {key, files: [{path, kind: "added"|"changed"|"deleted", added, removed, lines, rights?,
//                       sure?: false, kept?: "large"|"linked"|"newer"|"unsure"|"failed"|"other"}], more,
//          undo: "ready"|"undone"|"", note?: "large"|"space"|"shared",
//          there(file) -> whether the answer itself shows this file (optional),
//          lines(index) -> Promise of {lines: [[" "|"+"|"-"|"@", text]], from, cut},
//          onUndo(also), onRedo() -> Promise of the new {files, more, undo, note, again?}, or null when
//          nothing was done; `also`: the paths the user picked among those that are not `sure`,
//          `again`: it did not go through, with what to say about it ("" when the files say it),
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
  // Known before anything goes back: these never do, so nobody is asked about them.
  const NEVER = new Set(["large", "linked", "other"]);
  const MARKS = {
    code: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5.5l-3 13",
    check: "m6.5 12.5 3.7 3.7 7.3-8",
    some: "M7 12h10",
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

  function nameOf(file) {
    const cut = file.path.lastIndexOf("/") + 1;
    const name = given(el("span", "changed-files-name"));
    name.append(el("span", "changed-files-base", file.path.slice(cut)));
    if (cut) name.append(el("span", "changed-files-folder", file.path.slice(0, cut - 1)));
    name.title = file.path;
    return name;
  }

  // The numbers are those of the file as it is now, so a removed line has
  // none; `from` and a gap ("@") say where both sides go on, old and new.
  function diff(data) {
    const box = given(el("div", "file-diff"));
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    const table = el("div", "file-diff-lines");
    const at = value => String(value ?? "").trim().split(/\s+/).map(Number).filter(Number.isFinite).at(-1);
    let now = at(data.from) || 1;
    const lines = Array.isArray(data.lines) ? data.lines : [];
    for (const line of lines.slice(0, MOST_LINES)) {
      const kind = String(line?.[0] ?? " "), text = String(line?.[1] ?? "");
      if (kind === "@") {
        now = at(text) || now;
        if (table.childElementCount) table.append(el("div", "file-diff-gap"));
        continue;
      }
      const row = el("div", `file-diff-line${kind === "+" ? " is-added" : kind === "-" ? " is-removed" : ""}`);
      const sign = el("span", "file-diff-sign", kind === "-" ? "\u2212" : kind === "+" ? "+" : "");
      row.append(el("span", "file-diff-number", kind === "-" ? "" : String(now)), sign, el("code", "file-diff-text", text || " "));
      if (kind !== "-") now += 1;
      table.append(row);
    }
    box.append(table);
    if (data.cut || lines.length > MOST_LINES) box.append(el("p", "file-diff-cut", t("The rest is not shown here.")));
    return box;
  }

  // Only its rights are different: what that means for the user.
  function rights([before, after] = []) {
    const runs = value => /[1357]/.test(value || "");
    return !after ? "" : runs(after) && !runs(before) ? "Can be run now" : runs(before) && !runs(after) ? "Can’t be run anymore" : "Permissions changed";
  }

  function item(view, state, file, index) {
    const undone = view.undo === "undone" && !file.kept;
    const opens = file.lines && !undone;
    const node = el("li", `changed-files-item is-${file.kind}`);
    const row = el(opens ? "button" : "div", "changed-files-file");
    row.append(mark(TYPES.find(([type]) => type.test(file.path))?.[1] || "page", "changed-files-mark"), nameOf(file));
    const counts = !undone && (file.added || file.removed);
    const word = file.kept === "failed" ? "Not written" : view.undo === "undone" && file.kept ? "Kept" : undone ? "" : file.kind === "added" ? "New" : file.kind === "deleted" ? "Deleted" : counts ? "" : rights(file.rights);
    if (word) row.append(el("span", "changed-files-kind", word));
    if (counts) row.append(stat(file.added, file.removed));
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

  // Files that changed meanwhile without it being certain that the AI did it.
  // Asked by the user's own click on Undo; none is picked for them. Resolves
  // to the paths that go back too, or null when it was called off.
  const unsureOf = view => view.files.filter(file => file.sure === false && !NEVER.has(file.kept));
  function choice(view, opener) {
    const unsure = unsureOf(view);
    const sure = view.files.filter(file => file.sure !== false && !NEVER.has(file.kept)).length;
    const picked = new Set();
    const dialog = el("dialog", "modal connect-dialog changed-files-dialog");
    const sheet = el("div", "modal-content connect-sheet");
    const title = el("h2", "connect-title", sure ? "Undo these too?" : "Which files should be undone?");
    title.id = `changed-files-${++ids}`;
    dialog.setAttribute("aria-labelledby", title.id);
    const lead = el("p", "connect-lead", "You may have changed these files yourself. The ones you don’t pick stay as they are.");
    const list = el("div", "changed-files-picks");
    list.setAttribute("role", "group");
    list.setAttribute("aria-labelledby", title.id);
    const pick = (className, run) => {
      const row = el("button", `changed-files-pick ${className}`.trim());
      row.type = "button";
      row.setAttribute("role", "checkbox");
      const box = el("span", "changed-files-check");
      box.setAttribute("aria-hidden", "true");
      row.append(box);
      row.addEventListener("click", () => { run(); draw(); });
      return row;
    };
    const tick = (row, on) => {
      if (row.getAttribute("aria-checked") === on) return;
      row.setAttribute("aria-checked", on);
      row.firstChild.replaceChildren(...(on === "false" ? [] : [mark(on === "true" ? "check" : "some", "")]));
    };
    const rows = unsure.map(file => {
      const row = pick("", () => { if (!picked.delete(file.path)) picked.add(file.path); });
      row.append(nameOf(file));
      return row;
    });
    const all = unsure.length > 1 ? pick("is-all", () => {
      const whole = picked.size === unsure.length;
      picked.clear();
      if (!whole) unsure.forEach(file => picked.add(file.path));
    }) : null;
    all?.append(el("span", "changed-files-name", "Select all"));
    list.append(...rows);
    let chosen = null;
    const go = el("button", "connect-btn changed-files-go");
    go.type = "button";
    go.addEventListener("click", () => {
      if (!sure && !picked.size && !view.more) return;
      chosen = unsure.map(file => file.path).filter(path => picked.has(path));
      App.modalDialog.close(dialog);
    });
    const no = el("button", "connect-link", "Cancel");
    no.type = "button";
    no.addEventListener("click", () => App.modalDialog.close(dialog));
    given(go);
    function draw() {
      rows.forEach((row, index) => tick(row, String(picked.has(unsure[index].path))));
      if (all) tick(all, !picked.size ? "false" : picked.size === unsure.length ? "true" : "mixed");
      const count = sure + picked.size;
      // Beyond the list nobody here knows how many go back.
      go.textContent = view.more || !count ? t("Undo the changes") : count === 1 ? t("Undo 1 file") : t("Undo {count} files", { count });
      go.setAttribute("aria-disabled", String(!count && !view.more));
    }
    const foot = el("div", "changed-files-foot");
    foot.append(go, no);
    const top = el("div", "changed-files-top");
    top.append(title, lead, ...(all ? [all] : []));
    sheet.append(top, list, foot);
    dialog.append(sheet);
    document.body.append(dialog);
    draw();
    return new Promise(resolve => {
      App.modalDialog.bind(dialog, { onClose() {
        resolve(chosen);
        setTimeout(() => dialog.remove(), 600); // after its way out (overlays.css)
      } });
      App.modalDialog.open(dialog, { opener, focus: () => all || rows[0] });
    });
  }

  function words(text) {
    const line = given(el("p", "changed-files-words", text));
    line.setAttribute("role", "status");
    return line;
  }

  // What stays as it is when the rest goes back, and why.
  function remark(view) {
    const kept = why => view.files.filter(file => file.kept === why).length;
    if (view.undo === "undone") {
      const newer = kept("newer"), large = kept("large"), linked = kept("linked"), unsure = kept("unsure"), other = kept("other");
      return [unsure === 1 ? t("One file stayed as it is because you didn’t pick it.") : unsure ? t("{count} files stayed as they are because you didn’t pick them.", { count: unsure }) : "",
        newer === 1 ? t("One file stayed as it is because it was changed again since.") : newer ? t("{count} files stayed as they are because they were changed again since.", { count: newer }) : "",
        large === 1 ? t("One file stayed as it is because it is too large.") : large ? t("{count} files stayed as they are because they are too large.", { count: large }) : "",
        linked === 1 ? t("One file stayed as it is because it also exists under a second name.") : linked ? t("{count} files stayed as they are because they also exist under a second name.", { count: linked }) : "",
        other === 1 ? t("One file was not undone.") : other ? t("{count} files were not undone.", { count: other }) : ""].filter(Boolean).join(" ");
    }
    if (view.undo) return "";
    if (view.note === "shared") return t("Another chat worked in this folder at the same time, so this can’t be undone here.");
    return view.note === "large" ? t("The files are too large to be undone here.") : view.note === "space" ? t("There is too little space on the computer to undo this.") : "";
  }

  // Stands above the files: with 200 of them nobody would see it below.
  function unwritten(view) {
    const count = view.undo ? view.files.filter(file => file.kept === "failed").length : 0;
    if (!count) return [];
    return [words(count === 1 ? t("One file couldn’t be written. Another app may have it open. Close it and try again.")
      : t("{count} files couldn’t be written. Another app may have them open. Close it and try again.", { count }))];
  }

  // Only new files, and the answer shows them all: one line instead of a second
  // list. One that did not go back has to be named again.
  const brief = view => Boolean(view.there) && !view.more && view.files.every(file => file.kind === "added"
    && (!file.kept || (NEVER.has(file.kept) && view.undo !== "undone")) && view.there(file));

  function fill(box, view, state) {
    const undone = view.undo === "undone";
    const short = brief(view);
    const { files } = view;
    const count = files.length + view.more;
    box.classList.toggle("is-undone", undone);
    box.classList.toggle("is-brief", short);
    const head = el("div", "changed-files-head");
    const title = given(el("h4", "changed-files-title", undone ? t("Changes undone") : short ? (count === 1 ? t("1 new file") : t("{count} new files", { count })) : count === 1 ? t("1 file changed") : t("{count} files changed", { count })));
    title.id = `changed-files-${++ids}`;
    box.setAttribute("aria-labelledby", title.id);
    head.append(title);
    const sum = name => files.reduce((all, file) => all + file[name], 0);
    if (!undone && !short && !view.more) head.append(stat(sum("added"), sum("removed")));
    if (view.undo) {
      const label = undone ? "Redo" : "Undo";
      const turn = el("button", "changed-files-undo");
      turn.type = "button";
      turn.setAttribute("aria-label", t(undone ? "Redo the changes" : "Undo the changes"));
      turn.append(mark(undone ? "redo" : "undo", "changed-files-glyph"), el("span", "", label));
      turn.addEventListener("click", async () => {
        if (state.busy) return;
        state.busy = true;
        // One that did not go through is tried again as it was meant.
        const also = undone ? [] : state.also || (unsureOf(view).length ? await choice(view, turn) : []);
        if (!also) { state.busy = false; return; }
        state.also = undone ? null : also;
        turn.setAttribute("aria-busy", "true");
        box.querySelector(":scope > .changed-files-words")?.remove();
        let next = null;
        try { next = await (undone ? view.onRedo() : view.onUndo(also)); } catch (error) {
          if (error?.name !== "AbortError") head.after(words(view.trouble(error)));
        }
        state.busy = false;
        turn.removeAttribute("aria-busy");
        if (!next) return;
        const { again, ...now } = next;
        if (again === undefined) state.also = null;
        const held = box.contains(document.activeElement);
        state.lines.clear();
        state.open.clear();
        Object.assign(view, { more: 0, note: undefined }, now);
        state.signature = signed(view);
        fill(box, view, state);
        if (again) box.querySelector(".changed-files-head").after(words(again));
        if (held) box.querySelector(".changed-files-undo")?.focus({ preventScroll: true });
      });
      head.append(turn);
    }
    if (short) { box.replaceChildren(head); return; }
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
    box.replaceChildren(head, ...unwritten(view), list, ...rest);
  }

  const signed = view => JSON.stringify([view.key, view.files, view.more, view.undo, view.note, brief(view)]);

  function draw(anchor, view) {
    const old = anchor?._changedFiles;
    if (!anchor) return;
    if (!view?.files?.length || (!view.undo && brief(view))) { old?.box.remove(); delete anchor._changedFiles; return; }
    const signature = signed(view);
    const state = old?.key === view.key ? old : { key: view.key, box: el("section", "changed-files"), lines: new Map(), open: new Set() };
    if (old && old !== state) old.box.remove();
    if (state.signature !== signature && !state.busy) {
      state.signature = signature;
      state.also = null;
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
