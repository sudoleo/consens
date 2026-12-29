// App.chatAbout: what stands on every chat of the sidebar beside its name
// (chat-list.js, shell.css "The chats"). The second line says at the left the
// project a chat stands in, with its icon, and at the right, always in the same
// place, the plan that answered last. Before that stands only what is not at
// rest: how long the chat has been at work, that it asks, failed or waits. The
// ring of one at work turns at the end of the name's line; once it is done, the
// helpers' green check stands there until the chat is opened, a "!" where an
// allowance or a plan was used up, and a dot where it asks or failed. An answer nobody has read and what needs
// the person also have a stronger name (shell.css).
//
// Where the project says nothing, in an account without one or while the list
// looks into one, the rows have a single line (chat-list.js `is-short`), and the dot
// stands for its word, which would leave the name no room (shell.css). Where
// no plan has ever answered, none shows a mark (`is-plain`).
//
//   dress(row, place, { apart })  `place`: { name, hint, folder } or null (chat-list.js);
//                      without it, the one the row had. `apart`: the tasks of a
//                      project chat have rows of their own beside it, else it
//                      stands for them, too, and says how many are done
//   dressIcons()       the folders' own icons came (folder-icons.js)
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const NONE = Object.freeze({ state: "" });
  const SIGNS = Object.freeze({ running: "Working", done: "Done, not opened yet" });
  const draw = path => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;
  const DOT = '<i aria-hidden="true"></i>'; // i18n-ignore
  const DRAWN = Object.freeze({ asking: DOT, failed: DOT, done: draw("M3 8.6l3.2 3.2L13 4.8"), spent: draw("M8 3v6M8 12.6v.01") });
  const places = new WeakMap();
  const drawn = new WeakMap();

  // The hour, or the day where it is another one: there is room for one of them.
  const soon = time => (new Date(time).toDateString() === new Date().toDateString() ? App.format.time(time) : App.format.weekday(time, { style: "short" }));

  function make(name, tag = "span") {
    const node = document.createElement(tag);
    node.className = name;
    return node;
  }

  const planName = plan => App.connect?.PROVIDERS?.[plan]?.name || "consens.io";
  function mark(plan) {
    const own = App.connect?.PROVIDERS?.[plan]?.family;
    const family = own && (window.MODEL_FAMILIES || []).find(item => item.provider === own);
    const node = make(`chat-plan ${family?.iconClass || ""}`.trim(), family ? "img" : "i"); // i18n-ignore
    if (family) Object.assign(node, { src: family.icon, alt: planName(plan), draggable: false });
    else { node.setAttribute("role", "img"); node.setAttribute("aria-label", planName(plan)); }
    return node;
  }

  // Rows whose tasks stand beside them: such a project chat says only how it stands itself.
  const alone = new WeakSet();
  const whole = (row, own) => (alone.has(row) ? own : App.connectTasks?.whole?.(row.dataset.id, own) || own);
  // How the chat stands: the inbox knows most, then what the computers and
  // other pages say, then a run of this page.
  function standing(row) {
    const { id, runId } = row.dataset;
    const task = App.connectTasks?.get?.(id);
    const own = App.inbox?.on?.() ? App.inbox.standing(id, alone.has(row)) : whole(row, task && { ...task, task });
    if (own?.state) return own;
    if (row.classList.contains("is-pending")) return { state: row.classList.contains("is-paused") ? "asking" : "running", since: App.runRegistry?.get?.(runId)?.startedAt || 0 };
    return own || NONE;
  }
  // Nothing broke there, and it goes on once there is room again.
  const isSpent = ({ state, spent, task }) => state === "failed" && (spent === true || task?.code === "limit_reached");
  function wordsOf(own, row) {
    const { state, later } = own;
    if (state === "snoozed") return App.t("Snoozed");
    if (state === "reminder") return App.t("Back in your inbox");
    if (state === "asking") return App.t("Needs you");
    if (state === "failed") return App.t(isSpent(own) ? "Limit reached" : "Failed");
    if (own.progress) return own.progress;
    if (state === "queued") return App.t("Waiting");
    if (state === "later") return later ? soon(later) : "";
    // A run of this page that ended without an answer (run-view.js).
    return state ? "" : row.querySelector(":scope > .run-entry-status")?.textContent || "";
  }

  // What it asks, what went wrong or how the answer begins: said to a pointer that rests on the line.
  function moreOf(own) {
    const { state, asks, gist, task } = own;
    const line = task && state !== "asking" ? App.connectTasks.line(task) : "";
    return state === "asking" ? asks || "" : state === "failed" ? line || App.t(isSpent(own) ? "Today’s allowance is used up" : "The answer couldn’t be completed.")
      : state === "done" ? line || String(gist || "").replace(/\s+/g, " ").trim() : "";
  }

  function build(row) {
    const line = make("chat-about");
    // A project's name, and the app's own words already in the page's language.
    line.setAttribute("data-i18n-skip", "");
    line.translate = false;
    if (row.dataset.id) line.id = `about-${row.dataset.id}`;
    const parts = { line, art: make("folder-art"), name: make("chat-place"), state: make("chat-state"), sign: make("chat-sign"), plan: null };
    parts.art.innerHTML = App.chatProjects?.folderGlyph?.() || "";
    line.append(parts.art, parts.name, parts.state);
    if (line.id) parts.sign.id = `sign-${row.dataset.id}`;
    row.querySelector(":scope > p")?.after(line, parts.sign);
    drawn.set(row, parts);
    return parts;
  }
  const say = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  function decorate(row, art, place) {
    if (art.hidden === Boolean(place)) art.hidden = !place;
    App.connectFolders?.decorate(art, place?.folder?.device || "", place?.folder?.id || "");
  }

  // Writes only what changes: the list looks at itself.
  function dress(row, place = places.get(row) || null, { apart = alone.has(row) } = {}) {
    places.set(row, place);
    if (apart) alone.add(row); else alone.delete(row);
    const parts = drawn.get(row)?.line.isConnected ? drawn.get(row) : build(row);
    const { line, art, name, state, sign } = parts;
    const own = standing(row), plan = App.connect?.author?.(row.dataset.id) || "";
    if ((row.dataset.task || "") !== own.state) {
      if (own.state) row.dataset.task = own.state; else delete row.dataset.task;
    }
    decorate(row, art, place);
    say(name, place ? [place.name, place.hint].filter(Boolean).join(" · ") : App.t("No project"));
    if (parts.plan?.dataset.plan !== plan) {
      parts.plan?.remove();
      parts.plan = mark(plan);
      parts.plan.dataset.plan = plan;
      line.append(parts.plan);
    }
    if (own.state === "running" && !own.progress) App.runClock?.show(state, own.since || 0);
    else { App.runClock?.stop(state); say(state, wordsOf(own, row)); }
    const kind = isSpent(own) ? "spent" : own.state, word = SIGNS[kind] || "";
    if (sign.dataset.state !== kind) {
      sign.dataset.state = kind;
      row.toggleAttribute("data-spent", kind === "spent");
      sign.hidden = !word && !DRAWN[kind];
      sign.classList.toggle("spinner", kind === "running");
      sign.innerHTML = DRAWN[kind] || "";
      // The "!" and the dots have their words beside them.
      if (word) { sign.setAttribute("role", "img"); sign.setAttribute("aria-label", App.t(word)); }
      else { sign.removeAttribute("role"); sign.removeAttribute("aria-label"); }
    }
    const more = moreOf(own);
    if (line.title !== more) line.title = more;
    const title = row.querySelector(":scope > p");
    const about = line.id && `${line.id} ${sign.id}`;
    if (title && about && title.getAttribute("aria-describedby") !== about) title.setAttribute("aria-describedby", about);
  }

  function dressIcons() {
    document.querySelectorAll("#bookmarksContainer > .bookmark").forEach(row => {
      const parts = drawn.get(row);
      if (parts) decorate(row, parts.art, places.get(row));
    });
  }

  App.chatAbout = Object.freeze({ dress, dressIcons, standing });
})();
