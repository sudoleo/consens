// App.connectArchive: what the chats on the user's own computers need to be
// settled, selected and deleted together with the chats at consens. Each
// computer answers for its own chats, one request a chat; for whoever asks
// (chat-select.js, chat-archive.js, firebase.js) they are chats like any other.
//
//   split(ids)         {here, there}: chats at consens, chats on a computer
//   send(action, ids)  "archive" | "unarchive" | "delete", for chats on a
//                      computer; resolves with {done, missing, failed} as Sets
//   can(id)            whether this chat can be settled where it lives
//   why(ids)           a sentence on why these stayed as they were, or ""
//   load(show)         the archives; show(chats) for each computer as it
//                      answers. Resolves with the names of those that did not.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // A computer takes 600 requests a minute, and one that wakes up a few at a time.
  const TOGETHER = 8;
  const PAGES = 10;

  const place = id => App.connect?.chat?.(id) || null;
  const split = ids => ({ here: ids.filter(id => !place(id)), there: ids.filter(id => place(id)) });
  const can = id => !place(id) || App.connect.knows(id);

  async function one(action, id) {
    const user = window.auth?.currentUser;
    if (!user) throw Object.assign(new Error("Authentication required"), { stale: true });
    const headers = { Authorization: `Bearer ${await user.getIdToken(false)}`, "Content-Type": "application/json" };
    const response = action === "delete" ? await App.connect.fetch(`/chats/${encodeURIComponent(id)}`, { method: "DELETE", headers, keepalive: true })
      : await App.connect.fetch(`/bookmarks/${encodeURIComponent(id)}/archive`, { method: "PATCH", headers, body: JSON.stringify({ archived: action === "archive" }) });
    if (window.auth?.currentUser !== user) throw Object.assign(new Error("Account changed"), { stale: true });
    if (response.ok) return "done";
    const code = response.status === 404 ? (await response.json().catch(() => ({}))).code : "";
    return code !== "chat_not_found" ? "failed" : action === "delete" ? "done" : "missing";
  }

  async function send(action, ids) {
    const outcome = { done: new Set(), missing: new Set(), failed: new Set() };
    const line = [...ids];
    let stale = null;
    await Promise.all(Array.from({ length: Math.min(TOGETHER, line.length) }, async () => {
      while (line.length && !stale) {
        const id = line.shift();
        try { outcome[await one(action, id)].add(id); }
        catch (error) {
          if (error?.stale) stale = error;
          outcome.failed.add(id);
        }
      }
    }));
    if (stale) throw stale;
    return outcome;
  }

  function why(ids) {
    const { connect } = App;
    const stuck = ids.filter(id => place(id) && (connect.devices().find(item => item.id === place(id).device)?.online !== true || !connect.knows(id)));
    if (!stuck.length) return "";
    const computer = connect.chatComputer(stuck[0]);
    const away = connect.devices().find(item => item.id === place(stuck[0]).device)?.online !== true;
    return away ? App.t("{computer} isn’t reachable, so its chats stayed as they were.", { computer })
      : App.t("The consens app on {computer} needs an update for that. Its chats stayed as they were.", { computer });
  }

  async function load(show) {
    const { connect } = App;
    if (!connect?.allowed().length) return [];
    if (connect.status() !== "ready") await connect.load();
    const left = [];
    await Promise.all(connect.devices().map(async device => {
      // One that is away may have none: only a known program is named.
      if (!device.online) { if (connect.knows(device.id) || hasChats(device.id)) left.push(device.name); return; }
      if (!connect.knows(device.id)) return;
      try {
        let cursor = "";
        for (let page = 0; page < PAGES; page += 1) {
          const data = await connect.archivePage(device.id, cursor);
          show((data.bookmarks || []).filter(chat => chat.archived));
          cursor = data.has_more ? data.next_cursor : "";
          if (!cursor) break;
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

  App.connectArchive = Object.freeze({ split, send, can, why, load });
})();
