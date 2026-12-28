// App.connectProjects: the programs that go on after an answer on the user's
// computer, such as the development server of a website (docs/connect.md,
// "Laufende Projekte"). It knows how each one stands and draws the line under
// the answer that started it; the panel beside the chat (connect-panel.js)
// lists them, and project-view.js shows one.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const STATES = new Set(["starting", "up", "ended"]);
  const ID = /^[0-9a-f]{16}$/;
  const text = (value, most) => (typeof value === "string" ? value.slice(0, most) : "");
  const t = (words, vars) => App.t?.(words, vars) ?? words;

  // chat -> its projects as its computer said last
  const known = new Map();
  const listeners = new Set();

  function read(raw) {
    if (!ID.test(raw?.id) || !STATES.has(raw.state)) return null;
    return { id: raw.id, state: raw.state, since: Number.isFinite(raw.since) ? raw.since : 0, title: text(raw.title, 60) || t("Project"), code: text(raw.code, 40), port: Number.isInteger(raw.port) ? raw.port : 0,
      command: text(raw.command, 8000), output: text(raw.output, 4000), limited: raw.limited === true, outside: raw.outside === true };
  }
  const list = raw => (Array.isArray(raw) ? raw : []).map(read).filter(Boolean);

  function take(chat, projects) {
    const before = JSON.stringify(known.get(chat) || []);
    // The stream says how they stand, without the command and the last words.
    const old = new Map((known.get(chat) || []).map(one => [one.id, one]));
    const next = projects.map(one => (one.command || old.get(one.id)?.state !== one.state ? one : { ...old.get(one.id), ...one, command: old.get(one.id).command, output: old.get(one.id).output, limited: old.get(one.id).limited, outside: old.get(one.id).outside }));
    const different = JSON.stringify(next) !== before;
    if (different || !known.has(chat)) known.set(chat, next);
    if (different) changed(chat);
  }
  function changed(chat) {
    for (const node of document.querySelectorAll(".project-lines")) if (node._chat === chat) fill(node);
    for (const listener of [...listeners]) listener(chat);
  }

  // From the stream of a computer (connect-tasks.js). `all`: every chat there that has some.
  function heard(device, projects, all) {
    const said = new Map(Object.entries(projects).map(([id, raw]) => [App.connect.chatId(device, id), list(raw)]).filter(([id]) => id));
    if (all) for (const chat of known.keys()) if (App.connect.chat(chat)?.device === device && !said.has(chat) && !App.connect.isTemporary?.(chat)) said.set(chat, []);
    for (const [chat, projects] of said) take(chat, projects);
  }

  const deviceOf = chat => App.connect.devices().find(device => device.id === App.connect.chat(chat)?.device) || null;
  // Whether projects of this chat can be looked at from here.
  const able = chat => deviceOf(chat)?.projects === true;
  const of = chat => known.get(chat) || [];
  const find = (chat, id) => of(chat).find(one => one.id === id) || null;

  function ask(chat, method, rest, body, sign = false) {
    const own = App.connect.chat(chat);
    return App.connect.ask(own.device, method, `/agent/chats/${own.chat}/projects${rest}`, body, { sign });
  }
  // With the command and the last words. A temporary chat is in no stream, so it asks this way alone.
  async function look(chat, current = () => true) {
    const before = known.get(chat);
    const { projects } = await ask(chat, "GET", "");
    // A stop or a newer report may have arrived while this list was on its way.
    if (current() && known.get(chat) === before) take(chat, list(projects));
    return of(chat);
  }
  async function stop(chat, id) {
    const { projects } = await ask(chat, "POST", `/${id}/stop`, {});
    take(chat, list(projects));
  }
  async function again(chat, id) {
    const { projects } = await ask(chat, "POST", `/${id}/again`, {}, true);
    take(chat, list(projects));
  }

  // --- Under the answer ------------------------------------------------------------

  const started = turn => {
    const found = new Map();
    for (const step of turn?.agent_activity || []) {
      if (step?.name === "start_project" && step.status !== "failed" && ID.test(step.project?.id)) found.set(step.project.id, text(step.project.title, 60) || t("Project"));
    }
    return found;
  };

  const ENDS = { stopped: "Stopped", ended: "Stopped", unseen: "Stopped, as nobody looked at it", restart: "Stopped with the consens app", access: "Stopped, its access was taken away",
    memory: "Stopped, it needed too much memory", scarce: "Stopped to free up memory", exposed: "Stopped", port_taken: "Its port is taken", crashed: "Crashed", finished: "Ended", failed: "Did not start" };
  function words(chat, project) {
    if (!project) return t("Ended");
    if (project.state === "starting") return t("Starting…");
    if (project.state === "ended") return t(ENDS[project.code] || "Ended");
    const device = deviceOf(chat);
    return t(device?.online ? "Running on {computer}" : "{computer} isn’t reachable.", { computer: App.connect.deviceName(App.connect.chat(chat).device) });
  }

  const element = (tag, className) => Object.assign(document.createElement(tag), { className });
  function line(id, name) {
    const node = element("div", "agent-page-card agent-app-card project-line");
    node.dataset.project = id;
    node.dataset.i18nSkip = "";
    const info = element("div", "agent-page-info"), body = element("div", "agent-page-text"), open = element("button", "agent-page-open");
    const title = element("span", "agent-page-title");
    title.translate = false;
    title.textContent = name;
    body.append(title, element("span", "agent-page-meta"));
    open.type = "button";
    open.textContent = t("View");
    open.setAttribute("aria-label", t("View {name}", { name }));
    open.addEventListener("click", () => App.projectView.open(node.parentNode._chat, id, open));
    info.append(body, open);
    node.append(info);
    return node;
  }
  function fill(host) {
    const chat = host._chat;
    for (const node of host.children) {
      const project = find(chat, node.dataset.project);
      const meta = node.querySelector(".agent-page-meta"), said = words(chat, project);
      if (meta.textContent !== said) meta.textContent = said;
      node.querySelector(".agent-page-open").hidden = !project || !able(chat);
    }
  }
  // `body`: the answer's text, `turn` null while it is written and for every other chat.
  function under(body, turn) {
    if (!body) return;
    const chat = turn?.plan_chat && turn.status !== "pending" && App.connect.chat(turn.plan_chat) ? turn.plan_chat : "";
    const own = chat ? started(turn) : new Map();
    if (!own.size) { body._projects?.remove(); delete body._projects; return; }
    const names = JSON.stringify([...own]);
    let host = body._projects;
    if (host?._names !== names || host._chat !== chat) {
      host?.remove();
      host = body._projects = element("div", "project-lines");
      Object.assign(host, { _names: names, _chat: chat });
      host.append(...[...own].map(([id, name]) => line(id, name)));
    }
    // Right after what the answer itself shows (agent-workspace.js answerTail).
    const above = [body._documents, body._pages, body._pictures].find(node => node?.parentNode === body.parentNode) || body;
    if (above.nextElementSibling !== host) above.after(host);
    fill(host);
    if (App.connect.isTemporary?.(chat) && able(chat) && !known.has(chat)) { known.set(chat, []); look(chat).catch(() => known.delete(chat)); }
  }

  App.connect?.subscribe?.(change => {
    if (change?.account) known.clear();
    setTimeout(() => { if (window.document) for (const node of document.querySelectorAll(".project-lines")) fill(node); });
  });

  App.connectProjects = Object.freeze({ heard, under, of, find, able, look, stop, again, ask, words,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } });
})();
