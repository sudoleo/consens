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
  const WHY = {
    clash: "Your project has other changes at the same place. The AI has to combine them.",
    guarded: "This file decides what an AI or a program may do here, so only you can change it.",
    unreadable: "This is a link or a file that can’t be read.",
  };

  const words = (value, most) => (typeof value === "string" ? value.slice(0, most) : "");
  const number = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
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

  // As little believed as everything else a computer sends.
  function read(raw) {
    const files = [];
    for (const item of (Array.isArray(raw) ? raw : []).slice(0, MOST)) {
      const path = words(item?.path, PATH_CHARS);
      if (!path || !["added", "changed", "deleted"].includes(item.kind)) continue;
      files.push({ path, kind: item.kind, added: number(item.added), removed: number(item.removed), lines: item.lines === true, open: Object.hasOwn(WHY, item.open) ? item.open : "", ...(item.open === "clash" || item.clash === true ? { clash: true } : {}), ...(item.replaces === true ? { replaces: true } : {}), seen: words(item.seen, 64) });
    }
    return files;
  }

  // The panel and its columns are narrower than the page: how much room the
  // counts take is up to the list (project-changes.css).
  function stat(counts) {
    const box = App.fileDiff.stat(counts);
    box.classList.add("agent-changes-stat");
    return box;
  }

  function diff(found, own, path) {
    const lines = (Array.isArray(found.lines) ? found.lines : []).map(line => [words(line?.[0], 1) || " ", words(line?.[1], LINE_CHARS)]);
    const box = App.fileDiff.draw({ ...found, lines }, { source: own.source, path });
    // Beside the lines they are about, as far as those are shown.
    for (const { line, node } of own.marks?.({ path }) || []) {
      const row = [...box.querySelectorAll(".file-diff-number")].find(one => one.textContent === String(line))?.parentElement;
      row?.after(element("div", "line-mark", [node]));
    }
    return box;
  }

  // `spec`: files (as `read` gives them, `word` says what its kind does not, `clash` that somebody else
  // changed it as well, `told` that the word stands on a phone too), title,
  // note (a line under them), action { label, run }, `foot` (what the caller
  // keeps up under them, also when there is no file), and
  // marks(file) -> [{line, node}], what stands under a line of it, and
  // look(file) for a difference, whose lines take comments where `source` names
  // the chat and the answer it is of (line-notes.js). Drawn again with the same files the page stays
  // as it is, and what was open stays open.
  function draw(host, spec) {
    if (!host) return;
    const { files = [], total: all = files.length, title = "", note = "", action = null, look = null, marks = null, source = "", foot = null } = spec || {};
    if (!files.length && !foot) { host.replaceChildren(); host._changes = null; return; }
    const key = JSON.stringify([files, all, title, note, action?.label, Boolean(foot)]);
    const own = host._changes ||= { key: "", open: new Set(), found: new Map(), last: new Map() };
    Object.assign(own, { look, marks, action, source, count: all });
    if (own.key === key) return;
    own.key = key;
    const held = host.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
    const total = files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
    const words = title || (all === 1 ? App.t("1 file changed") : App.t("{count} files changed", { count: all }));
    const head = element("div", "agent-changes-head", [element("h4", "agent-changes-title", [words])]);
    // A sum over part of the files would be wrong.
    if (all === files.length) head.append(stat(total));
    if (action) {
      const node = button("connect-btn is-quiet is-small agent-changes-action", [App.t(action.label)], () => own.action?.run());
      node.dataset.focus = "action";
      head.classList.add("has-action");
      head.append(node);
    }
    const rows = files.filter(file => !file.hidden);
    host.replaceChildren(element("section", "agent-changes", [...(all ? [head] : []), ...(rows.length ? [element("ul", "agent-changes-list", rows.map(file => item(own, file)))] : []),
      ...(note ? [element("p", "agent-changes-why", [App.t(note)])] : []), ...(foot ? [foot] : [])]));
    if (held) [...host.querySelectorAll("[data-focus]")].find(node => node.dataset.focus === held)?.focus({ preventScroll: true });
  }

  function item(own, file) {
    const node = element("li", `agent-changes-item is-${file.kind === "added" ? "new" : file.kind === "deleted" ? "gone" : "changed"}`);
    const cut = file.path.lastIndexOf("/") + 1;
    const name = given(element("span", "agent-changes-name", [element("span", "agent-changes-base", [file.path.slice(cut)])]));
    if (cut) name.append(element("span", "agent-changes-folder", [file.path.slice(0, cut - 1)]));
    const row = button("agent-changes-file", [App.fileDiff.mark(App.fileDiff.typeOf(file.path), "agent-changes-mark"), name], () => flip());
    row.dataset.focus = `file:${file.path}`;
    // Said before anybody opens it: the AI may leave only one of the two changes.
    const word = file.clash ? "Also changed in the project" : file.replaces ? "Replaces changes in the project" : file.word || KINDS[file.kind];
    row.classList.toggle("is-told", Boolean(file.clash || file.replaces || file.told));
    if (word) row.append(element("span", "agent-changes-kind", [App.t(word)]));
    if (file.lines) row.append(stat(file));
    // Why the click left it as it was.
    const stays = file.stays ? [element("p", "agent-changes-why agent-changes-stays", [file.stays])] : [];
    const opens = Boolean((file.lines && own.look) || file.open);
    row.disabled = !opens;
    node.append(row, ...stays);
    if (!opens) return node;
    row.append(App.fileDiff.mark("more", "agent-changes-more"));
    row.setAttribute("aria-expanded", "false");

    // Opened again, or drawn again, it shows at once what was already read.
    const known = JSON.stringify([file.path, file.from, file.kind, file.added, file.removed, file.seen]);
    let asking = false;
    async function flip() {
      if (own.open.has(file.path)) {
        own.open.delete(file.path);
        close();
        return;
      }
      own.open.add(file.path);
      if (lacks()) await load();
      else show();
    }
    const lacks = () => file.lines && own.look && !own.found.has(known);
    async function load() {
      if (asking) return;
      asking = true;
      row.setAttribute("aria-busy", "true");
      const found = await Promise.resolve(own.look(file)).catch(() => null);
      asking = false;
      row.removeAttribute("aria-busy");
      if (found) own.found.set(known, found);
      if (node.isConnected && own.open.has(file.path)) show();
    }
    // The row itself stays where it is, and with it the focus.
    function under(parts) {
      const last = stays[0] || row;
      while (last.nextSibling) last.nextSibling.remove();
      node.append(...parts);
    }
    function close() {
      row.setAttribute("aria-expanded", "false");
      row.removeAttribute("aria-controls");
      node.classList.remove("is-open");
      under([]);
    }
    // `before`: the lines it had, until the ones it has now are there.
    function show(before = null) {
      const found = own.found.get(known) || before;
      if (found) own.last.set(file.path, found);
      const parts = found ? [diff(found, own, file.path)] : file.lines && own.look ? [element("p", "agent-changes-why", [App.t("This change can’t be shown right now.")])] : [];
      if (file.open) parts.push(element("p", "agent-changes-why", [App.t(WHY[file.open])]));
      row.setAttribute("aria-expanded", "true");
      if (found) row.setAttribute("aria-controls", parts[0].id);
      node.classList.add("is-open");
      under(parts);
    }
    if (own.open.has(file.path)) {
      if (!lacks() || own.last.has(file.path)) show(own.last.get(file.path));
      // Once the list is on the page.
      if (lacks()) queueMicrotask(load);
    }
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
