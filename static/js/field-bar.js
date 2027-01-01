// App.fieldBar: a line at the top of the message field that says how the run on
// the page is going, and over it a list that a click opens. Its plan
// (plan-bar.js) and its helpers (helper-bar.js) stand there: among the live
// lines of the chat they went up with every message that came in and slid down
// again. A list opens on that click alone and stays as it was left for as long
// as the tab lives. Both can stand in the panel beside the chat instead: one
// button moves them together, and it and the kept choice are here too.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const FRAME = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25"/>';
  const BESIDE = `${FRAME}<path d="M9.75 2.75v10.5"/></svg>`, OVER_FIELD = `${FRAME}<path d="M1.75 9.25h12.5"/></svg>`;
  // From here on a panel stands beside the chat, not over it.
  const wideQuery = window.matchMedia?.("(min-width: 1200px)");

  // The quiet button that moves a line: `beside` the chat, or back over the field.
  function mover(beside, label, move) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bar-move";
    button.innerHTML = beside ? BESIDE : OVER_FIELD;
    named(button, label);
    button.addEventListener("click", () => move(beside));
    return button;
  }
  function named(button, label) {
    if (button.title === App.t(label)) return;
    button.title = App.t(label);
    button.setAttribute("aria-label", button.title);
  }

  // Where the lines stand, both at one place, kept in this browser. Under the
  // older names each had a choice of its own.
  const KEPT = "consensio.linesBeside", OLDER = ["consensio.planBeside", "consensio.helpersBeside"];
  let there = false;
  try { there = (localStorage.getItem(KEPT) ?? (OLDER.some(name => localStorage.getItem(name) === "on") ? "on" : "off")) === "on"; } catch (_) { /* over the field then */ }
  const choice = Object.freeze({
    get beside() { return there; },
    set beside(value) {
      there = value;
      try { localStorage.setItem(KEPT, value ? "on" : "off"); } catch (_) { /* for this page then */ }
    },
  });

  // `host`: the element in the field. `id`: the list's. `kept`: under which
  // name it is remembered whether the list is open. `label` names the list.
  // With a separate line action the chevron alone controls the list.
  function create(host, { id, kept, label, rows, line: words, activate }) {
    let motion = null, leaving = false, open = false;
    try { open = sessionStorage.getItem(kept) === "open"; } catch (_) { /* closed then */ }

    const list = document.createElement("div");
    list.className = "helper-bar-list";
    list.id = id;
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", label);
    list.append(rows);
    const chevron = document.createElement("span");
    chevron.className = "chevron";
    chevron.setAttribute("aria-hidden", "true");
    const line = document.createElement("button");
    line.className = "helper-bar-line";
    line.type = "button";
    const toggle = activate ? document.createElement("button") : line;
    if (activate) {
      toggle.className = "helper-overview";
      toggle.type = "button";
      toggle.setAttribute("aria-label", App.t(label));
      line.addEventListener("click", () => activate(line));
    }
    toggle.setAttribute("aria-controls", list.id);
    line.append(...words);
    toggle.append(chevron);
    toggle.addEventListener("click", () => turn(!open));
    list.addEventListener("scroll", cut, { passive: true });
    // A question over the field or the keyboard leaves it less room (helpers.css).
    if (window.ResizeObserver) new ResizeObserver(() => { if (!list.hidden) cut(); }).observe(list);
    host.addEventListener("keydown", event => {
      // Not on to the page, where it stops the answer.
      if (event.key !== "Escape" || !open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      toggle.focus({ preventScroll: true });
      turn(false);
    });
    host.replaceChildren(list, line);

    // It takes its room from the bottom of the page and never moves the text: what
    // it gives back, the chat holds as room under the words (chat-scroll.js letGo).
    // `change` puts it as it stays; the glide there is only drawn over that.
    function settle(change, { still = false } = {}) {
      const from = host.hidden ? 0 : host.getBoundingClientRect().height;
      const box = host.parentElement;
      const shrinking = !from && !still && box?.matches(".chat-input-container.is-morphing");
      const before = shrinking && box.getBoundingClientRect().height;
      const style = from && getComputedStyle(host);
      const gap = style ? parseFloat(style.marginBottom) || 0 : 0;
      const opacity = style ? Number(style.opacity) : 0;
      const hadList = from && !list.hidden;
      motion?.cancel();
      motion = null;
      host.classList.remove("is-moving");
      leaving = false;
      host.inert = false;
      list.inert = false;
      if (App.chatScroll?.letGo) App.chatScroll.letGo(host, change); else change();
      const to = host.hidden ? 0 : host.getBoundingClientRect().height;
      // UIKit needs the final height once, not every frame of a hidden list.
      const native = document.documentElement.classList.contains("native-chat")
        && ((host.id === "helperBar" && App.native?.can?.("chat-helpers"))
          || (host.id === "planBar" && App.native?.can?.("chat-plan")));
      if (!still && !native && Math.abs(to - from) >= 1 && host.animate && !document.hidden && !App.motion?.reduced?.()) {
        const gone = host.hidden;
        const space = gone ? 0 : parseFloat(getComputedStyle(host).marginBottom) || 0;
        // A plan that arrives during the first send may already fit inside
        // the shrinking field. Grow only by what it still needs, otherwise
        // the field overshoots its final edge and bounces back.
        const room = before ? Math.max(0, Math.min(1, 1 - (box.getBoundingClientRect().height - before) / (to + space))) : 0;
        leaving = gone;
        host.hidden = false;
        host.inert = gone;
        host.classList.add("is-moving");
        // The list remains visible behind the closing edge, but its hidden
        // rows must no longer accept focus.
        if (hadList && list.hidden) {
          list.hidden = false;
          list.inert = true;
        }
        const frame = (height, margin, alpha) => ({ height: `${height}px`, marginBottom: `${margin}px`, opacity: alpha });
        const start = frame(from + to * room, gap + space * room, opacity);
        const own = motion = host.animate([start, frame(to, space, gone ? 0 : 1)],
          { duration: App.motion?.ms("state") ?? 200, easing: App.motion?.ease("out") || "ease-out", fill: "both" });
        own.onfinish = own.oncancel = () => {
          if (motion !== own) return;
          motion = null;
          own.cancel();
          host.classList.remove("is-moving");
          list.hidden = !open;
          list.inert = false;
          if (leaving) { leaving = false; host.inert = false; host.hidden = true; }
          App.nativeChat?.sync();
        };
      }
      App.nativeChat?.sync();
    }

    // Where rows go on past an edge they fade out there.
    function cut() {
      list.classList.toggle("is-cut-top", list.scrollTop > 1);
      list.classList.toggle("is-cut-bottom", list.scrollHeight - list.clientHeight - list.scrollTop > 1);
    }

    function turn(value) {
      open = value;
      try { sessionStorage.setItem(kept, open ? "open" : "closed"); } catch (_) { /* for this page then */ }
      settle(unfold);
    }
    function unfold() {
      toggle.setAttribute("aria-expanded", String(open));
      if (activate) host.classList.toggle("has-overview", open);
      list.hidden = !open;
      if (open) cut();
    }

    return {
      line, toggle, get open() { return open; },
      // `draw` writes what it says. `still`: another chat's stands there as it is.
      show(draw, { still = false, overview = true } = {}) {
        settle(() => {
          host.hidden = false;
          if (activate) {
            toggle.hidden = !overview;
            if (!overview) open = false;
          }
          draw();
          unfold();
        }, { still });
      },
      // After a change that keeps its height.
      drawn() { if (open && !host.hidden) cut(); },
      leave(still) {
        if (host.hidden && !leaving) return;
        if (host.contains(document.activeElement) && window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches) {
          document.getElementById("questionInput")?.focus({ preventScroll: true });
        }
        settle(() => { host.hidden = true; }, { still });
      },
    };
  }

  App.fieldBar = Object.freeze({ create, mover, named, choice,
    wide: () => !wideQuery || wideQuery.matches,
    onWide: run => wideQuery?.addEventListener?.("change", run) });
})();
