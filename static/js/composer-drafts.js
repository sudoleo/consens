// The composer belongs to a chat: what is typed, quoted and attached for one
// chat stays with it, is there again when it is opened again, and can neither
// go out in another chat nor be lost by looking at one. "New chat" has a draft
// of its own, and so have the new chat of each project and the message with
// which a project begins.
//
// Which chat the field belongs to is never kept here as a second truth: it
// follows from the run registry (the chat that loads, the visible run, the
// chosen chat), and this module only exchanges the content when that changes.
// The files lie in the trays of attachments.js.
//
// The words and what they quote or comment on survive a reload in this tab
// (sessionStorage), under the account they belong to, and the files with them
// (draft-files.js). A closed tab leaves them to the next one (tab-keep.js). Tool choices stay in memory, all of a temporary chat's
// draft too, and a guest's question has its own place (app-bootstrap.js).
//
// A session that ended without a logout in this browser (a login that ran out,
// a password changed elsewhere) takes the drafts off the screen, but not from
// their writer: words, quotes and files wait in this page's memory until the same account is back
// (setAside), never in the browser's store, which the next person at a shared
// computer could read. Another account, a day, or a reload ends that.

(function () {
  "use strict";

  const App = window.App = window.App || {};
  const NEW = "new";
  // A new chat with the temporary switch on (temporary-chat.js): its text is
  // nobody else's, so it never becomes the draft of a chat that is kept.
  const TEMPORARY = "temporary";
  // With the project's id: its new chat. Without one: a project that begins (chat-projects.js startsIn).
  const PROJECT = "project:";
  const MAX_DRAFTS = 20;
  // A full draft can exceed this budget with the originals of marked pictures.
  // Always keep the most recent tray with files, even across text-only drafts.
  const MAX_FILE_CHARS = 60 * 1024 * 1024;
  const STORE_KEY = "consensio.composerDrafts.v1";
  const MAX_STORED_CHARS = 200000;
  const SAVE_AFTER_MS = 400;
  const ASIDE_MS = 24 * 60 * 60 * 1000;

  // The drafts of the chats that are not on screen, oldest first:
  // key -> { text, quote, spoken, tray, mcp, temporary, secret, edits }.
  const drafts = new Map();
  let mcp;
  let owner = App.runRegistry?.opening?.() ? { key: App.runRegistry.opening(), opening: true } : { key: NEW };
  // The account whose drafts were read at load, before Firebase confirmed it.
  let account = "";
  // The one of them that stands in the field since the first frame.
  let seeded = "";
  // Only edits made in this page survive a deletion elsewhere. A chat may
  // switch in and out of the field many times without another edit.
  let restored = { text: "", edits: "" };
  const excludedFiles = new WeakSet();
  const restoredFiles = new WeakSet();
  // A failed navigation or a click on a running answer can bring the field
  // back to a chat after the only deletion notice has already arrived.
  const deletedElsewhere = new Set();
  // A local delete fences the chat before cancelling its uploads. Those
  // cancellations can return a question before drop() clears the draft.
  const rescuable = key => deletedElsewhere.has(key) && !App.runRegistry?.isBlocked?.(key);
  const freshFiles = files => files?.filter(file => !excludedFiles.has(file) && !file.previewOnly);
  // Words brought by a link or a guest's question: a draft once edited.
  let prefill = "";
  // The key prompt may close in another tab before the delayed save.
  let withheld = "";
  let beforeSecret = new WeakMap();
  // Runs whose words came back already.
  const returned = new WeakSet();
  // A first message in a project -> the draft it was.
  const began = new WeakMap();
  let stored = true;
  let saveTimer = 0;

  const field = () => document.getElementById("questionInput");
  const typed = () => field()?.value || "";
  const join = (...texts) => [...new Set(texts)].filter(text => text?.trim()).join("\n\n");
  const chars = tray => (tray?.files || []).reduce((sum, file) => sum + (file.data?.length || 0) + (file.markup?.original?.data?.length || 0), 0);

  // Opening a chat, consent and project selection can outlive the click. Compare original
  // objects: even a replacement with the same name is a different file.
  // `files` false: those still being read may follow. `now`: the words, where
  // a picture taken out meanwhile has changed them.
  function guardSend({ restoring = false, files: whole = true } = {}) {
    const quote = () => JSON.stringify(App.quote?.snapshot?.() || "");
    const files = () => (window.pendingAttachments || []).filter(file => !file.previewOnly && file.data);
    const user = window.auth?.currentUser, key = owner.key, text = typed(), quoted = quote();
    const sent = files();
    return (now = text) => {
      if (user !== window.auth?.currentUser || key !== owner.key || now !== typed() || quoted !== quote()) return false;
      if (!whole) return true;
      // Only a read from this tab's saved draft may add files after Send.
      const left = files().filter(file => !restoring || !restoredFiles.has(file) || sent.includes(file));
      return sent.length === left.length && sent.every((file, i) => file === left[i]);
    };
  }

  // IndexedDB may finish after follow() parked the sent draft. Later files
  // can share its tray. Only the exact objects sent belong to the outbox.
  function onQueued(originals, clear) {
    const user = window.auth?.currentUser, key = owner.key, text = typed();
    const quoted = JSON.stringify(App.quote?.snapshot?.() || "");
    return () => {
      if (user !== window.auth?.currentUser) return;
      if (key === owner.key) {
        if (typed() === text && JSON.stringify(App.quote?.snapshot?.() || "") === quoted) clear();
        return;
      }
      const draft = drafts.get(key);
      if (!draft || draft.text !== text || JSON.stringify(draft.quote || "") !== quoted) return;
      if (draft.tray?.files) draft.tray.files = draft.tray.files.filter(file => !originals.includes(file));
      keep(key, { ...draft, text: "", edits: "", quote: "", spoken: [] });
      save();
    };
  }

  function placeOf(run) {
    const temporary = run.config?.temporary === true;
    // A first message that was not sent has no row any more
    // (agent-chat.js releaseRunRow): its text is the new chat's again.
    // `here`: taken back by the person where it waited over the field.
    const key = !run.bookmark.released ? run.bookmark.id || run.runId
      : temporary ? TEMPORARY : run.bookmark.here && begins(owner) ? owner.key : homeOf(run);
    return { key, runId: run.runId, temporary };
  }

  // The new chat a first message was written in. The project it was to begin can stand there without it.
  function homeOf(run) {
    const from = began.get(run);
    if (!from) return NEW;
    const { projectId, planDevice, planProject } = run.config;
    const id = from.slice(PROJECT.length) || projectId || (planProject?.id ? `${planDevice}/${planProject.id}` : "");
    return id && App.chatProjects.about(id) ? PROJECT + id : from === PROJECT ? from : NEW;
  }

  function place() {
    const registry = App.runRegistry;
    const opening = registry?.opening?.();
    if (opening) return { key: opening, opening: true };
    const run = registry?.visible?.();
    if (run) return placeOf(run);
    const chosen = registry?.getSelectedConversationIdentity?.()?.bookmarkId;
    if (chosen) return { key: chosen };
    if (App.temporaryChat?.armed?.()) return { key: TEMPORARY, temporary: true };
    const project = App.chatProjects?.startsIn?.() ?? null;
    return { key: project === null ? NEW : PROJECT + project };
  }

  // While the agent asks for a key, what is typed may be that key. A chat that
  // loads has the field already, the card is still that of the chat before.
  const secretAsked = () => !owner.opening
    && Boolean(document.querySelector("#agentHold:not([hidden]) .agent-ask-secret-input"));

  function freshText(text) {
    return owner.temporary || text === withheld || secretAsked() || text === prefill ? ""
      : text === restored.text ? restored.edits : text;
  }

  function take() {
    const text = typed();
    const secret = Boolean(withheld) && text === withheld;
    const edits = freshText(text);
    return { text, edits, mcp, secret, spoken: App.dictated.pieces(field()), quote: App.quote?.snapshot?.() || "",
      tray: App.attachments?.exchange?.(null) || null };
  }

  function put({ text = "", edits = "", quote = "", spoken = [], tray = null, secret = false, mcp: tools } = {}) {
    mcp = tools;
    App.quote?.set?.(quote);
    if (tray) App.attachments?.exchange?.(tray);
    const input = field();
    if (!input) return;
    seeded = "";
    restored = secret ? { text: "", edits: "" } : { text, edits };
    input.value = text;
    App.dictated.set(input, spoken);
    // Also when both drafts are empty: a dictation started for the chat before
    // ends with it (dictation.js).
    input.dispatchEvent(new Event("input", { bubbles: true }));
    // The card on screen during the swap may still belong to the previous chat.
    withheld = secret ? text : "";
    window.syncDemoChipState?.();
    if (text || App.quote?.has?.() || window.pendingAttachments?.length) App.composer?.expand?.();
  }

  const holds = draft => Boolean(draft.text.trim() || draft.quote || draft.mcp || draft.tray?.files.length || draft.tray?.reads || draft.tray?.picks || draft.tray?.watch);

  function forgetDraft(key) {
    const draft = drafts.get(key);
    // A file still being read finds its tray gone (attachments.js).
    if (draft?.tray) draft.tray.files = null;
    drafts.delete(key);
  }

  function keep(key, draft) {
    App.chatList?.draftsChanged?.();
    drafts.delete(key);
    if (!holds(draft)) return;
    drafts.set(key, draft);
    let lost = false;
    while (drafts.size > MAX_DRAFTS) {
      const oldest = drafts.keys().next().value;
      if (drafts.get(oldest).tray?.files?.length) lost = true;
      forgetDraft(oldest);
    }
    let left = MAX_FILE_CHARS;
    for (const kept of [...drafts.values()].reverse()) {
      const size = chars(kept.tray);
      if (left === MAX_FILE_CHARS || size <= left) left -= size;
      else if (size) {
        lost = true;
        kept.tray.files = null;
        kept.tray = null;
      }
    }
    if (lost) App.showPopup?.("Draft storage is full. Some older drafts lost their files. Attach them again before sending.");
  }

  // The older message first, as in the field (agent-chat.js flushQueue).
  // ``after``: words of the same message that came back before these.
  function merge(draft, { text = "", edits = "", quote = "", spoken, tray = null, files = tray?.files || [], after = "", secret = false, mcp }) {
    const insert = (before, words) => after && before.startsWith(after)
      ? join(after, words, before.slice(after.length).trimStart()) : join(words, before);
    draft.text = insert(draft.text, text);
    if (edits) draft.edits = insert(draft.edits || "", edits);
    if (spoken?.length) draft.spoken = [...spoken, ...(draft.spoken || [])];
    if (quote) draft.quote = draft.quote ? App.quote?.both?.(draft.quote, quote) ?? draft.quote : quote;
    if (mcp && !draft.mcp) draft.mcp = mcp;
    if (secret) draft.secret = true;
    if (tray && !draft.tray) draft.tray = tray;
    else if (tray || files.length) {
      draft.tray ||= { reads: 0, files: [] };
      draft.tray.files.unshift(...files);
      if (tray) {
        // Both trays can still be waiting for a file or a picker.
        draft.tray.reads += tray.reads;
        draft.tray.picks = (draft.tray.picks || 0) + (tray.picks || 0);
        draft.tray.watch ||= tray.watch;
        tray.movedTo = draft.tray;
        tray.files = null;
      }
    }
    return draft;
  }

  // Moving the current draft must not release files of unrelated paused messages.
  function leaveReservedFiles() {
    const files = App.agentChat?.reservedFiles?.(owner.key);
    if (!files?.length) return;
    for (const file of files) excludedFiles.add(file);
    App.attachments.detachForMessage(files);
    keep(owner.key, merge(drafts.get(owner.key) || { text: "", quote: "", tray: null }, { files }));
  }

  function follow(event) {
    const next = place();
    let recover;
    // The message leaves the field with the run it became; a run that only
    // got its chat's name, or lost its row, keeps the field too.
    const sent = event?.detail?.type === "created" && event.detail.context?.metadata.unsent;
    if (sent) mcp = undefined;
    if (sent && owner.key.startsWith(PROJECT)) began.set(event.detail.context, owner.key);
    const moved = sent
      || (next.runId && next.runId === owner.runId) || (next.key !== owner.key && isNew(next) && (isNew(owner) || (next.temporary && begins(owner))));
    if (next.key !== owner.key) {
      App.pasteGuard?.cancel();
      const draft = drafts.get(next.key);
      drafts.delete(next.key);
      if (!moved) {
        // A prefill took the field from a draft: both are this chat's.
        const older = drafts.get(owner.key) || {};
        // The files of a paused message go with its queue on deletion.
        for (const file of App.agentChat?.reservedFiles?.(owner.key) || []) excludedFiles.add(file);
        const leaving = { ...merge(take(), older), temporary: owner.temporary };
        // A fenced chat is being deleted here. The caller still decides
        // between a confirmed external deletion, a local one and Undo.
        if (rescuable(owner.key)) {
          drafts.delete(owner.key);
          if (canRescue(leaving)) recover = leaving;
          else if (leaving.tray) leaving.tray.files = null;
        } else keep(owner.key, leaving);
        put(draft);
      } else {
        leaveReservedFiles();
        if (draft) put(merge(take(), draft));
      }
    }
    const changed = next.key !== owner.key;
    owner = next;
    if (recover) rescueDraft(recover);
    // A temporary chat's draft ends with it. While another chat only loads,
    // the temporary one is still there and may come back.
    if (!App.runRegistry?.opening?.()) {
      for (const [key, draft] of drafts) if (draft.temporary && key !== owner.key) forgetDraft(key);
    }
    if (changed) save();
  }

  // The switch turned on or off over a new chat: the same field.
  const isNew = ({ key, runId }) => !runId && (key === NEW || key === TEMPORARY);
  // No chat yet, in a project or in none.
  const begins = place => isNew(place) || (!place.runId && place.key.startsWith(PROJECT));

  // The field can already hold ordinary words when the card arrives.
  // Snapshot once, before the card becomes visible, never on a replay.
  function beginSecret(context) {
    const { key } = placeOf(context);
    const draft = drafts.get(key);
    const text = owner.runId === context.runId
      ? (typed() === withheld || typed() === prefill ? "" : typed())
      : (draft?.secret ? "" : draft?.text || "");
    beforeSecret.set(context, text);
  }

  function discardSecret(context, { pending = false } = {}) {
    const prior = context.bookmark.deleted ? "" : beforeSecret.get(context) || "";
    // A denied prompt may remain open if the decision did not arrive.
    if (!pending) beforeSecret.delete(context);
    const { key, temporary } = placeOf(context);
    if (owner.runId === context.runId) {
      if ((withheld && typed() === withheld) || (prior && !typed())) {
        const input = field();
        input.value = prior;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        withheld = "";
      }
    } else {
      const draft = drafts.get(key);
      if (draft?.secret || (prior && !draft?.text && !temporary)) {
        keep(key, { ...draft, text: prior, secret: false });
      }
    }
  }

  // Logout, another account: nothing of this one stays behind, also when the
  // session this page expected at load turns out to have ended.
  function forget() {
    deletedElsewhere.clear();
    beforeSecret = new WeakMap();
    // Firebase clears the registry even on first confirming this same guest.
    if (account || !begins(owner) || App.authState?.known) App.pasteGuard?.cancel();
    for (const key of [...drafts.keys()]) forgetDraft(key);
    App.attachments?.exchange?.(null);
    App.quote?.clear?.();
    mcp = undefined;
    owner = place();
    restored = { text: "", edits: "" };
    const text = typed();
    if (seeded || (withheld && text === withheld) || (account && text && text !== prefill)) put();
    withheld = "";
    App.chatList?.draftsChanged?.();
    write(null);
    App.draftFiles?.forget();
  }

  // ---- What a reload finds again -------------------------------------------
  const uidNow = () => {
    const session = App.expectedSession?.();
    // The first frame can still expect the previous account while the new
    // identity is being confirmed. Neither text nor files belong to that hint.
    const active = window.auth?.currentUser;
    if (active?.emailVerified === false || (active?.uid && active.uid !== session?.uid)) return "";
    return session?.verified && session.uid || "";
  };

  function write(record) {
    clearTimeout(saveTimer);
    try {
      if (record) window.sessionStorage.setItem(STORE_KEY, JSON.stringify(record));
      else window.sessionStorage.removeItem(STORE_KEY);
      return true;
    } catch (_) {
      // Blocked or full. The record before would bring back words sent since.
      try { window.sessionStorage.removeItem(STORE_KEY); } catch (_) { /* blocked */ }
      return !record;
    } finally { App.tabKeep?.note(STORE_KEY); }
  }

  // The chat a reload finds in the list: the server has it.
  const onServer = run => run.basis?.bookmarkId
    || (run.config?.executionMode === "agent" ? !run.metadata?.unsent : run.bookmark.uiReady);

  // The chats a reload would not find: their drafts are those of the new chat they began as.
  const lostKeys = runs => new Map(runs.filter(run => !onServer(run)).map(run => [placeOf(run).key, homeOf(run)]));

  // Keep the original identities and expiry dates until the request leaves.
  // The upload payload is a copy and is cleared as soon as the upload ends.
  const sendingFiles = new WeakMap();
  function sending(run, originals) {
    if (originals?.length && !run.config.temporary) sendingFiles.set(run, originals);
  }

  // What draft-files.js keeps, and what it brings back: [chat, files] each.
  function files(expiredAccount = "") {
    const lost = lostKeys(App.runRegistry?.list?.() || []);
    const all = new Map();
    const add = (key, some) => {
      const place = lost.get(key) || key;
      if (some?.length) all.set(place, [...(all.get(place) || []), ...some]);
    };
    for (const run of App.runRegistry?.list?.() || []) {
      if (!run.metadata?.unsent || !App.runRegistry.isExecuting(run.runId)) {
        sendingFiles.delete(run);
        continue;
      }
      if (run.config.temporary || run.bookmark.deleted) continue;
      // setAside runs after Firebase has already cleared currentUser.
      if (expiredAccount ? run.auth.uid !== expiredAccount : !App.runRegistry.isAuthCurrent(run)) continue;
      const uploading = App.agentChat?.pausedUpload?.(run) || sendingFiles.get(run);
      if (uploading?.length) add(placeOf(run).key, uploading);
    }
    if (!owner.temporary) {
      if (rescuable(owner.key)) add(NEW, freshFiles(window.pendingAttachments));
      else add(owner.key, window.pendingAttachments);
    }
    for (const [key, draft] of drafts) if (!draft.temporary) add(key, draft.tray?.files);
    return [...all];
  }
  function addFiles(key, some) {
    for (const file of some) { excludedFiles.add(file); restoredFiles.add(file); }
    // A restore can race a new pick and can include several queued
    // messages. Let the tray flag any excess instead of losing files.
    if (key !== owner.key) {
      const draft = drafts.get(key) || { text: "", quote: "", tray: null };
      keep(key, merge(draft, { files: some }));
      return;
    }
    window.pendingAttachments.unshift(...some);
    window.renderAttachmentChips();
  }

  // The words of every draft, what they quote and which were dictated,
  // [chat, text, quote, spoken] each, the oldest first.
  function words() {
    const runs = App.runRegistry?.list?.() || [];
    const lost = lostKeys(runs);
    const texts = new Map();
    const add = (key, text, quote, spoken) => {
      const place = lost.get(key) || key;
      const [before = "", quoted = "", heard = []] = texts.get(place) || [];
      if (text?.trim() || quote) texts.set(place, [text?.trim() ? join(before, text) : before,
        quoted && quote ? App.quote?.both(quoted, quote) || quoted : quoted || quote || "", text?.trim() && spoken ? [...heard, ...spoken] : heard]);
    };
    // A message no server has: on its way, or failed beside a newer draft and
    // only in the thread since (agent-chat.js restoreUnsentDraft).
    for (const run of runs) {
      const { key, temporary } = placeOf(run);
      const edit = run.metadata?.waitingDraft;
      if (edit && !temporary && !run.bookmark.deleted && App.runRegistry.isAuthCurrent(run)) add(key, edit.text, edit.quote, edit.spoken);
      const waits = App.runRegistry.isExecuting(run.runId) || run.metadata?.threadOnly;
      if (run.metadata?.unsent && !temporary && !returned.has(run) && waits) {
        const text = join(run.metadata.draftQuestion, ...(run.metadata.queue || []).map(item => item.text));
        const spoken = [run.metadata, ...(run.metadata.queue || [])].flatMap(item => item.spoken || []);
        if (rescuable(key) && App.runRegistry.isAuthCurrent(run)) add(NEW, text, "", spoken);
        else add(key, text, run.metadata.quotedContext, spoken);
      }
      // Reloading during the prompt should recover only the pre-prompt text.
      if (!temporary && beforeSecret.has(run) && !run.bookmark.deleted && App.runRegistry.isAuthCurrent(run)) {
        add(key, beforeSecret.get(run));
      }
    }
    const spoken = App.dictated.pieces(field());
    if (rescuable(owner.key)) add(NEW, freshText(typed()), "", spoken);
    else if (!owner.temporary) add(owner.key, !secretAsked() && typed() !== prefill && typed() !== withheld ? typed() : "", App.quote?.snapshot?.(), spoken);
    for (const [key, draft] of [...drafts].reverse()) if (!draft.temporary) add(key, draft.secret ? "" : draft.text, draft.quote, draft.spoken);
    let left = MAX_STORED_CHARS;
    const list = [...texts].map(([key, [text, quote, spoken]]) => spoken.length ? [key, text, quote, spoken] : quote ? [key, text, quote] : [key, text]).filter(([, text, quote, spoken]) => {
      const size = text.length + (quote ? JSON.stringify(quote).length : 0) + (spoken ? JSON.stringify(spoken).length : 0);
      if (size > left) return false;
      left -= size;
      return true;
    }).slice(0, MAX_DRAFTS);
    return { list: list.reverse(), whole: list.length === texts.size };
  }

  // Not the draft in the field: one sees it, and the list would jump with
  // its first letter. It joins the others when the field goes elsewhere, or
  // a page without one stands in its place.
  // Only what can be resumed in the composer. Recovery copies of messages
  // already on their way, tool choices and unfinished file reads don't count.
  function marked() {
    const keys = new Set();
    if (!account || uidNow() !== account || window.auth?.currentUser?.uid !== account
      || window.__consensioAuthState?.known === false) return keys;
    const ready = files => files?.some(file => file?.data && !file.previewOnly && !file.loading);
    const words = text => text !== prefill && text.trim();
    for (const [key, draft] of drafts) {
      if (key === owner.key || draft.temporary || draft.secret) continue;
      if (words(draft.text) || draft.quote || ready(draft.tray?.files)) keys.add(key);
    }
    const text = typed(), covered = document.body.matches(".is-watch-view:not(.is-project-view)");
    if (covered && !owner.temporary && !secretAsked() && !(withheld && text === withheld)
      && (words(text) || App.quote?.has?.() || ready(window.pendingAttachments))) keys.add(owner.key);
    return keys;
  }

  function save() {
    App.chatList?.draftsChanged?.();
    App.draftFiles?.save();
    const uid = uidNow();
    if (!uid) { write(null); return; }
    const { list, whole } = words();
    stored = write(list.length ? { uid, drafts: list } : null) && whole;
  }

  // A requested update may carry saved drafts across, unlike a background
  // update. Never turn memory-only input into a persistent draft for it.
  async function saveForReload() {
    const uid = account;
    const safe = () => account === uid && uidNow() === uid && (window.auth?.currentUser?.uid || "") === uid
      && !owner.temporary && !App.temporaryChat?.shown?.() && !aside && !App.deviceStore?.holding?.()
      && !mcp && !secretAsked() && !(typed() && (typed() === withheld || typed() === prefill))
      && !App.attachments?.isImporting?.()
      && ![...drafts.values()].some(draft => draft.temporary || draft.secret || draft.mcp || draft.tray?.reads);
    if (!safe()) return false;
    if (!uid) return !typed() && !drafts.size && !App.quote?.has?.() && !window.pendingAttachments?.length;
    if (!await App.draftFiles.flush() || !safe()) return false;
    // The writer may have kept typing while IndexedDB was busy.
    save();
    return stored;
  }

  // Before the page of an ended session is cleared (firebase.js). Whether
  // there were words to keep.
  let aside = null;
  function setAside() {
    if (!account) return false;
    App.deviceStore?.setAside?.(account);
    const { list } = words();
    const chat = begins(owner) || owner.temporary ? "" : owner.key;
    const kept = new Map(list.map(([key, text, , spoken]) => [key, { text, quote: "", spoken, files: [] }]));
    const at = key => kept.get(key) || kept.set(key, { text: "", quote: "", files: [] }).get(key);
    for (const [key, some] of files(account)) {
      const own = some.filter(App.draftFiles?.keepable || (() => false));
      if (own.length) at(key).files = own.map(App.draftFiles.copy).filter(Boolean);
    }
    const lost = lostKeys(App.runRegistry?.list?.() || []);
    const quotes = [[owner, App.quote?.snapshot?.()], ...[...drafts].map(([key, draft]) => [{ key, temporary: draft.temporary }, draft.quote])];
    for (const [{ key, temporary }, quote] of quotes) if (quote && !temporary) at(lost.get(key) || key).quote ||= quote;
    const paused = App.agentChat?.pausedAside?.(account) || [];
    if (!kept.size && !chat && !paused.length) return false;
    const mine = aside = { uid: account, at: Date.now(), chat, paused, drafts: [...kept] };
    setTimeout(() => { if (aside === mine) aside = null; }, ASIDE_MS);
    return kept.size > 0 || paused.length > 0;
  }

  // The same account is back: its words are drafts again, and it stands in the
  // chat it was in, unless something else was begun meanwhile.
  function takeBack(uid) {
    const kept = aside;
    if (uid || !(Date.now() - kept?.at < ASIDE_MS)) aside = null;
    if (!uid || kept?.uid !== uid || !(Date.now() - kept.at < ASIDE_MS)) return;
    follow();
    App.agentChat?.takePausedBack?.(kept.paused);
    for (const [key, draft] of kept.drafts) {
      for (const file of draft.files) excludedFiles.add(file);
      keep(key, merge(drafts.get(key) || { text: "", quote: "", tray: null }, draft));
    }
    if (typed().trim() || !begins(owner)) return;
    const waiting = drafts.get(owner.key);
    drafts.delete(owner.key);
    if (waiting) put(waiting);
    else if (kept.chat) window.openBookmark?.(kept.chat, { quiet: true, unasked: true });
  }

  // Nobody could say yet whose page this is: read once that is known.
  let unread = false;
  function readLate() {
    if (!unread || !uidNow()) return;
    follow();
    read();
    const waiting = drafts.get(owner.key);
    if (!waiting || typed().trim()) return;
    drafts.delete(owner.key);
    put(waiting);
  }
  function read() {
    let record = null;
    try { record = JSON.parse(window.sessionStorage.getItem(STORE_KEY) || "null"); } catch (_) { /* blocked or broken */ }
    account = uidNow();
    unread = !account;
    if (unread) return;
    const mine = one => (one?.uid === account && Array.isArray(one.drafts) ? one.drafts : []);
    // What closed tabs left behind, or the app before iOS ended it. Words for
    // no chat yet are only expected back for a day.
    const left = (App.tabKeep?.take(STORE_KEY) || []).flatMap(({ at, value }) => {
      try { return mine(JSON.parse(value)).filter(([key]) => key !== NEW || Date.now() - at < ASIDE_MS); } catch (_) { return []; }
    });
    for (const entry of [...left, ...mine(record)].slice(-MAX_DRAFTS)) {
      if (typeof entry?.[0] === "string" && typeof entry[1] === "string") keep(entry[0], { text: entry[1], quote: entry[2] || "", tray: null,
        ...(Array.isArray(entry[3]) ? { spoken: entry[3].filter(piece => typeof piece === "string") } : {}) });
    }
  }
  read();
  // They are this tab's now, also if it closes before anything is typed.
  if (drafts.size) document.addEventListener("DOMContentLoaded", () => save(), { once: true });

  // app-bootstrap.js, before the first paint: the draft of the chat that opens.
  function first() {
    const { text = "", quote, spoken } = drafts.get(owner.key) || {};
    restored = { text, edits: "" };
    seeded = text;
    drafts.delete(owner.key);
    App.dictated.set(field(), spoken, text);
    // composer-quote.js is not there yet.
    if (quote) document.addEventListener("DOMContentLoaded", () => {
      if (App.quote && !App.quote.has()) App.quote.set(quote);
    }, { once: true });
    return seeded;
  }

  document.addEventListener("input", event => {
    if (event.target !== field()) return;
    clearTimeout(saveTimer);
    if (!typed() || secretAsked() || (withheld && event instanceof InputEvent)) withheld = typed();
    // Sent, or taken back: gone from the store at once.
    if (!typed()) { seeded = ""; save(); }
    else saveTimer = setTimeout(save, SAVE_AFTER_MS);
  }, true);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
  window.addEventListener("consensio:auth-state", event => {
    if ((event.detail?.uid || "") !== account) {
      if (account) forget();
      else App.pasteGuard?.cancel();
    }
    const back = !account;
    if (back) readLate();
    account = event.detail?.uid || "";
    if (back || !account) takeBack(account);
    save();
  });

  // A message that did not go out returns to its chat: into the field when
  // that chat is on screen, else into its draft. True when it is in the field.
  function giveBack(context, message) {
    follow();
    if (message.text) returned.add(context);
    const { key, temporary } = placeOf(context);
    const here = key === owner.key;
    const back = { edits: message.text, ...message };
    if (here) put(merge(take(), back));
    else if (!temporary && rescuable(key)) {
      const draft = merge({ text: "" }, back);
      if (canRescue(draft)) rescueDraft(draft, message.after);
    } else if (!temporary) keep(key, merge(drafts.get(key) || { text: "", quote: "", tray: null }, back));
    save();
    return here;
  }

  // The project is gone, and not by the person who wrote for it here: into another new chat.
  function leaveProject(id, to = null) {
    const from = PROJECT + id, key = to === null ? NEW : PROJECT + to;
    if (owner.key === from) owner = { key };
    for (const place of owner.key === key ? [from, key] : [from]) {
      const draft = drafts.get(place);
      if (!draft) continue;
      drafts.delete(place);
      if (owner.key === key) put(merge(take(), draft));
      else keep(key, merge(drafts.get(key) || { text: "", quote: "", tray: null }, draft));
    }
    save();
  }

  // What stands in the field moves on into another chat (agent-chat.js
  // startElsewhere): out of this one, and into the one on screen by then,
  // ahead of what that one's draft held.
  function lift() {
    follow();
    leaveReservedFiles();
    const message = take();
    put();
    return message;
  }
  function land(message) {
    follow();
    const own = take();
    const text = message.text?.trim() && !own.text.includes(message.text) ? message.text : "";
    put(merge(own, { ...message, text, edits: text && (message.edits ?? text) }));
    save();
  }

  // Slot counts for reads are per tray. Move the whole tray when there is
  // room, so callbacks for either draft still reach their original files.
  function rescueFiles(own, tray) {
    const missed = [];
    let room = App.attachments.maxFiles - (own.tray?.files.length || 0) - (own.tray?.reads || 0);
    // A failed send can return more files than fit. An open picker only needs space once a file is chosen.
    const moving = !tray.reads || tray.reads <= room;
    if (moving) room -= tray.reads;
    else missed.push(App.t("The file could not be read. Please try again."));
    tray.files = tray.files.filter(file => {
      if (room > 0 && (!file.loading || moving)) { room--; return true; }
      missed.push(App.t("Couldn’t take {name} along. Attach it again.", { name: file.name }));
      return false;
    });
    if (moving) merge(own, { tray });
    else {
      merge(own, { files: tray.files });
      tray.files = null;
    }
    return missed.join(" ");
  }

  function canRescue(draft) {
    return account && account === window.auth?.currentUser?.uid && draft && !draft.temporary && !draft.secret;
  }

  // The previous chat may own the field again. Merge only with New chat.
  function rescueDraft({ edits: text = "", tray, spoken }, after = "") {
    if (tray) tray.files = freshFiles(tray.files);
    if (!text.trim() && !tray?.files.length && !tray?.reads && !tray?.picks && !tray?.watch) return;
    const here = owner.key === NEW;
    const own = here ? take() : drafts.get(NEW) || { text: "" };
    const warning = tray && rescueFiles(own, tray);
    merge(own, { text, edits: text, after, spoken });
    if (here) put(own);
    else keep(NEW, own);
    if (warning) {
      if (App.composerNotice) App.composerNotice.show(warning, { tone: "error" });
      else App.showPopup?.(warning);
    }
  }

  window.addEventListener("consensio:run-registry-change", event => {
    if (event.detail?.type === "finished" && event.detail.context?.metadata.hold?.ask === "secret") {
      discardSecret(event.detail.context);
    }
    if (event.detail?.type === "cleared") {
      forget();
      // The next user can type while Firebase is still loading that account.
      const user = window.auth?.currentUser;
      account = user?.emailVerified === false ? "" : user?.uid || "";
    } else follow(event);
  });
  window.addEventListener("consensio:temporary-chat", () => follow());

  App.composerDrafts = Object.freeze({
    first, secretAsked, uidNow, saveForReload, guardSend, onQueued,
    get mcp() { return mcp; },
    setMcp: value => { mcp = value; },
    // Words the field got from elsewhere (app-bootstrap.js).
    prefilled: text => { prefill = text; },
    // Nothing typed since the page loaded: empty, or the draft as it was.
    untouched: () => !typed().trim() || typed() === seeded,
    giveBack,
    beginSecret,
    discardSecret,
    // Another new chat has the field (chat-projects.js).
    follow: () => follow(),
    leaveProject,
    // The project in whose new chat the words of a message that was not sent are, "" for one that begins, else null.
    projectOf(run) {
      const { key } = placeOf(run);
      return key.startsWith(PROJECT) ? key.slice(PROJECT.length) : null;
    },
    lift,
    land,
    files,
    originalsFor(run) {
      const { key } = placeOf(run);
      const originals = key === owner.key ? window.pendingAttachments : drafts.get(key)?.tray?.files;
      return (originals || []).filter(file => !file.previewOnly && file.data);
    },
    sending,
    addFiles,
    discardFiles(key, matches) {
      if (owner.key === key) App.attachments?.detachForMessage?.((window.pendingAttachments || []).filter(matches));
      const tray = drafts.get(key)?.tray;
      if (tray?.files) tray.files = tray.files.filter(file => !matches(file));
      save();
    },
    current: () => owner.key,
    marked,
    save,
    setAside,
    forget,
    // A deleted chat's draft goes with it.
    drop: (key, { rescue = false } = {}) => {
      const draft = drafts.get(key);
      // A running answer can keep the field until the reader leaves. Another
      // tab only announces the deletion once, before the next words are typed.
      if (rescue) deletedElsewhere.add(key);
      else deletedElsewhere.delete(key);
      const recover = rescue && canRescue(draft);
      for (const run of App.runRegistry?.list?.() || []) if (placeOf(run).key === key) beforeSecret.delete(run);
      App.agentChat?.dropPaused?.(key);
      App.draftFiles?.drop?.(key);
      if (recover) {
        drafts.delete(key);
        rescueDraft(draft);
      } else forgetDraft(key);
      save();
    },
    // Something waits that a reload would lose (app-update.js).
    waiting: () => Boolean(mcp || aside || App.deviceStore?.holding?.()) || [...drafts.values()].some(draft =>
      !stored || draft.tray?.files.length || draft.tray?.reads || draft.tray?.picks || draft.mcp || draft.temporary || draft.secret),
  });
})();
