// =====================================================================
// chat-pages.js
// App.chatPages: the messages of the chats opened last, as far back as this
// page has them. A chat opens with its newest page (firebase.js); the pages
// before come when somebody reads up to them (thread-history.js).
//
// The oldest turn of an unfinished list carries `earlier: {chat, chatId, cursor}`.
// That mark travels with the turns through run-registry.js and the caches, so
// any copy of the newest turns finds the ones before it here again.
//
// Turns here are as thread-history.js draws them, oldest first.
//
// Exports: window.App.chatPages, and the event consensio:chat-pages {chat}
// after earlier turns came
//   learn(chat, turns)   what is known now: `turns` and the ones held before
//   join(turns)          the same for turns that name their chat by the mark
//   turns(chat)          what is known, oldest first
//   has(chat, turnId)    whether that turn is here, or cannot come any more
//   older(chat)          loads the page before; the turns that came
//   until(chat, turnId)  loads pages up to that turn (all of them without one)
//   changed(chat, turn)  a saved turn moved on (its review ended)
//   forget(chat)
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEEP = 12;
  const idOf = turn => String(turn?.turn_id || turn?.id || "");
  // chat -> { turns, loading, cursors }
  const known = new Map();

  function hold(chat, turns) {
    const entry = known.get(chat) || { turns, loading: null };
    if (entry.turns[0]?.earlier?.cursor !== turns[0]?.earlier?.cursor) entry.cursors = null;
    known.delete(chat);
    entry.turns = turns;
    known.set(chat, entry);
    while (known.size > KEEP) known.delete(known.keys().next().value);
    return turns;
  }

  // The newest page moves on with every message: the turns held before it go
  // in front as long as the two overlap. Without that there is a gap, and what
  // is held is let go.
  function learn(chat, turns) {
    if (!chat || !turns.length) return turns;
    const held = known.get(chat)?.turns || [];
    const at = turns[0].earlier ? held.findIndex(turn => idOf(turn) === idOf(turns[0])) : -1;
    return hold(chat, at > 0 ? [...held.slice(0, at), ...turns] : turns);
  }
  const join = turns => (turns[0]?.earlier ? learn(turns[0].earlier.chat, turns) : turns);

  const has = (chat, turnId) => {
    const turns = known.get(chat)?.turns;
    return Boolean(turns) && (!turns[0]?.earlier || turns.some(turn => idOf(turn) === turnId));
  };

  // One request for a page, however many wait for it.
  function older(chat) {
    const entry = known.get(chat);
    const mark = entry?.turns[0]?.earlier;
    if (!mark) return Promise.resolve([]);
    if (entry.loading) return entry.loading;
    const load = App.bookmarkUi.earlierPage(chat, mark.cursor).then(({ turns, cursor, chatId }) => {
      // Left behind by another account, or by a newer list of this chat.
      if (known.get(chat) !== entry || entry.turns[0]?.earlier?.cursor !== mark.cursor) return [];
      // Never splice a different conversation into the one on screen.
      // Keep the last working cursor for a manual retry on a broken page.
      if (mark.chatId && mark.chatId !== chatId) throw new Error("Chat changed");
      const seen = entry.cursors ??= new Set();
      if (cursor && (cursor === mark.cursor || seen.has(cursor))) throw new Error("Repeated page");
      seen.add(mark.cursor);
      const here = new Set(entry.turns.map(idOf));
      const fresh = turns.filter(turn => {
        const id = idOf(turn);
        if (here.has(id)) return false;
        here.add(id);
        return true;
      });
      const [first, ...rest] = [...fresh, ...entry.turns];
      const { earlier: _, ...plain } = first;
      entry.turns = [cursor ? { ...plain, earlier: { ...mark, cursor } } : plain, ...rest];
      window.dispatchEvent(new CustomEvent("consensio:chat-pages", { detail: { chat } }));
      return entry.turns.slice(0, fresh.length);
    }).finally(() => { if (entry.loading === load) entry.loading = null; });
    entry.loading = load;
    return load;
  }

  async function until(chat, turnId = "") {
    const entry = known.get(chat);
    while (entry?.turns[0]?.earlier && !(turnId && has(chat, turnId))) {
      await older(chat);
      if (known.get(chat) !== entry) return [];
    }
    return known.get(chat)?.turns || [];
  }

  function changed(chat, turn) {
    const entry = known.get(chat);
    if (!entry) return;
    const at = entry.turns.findIndex(item => idOf(item) === idOf(turn));
    if (at >= 0) entry.turns = [...entry.turns.slice(0, at), { ...entry.turns[at], ...turn }, ...entry.turns.slice(at + 1)];
  }

  let uid = null;
  window.addEventListener("consensio:auth-state", event => {
    const now = event.detail?.uid || "";
    if (uid !== null && now !== uid) known.clear();
    uid = now;
  });

  App.chatPages = Object.freeze({ learn, join, turns: chat => known.get(chat)?.turns || [], has, older, until, changed, forget: chat => known.delete(chat) });
})();
