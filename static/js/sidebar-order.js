// The order is local to this account and browser. A block moves as a unit;
// a chat can move inside its block, never into another workspace or day. Let go
// on a project, a chat moves into it (chat-projects.js, with Undo).
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const owner = () => window.auth?.currentUser?.uid || App.connect?.user?.() || "";
  const storage = () => "consensio.sidebarOrder.v1." + account;
  let account, saved, targets, lists, drag, frame;

  function begin() {
    targets = new WeakMap();
    lists = new Map();
    if (account === owner()) return;
    account = owner();
    saved = new Map();
    try {
      const pairs = JSON.parse(localStorage.getItem(storage()) || "[]");
      if (Array.isArray(pairs)) for (const [key, ids] of pairs) {
        if (typeof key === "string" && Array.isArray(ids)) saved.set(key, ids);
      }
    } catch { /* The order still works in this tab. */ }
  }

  // New arrivals keep their chronological slots; only the known ids trade places.
  function sort(key, items, idOf = row => row.dataset.id) {
    const ids = saved.get(key);
    if (ids) {
      const rank = new Map(ids.map((id, i) => [id, i]));
      const known = items.filter(item => rank.has(idOf(item))).sort((a, b) => rank.get(idOf(a)) - rank.get(idOf(b)));
      let next = 0;
      items.forEach((item, index) => { if (rank.has(idOf(item))) items[index] = known[next++]; });
    }
    lists.set(key, items.map(idOf));
  }

  // A chat with a new message is a new arrival; the others keep their order.
  function release(id) {
    let changed = false;
    for (const [key, ids] of saved) {
      if (key === "pinned" || !ids.includes(id)) continue;
      saved.set(key, ids.filter(known => known !== id));
      changed = true;
    }
    if (changed) keep();
  }
  function keep() {
    try { localStorage.setItem(storage(), JSON.stringify([...saved].slice(-100))); } catch { /* tab only */ }
  }

  function blocks(scope, units) {
    // As it is shown: a folder's chats stand together, whatever was written between them.
    lists.set(scope, units.flatMap(unit => unit.ids));
    if (units.length < 2) return;
    units.forEach((unit, index) => targets.set(unit.node, { scope, units, index }));
  }
  const register = (scope, rows) => blocks(scope, rows.map(node => ({ node, ids: [node.dataset.id] })));

  function move(node, to) {
    const group = targets.get(node);
    if (!group || to === group.index || !group.units[to] || account !== owner()) return;
    const { scope, units, index } = group;
    const taken = units[index].ids;
    const next = lists.get(scope).filter(id => !taken.includes(id));
    const at = next.indexOf(units[to].ids[0]);
    if (at < 0 || !taken.every(Boolean)) return;
    next.splice(at + (to > index ? units[to].ids.length : 0), 0, ...taken);
    saved.delete(scope);
    saved.set(scope, next);
    keep();
    // By hand comes before what a message had raised.
    document.querySelectorAll("#bookmarksContainer > .bookmark[data-stood-at]").forEach(row => { if (next.includes(row.dataset.id)) delete row.dataset.stoodAt; });
    const before = App.motion?.reduced?.() ? [] : units.map(item => [item.node, item.node.getBoundingClientRect().top]);
    App.chatList.sync();
    for (const [element, top] of before) {
      if (!element.isConnected) continue;
      const dy = top - element.getBoundingClientRect().top;
      if (dy) element.animate?.([{ translate: `0 ${dy}px` }, { translate: "0 0" }],
        { duration: App.motion?.ms?.("state") ?? 160, easing: App.motion?.ease?.("out") || "ease-out" });
    }
  }

  const ROOM = "#bookmarksContainer > .chat-project[data-project-id]:not(.is-draft)";
  const chatOf = node => (node.classList.contains("bookmark") && !node.classList.contains("is-pending") && node.dataset.id) || "";
  const metaOf = id => (window.bookmarksData || []).find(item => item?.id === id);
  // The project under the pointer that the dragged chat is not in yet.
  function roomAt(d, x, y) {
    const id = chatOf(d.node);
    const row = id && document.elementFromPoint?.(x, y)?.closest?.("#bookmarksContainer > *");
    const project = row && (row.dataset.projectId || (row.classList.contains("in-project") && metaOf(row.dataset.id)?.project_id));
    return project && App.chatProjects.known(project) && metaOf(id) && metaOf(id).project_id !== project
      ? { project, node: document.querySelector(`${ROOM}[data-project-id="${project}"]`) } : null;
  }
  function light(d, room) {
    if (d.room?.node === room?.node) return;
    d.room?.node?.removeAttribute("data-drop");
    d.room = room;
    room?.node?.setAttribute("data-drop", "");
  }

  function handle(event) {
    const item = event.target.closest?.("#bookmarksContainer > :is(.bookmark, .chat-project)");
    if (!item || !(targets?.has(item) || (event.type === "pointerdown" && chatOf(item) && document.querySelector(ROOM))) || item.closest(".is-selecting, .is-renaming, .is-pending, .is-deleting, .is-draft, .is-loading")
        || event.target.closest(".bookmark-menu-button, .bookmark-settle-button, .connect-folder-new, input, a") || document.getElementById("chatSearch")?.value.trim()) return null;
    return item;
  }

  document.addEventListener("keydown", event => {
    if (drag && event.key === "Escape") { stop(); event.preventDefault(); return; }
    // Without Shift these keys open the chat above and below (commands.js).
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const node = step && handle(event);
    if (!node) return;
    event.preventDefault();
    move(node, targets.get(node).index + step);
    node.scrollIntoView?.({ block: "nearest" });
  });

  function stop() {
    if (!drag) return;
    cancelAnimationFrame(frame);
    frame = 0;
    if (drag.touch) drag.port.removeEventListener("touchmove", hold, true);
    if (drag.ghost) {
      light(drag, null);
      drag.ghost.remove();
      drag.line.remove();
      drag.node.removeAttribute("data-moving");
      const swallow = event => { event.stopImmediatePropagation(); event.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    }
    drag = null;
  }

  function start(d) {
    App.chatList.endPress();
    const box = d.node.getBoundingClientRect();
    d.offset = d.y - box.top;
    d.ghost = document.createElement("div");
    d.ghost.className = "sidebar-drag-ghost";
    d.ghost.textContent = d.node.querySelector(".chat-project-name, p")?.textContent || d.node.textContent;
    d.ghost.setAttribute("aria-hidden", "true");
    d.ghost.style.left = box.left + "px";
    d.ghost.style.width = box.width + "px";
    d.line = document.createElement("div");
    d.line.className = "sidebar-drop-line";
    d.line.style.left = box.left + "px";
    d.line.style.width = box.width + "px";
    document.body.append(d.ghost, d.line);
    d.node.dataset.moving = "";
    if (d.touch) App.haptic?.("light");
  }

  // Only the two overlays move while dragging. The list is committed once, on release.
  function draw() {
    frame = 0;
    const d = drag;
    const group = d && targets.get(d.node);
    if (!d || !d.node.isConnected || group?.scope !== d.scope || account !== d.owner) { stop(); return; }
    const box = d.port.getBoundingClientRect();
    const speed = Math.max(-14, Math.min(14, (d.cy < box.top + 32 ? d.cy - box.top - 32 : Math.max(0, d.cy - box.bottom + 32)) / 2));
    const y = d.cy;
    const before = d.port.scrollTop;
    if (speed) d.port.scrollTop += speed;
    if (before !== d.port.scrollTop) frame = requestAnimationFrame(draw);
    d.to = group?.index ?? 0;
    let edge = 0;
    // A sync replaces the group. Between syncs all row offsets stay fixed
    // in the scrollable content, even during edge scrolling.
    const origin = box.top - d.port.scrollTop;
    if (!group) d.slots = [];
    else if (d.group !== group || d.width !== box.width) {
      d.group = group;
      d.width = box.width;
      d.slots = [];
      group.units.forEach((unit, i) => {
        if (i === group.index) return;
        const rect = unit.node.getBoundingClientRect();
        if (!rect.height) return;
        const tail = unit.last?.getBoundingClientRect();
        const bottom = tail?.height ? tail.bottom : rect.bottom;
        d.slots.push({ i, top: rect.top - origin, middle: rect.top + rect.height / 2 - origin, bottom: bottom - origin });
      });
    }
    for (const { i, top, middle, bottom } of d.slots) {
      if (i < group.index && y <= origin + (top + bottom) / 2 + 1) { d.to = i; edge = origin + top; break; }
      if (i > group.index && y >= origin + middle - 1) { d.to = i; edge = origin + bottom; }
    }
    const outside = d.cx < box.left - 10 || d.cx > box.right + 10 || y < box.top - 12 || y > box.bottom + 12;
    light(d, outside ? null : roomAt(d, d.cx, y));
    if (outside || d.room || !group) d.to = group?.index ?? 0;
    // Beside the project it would move into, not over its name.
    d.ghost.style.transform = `translateY(${d.room ? y + 14 : y - d.offset}px)`;
    d.line.hidden = d.to === (group?.index ?? 0);
    d.line.style.transform = `translateY(${edge}px)`;
  }

  document.addEventListener("pointerdown", event => {
    stop();
    if (event.button !== 0 || !event.isPrimary || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const node = handle(event);
    const port = node?.closest(".sidebar-content");
    if (!port) return;
    if (event.pointerType === "touch") port.addEventListener("touchmove", hold, { capture: true, passive: false });
    drag = { node, port, scope: targets.get(node)?.scope, owner: account, id: event.pointerId,
      touch: event.pointerType === "touch", time: event.timeStamp, x: event.clientX, y: event.clientY };
  }, true);

  document.addEventListener("pointermove", event => {
    const d = drag;
    if (!d || d.id !== event.pointerId) return;
    if (!d.ghost) {
      if (Math.hypot(event.clientX - d.x, event.clientY - d.y) < (d.touch ? 8 : 4)) return;
      if (d.touch && (event.timeStamp - d.time < 240 || event.timeStamp - d.time > 450)) { stop(); return; }
      start(d);
    }
    d.cx = event.clientX;
    d.cy = event.clientY;
    if (!frame) frame = requestAnimationFrame(draw);
  }, true);
  function hold(event) {
    if (drag?.touch && event.cancelable && (drag.ghost || event.timeStamp - drag.time >= 240)) event.preventDefault();
  }
  document.addEventListener("pointerup", event => {
    const d = drag;
    if (!d || d.id !== event.pointerId) return;
    if (d.ghost) {
      cancelAnimationFrame(frame);
      d.cx = event.clientX;
      d.cy = event.clientY;
      draw();
    }
    if (!drag) return;
    const room = d.ghost && d.room?.project;
    stop();
    if (room) App.chatProjects.move(chatOf(d.node), room);
    else if (d.ghost) move(d.node, d.to);
  }, true);
  document.addEventListener("pointercancel", stop, true);
  window.addEventListener("blur", stop);
  App.sidebarOrder = Object.freeze({ begin, sort, release, blocks, register });
})();
