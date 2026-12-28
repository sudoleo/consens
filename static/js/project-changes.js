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

  // The lists somebody opened by their line, as long as the page is there.
  const opened = new Set();
  // Closed, a list still shows the files the person has to know about.
  const needsLook = file => Boolean(file.clash || file.replaces || file.open || file.stays);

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

  const version = (file, source) => JSON.stringify([source, file.path, file.from, file.kind, file.added, file.removed, file.seen]);

  function diff(found, own, file) {
    const { path } = file;
    const source = own.source && file.seen ? version(file, own.source) : own.source;
    const lines = (Array.isArray(found.lines) ? found.lines : []).map(line => [words(line?.[0], 1) || " ", words(line?.[1], LINE_CHARS)]);
    const box = App.fileDiff.draw({ ...found, lines }, { source, noteSource: own.noteSource, path, drafts: own.drafts });
    own.marks?.({ path }, box);
    return box;
  }

  // `spec`: files (as `read` gives them, `word` says what its kind does not, `clash` that somebody else
  // changed it as well, `told` that the word stands on a phone too), title,
  // note (a line under them), action { label, run }, `foot` (what the caller
  // keeps up under them, also when there is no file), fold (the name of the list where it stands under an
  // answer: one line that opens its rows, and a single file without a title is that line itself), and
  // marks(file, box), who puts what is said of its lines under them (connect-git.js), and
  // look(file) for a difference, whose lines take comments where `source` names
  // the chat and the answer it is of (line-notes.js). Drawn again with the same files the page stays
  // as it is, and what was open stays open. Git keeps unfinished comments in
  // `drafts` while the comparison changes in the same panel. Saved comments
  // follow their excerpt across revisions of the same repository (`noteSource`).
  function draw(host, spec) {
    if (!host) return;
    const { files = [], total: all = files.length, title = "", note = "", action = null, look = null, refresh = null, marks = null, source = "", foot = null, fold = "" } = spec || {};
    if (!files.length && !foot) { host.replaceChildren(); host._changes = null; return; }
    const key = JSON.stringify([source, files, all, title, note, action?.label, Boolean(foot), fold]);
    const previous = host._changes?.source === source || (spec.drafts && host._changes?.drafts === spec.drafts) ? host._changes : null;
    if (previous?.key === key) { Object.assign(previous, { look, refresh, marks, action }); return; }
    // A reply to a row that was replaced must never populate the new list's cache.
    const found = new Map();
    for (const file of files) {
      const known = version(file, source);
      if (previous?.found.has(known)) found.set(known, previous.found.get(known));
    }
    const own = host._changes = { key, count: all, noteSource: spec.noteSource, drafts: spec.drafts, open: previous?.open || new Set(), found, look, refresh, retried: previous?.retried || new Set(), marks, action, source };
    const held = host.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
    const total = files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
    const words = title || App.fileDiff.summary(files, all);
    // A sum over part of the files would be wrong.
    const counts = all === files.length ? stat(total) : null;
    const only = Boolean(fold && !title && !action && all === 1 && files.length === 1);
    const list = files.length ? element("ul", "agent-changes-list") : null;
    const under = note ? [element("p", "agent-changes-why", [App.t(note)])] : [];
    let head;
    if (fold && !only && all) {
      const nodes = new Map();
      const body = element("div", "agent-changes-body", [...(list ? [list] : []), ...under]);
      const line = App.fileDiff.fold([element("span", "agent-changes-title", [words]), ...(counts ? [counts] : [])], { body, open: opened.has(fold), fill(open) {
        // Rows are made when somebody wants to see them.
        const seen = files.filter(file => open || needsLook(file)), missing = seen.filter(file => !nodes.has(file));
        for (const file of missing) nodes.set(file, item(own, file));
        if (missing.length) list.replaceChildren(...files.filter(file => nodes.has(file)).map(file => nodes.get(file)));
        for (const [file, node] of nodes) node.hidden = !open && !needsLook(file);
        for (const node of under) node.hidden = !open;
        return open || seen.length > 0;
      }, flipped(open) { if (open) opened.add(fold); else opened.delete(fold); } });
      line.dataset.focus = "fold";
      head = element("div", "agent-changes-head", [element("h4", "agent-changes-heading", [line])]);
      under.splice(0, under.length);
      under.push(body);
    } else {
      head = element("div", "agent-changes-head", [element("h4", "agent-changes-title", [words]), ...(counts ? [counts] : [])]);
      if (only) head.className = "agent-changes-head visually-hidden";
      list?.append(...files.map(file => item(own, file)));
      if (list) under.unshift(list);
    }
    if (action) {
      const node = button("connect-btn is-quiet is-small agent-changes-action", [App.t(action.label)], () => own.action?.run());
      node.dataset.focus = "action";
      head.classList.add("has-action");
      head.append(node);
    }
    host.replaceChildren(element("section", `agent-changes${only ? " is-only" : ""}`, [...(all ? [head] : []), ...under, ...(foot ? [foot] : [])]));
    if (held) [...host.querySelectorAll("[data-focus]")].find(node => node.dataset.focus === held)?.focus({ preventScroll: true });
  }

  function item(own, file) {
    const node = element("li", `agent-changes-item is-${file.kind === "added" ? "new" : file.kind === "deleted" ? "gone" : "changed"}`);
    const cut = file.path.lastIndexOf("/") + 1;
    const name = given(element("span", "agent-changes-name", [element("span", "agent-changes-base", [App.changedFiles.displayName(file.path.slice(cut))])]));
    if (cut) name.append(element("span", "agent-changes-folder", [App.changedFiles.displayName(file.path.slice(0, cut - 1))]));
    name.title = App.changedFiles.displayName(file.path);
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
    const known = version(file, own.source);
    let asking = false;
    async function flip() {
      if (own.open.has(file.path)) {
        own.open.delete(file.path);
        close();
        return;
      }
      own.retried.delete(file.path);
      own.open.add(file.path);
      if (lacks()) await load();
      else show();
    }
    const lacks = () => file.lines && own.look && !own.found.has(known);
    async function load() {
      if (asking || !node.isConnected || !own.open.has(file.path)) return;
      asking = true;
      row.setAttribute("aria-busy", "true");
      let found, gone;
      try { found = await own.look(file); }
      catch (error) { gone = error?.code === "changes_gone"; }
      asking = false;
      row.removeAttribute("aria-busy");
      if (!node.isConnected) return;
      if (found && !found.missing) {
        own.found.set(known, found);
        own.retried.delete(file.path);
      }
      // A file can change again during the refresh. Give each click at most one new list.
      if (gone && file.seen && own.refresh && own.open.has(file.path) && !own.retried.has(file.path)) {
        own.retried.add(file.path);
        own.refresh();
      }
      if (own.open.has(file.path)) show(found?.missing);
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
    function show(missing = false) {
      const found = own.found.get(known);
      const parts = found ? [diff(found, own, file)] : [];
      if (!found && file.lines && own.look) parts.push(element("p", "agent-changes-why", [App.t(missing ? "This file is no longer here." : "This change can’t be shown right now.")]));
      if (file.open) parts.push(element("p", "agent-changes-why", [App.t(WHY[file.open])]));
      row.setAttribute("aria-expanded", "true");
      if (found) row.setAttribute("aria-controls", parts[0].id);
      node.classList.add("is-open");
      under(parts);
    }
    if (own.open.has(file.path)) {
      if (lacks()) queueMicrotask(load);
      else show();
    }
    return node;
  }

  // What a chat changed in its copy and the project lacks. With `bring` the
  // person chose that answer and can have the rest brought over: `bring()` asks
  // the chat's own AI for it. Resolves once it is on the page.
  // `apart`: it has a place of its own (connect-panel.js), where the files are what was asked for.
  async function follow(host, { chat, bring = null, apart = false }) {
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
    draw(host, { files, total, fold: apart ? "" : chat, look: file => ask("/look", { path: file.path }), ...(bring ? {
      title: total === 1 ? App.t("1 file not in your project yet") : App.t("{count} files not in your project yet", { count: total }),
      action: files.some(file => !["guarded", "unreadable"].includes(file.open)) ? { label: "Bring into the project", run: bring } : null } : {}) });
  }

  // The files every answer of this chat changed, the newest first.
  function drawTurns(body, view) {
    const { chat } = App.connect.chat(view.chat);
    const turns = view.turns.filter(turn => turn.changes).reverse();
    const known = new Map([...body.children].map(node => [node.dataset.turn, node]));
    const wanted = turns.map(turn => {
      const node = known.get(turn.id) || element("section", "connect-panel-turn", [given(element("p", "connect-panel-asked")), element("div", "")]);
      node.dataset.turn = turn.id;
      const question = App.lineNotes?.brief(turn.question) ?? turn.question;
      if (node.firstChild.textContent !== question) node.firstChild.textContent = question;
      node.firstChild.hidden = turns.length < 2;
      const { files, all, more, partial } = turn.changes, notes = App.connectGit?.of(turn);
      draw(node.lastChild, { source: `${view.chat}:${turn.id}`, files: files.map(file => ({ path: file.path, kind: file.kind, added: file.added, removed: file.removed, lines: file.lines, open: "", word: App.changedFiles?.why(file, notes), told: file.replaced === true || Boolean(notes?.has(file.path)) })),
        total: files.length + more, note: partial ? App.changedFiles?.PARTIAL : "", marks: (file, box) => notes?.under(box, file.path),
        look: file => App.connect.ask(view.device, "GET", `/chats/${chat}/turns/${turn.id}/changes/${all.findIndex(({ path }) => path === file.path)}`) });
      return node;
    });
    // What is there already never leaves the page, so the focus stays in it.
    for (const node of known.values()) if (!wanted.includes(node)) node.remove();
    wanted.forEach((node, index) => { if (body.children[index] !== node) body.insertBefore(node, body.children[index] || null); });
  }

  function clear(host) {
    host._follows = null;
    draw(host, null);
  }

  App.projectChanges = Object.freeze({ read, draw, drawTurns, follow, clear });
})();
