// =====================================================================
// project-rows.js
// App.projectRows: a project in the list of chats. Its chats have no rows of
// their own there: one row stands for all of them, says how many are at work
// or that something needs the person, and leads to the page of the project
// (tasks-button.js has the click). A search and the page All chats still show each chat, and
// a pinned one keeps its place.
//
//   place(list, { rowsOf, inbox, open, still })
//                  the rows of these projects: [{ node, group, time }]. `rowsOf`: the
//                  chats in it that are folded into the row, `open`: the row of the chat
//                  on the page, `still`: nothing may change its group now
//   held()         something waited in the last `place`
//   into(rows, own, inbox)  a group of the inbox with its projects among the chats
//   isRow(node)
//
// chat-list.js draws the list and asks here.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const WORKS = new Set(["running", "queued", "later"]);
  const GROUP = Object.freeze({ needs: "you", done: "you", works: "running" });
  const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.6l3.2 3.2L13 4.8"/></svg>';

  const made = new Map();          // project -> {node, art, name, words, sign, state}
  const placed = new Map();        // project -> {group, state, at}: where it stands since when
  let waits = false;

  function make(id) {
    const node = Object.assign(document.createElement("button"), { type: "button", className: "project-row" });
    const [art, name, words, sign] = ["folder-art", "project-row-name", "chat-state", "chat-sign"].map(part => Object.assign(document.createElement("span"), { className: part }));
    // The person's own words, and the app's in the page's language already.
    for (const part of [name, words]) part.dataset.i18nSkip = "";
    name.translate = false;
    art.innerHTML = App.chatProjects.folderGlyph();
    art.setAttribute("aria-hidden", "true");
    sign.setAttribute("aria-hidden", "true");
    node.append(art, name, words, sign);
    node.dataset.project = id;
    const parts = { node, art, name, words, sign, state: null };
    made.set(id, parts);
    return parts;
  }
  const say = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  // The project chat waits while its tasks work, so it is not counted with them.
  const atWork = rows => rows.filter(row => WORKS.has(App.chatProjects.standing(row.dataset.id).state)).length;
  function wordsOf(state, rows) {
    if (state === "needs") return App.t("Needs you");
    if (state === "done") return App.t("Done");
    if (state !== "works") return "";
    const count = atWork(rows);
    return count > 1 ? App.t("{count} working", { count: App.format.number(count) }) : App.t("Working");
  }

  function dress(parts, project, state, rows, around) {
    const { node, art, name, words, sign } = parts;
    App.connectFolders?.decorate(art, project.folder?.device || "", project.folder?.id || "");
    say(name, [project.name, project.hint].filter(Boolean).join(" · "));
    say(words, wordsOf(state, rows));
    if (node.classList.contains("is-around") !== around) node.classList.toggle("is-around", around);
    if (parts.state === state) return;
    parts.state = node.dataset.state = state;
    sign.hidden = !state;
    sign.classList.toggle("spinner", state === "works");
    sign.innerHTML = state === "done" ? TICK : state === "needs" ? "<i></i>" : "";
  }

  function place(list, { rowsOf, inbox, open, still }) {
    waits = false;
    const here = new Set(), found = [];
    for (const project of list) {
      const rows = rowsOf(project.id);
      if (!rows.length) continue;
      here.add(project.id);
      const state = App.chatProjects.stateOf(project.id), around = rows.includes(open), before = placed.get(project.id);
      const time = Math.max(...rows.map(row => Number(row.dataset.listTime) || 0));
      let group = inbox ? GROUP[state] || "" : "";
      // What is read keeps its place until the person goes on.
      if (!group && around && before?.group === "you") group = "you";
      if (before && before.group !== group && still) { waits = true; group = before.group; }
      if (before?.group !== group || before.state !== state) placed.set(project.id, { group, state, at: time });
      const parts = made.get(project.id) || make(project.id);
      dress(parts, project, state, rows, around);
      found.push({ node: parts.node, group, time });
    }
    for (const id of placed.keys()) if (!here.has(id)) placed.delete(id);
    for (const [id, { node }] of made) if (!here.has(id)) { node.remove(); made.delete(id); }
    return found;
  }

  function into(rows, own, inbox) {
    const all = [...rows];
    for (const { node } of own) {
      const { state, at } = placed.get(node.dataset.project), urgent = state === "needs" || state === "works";
      const next = all.findIndex(one => {
        const stands = isRow(one) ? null : inbox.placeOf(one);
        return stands && (stands.first === urgent ? stands.at < at : urgent);
      });
      all.splice(next < 0 ? all.length : next, 0, node);
    }
    return all;
  }
  const isRow = node => node.classList?.contains("project-row") === true;

  App.projectRows = Object.freeze({ place, into, isRow, held: () => waits });
})();
