// App.fieldBar: a line at the top of the message field that says how the run on
// the page is going, and over it a list that a click opens. Its plan
// (plan-bar.js) and its helpers (helper-bar.js) stand there: among the live
// lines of the chat they went up with every message that came in and slid down
// again. A list opens on that click alone and stays as it was left for as long
// as the tab lives.
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // `host`: the element in the field. `id`: the list's. `kept`: under which
  // name it is remembered whether the list is open. `label` names the list,
  // `rows` are in it and `line` in the button, before the chevron.
  function create(host, { id, kept, label, rows, line: words }) {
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
    line.setAttribute("aria-controls", list.id);
    line.append(...words, chevron);
    line.addEventListener("click", () => turn(!open));
    list.addEventListener("scroll", cut, { passive: true });
    // A question over the field or the keyboard leaves it less room (helpers.css).
    if (window.ResizeObserver) new ResizeObserver(() => { if (!list.hidden) cut(); }).observe(list);
    host.addEventListener("keydown", event => {
      // Not on to the page, where it stops the answer.
      if (event.key !== "Escape" || !open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      line.focus({ preventScroll: true });
      turn(false);
    });
    host.replaceChildren(list, line);

    // It takes its room from the bottom of the page and never moves the text: what
    // it gives back, the chat holds as room under the words (chat-scroll.js letGo).
    // `change` puts it as it stays; the glide there is only drawn over that.
    function settle(change, { still = false } = {}) {
      const from = host.hidden ? 0 : host.getBoundingClientRect().height;
      motion?.cancel();
      motion = null;
      leaving = false;
      host.inert = false;
      if (App.chatScroll?.letGo) App.chatScroll.letGo(host, change); else change();
      const to = host.hidden ? 0 : host.getBoundingClientRect().height;
      // UIKit needs the final height once, not every frame of a hidden list.
      const native = host.id === "helperBar" && document.documentElement.classList.contains("native-chat") && App.native?.can?.("chat-helpers");
      if (!still && !native && Math.abs(to - from) >= 1 && host.animate && !document.hidden && !App.motion?.reduced?.()) {
        const gone = host.hidden;
        leaving = gone;
        host.hidden = false;
        host.inert = gone;
        host.classList.add("is-moving");
        const own = motion = host.animate([{ height: `${from}px`, opacity: from ? 1 : 0 }, { height: `${to}px`, opacity: to ? 1 : 0 }],
          { duration: App.motion?.ms("state") ?? 200, easing: App.motion?.ease("out") || "ease-out" });
        own.onfinish = own.oncancel = () => {
          if (motion && motion !== own) return;
          host.classList.remove("is-moving");
          if (!motion) return;
          motion = null;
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
      line.setAttribute("aria-expanded", String(open));
      list.hidden = !open;
      if (open) cut();
    }

    return {
      line, get open() { return open; },
      // `draw` writes what it says. `still`: another chat's stands there as it is.
      show(draw, { still = false } = {}) { settle(() => { host.hidden = false; draw(); unfold(); }, { still }); },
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

  App.fieldBar = Object.freeze({ create });
})();
