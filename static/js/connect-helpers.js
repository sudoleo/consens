// App.connectHelpers: the helpers a chat on the user's computer brought in
// (docs/connect.md, "Helpers"). The computer names them in the step
// `delegate`. Their rows are drawn here: over the message field while the run
// goes on (helper-bar.js), then in the history (agent-activity.js). A row opens
// a small window: what the helper was asked, what it does now, what it found, a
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
  // As long as the computer takes it (connect/api.mjs).
  const NOTE_CHARS = 4000;
  // A second tap on Send meets the Stop that took its place: never meant so.
  const TAP_MS = 600;
  const SEND = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 19V5.5M6 11.5l6-6 6 6"/></svg>'
    + '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>';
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
      found.push({ id: item.id, state: item.state, title: words(item.title, 300), plan: words(item.provider, 20), family: words(item.family, 40), label: item.family === "cloud" ? App.t("Cloud computer") : words(item.label, 80), on: item.family === "cloud" ? words(item.on, 80) : "",
        request: words(item.request, 128), since: Date.parse(item.since || "") || 0, ended: Date.parse(item.ended_at || "") || 0,
        waiting: item.waiting === true && item.state === "running", step: item.step && typeof item.step === "object" ? item.step : null, gist: words(item.gist, 200), code: words(item.code, 40),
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

  // A model of consens names its family itself: there is no plan to tell it.
  const atConsens = helper => helper.plan === "consens";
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
      const now = doing(helper, device);
      say(made.line, helper.family === "cloud" && works(helper) && helper.title && now ? `${helper.label} · ${now}` : now);
      // Nobody knows how it stands with one whose computer is away.
      const state = helper.away ? "queued" : helper.state;
      keepTime(made.time, { ...helper, state }, device);
      sign(made.sign, helper.waiting && !helper.away ? "asking" : state);
      if (list.children[index] !== made.row) list.insertBefore(made.row, list.children[index] || null);
      made.row.hidden = !list._all && helpers.length > ROWS + 1 && index >= ROWS;
      if (view?.helper.id === helper.id && view.device === device) view.told(helper);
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

  // --- The window --------------------------------------------------------------------

  let dialog = null;
  let parts = null;
  // Its content, in the window or in the panel beside the chat (connect-panel.js).
  let frame = null;
  // The helper on show: its reader (connect-reader.js), with `mail` and `stopping`
  let view = null;

  function build() {
    if (dialog?.isConnected) { if (frame.parentNode !== dialog) dialog.append(frame); return; }
    dialog = document.createElement("dialog");
    dialog.id = "helperDialog";
    dialog.className = "modal";
    dialog.setAttribute("aria-labelledby", "helperDialogTitle");
    dialog.innerHTML = `
      <div class="modal-content helper-window">
        <button type="button" class="close close-button" aria-label="Close dialog">${App.closeIcon?.() || ""}</button>
        <header class="helper-head">
          <h2 id="helperDialogTitle" data-i18n-skip></h2>
          <p class="helper-by"><span class="helper-mark" aria-hidden="true"></span><span class="helper-label" data-i18n-skip></span><span class="helper-pick" hidden><select data-i18n-skip></select><span class="helper-on" data-i18n-skip></span><span class="chevron" aria-hidden="true"></span></span></p>
        </header>
        <div class="helper-body" tabindex="0" role="region" aria-labelledby="helperDialogTitle">
          <details class="helper-task" hidden><summary>What it was asked<span class="chevron" aria-hidden="true"></span></summary><p data-i18n-skip></p></details>
          <div class="helper-earlier"></div>
          <div class="helper-activity"></div>
          <div class="helper-answer consensus-answer-body markdown-content"></div>
          <div class="helper-changes"></div>
          <div class="helper-waiting" hidden></div>
          <p class="helper-note" role="status" hidden></p>
          <p class="helper-note helper-unread" role="status" hidden></p>
        </div>
        <footer class="helper-foot" hidden>
          <div class="agent-hold" hidden></div>
          <form class="helper-write"><input type="text" maxlength="${NOTE_CHARS}" enterkeyhint="send" autocomplete="off" placeholder="Write to the helper" aria-label="Write to the helper">
            <button type="button" class="helper-send">${SEND}</button></form>
        </footer>
      </div>`;
    document.body.append(dialog);
    frame = dialog.querySelector(".helper-window");
    const find = name => dialog.querySelector(name);
    parts = { title: find("h2"), logo: find(".helper-mark"), label: find(".helper-label"), pick: find(".helper-pick"), models: find(".helper-pick select"), on: find(".helper-on"), body: find(".helper-body"),
      task: find(".helper-task"), asked: find(".helper-task > p"), earlier: find(".helper-earlier"), activity: find(".helper-activity"), answer: find(".helper-answer"), changes: find(".helper-changes"), waiting: find(".helper-waiting"),
      note: find(".helper-note"), unread: find(".helper-unread"), foot: find(".helper-foot"), hold: find(".agent-hold"), write: find(".helper-write"), field: find(".helper-write input"), send: find(".helper-send") };
    // The page gives the keys to the text so that they scroll it, and a browser
    // may draw its ring around the whole of it then, on a phone as well. The
    // ring is for whoever came with Tab, or presses a key there.
    let tabbed = false;
    window.addEventListener("keydown", event => {
      if (event.key === "Tab") { tabbed = true; setTimeout(() => { tabbed = false; }); }
      if (event.target === parts.body) parts.body.removeAttribute("data-handed");
    }, true);
    parts.body.addEventListener("focus", () => parts.body.toggleAttribute("data-handed", !tabbed));
    App.modalDialog.bind(dialog, { onClose: leave });
    find(".close-button").addEventListener("click", () => App.modalDialog.close(dialog));
    parts.field.addEventListener("input", button);
    parts.models.addEventListener("change", () => { App.userSettings.set("cloud_model", parts.models.value || null);
      nextModel();
      // The name on show stays the one that worked, so the choice is said here.
      App.toast?.({ message: App.t("From the next order on: {model}", { model: parts.models.selectedOptions[0].label }) });
    });
    // One button, as at the chat's own field: words go out, without any it is Stop.
    parts.send.addEventListener("click", () => { if (parts.field.value.trim()) write(); else if (!view?.turn && Date.now() - sentAt > TAP_MS) stop(); });
    parts.write.addEventListener("submit", event => { event.preventDefault(); write(); });
  }

  function leave() {
    if (!view) return;
    view.mail.draft = parts.field.value;
    view.close();
    view = null;
    App.agentActivity?.dispose?.(parts.activity);
    App.connectRounds?.clear(parts.earlier);
    parts.activity.replaceChildren();
    delete parts.activity._agentActivity;
    parts.waiting.replaceChildren();
    parts.answer.replaceChildren();
    parts.answer._text = "";
    App.connectHold?.draw(parts.hold, null);
    App.projectChanges?.clear(parts.changes);
    for (const node of [parts.title, parts.label, parts.asked, parts.note, parts.unread]) node.textContent = "";
    parts.field.value = "";
  }

  // Another account, or none: nothing of this one's helper stays on the page.
  window.addEventListener("consensio:auth-state", event => {
    const uid = event.detail?.uid || null;
    for (const key of mails.keys()) if (!key.startsWith(`${uid} `)) mails.delete(key);
    if (!view || view.uid === uid) return;
    leave();
    App.modalDialog.close(dialog);
    App.connectPanel?.back({ still: true });
  });

  const path = (own, rest) => `/agent/chats/${encodeURIComponent(own.chat)}/${rest}`;

  // `inWords`: this window also for the cloud computer at work. `columns`: it is
  // one of several answers side by side, which a panel beside them would squeeze.
  function open(helper, device, opener, { inWords = false, columns = false } = {}) {
    if (!App.connect?.chatId?.(device, helper?.id)) return;
    if (!inWords && helper.family === "cloud" && works(helper) && document.body.classList.contains("viewer-has-workspace")) {
      App.connectCloud.open(helper, device);
      return;
    }
    leave();
    build();
    const own = App.connectReader.open({ helper, device,
      changed() { if (view === own) { asked(own.asked); draw(); } },
      took: event => taken(own, event),
      over() {
        // The window may have been closed, or its answer over at once: what it went on with it has read.
        const rounds = [...own.earlier, own.turn];
        const heard = item => item.after && rounds.slice(item.after).some(round => round?.asked_by === "user" && round.question === item.text);
        for (const item of own.mail.sent) if (!heard(item)) own.mail.unread.set(item.noteId, item.text);
        own.mail.sent = [];
      },
      again() {
        own.stopping = own.listed = false;
        if (view !== own) return;
        App.agentActivity?.dispose?.(parts.activity);
        parts.activity.replaceChildren();
        delete parts.activity._agentActivity;
      } });
    view = Object.assign(own, { mail: mailOf(own.uid, own.chat), stopping: false });
    parts.earlier._own = own;
    parts.field.value = view.mail.draft;
    parts.task.open = false;
    parts.task.hidden = true;
    parts.body.scrollTop = 0;
    draw();
    const host = App.connectPanel?.take(own.chat, helper.title || helper.label, { from: opener, opens: !columns, leave: () => { if (view === own) leave(); } });
    if (host) {
      host.replaceChildren(frame);
      if (App.connectPanel.isAlone()) parts.body.focus({ preventScroll: true });
    }
    else App.modalDialog.open(dialog, { opener, focus: parts.body });
    own.load();
  }

  function asked(question) {
    parts.task.hidden = !question;
    say(parts.asked, question);
  }

  // The model's name is the way to another one, from the next order on. The one
  // at work, or over, keeps the model it began with: that stands there, and
  // the menu says the rest. False where there is nothing to pick from.
  function nextModel() {
    const { helper } = view, models = helper.family === "cloud" ? App.agentChat?.consensModels?.() || [] : [];
    const usual = models.find(model => model.id === App.agentChat.defaultModelId());
    parts.pick.hidden = !usual;
    if (!usual) return false;
    const groups = [["For the next orders", [["", App.t("{model} (default)", { model: usual.label })]]],
      ["Can use up your daily allowance faster", models.filter(model => model !== usual).map(model => [model.id, model.label])]];
    const drawn = JSON.stringify(groups);
    if (parts.models._drawn !== drawn) {
      parts.models._drawn = drawn;
      parts.models.setAttribute("aria-label", App.t("Model for the next orders"));
      parts.models.replaceChildren(...groups.filter(([, list]) => list.length).map(([label, list]) => {
        const group = Object.assign(document.createElement("optgroup"), { label: App.t(label) });
        group.append(...list.map(([id, name]) => new Option(name, id)));
        return group;
      }));
    }
    const chosen = App.userSettings.get("cloud_model") || "";
    // One the account can no longer use: the default runs then (connect_cloud.py).
    parts.models.value = models.some(model => model.id === chosen && model !== usual) ? chosen : "";
    // A program from before does not say which one worked.
    say(parts.on, helper.on || "consens");
    return true;
  }
  App.userSettings?.onChange?.("cloud_model", () => { if (view) nextModel(); });

  function draw() {
    const { helper, device, turn, events, text } = view;
    const running = !turn && works(helper);
    // It is over, and a message lets it go on.
    const rests = Boolean(turn) && helper.wakes;
    if (view.earlier.length) {
      // The message it goes on with is read by that.
      if (view.now?.asked_by === "user") view.mail.sent = view.mail.sent.filter(item => item.text !== view.now.question);
      App.connectRounds.draw(parts.earlier, view);
    }
    say(parts.title, helper.title || helper.label);
    const maker = `${helper.plan} ${helper.family}`;
    if (parts.logo.dataset.plan !== maker) { parts.logo.dataset.plan = maker; parts.logo.replaceChildren(...mark(helper.plan, helper.family)); }
    // The same model can be one of the plan as well.
    say(parts.label, nextModel() ? `${helper.label} ·` : atConsens(helper) ? `${helper.label} · ${helper.on || "consens"}` : helper.label);
    if (turn) App.agentActivity.renderTurn(parts.activity, turn, { steering: rests ? steering(view) : { keys: view.mail.keys, under: parts.waiting } });
    else if (running) {
      App.agentActivity.render(parts.activity, { events, running: true, responding: Boolean(text), answerText: text,
        settings: { device_id: device }, status: "running", steering: steering(view),
        elapsedMs: helper.since ? Math.max(0, Date.now() - (App.connectTasks?.offset?.(device) || 0) - helper.since) : 0 });
    }
    const answer = turn ? String(turn.assistant_response || turn.consensus || "") : text;
    if (answer !== parts.answer._text) {
      parts.answer._text = answer;
      if (answer) window.morphMarkdown(parts.answer, answer);
      else parts.answer.replaceChildren();
    }
    const failure = turn?.agent_failure;
    const card = failure && App.connect.card({ ...failure, cloud: helper.family === "cloud" }, { retry: false, device, answered: Boolean(answer) });
    const cancelled = turn?.error_code === "cancelled" || helper.code === "cancelled";
    const failed = view.failed && !turn;
    say(parts.note, failed ? App.t("This helper can’t be opened right now. Is your computer on?")
      : card ? [App.t(card.title), App.t(card.body)].join(". ").replace("..", ".") : turn && !answer && !cancelled ? App.t("This helper left no answer.")
        : "");
    parts.note.hidden = !parts.note.textContent;
    const unread = [...view.mail.unread.values()].join("\n");
    say(parts.unread, unread && App.t("The helper was done before it could read this: “{text}”", { text: unread }));
    parts.unread.hidden = !unread;
    const held = parts.foot.contains(document.activeElement);
    parts.foot.hidden = !(running || rests) || !helper.request;
    // Stop goes with the helper's work; the keys have to go on working without it.
    if (held && parts.foot.hidden) parts.body.focus({ preventScroll: true });
    if (!running && helper.copy && !view.listed) {
      const own = view;
      own.listed = true;
      App.projectChanges?.follow(parts.changes, { chat: own.chat }).catch(() => { own.listed = false; });
    }
    // Nothing reaches a model at consens while it works: only Stop is left.
    parts.field.hidden = atConsens(helper);
    App.connectHold?.draw(parts.hold, running ? view : null, { provider: App.connect.PROVIDERS?.[helper.plan]?.name || helper.label, focus: parts.body });
    const hint = App.connectHold?.open(view) ? "Or answer in your own words" : "Write to the helper";
    if (parts.field.dataset.hint !== hint) { parts.field.dataset.hint = hint; parts.field.placeholder = App.t(hint); parts.field.setAttribute("aria-label", App.t(hint)); }
    button();
  }

  function button() {
    const words = Boolean(parts.field.value.trim()), over = Boolean(view?.turn);
    const label = words || over ? "Send message" : "Stop helper";
    parts.send.classList.toggle("is-stop", !words && !over);
    parts.send.disabled = !words && Boolean(over || view?.stopping);
    if (parts.send.dataset.label === label) return;
    parts.send.dataset.label = label;
    parts.send.setAttribute("aria-label", label);
    parts.send.title = label;
  }

  // --- Writing to it -----------------------------------------------------------------
  // The way a message goes into any run (agent-chat.js steer): it stands in
  // the helper's work at once, paler until the helper read it.

  // What was written to a helper outlives the window: open again it still has the
  // words nobody sent yet and says what waits, what did not go out and what the helper never read.
  const mails = new Map();
  function mailOf(uid, chat) {
    const key = `${uid} ${chat}`;
    if (!mails.has(key)) mails.set(key, { sent: [], keys: {}, unread: new Map(), draft: "" });
    return mails.get(key);
  }
  const redraw = own => { if (view?.mail === own.mail) draw(); };

  function steering(own) {
    const { sent, keys } = own.mail;
    const has = state => sent.some(item => item.state === state);
    const waits = sent.find(item => item.state === "waiting");
    const failed = sent.filter(item => item.state === "failed");
    return { keys, under: parts.waiting, items: sent.map(item => ({ key: item.key, text: item.text, row: false, sent: item.sent,
      change: !own.turn && ["waiting", "failed"].includes(item.state) && App.connect.knows(own.chat) ? edit => withdraw(own, item, edit) : null })),
      // One that is over goes on with it: there is no step to wait for.
      label: has("sending") || (own.turn && !failed.length) ? "Sending…" : failed.length ? failed.at(-1).why || "Not sent. Is your computer on?" : has("now") ? "Sending now…"
        : waits && Date.now() - waits.waits >= App.agentActivity.WAITS_MS ? App.agentActivity.waitsFor(own.events, own.text) : "Read before the next step",
      hurry: has("sending") ? null : failed.length ? { title: "Send this message again", keys: "", run: () => failed.forEach(item => deliver(own, item)) }
        : waits && !has("now") && !own.turn ? { title: "Stop the current step and give the helper this message now", keys: "", run: () => hurry(own, waits) } : null };
  }

  function taken(own, event) {
    const id = event.from_user ? /(?:^|\/)note-([^/]+)$/.exec(event.id || "")?.[1] : null;
    if (!id) return;
    own.mail.unread.delete(id);
    const item = own.mail.sent.find(one => one.noteId === id);
    if (!item) return;
    own.mail.keys[event.id] = item.key;
    own.mail.sent = own.mail.sent.filter(one => one !== item);
  }

  const post = async (own, rest, body = {}, method = "POST") => App.connect.fetch(path(own, `requests/${encodeURIComponent(own.helper.request)}/${rest}`),
    { method, headers: await own.headers(), ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });

  let serial = 0, sentAt = 0;
  const message = text => ({ key: `own-${++serial}`, text, sent: Date.now(), state: "sending", noteId: crypto.randomUUID().replaceAll("-", "").slice(-12) });
  function write() {
    const own = view, text = parts.field.value.trim();
    if (!own || !text || (own.turn && !own.helper.wakes) || !own.helper.request) return;
    // The question on the page, which the words were written under.
    if (App.connectHold?.open(own)) {
      // Nobody can have read it yet, so the words were not meant for it.
      if (!App.holdGuard.settling(parts.hold)) reply(own, text, parts.hold._hold);
      return;
    }
    // `after`: how many answers there were when it was written to one that was over.
    const item = { ...message(text), ...(own.turn ? { after: own.earlier.length + 1 } : {}) };
    own.mail.sent.push(item);
    parts.field.value = "";
    sentAt = Date.now();
    deliver(own, item);
    parts.body.scrollTop = parts.body.scrollHeight;
  }

  // While it asks something, words are the answer to that, as at the chat's own field.
  async function reply(own, text, hold) {
    if (own.deciding) return;
    parts.field.value = "";
    sentAt = Date.now();
    button();
    if (await App.connectHold.decide(own, "steer", { text }, hold)) return;
    if (view === own && !own.turn && !parts.field.value) {
      parts.field.value = text;
      button();
      return;
    }
    // The field has other words by now, or another helper: it stands with the messages that did not go out.
    const item = { ...message(text), state: "failed", hold, why: own.trouble };
    if (own.turn) own.mail.unread.set(item.noteId, text);
    else own.mail.sent.push(item);
    redraw(own);
  }

  // Under the id it got here: the helper may have it although the answer never
  // came, and sent again it still counts once.
  async function deliver(own, item) {
    item.state = "sending";
    item.why = "";
    redraw(own);
    // The question it answers still stands.
    const open = item.hold && App.connectHold?.open(own);
    if (open && App.holdGuard.same(App.holdGuard.seen(open), item.hold)) {
      const took = await App.connectHold.decide(own, "steer", { text: item.text }, item.hold);
      if (took) own.mail.sent = own.mail.sent.filter(one => one !== item);
      else Object.assign(item, { state: "failed", why: own.trouble });
      redraw(own);
      return;
    }
    let status = 0, code = "";
    try {
      const response = await post(own, "notes", { text: item.text, note_id: item.noteId });
      status = response.status;
      if (!response.ok) code = (await response.json().catch(() => null))?.code || "";
    } catch (_) { /* it says so and can be sent again */ }
    if (!own.mail.sent.includes(item)) return;
    item.why = App.connectAccess?.unproven(own.device, code) || "";
    if (status === 409) {
      own.mail.sent = own.mail.sent.filter(one => one !== item);
      own.mail.unread.set(item.noteId, item.text);
    } else item.state = status === 200 ? "waiting" : "failed";
    if (item.state === "waiting") {
      item.waits = Date.now();
      setTimeout(() => { if (item.state === "waiting") redraw(own); }, App.agentActivity.WAITS_MS + 20);
    }
    redraw(own);
  }

  async function hurry(own, item) {
    item.state = "now";
    redraw(own);
    let now = false;
    try {
      const response = await post(own, `notes/${encodeURIComponent(item.noteId)}/now`);
      now = response.ok && (await response.json()).status === "now";
    } catch (_) { /* it is read at the next step then */ }
    if (!now && item.state === "now") item.state = "waiting";
    redraw(own);
  }

  // Gone, or back into the field: what the helper has not read, as in any run
  // (agent-chat.js withdraw). Its computer says whether it was still to be had.
  async function withdraw(own, item, edit) {
    const before = item.state;
    item.state = "leaving";
    redraw(own);
    // An answer to a question never became a message there.
    let answer = item.hold ? "withdrawn" : "";
    if (!answer) try {
      const response = await post(own, `notes/${encodeURIComponent(item.noteId)}`, undefined, "DELETE");
      answer = response.ok ? "withdrawn" : (await response.json().catch(() => null))?.code || "";
    } catch (_) { /* it stays, and says so */ }
    if (item.state === "leaving") item.state = before;
    if (answer === "withdrawn") {
      own.mail.sent = own.mail.sent.filter(one => one !== item);
      own.mail.unread.delete(item.noteId);
      if (edit && view === own && !own.turn) {
        parts.field.value = [item.text, parts.field.value.trim()].filter(Boolean).join(" ");
        parts.field.focus({ preventScroll: true });
        button();
      } else if (edit) own.mail.draft = [item.text, own.mail.draft].filter(Boolean).join(" ");
    } else App.toast?.({ message: answer === "note_read" ? "The agent already has this message." : "The message couldn’t be taken back. Try again.",
      ...(answer === "note_read" ? {} : { tone: "error" }) });
    redraw(own);
  }

  async function stop() {
    const own = view;
    if (!own || own.stopping) return;
    own.stopping = true;
    // A button that no longer takes a press loses the focus, and the keys with it.
    if (document.activeElement === parts.send) parts.body.focus({ preventScroll: true });
    button();
    try {
      const response = await post(own, "stop");
      if (!response.ok) throw new Error("stop");
    } catch (_) {
      own.stopping = false;
      if (view !== own) return;
      button();
      App.showPopup?.("Your computer couldn’t do that. Try again.");
    }
  }

  App.connectHelpers = Object.freeze({ read, once, create, update, open, line: doing, keepTime, sign, mark });
})();
