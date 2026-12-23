// App.projectChanges: files an AI changed in its copy of a project on the
// user's computer, each with its difference (docs/connect.md, "Copies of a
// project"). `draw` only shows what it is handed, `follow` asks the computer.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const MOST = 200;
  const PATH_CHARS = 1000;
  const LINE_CHARS = 2000;
  const KINDS = { added: "New", deleted: "Deleted" };
  const MARKS = {
    code: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5.5l-3 13",
    page: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6",
    picture: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5M15.5 9h.01",
    more: "m9 6 6 6-6 6",
  };
  const TYPES = [[/\.(png|jpe?g|gif|webp|avif|svg|heic)$/i, "picture"],
    [/\.(m?[jt]sx?|py|rb|go|rs|swift|kt|java|c|h|cpp|cs|php|sh|css|html?|json|ya?ml|toml|sql|vue)$/i, "code"]];
  const WHY = {
    clash: "Your project has other changes at the same place. The AI has to combine them.",
    guarded: "This file decides what an AI or a program may do here, so only you can change it.",
    unreadable: "This is a link or a file that can’t be read.",
  };

  const words = (value, most) => (typeof value === "string" ? value.slice(0, most) : "");
  const number = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const count = value => App.format?.number?.(value) ?? value;
  function element(tag, className, parts = []) {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  }
  // A path or a line of the person's own: never looked up as page text.
  function given(node) {
    node.translate = false;
    node.setAttribute("data-i18n-skip", "");
    return node;
  }
  function button(className, parts, run) {
    const node = element("button", className, parts);
    node.type = "button";
    node.addEventListener("click", run);
    return node;
  }

  function mark(name, className) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", className);
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", MARKS[name]);
    svg.append(path);
    return svg;
  }

  // As little believed as everything else a computer sends.
  function read(raw) {
    const files = [];
    for (const item of (Array.isArray(raw) ? raw : []).slice(0, MOST)) {
      const path = words(item?.path, PATH_CHARS);
      if (!path || !["added", "changed", "deleted"].includes(item.kind)) continue;
      files.push({ path, kind: item.kind, added: number(item.added), removed: number(item.removed), lines: item.lines === true, open: Object.hasOwn(WHY, item.open) ? item.open : "", ...(item.open === "clash" || item.clash === true ? { clash: true } : {}), seen: words(item.seen, 64) });
    }
    return files;
  }

  function stat({ added, removed }) {
    const box = given(element("span", "agent-changes-stat"));
    if (added) box.append(element("span", "is-added", [`+${count(added)}`]));
    if (removed) box.append(element("span", "is-removed", [`\u2212${count(removed)}`]));
    return box;
  }

  // `lines`: [kind, text]; "@" stands for a stretch left out, its text names
  // the next line before and after the change.
  function diff({ lines, from, cut }, { source = "", path = "" } = {}) {
    const rows = [];
    const table = element("div", "agent-diff-lines");
    let before = number(from) || 1, after = before;
    for (const [at, line] of (Array.isArray(lines) ? lines : []).entries()) {
      const [kind, text] = Array.isArray(line) ? line : [];
      if (kind === "@") {
        const [was, is] = String(text).split(" ").map(Number);
        before = number(was) || before;
        after = number(is) || after;
        table.append(element("div", "agent-diff-gap", ["⋯"]));
        continue;
      }
      const button = element(source ? "button" : "span", "agent-diff-number", [String(kind === "-" ? before : after)]);
      const row = element("div", `agent-diff-line${kind === "+" ? " is-added" : kind === "-" ? " is-removed" : ""}`, [
        button,
        element("span", "agent-diff-sign", [kind === "-" ? "\u2212" : kind === "+" ? "+" : ""]),
        element("code", "agent-diff-text", [words(text, LINE_CHARS) || " "])]);
      rows.push({ node: row, button, at, kind: kind === "+" || kind === "-" ? kind : " ", text: words(text, LINE_CHARS), was: before, is: after });
      if (kind !== "+") before += 1;
      if (kind !== "-") after += 1;
      table.append(row);
    }
    const box = given(element("div", "agent-diff", [table]));
    box.tabIndex = 0;
    if (source) App.lineNotes?.on(box, table, { source, path, rows });
    return cut ? [box, element("p", "agent-changes-why", [App.t("The rest is too long to show here.")])] : [box];
  }

  // `spec`: files (as `read` gives them, `word` says what its kind does not, `clash` that the
  // user changed it as well, `told` that the word stands on a phone too), title,
  // note (a line under them), action { label, run }, and
  // look(file) for a difference, whose lines take comments where `source` names
  // the chat and the answer it is of (line-notes.js). Drawn again with the same files the page stays
  // as it is, and what was open stays open.
  function draw(host, spec) {
    if (!host) return;
    const { files = [], total: all = files.length, title = "", note = "", action = null, look = null, source = "" } = spec || {};
    if (!files.length) { host.replaceChildren(); host._changes = null; return; }
    const key = JSON.stringify([files, all, title, note, action?.label]);
    const own = host._changes ||= { key: "", open: new Set(), found: new Map() };
    Object.assign(own, { look, action, source, count: all });
    if (own.key === key) return;
    own.key = key;
    const held = host.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
    const total = files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
    const words = title || (all === 1 ? App.t("1 file changed") : App.t("{count} files changed", { count: all }));
    const head = element("div", "agent-changes-head", [element("h4", "agent-changes-title", [words])]);
    // A sum over part of the files would be wrong.
    if (all === files.length) head.append(stat(total));
    if (action) {
      const node = button("agent-changes-action", [App.t(action.label)], () => own.action?.run());
      node.dataset.focus = "action";
      head.append(node);
    }
    host.replaceChildren(element("section", "agent-changes", [head, element("ul", "agent-changes-list", files.map(file => item(own, file))), ...(note ? [element("p", "agent-changes-why", [App.t(note)])] : [])]));
    if (held) [...host.querySelectorAll("[data-focus]")].find(node => node.dataset.focus === held)?.focus({ preventScroll: true });
  }

  function item(own, file) {
    const node = element("li", `agent-changes-item is-${file.kind === "added" ? "new" : file.kind === "deleted" ? "gone" : "changed"}`);
    const cut = file.path.lastIndexOf("/") + 1;
    const name = given(element("span", "agent-changes-name", [element("span", "agent-changes-base", [file.path.slice(cut)])]));
    if (cut) name.append(element("span", "agent-changes-folder", [file.path.slice(0, cut - 1)]));
    const row = button("agent-changes-file", [mark(TYPES.find(([type]) => type.test(file.path))?.[1] || "page", "agent-changes-mark"), name], () => flip());
    row.dataset.focus = `file:${file.path}`;
    // Said before anybody opens it: the AI may leave only one of the two changes.
    const word = file.clash ? "Also changed by you" : file.word || KINDS[file.kind];
    row.classList.toggle("is-told", Boolean(file.clash || file.told));
    if (word) row.append(element("span", "agent-changes-kind", [App.t(word)]));
    if (file.lines) row.append(stat(file));
    const opens = Boolean((file.lines && own.look) || file.open);
    row.disabled = !opens;
    node.append(row);
    if (!opens) return node;
    row.append(mark("more", "agent-changes-more"));
    row.setAttribute("aria-expanded", "false");

    // Opened again, or drawn again, it shows at once what was already read.
    const known = JSON.stringify(file);
    let asking = false;
    async function flip() {
      if (own.open.has(file.path)) {
        own.open.delete(file.path);
        close();
        return;
      }
      own.open.add(file.path);
      if (file.lines && own.look && !own.found.has(known)) {
        if (asking) return;
        asking = true;
        row.setAttribute("aria-busy", "true");
        const found = await Promise.resolve(own.look(file)).catch(() => null);
        asking = false;
        row.removeAttribute("aria-busy");
        if (found) own.found.set(known, found);
        if (!node.isConnected || !own.open.has(file.path)) return;
      }
      show();
    }
    // The row itself stays where it is, and with it the focus.
    function under(parts) {
      while (row.nextSibling) row.nextSibling.remove();
      node.append(...parts);
    }
    function close() {
      row.setAttribute("aria-expanded", "false");
      node.classList.remove("is-open");
      under([]);
    }
    function show() {
      const found = own.found.get(known);
      const parts = found ? diff(found, { source: own.source, path: file.path }) : file.lines && own.look ? [element("p", "agent-changes-why", [App.t("This change can’t be shown right now.")])] : [];
      if (file.open) parts.push(element("p", "agent-changes-why", [App.t(WHY[file.open])]));
      row.setAttribute("aria-expanded", "true");
      node.classList.add("is-open");
      under(parts);
    }
    if (own.open.has(file.path)) show();
    return node;
  }

  // What a chat changed in its copy and the project lacks. With `bring` the
  // person chose that answer and can have the rest brought over: `bring()` asks
  // the chat's own AI for it. Resolves once it is on the page.
  async function follow(host, { chat, bring = null }) {
    const uid = window.auth?.currentUser?.uid || null;
    const current = host._follows = {};
    // Only ever with the sign-in of the account that sees this.
    const headers = async () => {
      const user = window.auth?.currentUser;
      const token = user && user.uid === uid ? await user.getIdToken() : null;
      if (!token || window.auth.currentUser !== user) throw new DOMException("Another account", "AbortError");
      return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    };
    const ask = async (rest, body) => {
      const response = await App.connect.fetch(`/agent/chats/${encodeURIComponent(chat)}/changes${rest}`,
        { headers: await headers(), cache: "no-store", ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new Error("changes");
      return response.json();
    };
    const given = (await ask("")).files;
    // The list ends somewhere, the number does not.
    const files = read(given), total = files.length < MOST ? files.length : given.length;
    if (host._follows !== current || (window.auth?.currentUser?.uid || null) !== uid) return;
    draw(host, { files, total, look: file => ask("/look", { path: file.path }), ...(bring ? {
      title: total === 1 ? App.t("1 file not in your project yet") : App.t("{count} files not in your project yet", { count: total }),
      action: files.some(file => !["guarded", "unreadable"].includes(file.open)) ? { label: "Bring into the project", run: bring } : null } : {}) });
  }

  function clear(host) {
    host._follows = null;
    draw(host, null);
  }

  App.projectChanges = Object.freeze({ read, draw, follow, clear });
})();
