// App.connectFolders: the folders on the user's computers in the sidebar
// (docs/connect.md, "Die Leiste am Chat"): a chat that works in one stands
// under it, below the account's own projects. chat-list.js places the rows,
// this module knows which folder a chat belongs to, draws the folders' rows
// and does what is done with them: open, close, a new chat in one.
//
// Which folder it is comes with the chat from its computer; until that
// answers, from what this browser kept beside the chat (connect-chats.js), so
// no chat changes its place once the computer is there.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const CLOSED_KEY = "consensio.closedFolders.v1";
  const NEWEST = 5;

  const kept = new Map();   // chat id -> {id, name} as this browser kept it
  const nodes = new Map();  // key -> {node, more}
  const whole = new Set();  // folders that show every chat, not only the newest
  const closed = readClosed();

  function readClosed() {
    try {
      const keys = JSON.parse(localStorage.getItem(CLOSED_KEY) || "[]");
      return new Set(Array.isArray(keys) ? keys.filter(key => typeof key === "string") : []);
    } catch (_) { return new Set(); }
  }
  function saveClosed() {
    try {
      if (closed.size) localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed].slice(-200)));
      else localStorage.removeItem(CLOSED_KEY);
    } catch (_) { /* this page keeps it */ }
  }

  // The folder of a chat, or null: { key, id, name, device }.
  function of(chat) {
    const device = App.connect?.chat?.(chat)?.device;
    if (!device) return null;
    const said = App.connect.project(chat);
    const own = said ? (said.access !== "own" && said.id ? said : null) : kept.get(chat);
    if (!own) return null;
    // A renamed folder has its new name in every chat.
    const name = App.connectAccess?.of(device)?.folders?.find(item => item.id === own.id)?.name || own.name;
    return name ? { key: `${device}/${own.id}`, id: own.id, name, device } : null;
  }

  function keep(chat, folder) {
    if (/^[0-9a-f]{12}$/.test(folder?.id) && typeof folder.name === "string" && folder.name) kept.set(chat, { id: folder.id, name: folder.name.slice(0, 200) });
  }

  // `rows`: what the list has, newest first. What it says of itself elsewhere
  // (it runs, it is pinned) stands there and still keeps its folder in the list.
  function group(rows, elsewhere) {
    const found = new Map();
    for (const row of rows) {
      const folder = of(row.dataset.id);
      if (!folder) continue;
      if (!found.has(folder.key)) found.set(folder.key, { ...folder, rows: [] });
      if (!elsewhere(row)) found.get(folder.key).rows.push(row);
    }
    const names = new Map();
    for (const { name } of found.values()) names.set(name, (names.get(name) || 0) + 1);
    for (const folder of found.values()) folder.label = names.get(folder.name) > 1 ? `${folder.name} · ${App.connect.deviceName(folder.device)}` : folder.name;
    for (const [key, made] of nodes) if (!found.has(key)) { made.node.remove(); nodes.delete(key); }
    return [...found.values()];
  }

  // How many of its chats a folder shows. The open one is never among the others.
  function shownOf(folder) {
    if (whole.has(folder.key) || folder.rows.length <= NEWEST + 1) return folder.rows.length;
    return Math.max(NEWEST, folder.rows.findIndex(row => row.classList.contains("is-active")) + 1);
  }

  function rowFor(folder) {
    let made = nodes.get(folder.key);
    if (!made) {
      const node = document.createElement("div");
      node.className = "chat-project connect-folder";
      node.dataset.folder = folder.key;
      node.innerHTML = App.chatProjects.glyph();
      const toggle = document.createElement("button"), name = document.createElement("span"), start = document.createElement("button");
      toggle.type = start.type = "button";
      toggle.className = "chat-project-toggle";
      name.className = "chat-project-name";
      name.translate = false;
      name.setAttribute("data-i18n-skip", "");
      name.setAttribute("data-tooltip-overflow", "");
      toggle.append(name);
      start.className = "connect-folder-new";
      start.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${App.chatProjects.icons.newChat}"/></svg>`;
      node.append(toggle, start);
      made = { node, name, start, more: null };
      nodes.set(folder.key, made);
    }
    made.folder = folder;
    if (made.name.textContent !== folder.label) {
      made.name.textContent = folder.label;
      made.start.setAttribute("aria-label", App.t("New chat in {name}", { name: folder.label }));
      made.start.title = App.t("New chat");
    }
    return made.node;
  }

  // "Show all": the chats of an open folder past its newest.
  function moreFor(folder) {
    const made = nodes.get(folder.key);
    if (!made.more) {
      made.more = document.createElement("button");
      made.more.type = "button";
      made.more.className = "chat-project-empty connect-folder-more";
      made.more.dataset.folder = folder.key;
    }
    const words = App.t("Show all {count} chats", { count: folder.rows.length });
    if (made.more.textContent !== words) made.more.textContent = words;
    return made.more;
  }

  const sync = () => App.chatList?.sync?.();

  function toggle(key) {
    const { rows } = nodes.get(key).folder;
    const { fold, softly } = App.chatProjects.motion;
    const extra = nodes.get(key).more;
    if (closed.delete(key)) {
      saveClosed();
      sync();
      softly([...rows.filter(row => !row.classList.contains("is-folded")), ...(extra?.isConnected ? [extra] : [])]);
      return;
    }
    fold([...rows, ...(extra ? [extra] : [])], () => { closed.add(key); saveClosed(); sync(); });
  }

  // A new chat with this folder picked, by the plan model that was picked last
  // or else the first one of that computer that can answer.
  function start({ device, id, name }) {
    // Asked in the new chat: what is picked there is not what the open one has.
    document.getElementById("newRunButton")?.click();
    const picked = App.connect.entry(App.agentChat?.pick?.());
    const model = picked?.device_id === device ? null : App.connect.firstReady(undefined, device) || App.connect.firstKnown(device);
    if (model) App.agentChat?.choosePlan?.(model);
    App.connectAccess?.choose("folder", { id, name }, device);
  }

  document.addEventListener("click", event => {
    const node = event.target.closest?.("#bookmarksContainer :is(.connect-folder, .connect-folder-more)");
    const made = node && nodes.get(node.dataset.folder);
    if (!made) return;
    if (node === made.more) {
      const hidden = made.folder.rows.filter(row => row.classList.contains("is-folded"));
      whole.add(made.folder.key);
      sync();
      App.chatProjects.motion.softly(hidden);
      hidden[0]?.querySelector("button, a")?.focus({ preventScroll: true });
    } else if (event.target.closest(".connect-folder-new")) start(made.folder);
    else if (made.node.querySelector(".chat-project-toggle").getAttribute("aria-disabled") !== "true") toggle(made.folder.key);
  });

  App.connectFolders = Object.freeze({ of, keep, group, rowFor, moreFor, shownOf, isOpen: key => !closed.has(key),
    clear() { kept.clear(); closed.clear(); whole.clear(); saveClosed(); } });
})();
