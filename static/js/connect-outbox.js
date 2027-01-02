// =====================================================================
// connect-outbox.js
// App.connectOutbox: a message that cannot go out right now, because this
// browser has no network, the chat's computer is away or a stopped answer
// is still finishing. It waits in this
// browser (App.deviceStore), stands over the field where it can be changed or
// taken back, and goes out once: as soon as the way is free and this page is
// open. It is the same for chats at consens and on the user's computer.
//
// Once, because
// - only the page that holds the record's lease sends it, and holding it is one
//   step for every tab (deviceStore change()). What a page last drew counts for
//   nothing there: another tab may have been refused or taken it back since;
// - it keeps its client_request_id, and nobody begins the same one twice
//   (docs/connect.md). `tried` marks a message that may have arrived: it is
//   asked for first, and cannot be changed any more.
//
// It also outlives a session that ended without a logout (device-store.js).
// It is its account's alone: whatever is waited for while it goes out, nothing
// of it is shown, kept or passed on once that session is over (holds).
//
// A message older than a day stays as a draft: nothing old starts by itself.
// It goes out with the same rules as any other: the user's consent, this
// browser's signature, and never more access than the chat has by then.
//
// `after` marks one that waits for a stopped answer (its request, or true): a
// matter of seconds. It goes out as soon as that has ended, and where it takes
// too long its words return to the field and say why.
//
// One message waits per chat, and what is sent after it joins it, as long as it
// goes to the same model on the same computer, with the same access. One that no
// longer goes by itself is not woken by that: its words return to the field.
// Nothing can join one that may have arrived: what is sent after that waits
// behind it (`next`) as a message of its own, and is the one that waits once
// the first has arrived or was taken back.
//
// Every new chat waits under a key of its own: two that are begun without network
// are two, in one tab or in several. What is written after a first message belongs
// to it until another conversation is on the page.
//
// Exports: window.App.connectOutbox
//   offline()             whether this browser knows that it has no network
//   takes(pick, chatId)   whether a message would wait here
//   put(chatId, message)  true once it is stored, null where one waits that goes
//                         another way; "" is a new chat
//   stay(id)              the first message `id`, sent as a run before, is still the
//                         conversation on the page
//   waiting(chatId)       [{key, text, label, …}] for the rows; "" are all new chats
//   draw(waiting)         the row (agent-chat.js renderQueue)
//   drop(bookmark)        its chat was deleted here
//   gone(chatId)          its chat is no longer on the computer
//   begins(projectId)     a first message waits that begins this project
//   apart(projectId)      the project was deleted: that message goes out as a chat of its own
//   moved(chatId, entry)  the conversation goes on in the chat `entry`
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect } = App;
  if (!connect || !App.deviceStore) return;
  // Five 5 MiB files take just under 35 million base64 characters before metadata.
  const store = App.deviceStore.area("outbox", { most: 10, days: 7, chars: 40000000, strict: true, aside: true });
  const FRESH_MS = 24 * 60 * 60 * 1000;
  const LEASE_MS = 30000;
  // Nothing says when a line that only looked alive works again. For the two minutes that a tunnel
  // or a lift takes, nobody waits longer than three seconds once it does.
  const RETRY_MS = [1000, 2000, ...Array(40).fill(3000), 10000, 20000, 30000, 60000];
  // Without a way out an attempt is over at once. Its "Sending…" would only
  // flicker, and the buttons beside it with it.
  const SENDING_AFTER_MS = 600;
  const FOLLOW_MS = 5000;
  // For the end of a stopped answer.
  const AFTER_RETRY_MS = 1000;
  const AFTER_MOST_MS = 30000;
  // Past every frame: only whether it has ended is asked.
  const AFTER_ALL = 1000000;
  // A first message waits under this and its own id; one key held all of them in earlier versions.
  const NEW = "new";
  const isNew = id => id === NEW || id.startsWith(`${NEW}:`);
  const RANK = ["own", "folder", "all"];
  const tab = crypto.randomUUID?.() || `${Date.now()}${Math.random()}`;
  const t = (text, vars) => App.t(text, vars);

  // chat id -> what its row needs; the files stay in the store. `owner`: whose they are.
  let rows = new Map(), owner = null;
  let running = false, again = false, refreshed = false;
  let timer = 0, slow = 0, tries = 0;
  // Taken back during an attempt: gone as soon as that one brought nothing.
  const takenBack = new Set();
  // {key, at}: the new chat on the page has a message that waits, since that choice of a view.
  let begunHere = null;
  const view = () => App.runRegistry?.intent?.();

  const onPlan = item => String(item.model_id || "").startsWith("plan:");
  const offline = () => navigator.onLine === false;
  const deviceOf = row => connect.devices().find(item => item.id === row.pick.device_id) || null;
  const leased = item => item.lease > Date.now();
  const late = item => Date.now() - item.at >= FRESH_MS;
  // On a switch the store knows the next account a moment before connect does.
  const who = () => { const uid = App.deviceStore.account(); return !connect.user() || connect.user() === uid ? uid : ""; };
  // A message is its account's, and of the session it was sent in: after every
  // wait it is asked anew whether that one still stands here (holds).
  const session = () => { const uid = who(); return uid ? { uid, generation: App.authState?.generation } : null; };
  const holds = whose => Boolean(whose) && whose.uid === who() && whose.generation === App.authState?.generation;
  const rowOf = id => (holds(owner) ? rows.get(id) : undefined);
  // What is on its way for a session that is over is cut off.
  const lines = new Set();
  const redraw = () => App.agentChat?.syncComposer?.();

  // The other tabs draw what this one did, and show the answer where the chat is open.
  let channel = null;
  try { channel = new BroadcastChannel("consens-outbox"); } catch (_) { /* each tab for itself */ }
  if (channel) channel.onmessage = async ({ data }) => {
    if (!data?.uid || data.uid !== who()) return;
    if (data.arrived) show(data.arrived);
    await load();
    if ([...rows.values()].some(row => row.moved && row.mover === tab)) run();
  };
  const tell = (arrived = null) => channel?.postMessage({ uid: who(), ...(arrived ? { arrived } : {}) });

  async function load() {
    const whose = session();
    if (!whose) return;
    const all = await store.all();
    if (!holds(whose)) return;
    const had = rows.size, before = holds(owner) ? rows : new Map(), now = Date.now();
    // Since when it is under way. What this page finds so has been for a while.
    const since = (id, item) => (!leased({ lease: item.lease || 0 }) ? 0 : before.get(id)?.id === item.id ? before.get(id).since || now : 1);
    owner = whose;
    rows = new Map(all.filter(([id, item]) => (onPlan(item) ? connect.allowed().length && (isNew(id) || connect.chat(id)) : item.body)).map(([id, item]) => [id,
      { id: item.id, text: item.text, files: item.files.length, at: item.at, tried: item.tried === true, lease: item.lease || 0, since: since(id, item), locked: item.locked, stopped: item.stopped || "",
        plan: onPlan(item), bookmark: item.body?.bookmark_id || id, answers: [...(item.answers || []), ...(item.next?.answers || [])], busy: item.busy === true, after: item.after || "",
        next: item.next ? { id: item.next.id, text: item.next.text, files: item.next.files.length, tried: item.next.tried === true } : null,
        project: item.begins || null, moved: item.moved || "", mover: item.mover || "", moved_at: item.moved_at || 0,
        pick: { model_id: item.model_id, device_id: onPlan(item) ? connect.chat(id)?.device || item.device || "" : "" } }]));
    App.chatProjects?.awaited([...rows.values()].map(row => row.project).filter(Boolean));
    if (had || rows.size) redraw();
    clearTimeout(slow);
    if ([...rows.values()].some(row => row.since && now - row.since < SENDING_AFTER_MS)) slow = setTimeout(redraw, SENDING_AFTER_MS + 20);
  }

  // One step in the store, then in every tab. `work` gets the item that waits;
  // resolves to it, null if nothing changed or that session is over.
  // Removed, it makes room for what waits behind it; `all`: that goes with it.
  const there = (work, whose) => old => (old && holds(whose) ? work(old) : undefined);
  const upNext = old => (old.next ? { ...old.next, ...(old.moved ? { moved: old.moved, mover: old.mover, moved_at: old.moved_at } : {}) } : null);
  const joined = (one, two) => ({ text: App.quote?.join?.([one.text, two.text], [one.files, two.files]) ?? [one.text, two.text].join("\n\n"),
    files: [...one.files, ...two.files], spoken: [...(one.spoken || []), ...(two.spoken || [])],
    answers: one.answers || two.answers ? [...(one.answers || []), ...(two.answers || [])] : undefined });
  const whole = ({ next, ...item }) => (next ? { ...item, ...joined(item, next) } : item);
  async function change(id, work, whose = session(), { all = false } = {}) {
    if (!holds(whose)) return null;
    const done = await store.change(id, there(old => {
      const made = work(old);
      return made === null && !all ? upNext(old) : made;
    }, whose));
    if (done && holds(whose)) await load();
    if (done && holds(whose)) tell();
    return holds(whose) ? done?.before || null : null;
  }

  // --- Writing one ------------------------------------------------------------------

  // A new chat on a computer that is away does not wait: which one is better is
  // still the user's choice. Without network nothing else would go out either.
  function takes(pick, chatId) {
    if ((window.pendingAttachments || []).some(file => file.origin) || (!chatId && App.temporaryChat?.armed?.())) return false;
    // What is written next must not overtake it.
    const before = rowOf(chatId || (begunHere && begunHere.at === view() ? begunHere.key : ""));
    if (before && !before.stopped && !before.moved && before.plan === onPlan(pick || {})
      && (before.tried || leased(before) || (chatId && before.after))) return true;
    if (!onPlan(pick || {})) return offline();
    const found = connect.entry(pick);
    if (!found || App.connectSeveral?.on?.() || connect.isTemporary(chatId)) return false;
    return chatId ? connect.chat(chatId)?.device === found.device_id && (found.reason === "offline" || offline()) : offline() && found.available;
  }

  // Whether two messages go the same way. What was chosen for the first holds for its words:
  // they never reach a model, a computer or files that only the second one is for.
  function alike(one, two) {
    const level = ({ project: p, coordinates }) => JSON.stringify([p?.access, p?.id, p?.auto, p?.follow_auto, p?.consent, !!coordinates]);
    // A joined message has one request body. The second choice would also
    // change who checks the first message and which tools it may use.
    const options = ({ body = {}, check, servers = body?.new_chat?.mcp_servers }) => JSON.stringify([
      check,
      body.reviewers, Object.entries(body.comparison_models || {}).sort(([a], [b]) => a.localeCompare(b)),
      body.reviewer_instructions, body.findings_to_agent === true, body.suggest_next === true,
      body.replaces, body.timezone, servers && [...servers].sort()
    ]);
    return options(one) === options(two)
      && ["model_id", "device", "sign_in", "project_id"].every(key => (one[key] || "") === (two[key] || ""))
      && (one.reasoning_effort || "default") === (two.reasoning_effort || "default")
      && level(one) === level(two)
      // A chat that is to work in a copy does so with every message.
      && (one.own_copy === true || two.own_copy !== true) && (!two.base || one.base === two.base);
  }

  // `message`: {id?, text, files, model_id, reasoning_effort, timezone, tried?} and
  //   on a plan   project, own_copy, base, auto_workspace, for a new chat `device`
  //   at consens  body: the rest of what POST /agent gets
  //   a new chat  title, project_id, servers (its own tools), chat (made already)
  async function put(chatId, message, { separate = false, refused } = {}) {
    const whose = session();
    // One with an id was sent as a run of its own already.
    const more = !chatId && !message.id && begunHere && begunHere.at === view() && rowOf(begunHere.key);
    chatId ||= more ? begunHere.key : `${NEW}:${crypto.randomUUID()}`;
    // A project begins with its first message, and waits with it.
    const begins = App.chatProjects?.sketch(message.project_id) || null;
    const fresh = { id: crypto.randomUUID(), at: Date.now(), tried: false, ...message, files: message.files || [], ...(begins ? { begins } : {}),
      ...(message.fileIds ? { sums: await connect.sums(message.fileIds) } : {}) };
    let stale = null, apart = false, already = false, writing = true, tooMany = false;
    const stored = holds(whose) && await store.change(chatId, old => {
      if (!holds(whose)) return undefined;
      if (!old) return fresh;
      // Another tab can have queued the same follow-up. Don't join it
      // to itself or replace an unrelated draft in the background.
      if (separate) { already = old.id === fresh.id; return undefined; }
      if (!old.tried && !leased(old) && (old.stopped || late(old))) { stale = old; return fresh; }
      // What may have arrived is asked for under its id and in its words.
      if (old.tried || leased(old) || old.next) {
        if (old.moved) { writing = false; return undefined; }
        const next = old.next ? join(old.next) : fresh;
        return next && { ...old, next };
      }
      return join(old);
    });
    function join(old) {
      writing = false;
      if (old.tried || fresh.tried) return undefined;
      // Files of which only consens or the computer has the bytes cannot go with others.
      if ((old.fileIds || []).length > old.files.length || fresh.fileIds?.length) return undefined;
      if (!alike(old, fresh)) { apart = true; return undefined; }
      const both = joined(old, fresh);
      if (both.files.length > (App.attachments?.maxFiles || both.files.length)) { tooMany = true; return undefined; }
      writing = true;
      const { stopped, ...rest } = old;
      // Never opened, and its id is only for the request that gives way here (agent-chat.js new_chat).
      if (old.body?.new_chat) {
        delete rest.chat;
        delete rest.fileIds;
        delete rest.meta;
        delete rest.sums;
      }
      // Where a chat works was chosen with its first message.
      if (isNew(chatId) && !old.auto_workspace) delete fresh.auto_workspace;
      return { ...rest, ...fresh, ...both };
    }
    // Nobody is left to tell.
    if (whose && !holds(whose)) return true;
    if (!stored) {
      if (tooMany) refused?.(t("Together with the waiting message, that’s more than {count} files. Send this message separately once the first one goes out.", { count: App.attachments.maxFiles }));
      else if (writing && whose && !separate) refused?.(t("The browser couldn’t save this message for later. Storage may be full or blocked. Your draft is still here. Try again when connected."));
      return already || (apart ? null : false);
    }
    if (isNew(chatId)) {
      if (!message.id) begunHere = { key: chatId, at: view() };
      if (onPlan(fresh)) App.connectAccess?.waits(fresh.device);
    }
    await load();
    if (!holds(whose)) return true;
    tell();
    if (fresh.tried && onPlan(fresh)) connect.load({ force: true });
    run();
    // Once the field has let go of what was just sent.
    if (stale) setTimeout(() => { if (holds(whose)) giveBack(chatId, whole(stale)); });
    return true;
  }

  function stay(id) {
    const [key] = [...rows].find(([name, row]) => isNew(name) && row.id === id) || [];
    if (key) begunHere = { key, at: view() };
  }

  // Back into the field of its chat, of the one its conversation went on in, or
  // of a new one where the chat is gone.
  function giveBack(id, item, { lost = false, here = false } = {}) {
    const files = item.files.map(file => ({ ...file }));
    const { quote, text } = App.quote?.draft?.(item.text, item.spoken, files) || { quote: "", text: item.text };
    // A message of files alone went out under their names (attachments.js).
    const named = item.files.length && item.text === item.files.map(file => file.name).join(", ");
    App.composerDrafts?.giveBack({ metadata: {}, config: {}, bookmark: { id: item.moved || item.body?.bookmark_id || id, released: !item.moved && (lost || isNew(id)), here } },
      { text: named ? "" : text, quote, spoken: item.spoken, files, ...(item.servers ? { mcp: { ids: item.servers, temporary: false } } : {}) });
  }

  // `key`: the message the row showed. Another tab may have changed it since.
  const without = ({ next, ...old }) => old;
  async function edit(id, key) {
    const found = await change(id, old => (old.next?.id === key && !old.next.tried ? without(old)
      : old.id !== key || old.tried || leased(old) ? undefined : null));
    const item = found?.next?.id === key ? found.next : found;
    if (!item) { load(); return; }
    giveBack(id, item, { here: true });
    if (isNew(id) && item.device) App.connectAccess?.again(item.device, item);
    if (!App.nativeChat?.focus()) document.getElementById("questionInput")?.focus({ preventScroll: true });
  }

  const remove = async (id, key) => {
    const row = rowOf(id);
    if (row?.id === key && leased(row)) { takenBack.add(key); return; }
    if (!await change(id, old => (old.next?.id === key ? without(old) : old.id !== key || leased(old) ? undefined : null))) load();
  };

  // --- Sending ------------------------------------------------------------------------

  // Sending without a level is not a read-only probe: even an "own" chat
  // outside the first page can already have Full auto.
  async function listedChat(device, id, still) {
    const seen = new Set(), until = Date.now() + LEASE_MS;
    let cursor = "";
    do {
      seen.add(cursor);
      const page = await still(connect.chatPage(device, { limit: 50, cursor }));
      if ([...(page.pinned || []), ...(page.bookmarks || [])].some(entry => entry.id === id)) return true;
      cursor = page.has_more ? String(page.next_cursor || "") : "";
    } while (cursor && !seen.has(cursor) && Date.now() < until);
    return false;
  }

  // Never above what the chat has now, nor above what it had when this was written.
  function levelOf(id, written, first) {
    const has = first ? written : connect.project(id);
    if (!first && (!has || (!written && has.access !== "own"))) return null;
    if (!has) return undefined;
    if (has.auto && written?.auto !== true || has.follow_auto && !written?.follow_auto) return null;
    const lower = written && RANK.indexOf(written.access) < RANK.indexOf(has.access);
    // Explicit false also binds the computer if another page switches it on
    // between reading this list and beginning the answer.
    return { id: has.id, ...(written?.consent === 2 ? { consent: 2 } : {}), access: lower ? written.access : has.access, ...(written?.follow_auto && written.auto !== false && !has.auto_off ? { follow_auto: true } : !first || has.auto !== undefined ? { auto: has.auto === true } : {}) };
  }

  const words = (code, item, device) => App.connectAccess?.unproven(device, code)
    || connect.card({ code, plan: connect.planOf(item.model_id), device_name: connect.deviceName(device) }, { retry: false, device })?.title || "";

  // To the chat, wherever it lives. `said`: a refusal of consens in its own words.
  async function post(chat, body, headers) {
    const own = connect.chat(chat) ? connect.stream("/agent", { chat_id: chat, stream: true, ...body }) : null;
    const controller = new AbortController();
    lines.add(controller);
    const patience = setTimeout(() => controller.abort(), LEASE_MS - 5000);
    const init = { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, signal: controller.signal };
    try {
      const response = own ? own.response(await own.send(init)) : await fetch("/agent", { ...init, body: JSON.stringify({ chat_id: chat, stream: true, ...body }) });
      // A portal or an empty 200 cannot confirm delivery. A new answer
      // starts a stream, a saved one returns its turn as JSON.
      if (response.ok && /^text\/event-stream\b/i.test(response.headers?.get("content-type"))) return { ok: true };
      const data = await response.json().catch(() => null);
      if (response.ok) return data?.turn?.id ? { ok: true } : { ok: false, status: 502 };
      return { ok: false, status: response.status, ...refusalOf(response, data, own) };
    } finally {
      clearTimeout(patience);
      lines.delete(controller);
      // The answer goes on without this page; whoever has the chat open follows it.
      controller.abort();
    }
  }
  const refusalOf = (response, data, own) => ({ code: data ? String((own ? data : App.errorFields?.(data) || data)?.code || "") : "",
    said: response.ok || own ? "" : App.chatPersistenceErrorMessage?.(data) || App.userError?.(App.httpError(response, data)) || "" });

  // The chat of a first message comes into being only now.
  async function begin(item, device, headers, whose) {
    const title = (App.lineNotes?.brief(item.text) ?? item.text).slice(0, 120);
    const response = device ? await connect.startChat(device, { title, headers })
      : await fetch("/chats", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title, execution_mode: "agent", ...(item.servers ? { mcp_servers: item.servers } : {}) }) });
    const data = await response.json().catch(() => ({}));
    const chat = response.ok && data?.chat?.id || "";
    if (chat && device && holds(whose)) App.chatProjects?.join?.(chat, item.project_id);
    return { chat, status: response.ok ? 502 : response.status, ...refusalOf(response, data, device) };
  }

  // A reload can leave a fresh IndexedDB lease behind. The browser
  // releases a Web Lock with its page, so the next tab holding that
  // same lock can check delivery immediately. Older senders keep the TTL.
  async function send(id, row) {
    let entered = false;
    try {
      if (navigator.locks) return await navigator.locks.request("consens-outbox:" + row.id, { ifAvailable: true }, lock => {
        entered = true;
        return lock ? deliver(id, row, true) : "again";
      });
    } catch (error) {
      if (entered) throw error;
    }
    return deliver(id, row, false);
  }

  // "again": try later. Everything else is settled in here.
  async function deliver(id, row, locked) {
    const whose = owner;
    if (rowOf(id)?.id !== row.id) return "";
    const { plan, pick: { device_id: device } } = row;
    // Nothing goes on for a session that ended while it was waited for.
    const still = async work => { const done = await work; if (!holds(whose)) throw new Error("Session over"); return done; };
    // Another tab may have taken it back and written a new one once the lease
    // was over, or have been refused; and this one may have slept for a night.
    const ours = old => old.id === row.id && (!leased(old) || old.by === tab || (locked && old.locked));
    const goes = old => ours(old) && !old.stopped && (old.tried || !late(old));
    // The conversation may go on in another chat at any moment (moved below).
    // It is this one step that decides: either that is written down first and
    // nothing goes out here, or the message is `tried` and is asked for.
    // `anew`: the computer has just said that nothing began.
    const hold = (more, anew = false) => old => (goes(old) && (!old.moved || (old.tried && !anew))
      ? { ...old, busy: false, ...more, by: tab, locked, lease: Date.now() + LEASE_MS } : undefined);
    const item = await change(id, hold({}), whose);
    if (!item) { await load(); return rowOf(id) && leased(rowOf(id)) ? "again" : ""; }
    const release = async more => {
      const last = await change(id, old => (old.id === row.id && old.by === tab ? { ...old, ...more, lease: 0 } : undefined), whose);
      if (!last) await load();
      else if (last.moved) await follow(id, row.id, whose);
    };
    // Another tab may already have released its lease with a new chat, file IDs
    // or an uncertain receipt. Only the initial claim can take over its copy.
    const mine = async (...step) => {
      const until = Date.now() + LEASE_MS;
      const renew = hold(...step);
      return Boolean(await still(store.change(id, there(old => old.by === tab ? renew(old) : undefined, whose)))) && Date.now() < until;
    };
    const leave = async () => { await release({}); return ""; };
    try {
      // Joined by an earlier version from one for the computer and one for consens: it goes to neither.
      if (item.body && item.device && !item.tried) { await release({ stopped: t("Not sent") }); return ""; }
      const user = window.auth?.currentUser;
      if (!user || user.uid !== whose.uid) return await leave();
      const headers = { Authorization: `Bearer ${await still(user.getIdToken())}` };
      const message = { question: item.text, client_request_id: item.id, ...(item.spoken?.length ? { dictated: true } : {}), ...(item.answers?.length ? { answers: item.answers } : {}) };
      const extra = plan ? {} : { ...item.body, google_selection: null, google_data_consent: false };
      let chat = item.chat || (isNew(id) ? "" : id);
      if (item.tried) {
        if (!(await mine({}))) return await leave();
        const result = await still(post(chat, { ...extra, ...message, model_id: item.model_id, file_ids: item.fileIds || [], recover_only: true }, headers));
        const { ok, status, code } = result;
        if (ok || code === "request_running") return await arrived(id, item, chat, whose);
        if (code === "request_conflict") return await refused(id, result, release, item, device);
        if (deleted(plan, status, code)) return vanished(id, plan);
        if (status !== 404 && code !== "answer_unavailable") { await release({}); return "again"; }
        // It never got there, so it is an ordinary waiting one again.
        if (!(await mine({ tried: false }))) return await leave();
        if (late(item) || !(await mine({}))) return await leave();
      }
      // Written down before its project had come into being, or the project is gone by now.
      const project_id = plan ? item.begins?.id : extra.project_id;
      if (project_id && !(await still(App.chatProjects?.made?.(project_id)))) { delete extra.project_id; item.project_id = null; }
      else if (item.begins && !App.chatProjects.unsaved(project_id) && !(await mine({ begins: null }))) return await leave();
      const fresh = !chat;
      if (fresh) {
        if (!(await mine({}))) return await leave();
        const made = await still(begin(item, device, headers, whose));
        if (!made.chat) return await refused(id, made, release, item, device);
        ({ chat } = made);
        if (!(await mine({ chat }))) return await leave();
      }
      if (plan && isNew(id)) App.connectAccess?.follows(chat, item.own_copy === true);
      const levels = plan && connect.devices().find(one => one.id === device)?.access >= 1;
      const level = () => levels ? levelOf(chat, item.project, isNew(id)) : undefined;
      const stop = async () => { await release({ tried: false, stopped: t("Not sent") }); return ""; };
      if (levels && !isNew(id) && !(await listedChat(device, chat, still))) return await stop();
      if (level() === null) return await stop();
      const fileIds = [...(item.fileIds || [])], meta = [...(item.meta || [])];
      for (const file of item.files.slice(fileIds.length)) {
        if (!(await mine({}))) return await leave();
        const url = `/agent/chats/${chat}/files`, init = { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ name: file.name, data: file.data }) };
        const response = await still(plan ? connect.fetch(url, init) : fetch(url, init));
        const data = await still(response.json().catch(() => ({})));
        if (deleted(plan, response.status, data?.code)) return vanished(id, plan);
        if (!response.ok || !data?.file?.id) return await refused(id, { status: response.status, ...refusalOf(response, data, plan) }, release, item, device);
        fileIds.push(data.file.id);
        meta.push(data.file);
        // A later upload can fail or the tab can close before the message is sent.
        if (!(await mine({ fileIds, meta }))) return await leave();
      }
      let sums = {}, body = () => ({ ...extra, ...message, file_ids: fileIds });
      if (plan) {
        // Another page may have sent them, and they belong under the signature of this message.
        fileIds.forEach((file, index) => connect.attached(file, item.sums?.[file] || item.files[index] || {}));
        sums = await still(connect.sums(fileIds));
        const typed = App.quote?.split?.(item.text).typed ?? item.text;
        const mentions = typed.includes("@") && App.connectMention;
        const named = mentions && await still(mentions.named(typed, device)) || [], images = mentions && await still(mentions.images(typed, device)) === true;
        const cloud = mentions && await still(mentions.cloud(typed, device)) === true;
        // A message queued without a reviewer must still go out without one.
        const check = item.check;
        body = project => {
          return { ...message, sign_in: item.sign_in || ".", model_id: item.model_id, reasoning_effort: item.reasoning_effort || "default", file_ids: fileIds, timezone: item.timezone || "", ...App.nextMessage?.asked(),
            ...(item.coordinates ? { coordinates: true } : {}), ...(project ? { project, ...(item.own_copy ? { own_copy: true, ...(item.base ? { base: item.base } : {}) } : item.auto_workspace ? { auto_workspace: true } : {}) } : {}), ...(named.length ? { consens_models: named } : {}), ...(images ? { consens_images: true } : {}), ...(cloud ? { consens_cloud: "named" } : {}), ...(check ? { check } : {}) };
        };
      }
      // From here on it may have arrived, whatever comes back.
      if (!(await mine({ tried: true, fileIds, meta, sums }))) return await leave();
      // Access may have changed while the files were on their way.
      const project = level();
      if (project === null) return await stop();
      const result = await still(post(chat, body(project), headers));
      if (result.ok || result.code === "request_running" || result.code === "answer_unavailable") return await arrived(id, { ...item, fileIds, meta }, chat, whose);
      if (deleted(plan, result.status, result.code)) return vanished(id, plan);
      return await refused(id, result, release, item, device);
    } catch (_) {
      if (!holds(whose)) return "";
      await release({});
      return "again";
    }
  }
  const deleted = (plan, status, code) => (plan ? code === "chat_not_found" : status === 404 && code !== "answer_unavailable");

  // A refusal says that nothing began. Without one nobody knows: it stays `tried`.
  async function refused(id, { status, code, said }, release, item, device) {
    const certain = status >= 400 && status < 500;
    // Another answer runs in this chat: consens says so without a code.
    if (item.after && ["busy", "closing", ""].includes(code) && status === 409 && Date.now() - item.at >= AFTER_MOST_MS) return tooLong(id, item);
    if (["busy", "provider_busy", "closing"].includes(code) || status === 429 || (!device && status === 409 && !code)) { await release({ tried: false, busy: true }); return "again"; }
    if (!certain) { await release({}); return "again"; }
    const reason = code === "questions_changed" ? t("Not sent. This has already been answered.") : code === "request_conflict" ? t("Not sent. Another message has the same request ID.")
      : (device ? words(code, item, device) : said) || t("Not sent");
    await release({ tried: false, stopped: reason });
    return "";
  }

  // The stopped answer does not end. Nothing began, so the words are free again.
  async function tooLong(id, { id: key }) {
    const item = await change(id, old => (old.id !== key || (leased(old) && old.by !== tab) ? undefined : null), undefined, { all: true });
    if (!item) return "";
    giveBack(id, whole(item));
    App.showPopup?.("The stopped answer hasn’t ended yet. Your message is back in the field.");
    return "";
  }

  async function arrived(id, item, chat, whose) {
    // A delayed receipt and another tab's recovery can both succeed. Only the
    // tab that removes the waiting message opens the chat and tells the others.
    const bookmark = item.body?.bookmark_id || chat;
    // Its chat exists by now, and what was written behind it is a follow-up there.
    const begun = isNew(id);
    if (begun) await change(id, old => {
      if (old.id !== item.id || !old.next) return undefined;
      const { begins, project_id, servers, auto_workspace, chat: _made, ...next } = old.next;
      const { new_chat, project_id: _project, ...body } = next.body || {};
      return { ...old, next: { ...next, busy: true, ...(next.body ? { body: { ...body, bookmark_id: bookmark } } : {}) } };
    }, whose);
    const waits = begun && holds(whose) && (await store.all()).find(([key]) => key === id)?.[1];
    if (waits?.id === item.id && waits.next && holds(whose)) await store.change(chat, old => (old ? undefined : waits.next));
    const removed = await change(id, old => (old.id === item.id ? (old.next && !begun ? { ...upNext(old), busy: true } : null) : undefined), whose, { all: begun });
    if (!holds(whose)) return "";
    if (!removed) { await load(); return ""; }
    // What waited behind it is the next one.
    if (removed.next) again = true;
    const turn = { client_request_id: item.id, question: item.text, attachments: item.meta || [],
      agent_settings: { selection: { model_id: item.model_id ?? null, reasoning_effort: item.reasoning_effort || "default" }, file_ids: item.fileIds || [], ...(item.spoken?.length ? { dictated: true } : {}),
        ...(item.body ? { comparison_selection: item.body.comparison_models ?? null } : {}) } };
    // A first message that waited never had a visible run to bind its choice.
    if (item.chatReviewers) App.userSettings?.chatReviewers?.remember(chat, item.chatReviewers);
    const news = { id: chat, bookmark, turn };
    // A new chat opens here, where its row stood; the other tabs hear of it as of any other.
    if (begun) { tell(); App.agentChat?.begun?.({ ...news, auth: whose, title: (App.lineNotes?.brief(item.text) ?? item.text).slice(0, 120) }); return ""; }
    tell(news);
    show(news);
    return "";
  }

  // The chat is on the page: its answer runs there as if it had been asked here.
  async function show({ id, bookmark = id, turn }) {
    const whose = session();
    App.runRegistry?.outrun?.(bookmark, { request: turn.client_request_id });
    if (App.agentChat?.openChat?.() !== id) return;
    if (!(await App.agentChat.followRunning({ chatId: id, bookmarkId: bookmark, turn, after: true })) && holds(whose)) App.bookmarkUi?.refresh?.(bookmark);
  }

  // Cloud chats wait under their chat id, but deletion names their bookmark.
  // The deleting tab may never have drawn the row.
  async function drop(bookmark) {
    const whose = session();
    if (!whose || !bookmark) return;
    if (connect.chat(bookmark)) return change(bookmark, () => null, whose, { all: true });
    const matches = item => item.body?.bookmark_id === bookmark;
    for (const [id, item] of await store.all()) {
      if (matches(item)) await change(id, old => (matches(old) ? null : undefined), whose, { all: true });
    }
  }

  async function apart(project) {
    for (const [id, row] of [...rows]) if (row.project?.id === project) await change(id, old => (old.begins?.id === project ? { ...old, begins: null } : undefined));
  }
  const begins = project => holds(owner) && [...rows.values()].some(row => row.project?.id === project);

  // Its chat is no longer there. The words are the user's: they go on in a new
  // one, unless it was the user who has just deleted that chat here.
  async function lost(id, { disconnected = false } = {}) {
    if (!rowOf(id)) return;
    const item = await change(id, old => (leased(old) && old.by !== tab ? undefined : null), undefined, { all: true });
    if (!item || App.runRegistry?.isBlocked?.(item.body?.bookmark_id || id)) return;
    giveBack(id, whole(item), { lost: true });
    App.showPopup?.(item.body ? "This chat no longer exists. Your waiting message is in a new chat."
      : disconnected ? "This computer is no longer connected. Your waiting message is in a new chat."
      : "This chat is no longer on your computer. Your waiting message is in a new chat.");
  }
  // The conversation went on in another chat (chat-handoff.js): sent now, it
  // would be answered beside it. It stands in that chat's field.
  // What may have arrived is asked for first, and starts nothing either (deliver).
  async function moved(id, entry) {
    const open = old => old.tried || leased(old);
    const item = await change(id, old => (open(old) ? { ...old, moved: entry, mover: tab, moved_at: Date.now() } : null), undefined, { all: true });
    if (item && !open(item)) giveBack(id, { ...whole(item), moved: entry });
  }
  // The page where it moved has that chat's field; another one takes the words only where that page is gone.
  const mayFollow = old => !old.mover || old.mover === tab || Date.now() - old.moved_at >= FOLLOW_MS;
  async function follow(id, key, whose) {
    const item = await change(id, old => (old.id === key && old.moved && !old.tried && !leased(old) && mayFollow(old) ? null : undefined), whose, { all: true });
    if (item) giveBack(id, whole(item));
  }
  // The computer says so: the chat leaves the page, and with it comes gone().
  const vanished = async (id, plan) => {
    if (plan && !isNew(id)) App.bookmarkUi?.gone?.(id); else await lost(id);
    return "";
  };

  // Whether it can go now, by itself. One that may have arrived is asked for
  // whatever its age: asking starts nothing.
  function due(id, row) {
    if (row.stopped || (leased(row) && !(row.locked && navigator.locks)) || offline() || App.aiConsent?.needed?.()) return false;
    if (row.plan ? connect.status() !== "ready" || !deviceOf(row)?.online : App.agentChat?.canUse?.() === false) return false;
    if (row.tried) return true;
    return !late(row) && (!row.plan || connect.entry(row.pick)?.available) && !works(id, row);
  }
  // An answer runs in its chat.
  const works = (id, row) => (row.plan && App.connectTasks?.works?.(id))
    || (App.runRegistry?.list?.() || []).some(run => run.bookmark?.id === row.bookmark && App.runRegistry.isExecuting(run.runId));

  // The stopped answer still saves its end. consens is asked before the message
  // goes out: while it is on its way it cannot be taken back.
  async function ends(id, { after, plan }) {
    if (plan || typeof after !== "string") return false;
    const controller = new AbortController();
    const whose = session();
    const patience = setTimeout(() => controller.abort(), 5000);
    try {
      const token = await window.auth?.currentUser?.getIdToken();
      if (!holds(whose)) return true;
      const response = await fetch(`/agent/chats/${id}/live?request_id=${encodeURIComponent(after)}&after=${AFTER_ALL}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
      const { known, done } = response.ok ? await response.json() : {};
      return known === true && !done;
    } catch (_) { return true; } finally { clearTimeout(patience); }
  }

  async function run() {
    if (!rows.size || !holds(owner)) return;
    if (running) { again = true; return; }
    running = true;
    refreshed = false;
    clearTimeout(timer);
    let later = false;
    try {
      const known = new Set(connect.devices().map(device => device.id));
      for (const [id, row] of [...rows]) {
        // Changed while the one before it was looked after.
        if (rowOf(id)?.id !== row.id) continue;
        if (!leased(row) && takenBack.delete(row.id)) { await remove(id, row.id); continue; }
        if (row.plan && connect.status() === "ready" && !known.has(row.pick.device_id)) await lost(id, { disconnected: true });
        else if (row.moved && !row.tried && !leased(row)) {
          if (mayFollow(row)) await follow(id, row.id); else later = true;
        } else if (due(id, row)) {
          if (row.after && !row.tried && await ends(id, row)) {
            if (Date.now() - row.at >= AFTER_MOST_MS) await tooLong(id, row); else later = true;
          } else later = await send(id, row) === "again" || later;
          if (takenBack.delete(row.id)) await remove(id, row.id);
        }
        // Another page has it, or had it when it closed. Of an answer at consens nobody says here when it ends.
        else if (row.after && !row.stopped && !row.tried && !leased(row) && !offline() && works(id, row) && Date.now() - row.at >= AFTER_MOST_MS) await tooLong(id, row);
        else if (leased(row) || ((!row.plan || row.after) && !row.stopped && !offline() && works(id, row))) later = true;
      }
    } finally { running = false; }
    if (later) {
      const soon = [...rows.values()].some(row => row.after && !row.stopped && !leased(row));
      timer = setTimeout(run, soon ? AFTER_RETRY_MS : RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]);
      if (!soon) tries += 1;
    } else tries = 0;
    if (again) { again = false; if (!later || refreshed) run(); }
  }

  // --- The row over the field -----------------------------------------------------------

  const waiting = chatId => (chatId ? [chatId] : App.temporaryChat?.armed?.() ? [] : [...rows.keys()].filter(isNew)).flatMap(rowsFor);
  function rowsFor(id) {
    const row = rowOf(id);
    if (!row) return [];
    const first = rowFor(id, row), { next } = row;
    return next ? [first, rowFor(id, { ...row, ...next, lease: 0, stopped: "", at: Date.now() })] : [first];
  }
  function rowFor(id, row) {
    const pick = row.plan ? connect.entry(row.pick) : null;
    const sending = leased(row) && Date.now() - row.since >= SENDING_AFTER_MS;
    const { files } = row;
    const away = row.plan && !offline() && deviceOf(row)?.online === false;
    const label = sending ? "Sending…" : row.stopped ? row.stopped : late(row) && !row.tried ? "Not sent"
      : !away && pick && !pick.available && !["offline", "loading"].includes(pick.reason) ? pick.unavailable_reason.replace(/\.$/, "")
        : !away && row.busy && !offline() ? "Waits until it can be sent"
          : files === 1 ? (away ? "Waits for your computer, with 1 file" : "Waits for the connection, with 1 file")
            : files ? t(away ? "Waits for your computer, with {count} files" : "Waits for the connection, with {count} files", { count: files })
              : away ? "Waits for your computer" : "Waits for the connection";
    return { key: row.id, chat: id, text: row.text, label, sending, editable: !leased(row) && !row.tried };
  }

  function draw({ key, chat, text, label, sending, editable }) {
    const row = document.createElement("div");
    row.className = "agent-queue-item is-outbox";
    row.dataset.state = sending ? "sending" : "queued";
    const words = document.createElement("span");
    words.className = "agent-queue-text";
    words.dataset.i18nSkip = "";
    words.textContent = App.lineNotes?.brief(text) ?? text;
    const state = document.createElement("span");
    state.className = "agent-queue-state";
    state.textContent = label;
    row.append(words, state);
    // What may have arrived can still leave this page, but not change.
    if (!sending) row.append(...App.agentActivity.changeButtons(back => (back ? edit(chat, key) : remove(chat, key)), { editable }));
    return row;
  }

  // --- When to look ------------------------------------------------------------------------

  const anew = () => {
    if (!holds(owner)) lines.forEach(line => line.abort());
    const had = rows.size;
    rows = new Map();
    if (!holds(owner)) begunHere = null;
    clearTimeout(timer);
    tries = 0;
    if (had) redraw();
    return load().then(run);
  };
  connect.subscribe(({ account = false } = {}) => {
    if (account) return anew();
    // A device can return before its last offline response. Give that
    // update one pass even when the response would normally back off.
    if (running) refreshed = true;
    run();
  });
  // Also of an account without a computer.
  window.addEventListener("consensio:auth-state", anew);
  // connect.js looks after the computers by itself then, and says so.
  window.addEventListener("online", () => { tries = 0; load().then(run); });
  window.addEventListener("offline", redraw);
  App.connectTasks?.subscribe?.(({ steps, tick } = {}) => { if (!steps && !tick) run(); });
  // Another chat is on the page, and with it another row or none.
  window.addEventListener("consensio:run-registry-change", ({ detail }) => {
    if (rows.size && ["saved-view", "visible-cleared", "conversation-selected"].includes(detail?.type)) queueMicrotask(redraw);
  });
  // The answer before it is over, or the way out is there again: nothing to wait for.
  window.addEventListener("consensio:run-registry-change", ({ detail }) => {
    if (rows.size && detail?.type === "finished") queueMicrotask(run);
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "hidden") load().then(run); });

  App.connectOutbox = Object.freeze({ takes, put, stay, waiting, draw, offline, moved, gone: id => lost(id), drop, begins, apart,
    // The open questions that a waiting message of this chat answers (open-questions.js).
    answers: bookmark => (holds(owner) ? [...rows.values()].find(row => row.bookmark === bookmark && !row.stopped)?.answers || [] : []) });
})();
