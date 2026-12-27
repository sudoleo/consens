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
//   carry(context, { to, back, title })  resolves to the chat the message goes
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
  async function before(turns) {
    let all = turns;
    while (all.length < MOST_TURNS && all[0]?.earlier) {
      const { chat, cursor } = all[0].earlier;
      const known = App.chatPages.turns(chat), at = known.findIndex(turn => idOf(turn) === idOf(all[0]));
      if (at > 0) { all = [...known.slice(0, at), ...all]; continue; }
      const older = await App.chatPages.older(chat).catch(() => []);
      if (!older.length || all[0].earlier?.cursor !== cursor) break;
      all = [...older, ...all];
    }
    return all;
  }

  function wire(turn) {
    const settings = turn.agent_settings || {};
    const label = settings.several && !settings.picked ? settings.several.map(one => one.label).join(", ") : settings.label || App.agentChat.modelLabel(settings.model_id);
    // What the user added while it was being answered is no step of the work.
    const added = (Array.isArray(turn.agent_activity) ? turn.agent_activity : []).filter(item => item?.from_user && item.text).map(item => String(item.text));
    const names = turn.plan_chat || turn.answer_origin === "plan" ? App.planShare?.names(turn) : null;
    return { id: idOf(turn), question: cut([String(turn.question), ...added].join("\n\n"), TEXT_CHARS - 10), answer: cut(String(turn.consensus || ""), TEXT_CHARS - 10),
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
  function fitting(turns) {
    const kept = [];
    let room = MOST_BYTES;
    for (const turn of turns.slice(-MOST_TURNS).reverse()) {
      const one = wire(turn);
      room -= bytes(one);
      if (room < 0 && kept.length) break;
      // One message alone can be larger than all that goes over the line.
      if (room < 0) { one.answer = cut(one.answer, 100000); one.question = cut(one.question, 100000); one.sources = []; }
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

  // What does not arrive stays in the conversation as its name.
  async function bring(from, chat, sent, turns, most, signal) {
    const wanted = [...sent].reverse().flatMap(turn => turn.attachments.map(file => [file, { id: file.id, turn_id: turn.id, answer: false }]));
    const list = await call(`/agent/chats/${encodeURIComponent(from)}/files`, { method: "GET" }, signal).catch(() => null);
    const made = (list?.response?.ok && Array.isArray(list.data?.files) ? list.data.files : [])
      .filter(file => ["vm_file", "made_image", "document"].includes(file.kind) && ["ready", "partial"].includes(file.status) && file.size <= FILE_BYTES);
    const newest = new Map(sent.map((turn, at) => [turn.id, at]));
    // A project's files stay on the computer (docs/connect.md).
    const own = turn => !["folder", "all"].includes(turn?.agent_settings?.project?.access);
    const results = made.filter(file => newest.has(file.turn_id) && own(turns.find(turn => idOf(turn) === file.turn_id)))
      .sort((a, b) => newest.get(b.turn_id) - newest.get(a.turn_id)).map(file => [file, { id: file.id, turn_id: file.turn_id, answer: true }]);
    const queue = [...wanted, ...results].slice(0, most);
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

  async function carry(context, { to, back, title }) {
    const { signal } = context.controllers.query;
    const { basis } = context;
    const asked = () => !signal.aborted && registry.isAuthCurrent(context);
    let turns = await before(context.historyTurns);
    if (!asked()) return null;
    // The destination sees only the conversation, without local failure
    // codes. A question that was never dispatched must not travel with it.
    turns = turns.filter(turn => HEX.test(idOf(turn)) && String(turn.question || "").trim()
      && !turn.withheld && turn.error_code !== "checkout_changed" && turn.agent_failure?.code !== "checkout_changed");
    if (!turns.length) {
      move(context, { chatId: "", entry: `b_agent_${newId()}`, meta: null });
      return "";
    }

    // For the names below. Without them more is taken out when such an answer is shared.
    await App.later?.load("share", { quiet: true });
    if (!asked()) return null;
    const temporary = context.config.temporary === true;
    // Of consens; what the chat works in on the computer stays there.
    const project = context.config.projectId || "";
    const from = { chat: basis.chatId, entry: basis.bookmarkId || basis.chatId };
    const key = JSON.stringify([context.auth?.uid, from.chat, idOf(turns.at(-1)), to]);
    if (!requests.has(key)) requests.set(key, { request: newId(), entry: `b_agent_${newId()}` });
    const { request, entry } = requests.get(key);
    const raw = connect?.chat?.(back)?.chat || back;
    // Where it was carried from last. Of the newest turn the page already says that it goes on elsewhere (agent-chat.js send).
    const mark = turn => ([...basis.historyTurns, basis.currentTurn || {}].find(one => idOf(one) === idOf(turn)) || turn).carried;
    const seam = back ? turns.findLastIndex(mark) : -1;
    const offered = extra => ({ title: String(title || "").slice(0, 120), temporary, ...extra });
    let answer = null, sent = [], same = "", began = false;
    // Back where it came from: only what is new there, if nothing happened there since. Where nothing is, the last one says so.
    if (seam >= 0 && HEX.test(raw)) {
      const fresh = turns.slice(Math.min(seam + 1, turns.length - 1));
      sent = fitting(fresh);
      if (sent.length === fresh.length) {
        answer = await begin(to, offered({ request, from, turns: sent, chat: raw, after: idOf(turns[seam]), ...(to ? {} : { bookmark_id: mark(turns[seam]).entry }) }), signal);
        if (gone(answer.response.status)) answer = null;
        else if (seam === turns.length - 1) same = idOf(turns[seam]);
      }
    }
    if (!answer) {
      began = true;
      sent = fitting(turns);
      const more = sent.length < turns.length || Boolean(turns[0].earlier);
      answer = await begin(to, offered({ request, from: { ...from, ...(more ? { more } : {}) }, turns: sent,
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
    await bring(basis.chatId, chatId, sent, turns, to ? MOST_FILES.computer : MOST_FILES.here, signal);
    if (!asked()) return null;
    await again(context, basis.chatId, chatId, signal);
    if (!asked()) return null;
    if (temporary && !App.temporaryChat?.adopt?.(context.metadata.temporaryToken, chatId)) return null;
    requests.delete(key);
    const meta = temporary ? null : data.bookmark_meta;
    move(context, { chatId, entry: meta?.id || (to ? chatId : entry), meta: meta || null, same });
    if (to && began && project) App.chatProjects?.join(chatId, project);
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

  App.chatHandoff = Object.freeze({ carry });
})();
