// App.connectMemory: what the AI of a chat on the user's computer changed in
// their memory, under its answer (connect/memory.mjs, connect_memory.py). The
// answer names only which changes those are. What they say, and whether one is
// undone or can be, comes from the account's change log, so it is right after
// a reload, on another device and after an Undo in Settings, and no computer
// can put other words beside Undo. A change the log no longer has (30 days, or
// the memory was cleared) is not shown.
(function () {
  "use strict";
  const App = window.App;
  const FRESH_MS = 30000;
  // Answers that show changes: body -> { key, refs }.
  const shown = new Map();
  // The log as last read: { uid, at, asked, entries }. `asked` are the changes
  // it was searched for, so one that is gone is not asked for again and again.
  let log = null;

  async function fetchLog(user) {
    const response = await fetch("/api/my/memory/changes", { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
    if (!response.ok) throw new Error("not read");
    const { changes } = await response.json();
    return new Map(changes.filter(change => change.source === "agent").map(change => [change.id, change]));
  }

  function read(refs) {
    const user = window.auth?.currentUser;
    if (!user) return Promise.resolve(null);
    const ids = refs.map(ref => ref.change_id);
    const fits = log?.uid === user.uid && (!log.entries || (Date.now() - log.at < FRESH_MS && ids.every(id => log.entries.has(id) || log.asked.has(id))));
    if (!fits) {
      const mine = log = { uid: user.uid, at: Date.now(), asked: new Set(log?.asked), entries: null };
      mine.reading = fetchLog(user).then(entries => {
        mine.entries = entries;
        return entries;
      }, () => {
        // The next look asks again, but not at once.
        mine.entries = new Map();
        mine.failed = true;
        return null;
      });
    }
    ids.forEach(id => log.asked.add(id));
    return log.failed ? Promise.resolve(null) : log.reading;
  }

  async function show(body, key, refs) {
    shown.set(body, { key, refs });
    const uid = window.auth?.currentUser?.uid;
    const entries = await read(refs);
    // Another answer stands there by now, or another account is signed in.
    if (App.agentMemory.wanted(body) !== key || window.auth?.currentUser?.uid !== uid) return;
    // Not read: what stands there stays.
    if (!entries) return;
    const changes = [...new Set(refs.map(ref => ref.change_id))].flatMap(id => {
      const change = entries.get(id);
      return change ? change.ops.map(op => ({ change_id: id, op: op.op, item_id: op.item_id, text: (op.after || op.before)?.text,
        undone: change.undone === true, undoable: change.undoable === true })) : [];
    });
    App.agentMemory.draw(body, { key, changes });
  }

  function again() {
    for (const [body, { key, refs }] of shown) {
      if (body.isConnected && App.agentMemory.wanted(body) === key) show(body, key, refs);
      else shown.delete(body);
    }
  }
  window.addEventListener("consensio:memory-changed", () => { log = null; again(); });
  // It may have been undone on another device meanwhile.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - (log?.at || 0) > FRESH_MS) again(); });

  App.connectMemory = { show };
})();
