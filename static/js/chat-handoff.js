// =====================================================================
// chat-handoff.js
// A conversation goes on with a model of the other side: from consens on the
// user's own computer, or back (docs/connect.md "Ein Gespräch wechselt die
// Seite"). agent-chat.js sends the message as the chat's next one and, before
// it needs its chat, waits for this: the other side makes a chat that begins
// with what was said here, and the message goes there. Nothing leaves before
// that Send, and until the other side has said yes the message belongs to the
// chat it was written in, with its words back in the field if it fails.
//
// What goes along: questions and answers, the newest first where not all fits,
// who answered, what the user added meanwhile, their files and those an answer
// made, and the project the chat stands in. What stays: steps,
// reviews, what an answer changed, what was allowed. An answer of the
// computer stays one of the computer: with it goes what of its words names
// that computer, so that sharing it leaves the same out (plan-share.js).
//
// App.chatHandoff:
//   prepare(source, route)  plans both a return and its fallback before a run
//     exists. Only source metadata and earlier conversation pages are read.
//   carry(context, { to, back, title }, plan)  resolves to the chat the message goes
//     to, "" where there is nothing to take along, null when it is no longer
//     wanted. Moves the run, its list row and the files of a repeated message.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect } = App;
  const registry = App.runRegistry;
  const MOST_TURNS = 100;
  const TEXT_CHARS = 200000;
  // Under the megabyte that both sides take, with room for the signature.
  const MOST_BYTES = 900000;
  // consens takes ten files a minute, and this message may bring some itself.
  const MOST_FILES = { here: 4, computer: 10 };
  const FILE_BYTES = 5 * 1024 * 1024;
  const FILES_MS = 45000;
  const HEX = /^[0-9a-f]{32}$/;
  const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const idOf = turn => String(turn.turn_id || turn.id || "");
  const newId = () => crypto.randomUUID().replaceAll("-", "");
  const cut = (text, most) => (text.length > most ? `${text.slice(0, most).toWellFormed()} […]` : text);

  // The same conversation asked for once more, because the answer was lost,
  // is the same request: the other side made one chat for it.
  const requests = new Map();

  // As far back as goes along. A computer that is away leaves what this page has.
  async function before(turns, current) {
    let all = turns;
    while (all.length < MOST_TURNS && all[0]?.earlier && current()) {
      const { chat, cursor } = all[0].earlier;
      const known = App.chatPages.turns(chat), at = known.findIndex(turn => idOf(turn) === idOf(all[0]));
      if (at > 0) { all = [...known.slice(0, at), ...all]; continue; }
      const older = await App.chatPages.older(chat).catch(() => []);
      if (!older.length || all[0].earlier?.cursor !== cursor) break;
      all = [...older, ...all];
    }
    return all;
  }

  function wire(turn, shortened) {
    const settings = turn.agent_settings || {};
    const label = settings.several && !settings.picked ? settings.several.map(one => one.label).join(", ") : settings.label || App.agentChat.modelLabel(settings.model_id);
    // What the user added while it was being answered is no step of the work.
    const added = (Array.isArray(turn.agent_activity) ? turn.agent_activity : []).filter(item => item?.from_user && item.text).map(item => String(item.text));
    const names = turn.plan_chat || turn.answer_origin === "plan" ? App.planShare?.names(turn) : null;
    const question = [String(turn.question), ...added].join("\n\n"), answer = String(turn.consensus || "");
    if (Math.max(question.length, answer.length) > TEXT_CHARS - 10 || turn.sources?.length > 50) shortened.add(idOf(turn));
    return { id: idOf(turn), question: cut(question, TEXT_CHARS - 10), answer: cut(answer, TEXT_CHARS - 10),
      status: turn.status === "completed" ? "completed" : "failed", label: String(label || "").slice(0, 80), model_id: String(settings.model_id || "").slice(0, 160),
      ...(turn.created_at ? { created_at: String(turn.created_at) } : {}), ...(turn.completed_at ? { completed_at: String(turn.completed_at) } : {}),
      attachments: (turn.attachments || []).filter(file => HEX.test(file?.id)).slice(0, 10)
        .map(({ id, name, mime, size }) => ({ id, name: String(name || "file").slice(0, 200), mime: String(mime || "").slice(0, 100), size: Number(size) || 0 })),
      sources: (Array.isArray(turn.sources) ? turn.sources : []).filter(source => /^https?:/.test(source?.url)).slice(0, 50)
        .map(({ id, url, title }) => ({ ...(id ? { id: String(id) } : {}), url: String(url), title: String(title || "").slice(0, 300) })),
      ...(turn.made_images > 0 ? { made_images: Math.min(turn.made_images, 99) } : {}),
      ...(names ? { place_names: names } : {}) };
  }

  // The newest that fit, oldest first.
  function fitting(turns, shortened) {
    const kept = [];
    let room = MOST_BYTES;
    for (const turn of turns.slice(-MOST_TURNS).reverse()) {
      const one = wire(turn, shortened);
      room -= bytes(one);
      if (room < 0 && kept.length) break;
      // One message alone can be larger than all that goes over the line.
      if (room < 0) { shortened.add(one.id); one.answer = cut(one.answer, 100000); one.question = cut(one.question, 100000); one.sources = []; }
      kept.unshift(one);
    }
    return kept;
  }

  async function call(url, options, signal) {
    const token = await window.auth.currentUser.getIdToken();
    return App.withRequestDeadline(async stop => {
      const response = await (connect?.fetch?.(url, { ...options, signal: stop, headers: { ...options.headers, Authorization: `Bearer ${token}` } })
        ?? fetch(url, { ...options, signal: stop, headers: { ...options.headers, Authorization: `Bearer ${token}` } }));
      return options.blob && response.ok ? response.blob() : { response, data: await App.readJson(response) };
    }, { signal, timeoutMs: 60000 });
  }

  function begin(to, body, signal) {
    if (to) return connect.carry(to, body, signal);
    return call("/agent/chats/carried", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, signal);
  }

  const read = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  async function copy(from, chat, file, carried, signal) {
    const blob = await call(`/agent/chats/${encodeURIComponent(from)}/files/${encodeURIComponent(file.id)}`, { method: "GET", blob: true }, signal);
    if (!(blob instanceof Blob) || !blob.size || blob.size > FILE_BYTES) return null;
    const { response, data } = await call(`/agent/chats/${encodeURIComponent(chat)}/files`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: file.name, data: await read(blob), ...(carried ? { carried } : {}) }) }, signal);
    return response.ok ? data.file : null;
  }

  const project = place => ["folder", "all"].includes(place?.access);
  const local = turn => project(turn?.agent_settings?.project) || turn?.changes?.project === true;
  const name = value => String(value || "file").replace(/[\r\n\u2028\u2029]/g, " ");

  // The server checks the bytes. The preview has only the computer’s file
  // metadata, so rule out known binary formats without reading the file.
  function unsupported(file) {
    const type = String(file.mime || "").toLowerCase().split(";")[0];
    return /^(?:application\/(?:zip|x-zip-compressed|vnd\.openxmlformats-officedocument\.(?:presentationml\.presentation|spreadsheetml\.sheet))|image\/gif)$/.test(type)
      || /\.(?:zip|xlsx|pptx|gif)$/i.test(file.name);
  }

  // A file is copied once, under its original id. Attachments have priority.
  function selection(turns, files, to, folder) {
    const most = to ? MOST_FILES.computer : MOST_FILES.here;
    const shortened = new Set();
    const sent = fitting(turns, shortened), queue = [], left = [];
    const originals = new Map(turns.map(turn => [idOf(turn), turn]));
    const newest = new Map(sent.map((turn, at) => [turn.id, at]));
    const listed = new Map(files?.map(file => [file.id, file]));
    const seen = new Set();
    function take(file, turn, answer, excluded) {
      if (seen.has(file.id)) return;
      seen.add(file.id);
      const meta = listed.get(file.id);
      const reason = excluded || (!meta || !HEX.test(file.id) || !["ready", "partial"].includes(meta.status) || !(meta.size > 0)
        || Date.parse(meta.expires_at) <= Date.now() ? App.t("unavailable")
        : meta.size > FILE_BYTES || file.size > FILE_BYTES ? App.t("over 5 MiB")
        : !to && unsupported(meta) ? App.t("unsupported file type")
        : queue.length >= most ? App.t("limit of {count} files", { count: most }) : "");
      if (reason) left.push(`${name(file.name)} · ${reason}`);
      else queue.push([file, { id: file.id, turn_id: turn, answer }]);
    }
    for (const turn of [...sent].reverse()) {
      // consens keeps only the first accepted metadata entries per question
      // (normalize_attachment_meta). It refuses uploads for any other id.
      let accepted = 0;
      for (const file of turn.attachments) {
        const excluded = to ? "" : !App.attachments.acceptsMime(file.mime) ? App.t("unsupported file type")
          : ++accepted > App.attachments.maxFiles ? App.t("limit of {count} files per question", { count: App.attachments.maxFiles }) : "";
        take(file, turn.id, false, excluded);
      }
    }
    // A result copied from a previous chat is stored as an upload with
    // its original turn. An attachment outside the excerpt must stay out.
    const attached = new Set(turns.flatMap(turn => (turn.attachments || []).map(file => file?.id)));
    const made = (files || []).filter(file => originals.has(file.turn_id) && (["vm_file", "made_image", "document"].includes(file.kind)
      || (file.kind === "upload" && !attached.has(file.id))))
      .sort((a, b) => (newest.get(b.turn_id) ?? -1) - (newest.get(a.turn_id) ?? -1));
    for (const file of made) {
      const turn = originals.get(file.turn_id);
      take(file, file.turn_id, true, local(turn) || (folder && file.kind !== "upload" && !turn.agent_settings?.project) ? App.t("project file")
        : !newest.has(file.turn_id) ? App.t("outside the excerpt") : "");
    }
    for (const turn of turns) {
      for (const file of turn.attachments || []) if (file) take(file, idOf(turn), false, App.t("outside the excerpt"));
    }
    return { sent, queue, left, more: sent.length < turns.length || Boolean(turns[0].earlier), cut: sent.some(turn => shortened.has(turn.id)) };
  }

  function projectNotes(chat, turns) {
    if (!project(connect?.project?.(chat)) && !turns.some(local)) return [];
    const notes = [App.t("The project folder, local commits and permissions stay on the original computer. Scheduled tasks keep running there.")];
    const paths = new Set(turns.filter(local).flatMap(turn => (turn.changes?.files || []).map(file => file.path).filter(Boolean)));
    const commits = [], repositories = App.connectGit?.snapshot?.(chat);
    let partial = !repositories?.length || turns.some(turn => turn.changes?.partial || turn.changes?.more);
    for (const repo of repositories || []) {
      partial ||= repo.unreadable || repo.total > repo.files.length || repo.ahead > repo.commits.length
        || !repo.pushed || repo.unpushed > repo.commits.length;
      if (repo.unpushed) {
        const count = repo.unpushed === 1 ? App.t("1 commit not pushed") : App.t("{count} commits not pushed", { count: repo.unpushed });
        notes.push([repo.folder, repo.branch, count].filter(Boolean).map(name).join(" · "));
      }
      for (const file of repo.files) paths.add([repo.folder, file.path].filter(Boolean).join("/"));
      for (const commit of repo.commits) commits.push(name([repo.folder, commit.id, commit.title].filter(Boolean).join(" · ")));
    }
    if (paths.size) notes.push([App.t("Known project changes"), ...[...paths].map(name)].join("\n"));
    if (commits.length) notes.push([App.t("Last known branch commits"), ...commits].join("\n"));
    if (partial) notes.push(App.t("The complete Git status is unavailable. No project files or commits will be copied."));
    return notes;
  }

  function summary(plan) {
    const parts = [plan.sent.length === 1 ? App.t("1 question and answer") : App.t("{count} questions and answers", { count: plan.sent.length })];
    if (plan.more) parts.push(App.t("Earlier messages stay in the original chat."));
    if (plan.cut) parts.push(App.t("Some messages or sources are shortened."));
    if (plan.queue.length) parts.push([App.t("Files to copy"), ...plan.queue.map(([file]) => name(file.name))].join("\n"));
    if (plan.left.length) parts.push([App.t("Stays behind"), ...plan.left].join("\n"));
    return parts.join("\n\n");
  }

  async function prepare({ basis, historyTurns, attachmentMeta }, { to, back, current, only = false }) {
    if (!current()) return null;
    // The destination sees no local failure codes. A question that was
    // never dispatched must not travel with the conversation or its files.
    const turns = (await before(historyTurns, current)).filter(turn => HEX.test(idOf(turn)) && String(turn.question || "").trim()
      && !turn.withheld && turn.error_code !== "checkout_changed" && turn.agent_failure?.code !== "checkout_changed");
    if (!current()) return null;
    if (!turns.length) return { full: null };
    const chat = basis.chatId;
    const [, list] = await Promise.all([App.later?.load("share", { quiet: true }),
      call(`/agent/chats/${encodeURIComponent(chat)}/files`, { method: "GET" }).catch(() => null)]);
    if (!current()) return null;
    const files = list?.response?.ok && Array.isArray(list.data?.files) ? list.data.files.filter(file => file?.id) : null;
    const plan = subset => selection(subset, files, to, project(connect?.project?.(chat)));
    const full = plan(turns);
    const raw = connect?.chat?.(back)?.chat || back;
    const seam = back && HEX.test(raw) ? turns.findLastIndex(turn => turn.carried) : -1;
    let resume = null;
    if (seam >= 0) {
      const fresh = turns.slice(Math.min(seam + 1, turns.length - 1));
      const part = plan(fresh);
      if (part.sent.length === fresh.length) resume = { ...part, chat: raw, after: idOf(turns[seam]), entry: turns[seam].carried.entry, same: seam === turns.length - 1 };
    }
    const notes = projectNotes(chat, turns);
    if (!files) notes.unshift(App.t("The file list is unavailable. Only the conversation and attachment names can go along."));
    const incomplete = part => part.left.length || part.more || part.cut;
    if (only || notes.length || incomplete(full) || (resume && incomplete(resume))) {
      const parts = [summary(resume || full)];
      if (resume && resume.sent.length !== full.sent.length) parts.push(App.t("If the original chat has changed, a new chat will start with the following history."), summary(full));
      if (attachmentMeta?.length) parts.unshift([App.t("With your new message"), ...attachmentMeta.map(file => name(file.name))].join("\n"));
      const ok = await App.confirm({
        title: App.t("Continue at {destination}?", { destination: to ? connect.deviceName(to) : "consens.io" }),
        body: [...parts, ...notes].join("\n\n"), confirmLabel: only ? App.t("Close") : App.t("Send"), cancelLabel: only ? null : App.t("Cancel"),
      });
      if (only || !ok || !current()) return null;
    }
    return { full, resume };
  }

  // What does not arrive stays in the conversation as its name.
  async function bring(from, chat, queue, signal) {
    if (!queue.length) return;
    const work = async () => {
      for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
        try { await copy(from, chat, next[0], next[1], signal); } catch (_) { /* its name stays */ }
      }
    };
    await Promise.race([Promise.all([work(), work(), work()]), new Promise(resolve => setTimeout(resolve, FILES_MS))]);
    queue.length = 0;
  }

  // A message sent again came with files that lie in the old chat.
  async function again(context, from, chat, signal) {
    const ids = context.metadata.fileIds || [];
    if (!ids.length) return;
    const found = [];
    for (const id of ids) {
      const meta = context.attachmentMeta.find(file => file.id === id) || { id, name: "file" };
      const file = await copy(from, chat, meta, null, signal);
      if (!file) throw new Error(App.t("Couldn’t take {name} along. Attach it again.", { name: meta.name }));
      found.push(file);
    }
    context.metadata.fileIds = found.map(file => file.id);
    context.attachmentMeta = found;
  }

  const gone = status => [403, 404, 409].includes(status);

  async function carry(context, { to, title }, { full, resume }) {
    const { signal } = context.controllers.query;
    const { basis } = context;
    const asked = () => !signal.aborted && registry.isAuthCurrent(context);
    if (!asked()) return null;
    if (!full) {
      move(context, { chatId: "", entry: `b_agent_${newId()}`, meta: null });
      return "";
    }
    const temporary = context.config.temporary === true;
    // Of consens; what the chat works in on the computer stays there.
    const project = context.config.projectId || "";
    const from = { chat: basis.chatId, entry: basis.bookmarkId || basis.chatId };
    const key = JSON.stringify([context.auth?.uid, from.chat, full.sent.at(-1).id, to]);
    if (!requests.has(key)) requests.set(key, { request: newId(), entry: `b_agent_${newId()}` });
    const { request, entry } = requests.get(key);
    const offered = extra => ({ title: String(title || "").slice(0, 120), temporary, ...extra });
    let answer = null, chosen = resume;
    if (resume) {
      answer = await begin(to, offered({ request, from, turns: resume.sent, chat: resume.chat, after: resume.after, ...(to ? {} : { bookmark_id: resume.entry }) }), signal);
      if (!asked()) return null;
      if (gone(answer.response.status)) answer = null;
    }
    if (!answer) {
      chosen = full;
      answer = await begin(to, offered({ request, from: { ...from, ...(full.more ? { more: true } : {}) }, turns: full.sent,
        ...(to || temporary ? {} : { bookmark_id: entry }), ...(to || !context.config.mcpServers ? {} : { mcp_servers: context.config.mcpServers }), ...(to || !project ? {} : { project_id: project }) }), signal);
    }
    const { response, data } = answer;
    if (!response.ok) {
      const refusal = App.httpError(response, data);
      const limit = App.chatPersistenceErrorMessage?.(data);
      if (limit) refusal.message = refusal.serverMessage = limit;
      throw refusal;
    }
    if (!asked()) return null;
    const chatId = data.chat_id;
    await bring(basis.chatId, chatId, [...chosen.queue], signal);
    if (!asked()) return null;
    await again(context, basis.chatId, chatId, signal);
    if (!asked()) return null;
    if (temporary && !App.temporaryChat?.adopt?.(context.metadata.temporaryToken, chatId)) return null;
    requests.delete(key);
    const meta = temporary ? null : data.bookmark_meta;
    move(context, { chatId, entry: meta?.id || (to ? chatId : entry), meta: meta || null, same: chosen.same ? chosen.after : "" });
    if (to && chosen === full && project) App.chatProjects?.join(chatId, project);
    return chatId;
  }

  // The run is the new chat's from here on: its row, its address, its lock.
  // The old chat gets its own row back as it was.
  // `same`: the newest turn, where nothing was new for that chat.
  function move(context, { chatId, entry, meta, same }) {
    const { basis } = context;
    const row = document.querySelector(`.bookmark.run-entry[data-run-id="${CSS.escape(context.runId)}"]`);
    if (row) {
      App.bookmarkUi.replacePendingBookmarkWithReady((window.bookmarksData || []).find(item => item?.id === basis.bookmarkId)
        || { id: basis.bookmarkId, title: basis.title || basis.question }, context.runId);
      delete row.dataset.runId;
    }
    if (meta) App.bookmarkUi.added(meta);
    registry.move(context.runId, { ...basis, key: "", chatId, bookmarkId: entry, title: meta?.title || basis.title, bookmarkMeta: meta });
    registry.update(context.runId, run => { run.historyTurns = run.historyTurns.map(turn => ({ ...turn, left_chat: turn.left_chat || basis.chatId })); });
    // Back in the chat it once left, that place is no seam any more.
    const home = turn => turn.carried?.chat === chatId || (same && idOf(turn) === same);
    if (!context.historyTurns.some(home)) return;
    registry.update(context.runId, run => { run.historyTurns = run.historyTurns.map(turn => (home(turn) ? { ...turn, carried: null } : turn)); });
    if (registry.isVisible(context.runId)) App.followup?.renderStoredTurns?.(context.historyTurns);
  }

  App.chatHandoff = Object.freeze({ prepare, carry });
})();
