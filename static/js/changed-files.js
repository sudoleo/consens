// App.changedFiles: the files an answer changed, as rows under it; a row opens
// what changed in its file. It knows no route and no chat: whoever has such a
// list gives it with the ways to more of it.
//
//   draw(anchor, view)   under `anchor`, the answer's text; null takes it away
//   view: {key (also where comments on its lines belong, line-notes.js), files: [{path, kind: "added"|"changed"|"deleted", added, removed, lines, rights?, ends?,
//          replaced? (what somebody else had changed there is gone), own? (the whole version before can be had)}], more, partial?,
//          there(file) -> whether the answer itself shows this file (optional),
//          lines(index) -> Promise of {lines: [[" "|"+"|"-"|"@", text]], from, cut}, or of null when
//          there is no such view anymore: the file stays as its name,
//          own(file) -> Promise, gives the user the version before of a replaced file,
//          trouble(error) -> why it did not work, in the user's language}
//
// Paths and lines are the user's files: only ever text, never translated.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  // So many rows stand at once; one more row than that is no reason to hide any.
  const FIRST = 6;
  const PARTIAL = "This folder is too large to check every file.";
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
  function nameOf(file) {
    const cut = file.path.lastIndexOf("/") + 1;
    const name = given(el("span", "changed-files-name"));
    name.append(el("span", "changed-files-base", file.path.slice(cut)));
    if (cut) name.append(el("span", "changed-files-folder", file.path.slice(0, cut - 1)));
    name.title = file.path;
    return name;
  }

  // Only its rights are different: what that means for the user.
  function rights([before, after] = []) {
    const runs = value => /[1357]/.test(value || "");
    return !after ? "" : runs(after) && !runs(before) ? "Can be run now" : runs(before) && !runs(after) ? "Can’t be run anymore" : "Permissions changed";
  }

  // What a row says that neither its kind nor its lines do, "" for nothing.
  function why(file) {
    if (file.replaced) return "Another change was replaced";
    if (file.kind !== "changed" || file.added || file.removed) return "";
    return file.ends ? "Line endings changed" : rights(file.rights);
  }

  function item(view, state, file, index) {
    const node = el("li", `changed-files-item is-${file.kind}`);
    const shows = file.lines && state.lines.get(index) !== null; // null: asked for, and gone
    const opens = shows || Boolean(file.own);
    const row = el(opens ? "button" : "div", "changed-files-file");
    row.append(App.fileDiff.mark(App.fileDiff.typeOf(file.path), "changed-files-mark"), nameOf(file));
    const counts = file.added || file.removed;
    const word = why(file) || (file.kind === "added" ? "New" : file.kind === "deleted" ? "Deleted" : "");
    row.classList.toggle("is-told", file.replaced === true);
    if (word) row.append(el("span", "changed-files-kind", word));
    if (counts) row.append(App.fileDiff.stat(file));
    node.append(row);
    if (!opens) return node;
    row.type = "button";
    row.append(App.fileDiff.mark("more", "changed-files-more"));
    row.setAttribute("aria-expanded", "false");
    const show = data => {
      row.setAttribute("aria-expanded", "true");
      node.classList.add("is-open");
      if (file.replaced) node.append(own(view, file));
      if (!data) return;
      const box = App.fileDiff.draw(data, { source: view.key, path: file.path });
      row.setAttribute("aria-controls", box.id);
      node.append(box);
    };
    const shut = () => {
      node.classList.remove("is-open");
      row.setAttribute("aria-expanded", "false");
      row.removeAttribute("aria-controls");
      node.querySelectorAll(".file-diff, .changed-files-words, .changed-files-own").forEach(part => part.remove());
    };
    row.addEventListener("click", async () => {
      if (node.classList.contains("is-open")) { shut(); state.open.delete(index); return; }
      if (row.getAttribute("aria-busy")) return;
      shut();
      // The row opens once, at its full height, when the lines are here.
      let data = state.lines.get(index);
      if (!data && shows) {
        row.setAttribute("aria-busy", "true");
        try {
          data = await view.lines(index);
          state.lines.set(index, data);
        } catch (error) {
          if (error?.name !== "AbortError") node.append(words(view.trouble(error)));
          return;
        } finally { row.removeAttribute("aria-busy"); }
      }
      if (!data && !file.own) {
        const held = row === document.activeElement;
        const plain = item(view, state, file, index);
        node.replaceWith(plain);
        if (held) { plain.tabIndex = -1; plain.focus({ preventScroll: true }); }
        return;
      }
      if (!node.isConnected || node.classList.contains("is-open")) return;
      state.open.add(index);
      show(data);
    });
    if (state.open.has(index) && (state.lines.has(index) || !shows)) show(state.lines.get(index));
    return node;
  }

  // The lines below may be cut off; the version itself is whole.
  function own(view, file) {
    const line = given(el("p", "changed-files-own", ""));
    line.append(el("span", "", t("What had been changed there meanwhile is no longer in the file like that.")));
    if (!file.own) return line;
    const get = el("button", "text-link", t("Download the earlier version"));
    get.type = "button";
    get.addEventListener("click", async () => {
      if (line.nextElementSibling?.matches(".changed-files-words")) line.nextElementSibling.remove();
      get.disabled = true;
      try { await view.own(file); } catch (error) { if (error?.name !== "AbortError") line.after(words(view.trouble(error))); }
      finally { get.disabled = false; }
    });
    line.append(get);
    return line;
  }

  function words(text) {
    const line = given(el("p", "changed-files-words", text));
    line.setAttribute("role", "status");
    return line;
  }

  // Only new files, and the answer shows them all: a second list says nothing new.
  const told = view => Boolean(view.there) && !view.more && view.files.every(file => file.kind === "added" && view.there(file));

  function fill(box, view, state) {
    const { files } = view;
    const count = files.length + view.more;
    const head = el("div", "changed-files-head");
    const title = given(el("h4", "changed-files-title", count === 1 ? t("1 file changed") : t("{count} files changed", { count })));
    title.id = `changed-files-${++ids}`;
    box.setAttribute("aria-labelledby", title.id);
    head.append(title);
    const sum = name => files.reduce((all, file) => all + file[name], 0);
    if (!view.more) head.append(App.fileDiff.stat({ added: sum("added"), removed: sum("removed") }));
    const list = el("ul", "changed-files-list");
    list.setAttribute("role", "list");
    const whole = state.whole || files.length <= FIRST + 1;
    // What the user would miss comes first, or it could stand among those nobody opens.
    const order = [...files.keys()].sort((a, b) => Number(files[b].replaced === true) - Number(files[a].replaced === true));
    const rows = from => order.slice(from, whole || from ? undefined : FIRST).map(index => item(view, state, files[index], index));
    list.append(...rows(0));
    const rest = [];
    if (!whole) {
      const all = given(el("button", "changed-files-all", t("Show all {count} files", { count: files.length })));
      all.type = "button";
      all.addEventListener("click", () => {
        state.whole = true;
        list.append(...rows(FIRST));
        const next = list.children[FIRST];
        all.remove();
        const target = next.querySelector("button") || next;
        if (target === next) next.tabIndex = -1;
        target.focus({ preventScroll: true });
      });
      rest.push(all);
    }
    if (view.more) rest.push(given(el("p", "changed-files-note", view.more === 1 ? t("One more file was changed.") : t("{count} more files were changed.", { count: view.more }))));
    if (view.partial) rest.push(given(el("p", "changed-files-note", t(PARTIAL))));
    box.replaceChildren(head, list, ...rest);
  }

  function draw(anchor, view) {
    const old = anchor?._changedFiles;
    if (!anchor) return;
    if (!view?.files?.length || told(view)) { old?.box.remove(); delete anchor._changedFiles; return; }
    const signature = JSON.stringify([view.files, view.more, view.partial]);
    const state = old?.key === view.key ? old : { key: view.key, box: el("section", "changed-files"), lines: new Map(), open: new Set() };
    if (old && old !== state) old.box.remove();
    if (state.signature !== signature) {
      state.signature = signature;
      state.lines.clear();
      state.open.clear();
      fill(state.box, view, state);
    }
    anchor._changedFiles = state;
    const above = App.answerTail?.(anchor) || anchor; // the box itself once it stands
    if (above !== state.box && above.nextElementSibling !== state.box) above.after(state.box);
  }

  App.changedFiles = Object.freeze({ draw, why, PARTIAL });
})();
