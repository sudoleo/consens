// Account and generation are captured before this file loads. An archive
// request made by one account must never run with another account's rights.
(function () {
  "use strict";
  const App = window.App;
  const place = id => App.connect?.chat?.(id) || null;
  // A computer takes 600 requests a minute.
  const TOGETHER = 8;

  async function one(action, id, user, check) {
    check();
    const headers = { Authorization: `Bearer ${await user.getIdToken(false)}`, "Content-Type": "application/json" };
    check();
    const response = action === "delete" ? await App.connect.fetch(`/chats/${encodeURIComponent(id)}`, { method: "DELETE", headers, keepalive: true })
      : await App.connect.fetch(`/bookmarks/${encodeURIComponent(id)}/archive`, { method: "PATCH", headers, body: JSON.stringify({ archived: action === "archive" }) });
    check();
    if (response.ok) return "done";
    const code = response.status === 404 ? (await response.json().catch(() => ({}))).code : "";
    check();
    return code !== "chat_not_found" ? "failed" : action === "delete" ? "done" : "missing";
  }

  async function send(action, ids, user, generation) {
    function check() {
      if (!user || window.auth?.currentUser !== user || App.authState?.generation !== generation)
        throw Object.assign(new Error("Account changed"), { stale: true });
    }
    const outcome = { done: new Set(), missing: new Set(), failed: new Set() };
    const line = [...ids];
    let stale = null;
    await Promise.all(Array.from({ length: Math.min(TOGETHER, line.length) }, async () => {
      while (line.length && !stale) {
        const id = line.shift();
        try { outcome[await one(action, id, user, check)].add(id); }
        catch (error) {
          if (error?.stale) stale = error;
          outcome.failed.add(id);
        }
      }
    }));
    if (stale) throw stale;
    return outcome;
  }

  async function load(show, user, generation) {
    const { connect } = App;
    if (!connect?.allowed().length) return [];
    const current = () => window.auth?.currentUser === user && App.authState?.generation === generation;
    if (connect.status() !== "ready") await connect.load();
    if (!current()) return [];
    const left = [];
    await Promise.all(connect.devices().map(async device => {
      // One that is away may have none: only a known program is named.
      if (!device.online) { if (connect.knows(device.id) || hasChats(device.id)) left.push(device.name); return; }
      if (!connect.knows(device.id)) return;
      try {
        // The size limit in the store can make even a middle page short.
        const seen = new Set();
        let cursor = "";
        while (current()) {
          seen.add(cursor);
          const data = await connect.archivePage(device.id, cursor);
          if (!current() || show((data.bookmarks || []).filter(chat => chat.archived)) === false) return;
          if (!data.has_more) break;
          cursor = data.next_cursor;
          if (typeof cursor !== "string" || seen.has(cursor)) { left.push(device.name); break; }
        }
      } catch (error) {
        if (error?.name === "AbortError") return;
        console.warn("Archive of a computer unavailable:", error);
        left.push(device.name);
      }
    }));
    return left;
  }
  const hasChats = device => (window.bookmarksData || []).some(item => place(item?.id)?.device === device);

  App.connectArchiveWork = Object.freeze({ send, load });
})();
