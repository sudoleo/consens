// =====================================================================
// sidebar-glide.js
// App.sidebarGlide: the one motion of the chats in the sidebar. A folder or
// project opens or closes, or a chat with a new message comes to the top, and
// everything that moves for it does so at once, for the same time and on the
// same curve.
//
//   run(change, { head, lifted })
//     `change` puts the list where it belongs, without any motion of its own.
//     From there on the list, its states and the keyboard are where they stay;
//     the motion only shows how they got there. `head` is the row whose group
//     opens or closes, `lifted` the rows that pass over the others. With
//     `rows` chats leave the list or come back to it: the rows below close
//     over them or make room.
//   begin(options)   the same in two steps: call what it returns (or null)
//                    after the change.
//
// Rows are never squeezed: they have a smallest height, so a list that
// shrank them would jump by the rest at the end. What stands below a group
// glides over the way in one piece, and an edge that goes with it uncovers
// the group's rows or covers them.
//
// A second click turns around where the list is seen to stand, because every
// motion starts from what is on screen and not from where it would have ended.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const CORNER = 13;            // of a folder's surface (connect-access.css)
  const list = () => document.getElementById("bookmarksContainer");
  const isHeading = node => node.classList.contains("chat-list-heading");

  // What belongs to a head: all up to the next one of its kind. What only
  // finishes leaving is no part of the list any more.
  function membersOf(head) {
    const found = [];
    const ends = isHeading(head) ? isHeading : node => !node.matches(".bookmark.in-project, .chat-project-empty");
    for (let node = head.nextElementSibling; node && !ends(node); node = node.nextElementSibling) {
      if (!node.classList.contains("is-folding")) found.push(node);
    }
    return found;
  }

  // The motion on its way: { heads: Map(head -> { from, to }), all, leaving }.
  let current = null;
  let running = false;

  function progress() {
    return current?.all[0]?.effect?.getComputedTiming().progress ?? 1;
  }
  function clear() {
    if (!current) return;
    const { all, leaving, heads, ghosts } = current;
    current = null;
    all.forEach(animation => animation.cancel());
    for (const [node, { style, added }] of leaving) {
      node.classList.remove("is-folding");
      node.inert = false;
      if (style === null) node.removeAttribute("style");
      else node.setAttribute("style", style);
      if (added) node.remove();
    }
    heads.forEach(({ end }, head) => [head, end].forEach(node => node?.classList.remove("is-gliding")));
    ghosts.forEach(ghost => ghost.remove());
  }

  // Chats that left, and chats that came: whatever stood or stands together is
  // closed or opened by one edge, as high as all of them.
  function passing(container, box, seen, now, taken, moveOf, animate) {
    const ghosts = [];
    const runs = (order, other) => {
      const found = [];
      let above = null, run = null;
      for (const node of order.keys()) {
        if (other.has(node)) { above = node; run = null; continue; }
        if (taken(node)) continue;
        if (!run) found.push(run = { above, nodes: [] });
        run.nodes.push(node);
      }
      return found;
    };
    const show = (node, rect, edges, way, top = 0) => animate(node, [0, 1].map(at => ({
      clipPath: `inset(${top}px 0px ${(rect.bottom - edges[at]).toFixed(2)}px 0px${node.classList.contains("folder-end") ? ` round 0 0 ${CORNER}px ${CORNER}px` : ""})`, transform: `translateY(${way[at]}px)` }))); // i18n-ignore
    const origin = container.getBoundingClientRect();
    for (const { above, nodes } of runs(seen, now)) {
      const [first, last] = [nodes[0], nodes.at(-1)].map(node => seen.get(node));
      // The one above may end the folder now and be higher for it: two tones would lie over each other.
      const higher = above ? Math.max(0, now.get(above).height - seen.get(above).height) : 0;
      for (const node of nodes) {
        const rect = seen.get(node);
        if (rect.bottom <= box.top || rect.top >= box.bottom) continue;
        // A picture of it: the chat itself is no longer part of the list.
        const ghost = node.cloneNode(true);
        ghost.removeAttribute("data-id");
        ghost.className += " is-folding is-ghost";
        ghost.hidden = false;
        ghost.inert = true;
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, { top: `${rect.top - origin.top}px`, left: `${rect.left - origin.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
        container.append(ghost);
        ghosts.push(ghost);
        show(ghost, rect, [last.bottom, first.top], [0, above ? -moveOf(above) : 0], node === nodes[0] ? higher : 0);
      }
    }
    for (const { above, nodes } of runs(now, seen)) {
      const [first, last] = [nodes[0], nodes.at(-1)].map(node => now.get(node));
      for (const node of nodes) show(node, now.get(node), [first.top, last.bottom], [above ? moveOf(above) : 0, 0]);
    }
    return ghosts;
  }

  function begin({ head = null, lifted = [], rows = false } = {}) {
    const container = list();
    const box = container?.closest(".sidebar-content")?.getBoundingClientRect();
    if (running || !box?.height || !container.animate || document.hidden || App.motion?.reduced?.()) return null;
    const bottomOf = nodes => nodes.reduce((end, node) => Math.max(end, node.getClientRects().length ? node.getBoundingClientRect().bottom : -Infinity), -Infinity);

    // As it is seen now, a motion on its way included.
    const seen = new Map();
    for (const node of container.children) {
      const rect = node.getBoundingClientRect();
      if (rect.height && !node.classList.contains("is-ghost")) seen.set(node, rect);
    }
    const heads = new Map(), at = progress();
    for (const [node, { from, to }] of current?.heads || []) {
      if (node.isConnected && !node.hidden && !(head && isHeading(head))) heads.set(node, { from: from + (to - from) * at });
    }
    if (head && seen.has(head) && !heads.has(head)) heads.set(head, { from: bottomOf([head, ...membersOf(head)]) - seen.get(head).top });
    // A folder's surface ends with its last chat.
    if (rows) {
      for (const node of seen.keys()) {
        if (node.matches(".connect-folder") && !heads.has(node)) heads.set(node, { from: bottomOf([node, ...membersOf(node)]) - seen.get(node).top });
      }
    }
    const before = new Map([...heads.keys()].map(node => [node, membersOf(node).filter(row => seen.has(row))]));
    for (const [row, { of }] of current?.leaving || []) before.get(of)?.push(row);
    const padding = new Map([...before.values()].flat().map(row => [row, getComputedStyle(row).paddingBottom]));
    clear();

    return () => {
      const inSight = (top, bottom) => bottom > box.top && top < box.bottom;
      const now = new Map();
      for (const node of container.children) {
        const rect = node.getBoundingClientRect();
        if (rect.height) now.set(node, rect);
      }
      const options = { duration: App.motion?.ms?.("layer") ?? 320, easing: App.motion?.ease?.("glide") || "ease-in-out", fill: "forwards" };
      const all = [], leaving = new Map(), covered = new Map();
      const moveOf = node => (seen.has(node) && now.has(node) ? seen.get(node).top - now.get(node).top : 0);

      for (const [node, way] of heads) {
        if (!now.has(node)) { heads.delete(node); continue; }
        const top = now.get(node).top, stay = membersOf(node).filter(row => now.has(row));
        way.to = bottomOf([node, ...stay]) - top;
        const was = before.get(node);
        // What the open group shows in place of a row (its "Show all") goes at once.
        const gone = way.to < way.from && !rows ? was.filter(row => !now.has(row)) : [];
        if (!gone.length && Math.abs(way.to - way.from) < 1) { heads.delete(node); continue; }
        for (const row of gone) {
          const rect = seen.get(row), from = rect.top - seen.get(node).top;
          if (!inSight(rect.top, rect.bottom)) continue;
          leaving.set(row, { of: node, style: row.getAttribute("style"), added: !row.isConnected, from, height: rect.height, padding: padding.get(row) });
          covered.set(row, [node, from + rect.height]);
        }
        for (const row of stay) if (!rows || seen.has(row)) covered.set(row, [node, now.get(row).bottom - top]);
        way.end = stay.find(row => row.classList.contains("folder-end"));
      }

      // Taken out of the flow only once everything else has been measured.
      const origin = leaving.size ? container.getBoundingClientRect() : null;
      for (const [row, { of, from, height, added, padding: below }] of leaving) {
        const width = now.get(of).width;
        if (added) container.append(row);
        row.classList.add("is-folding");
        row.inert = true;
        Object.assign(row.style, { top: `${now.get(of).top - origin.top + from}px`, left: `${now.get(of).left - origin.left}px`, width: `${width}px`, height: `${height}px`, paddingBottom: below });
      }

      const clip = (row, bottom, { from, to }, folder) => {
        const corner = folder ? ` round 0 0 ${CORNER}px ${CORNER}px` : ""; // i18n-ignore
        // From above the row: the last pixels of one would round to nothing.
        const edges = [from, to].map(edge => `inset(${-2 * CORNER}px 0px ${(bottom - edge).toFixed(2)}px 0px${corner})`); // i18n-ignore
        all.push(row.animate(edges.map(clipPath => ({ clipPath })), options));
      };
      for (const [node, way] of heads) {
        if (!node.classList.contains("connect-folder")) continue;
        for (const part of [node, way.end]) part?.classList.add("is-gliding");
        clip(node, now.get(node).height, way, true);
      }
      // What passes over others covers them: its own tone on the sidebar's.
      const colour = node => getComputedStyle(node).backgroundColor;
      const ground = node => [colour(node), colour(container.closest(".sidebar"))].map(tone => `linear-gradient(${tone}, ${tone})`).join(", ");
      for (const node of container.children) {
        if (rows && !seen.has(node)) continue;
        const [head, bottom] = covered.get(node) || [];
        const rect = now.get(node) || (leaving.has(node) ? seen.get(node) : null);
        if (!rect) continue;
        // A row that was not there before goes with its head.
        const by = head && (leaving.has(node) || !seen.has(node)) ? moveOf(head) : moveOf(node);
        const shown = seen.has(node) && inSight(seen.get(node).top, seen.get(node).bottom);
        if (!shown && !inSight(rect.top, rect.bottom)) continue;
        if (head) clip(node, bottom, heads.get(head), head.classList.contains("connect-folder"));
        if (lifted.includes(node) && !shown) { all.push(node.animate([{ opacity: 0 }, { opacity: 1 }], options)); continue; }
        if (Math.abs(by) < .5) continue;
        const over = lifted.includes(node) ? { zIndex: 1, backgroundImage: ground(node) } : {};
        all.push(node.animate([{ transform: `translateY(${by}px)`, ...over }, { transform: "translateY(0px)", ...over }], options));
      }
      const ghosts = rows ? passing(container, box, seen, now, node => leaving.has(node) || covered.has(node), moveOf, (node, frames) => all.push(node.animate(frames, options))) : [];
      if (!all.length) return;
      const motion = current = { heads, all, leaving, ghosts };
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
