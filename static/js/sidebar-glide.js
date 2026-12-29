// =====================================================================
// sidebar-glide.js
// App.sidebarGlide: the one motion of the chats in the sidebar. A chat with a
// new message comes to the top, chats leave or come back, and everything that
// moves for it does so at once, for the same time and on the same curve.
//
//   run(change, { lifted, rows })
//     `change` puts the list where it belongs, without any motion of its own.
//     From there on the list, its states and the keyboard are where they stay;
//     the motion only shows how they got there. `lifted`: the rows that pass
//     over the others. With `rows` chats leave the list or come back to it:
//     the rows below close over them or make room.
//   begin(options)   the same in two steps: call what it returns (or null)
//                    after the change.
//
// A second motion starts where the list is seen to stand, not where the first
// would have ended.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const list = () => document.getElementById("bookmarksContainer");

  // The motion on its way: { all, ghosts }.
  let current = null;
  let running = false;

  function clear() {
    if (!current) return;
    const { all, ghosts } = current;
    current = null;
    all.forEach(animation => animation.cancel());
    ghosts.forEach(ghost => ghost.remove());
  }

  // Chats that left, and chats that came: whatever stood or stands together is
  // closed or opened by one edge, as high as all of them.
  function passing(container, box, seen, now, moveOf, animate) {
    const ghosts = [];
    const runs = (order, other) => {
      const found = [];
      let above = null, run = null;
      for (const node of order.keys()) {
        if (other.has(node)) { above = node; run = null; continue; }
        if (!run) found.push(run = { above, nodes: [] });
        run.nodes.push(node);
      }
      return found;
    };
    const show = (node, rect, edges, way) => animate(node, [0, 1].map(at => ({
      clipPath: `inset(0px 0px ${(rect.bottom - edges[at]).toFixed(2)}px 0px)`, transform: `translateY(${way[at]}px)` }))); // i18n-ignore
    const origin = container.getBoundingClientRect();
    for (const { above, nodes } of runs(seen, now)) {
      const [first, last] = [nodes[0], nodes.at(-1)].map(node => seen.get(node));
      for (const node of nodes) {
        // History has already carried a fully swiped chat offscreen.
        // Its neighbours still close the gap, without drawing it again.
        if (node.dataset.swipe === "out") continue;
        const rect = seen.get(node);
        if (rect.bottom <= box.top || rect.top >= box.bottom) continue;
        // A picture of it: the chat itself is no longer part of the list.
        const ghost = node.cloneNode(true);
        ghost.removeAttribute("data-id");
        ghost.className += " is-ghost";
        ghost.hidden = false;
        ghost.inert = true;
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, { top: `${rect.top - origin.top}px`, left: `${rect.left - origin.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
        container.append(ghost);
        ghosts.push(ghost);
        show(ghost, rect, [last.bottom, first.top], [0, above ? -moveOf(above) : 0]);
      }
    }
    for (const { above, nodes } of runs(now, seen)) {
      const [first, last] = [nodes[0], nodes.at(-1)].map(node => now.get(node));
      for (const node of nodes) show(node, now.get(node), [first.top, last.bottom], [above ? moveOf(above) : 0, 0]);
    }
    return ghosts;
  }

  function begin({ lifted = [], rows = false } = {}) {
    const container = list();
    // A parked drawer is translated out of sight and still has its
    // full height. Do not measure every row twice behind a chat.
    if (running || !container?.animate || document.hidden || App.motion?.reduced?.() || container.closest(".sidebar.collapsed")) return null;
    const box = container.closest(".sidebar-content")?.getBoundingClientRect();
    if (!box?.height) return null;

    // As it is seen now, a motion on its way included.
    const seen = new Map();
    for (const node of container.children) {
      const rect = node.getBoundingClientRect();
      if (rect.height && !node.classList.contains("is-ghost")) seen.set(node, rect);
    }
    clear();

    return () => {
      const inSight = (top, bottom) => bottom > box.top && top < box.bottom;
      const now = new Map();
      for (const node of container.children) {
        const rect = node.getBoundingClientRect();
        if (rect.height) now.set(node, rect);
      }
      const options = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("glide") || "ease-in-out", fill: "forwards" };
      const all = [];
      const moveOf = node => (seen.has(node) && now.has(node) ? seen.get(node).top - now.get(node).top : 0);
      // What passes over others covers them: its own tone on the sidebar's.
      const colour = node => getComputedStyle(node).backgroundColor;
      const ground = node => [colour(node), colour(container.closest(".sidebar"))].map(tone => `linear-gradient(${tone}, ${tone})`).join(", ");
      for (const [node, rect] of now) {
        if (rows && !seen.has(node)) continue;
        const by = moveOf(node);
        const shown = seen.has(node) && inSight(seen.get(node).top, seen.get(node).bottom);
        if (!shown && !inSight(rect.top, rect.bottom)) continue;
        if (lifted.includes(node) && !shown) { all.push(node.animate([{ opacity: 0 }, { opacity: 1 }], options)); continue; }
        if (Math.abs(by) < .5) continue;
        const over = lifted.includes(node) ? { zIndex: 1, backgroundImage: ground(node) } : {};
        all.push(node.animate([{ transform: `translateY(${by}px)`, ...over }, { transform: "translateY(0px)", ...over }], options));
      }
      const ghosts = rows ? passing(container, box, seen, now, moveOf, (node, frames) => all.push(node.animate(frames, options))) : [];
      if (!all.length) return;
      const motion = current = { all, ghosts };
      Promise.all(all.map(animation => animation.finished)).then(() => { if (current === motion) clear(); }, () => {});
    };
  }

  function run(change, options) {
    const show = begin(options);
    if (!show) { change(); return; }
    running = true;
    try { change(); } finally { running = false; }
    show();
  }

  App.sidebarGlide = Object.freeze({ run, begin });
})();
