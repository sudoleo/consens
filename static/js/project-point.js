// Runs in the page of a running project while consens.io shows it in a frame
// (docs/connect.md, "Draufzeigen"). The server puts it first into the page and
// fills in which site the frame is in. It says where the page is and, while
// the person points, which part they mean. Everything else is left as it is:
// nothing of it stays in the page, and without the frame around it, it is idle.
(function () {
  "use strict";
  const SITE = "__CONSENS_SITE__";
  document.currentScript?.remove();
  // The view is consens.io, its own empty frame and in that the project
  // (project-view.js). A frame inside the project is not the view.
  if (window.parent === window.top || window.parent.parent !== window.top || !SITE) return;
  const TEXT = 80, SELECTOR = 300, FILE = 160;
  const STILL_PX = 8;
  // Taken now: what a page changes later does not change this.
  const { port1: line, port2: theirs } = new MessageChannel();
  const say = message => line.postMessage(message);

  // --- Where the page is -------------------------------------------------------

  const steps = window.navigation;
  let told = "";
  function where() {
    const path = location.pathname + location.search + location.hash;
    const at = { path: path.slice(0, 2000), title: document.title.slice(0, 200), back: steps?.canGoBack === true };
    const now = JSON.stringify(at);
    if (now === told) return;
    told = now;
    say({ at });
  }
  if (steps?.addEventListener) steps.addEventListener("currententrychange", () => setTimeout(where));
  else {
    for (const name of ["popstate", "hashchange"]) window.addEventListener(name, () => setTimeout(where));
    setInterval(() => { if (!document.hidden) where(); }, 1000);
  }
  for (const name of ["DOMContentLoaded", "load"]) window.addEventListener(name, where);

  // Something from another address that this view does not load.
  window.addEventListener("securitypolicyviolation", event => {
    if (event.disposition === "enforce" && /^(?:https?|wss?):/.test(event.blockedURI)) say({ blocked: true });
  }, true);

  // --- What the person points at -------------------------------------------------

  const clean = (value, most) => {
    const words = String(value ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
    return words.length > most ? `${words.slice(0, most - 1)}…` : words;
  };
  const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

  // What is written in a field is the person's own and never goes along.
  function textOf(node) {
    const named = ["aria-label", "alt", "placeholder", "title"].map(name => node.getAttribute(name)).find(Boolean);
    if (FIELDS.has(node.tagName)) return named || node.labels?.[0]?.textContent || node.name || "";
    return named || (node.innerText ?? node.textContent ?? "").slice(0, 400) || node.querySelector?.("[alt], [aria-label]")?.getAttribute("alt") || "";
  }

  const ROLES = { A: "link", BUTTON: "button", IMG: "image", NAV: "navigation", MAIN: "main", HEADER: "banner", FOOTER: "contentinfo", UL: "list", OL: "list", LI: "listitem", TABLE: "table", FORM: "form", SELECT: "combobox", TEXTAREA: "textbox" };
  const FIELD_ROLES = { checkbox: "checkbox", radio: "radio", range: "slider", button: "button", submit: "button", search: "searchbox" };
  function roleOf(node) {
    const { tagName } = node;
    return node.getAttribute("role") || (tagName === "INPUT" ? FIELD_ROLES[node.type] || "textbox" : /^H[1-6]$/.test(tagName) ? "heading" : ROLES[tagName] || "");
  }

  function selectorOf(node) {
    const parts = [];
    for (let at = node; at?.nodeType === 1 && parts.length < 6; at = at.parentElement) {
      const root = at.getRootNode();
      const only = query => { try { return root.querySelectorAll(query).length === 1; } catch (_) { return false; } };
      const mark = at.getAttribute("data-testid");
      const own = at.id && only(`#${CSS.escape(at.id)}`) ? `#${CSS.escape(at.id)}` : mark && only(`[data-testid=${JSON.stringify(mark)}]`) ? `[data-testid=${JSON.stringify(mark)}]` : "";
      if (own) { parts.unshift(own); break; }
      const tag = at.localName;
      const classes = [...at.classList].slice(0, 2).map(name => `.${CSS.escape(name)}`).join("");
      const same = [...(at.parentElement?.children || [])].filter(other => other.localName === tag);
      parts.unshift(same.length > 1 ? `${tag}${classes}:nth-of-type(${same.indexOf(at) + 1})` : tag + classes);
      if (tag === "body") break;
    }
    return parts.join(" > ");
  }

  // The path inside the project: where the computer keeps it is nobody's business here.
  function fileOf(value) {
    const path = String(value || "").replace(/^\w+:\/\/[^/]*/, "").replace(/[?#].*$/, "").replace(/\\/g, "/").replace(/^\/@fs/, "").replace(/^(?:\.|webpack-internal:|\(\w+\))\/+/, "");
    const inside = /(?:^|\/)((?:src|app|pages|components|lib|layouts|routes)\/.+)$/.exec(path);
    return clean(inside ? inside[1] : path.split("/").filter(Boolean).slice(-3).join("/"), FILE);
  }
  const source = (file, line = 0, component = "") => ({ file: fileOf(file), line: Number.isInteger(+line) && +line > 0 ? +line : 0, component: clean(component, 60) });

  // What development builds of the usual frameworks keep beside an element.
  function sourceOf(start) {
    for (let node = start, up = 0; node?.nodeType === 1 && up < 12; node = node.parentElement, up += 1) {
      const astro = node.getAttribute("data-astro-source-file");
      if (astro) return source(astro, (node.getAttribute("data-astro-source-loc") || "").split(":")[0]);
      const marked = node.getAttribute("data-v-inspector") || node.getAttribute("data-source-loc") || "";
      const place = /^(.+?):(\d+)(?::\d+)?$/.exec(marked);
      if (place) return source(place[1], place[2]);
      const svelte = node.__svelte_meta?.loc;
      if (svelte?.file) return source(svelte.file, svelte.line);
      const vue = node.__vueParentComponent?.type;
      if (vue?.__file) return source(vue.__file, 0, vue.__name || vue.name);
      const key = Object.keys(node).find(name => name.startsWith("__reactFiber$"));
      if (!key) continue;
      let owner = node[key]?._debugOwner;
      for (let fiber = node[key]; fiber; fiber = fiber.return) if (fiber._debugSource?.fileName) {
        return source(fiber._debugSource.fileName, fiber._debugSource.lineNumber, nameOf(owner));
      }
      // React 19 only keeps where it was made, in the file as it was served:
      // its lines are not those of the person's file.
      for (const line of String(node[key]?._debugStack?.stack || "").split("\n").slice(1)) {
        const [, address] = /((?:https?|webpack-internal|about|rsc):\/\/[^\s)]+?):\d+:\d+/.exec(line) || [];
        if (address && !/node_modules|\/@react-refresh|react[-.]dom|jsx-(?:dev-)?runtime|\/\.vite\//.test(address)) return source(address, 0, nameOf(owner));
      }
      while (owner && !nameOf(owner)) owner = owner._debugOwner;
      return owner ? { file: "", line: 0, component: nameOf(owner) } : null;
    }
    return null;
  }
  const nameOf = owner => clean(owner?.name || owner?.type?.displayName || owner?.type?.name || "", 60);

  function about(node) {
    const box = node.getBoundingClientRect();
    return { tag: node.localName.slice(0, 40), role: clean(roleOf(node), 40), text: clean(textOf(node), TEXT), selector: clean(selectorOf(node), SELECTOR),
      box: [box.left, box.top, box.width, box.height].map(Math.round), view: [innerWidth, innerHeight],
      path: (location.pathname + location.search).slice(0, 300), source: sourceOf(node) };
  }

  // --- The outline -------------------------------------------------------------------
  // Over the page, in the layer above its dialogs, and gone when nobody points.

  let pointing = false, over = null, chosen = null, cover = null, press = null;

  function frame() {
    if (cover) return cover;
    const node = document.createElement("div");
    node.popover = "manual";
    Object.assign(node.style, { all: "initial", position: "fixed", inset: "0", width: "100vw", height: "100vh", maxWidth: "none", maxHeight: "none", margin: "0", padding: "0", border: "0", background: "transparent", pointerEvents: "none", zIndex: "2147483647", overflow: "hidden" });
    const line = document.createElement("div");
    Object.assign(line.style, { all: "initial", position: "absolute", boxSizing: "border-box", borderRadius: "3px", border: "2px solid #fff", outline: "2px solid #111", pointerEvents: "none" }); // i18n-ignore
    node.attachShadow({ mode: "closed" }).append(line);
    cover = { node, line };
    return cover;
  }
  function outline(node) {
    if (!node?.isConnected) { cover?.node.remove(); return; }
    const { node: layer, line: edge } = frame();
    if (!layer.isConnected) {
      document.documentElement.append(layer);
      try { layer.showPopover(); } catch (_) { /* no such layer here: it stands over all but dialogs */ }
    }
    const box = node.getBoundingClientRect();
    Object.assign(edge.style, { left: `${box.left - 3}px`, top: `${box.top - 3}px`, width: `${box.width + 6}px`, height: `${box.height + 6}px` });
  }
  const draw = () => { if (pointing) outline(chosen || over); };

  function point(on) {
    if (pointing === on) return;
    pointing = on;
    over = chosen = press = null;
    outline(null);
  }

  const meant = event => { const [first] = event.composedPath(); return first?.nodeType === 1 ? first : first?.parentElement || document.documentElement; };
  function hold(event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }
  const HELD = ["mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "dragstart", "submit"];
  for (const name of HELD) window.addEventListener(name, event => { if (pointing) hold(event); }, true);
  window.addEventListener("pointermove", event => {
    if (!pointing || event.pointerType === "touch") return;
    over = meant(event);
    draw();
  }, true);
  window.addEventListener("pointerdown", event => {
    if (!pointing) return;
    press = { x: event.clientX, y: event.clientY, id: event.pointerId };
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener("pointercancel", () => { press = null; }, true);
  window.addEventListener("pointerup", event => {
    if (!pointing) return;
    event.stopImmediatePropagation();
    const from = press;
    press = null;
    // A finger that moved has scrolled.
    if (!from || from.id !== event.pointerId || Math.hypot(event.clientX - from.x, event.clientY - from.y) > STILL_PX) return;
    chosen = meant(event);
    draw();
    // A finger hides what it touches: the person says yes to it outside.
    say({ picked: about(chosen), sure: event.pointerType !== "touch" });
  }, true);
  window.addEventListener("keydown", event => {
    if (!pointing || event.key !== "Escape") return;
    hold(event);
    point(false);
    say({ pointing: false });
  }, true);
  for (const name of ["scroll", "resize"]) window.addEventListener(name, draw, { capture: true, passive: true });

  line.onmessage = ({ data }) => {
    if (typeof data?.point === "boolean") point(data.point);
    if (data?.go === "back" && steps?.canGoBack) steps.back();
    if (data?.go === "reload") location.reload();
  };
  // Only the page around it all can hear this, and only if it is consens.io.
  window.top.postMessage({ consens: "project", hello: 1 }, SITE, [theirs]);
  where();
})();
