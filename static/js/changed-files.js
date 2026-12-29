// App.changedFileRows, behind App.changedFiles (changed-files-gate.js): the files an answer changed, as one line under it that
// opens their rows. Warnings stand in the summary until the list is opened.
//
//   draw(anchor, view)   under `anchor`, the answer's text; null takes it away
//   view: {key (also where comments on its lines belong, line-notes.js), files: [{path, kind: "added"|"changed"|"deleted", added, removed, lines, rights?, ends?,
//          unsure? (the file may include other work), replaced? (what somebody else had changed there is gone), own? (the whole version before can be had)}], more, partial?,
//          notes? {key, has(path), under(box, path)} (what reviewers say about a file, connect-git.js),
//          quiet? (the files are not what was asked for: the line stands back, and its way back is in it),
//          there(file) -> whether the answer itself shows this file (optional),
//          lines(index) -> Promise of {lines: [[" "|"+"|"-"|"@", text]], from, cut}, or of null when
//          there is no such view anymore: the file stays as its name,
//          own(file) -> Promise, gives the user the version before of a replaced file,
//          trouble(error) -> why it did not work, in the user's language,
//          undo({back, paths}) (optional) -> Promise: takes back what the answer did to these files or to
//          all (`paths` null), or with `back` false brings it back. It keeps `back` in `files` up to date
//          and gives {stays: {path: why it stays}, said}. Files with `undo` can be taken back,
//          others? {files, lines(index)} (what somebody else changed in the folder meanwhile: a line of its own
//          below, that neither counts with the answer's files nor goes back with them)}
//
// Paths and lines are the user's files: only ever text, never translated.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  // So many rows open at once; one more row than that is no reason to hide any.
  const FIRST = 12;
  const { why, PARTIAL } = App.fileDiff;
  // The lists somebody opened, as long as the page is there: an answer is drawn
  // again when it moves into the history or its chat is opened once more.
  const opened = new Set();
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
    name.append(el("span", "changed-files-base", App.changedFiles.displayName(file.path.slice(cut))));
    if (cut) name.append(el("span", "changed-files-folder", App.changedFiles.displayName(file.path.slice(0, cut - 1))));
    name.title = App.changedFiles.displayName(file.path);
    return name;
  }

  // The review often ends when the files are on the page already, one of them maybe open: nothing in it is drawn again.
  function word(view, file, row, box) {
    const noted = Boolean(view.notes?.has(file.path));
    const alone = view.files.length === 1 && !view.more && !view.quiet && !file.added && !file.removed ? "Changed" : "";
    const said = why(file, view.notes) || (file.kind === "added" ? "New" : file.kind === "deleted" ? "Deleted" : alone);
    row.classList.toggle("is-told", (file.replaced === true || file.unsure === true || noted) && !file.back);
    row.querySelector(".changed-files-kind")?.remove();
    if (said) row.querySelector(".changed-files-name").after(el("span", "changed-files-kind", said));
    if (!box) return;
    box.querySelectorAll(".line-mark").forEach(node => node.remove());
    view.notes?.under(box, file.path);
  }

  function item(view, state, file, index) {
    const node = el("li", `changed-files-item is-${file.kind}`);
    const shows = file.lines && state.lines.get(index) !== null; // null: asked for, and gone
    // With a single file the button in the line is about it.
    const turns = Boolean(view.undo && file.undo && view.files.length > 1);
    const opens = shows || Boolean(file.own) || turns;
    const row = el(opens ? "button" : "div", "changed-files-file");
    row.append(App.fileDiff.mark(App.fileDiff.typeOf(file.path), "changed-files-mark"), nameOf(file));
    const counts = file.added || file.removed;
    node.classList.toggle("is-back", file.back === true);
    word(view, file, row);
    node._word = now => word(now, file, row, node.querySelector(".file-diff"));
    if (counts) row.append(App.fileDiff.stat(file));
    node.append(row);
    if (state.stays[file.path]) node.append(words(state.stays[file.path], "changed-files-stays"));
    if (!opens) return node;
    row.dataset.focus = `file:${index}`;
    row.type = "button";
    row.append(App.fileDiff.mark("more", "changed-files-more"));
    row.setAttribute("aria-expanded", "false");
    const show = data => {
      row.setAttribute("aria-expanded", "true");
      node.classList.add("is-open");
      if (file.replaced) node.append(own(view, file));
      if (turns) node.append(turn(view, state, file, index));
      if (!data) return;
      const box = App.fileDiff.draw(data, { source: view.key, path: file.path });
      state.view.notes?.under(box, file.path);
      row.setAttribute("aria-controls", box.id);
      node.append(box);
    };
    const shut = () => {
      node.classList.remove("is-open");
      row.setAttribute("aria-expanded", "false");
      row.removeAttribute("aria-controls");
      node.querySelectorAll(".file-diff, .changed-files-words:not(.changed-files-stays), .changed-files-own").forEach(part => part.remove());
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
      if (!data && !file.own && !turns) {
        const held = row === document.activeElement;
        const plain = item(view, state, file, index);
        node.replaceWith(plain);
        state.nodes.set(index, plain);
        if (held) { plain.tabIndex = -1; plain.focus({ preventScroll: true }); }
        return;
      }
      if (!node.isConnected || node.classList.contains("is-open")) return;
      state.open.add(index);
      show(data);
      // Only a deliberate opening can move the page. A late reply must not
      // pull the reader back to a file they have scrolled past.
      if (turns) {
        const bounds = row.getBoundingClientRect();
        const { edge, fade } = readingRoom();
        const button = node.querySelector(".changed-files-one button");
        if (button && bounds.bottom > 0 && bounds.top < edge) {
          const shift = Math.ceil(button.getBoundingClientRect().bottom - (edge - fade));
          if (shift > 0 && shift < bounds.top) window.scrollBy({ top: shift, behavior: App.scrollBehavior?.() || "auto" });
        }
      }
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

  // The way back, and the way there again, of one file.
  function turn(view, state, file, index) {
    const line = el("p", "changed-files-own changed-files-one");
    line.append(turner(view, state, { back: !file.back, paths: [file.path] }, `turn:${index}`));
    return line;
  }

  // Of all files: whatever can still go back does; when nothing else can, all of it comes again.
  function turnAll(view, state) {
    const some = view.undo ? view.files.filter(file => file.undo) : [];
    if (!some.length) return null;
    const back = some.some(file => !file.back && !state.stays[file.path]) || !some.some(file => file.back);
    const button = turner(view, state, { back, paths: null }, "turn");
    button.classList.add("changed-files-turn");
    return button;
  }

  function turner(view, state, request, key) {
    const button = given(el("button", "text-link", request.back ? t("Take back") : t("Bring back")));
    button.type = "button";
    button.dataset.focus = key;
    button.addEventListener("click", async () => {
      if (state.turning) return;
      state.turning = true;
      button.setAttribute("aria-busy", "true");
      let done = null;
      try { done = await state.view.undo(request); } catch (error) { if (error?.name !== "AbortError") done = { said: state.view.trouble(error) }; }
      state.turning = false;
      button.removeAttribute("aria-busy");
      if (!done || !state.box.isConnected) return;
      const held = state.box.contains(document.activeElement) || document.activeElement === document.body;
      // Nothing was asked of the files when the computer was away: what is known of them stays.
      if (done.stays) state.stays = done.stays;
      state.said = done.said || "";
      // Why a file stays has to be seen, also behind the button for the rest.
      state.whole ||= state.view.files.some(file => state.stays[file.path]);
      state.signature = signatureOf(state.view);
      fillAll(state);
      tell(state);
      if (held) (state.box.querySelector(`[data-focus="${key}"]`) || state.box.querySelector("button"))?.focus({ preventScroll: true });
    });
    return button;
  }

  function readingRoom() {
    const input = document.querySelector(".input-section");
    const field = input?.getBoundingClientRect(), seen = window.visualViewport;
    const edge = Math.min(seen ? seen.offsetTop + seen.height : window.innerHeight, field?.height ? field.top : Infinity) - (App.nativeChat?.aboveField?.() || 0);
    // The halo starts above the field and has a different inset in the app.
    const fade = field?.height ? Math.max(0, -parseFloat(getComputedStyle(input, "::before").top) || 0) : 0;
    return { edge, fade };
  }

  // The note ends the list, which may go on behind the field or below the
  // edge. Then it is said above the field as well, and nothing has to move.
  function tell(state) {
    const note = state.box.querySelector(".changed-files-said");
    if (!note) return;
    const { edge, fade } = readingRoom();
    if (note.getBoundingClientRect().bottom <= edge - fade) return;
    note.removeAttribute("role"); // read out once
    App.toast({ message: state.said, key: "changed-files" });
  }

  function words(text, more = "") {
    const line = given(el("p", `changed-files-words ${more}`.trim(), text));
    line.setAttribute("role", "status");
    return line;
  }

  // Only new files, and the answer shows them all: a second list says nothing new.
  const told = view => Boolean(view.there) && !view.more && view.files.every(file => !file.unsure && file.kind === "added" && view.there(file));

  // What the line says of all its files, so that nobody has to open it for that.
  function standing(view) {
    if (view.files.some(file => file.replaced && !file.back)) return t("Another change was replaced");
    if (view.files.some(file => file.unsure)) return t("Authorship unclear");
    const back = view.files.filter(file => file.back).length;
    if (back) return back === view.files.length && !view.more ? t("Taken back") : t("{count} taken back", { count: back });
    return view.files.some(file => view.notes?.has(file.path)) ? t("Note") : "";
  }
  function stand(state) {
    if (state.standing) state.standing.textContent = standing(state.view);
  }

  function fill(box, view, state) {
    const { files } = view;
    const count = files.length + view.more;
    const words = view.named?.(count) || App.fileDiff.summary(files, count);
    const all = turnAll(view, state);
    state.nodes = new Map();
    state.standing = null;
    const rest = [];
    if (state.said) {
      const said = given(el("p", "changed-files-note changed-files-said", state.said));
      said.setAttribute("role", "status");
      rest.push(said);
    }
    box.classList.toggle("is-quiet", Boolean(view.quiet));
    const named = id => { box.setAttribute("aria-labelledby", id); return id; };

    const head = el("div", "changed-files-head");
    const title = given(el("span", "changed-files-title", words));
    title.id = named(`changed-files-${++ids}`);
    const parts = [title];
    const sum = name => files.reduce((total, file) => total + file[name], 0);
    // A sum over part of the files would be wrong.
    if (!view.more && !view.quiet) parts.push(App.fileDiff.stat({ added: sum("added"), removed: sum("removed") }));
    parts.push(state.standing = given(el("span", "changed-files-standing")));
    stand(state);
    head.classList.toggle("is-back", files.every(file => file.back));

    const body = el("div", "changed-files-body");
    const list = el("ul", "changed-files-list");
    list.setAttribute("role", "list");
    // What the user would miss comes first, or it could stand among those nobody opens.
    const priority = file => file.replaced ? 2 : file.unsure ? 1 : 0;
    const order = [...files.keys()].sort((a, b) => priority(files[b]) - priority(files[a]));
    // Rows are made when somebody wants to see them: a chat may have many such lists.
    const rows = wanted => {
      const missing = wanted.filter(index => !state.nodes.has(index));
      // Of the view as it is by now: the review may have ended since the line was drawn.
      for (const index of missing) state.nodes.set(index, item(state.view, state, files[index], index));
      if (missing.length) list.replaceChildren(...order.filter(index => state.nodes.has(index)).map(index => state.nodes.get(index)));
      const seen = new Set(wanted);
      for (const [index, node] of state.nodes) node.hidden = !seen.has(index);
    };
    const under = [];
    const reach = () => (state.whole || files.length <= FIRST + 1 ? files.length : FIRST);
    if (reach() < files.length) {
      const more = given(el("button", "changed-files-all", t("Show all {count} files", { count: files.length })));
      more.type = "button";
      more.addEventListener("click", () => {
        state.whole = true;
        rows(order);
        more.remove();
        under.splice(under.indexOf(more), 1);
        const next = state.nodes.get(order[FIRST]);
        const target = next.querySelector("button") || next;
        if (target === next) next.tabIndex = -1;
        target.focus({ preventScroll: true });
      });
      under.push(more);
    }
    if (view.more) under.push(given(el("p", "changed-files-note", view.more === 1 ? t("One more file was changed.") : t("{count} more files were changed.", { count: view.more }))));
    if (view.partial) under.push(given(el("p", "changed-files-note", t(PARTIAL))));
    body.append(list, ...under);

    const turnable = () => {
      if (all) all.hidden = !opened.has(view.key);
      head.classList.toggle("can-turn", Boolean(all && !all.hidden));
    };
    const toggle = App.fileDiff.fold(parts, { body, open: opened.has(view.key), fill(open) {
      if (open) rows(order.slice(0, reach()));
      return open;
    }, flipped(open) {
      if (open) opened.add(view.key); else opened.delete(view.key);
      turnable();
    } });
    toggle.dataset.focus = "fold";
    const heading = el("h4", "changed-files-heading");
    heading.append(toggle);
    head.append(heading);
    if (all) head.append(all);
    turnable();
    box.replaceChildren(head, body, ...rest);
  }

  // What changed beside the answer: it stands apart, or it would read as the answer's work.
  function beside(view, state) {
    const { others, key, trouble } = view;
    if (!others?.files.length) return;
    const own = state.beside ||= { box: el("section", "changed-files is-beside"), lines: new Map(), open: new Set(), stays: {}, said: "" };
    own.view = { key: `${key}:beside`, files: others.files, more: 0, quiet: true, lines: others.lines, own: view.own, trouble,
      named: count => (count === 1 ? t("1 other file changed in the folder meanwhile") : t("{count} other files changed in the folder meanwhile", { count })) };
    fill(own.box, own.view, own);
    state.box.append(own.box);
  }

  function fillAll(state) {
    if (state.view.files.length) fill(state.box, state.view, state);
    else state.box.replaceChildren();
    beside(state.view, state);
  }

  const signatureOf = view => JSON.stringify([view.files, view.more, view.partial, view.quiet, view.others?.files]);

  function draw(anchor, view) {
    const old = anchor?._changedFiles;
    if (!anchor) return;
    if (view?.files && told(view)) view = { ...view, files: [] };
    if (!view?.files?.length && !view?.others?.files.length) { old?.box.remove(); delete anchor._changedFiles; return; }
    const signature = signatureOf(view);
    const state = old?.key === view.key ? old : { key: view.key, box: el("section", "changed-files"), lines: new Map(), open: new Set(), stays: {}, said: "" };
    if (old && old !== state) old.box.remove();
    state.view = view;
    if (state.signature !== signature) {
      state.signature = signature;
      state.lines.clear();
      state.open.clear();
      Object.assign(state, { stays: {}, said: "" });
      delete state.beside;
      fillAll(state);
    } else if (state.noted !== view.notes?.key) {
      state.nodes.forEach(node => node._word(view));
      stand(state);
    }
    state.noted = view.notes?.key;
    anchor._changedFiles = state;
    // Loaded after the card that asks for more access (connect-more.js), it still stands above that.
    const card = anchor._more;
    delete anchor._more;
    const above = App.answerTail?.(anchor) || anchor; // the box itself once it stands
    if (card) anchor._more = card;
    if (above !== state.box && above !== state.box.nextElementSibling && above.nextElementSibling !== state.box) above.after(state.box);
  }

  // Which files the AI handed over: those stand in the answer already
  // (agent-workspace.js). A computer names them without their folder, so of two
  // with one name nobody knows which one it was.
  function handedOver(turn) {
    const nameIn = file => String(file.path || "").split("/").at(-1);
    const handed = new Set((turn.agent_activity || []).filter(item => item.name === "vm_share_file" && item.status === "succeeded").map(nameIn));
    const names = turn.changes.files.map(nameIn);
    return file => handed.has(nameIn(file)) && names.indexOf(nameIn(file)) === names.lastIndexOf(nameIn(file));
  }

  const GIVING = ["vm_share_file", "create_document", "revise_document"];
  const gives = turn => (turn.agent_activity || []).some(item => GIVING.includes(item.name) && item.status === "succeeded");

  function forTurn(turn, notes) {
    const connect = App.connect;
    const own = turn.plan_chat ? connect.chat(turn.plan_chat) : null;
    const id = turn.id || turn.turn_id;
    // What somebody else did in the folder meanwhile is none of the answer's work.
    const listed = turn.changes.files, handed = handedOver(turn), its = listed.filter(file => !file.other), others = listed.filter(file => file.other);
    const mine = [undefined, "own"].includes(turn.agent_settings?.project?.access);
    // Who asked for a file has it in the answer: what else was written for it
    // is a line to open. In a project the changed files are the result, and
    // an older program does not say whether there is one.
    const quiet = mine && turn.changes.project === false && gives(turn) && !its.some(file => file.replaced || file.unsure);
    const files = quiet ? its.filter(file => !handed(file)) : its;
    // "All" is what the list shows; the files in the answer stay.
    const asked = request => (quiet && !request.paths ? { ...request, paths: files.filter(file => file.undo).map(file => file.path), all: true } : request);
    const undo = files.some(file => file.undo) ? request => App.connectUndo.step(turn, asked(request)) : null;
    // A new file in a project stands in the answer and lies in the folder: from there it can be taken back.
    const there = undo && !mine ? null : handed;
    const read = own ? index => connect.ask(own.device, "GET", `/chats/${own.chat}/turns/${id}/changes/${index}`) : index => App.connectUndo.lines(turn, index);
    const linesOf = from => index => read(listed.indexOf(from[index])).catch(error => { if (error?.code === "changes_gone") return null; throw error; });
    return { key: `${turn.plan_chat || "workspace"}:${id}`, ...turn.changes, files, quiet, there, undo, notes, others: { files: others, lines: linesOf(others) }, lines: linesOf(files),
      own: file => App.agentWorkspace.download(turn.plan_chat, { id: file.own, name: file.path.split("/").at(-1) }),
      trouble: error => (error?.status === 404 ? t("This version isn’t available anymore.") : App.connectAccess.unreached(own?.device, error)) };
  }

  App.changedFileRows = Object.freeze({ draw, forTurn });
})();
