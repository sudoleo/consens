// App.connectHelpers: the helpers a chat on the user's computer brought in
// (docs/connect.md, "Helpers"). The computer names them in the step
// `delegate`. Their rows are drawn here: over the message field while the run
// goes on (helper-bar.js), then in the history (agent-activity.js). A row opens
// a small window (helper-window.js): what the helper was asked, what it does now, what it found, a
// field to write to it, and Stop. The helper is a chat of its own on that
// computer and is read the way every other chat there is. Written to after its
// end it goes on, as long as the answer it helps is not over (`wakes`), and
// what it found before stands above that. The cloud computer ("cloud") shows its
// screen while it works (connect-cloud.js), and this window from there.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const STATES = new Set(["queued", "running", "done", "failed"]);
  const MOST = 16;
  // So many rows stand there at first, or one more where that is all of them.
  const ROWS = 5;
  const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8.6l3.2 3.2L13 4.8"/></svg>';

  const words = (value, most) => (typeof value === "string" ? value.slice(0, most) : "");
  const works = helper => helper.state === "queued" || helper.state === "running";
  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  function say(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  // --- What the computer says -------------------------------------------------------
  // As little believed as everything else from there: named fields, short, text.
  function read(raw) {
    const found = [];
    for (const item of (Array.isArray(raw) ? raw : []).slice(0, MOST)) {
      if (!/^[0-9a-f]{32}$/.test(item?.id || "") || !STATES.has(item.state)) continue;
      const label = item.provider === "claude" ? App.answerModel({ model_id: "plan:claude:", label: words(item.label, 80), answered_model: item.answered_model }).label : item.label;
      found.push({ id: item.id, state: item.state, title: words(item.title === item.label ? label : item.title, 300), answered_model: words(item.answered_model, 80), plan: words(item.provider, 20), family: words(item.family, 40), label: item.family === "cloud" ? App.t("Cloud computer") : words(label, 80), on: item.family === "cloud" ? words(item.on, 80) : "",
        questionKey: typeof item.question_key === "string" && /^[a-f0-9]{32}$/.test(item.question_key) ? item.question_key : "",
        request: words(item.request, 128), since: Date.parse(item.since || "") || 0, ended: Date.parse(item.ended_at || "") || 0,
        readOnly: item.read_only === true, waiting: item.waiting === true && item.state === "running", step: item.step && typeof item.step === "object" ? item.step : null, gist: words(item.gist, 200), code: words(item.code, 40),
        resets_at: words(item.resets_at, 40), copy: item.copy === true, wakes: item.wakes === true && !works(item) });
    }
    return found;
  }

  // One that went on stands in several steps: here once, in its first place and as it is now.
  const once = helpers => [...new Map(helpers.map(helper => [helper.id, helper])).values()];

  function doing(helper, device) {
    if (helper.code === "cancelled") return App.t("Stopped");
    if (helper.away) return App.t("No connection right now");
    if (helper.waiting) return App.t("Waiting for you");
    return App.connectTasks?.line?.({ ...helper, device }) || "";
  }

  // "3:12", as long as it has worked or worked.
  function clock(helper, device) {
    if (helper.state === "queued" || !helper.since) return "";
    const until = works(helper) ? Date.now() - (App.connectTasks?.offset?.(device) || 0) : helper.ended;
    if (!until) return "";
    const seconds = Math.max(0, Math.floor((until - helper.since) / 1000));
    const two = value => String(value).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    return hours ? `${hours}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}` : `${Math.floor(seconds / 60)}:${two(seconds % 60)}`;
  }

  function mark(plan, own = "") {
    // The agent at work there is consens' own, whatever model it runs on.
    if (own === "cloud") return [element("span", "model-picker-consens-mark")];
    const family = App.connect?.PROVIDERS?.[plan]?.family || own;
    return family && App.createModelMark ? [App.createModelMark(family)] : [];
  }

  // Whatever shows a clock, ticking while it is on the page and works.
  const clocks = new Map();
  let ticker = 0;
  function tick() {
    for (const [node, { helper, device }] of clocks) {
      if (!node.isConnected || !works(helper)) clocks.delete(node);
      else if (!document.hidden) say(node, clock(helper, device));
    }
    if (!clocks.size) { clearInterval(ticker); ticker = 0; }
  }
  // `words`: a time that is over is said, not shown as a clock that stands still.
  function keepTime(node, helper, device, { words = false } = {}) {
    const over = words && !works(helper) && helper.since && helper.ended;
    say(node, over ? App.format.duration(Math.max(1000, helper.ended - helper.since), { ended: true }) : clock(helper, device));
    if (helper.state !== "running") { clocks.delete(node); return; }
    clocks.set(node, { helper, device });
    ticker ||= setInterval(tick, 1000);
  }

  function sign(node, state) {
    if (node.dataset.state === state) return;
    node.dataset.state = state;
    node.className = state === "running" ? "helper-sign spinner" : "helper-sign";
    node.innerHTML = state === "done" ? CHECK : "";
    const label = { done: "Done", failed: "Not finished" }[state];
    if (label) { node.setAttribute("role", "img"); node.setAttribute("aria-label", App.t(label)); node.removeAttribute("aria-hidden"); }
    else { node.removeAttribute("role"); node.removeAttribute("aria-label"); node.setAttribute("aria-hidden", "true"); }
  }

  // --- The rows ----------------------------------------------------------------------

  function create() {
    const list = element("div", "helper-rows");
    // Every step of every helper read out would drown the agent's own words.
    list.setAttribute("aria-live", "off");
    list._rows = new Map();
    return list;
  }

  function rowOf(list, id) {
    if (list._rows.has(id)) return list._rows.get(id);
    const logo = element("span", "helper-mark");
    logo.setAttribute("aria-hidden", "true");
    const name = element("span", "helper-name"), line = element("span", "helper-words"), time = element("span", "helper-time");
    for (const node of [name, line, time]) node.setAttribute("data-i18n-skip", "");
    const made = { logo, name, line, time, sign: element("span", "helper-sign"), plan: null, helper: null, device: "" };
    made.row = element("button", "helper-row", [logo, element("span", "helper-copy", [name, line]), time, made.sign]);
    made.row.type = "button";
    made.row.dataset.dialogKey = `helper:${id}`;
    made.row.addEventListener("click", () => open(made.helper, made.device, made.row));
    list._rows.set(id, made);
    return made;
  }

  function update(list, helpers, device) {
    const wanted = new Set();
    helpers.forEach((helper, index) => {
      wanted.add(helper.id);
      const made = rowOf(list, helper.id);
      made.helper = helper;
      made.device = device;
      if (made.row.dataset.state !== helper.state) made.row.dataset.state = helper.state;
      if (made.plan !== helper.plan) { made.plan = helper.plan; made.logo.replaceChildren(...mark(helper.plan, helper.family)); }
      say(made.name, helper.title || helper.label);
      const now = [helper.readOnly && App.t("Read-only"), doing(helper, device)].filter(Boolean).join(" · ");
      say(made.line, helper.family === "cloud" && works(helper) && helper.title && now ? `${helper.label} · ${now}` : now);
      // Nobody knows how it stands with one whose computer is away.
      const state = helper.away ? "queued" : helper.state;
      // A ticking clock would change the name of the focused button every second.
      if (state !== "running") made.time.removeAttribute("aria-hidden");
      else if (!made.time.hasAttribute("aria-hidden")) made.time.setAttribute("aria-hidden", "true");
      keepTime(made.time, { ...helper, state }, device);
      sign(made.sign, helper.waiting && !helper.away ? "asking" : state);
      if (list.children[index] !== made.row) list.insertBefore(made.row, list.children[index] || null);
      made.row.hidden = !list._all && helpers.length > ROWS + 1 && index >= ROWS;
      if (pending?.helper.id === helper.id && pending.device === device &&
          (pending.helper.request === helper.request || helper.since >= pending.helper.since)) pending.helper = helper;
      App.helperWindow?.told(helper, device);
      if (helper.family === "cloud") App.connectCloud?.told(helper);
    });
    for (const [id, made] of list._rows) if (!wanted.has(id)) { made.row.remove(); list._rows.delete(id); }
    const behind = helpers.filter(helper => list._rows.get(helper.id).row.hidden);
    if (!behind.length) { list._more?.remove(); return; }
    if (!list._more) {
      list._more = element("button", "helper-more");
      list._more.type = "button";
      list._more.dataset.i18nSkip = "";
      list._more.addEventListener("click", () => {
        list._all = true;
        const next = [...list.children].find(row => row.hidden);
        for (const row of list.children) row.hidden = false;
        list._more.remove();
        next?.focus({ preventScroll: true });
      });
    }
    say(list._more, [App.t("{count} more helpers", { count: behind.length }), ...(behind.some(helper => helper.waiting) ? [App.t("Waiting for you")] : [])].join(" · "));
    if (list.lastChild !== list._more) list.append(list._more);
  }

  // A row can change while its window is on the way. Only the last click
  // still belongs to the page, with the latest words for that helper.
  let pending = null;
  const cancel = () => { pending = null; };
  window.addEventListener("consensio:auth-state", cancel);
  window.addEventListener("consensio:run-registry-change", event => {
    if (pending && ["opening", "visible", "saved-view", "visible-cleared", "cleared"].includes(event.detail?.type)) cancel();
  });
  document.addEventListener("input", cancel, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape") cancel(); }, true);

  async function open(helper, device, opener, options = {}) {
    if (!App.connect?.chatId?.(device, helper?.id)) return;
    cancel();
    if (!options.inWords && helper.family === "cloud" && works(helper) && document.body.classList.contains("viewer-has-workspace")) {
      App.connectCloud.open(helper, device);
      return;
    }
    if (App.later?.ready?.("helper-window") === false) {
      const user = window.auth?.currentUser, chat = App.connectPanel?.chat?.();
      const { questionKey, request: attempt } = helper;
      const request = pending = { helper, device };
      const loaded = await App.later.load("helper-window");
      if (request !== pending) return;
      cancel();
      if (!loaded || user !== window.auth?.currentUser || chat !== App.connectPanel?.chat?.() || opener?.isConnected === false) return;
      // A notification names one question. A row click follows the helper across attempts.
      if (options.questionTarget) {
        const matches = one => one?.waiting && one.questionKey === questionKey && one.request === attempt;
        if (!matches(request.helper) || !matches(options.questionTarget())) return;
      }
      helper = request.helper;
    }
    App.helperWindow.open(helper, device, opener, options);
  }

  App.connectHelpers = Object.freeze({ read, once, create, update, open, line: doing, keepTime, sign, mark });
})();
