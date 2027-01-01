// App.connectReader: reads one answer that is a chat of its own on the user's
// computer but part of another one there (docs/connect.md, "Helpers", "Several
// models at once"): live while it is written, else as it was kept. The window
// of a helper (helper-window.js) and the answers side by side
// (connect-several.js) draw from what stands in the reader.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // New words are drawn at most this often; the poll brings them in bundles.
  const DRAW_MS = 120;
  const TEXT_CHARS = 200000;
  const words = value => (typeof value === "string" ? value.slice(0, TEXT_CHARS) : "");

  // `changed()` after everything new, `took(event)` for each step, `over(turn)`
  // once at the end, `again()` when it goes on after that. Null for what is no
  // chat of a computer.
  function open({ helper, device, deadline = false, changed = () => {}, took = () => {}, over = () => {}, again: goesOn = () => {} }) {
    const chat = App.connect?.chatId?.(device, helper?.id);
    if (!chat) return null;
    const uid = window.auth?.currentUser?.uid || null;
    const control = new AbortController();
    const { signal } = control;
    // What it answers now stands in `now`, what it answered before in `earlier`.
    const own = { helper, device, chat, uid, asked: "", now: null, earlier: [], turn: null, events: [], text: "", failed: false, headers, close, load, told,
      // What it asks the person (connect-hold.js), the answer on its way and why the last one did not arrive.
      hold: null, deciding: "", trouble: "", redraw: () => { if (!signal.aborted) changed(); }, decided };
    const answered = new Set();
    let loading = false, again = false, watch = null, timer = 0, round = 0;

    // Only ever with the sign-in of the account that opened it. A message or a
    // Stop still goes out when the reader is closed behind it.
    async function headers() {
      const user = window.auth?.currentUser;
      const token = user && (user.uid || null) === uid ? await user.getIdToken() : null;
      if (!token || window.auth.currentUser !== user) throw new DOMException("Another account", "AbortError");
      return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    }

    function saved() {
      return deadline ? App.withRequestDeadline(read, { signal }) : read(signal);
    }
    async function read(signal) {
      let asked = "", cursor = "";
      const earlier = [];
      for (;;) {
        const response = await App.connect.fetch(`/bookmarks/${encodeURIComponent(chat)}/conversation?limit=20${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
          { headers: await headers(), cache: "no-store", signal });
        if (!response.ok) throw Object.assign(new Error("helper"), { status: response.status });
        const data = await response.json();
        const turns = Array.isArray(data.turns) ? data.turns : [];
        // One that went on after it was cut off has several; what it was there for stands in the first.
        const { request } = own.helper;
        // A helper can already be working on its next request in this chat.
        const current = data.running?.client_request_id;
        const running = request && current && current !== request ? null : data.running || null;
        asked ||= turns[0]?.question || running?.question || "";
        const turn = (request ? turns.find(one => one.client_request_id === request) : turns.at(-1)) || null;
        const next = data.has_more === true && data.next_cursor !== cursor ? data.next_cursor || "" : "";
        earlier.push(...turns.slice(0, turn ? turns.indexOf(turn) : turns.length));
        if (!turn && next) { cursor = next; continue; }
        return { turn, running: turn ? null : running, asked, earlier, now: turn || running };
      }
    }

    // One at a time, and an answer that was found stays: of two that overlap
    // the older one can come last and knows nothing of the end.
    async function load() {
      if (own.turn || signal.aborted) return;
      if (loading) { again = true; return; }
      loading = true;
      again = false;
      const at = round;
      try {
        const found = await saved();
        if (signal.aborted) return;
        if (at !== round) { again = true; return; }
        Object.assign(own, { asked: found.asked, now: found.now, earlier: found.earlier });
        if (found.turn) ended(found.turn);
        else asks(found.running?.hold);
        own.failed = false;
        own.error = null;
        own.loaded = true;
        changed();
        if (!own.turn && own.helper.request) follow();
      } catch (error) {
        if (signal.aborted || at !== round) return;
        own.error = error;
        own.failed = !own.turn;
        changed();
      } finally {
        loading = false;
        if (again && !watch) load();
      }
    }

    // The stream may bring the same question again after it was answered here.
    function asks(hold) {
      const next = hold && typeof hold.id === "string" && !answered.has(hold.id) ? hold : null;
      // A replay keeps the very card whose answer may still be travelling.
      if (own.hold === next || (own.hold && next && App.holdGuard.same(App.holdGuard.seen(own.hold), App.holdGuard.seen(next)))) return false;
      own.deciding = own.trouble = "";
      own.hold = next;
      return true;
    }
    function decided(id) {
      answered.add(id);
      if (own.hold?.id === id) asks(null);
    }

    function ended(turn) {
      own.turn ||= turn;
      asks(null);
      for (const event of own.turn.agent_activity || []) took(event);
      over(own.turn);
    }

    // The live text of the run, by the same way a chat follows one that another
    // page began (agent-live.js).
    function follow() {
      if (watch) return;
      const seen = App.agentLive.sequence(), at = round;
      const late = () => signal.aborted || at !== round;
      watch = App.agentLive.watch({ chatId: chat, requestId: own.helper.request, headers, signal, cursor: () => seen.last, paused: () => Boolean(own.hold),
        deliver(type, data, seq) {
          if (late() || !seen.accept(seq, type) || !data) return;
          if (type === "delta") own.text += words(data.text);
          else if (type === "reset") own.text = words(data.text);
          else if (type === "activity") {
            if (data.kind === "status" && data.clear_response) own.text = "";
            App.agentActivity.receive(own.events, data);
            took(data);
          } else if (type === "hold") {
            // A saved question may already be ahead of the live cursor.
            if (data.hold && answered.has(data.hold.id)) return;
            if (!data.hold && data.id && data.id !== own.hold?.id) return;
            if (asks(data.hold)) changed();
            return;
          } else return;
          timer ||= setTimeout(() => { timer = 0; if (!signal.aborted) changed(); }, DRAW_MS);
        },
        async recover() {
          const found = await saved().catch(() => null);
          if (late()) return null;
          // A helper waiting for an answer may send no more frames.
          if (found && !found.turn && asks(found.running?.hold)) changed();
          return !found ? "offline" : found.running ? "running" : found.turn ? { ok: true, status: 200, data: { turn: found.turn } } : null;
        } });
      watch.reconnect();
      watch.finished.then(async result => {
        // A last word that names no turn: what the computer kept says it.
        const turn = result?.data?.turn || result?.data?.saved_answer?.turn || (!late() && (await saved().catch(() => null))?.turn) || null;
        if (late()) return;
        watch = null;
        if (turn) ended(turn);
        own.failed = !own.turn;
        changed();
      });
    }

    // The entry learned something new while it is read.
    function told(next) {
      const before = own.helper;
      const other = next.request !== before.request;
      // It went on: an older entry of the chat still says how it was then.
      if (other && next.since < before.since) return;
      own.helper = next;
      if (other && before.request && next.request) {
        round += 1;
        answered.clear();
        watch?.stop();
        watch = null;
        if (own.turn) own.earlier = [...own.earlier, own.turn];
        Object.assign(own, { turn: null, now: null, events: [], text: "", failed: false, error: null, loaded: false });
        asks(null);
        goesOn();
        changed();
        load();
        return;
      }
      if (before.state === next.state && before.wakes === next.wakes && before.code === next.code &&
          before.waiting === next.waiting && before.away === next.away) return;
      if (before.state === "queued" && next.request && !watch && !own.turn) load();
      else changed();
    }

    function close() {
      clearTimeout(timer);
      control.abort();
    }

    return own;
  }

  App.connectReader = Object.freeze({ open });
})();
