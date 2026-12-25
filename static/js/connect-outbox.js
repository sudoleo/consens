// =====================================================================
// connect-outbox.js
// App.connectOutbox: a message to a chat on the user's computer, written while
// that computer is away. It waits in this browser (App.deviceStore), stands
// over the field where it can be changed or taken back, and goes out once: as
// soon as the computer is there and this page is open.
//
// Once, because
// - only the page that holds the record's lease sends it, and holding it is one
//   step for every tab (deviceStore change());
// - it keeps its client_request_id, and the computer never begins the same one
//   twice (docs/connect.md). `tried` marks a message that may have arrived:
//   the computer is asked for it first, and it cannot be changed any more.
//
// It also outlives a session that ended without a logout (device-store.js).
//
// A message older than a day stays as a draft: nothing old starts by itself.
// It goes out with the same rules as any other: the user's consent, this
// browser's signature, and never more access than the chat has by then.
//
// One message waits per chat; what is sent after it joins it. One that no
// longer goes by itself is not woken by that: its words return to the field.
//
// Exports: window.App.connectOutbox
//   takes(pick, chatId)   whether a message would wait here
//   put(chatId, message)  true once it is stored
//   waiting(chatId)       {key, text, label, …} for the row, or null
//   draw(waiting)         the row (agent-chat.js renderQueue)
//   drop(chatId)          its chat was deleted here
//   gone(chatId)          its chat is no longer on the computer
//   moved(chatId, entry)  the conversation goes on in the chat `entry`
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect } = App;
  if (!connect || !App.deviceStore) return;
  const store = App.deviceStore.area("outbox", { most: 10, days: 7, chars: 30000000, strict: true, aside: true });
  const FRESH_MS = 24 * 60 * 60 * 1000;
  const LEASE_MS = 30000;
  const RETRY_MS = 5000;
  const RETRY_MOST_MS = 60000;
  const RANK = ["own", "folder", "all"];
  const ANSWER_IS_THERE = new Set(["request_running", "request_conflict"]);
  const tab = crypto.randomUUID?.() || `${Date.now()}${Math.random()}`;
  const t = (text, vars) => App.t(text, vars);

  // chat id -> what its row needs; the files stay in the store.
  let rows = new Map();
  let running = false, again = false;
  let timer = 0, delay = RETRY_MS;

  const deviceOf = id => connect.devices().find(item => item.id === connect.chat(id)?.device) || null;
  const leased = item => item.lease > Date.now();
  const late = item => Date.now() - item.at >= FRESH_MS;
  // On a switch the store knows the next account a moment before connect does.
  const who = () => (connect.user() === App.deviceStore.account() ? connect.user() : "");
  const redraw = () => App.agentChat?.syncComposer?.();

  // The other tabs draw what this one did, and show the answer where the chat is open.
  let channel = null;
  try { channel = new BroadcastChannel("consens-outbox"); } catch (_) { /* each tab for itself */ }
  if (channel) channel.onmessage = ({ data }) => {
    if (data?.uid !== connect.user()) return;
    if (data.arrived) show(data.arrived);
    load();
  };
  const tell = (arrived = null) => channel?.postMessage({ uid: connect.user(), ...(arrived ? { arrived } : {}) });

  async function load() {
    const uid = who();
    if (!uid || !connect.allowed().length) return;
    const all = await store.all();
    if (uid !== who()) return;
    rows = new Map(all.filter(([id]) => connect.chat(id)).map(([id, item]) => [id,
      { id: item.id, text: item.text, files: item.files.length, at: item.at, tried: item.tried === true, lease: item.lease || 0, stopped: item.stopped || "",
        pick: { model_id: item.model_id, device_id: connect.chat(id).device } }]));
    redraw();
  }

  // One step in the store, then in every tab. `work` gets the item that waits;
  // resolves to it, null if nothing changed or another account is signed in now.
  const there = work => old => (old ? work(old) : undefined);
  async function change(id, work) {
    const uid = who();
    const done = await store.change(id, there(work));
    if (done) { await load(); tell(); }
    return uid && uid === who() ? done?.before || null : null;
  }

  // --- Writing one ------------------------------------------------------------------

  function takes(pick, chatId) {
    const found = connect.entry(pick);
    return Boolean(found && found.reason === "offline" && connect.chat(chatId)?.device === found.device_id && !connect.isTemporary(chatId)
      && !App.connectSeveral?.on?.() && !(window.pendingAttachments || []).some(file => file.origin));
  }

  // `message`: {id?, text, files, model_id, reasoning_effort, project, timezone, tried?}
  async function put(chatId, message) {
    const fresh = { id: crypto.randomUUID(), at: Date.now(), tried: false, ...message, files: message.files || [],
      ...(message.fileIds ? { sums: await connect.sums(message.fileIds) } : {}) };
    const uid = who();
    let stale = null;
    const stored = await store.change(chatId, old => {
      if (!old) return fresh;
      if (!old.tried && !leased(old) && (old.stopped || late(old))) { stale = old; return fresh; }
      // What may have arrived is asked for under its id and in its words.
      if (old.tried || leased(old) || fresh.tried) return undefined;
      const files = [...old.files, ...fresh.files];
      if (files.length > (App.attachments?.maxFiles || files.length)) return undefined;
      const { stopped, fileIds, meta, sums, ...rest } = old;
      return { ...rest, ...fresh, text: App.quote?.join?.([old.text, fresh.text]) ?? [old.text, fresh.text].join("\n\n"), files };
    });
    if (!stored) return false;
    await load();
    tell();
    if (fresh.tried) connect.load({ force: true });
    run();
    // Once the field has let go of what was just sent.
    if (stale) setTimeout(() => { if (uid === who()) giveBack(chatId, stale); });
    return true;
  }

  // Back into the field of its chat, or of a new one where the chat is gone.
  function giveBack(id, item, { lost = false } = {}) {
    const { quote, text } = App.quote?.draft?.(item.text) || { quote: "", text: item.text };
    // A message of files alone went out under their names (attachments.js).
    const named = item.files.length && item.text === item.files.map(file => file.name).join(", ");
    App.composerDrafts?.giveBack({ metadata: {}, config: {}, bookmark: { id, released: lost } },
      { text: named ? "" : text, quote, files: item.files.map(file => ({ ...file })) });
  }

  // `key`: the message the row showed. Another tab may have changed it since.
  async function edit(id, key) {
    const item = await change(id, old => (old.id !== key || old.tried || leased(old) ? undefined : null));
    if (!item) { load(); return; }
    giveBack(id, item);
    if (!App.nativeChat?.focus()) document.getElementById("questionInput")?.focus({ preventScroll: true });
  }

  const remove = async (id, key) => {
    if (!await change(id, old => (old.id !== key || leased(old) ? undefined : null))) load();
  };

  // --- Sending ------------------------------------------------------------------------

  // Never above what the chat has now, nor above what it had when this was written.
  function levelOf(id, item) {
    const has = connect.project(id);
    if (!(deviceOf(id)?.access >= 1) || !has) return undefined;
    const lower = item.project && RANK.indexOf(item.project.access) < RANK.indexOf(has.access);
    return { id: has.id, access: lower ? item.project.access : has.access };
  }

  const words = (code, item, device) => App.connectAccess?.unproven(device, code)
    || connect.card({ code, plan: connect.planOf(item.model_id), device_name: connect.deviceName(device) }, { retry: false, device })?.title || "";

  async function post(id, body, headers) {
    const own = connect.stream("/agent", { chat_id: id, stream: true, ...body });
    const controller = new AbortController();
    const patience = setTimeout(() => controller.abort(), LEASE_MS - 5000);
    try {
      const response = own.response(await own.send({ method: "POST", headers: { ...headers, "Content-Type": "application/json" }, signal: controller.signal }));
      const code = response.ok ? "" : String((await response.json().catch(() => ({})))?.code || "");
      return { ok: response.ok, status: response.status, code };
    } finally {
      clearTimeout(patience);
      // The answer goes on without this page; whoever has the chat open follows it.
      controller.abort();
    }
  }

  // "again": try later. Everything else is settled in here.
  async function deliver(id) {
    const row = rows.get(id);
    const { device } = connect.chat(id);
    const uid = who();
    // Another tab may have taken it back and written a new one once the lease was over.
    const claimed = item => item.id === row.id && (!leased(item) || item.by === tab);
    const hold = more => old => (claimed(old) ? { ...old, ...more, by: tab, lease: Date.now() + LEASE_MS } : undefined);
    const item = await change(id, hold({}));
    if (!item) return "";
    const release = more => change(id, old => (old.id === row.id && old.by === tab ? { ...old, ...more, lease: 0 } : undefined));
    const follow = async () => {
      const last = await change(id, old => (old.id === row.id && old.by === tab ? null : undefined));
      if (last) giveBack(last.moved, last);
      return "";
    };
    const mine = async more => Boolean(uid && uid === who() && await store.change(id, there(hold(more))));
    try {
      if (item.moved && !item.tried) return await follow();
      const user = window.auth?.currentUser;
      if (!user || user.uid !== uid) return "";
      const headers = { Authorization: `Bearer ${await user.getIdToken()}` };
      const message = { question: item.text, client_request_id: item.id };
      if (item.tried) {
        if (!(await mine({}))) return "";
        const { ok, status, code } = await post(id, { ...message, model_id: item.model_id, recover_only: true }, headers);
        if (ok || ANSWER_IS_THERE.has(code)) return await arrived(id, item);
        if (code === "chat_not_found") return vanished(id);
        if (status !== 404 && code !== "answer_unavailable") { await release({}); return "again"; }
        // It never got there, so it is an ordinary waiting one again.
        const now = await change(id, hold({ tried: false }));
        if (!now) return "";
        if (now.moved) return await follow();
        if (late(item)) { await release({}); return ""; }
      }
      // The list says what the AI may touch in a chat. One it does not name is
      // sent without a level, and the refusal says it (levelOf below).
      const page = await connect.chatPage(device, { limit: 50 });
      const listed = [...(page.pinned || []), ...(page.bookmarks || [])].some(entry => entry.id === id);
      const fileIds = [...(item.fileIds || [])], meta = [...(item.meta || [])];
      for (const file of item.files.slice(fileIds.length)) {
        if (!(await mine({}))) return "";
        const response = await connect.fetch(`/agent/chats/${id}/files`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, data: file.data }) });
        const data = await response.json().catch(() => ({}));
        if (data?.code === "chat_not_found") return vanished(id);
        if (!response.ok || !data?.file?.id) return await refused(response.status, data?.code || "", release, item, device);
        fileIds.push(data.file.id);
        meta.push(data.file);
      }
      // Another page may have sent them, and they belong under the signature of this message.
      fileIds.forEach((file, index) => connect.attached(file, item.sums?.[file] || item.files[index] || {}));
      const sums = await connect.sums(fileIds);
      const plan = connect.planOf(item.model_id);
      const typed = App.quote?.split?.(item.text).typed ?? item.text;
      const mentions = typed.includes("@") && App.connectMention;
      const named = mentions && await mentions.named(typed, device) || [], images = mentions && await mentions.images(typed, device) === true;
      const check = App.planChecker?.wish?.(plan, device);
      const body = () => {
        const project = levelOf(id, item);
        return { ...message, model_id: item.model_id, reasoning_effort: item.reasoning_effort || "default", file_ids: fileIds, timezone: item.timezone || "",
          ...(project ? { project, ...(item.own_copy ? { own_copy: true } : {}) } : {}), ...(named.length ? { consens_models: named } : {}), ...(images ? { consens_images: true } : {}), ...(check ? { check } : {}) };
      };
      const { project, own_copy, ...plain } = body();
      // From here on it may have arrived, whatever comes back.
      if (!(await mine({ tried: true, fileIds, meta, sums }))) return "";
      let result = await post(id, listed && project ? body() : plain, headers);
      if (result.code === "access_changed" && !listed) {
        if (!(await mine({}))) return "";
        result = await post(id, body(), headers);
      }
      if (result.ok || ANSWER_IS_THERE.has(result.code) || result.code === "answer_unavailable") return await arrived(id, { ...item, fileIds, meta });
      if (result.code === "chat_not_found") return vanished(id);
      return await refused(result.status, result.code, release, item, device);
    } catch (_) {
      await release({});
      return "again";
    }
  }

  // A refusal says that nothing began. Without one nobody knows: it stays `tried`.
  async function refused(status, code, release, item, device) {
    const certain = status >= 400 && status < 500;
    if (["busy", "provider_busy"].includes(code) || status === 429) { await release({ tried: false }); return "again"; }
    if (!certain) { await release({}); return "again"; }
    await release({ tried: false, stopped: words(code, item, device) || t("Not sent") });
    return "";
  }

  async function arrived(id, item) {
    await change(id, old => (old.id === item.id ? null : undefined));
    const turn = { client_request_id: item.id, question: item.text, attachments: item.meta || [],
      agent_settings: { selection: { model_id: item.model_id, reasoning_effort: item.reasoning_effort || "default" }, file_ids: item.fileIds || [] } };
    tell({ id, turn });
    show({ id, turn });
    return "";
  }

  // The chat is on the page: its answer runs there as if it had been asked here.
  async function show({ id, turn }) {
    if (App.agentChat?.openChat?.() !== id) return;
    if (!(await App.agentChat.followRunning({ chatId: id, bookmarkId: id, turn, after: true }))) App.bookmarkUi?.refresh?.(id);
  }

  // Its chat is no longer there. The words are the user's: they go on in a new
  // one, unless it was the user who has just deleted that chat here.
  async function lost(id, { disconnected = false } = {}) {
    if (!rows.has(id)) return;
    const item = await change(id, old => (leased(old) && old.by !== tab ? undefined : null));
    if (!item || App.runRegistry?.isBlocked?.(id)) return;
    giveBack(id, item, { lost: true });
    App.showPopup?.(disconnected ? "This computer is no longer connected. Your waiting message is in a new chat."
      : "This chat is no longer on your computer. Your waiting message is in a new chat.");
  }
  // The conversation went on in another chat (chat-handoff.js): sent now, it
  // would be answered beside it. It stands in that chat's field.
  // What may have arrived is asked for first, and starts nothing either (deliver).
  async function moved(id, entry) {
    const open = old => old.tried || leased(old);
    const item = rows.has(id) && await change(id, old => (open(old) ? { ...old, moved: entry } : null));
    if (item && !open(item)) giveBack(entry, item);
  }
  // The computer says so: the chat leaves the page, and with it comes gone().
  const vanished = id => { App.bookmarkUi?.gone?.(id); return ""; };

  // Whether it can go now, by itself. One that may have arrived is asked for
  // whatever its age: asking starts nothing.
  function due(id, row) {
    if (row.stopped || leased(row) || !deviceOf(id)?.online || App.aiConsent?.needed?.()) return false;
    if (row.tried) return true;
    if (late(row) || !connect.entry(row.pick)?.available) return false;
    return !["running", "queued", "asking"].includes(App.connectTasks?.get?.(id)?.state)
      && !(App.runRegistry?.list?.() || []).some(run => run.bookmark?.id === id && App.runRegistry.isExecuting(run.runId));
  }

  async function run() {
    if (connect.status() !== "ready" || !rows.size) return;
    if (running) { again = true; return; }
    running = true;
    clearTimeout(timer);
    let later = false;
    try {
      const known = new Set(connect.devices().map(device => device.id));
      for (const [id, row] of [...rows]) {
        if (!known.has(connect.chat(id).device)) await lost(id, { disconnected: true });
        else if (due(id, row)) later = await deliver(id) === "again" || later;
        // Another page has it, or had it when it closed.
        else if (leased(row)) later = true;
      }
    } finally { running = false; }
    if (later) {
      timer = setTimeout(run, delay);
      delay = Math.min(RETRY_MOST_MS, delay * 2);
    } else delay = RETRY_MS;
    if (again) { again = false; if (!later) run(); }
  }

  // --- The row over the field -----------------------------------------------------------

  function waiting(id) {
    const row = rows.get(id);
    if (!row) return null;
    const pick = connect.entry(row.pick);
    const sending = leased(row);
    const { files } = row;
    const label = sending ? "Sending…" : row.stopped ? row.stopped : late(row) && !row.tried ? "Not sent"
      : pick && !pick.available && !["offline", "loading"].includes(pick.reason) ? pick.unavailable_reason.replace(/\.$/, "")
        : files === 1 ? "Waits for your computer, with 1 file" : files ? t("Waits for your computer, with {count} files", { count: files }) : "Waits for your computer";
    return { key: row.id, chat: id, text: row.text, label, sending, editable: !sending && !row.tried };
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

  connect.subscribe(({ account = false } = {}) => {
    if (account) {
      rows = new Map();
      clearTimeout(timer);
      delay = RETRY_MS;
      load().then(run);
      return;
    }
    run();
  });
  App.connectTasks?.subscribe?.(({ steps, tick } = {}) => { if (!steps && !tick) run(); });
  // Another chat is on the page, and with it another row or none.
  window.addEventListener("consensio:run-registry-change", ({ detail }) => {
    if (rows.size && ["saved-view", "visible-cleared", "conversation-selected"].includes(detail?.type)) queueMicrotask(redraw);
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "hidden") load().then(run); });

  App.connectOutbox = Object.freeze({ takes, put, waiting, draw, moved, gone: id => lost(id), drop: id => { if (connect.chat(id)) change(id, () => null); } });
})();
