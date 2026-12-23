// App.connectFolders: the folders on the user's computers in the sidebar
// (docs/connect.md, "Die Leiste am Chat"): a chat that works in one stands
// under it in its date group. chat-list.js places the rows,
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

  // The same folder can occur twice with unrelated chats in between.
  // Keep the first block's key stable when a new message arrives.
  function group(sections) {
    const found = new Map(), names = new Map(), occurrences = new Map();
    for (const { group, rows } of sections) {
      let last;
      for (const row of rows) {
        const folder = of(row.dataset.id);
        if (!folder) { last = null; continue; }
        if (!names.has(folder.name)) names.set(folder.name, new Set());
        names.get(folder.name).add(folder.key);
        if (last?.source !== folder.key) {
          const base = `${folder.key}/${group.key}`;
          const n = occurrences.get(base) || 0;
          occurrences.set(base, n + 1);
          last = { ...folder, source: folder.key, key: n ? `${base}/${n}` : base, rows: [] };
          found.set(last.key, last);
        }
        last.rows.push(row);
      }
    }
    for (const folder of found.values()) {
      folder.label = names.get(folder.name).size > 1 ? `${folder.name} · ${App.connect.deviceName(folder.device)}` : folder.name;
    }
    for (const key of nodes.keys()) if (!found.has(key)) nodes.delete(key);
    return [...found.values()];
  }

  // Only an approved browser gets image bytes. A folder name is never a
  // domain to look up, and no icon is persisted with the offline chat list.
  const images = new Map();
  const dark = () => document.body.classList.contains("dark-mode");
  // Sites use both naming conventions for dark favicons. Only reverse a
  // monochrome mark that would disappear against this theme.
  function contrast(image) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(image, 0, 0, 16, 16);
    const pixels = ctx.getImageData(0, 0, 16, 16).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 64) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      if (dark() ? Math.max(r, g, b) > 85 : Math.min(r, g, b) < 180) return;
    }
    image.style.filter = "invert(1)";
  }

  const requested = new WeakMap();
  function decorate(host, device, id) {
    const own = id && App.connectAccess?.of(device);
    const online = own && App.connect.devices?.().some(item => item.id === device && item.online);
    if (online && own.status === "idle") App.connectAccess.refresh(device);
    const ok = online && own.icons && own.key.state === "allowed" && ["folder", "all"].includes(own.most)
      && own.folders.some(folder => folder.id === id && !folder.gone) && /^[a-f0-9]{12}$/.test(id);
    const key = ok ? [App.connect.user(), device, id, dark()].join("/") : "";
    if ((requested.get(host) || "") === key) return;
    requested.set(host, key);
    host.querySelector("img")?.remove();
    host.classList.remove("with-icon");
    if (!key) return;
    if (!images.has(key)) {
      if (images.size >= 100) images.delete(images.keys().next().value);
      images.set(key, App.connect.ask(device, "POST", `/access/folders/${id}/icon`, { dark: dark() }, { sign: true })
        .then(data => typeof data?.image === "string" && data.image.length < 87500
          && /^data:image\/(?:png|x-icon);base64,[A-Za-z0-9+/]+=*$/.test(data.image) ? data.image : "").catch(() => ""));
    }
    images.get(key).then(src => {
      if (!src || requested.get(host) !== key) return;
      const image = new Image();
      image.alt = "";
      image.draggable = false;
      image.onload = () => {
        if (requested.get(host) !== key || host.querySelector("img")) return;
        try { contrast(image); } catch { /* Canvas readback can be disabled. */ }
        host.append(image);
        host.classList.add("with-icon");
      };
      image.src = src;
    });
  }

  let night = dark();
  new MutationObserver(() => {
    if (night === dark()) return;
    night = dark();
    for (const { art, folder } of nodes.values()) decorate(art, folder.device, folder.id);
    App.connectAccess?.chip?.();
    const mobile = document.querySelector("#composerModelLabel .folder-art");
    const next = mobile && App.connectAccess?.next?.();
    if (next) decorate(mobile, next.device, next.id);
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });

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
      const art = document.createElement("span");
      art.className = "folder-art";
      art.innerHTML = App.chatProjects.glyph();
      node.append(art);
      const toggle = document.createElement("button"), name = document.createElement("span"), start = document.createElement("button");
      toggle.type = start.type = "button";
      toggle.className = "chat-project-toggle";
      name.className = "chat-project-name";
      name.translate = false;
      name.setAttribute("data-i18n-skip", "");
      name.setAttribute("data-tooltip-overflow", "");
      const arrow = document.createElement("span");
      arrow.className = "chevron";
      arrow.setAttribute("aria-hidden", "true");
      toggle.append(name, arrow);
      start.className = "connect-folder-new";
      start.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${App.chatProjects.icons.newChat}"/></svg>`;
      node.append(toggle, start);
      made = { node, name, start, art, more: null };
      nodes.set(folder.key, made);
    }
    made.folder = folder;
    decorate(made.art, folder.device, folder.id);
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

  App.connectFolders = Object.freeze({ of, keep, group, decorate, rowFor, moreFor, shownOf, isOpen: key => !closed.has(key),
    clear() { images.clear(); kept.clear(); closed.clear(); whole.clear(); saveClosed(); } });
})();
