// App.panelWidth: how wide the panel beside a chat on the user's computer is
// while something in it is there to be looked at, a running project
// (project-view.js) or the browser (browser-view.js). Both have one edge to
// drag and remember one width; every other level keeps the panel's own.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEY = "consensio.projectWidth.v1";
  // What the chat keeps: at least, and as long as nobody has drawn the edge.
  const LEAST = 346, CHAT = 420, CHAT_AT_EASE = 480;
  const docked = window.matchMedia?.("(min-width: 1200px)");
  // The handle of the level that stands there now.
  let held = null;

  const across = () => document.documentElement.clientWidth;
  const room = () => {
    const side = document.getElementById("appSidebar")?.getBoundingClientRect();
    return across() - Math.max(0, side?.right || 0);
  };
  const wanted = () => { try { return Number(localStorage.getItem(KEY)) || 0; } catch (_) { return 0; } };
  const clamp = width => Math.round(Math.max(LEAST, Math.min(room() - CHAT, width)));
  const ease = () => Math.min(room() - CHAT_AT_EASE, across() * 0.46);
  function widen(width = wanted() || ease()) {
    const root = document.documentElement;
    if (held && docked?.matches) root.style.setProperty("--agent-panel-width", `${clamp(width)}px`);
    else root.style.removeProperty("--agent-panel-width");
    held?.setAttribute("aria-valuenow", String(clamp(width)));
  }
  const keep = width => { try { localStorage.setItem(KEY, String(clamp(width))); } catch (_) { /* for this page then */ } widen(width); };

  // The edge to drag, for the root of a level.
  function handle() {
    const node = Object.assign(document.createElement("div"), { className: "project-resizer", tabIndex: 0 });
    node.setAttribute("role", "separator");
    node.setAttribute("aria-orientation", "vertical");
    node.setAttribute("aria-label", App.t("Resize the view"));
    let drag = null;
    const finish = event => {
      if (!drag || event.pointerId !== drag) return;
      drag = null;
      document.body.classList.remove("is-resizing-project");
      keep(across() - event.clientX);
    };
    node.addEventListener("pointerdown", event => {
      if (event.button) return;
      event.preventDefault();
      drag = event.pointerId;
      try { node.setPointerCapture(drag); } catch (_) { /* a made-up event */ }
      document.body.classList.add("is-resizing-project");
    });
    node.addEventListener("pointermove", event => { if (event.pointerId === drag) widen(across() - event.clientX); });
    for (const name of ["pointerup", "pointercancel"]) node.addEventListener(name, finish);
    node.addEventListener("dblclick", () => { try { localStorage.removeItem(KEY); } catch (_) { /* no storage */ } widen(); });
    node.addEventListener("keydown", event => {
      const step = { ArrowLeft: 40, ArrowRight: -40 }[event.key];
      if (!step) return;
      event.preventDefault();
      event.stopPropagation();
      keep((wanted() || ease()) + step);
    });
    return node;
  }
  // `node` from handle() while its level stands there.
  function hold(node) { held = node; widen(); }
  function drop(node) { if (held === node) { held = null; widen(); } }
  window.addEventListener("resize", () => { if (held) widen(); });
  docked?.addEventListener?.("change", () => { if (held) widen(); });

  App.panelWidth = Object.freeze({ handle, hold, drop });
})();
