// App.fileDiff: how a changed file looks wherever one is listed: its mark, its
// counts and the difference itself. changed-files.js draws the list under an
// answer with it, project-changes.js the lists of the panel and of the copies.
//
//   typeOf(path) -> "code" | "page" | "picture"; mark(name, className) -> its drawing, or "more"
//   stat({added, removed}) -> "+18 −3"
//   draw({lines: [[" "|"+"|"-"|"@", text]], from, cut}, {path, source, noteSource?, drafts?}) -> the difference;
//        with `source` its lines take comments (line-notes.js)
//   fold(parts, {body, open, fill(open), flipped(open)}) -> the line that opens the files in `body`:
//        `fill` puts there what stands open or closed and says whether that is anything
//
// Paths and lines are the user's files: only ever text, never translated.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const NS = "http://www.w3.org/2000/svg";
  const MOST_LINES = 3000;
  const MARKS = {
    code: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5.5l-3 13",
    page: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6",
    picture: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5M15.5 9h.01",
    more: "m9 6 6 6-6 6",
  };
  const TYPES = [[/\.(png|jpe?g|gif|webp|avif|svg|heic|ico)$/i, "picture"],
    [/\.(m?[jt]sx?|py|rb|go|rs|swift|kt|java|c|h|cpp|cs|php|sh|css|s[ac]ss|html?|json|ya?ml|toml|sql|vue|svelte)$/i, "code"]];
  let ids = 0;

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }

  const typeOf = path => TYPES.find(([type]) => type.test(path))?.[1] || "page";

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

  function summary(files, count) {
    // An incomplete list cannot speak for the kinds of the remaining files.
    if (count && files.length === count) {
      if (files.every(file => file.kind === "added")) return count === 1 ? t("1 new file") : t("{count} new files", { count });
      if (files.every(file => file.kind === "deleted")) return count === 1 ? t("1 file deleted") : t("{count} files deleted", { count });
    }
    return count === 1 ? t("1 file changed") : t("{count} files changed", { count });
  }

  function stat({ added, removed }) {
    const box = given(el("span", "file-diff-stat"));
    const part = (className, sign, count, words) => {
      const number = el("span", className, `${sign}${App.format?.number?.(count) ?? count}`);
      number.setAttribute("role", "img");
      number.setAttribute("aria-label", t(words, { count }));
      box.append(number);
    };
    if (added) part("is-added", "+", added, "Lines added: {count}");
    if (removed) part("is-removed", "\u2212", removed, "Lines removed: {count}");
    return box;
  }

  function fold(parts, { body, open, fill, flipped }) {
    const line = el("button", "file-fold");
    line.type = "button";
    // On a phone the counts go as a whole where there is no room for them (file-diff.css).
    const room = part => { const box = el("span", "file-fold-room"); box.append(part); return box; };
    line.append(...parts.map(part => (part.classList.contains("file-diff-stat") ? room(part) : part)), mark("more", "file-fold-more"));
    body.id ||= `file-fold-${++ids}`;
    line.setAttribute("aria-controls", body.id);
    const show = now => { body.hidden = !fill(now); };
    line.setAttribute("aria-expanded", String(open));
    show(open);
    line.addEventListener("click", () => {
      open = !open;
      line.setAttribute("aria-expanded", String(open));
      flipped(open);
      if (App.disclosure) App.disclosure.panel(body, open, show);
      else show(open);
    });
    return line;
  }

  // The numbers are those of the file as it is now, so a removed line has
  // none; `from` and a gap ("@") say where both sides go on, old and new.
  function draw(data, { path = "", source = "", noteSource, drafts } = {}) {
    const box = given(el("div", "file-diff"));
    box.id = `file-diff-${++ids}`;
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", t("Changes in {file}", { file: path }));
    const table = el("div", "file-diff-lines");
    const at = value => String(value ?? "").trim().split(/\s+/).map(Number).filter(Number.isFinite).at(-1);
    let now = at(data.from) || 1, was = Number.parseInt(data.from, 10) || now;
    const takesNotes = Boolean(source && App.lineNotes), rows = [];
    const lines = Array.isArray(data.lines) ? data.lines : [];
    // Both sides of each passage for the tones: as it is now, and as it was, where only what went is still to be toned.
    const sides = [];
    let after = [], before = [];
    for (const [index, line] of lines.slice(0, MOST_LINES).entries()) {
      const kind = String(line?.[0] ?? " "), text = String(line?.[1] ?? "");
      if (kind === "@") {
        now = at(text) || now;
        was = Number.parseInt(text, 10) || was;
        after = [];
        before = [];
        if (table.childElementCount) table.append(el("div", "file-diff-gap"));
        continue;
      }
      const row = el("div", `file-diff-line${kind === "+" ? " is-added" : kind === "-" ? " is-removed" : ""}`);
      const sign = el("span", "file-diff-sign", kind === "-" ? "\u2212" : kind === "+" ? "+" : "");
      const number = el(takesNotes ? "button" : "span", "file-diff-number", kind === "-" ? "" : String(now));
      rows.push({ node: row, button: number, at: index, kind: kind === "+" || kind === "-" ? kind : " ", text, was, is: now });
      const words = el("code", "file-diff-text", text || " ");
      row.append(number, sign, words);
      if (!after.length && !before.length) sides.push(after, before);
      if (kind !== "-") after.push(words);
      if (kind !== "+") before.push(kind === "-" ? words : text);
      if (kind !== "-") now += 1;
      if (kind !== "+") was += 1;
      table.append(row);
    }
    box.append(table);
    window.ConsensusCode?.file(sides.filter(side => side.some(line => typeof line !== "string")), path);
    const cut = Boolean(data.cut || lines.length > MOST_LINES);
    if (takesNotes) App.lineNotes.on(box, table, { source, noteSource, path, rows, drafts, cut });
    if (cut) box.append(el("p", "file-diff-cut", t("The rest is not shown here.")));
    return box;
  }

  const PARTIAL = "This folder is too large to check every file.";
  // Only its rights are different: what that means for the user.
  function rights([before, after] = []) {
    const runs = value => /[1357]/.test(value || "");
    return !after ? "" : runs(after) && !runs(before) ? "Can be run now" : runs(before) && !runs(after) ? "Can’t be run anymore" : "Permissions changed";
  }

  // What a row says that neither its kind nor its lines do, "" for nothing.
  function why(file, notes) {
    if (file.back) return "Taken back";
    if (file.replaced) return "Another change was replaced";
    if (file.unsure) return "Authorship unclear";
    if (notes?.has(file.path)) return "Note";
    if (file.kind !== "changed" || file.added || file.removed) return "";
    return file.ends ? "Line endings changed" : rights(file.rights);
  }

  App.fileDiff = Object.freeze({ typeOf, mark, summary, stat, draw, fold, why, PARTIAL });
})();
