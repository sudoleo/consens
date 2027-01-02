// App.connectTasks: what the user's computers are working on, and what ended
// there without being looked at (docs/connect.md, "Many tasks at once"). One
// small stream per computer says it for every chat at once, whichever page
// began it; the runs of this page stand in it from the click on, before the
// computer has answered. The sidebar (chat-list.js) and the page Tasks
// (tasks-page.js) draw from here.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const STATES = new Set(["queued", "running", "done", "failed"]);
  const EXECUTING = new Set(["starting", "running"]);
  const RETRY_MS = 1000;
  const RETRY_MOST_MS = 60000;
  // The server says something every 15 s; a line quiet for longer than this
  // died while the page slept.
  const QUIET_MS = 25000;
  // A program without this stream gets it with its next version.
  const OLD_PROGRAM_MS = 10 * 60000;
  const TICK_MS = 15000;
  // A tab nobody looks at gives its line back; the next look opens it again.
  const HIDDEN_MS = 60000;

  // computer -> {tasks: Map(id -> task), controller, delay, timer, heard, offset}
  const lines = new Map();
  const listeners = new Set();
  // chat -> {words, at} in the computer's time. Its offset to this page
  // can change on reconnect even for the same answer.
  const gists = new Map();
  // When it last ended. The entry of a chat keeps the time at which this page followed it from.
  const ends = new Map();
  const telling = new Set();
  let runsSeen = "";
  let grouped = "";
  let ticker = 0;
  let asleep = 0;
  // The page has been hidden for HIDDEN_MS: its lines are let go.
  let resting = false;
  let away = false;
  let view = null;
  // The chat on screen as last seen, and how every task stood then.
  let facing = "";
  let stood = new Map();

  const text = (value, most = 200) => (typeof value === "string" ? value.slice(0, most) : "");
  const record = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const connected = () => Boolean(App.connect) && App.connect.status() === "ready" && App.connect.devices().length > 0;

  // --- What a computer says -----------------------------------------------------
  // Believed as little as anything else from there (connect.js): named fields,
  // short, and drawn as text.

  function readStep(raw, helpers = null) {
    if (raw?.kind === "progress") return { kind: "progress", text: text(raw.text) };
    if (raw?.kind !== "tool") return null;
    const step = { kind: "tool", name: text(raw.name, 60), status: text(raw.status, 20) };
    for (const key of ["path", "command", "host", "action"]) if (raw[key]) step[key] = text(raw[key]);
    // How many of its helpers a chat still waits for.
    if (helpers && ["delegate", "ask_several"].includes(raw.name)) step.waiting = Math.max(0, Number(helpers.total) - Number(helpers.done)) || 0;
    if (raw.name === "wait" && Number.isFinite(Date.parse(raw.ends_at))) step.ends_at = text(raw.ends_at, 40);
    if (Array.isArray(raw.queries)) step.queries = raw.queries.slice(0, 1).map(query => text(query));
    return step;
  }

  // The newest sentence the model said between its steps, as the chat shows it. An older program sends none.
  const readSaid = raw => App.agentActivity?.sentenceOf?.(text(raw.said, 1000)) || "";

  function readTask(raw, device, offset) {
    const id = App.connect.chatId(device, raw?.id);
    if (!id || !STATES.has(raw.state)) return null;
    const plan = App.connect.PROVIDERS[raw.provider] ? raw.provider : "";
    App.connect.setAuthor(id, plan);
    const at = value => { const time = Date.parse(value || ""); return Number.isFinite(time) ? time + offset : 0; };
    const later = raw.state === "failed" ? at(raw.later) : 0;
    const balance = later && ["moves", "waits"].includes(raw.balance) ? raw.balance : "";
    return { id, device, balance, state: later ? "later" : raw.waiting === true && raw.state === "running" ? "asking" : raw.state, later, lapsed: text(raw.lapsed, 20), auto: raw.auto === true, quiet: raw.quiet === true, planned: raw.planned === true, title: text(raw.title, 300), plan, label: text(raw.label, 80), request: text(raw.request, 128), turn: text(raw.turn, 64),
      asks: raw.waiting === true ? text(raw.asks, 300) : "",
      // Which question of its own that is. None where one of its helpers asks.
      ask: raw.waiting === true ? text(raw.ask, 40) : "",
      questions: raw.waiting === true && Array.isArray(raw.questions)
        ? raw.questions.slice(0, 16).filter(key => typeof key === "string" && /^[a-f0-9]{32}$/.test(key)) : [],
      since: at(raw.since), ended: at(raw.ended_at), helpers: raw.helpers && typeof raw.helpers === "object" ? raw.helpers : null, step: readStep(raw.step, raw.helpers), said: readSaid(raw), gist: text(raw.gist), code: text(raw.code, 40),
      resets_at: text(raw.resets_at, 40), resumable: raw.resumable === true,
      // The project it works in itself, not in a copy of it (connect-access.js).
      worksIn: text(raw.works_in, 12),
      // Only a resource limit can be overridden. A folder wait protects another chat’s work.
      short: raw.state === "queued" && ["memory", "easy", "folder"].includes(raw.short) ? raw.short : "" };
  }

  // A chat with an open question reads "asking" whatever else it does (open-questions.js over).
  const working = task => ["running", "queued", "asking"].includes(task?.behind ?? task?.state);
  // Nothing of it runs: it only has a question left.
  const rests = task => task?.behind !== undefined && !working(task);
  const ours = request => Boolean(request) && Boolean(App.runRegistry?.list?.().some(run => run.requestIdentity === request));
  // The chat on screen goes on with what another page asked in it, or takes
  // the answer that page has heard. Once for each: the chat then follows by itself.
  let brought = "";
  function bring() {
    const { id = "", turn = "" } = onScreen({ behind: true }) || {};
    const own = id ? App.connect?.chat?.(id) : null;
    const task = own && lines.get(own.device)?.tasks.get(id);
    // This page still writes the answer before, and asks again once that has ended (runsChanged).
    if (EXECUTING.has(App.runRegistry?.visible?.()?.status)) return;
    if (!task || ours(task.request) || (!working(task) && (!task.turn || task.turn === turn))) return;
    const what = `${id} ${task.request} ${working(task) ? "" : task.turn}`;
    if (what === brought) return;
    brought = what;
    App.bookmarkUi?.refresh?.(id);
  }

  function take(device, line, data) {
    if (record(data.projects)) App.connectProjects?.heard(device, data.projects, data.all === true);
    // What the person may write next in a chat (composer-next.js).
    for (const raw of Array.isArray(data.suggested) ? data.suggested.slice(0, 20) : []) {
      const chat = App.connect.chatId(device, raw?.chat);
      if (chat) App.nextMessage?.heard(chat, text(raw.turn, 64), text(raw.text));
    }
    // By far the most of what is said: nothing begins, ends or moves with it.
    const some = name => Array.isArray(data[name]) && data[name].length > 0;
    const strained = data.all === true || data.strain !== undefined;
    // `saved`: {bytes} of backups that have grown, for connect-strain.js as well.
    if (strained) Object.assign(line, { strain: readStrain(data.strain), saved: data.saved });
    const only = !strained && !["gone", "deleted", "tasks", "rows"].some(some);
    if (data.all === true) {
      line.tasks.clear();
      line.archived.clear();
      const now = Date.parse(data.now || "");
      line.offset = Number.isFinite(now) ? Date.now() - now : 0;
    }
    // Over, or looked at elsewhere, before this page heard that it began.
    const missed = new Set();
    for (const raw of Array.isArray(data.gone) ? data.gone : []) {
      const id = App.connect.chatId(device, raw);
      if (id && !line.tasks.has(id)) missed.add(id);
      // Stopped by another page.
      if (working(line.tasks.get(id)) && !ours(line.tasks.get(id).request) && onScreen({ behind: true })?.id === id) App.bookmarkUi?.refresh?.(id);
      // Gone while it worked: stopped, so there is no answer to speak of.
      if (["running", "queued"].includes(line.tasks.get(id)?.state)) gists.set(id, { words: "", at: 0 });
      line.tasks.delete(id);
    }
    for (const raw of Array.isArray(data.deleted) ? data.deleted : []) App.connectChats?.forget?.(App.connect.chatId(device, raw));
    // Where something waits for an answer. An older program leaves no questions and says nothing of it.
    if (Array.isArray(data.asking)) {
      const still = new Set(data.asking.map(raw => App.connect.chatId(device, raw)));
      for (const meta of window.bookmarksData || []) if (meta?.questions && !still.has(meta.id) && App.connect.chat(meta.id)?.device === device) delete meta.questions;
    }
    // Named, pinned or settled on another page. An older program does not say so.
    const listed = new Map(), archived = line.archived;
    for (const raw of Array.isArray(data.rows) ? data.rows : []) {
      const entry = App.connect.readEntry(raw, device);
      if (!entry) continue;
      // A correction can arrive after this answer left the unread tasks.
      if (typeof raw.gist === "string" && gists.get(entry.id)?.words) preview(entry, raw.gist);
      if (entry.archived) archived.add(entry.id);
      else { archived.delete(entry.id); listed.set(entry.id, entry); }
      App.bookmarkUi?.changed?.(entry);
    }
    for (const raw of Array.isArray(data.tasks) ? data.tasks : []) {
      const task = readTask(raw, device, line.offset);
      if (!task) continue;
      const before = line.tasks.get(task.id)?.state;
      if (!before) missed.add(task.id);
      line.tasks.set(task.id, task);
      App.runRegistry?.outrun?.(task.id, task);
      gists.set(task.id, { words: task.gist, at: Date.parse(raw.ended_at) || 0 });
      if (task.ended) ends.set(task.id, task.ended);
      if (task.state === "done" && ["running", "queued", "asking"].includes(before)) App.bookmarkUi?.keepAhead?.(task.id);
    }
    // Only what a task is doing changed.
    const steps = [];
    for (const raw of Array.isArray(data.steps) ? data.steps : []) {
      const id = App.connect.chatId(device, raw?.id);
      const task = line.tasks.get(id);
      if (!task) continue;
      line.tasks.set(id, { ...task, step: readStep(raw.step, task.helpers), said: raw.said === undefined ? task.said : readSaid(raw) });
      steps.push(id);
    }
    if (only) { if (steps.length) changed(steps); return; }
    // Older programs can keep sending the unread result after Settle.
    // Rebuilding a placeholder for it would put it back outside the project.
    for (const id of archived) {
      if (!working(line.tasks.get(id))) {
        line.tasks.delete(id);
        archived.delete(id);
      }
    }
    // A chat that began on another page has no row here yet.
    const known = new Set((window.bookmarksData || []).map(item => item?.id));
    // A completed task alone says nothing about archive membership on
    // reconnect. Only the bookmark list can restore a finished chat.
    const rows = [...line.tasks.values()].filter(task => !known.has(task.id) && !archived.has(task.id)
      && (working(task) || task.later || listed.has(task.id))
      && !App.runRegistry?.list?.().some(run => run.bookmark?.id === task.id)).map(task => listed.get(task.id) || ({
      id: task.id, chat_id: task.id, title: task.title, query: task.title, title_source: "user", mode: "Agent", execution_mode: "agent",
      project_id: null, pinned: false, pinned_at: null, timestamp: new Date(task.since || task.ended || Date.now()).toISOString() }));
    // An idle coordinator on reconnect need not have a task in this snapshot.
    // The ordinary list can defer older entries beyond its cursor.
    if (data.all) for (const entry of listed.values()) {
      if ((entry.coordinates || entry.questions) && !known.has(entry.id) && !line.tasks.has(entry.id)
          && !App.runRegistry?.list?.().some(run => run.bookmark?.id === entry.id)) rows.push(entry);
    }
    if (rows.length) App.bookmarkUi?.addListRows?.(rows);
    // Whether such a chat was put away is in the computer's list alone.
    const mine = new Set([...rows.map(({ id }) => id), ...(App.runRegistry?.list?.() || []).map(run => run.bookmark?.id)]);
    const gone = new Set((Array.isArray(data.deleted) ? data.deleted : []).map(raw => App.connect.chatId(device, raw)));
    if (data.all !== true && [...missed].some(id => ![known, mine, gone].some(there => there.has(id)))) App.connectChats?.again?.(device);
    // Back after a while: what ended and was looked at elsewhere is no task any more.
    if (data.all === true && line.stood) App.runRegistry?.outrun?.("");
    const { id = "" } = data.all === true && line.stood ? onScreen({ behind: true }) || {} : {};
    if (App.connect.chat(id)?.device === device && !line.tasks.has(id)) App.bookmarkUi?.refresh?.(id);
    if (data.all === true && line.stood) App.connectChats?.again?.(device);
    line.stood = true;
    bring();
    look();
    changed();
    callStrain();
  }

  // A correction may have arrived while this page was asleep. A fresh list
  // supersedes the remembered stream text only for the same or a newer answer.
  function preview({ id, timestamp }, words) {
    const at = Date.parse(timestamp) || 0;
    if (at >= gists.get(id).at) gists.set(id, { words: text(words), at });
  }
  function listed(device, rows) {
    const line = lines.get(device);
    if (!line) return;
    for (const row of rows) {
      if (!gists.has(row.id) || line.tasks.has(row.id)) continue;
      const gist = App.connect.gist(row.id);
      if (gist && (gists.get(row.id).words || row.task?.state === "done")) preview(row, gist);
    }
  }

  // How the computer is doing (docs/connect.md, "Wenn der Rechner kämpft"): null
  // while there is nothing to say. An older program never says a word of it.
  function readStrain(raw) {
    if (!record(raw) || !["tight", "critical"].includes(raw.level)) return null;
    const bytes = value => (Number.isFinite(value) && value > 0 ? value : 0);
    return { level: raw.level, easy: typeof raw.easy === "boolean" ? raw.easy : null, since: text(raw.since, 40), freed: bytes(raw.freed),
      ended: (Array.isArray(raw.ended) ? raw.ended : []).slice(-3).map(one => ({ kind: one?.kind === "project" ? "project" : "command", chat: text(one?.chat, 32), bytes: bytes(one?.bytes) })) };
  }
  // What draws it comes with the first word of it.
  const wantsStrain = () => [...lines.values()].some(({ strain, saved, tasks }) => strain || saved || [...tasks.values()].some(({ short }) => short));
  const callStrain = () => { if (App.later && !App.later.ready("connect-strain") && wantsStrain()) App.later.load("connect-strain", { quiet: true }); };

  // --- The lines ----------------------------------------------------------------

  async function follow(device, line) {
    clearTimeout(line.timer);
    // Nobody has looked for a while: a computer that comes back is no look.
    if (resting) return;
    const controller = line.controller = new AbortController();
    line.heard = Date.now();
    let status = 0;
    try {
      const user = window.auth?.currentUser;
      if (!user) return;
      const token = await user.getIdToken();
      const response = await fetch(`/connect/d/${encodeURIComponent(device)}/tasks`, { signal: controller.signal, cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" } });
      status = response.status;
      if (response.ok && response.body) {
        await App.readEventStream(response, (type, data) => {
          if (line.controller !== controller) return true;
          line.delay = RETRY_MS;
          if (type === "tasks" && data && typeof data === "object") {
            // The line works, so the computer is there, whatever was said last.
            if (!App.connect.devices().find(item => item.id === device)?.online) App.connect.load({ force: true });
            try { take(device, line, data); } catch (error) { console.error("Reading the tasks failed:", error); }
          }
          return false;
        }, () => { line.heard = Date.now(); });
      }
    } catch (_) { /* over; asked again below */ } finally {
      if (line.controller === controller) {
        line.controller = null;
        again(device, line, status === 404 ? OLD_PROGRAM_MS : line.delay);
        line.delay = Math.min(RETRY_MOST_MS, line.delay * 2);
        // Whether it is asleep now, for every surface that says so.
        if (status !== 404) App.connect.load();
      }
    }
  }

  function again(device, line, wait) {
    clearTimeout(line.timer);
    line.timer = setTimeout(() => {
      // Nobody looks: the next look asks at once (wake).
      if (document.visibilityState === "hidden" && !awaited()) return;
      if (lines.get(device) === line && !line.controller) follow(device, line);
    }, wait);
  }

  function drop(line) {
    clearTimeout(line.timer);
    const { controller } = line;
    line.controller = null;
    controller?.abort();
  }

  // Whoever wants to hear of the end (run-notify.js) keeps the line until then.
  const awaited = () => Boolean(App.runNotify?.enabled?.()) && busy();
  function rest() {
    if (resting || awaited()) return;
    resting = true;
    lines.forEach(drop);
  }

  function wake() {
    clearTimeout(asleep);
    if (document.visibilityState === "hidden") {
      asleep = setTimeout(() => { away = true; rest(); }, HIDDEN_MS);
      return;
    }
    away = resting = false;
    for (const [device, line] of lines) {
      if (line.controller && Date.now() - line.heard < QUIET_MS) continue;
      drop(line);
      line.delay = RETRY_MS;
      follow(device, line);
    }
    look();
  }

  function refresh({ account = false } = {}) {
    if (account) {
      for (const line of lines.values()) drop(line);
      lines.clear();
      gists.clear();
      ends.clear();
      sent.clear();
      telling.clear();
    }
    const devices = App.connect.status() === "ready" ? App.connect.devices() : null;
    if (devices) {
      const wanted = new Set(devices.map(device => device.id));
      for (const [id, line] of lines) if (!wanted.has(id)) { drop(line); lines.delete(id); }
      for (const device of devices) {
        const line = lines.get(device.id);
        if (!line) {
          const made = { tasks: new Map(), archived: new Set(), controller: null, delay: RETRY_MS, timer: 0, heard: 0, offset: 0, online: device.online };
          lines.set(device.id, made);
          follow(device.id, made);
        } else {
          if (device.online && !line.online && !line.controller) { line.delay = RETRY_MS; follow(device.id, line); }
          line.online = device.online;
        }
      }
    }
    if (account || devices) changed();
  }

  // --- One list -------------------------------------------------------------------

  const latest = (events, wanted) => (Array.isArray(events) ? events : []).findLast?.(wanted) || null;

  // Whether a run waits for room. A question to several models does as long as all of them do.
  function inLine(events) {
    const helpers = latest(events, item => item.name === "ask_several")?.helpers;
    return latest(events, item => item.kind === "status")?.status === "queued"
      || Boolean(helpers?.length && helpers.every(({ state }) => state === "queued"));
  }

  function fromRun(run) {
    const { metadata = {}, config = {} } = run;
    const events = metadata.agentActivity;
    const hold = metadata.hold || null;
    const queued = inLine(events);
    return { id: run.bookmark.id, run: run.runId, request: run.requestIdentity, device: config.planDevice || "", state: hold ? "asking" : queued ? "queued" : "running",
      title: String(run.bookmark.title || run.question || ""), plan: App.connect?.planOf?.(config.agentSettings?.model_id) || "",
      label: metadata.agentSettings?.label || "", since: run.startedAt, ended: 0, code: "", gist: "", resets_at: "",
      step: latest(events, item => item.kind === "tool" ? item.name !== "update_plan" : item.kind === "progress" && !item.from_user && !item.from_agent && item.text),
      said: App.agentActivity?.newestSentence?.(events) || "" };
  }

  // A consens chat that runs on another page or device (account-line.js).
  function fromElsewhere({ id, state, turn, request, asks }) {
    const meta = (window.bookmarksData || []).find(item => item?.id === id);
    return { id, device: "", request: String(request || ""), state: state === "waiting" ? "asking" : "running", title: String(meta?.title || turn?.question || "").slice(0, 300),
      plan: "", label: "", since: Date.parse(turn?.created_at || "") || Date.now(), ended: 0, code: "", gist: "", resets_at: "", step: null, said: "", asks: text(asks) };
  }

  // The tasks by chat. A run of this page comes before what its computer said
  // last: it knows of the click before the computer does.
  function all() {
    if (view) return view;
    view = new Map();
    for (const run of App.accountLine?.elsewhere?.() || []) view.set(run.id, fromElsewhere(run));
    if (!connected()) return App.openQuestions?.over(view) || view;
    for (const line of lines.values()) for (const task of line.tasks.values()) view.set(task.id, task);
    for (const run of App.runRegistry?.list?.() || []) {
      if (!EXECUTING.has(run.status) || !run.bookmark?.id || run.config?.executionMode !== "agent" || run.config?.temporary) continue;
      const own = fromRun(run);
      // Its row wears the mark from the click on, too.
      App.connect.setAuthor(own.id, own.plan);
      const said = view.get(own.id);
      // What the computer saw of a previous attempt can still be on the line.
      if (said?.state === "asking" && (!run.requestIdentity || run.requestIdentity === said.request)) {
        if (own.state === "running") own.state = "asking";
        own.questions = said.questions;
        own.asks = said.asks;
        own.ask = said.ask;
        own.request = said.request;
      }
      own.worksIn = said?.worksIn || "";
      // The task feed and the chat stream can cross. A previous question's
      // wait must never put a Start button on the next one.
      own.short = own.state === "queued" && said?.request === own.request ? said?.short || "" : "";
      view.set(own.id, said && EXECUTING.has(said.state) && !own.step ? { ...own, step: said.step, said: said.said } : own);
    }
    return App.openQuestions?.over(view) || view;
  }

  const busy = () => [...all().values()].some(working);

  // --- An order of a project chat (docs/connect.md "Koordinierender Chat") --------------

  // A chat that a project chat began stands in the list with that one's entry (chat-list.js), until the person has
  // written in it or pinned it: the id of the project chat, or "".
  const partOf = meta => (meta?.task && !meta.task.taken && !meta.pinned ? meta.task.by : "");
  // How a project chat stands with all it gave away; `own`: how it stands itself. What needs the person comes first, then
  // what is at work. `progress`: how many tasks of the order that is under way are done.
  function whole(id, own) {
    const metas = (window.bookmarksData || []).filter(meta => partOf(meta) === id);
    const parts = metas.map(meta => all().get(meta.id)).filter(task => working(task) || ["later", "failed", "asking"].includes(task?.state));
    if (!parts.length || own?.state === "asking") return own;
    const asks = parts.find(task => task.state === "asking"), fails = !asks && parts.find(task => task.state === "failed");
    const lead = (window.bookmarksData || []).find(meta => meta?.id === id), order = lead?.order || lead?.orders?.at(-1)?.id;
    const served = metas.filter(meta => meta.task.serves.includes(order)), done = served.filter(meta => (all().get(meta.id)?.state || meta.task.state) === "done").length;
    const since = Math.min(...(served.length ? served : metas).map(meta => Date.parse(meta.task.begun) || Date.now()));
    if (!asks && own?.state === "failed") return own;
    return { state: asks ? "asking" : fails ? "failed" : own?.state === "running" || parts.some(task => task.state === "running") ? "running" : "queued", at: asks?.since || fails?.ended || since, since, asks: text(asks?.asks), alone: own,
      progress: served.length > 1 ? App.t("{done} of {total} done", { done, total: served.length }) : "" };
  }

  // When the message was sent that another page or device waits for in this
  // chat, or 0 (chat-list.js). The time heard first counts: a run that comes
  // out of the line is no new message, and neither is one that only goes on.
  const sent = new Map();
  function sentAt(id) {
    const task = all().get(id);
    if (!working(task) || task.run || ours(task.request) || task.request?.startsWith("resume-")) return 0;
    if (sent.get(id)?.request !== task.request) sent.set(id, { request: task.request, at: task.since });
    return sent.get(id).at;
  }

  // `steps`: the chats of which only that changed what they are doing.
  function changed(steps = null) {
    view = null;
    for (const listener of Array.from(listeners)) {
      try { listener(steps ? { steps } : {}); } catch (error) { console.error("Drawing the tasks failed:", error); }
    }
    if (steps) return;
    // A row shows how its task stands; a step is no reason to draw the list.
    const groups = [...all().values()].map(task => `${task.id} ${task.state}`).join("\n");
    if (groups !== grouped) {
      grouped = groups;
      App.chatList?.sync?.();
      tell();
    }
    if (away) rest();
    if (busy()) ticker ||= setInterval(tick, TICK_MS);
    else {
      clearInterval(ticker);
      ticker = 0;
    }
  }

  // --- News of other chats ----------------------------------------------------------

  const NEWS = { done: "Done, not opened yet", failed: "Needs you", asking: "Needs you" };

  function chatInFront() {
    const registry = App.runRegistry;
    if (!registry || document.body.classList.contains("is-watch-view")) return "";
    return registry.visible?.()?.bookmark?.id || registry.getSelectedConversationIdentity?.()?.bookmarkId || "";
  }

  // With the list closed its dots are out of sight: the button that opens it
  // wears one, and a screen reader hears what changed.
  function tell() {
    facing = chatInFront();
    const own = all();
    // What came of a task while its order goes on is no news: the project chat has it (connect/news.mjs). And before
    // whoever has the project chat open stands what its tasks ask (order-asks.js).
    const parts = new Map((window.bookmarksData || []).filter(partOf).map(meta => [meta.id, partOf(meta)]));
    const others = [...own.values(), ...(App.inbox?.news() || []).filter(({ id }) => !own.has(id))].filter(task => task.id !== facing && !(parts.has(task.id) && (parts.get(task.id) === facing || (task.quiet && task.state === "done"))));
    const news = others.find(task => NEWS[task.state] && task.state !== "done") || others.find(task => task.state === "done");
    const button = document.getElementById("toggleSidebarButton");
    if (button) {
      if (news) {
        button.dataset.news = news.state === "done" ? "done" : "you";
        button.setAttribute("aria-description", App.t(NEWS[news.state]));
      } else {
        delete button.dataset.news;
        button.removeAttribute("aria-description");
      }
    }
    // What stood there when the page came is no news.
    const said = others.find(task => NEWS[task.state] && ["running", "queued"].includes(stood.get(task.id)));
    const live = said && document.getElementById("answerStatus");
    if (live) live.textContent = said.state === "done" ? App.t(`“${said.title}” is done.`) : App.t(`“${said.title}” is waiting for you.`);
    stood = new Map([...own.values()].map(task => [task.id, task.state]));
  }

  // --- Seen -----------------------------------------------------------------------

  // `behind`: also the chat behind the page of its project. Nobody reads its
  // answer there, but the field at the foot of that page is the chat's own
  // (project-page.js), so it has to be as far as its computer is.
  function onScreen({ behind = false } = {}) {
    const { classList } = document.body;
    if (document.visibilityState === "hidden" || (classList.contains("is-watch-view") && !(behind && classList.contains("is-project-laid")))) return null;
    const registry = App.runRegistry;
    if (!registry || registry.opening?.()) return null;
    const run = registry.visible?.();
    const saved = registry.getSelectedConversationIdentity?.();
    const id = run?.bookmark?.id || saved?.bookmarkId || "";
    return { id, request: run?.requestIdentity || "", turn: run?.consensus?.completedTurn?.turn_id || (saved?.bookmarkId === id ? saved.turnId : "") || "" };
  }

  // The answer stands on the screen: it is no news any more, here and on
  // every other page. The chat alone is not enough, as another page may have
  // asked on in it, and this one still shows the answer before.
  function look() {
    const { id = "", request = "", turn = "" } = onScreen() || {};
    const own = id ? App.connect?.chat?.(id) : null;
    const line = own ? lines.get(own.device) : null;
    const task = line?.tasks.get(id);
    if (!task || !["done", "failed"].includes(task.state) || telling.has(id)) return;
    if (!(task.request && task.request === request) && !(task.turn && task.turn === turn)) return;
    line.tasks.delete(id);
    changed();
    telling.add(id);
    App.connect.request("POST", `/connect/d/${encodeURIComponent(own.device)}/chats/${own.chat}/seen`, { turn: task.turn })
      .catch(() => {}).then(() => telling.delete(id));
  }

  // The registry speaks up for every bundle of words; only a run that began,
  // ended, waits or went on changes a row.
  function runsChanged() {
    const now = (App.runRegistry?.list?.() || []).filter(run => EXECUTING.has(run.status)).map(run =>
      [run.runId, run.bookmark?.id, run.bookmark?.title, Boolean(run.metadata?.hold),
        inLine(run.metadata?.agentActivity)].join("|")).join("\n");
    if (now !== runsSeen) {
      runsSeen = now;
      changed();
      bring();
    }
    if (chatInFront() !== facing) tell();
    look();
  }

  // --- Words ---------------------------------------------------------------------

  // A tag that is only named in a sentence ("closed the <div>") stays there:
  // source has attributes, or one tag right behind the other.
  const DRAWN = /<(svg|style|script|head|html)(?=\s+[\w:-]+\s*=|\s*>\s*<)[\s\S]*?(?:<\/\1\s*>|$)/gi;
  const TAG = /<[a-z][\w:-]*\s+[\w:-]+\s*=[^<>]*(?:>|$)|!?\[[^\]]*\]\(data:[^)]*(?:\)|$)/gi;
  const INLINE = /<\/?(?:a|b|br|em|i|kbd|mark|p|small|span|strong|sub|sup|u)\s*\/?>/gi;
  const SOURCE = [/^<[a-z!?/]/i, /^[{[]\s*(?:["'{[\]}]|$)/, /^(?:import|export|const|let|var|function|def|class|return|public)\b.*(?:[;{}]|=>|\w\(|\s=\s)/,
    /^from\s+[\w.]+\s+import\b/, /^(?:#!|\/\/|\/\*|#include\b|SELECT\s.+\sFROM\s)/, /^(?!https?:)\S{60,}$/];
  // How an answer begins, as something to read. One that is a drawing, a page
  // or data is named for what it is: its source says nothing in a list.
  function inWords(gist) {
    const from = String(gist || "").trim();
    if (!from) return "";
    let left = from.replace(DRAWN, " ").replace(TAG, " ");
    if (left !== from) left = left.replace(/<\/[a-z][\w:-]*\s*>/gi, " ");
    left = left.replace(INLINE, " ");
    if (left !== from) left = left.replace(/\s+/g, " ").replace(/\s+([.,;:!?])/g, "$1").replace(/[\s:–—-]+…?$/, "").trim();
    if (/[\p{L}\d]/u.test(left) && !SOURCE.some(shape => shape.test(left))) return left;
    if (/[<{[]|data:/.test(from) || left !== from || SOURCE.some(shape => shape.test(from))) return App.t(/<svg\b|data:image\//i.test(from) ? "Picture" : "Code");
    return from;
  }

  function line(task) {
    const say = words => App.t(words).replace(/\s*(?:…|\.\.\.)$/, "");
    if (task.state === "queued" && task.short === "folder") return App.t("Waiting for this folder to be free");
    if (task.state === "queued") return App.t(task.short === "easy" ? "Waiting because you’re going easy on your computer" : task.short ? "Starts as soon as there is memory free" : "Starts as soon as there is room");
    if (task.state === "asking") return inWords(task.asks) || App.t("Needs you");
    if (task.state === "done") return inWords(task.gist);
    if (["failed", "later"].includes(task.state)) {
      const words = App.planLater?.line(task);
      if (words) return words;
      const card = App.connect.card({ code: task.code, plan: task.plan, cloud: task.family === "cloud", device_name: App.connect.deviceName(task.device), resets_at: task.resets_at },
        { retry: false, device: task.device });
      if (!card) return App.t("The answer couldn’t be completed.");
      // The reset time and the warning before continuing are in the body alone.
      return ["limit_reached", "session_uncertain"].includes(task.code) ? `${App.t(card.title)}. ${App.t(card.body)}` : App.t(card.title);
    }
    // What it said before a wait can be hours old.
    const waits = task.step?.name === "wait" && task.step.status === "running";
    if (task.said && !waits) return task.said;
    const step = App.agentActivity?.stepWords?.(task.step, task.family !== "cloud");
    return say((task.step?.kind === "progress" ? inWords(step) : step) || "Thinking…");
  }

  // Whole minutes gone by, for the page Tasks; none in the first.
  function age(task) {
    const minutes = task.since ? Math.floor((Date.now() - task.since) / 60000) : 0;
    return minutes > 0 ? App.format.duration(minutes * 60000, { minutes: true }) : "";
  }

  function tick() {
    if (document.visibilityState === "hidden") return;
    for (const listener of Array.from(listeners)) listener({ tick: true });
  }

  // --- Stop ------------------------------------------------------------------------

  function stop(id) {
    const task = all().get(id);
    if (!task || rests(task)) return;
    if (task.run) { App.runRegistry.cancel(task.run, "user"); return; }
    const own = App.connect.chat(id);
    if (!own) App.accountLine?.stopRun(id);
    if (!own || !task.request) return;
    const kept = lines.get(own.device);
    kept?.tasks.delete(id);
    changed();
    App.connect.request("POST", `/connect/d/${encodeURIComponent(own.device)}/agent/chats/${own.chat}/requests/${encodeURIComponent(task.request)}/stop`, {})
      .catch(() => {
        // It goes on: the row comes back with what the computer says of it.
        if (lines.get(own.device) !== kept || kept.tasks.has(id)) return;
        kept.tasks.set(id, task);
        changed();
        App.showPopup?.("Your computer couldn’t do that. Try again.");
      });
  }

  // It begins although its computer is short of memory, or to be spared.
  function begin(id) {
    const task = all().get(id);
    const own = App.connect.chat(id);
    const kept = own && lines.get(own.device)?.tasks.get(id);
    if (task?.state !== "queued" || !["easy", "memory"].includes(task.short) || !kept?.request
        || kept.state !== "queued" || kept.request !== task.request) return;
    App.connect.request("POST", `/connect/d/${encodeURIComponent(own.device)}/agent/chats/${own.chat}/requests/${encodeURIComponent(kept.request)}/start`, {})
      // It has begun meanwhile, and that is what was wanted.
      .catch(error => { if (error?.code !== "not_running") App.showPopup?.("Your computer couldn’t do that. Try again."); });
  }

  // --- Going on ---------------------------------------------------------------------

  // An answer that was cut off after it had begun, and whose plan is not used up.
  const freeAt = task => Date.parse(task?.resets_at || "") || 0;
  const canResume = task => task?.state === "failed" && task.resumable
    && (task.code !== "limit_reached" || App.connect.freeAgain(task.resets_at, task.plan, task.device));

  // It goes on in its chat without opening it; the person watches its row begin
  // to work. Not taken by the computer, it is back where it was.
  function resume(id) {
    const task = all().get(id);
    const own = App.connect.chat(id);
    const kept = own && lines.get(own.device);
    if (!kept || !canResume(task)) return;
    // Its own name from the click on, so that a Stop finds it before the computer has said a word.
    const request = `resume-${crypto.randomUUID()}`;
    const begun = { ...task, state: "queued", since: Date.now(), ended: 0, request, step: null, helpers: null };
    kept.tasks.set(id, begun);
    changed();
    let timezone = "";
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) { /* the computer has its own */ }
    App.connect.ask(own.device, "POST", `/agent/chats/${own.chat}/resume`,
      { client_request_id: request, turn: task.turn, question: App.t("Continue."), timezone, ...App.nextMessage?.asked(), check: (task.plan && App.planChecker?.wish?.(task.plan, own.device, undefined, id)) || undefined }, { sign: App.connect.signs(id) }).catch(error => {
      if (lines.get(own.device) !== kept || kept.tasks.get(id) !== begun) return;
      kept.tasks.set(id, task);
      changed();
      App.showPopup?.(App.connectAccess?.unproven(own.device, error?.code) || "Your computer couldn’t do that. Try again.");
    });
  }

  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  window.addEventListener("online", wake);
  window.addEventListener("consensio:run-registry-change", runsChanged);
  window.addEventListener("consensio:runs-elsewhere", () => changed());
  App.connectTasks = Object.freeze({ all: () => [...all().values()], get: id => all().get(id) || null, sentAt, partOf, whole,
    // An answer of this chat that is not the one to `request`: begun in another tab or on another device.
    another: (id, request) => [...lines.values()].some(({ tasks }) => {
      const task = tasks.get(id);
      return Boolean(task) && ["running", "queued", "asking"].includes(task.state) && task.request !== request;
    }),
    // Back at the chat from a page that lay over it.
    look() { bring(); look(); },
    line, age, tell, stop, begin, works: id => working(all().get(id)), rests: id => rests(all().get(id)),
    // What is open in a chat changed (open-questions.js).
    recount: () => changed(), resume, canResume, freeAt, connected, listed,
    // Whether every computer that is on, or each of these, has said what it works on.
    heard: only => [...lines].every(([device, { online, stood }]) => stood || !online || (only && !only.includes(device))),
    // How far this page's clock is ahead of the computer's.
    offset: device => lines.get(device)?.offset || 0,
    gist: id => inWords(gists.get(id)?.words ?? App.connect.gist(id)), endedAt: id => ends.get(id) || 0,
    // What its computer says of its memory, or null, and the chat on screen, which connect-strain.js has a line for.
    saved: device => (lines.get(device)?.controller ? lines.get(device).saved : null),
    strain: device => (connected() && lines.get(device)?.controller ? lines.get(device).strain || null : null), front: chatInFront,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } });
  App.connect?.subscribe?.(refresh);
  if (App.connect?.status?.() === "ready") refresh();
})();
