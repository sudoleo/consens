// App.projectRuns: the other chats of a project beside the one on the page, in
// the panel at its right (connect-panel.js): what needs the person, what is at
// work, what waits and what is done. One at work also shows the steps before
// the one it is at, so that it can be watched. A click opens one in the chat's place.
// Its main chat is not among them: it is where one comes back to.
//
//   follow(host, project, chat)  draws the runs of that project into `host` and
//                                goes on doing so; `chat`: the one on the page.
//                                Without a project it lets go of them
//   busy(project)                something in it can be stopped
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // So many done ones as a glance takes in; the rest is a click away.
  const SHOWN_DONE = 4;
  // Steps before the current one, as this page has seen them go by.
  const SHOWN_STEPS = 2;
  const SAME_ANSWER_MS = 10_000;
  const WORKS = ["running", "queued", "later"], NEEDS = ["asking", "failed"];
  const GROUPS = [["you", "Needs you"], ["running", "Working"], ["queued", "Waiting"], ["done", "Done"]];
  const projects = App.chatProjects;
  const element = (tag, className) => Object.assign(document.createElement(tag), { className });

  let shown = null;                // { host, project, chat, list, lists, empty, more, all }
  let frame = 0, stepped = null, waiting = 0;

  // chat -> { since, now, before: [words] }, of the answer at work
  const trails = new Map();
  function trail(task, row) {
    let host = row.querySelector(":scope > .project-runs-steps");
    if (task.state !== "running") { trails.delete(task.id); host?.remove(); return; }
    const words = App.connectTasks.line(task);
    let known = trails.get(task.id);
    // Open on the page, the same answer began a moment earlier or later than its computer says.
    if (!known || Math.abs(known.since - task.since) > SAME_ANSWER_MS) trails.set(task.id, known = { since: task.since, now: words, before: [] });
    if (known.now !== words) {
      known.before = [known.now, ...known.before.filter(one => one !== known.now && one !== words)].slice(0, SHOWN_STEPS);
      known.now = words;
    }
    if (!known.before.length) { host?.remove(); return; }
    if (!host) {
      host = element("div", "project-runs-steps");
      // What it does now stands in the row; read out, the past would only repeat it.
      host.setAttribute("aria-hidden", "true");
      host.setAttribute("data-i18n-skip", "");
      row.append(host);
    }
    const said = known.before.join("\n");
    if (host.dataset.said === said) return;
    host.dataset.said = said;
    host.replaceChildren(...known.before.map(one => Object.assign(element("span", ""), { textContent: one })));
  }

  const others = project => {
    const main = projects.mainOf(project)?.id;
    return projects.chatsOf(project).filter(chat => chat.id !== main && !App.connect.isTemporary(chat.id));
  };

  function stateOf(chat) {
    const state = App.connectTasks.get(chat.id)?.state || projects.standing(chat.id).state;
    if (state) return projects.nowOf(chat.id, state);
    // Its computer has not said yet, or no longer says, what the entry still knows.
    const saved = chat.task?.state;
    if (saved === "running") return projects.nowOf(chat.id, App.taskRows.given(chat).state === "running" ? "running" : "") || "";
    return ["queued", "later"].includes(saved) ? projects.nowOf(chat.id, saved) : "";
  }

  function rowOf(chat) {
    const state = stateOf(chat), live = App.connectTasks.get(chat.id), own = projects.standing(chat.id);
    const base = { id: chat.id, title: chat.title || chat.query || live?.title || "", plan: live?.plan || App.connect.author(chat.id) };
    if (WORKS.includes(state) || NEEDS.includes(state)) return { ended: 0, since: own.since || 0, ...live, ...base, state };
    if (state === "away") return { ...base, state: "rest", away: true, ended: 0, gist: App.t("{computer} isn’t reachable", { computer: App.connect.deviceName(App.connect.chat(chat.id)?.device) }) };
    const gist = App.connectTasks.gist(chat.id) || own.gist || chat.gist || "";
    const broken = state !== "done" && ["stopped", "failed"].includes(chat.task?.state) ? App.taskRows.word(chat.task) : "";
    const ended = Math.max(own.at || 0, App.connectTasks.endedAt(chat.id), App.chatList.toTime(chat.timestamp) || 0);
    // "rest" has a quieter sign, for what was read, and says the day where it is not today's.
    return { ...base, state: state === "done" && ended >= new Date().setHours(0, 0, 0, 0) ? "done" : "rest", ended, gist: broken || gist };
  }

  function lists(project) {
    const rows = others(project).map(rowOf), sorted = App.taskRows.sorted(rows);
    return { you: sorted.you, running: sorted.running, queued: [...sorted.queued, ...rows.filter(row => row.away)],
      done: rows.filter(row => ["done", "rest"].includes(row.state) && !row.away).sort((one, other) => other.ended - one.ended) };
  }

  function draw(steps = null) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    stepped = new Set();
    if (!shown) return;
    if (steps) { shown.list.step([...steps].filter(id => WORKS.includes(App.connectTasks.get(id)?.state))); return; }
    const found = lists(shown.project), left = found.done.length - SHOWN_DONE;
    // One more takes no more room than the button that hides it.
    if (!shown.all && left > 1) found.done = found.done.slice(0, SHOWN_DONE);
    const some = shown.list.draw(found);
    shown.empty.hidden = some > 0;
    shown.more.hidden = shown.all || left <= 1;
    for (const row of shown.lists.querySelectorAll(".tasks-row")) {
      const button = row.firstElementChild;
      if (row.dataset.taskId === shown.chat) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
    }
    clearTimeout(waiting);
    waiting = App.taskRows.whenFree(found.you, schedule);
  }

  function schedule(change = {}) {
    if (!shown) return;
    if (change.steps) change.steps.forEach(id => stepped?.add(id));
    else stepped = null;
    if (!frame) frame = requestAnimationFrame(() => draw(stepped));
  }

  // Says that it is there: the stand-in before it does not.
  function follow(host, project, chat) {
    if (!project) {
      if (!shown) return true;
      clearTimeout(waiting);
      shown.host.replaceChildren();
      shown = null;
      return true;
    }
    if (shown?.host === host && shown.project === project) {
      if (shown.chat === chat) return true;
      shown.chat = chat;
      draw();
      return true;
    }
    const at = Object.assign(element("div", "project-runs"), { id: "projectRuns" });
    const empty = Object.assign(element("p", "project-runs-empty"), { textContent: App.t("The agents at work on this project show up here.") });
    const more = Object.assign(element("button", "project-runs-more"), { type: "button", textContent: App.t("Show earlier") });
    more.addEventListener("click", () => {
      const after = shown.lists.querySelectorAll('[data-group="done"] .tasks-open').length;
      shown.all = true;
      draw();
      shown.lists.querySelectorAll('[data-group="done"] .tasks-open')[after]?.focus({ preventScroll: true });
    });
    host.replaceChildren(at, more, empty);
    shown = { host, project, chat, lists: at, list: App.taskRows.list(at, GROUPS, { below: trail }), empty, more, all: false };
    draw();
    return true;
  }

  App.connectTasks.subscribe(schedule);
  window.addEventListener("consensio:projects", () => schedule());

  App.projectRuns = Object.freeze({ follow,
    busy: project => projects.chatsOf(project).some(chat => ["running", "queued", "later", "asking", "away"].includes(stateOf(chat)) && !App.connectTasks.rests(chat.id)) });
})();
