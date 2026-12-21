// The composer belongs to a chat: what is typed, quoted and attached for one
// chat stays with it, is there again when it is opened again, and can neither
// go out in another chat nor be lost by looking at one. "New chat" has a draft
// of its own.
//
// Which chat the field belongs to is never kept here as a second truth: it
// follows from the run registry (the chat that loads, the visible run, the
// chosen chat), and this module only exchanges the content when that changes.
// The files lie in the trays of attachments.js.

(function () {
  "use strict";

  const App = window.App = window.App || {};
  const NEW = "new";
  // A new chat with the temporary switch on (temporary-chat.js): its text is
  // nobody else's, so it never becomes the draft of a chat that is kept.
  const TEMPORARY = "temporary";
  const MAX_DRAFTS = 20;
  // Files wait in memory only (base64). Beyond this the drafts put aside
  // longest ago lose theirs.
  const MAX_FILE_CHARS = 60 * 1024 * 1024;

  // The drafts of the chats that are not on screen, oldest first:
  // key -> { text, quote, tray, temporary }.
  const drafts = new Map();
  let owner = { key: NEW };

  const field = () => document.getElementById("questionInput");
  const join = (...texts) => texts.filter(text => text?.trim()).join("\n\n");
  const chars = tray => (tray?.files || []).reduce((sum, file) => sum + (file.data?.length || 0), 0);

  function placeOf(run) {
    const temporary = run.config?.temporary === true;
    // A first message that was not sent has no row any more
    // (agent-chat.js releaseRunRow): its text is the new chat's again.
    const key = run.bookmark.released ? (temporary ? TEMPORARY : NEW) : run.bookmark.id || run.runId;
    return { key, runId: run.runId, temporary };
  }

  function place() {
    const registry = App.runRegistry;
    const opening = registry?.opening?.();
    if (opening) return { key: opening };
    const run = registry?.visible?.();
    if (run) return placeOf(run);
    const chosen = registry?.getSelectedConversationIdentity?.()?.bookmarkId;
    if (chosen) return { key: chosen };
    return App.temporaryChat?.armed?.() ? { key: TEMPORARY, temporary: true } : { key: NEW };
  }

  function take() {
    return { text: field()?.value || "", quote: App.quote?.snapshot?.() || "",
      tray: App.attachments?.exchange?.(null) || null };
  }

  function put({ text = "", quote = "", tray = null } = {}) {
    App.quote?.set?.(quote);
    if (tray) App.attachments?.exchange?.(tray);
    const input = field();
    if (!input) return;
    input.value = text;
    // Also when both drafts are empty: a dictation started for the chat before
    // ends with it (dictation.js).
    input.dispatchEvent(new Event("input", { bubbles: true }));
    window.syncDemoChipState?.();
    if (text || App.quote?.has?.() || window.pendingAttachments?.length) App.composer?.expand?.();
  }

  const holds = draft => Boolean(draft.text.trim() || draft.quote || draft.tray?.files.length || draft.tray?.reads);

  function forgetDraft(key) {
    const draft = drafts.get(key);
    // A file still being read finds its tray gone (attachments.js).
    if (draft?.tray) draft.tray.files = null;
    drafts.delete(key);
  }

  function keep(key, draft) {
    drafts.delete(key);
    if (!holds(draft)) return;
    drafts.set(key, draft);
    while (drafts.size > MAX_DRAFTS) forgetDraft(drafts.keys().next().value);
    let left = MAX_FILE_CHARS;
    for (const kept of [...drafts.values()].reverse()) {
      left -= chars(kept.tray);
      if (left < 0 && kept.tray) { kept.tray.files = null; kept.tray = null; }
    }
  }

  // The older message first, as in the field (agent-chat.js flushQueue).
  // ``after``: words of the same message that came back before these.
  function merge(draft, { text = "", quote = "", files = [], after = "" }) {
    const led = after && draft.text.startsWith(after);
    draft.text = led ? join(after, text, draft.text.slice(after.length).trimStart()) : join(text, draft.text);
    if (quote && !draft.quote) draft.quote = quote;
    if (files.length) {
      draft.tray ||= { reads: 0, files: [] };
      draft.tray.files.unshift(...files);
    }
    return draft;
  }

  function follow(event) {
    const next = place();
    // The message leaves the field with the run it became; a run that only
    // got its chat's name, or lost its row, keeps the field too.
    const moved = (event?.detail?.type === "created" && event.detail.context?.metadata.unsent)
      || (next.runId && next.runId === owner.runId) || (next.key !== owner.key && isNew(next) && isNew(owner));
    if (next.key !== owner.key) {
      const draft = drafts.get(next.key);
      drafts.delete(next.key);
      if (!moved) {
        keep(owner.key, { ...take(), temporary: owner.temporary });
        put(draft);
      } else if (draft) put(merge(take(), { ...draft, files: draft.tray?.files }));
    }
    owner = next;
    // A temporary chat's draft ends with it. While another chat only loads,
    // the temporary one is still there and may come back.
    if (!App.runRegistry?.opening?.()) {
      for (const [key, draft] of drafts) if (draft.temporary && key !== owner.key) forgetDraft(key);
    }
  }

  // The switch turned on or off over a new chat: the same field.
  const isNew = ({ key, runId }) => !runId && (key === NEW || key === TEMPORARY);

  // Logout, another account: nothing of this one stays behind.
  function forget() {
    for (const key of [...drafts.keys()]) forgetDraft(key);
    App.attachments?.exchange?.(null);
    App.quote?.clear?.();
    owner = place();
  }

  // A message that did not go out returns to its chat: into the field when
  // that chat is on screen, else into its draft. True when it is in the field.
  function giveBack(context, message) {
    follow();
    const { key, temporary } = placeOf(context);
    if (key === owner.key) {
      put(merge(take(), message));
      return true;
    }
    if (!temporary) keep(key, merge(drafts.get(key) || { text: "", quote: "", tray: null }, message));
    return false;
  }

  window.addEventListener("consensio:run-registry-change", event => {
    if (event.detail?.type === "cleared") forget();
    else follow(event);
  });
  window.addEventListener("consensio:temporary-chat", () => follow());

  App.composerDrafts = Object.freeze({
    giveBack,
    forget,
    // A deleted chat's draft goes with it.
    drop: forgetDraft,
    // Something waits that a reload would lose (app-update.js).
    waiting: () => drafts.size > 0,
  });
})();
