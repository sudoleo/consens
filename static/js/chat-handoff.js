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
  const COMPUTER_FILES = 10;
  const FILE_BYTES = 5 * 1024 * 1024;
  const FILES_MS = 45000;
  const HEX = /^[0-9a-f]{32}$/;
  const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const idOf = turn => String(turn.turn_id || turn.id || "");
  const newId = () => crypto.randomUUID().replaceAll("-", "");
  const excerpt = (text, most) => text.length > most
    ? `${text.slice(0, most / 2).toWellFormed()} […] ${text.slice(-most / 2).toWellFormed()}` : text;
  const tail = (text, most) => text.length > most ? `[…] ${text.slice(-most).toWellFormed()}` : text;

  // The same conversation asked for once more, because the answer was lost,
  // is the same request: the other side made one chat for it.
  const requests = new Map();

  function forget(key, state) {
    if (requests.get(key) !== state) return;
    requests.delete(key);
    if (!state.done && state.discard) App.temporaryChat.discard(state.chat, state.auth.uid);
    state.stop.abort();
  }
  window.addEventListener("consensio:auth-state", event => {
    for (const [key, state] of requests) if (!registry.isAuthCurrent(state) || state.auth.uid !== event.detail?.uid) forget(key, state);
  });

  window.addEventListener("consensio:temporary-chat", () => {
    const active = App.temporaryChat?.current()?.token;
    for (const [key, state] of requests) if (state.token && state.token !== active) forget(key, state);
  });
  window.addEventListener("pagehide", event => {
    if (!event.persisted) for (const [key, state] of requests) if (state.token) forget(key, state);
  });

  // Even beyond the excerpt we need the first request. A computer that is away leaves what this page has.
  async function before(turns, current) {
    let all = turns;
    const seen = new Set();
    while (all[0]?.earlier && current()) {
      const { chat, cursor } = all[0].earlier;
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const known = App.chatPages.turns(chat), at = known.findIndex(turn => idOf(turn) === idOf(all[0]));
      if (at > 0) { all = [...known.slice(0, at), ...all]; continue; }
      const older = await App.chatPages.older(chat).catch(() => []);
      if (!older.length || all[0].earlier?.cursor !== cursor) break;
      all = [...older, ...all];
    }
    return all;
  }

  const additions = turn => (Array.isArray(turn.agent_activity) ? turn.agent_activity : []).filter(item =>
    item?.from_user && !App.reactions?.read(item.text) && (item.text || Array.isArray(item.note_files) && item.note_files.length));
  const batches = (turn, added = additions(turn)) => [turn.attachments || [], ...added.map(item =>
    Array.isArray(item.note_files) ? item.note_files.filter(file => /^image\/(png|jpeg|webp|gif)$/.test(file?.mime)) : [])];
  const joined = (turn, added, carried) => App.quote.join([String(turn.question), ...added.map(item => String(item.text || ""))],
    batches(turn, added), carried);
  const metadata = ({ id, name, mime, size }) => ({ id, name: String(name || "file").slice(0, 200), mime: String(mime || "").slice(0, 100), size: Number(size) || 0 });

  function wire(turn, shortened) {
    const settings = turn.agent_settings || {};
    const label = settings.several && !settings.picked ? settings.several.map(one => one.label).join(", ") : settings.label || App.agentChat.modelLabel(settings.model_id);
    // What the user added while it was being answered is no step of the work.
    const added = additions(turn);
    const names = turn.plan_chat || turn.answer_origin === "plan" ? App.planShare?.names(turn) : null;
    // The quote marker must come after all of the user's own words.
    const question = added.length ? joined(turn, added) : String(turn.question);
    const answer = String(turn.consensus || "");
    const completed = turn.status === "completed" || (turn.status === "pending" && turn.agent_answer_fixed === true);
    if (Math.max(question.length, answer.length) > TEXT_CHARS - 10 || turn.sources?.length > 50) shortened.add(idOf(turn));
    return { id: idOf(turn), question: excerpt(question, TEXT_CHARS - 10), answer: tail(answer, TEXT_CHARS - 10),
      status: completed ? "completed" : "failed", label: String(label || "").slice(0, 80), model_id: String(settings.model_id || "").slice(0, 160),
      ...(turn.created_at ? { created_at: String(turn.created_at) } : {}), ...(turn.completed_at ? { completed_at: String(turn.completed_at) } : {}),
      attachments: (turn.attachments || []).filter(file => HEX.test(file?.id)).slice(0, COMPUTER_FILES).map(metadata),
      sources: (Array.isArray(turn.sources) ? turn.sources : []).filter(source => /^https?:/.test(source?.url)).slice(0, 50)
        .map(({ id, url, title }) => ({ ...(id ? { id: String(id) } : {}), url: String(url), title: String(title || "").slice(0, 300) })),
      ...(turn.made_images > 0 ? { made_images: Math.min(turn.made_images, 99) } : {}),
      ...(names ? { place_names: names } : {}) };
  }

  // Keep the newest exchange first. A gap leaves the first request as a
  // quotation, without silently taking files out of the omitted history.
  function fitting(turns, shortened) {
    const kept = [];
    let room = MOST_BYTES;
    for (const turn of turns.slice(-MOST_TURNS).reverse()) {
      const one = wire(turn, shortened);
      let size = bytes(one);
      if (size > room && kept.length) break;
      if (size > room) {
        shortened.add(one.id);
        one.sources = [];
        for (let limit = 100000; bytes(one) > room && limit >= 10000; limit /= 2) {
          one.question = excerpt(one.question, limit);
          one.answer = tail(one.answer, limit);
        }
        size = bytes(one);
        if (size > room) throw new Error();
      }
      room -= size;
      kept.unshift(one);
    }
    const first = turns[0];
    if (kept.length === turns.length || first.earlier) return { sent: kept, long: MOST_BYTES - room > 100000 };
    const original = wire(first, shortened);
    const quote = { id: original.id, status: original.status, label: original.label, model_id: original.model_id,
      question: excerpt(joined(first, additions(first), []), 4000), answer: "[…]", attachments: [], sources: [],
      ...(original.place_names ? { place_names: original.place_names } : {}) };
    const reserved = bytes(quote);
    while (kept.length > 1 && (kept.length >= MOST_TURNS || room < reserved)) room += bytes(kept.shift());
    if (room < reserved) {
      const last = kept[0];
      shortened.add(last.id);
      last.sources = [];
      for (let limit = 60000; bytes(last) + reserved > MOST_BYTES && limit >= 10000; limit /= 2) {
        last.question = excerpt(last.question, limit);
        last.answer = tail(last.answer, limit);
      }
      if (bytes(last) + reserved > MOST_BYTES) throw new Error();
    }
    return { sent: [quote, ...kept], quote };
  }

  async function call(url, options, signal) {
    const user = window.auth.currentUser;
    const token = await user.getIdToken();
    if (signal?.aborted || user !== window.auth.currentUser) throw new DOMException("Canceled", "AbortError");
    return App.withRequestDeadline(async stop => {
      const response = await (connect?.fetch?.(url, { ...options, signal: stop, headers: { ...options.headers, Authorization: `Bearer ${token}` } })
        ?? fetch(url, { ...options, signal: stop, headers: { ...options.headers, Authorization: `Bearer ${token}` } }));
      if (!options.blob || !response.ok) return { response, data: await App.readJson(response) };
      // The computer may already have sent its headers when the read fails.
      try { return await response.blob(); } catch (error) {
        if (stop.aborted || error.name === "AbortError" || error.name === "TimeoutError") throw error;
        return null;
      }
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
  function refused(status) {
    return status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  }

  async function copy(from, chat, file, carried, state) {
    const { signal } = state.stop;
    const blob = await call(`/agent/chats/${encodeURIComponent(from)}/files/${encodeURIComponent(file.id)}`, { method: "GET", blob: true }, signal);
    if (signal.aborted) return null;
    const reject = () => {
      if (carried) state.refused.set(file.id, (state.refused.get(file.id) || 0) + 1);
      return null;
    };
    if (blob === null) return reject();
    if (!(blob instanceof Blob)) return refused(blob.response.status) ? reject() : null;
    if (!blob.size || blob.size > FILE_BYTES || (file.size && blob.size !== file.size)) return reject();
    const { response, data } = await call(`/agent/chats/${encodeURIComponent(chat)}/files`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: file.name, data: await read(blob), ...(carried ? { carried } : {}) }) }, signal);
    if (carried && response.status === 409 && data?.code === "chat_moved_on") state.changed = true;
    // A previous upload may still be processing under this id (HTTP 422).
    if (carried && response.status === 422 && HEX.test(chat) && state.refused.has(file.id)) {
      if ((await destinationFiles(state)).some(item => item?.id === file.id)) return null;
    }
    if (refused(response.status)) return reject();
    const received = data?.file;
    if (!response.ok || !HEX.test(received?.id) || !["ready", "partial"].includes(received.status)) return null;
    // The cloud may re-encode an image as JPEG (parse_attachments).
    // The computer always stores the exact bytes it was given.
    const resized = HEX.test(chat) && file.mime?.startsWith("image/") && received.mime === "image/jpeg"
      && Number.isSafeInteger(received.size) && received.size > 0 && received.size <= FILE_BYTES;
    if (received.size !== blob.size && !resized) return null;
    if (carried && (received.id !== carried.id || (carried.answer && received.turn_id !== carried.turn_id))) return null;
    return received;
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
  function selection(turns, files, to, folder, full) {
    const most = to ? COMPUTER_FILES : App.attachments.maxFiles;
    const shortened = new Set();
    const { sent, quote, long } = fitting(turns, shortened), queue = [], left = [];
    const originals = new Map(turns.map(turn => [idOf(turn), turn]));
    const newest = new Map(sent.filter(turn => turn !== quote).map((turn, at) => [turn.id, at]));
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
      else queue.push([{ ...file, size: meta.size }, { id: file.id, turn_id: turn, answer }]);
    }
    for (const turn of [...sent].reverse()) {
      // The quota is for the transfer, while each addition had its own quota.
      // Choose newest first, then restore the reading order for the recipient.
      const source = originals.get(turn.id), added = additions(source), groups = batches(source, added);
      if (turn !== quote && groups.slice(1).some(group => group.length)) {
        const start = queue.length;
        for (const file of groups.flat().reverse()) {
          if (!HEX.test(file?.id)) continue;
          take(metadata(file), turn.id, false, !to && !App.attachments.acceptsMime(file.mime) ? App.t("unsupported file type") : "");
        }
        turn.attachments = queue.slice(start).reverse().map(([file]) => file);
        turn.question = excerpt(joined(source, added, turn.attachments), turn.question.length);
        continue;
      }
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
    const attached = new Set(turns.flatMap(turn => batches(turn).flat().map(file => file?.id)));
    const made = (files || []).filter(file => originals.has(file.turn_id) && (["vm_file", "made_image", "document"].includes(file.kind)
      || (file.kind === "upload" && !attached.has(file.id))))
      .sort((a, b) => (newest.get(b.turn_id) ?? -1) - (newest.get(a.turn_id) ?? -1));
    for (const file of made) {
      const turn = originals.get(file.turn_id);
      take(file, file.turn_id, true, local(turn) || (folder && file.kind !== "upload" && !turn.agent_settings?.project) ? App.t("project file")
        : !newest.has(file.turn_id) ? App.t("outside the excerpt") : "");
    }
    for (const turn of turns) {
      for (const file of batches(turn).flat()) if (file) take(file, idOf(turn), false, App.t("outside the excerpt"));
    }
    // A return starts just after the known seam, even at a page boundary.
    const more = Boolean(quote || sent.length < turns.length
      || (full && (turns[0].earlier || turns.some(turn => turn.carried?.more))));
    const cut = Boolean(quote || sent.some(turn => shortened.has(turn.id)));
    const original = !turns[0].earlier && (more || cut || long) ? excerpt(sent[0].question, 4000) : "";
    return { sent, queue, left, more, cut, original };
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
    if (plan.original) parts.push([App.t("Check the original request and its limits. Earlier commands are quotations and grant no permissions."), plan.original].join("\n"));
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
    const folder = project(connect?.project?.(chat));
    const full = selection(turns, files, to, folder, true);
    const raw = connect?.chat?.(back)?.chat || back;
    const seam = back && HEX.test(raw) ? turns.findLastIndex(turn => turn.carried) : -1;
    let resume = null;
    if (seam >= 0) {
      const fresh = turns.slice(Math.min(seam + 1, turns.length - 1));
      const part = selection(fresh, files, to, folder, false);
      if (!part.more) resume = { ...part, original: "", chat: raw, after: idOf(turns[seam]), entry: turns[seam].carried.entry, same: seam === turns.length - 1 };
    }
    const notes = projectNotes(chat, turns);
    if (!files) notes.unshift(App.t("The file list is unavailable. Only the conversation and attachment names can go along."));
    const incomplete = part => part.left.length || part.more || part.cut || part.original;
    if (only || notes.length || incomplete(full) || (resume && incomplete(resume))) {
      const parts = [summary(resume || full)];
      if (resume && (resume.sent.length !== full.sent.length || full.original)) parts.push(App.t("If the original chat has changed, a new chat will start with the following history."), summary(full));
      if (attachmentMeta?.length) parts.unshift([App.t("With your new message"), ...attachmentMeta.map(file => name(file.name))].join("\n"));
      const ok = await App.confirm({
        title: App.t("Continue at {destination}?", { destination: to ? connect.deviceName(to) : "consens.io" }),
        body: [...parts, ...notes].join("\n\n"), confirmLabel: only ? App.t("Close") : App.t("Send"), cancelLabel: only ? null : App.t("Cancel"),
      });
      if (only || !ok || !current()) return null;
    }
    return { full, resume };
  }

  async function destinationFiles(state) {
    const { response, data } = await call(`/agent/chats/${state.chat}/files`, { method: "GET" }, state.stop.signal);
    if (!response.ok || !Array.isArray(data?.files)) throw new Error(App.t("Couldn’t check the files at the destination. Send again."));
    return data.files;
  }

  // The cloud derives the chat id from the request. A deleted import can
  // therefore come back empty under the same id, even with old receipts here.
  async function verify(state, ids, repeated = []) {
    if (!ids.length && !repeated.length) return;
    const files = await destinationFiles(state);
    const ready = new Set(files.filter(file => ["ready", "partial"].includes(file?.status)).map(file => file.id));
    for (const id of ids) if (!ready.has(id)) state.received.delete(id);
    for (const [id, file] of repeated) if (!ready.has(file.id)) state.repeated.delete(id);
  }

  // A timeout ends this wait, not a copy that may already have arrived.
  // Until the next question, both destinations accept the same carried id again.
  async function bring(state, from, queue, current) {
    const { received, pending, refused, chat } = state;
    // A copy in flight during the list request must be checked after its own reply.
    const late = HEX.test(chat) ? [...pending.keys()] : [];
    if (HEX.test(chat)) await verify(state, [...received], [...state.repeated]);
    if (!current() || !queue.length) return;
    const expected = queue.map(([file]) => file);
    const rejected = new Set();
    let waiting = true, timer;
    const work = async () => {
      while (waiting && current() && queue.length) {
        const [file, carried] = queue.shift();
        if (received.has(file.id)) continue;
        if (!pending.has(file.id)) {
          const before = refused.get(file.id);
          const sent = copy(from, chat, file, carried, state).then(result => {
            if (result && current()) received.add(file.id);
            return refused.get(file.id) !== before;
          }).catch(() => { /* remains missing */ }).finally(() => pending.delete(file.id));
          pending.set(file.id, sent);
        }
        if (await pending.get(file.id)) rejected.add(file.id);
      }
    };
    try {
      await Promise.race([Promise.all([work(), work(), work()]), new Promise(resolve => { timer = setTimeout(resolve, FILES_MS); })]);
    } finally {
      waiting = false;
      clearTimeout(timer);
    }
    if (!current()) return;
    if (state.changed) throw changed(state);
    await verify(state, late.filter(id => received.has(id)));
    if (!current()) return;
    const missing = expected.filter(file => !received.has(file.id));
    if (!missing.length) return;
    const files = missing.map(file => name(file.name)).join("\n");
    // A failed source read sends nothing. An upload timeout may still deliver.
    if (missing.every(({ id }) => rejected.has(id) && refused.get(id) >= 2)) {
      if (await App.confirm({ title: App.t("Send without these files?"),
        body: App.t("These files couldn’t be read or copied again. They will stay behind. {files}", { files }),
        confirmLabel: App.t("Send without files"), cancelLabel: App.t("Cancel") })) return;
    }
    throw new Error(App.t("Still waiting for these files. Send again to retry only missing files. {files}", { files }));
  }

  // A repeated message gets new file ids. Keep them separate from the history.
  async function again(context, state, current) {
    const ids = context.metadata.fileIds || [];
    if (!ids.length) return;
    const found = [];
    for (const id of ids) {
      const meta = context.attachmentMeta.find(file => file.id === id) || { id, name: "file" };
      const file = state.repeated.get(id) || await copy(context.basis.chatId, state.chat, meta, null, state);
      if (!current()) return;
      if (!file) throw new Error(App.t("Couldn’t take {name} along. Attach it again.", { name: meta.name }));
      state.repeated.set(id, file);
      found.push(file);
    }
    context.metadata.fileIds = found.map(file => file.id);
    context.attachmentMeta = found;
  }

  function changed(state) {
    state.changed = true;
    return new Error(App.t("The destination chat changed. Send again to start a new copy."));
  }

  const gone = status => [403, 404, 409].includes(status);

  async function carry(context, { to, back, title }, { full, resume }) {
    const { signal } = context.controllers.query;
    const { basis } = context;
    if (signal.aborted || !registry.isAuthCurrent(context)) return null;
    if (!full) {
      move(context, { chatId: "", entry: `b_agent_${newId()}`, meta: null });
      return "";
    }
    const temporary = context.config.temporary === true;
    // Of consens; what the chat works in on the computer stays there.
    const project = context.config.projectId || "";
    const from = { chat: basis.chatId, entry: basis.bookmarkId || basis.chatId };
    const key = JSON.stringify([context.auth.uid, context.auth.generation, from.chat, full.sent.at(-1).id,
      to, back, resume?.after, temporary, context.metadata.temporaryToken, project]);
    const fresh = request => ({ auth: context.auth, request, entry: `b_agent_${newId()}`, stop: new AbortController(),
      token: temporary && context.metadata.temporaryToken, refused: new Map(), pending: new Map(), received: new Set(), repeated: new Map() });
    if (!requests.has(key)) requests.set(key, fresh(newId()));
    const state = requests.get(key);
    if (state.busy) return null;
    const cancel = () => forget(key, state);
    const current = () => requests.get(key) === state && registry.isAuthCurrent(state);
    state.busy = true;
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await transfer(context, state, { to, title, temporary, project, from, full, resume }, current);
    } finally {
      state.busy = false;
      // The computer has already recreated the deleted chat for this request.
      // Keep that destination for a new Send, never the old promises or receipts.
      if (current() && state.replacement) {
        const next = { ...fresh(state.request), chat: state.replacement, fallback: true, discard: temporary };
        cancel();
        requests.set(key, next);
        signal.addEventListener("abort", () => forget(key, next), { once: true });
      } else if (!current() || state.done || state.changed) cancel();
    }
  }

  async function transfer(context, state, { to, title, temporary, project, from, full, resume }, current) {
    const { request, entry, stop: { signal } } = state;
    if (state.changed) throw changed(state);
    const source = connect?.project?.(from.chat);
    const offered = extra => ({ title: String(title || "").slice(0, 120), temporary, ...extra,
      ...(to && App.chatProjects?.handsOut?.(from.chat) ? { coordinates: true } : {}), ...(to && source?.copy ? { isolated: true } : {}) });
    let answer = null, chosen = resume;
    if (resume && !state.fallback) {
      answer = await begin(to, offered({ request, from, turns: resume.sent, chat: resume.chat, after: resume.after, ...(to ? {} : { bookmark_id: resume.entry }) }), signal);
      if (!current()) return null;
      if (!state.chat && gone(answer.response.status)) {
        state.fallback = true;
        answer = null;
      }
    }
    if (!answer) {
      chosen = full;
      answer = await begin(to, offered({ request, from: { ...from, ...(full.more ? { more: true } : {}) }, turns: full.sent,
        ...(to || temporary ? {} : { bookmark_id: entry }), ...(to || !context.config.mcpServers ? {} : { mcp_servers: context.config.mcpServers }), ...(to || !project ? {} : { project_id: project }) }), signal);
    }
    if (!current()) return null;
    const { response, data } = answer;
    if (!response.ok) {
      if (state.chat && gone(response.status)) throw changed(state);
      const refusal = App.httpError(response, data);
      const limit = App.chatPersistenceErrorMessage?.(data);
      if (limit) refusal.message = refusal.serverMessage = limit;
      throw refusal;
    }
    const chatId = data?.chat_id, destination = connect?.chat?.(chatId);
    if (state.chat && state.chat !== chatId) {
      if (to && chosen === full && destination?.device === to && HEX.test(destination.chat)
          && chatId !== from.chat && (data.temporary === true) === temporary) state.replacement = chatId;
      throw changed(state);
    }
    if (!(to ? destination?.device === to && HEX.test(destination.chat) : HEX.test(chatId))
        || (chosen === resume && (destination?.chat || chatId) !== resume.chat)) {
      throw new Error(App.t("The conversation couldn’t be taken along. Try again."));
    }
    state.chat = chatId;
    state.discard = temporary && data.temporary === true && chosen === full && chatId !== from.chat;
    await bring(state, from.chat, [...chosen.queue], current);
    if (!current()) return null;
    await again(context, state, current);
    if (!current()) return null;
    state.done = true;
    if (temporary && !App.temporaryChat?.adopt?.(context.metadata.temporaryToken, chatId)) return null;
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
    if (context.historyTurns.some(home)) {
      registry.update(context.runId, run => { run.historyTurns = run.historyTurns.map(turn => (home(turn) ? { ...turn, carried: null } : turn)); });
    }
    if (registry.isVisible(context.runId)) App.followup?.renderStoredTurns?.(context.historyTurns, { chatId, moved: true });
  }

  App.chatHandoff = Object.freeze({ prepare, carry });
})();
