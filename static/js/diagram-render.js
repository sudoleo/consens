// =====================================================================
// diagram-render.js
// Drawings in an answer: a ```mermaid block shows as its diagram and an
// SVG as the picture it draws, in the app (markdown-stream.js leaves each
// in a .md-diagram place) and on public pages (the server's code block,
// adopted here). Both are images, never markup in the page.
// This file knows a drawing's place and its size and keeps what was drawn;
// diagram-draw.js draws. paint() puts an SVG into any <img> (a file the
// agent shared from its workspace).
// Export: window.ConsensusDiagram.{key, isSvg, request, settled, warm, render, paint},
// and `parts` for diagram-draw.js.
// =====================================================================

(function initConsensusDiagram() {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  // A drawing that takes longer no longer holds back the text after it
  // (markdown-stream.js streamHold): a slow network must not stop an answer.
  const HOLD_MS = 2500;
  const RETRY_MS = 15000;
  // Longer sources stay code: layout time grows faster than the text.
  const MAX_SOURCE_CHARS = 20000;
  const DRAWINGS_KEPT = 40;
  const SIZES_KEY = "consens.diagramSizes";
  const SIZES_KEPT = 200;
  // A drawing is laid out for the width of its place, in steps of WIDTH_STEP
  // so that a scrollbar coming or going draws nothing anew.
  const WIDTH_STEP = 20;
  const WIDTH_LEAST = 240;
  const WIDTH_MOST = 1600;

  // An image shape ("@{ img: … }") makes Mermaid fetch its address while it
  // draws, in the page. Nothing in an answer loads on its own
  // (markdown-stream.js), so such a block stays code; the CSP's img-src
  // would refuse a foreign host as well.
  // The data in "@{ … }" is YAML, so the key may come quoted, as an alias or
  // spelled in escapes: any "img" in it, or any backslash, refuses the
  // block. Mermaid's lexer ends the data at the first "}" outside double
  // quotes, and so does this.
  function loadsImage(source) {
    const text = String(source || "");
    for (let start = text.indexOf("@{"); start !== -1; start = text.indexOf("@{", start + 2)) {
      let end = start + 2;
      let quoted = false;
      for (; end < text.length; end += 1) {
        if (text[end] === '"') quoted = !quoted;
        else if (text[end] === "}" && !quoted) break;
      }
      const data = text.slice(start + 2, end);
      if (/img/i.test(data) || data.includes("\\")) return true;
    }
    return false;
  }

  // FNV-1a over the source: the name of a diagram's place. Two renders of
  // the same source are the same place (markdown-stream.js keeps its node).
  function key(source) {
    const text = String(source || "");
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(36)}-${text.length.toString(36)}`;
  }

  // ---- The app's colors ------------------------------------------------------
  // An image sees no CSS variable of the page, so the palette is read from
  // the tokens (variables.css, public-tokens.css) when a diagram is asked for.
  function themeName() {
    return document.documentElement.classList.contains("dark-mode")
      || Boolean(document.body && document.body.classList.contains("dark-mode")) ? "dark" : "light";
  }

  // The width a drawing is laid out for: its place's, in steps.
  let lastWidth = 720;
  function span(width) {
    const value = Number(width) > 0 ? Number(width) : lastWidth;
    return Math.max(WIDTH_LEAST, Math.min(WIDTH_MOST, Math.floor(value / WIDTH_STEP) * WIDTH_STEP));
  }

  // ---- SVG pictures ------------------------------------------------------------
  // A model's SVG shows as the picture it draws, like a diagram as an image:
  // an image runs no script and loads nothing, so the markup keeps its
  // styles, gradients, filters and animations. What could run or load where
  // the file is opened on its own goes first, and that cleaned file is what
  // the viewer downloads.
  //
  // What may stand before the root: a byte order mark, the XML declaration,
  // comments and a doctype without an internal subset. Entities declared
  // there could grow a small source into gigabytes while it is parsed, so a
  // source that declares any is never drawn.
  const PROLOG = /^(?:\uFEFF|\s|<\?xml\b[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+svg\b[^>[]*>)*/i;
  const SVG_ROOT = /^<svg[\s>]/;
  // An icon of 24 px is drawn larger, as a drawing stays sharp at any size,
  // and a picture far beyond any screen smaller.
  const PICTURE_LEAST = 128;
  const PICTURE_MOST = 4096;
  const UNITS = { px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
  // The source from its <svg> on, or "" for anything else.
  function svgBody(source) {
    const text = String(source || "");
    const body = text.slice(PROLOG.exec(text)[0].length);
    return SVG_ROOT.test(body) ? body : "";
  }
  const isSvg = source => Boolean(svgBody(source));
  // A Mermaid source never opens with markup: this is how a place of either
  // kind is told apart by its source alone.
  const isMarkup = source => /^\uFEFF?\s*</.test(String(source || ""));

  // The one <svg> element of a source, read the way a page reads inline SVG
  // (an inert template: nothing in it loads or runs). Anything beside it,
  // such as HTML the parser moved out of the drawing, means it is no picture.
  function parseSvg(source) {
    const body = svgBody(source);
    const template = document.createElement("template");
    template.innerHTML = body;
    const nodes = [...template.content.childNodes]
      .filter(node => node.nodeType === Node.ELEMENT_NODE || (node.nodeType === Node.TEXT_NODE && node.data.trim()));
    const svg = nodes.length === 1 ? nodes[0] : null;
    if (!body || !svg || svg.namespaceURI !== SVG || svg.localName !== "svg") throw new Error("no picture");
    return svg;
  }

  function lengthOf(value) {
    const match = /^\s*\+?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(String(value || ""));
    const length = match ? parseFloat(match[1] + (match[2] || "")) * UNITS[(match[3] || "px").toLowerCase()] : NaN;
    return Number.isFinite(length) ? length : NaN;
  }

  // The picture's frame (its viewBox, or the area its own size covers) and
  // the size it is drawn at: its width and height, else its viewBox's, else
  // the 300 × 150 a browser gives an SVG without either.
  function measure(svg) {
    const numbers = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    const valid = numbers.length === 4 && numbers.every(Number.isFinite) && numbers[2] > 0 && numbers[3] > 0;
    const box = valid && numbers[2] / numbers[3] > 0 && Number.isFinite(numbers[2] / numbers[3]) ? numbers : null;
    let width = lengthOf(svg.getAttribute("width"));
    let height = lengthOf(svg.getAttribute("height"));
    const ratio = box ? box[2] / box[3] : 2;
    if (!(width > 0) && !(height > 0)) [width, height] = box ? [box[2], box[3]] : [300, 150];
    else if (!(width > 0)) width = height * ratio;
    else if (!(height > 0)) height = width / ratio;
    if (!Number.isFinite(width) || !Number.isFinite(height)) [width, height] = [300, 150];
    const longer = Math.max(width, height);
    const scale = longer < PICTURE_LEAST ? PICTURE_LEAST / longer : longer > PICTURE_MOST ? PICTURE_MOST / longer : 1;
    return { view: box || [0, 0, width, height], width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)) };
  }

  // The size a source will be drawn at, known before it is (its place has
  // it from the first frame), or null. A block still being written has it
  // once its <svg …> tag is complete.
  function sizeOfSvg(source) {
    try {
      return measure(parseSvg(source));
    } catch (_) {
      return null;
    }
  }
  function sizeOfOpenSvg(partial) {
    const body = svgBody(partial);
    let quote = "";
    for (let index = 0; index < body.length; index += 1) {
      const mark = body[index];
      if (quote) { if (mark === quote) quote = ""; } else if (mark === '"' || mark === "'") quote = mark;
      else if (mark === ">") return sizeOfSvg(`${body.slice(0, index + 1)}</svg>`);
    }
    return null;
  }

  // ---- Drawings by source ----------------------------------------------------
  // theme + width + source -> { state: "pending" | "drawn" | "failed", since, done, picture, kind, outcome, live }.
  const drawings = new Map();

  // On a public page diagram-draw.js is the next script, and this one starts first.
  function allScripts() {
    if (document.readyState === "complete") return Promise.resolve();
    return new Promise(resolve => {
      document.addEventListener("DOMContentLoaded", resolve, { once: true });
      window.addEventListener("load", resolve, { once: true });
    });
  }

  // What draws. In /app it is not part of the start: a drawing that is asked
  // for loads it, and its place waits as it waits for Mermaid.
  function drawing(run) {
    if (window.ConsensusDiagramDrawing) return run(window.ConsensusDiagramDrawing);
    const loaded = window.App && window.App.later ? window.App.later.load("diagrams", { quiet: true }) : allScripts();
    return loaded.then(() => {
      if (!window.ConsensusDiagramDrawing) throw Object.assign(new Error("not loaded"), { again: true });
      return run(window.ConsensusDiagramDrawing);
    });
  }

  // A picture is drawn for a theme only (its colors), a diagram also for the
  // width of its place.
  function request(source, theme, width) {
    theme = theme || themeName();
    const picture = isMarkup(source);
    const wide = picture ? 0 : span(width);
    const id = `${theme}\n${wide}\n${source}`;
    let entry = drawings.get(id);
    // A diagram Mermaid cannot read stays code; one whose Mermaid did not
    // arrive (the network) is tried again by a later look, not at once.
    if (entry && !(entry.again && Date.now() - entry.since > RETRY_MS)) return entry;
    entry = { state: "pending", since: Date.now(), picture: null, done: null, again: false, live: false,
      kind: sourceKind(source), outcome: "" };
    drawings.set(id, entry);
    for (const old of drawings.keys()) {
      if (drawings.size <= DRAWINGS_KEPT) break;
      if (drawings.get(old).state !== "pending") drawings.delete(old);
    }
    const work = picture ? drawing(({ drawSvg }) => drawSvg(source, theme))
      : source.trim() && source.length <= MAX_SOURCE_CHARS && !loadsImage(source) ? drawing(({ draw }) => draw(source, theme, wide))
        : Promise.reject(Object.assign(new Error("no diagram"), { refused: true }));
    entry.done = work.then(result => {
      entry.state = "drawn";
      entry.picture = result;
      entry.kind = result.kind;
      entry.outcome = result.mended ? "mended" : "drawn";
      if (!picture) rememberSize(source, wide, result);
    }, error => {
      entry.state = "failed";
      entry.again = Boolean(error && error.again);
      entry.outcome = entry.again ? "load" : error && error.refused ? "refused" : "syntax";
      entry.since = Date.now();
    }).then(() => { if (entry.live) report(source, entry); });
    return entry;
  }

  // The stream's question (markdown-stream.js streamHold): whether the text
  // after this diagram may show, which is once it is drawn, failed or late.
  // Only an answer that is being written asks, so this is also where a
  // diagram counts as one a model just wrote. The block's place is already
  // on the page: the drawing asked for is the one for its width.
  function settled(source) {
    const text = String(source || "");
    const place = document.querySelector(`.md-diagram[data-diagram="${key(text)}"]`);
    const entry = request(text, "", place ? widthOf(place) : 0);
    entry.live = true;
    report(text, entry);
    return entry.state !== "pending" || Date.now() - entry.since > HOLD_MS;
  }

  // ---- Counting ---------------------------------------------------------------
  // How often a model's diagram or picture is drawn and how often it cannot
  // be read (docs/analytics.md, app_diagram): once per drawing of an answer
  // being written, never for a chat opened later. Its kind is one of
  // Mermaid's names or "svg", never a word of the model's.
  const KINDS = ["flowchart", "sequence", "class", "state", "er", "gantt", "pie", "xychart", "mindmap", "timeline",
    "quadrant", "sankey", "git", "journey", "c4", "requirement", "block", "kanban", "architecture", "packet", "radar",
    "treemap"];
  function kindOf(name) {
    const word = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (word.startsWith("graph")) return "flowchart";
    return KINDS.find(kind => word.startsWith(kind)) || "other";
  }
  // The kind a source names in its first line, after its front matter and
  // its "%%" lines: what a block that could not be drawn was meant to be.
  // Markup is an SVG picture.
  function sourceKind(source) {
    if (isMarkup(source)) return "svg";
    const lines = String(source || "").split("\n");
    let index = 0;
    if (lines[0].trim() === "---") index = lines.findIndex((line, at) => at > 0 && line.trim() === "---") + 1 || lines.length;
    for (; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (line && !line.startsWith("%%")) return kindOf(line.split(/[^A-Za-z0-9-]/)[0]);
    }
    return "other";
  }

  const reported = new Set();
  function report(source, entry) {
    const name = key(source);
    if (entry.state === "pending" || reported.has(name) || typeof window.trackUmamiEvent !== "function") return;
    reported.add(name);
    window.trackUmamiEvent("app_diagram", { kind: entry.kind, outcome: entry.outcome });
  }

  // The block is still being written: Mermaid and the diagram's kind (named
  // in its first line) load meanwhile, so the finished block draws at once.
  // A picture needs nothing loaded; its field takes the picture's size as
  // soon as its <svg …> tag is complete, so the picture takes the field's
  // place without moving the text.
  const warmed = new Set();
  function warm(partial, place) {
    if (isMarkup(partial)) {
      if (!place) return;
      place.classList.add("is-picture");
      const size = sizeOfOpenSvg(partial);
      if (size) setSize(place, size.width, size.height);
      return;
    }
    const first = String(partial || "").trim().split("\n")[0].trim();
    if (warmed.has(first)) return;
    warmed.add(first);
    drawing(draws => draws.warm(partial, first)).catch(() => {});
  }

  // ---- The size a diagram had ------------------------------------------------
  // Known before it is drawn again (a chat opened later), so its place has
  // its size from the first frame and nothing below it moves. Kept by the
  // width it was laid out for, which may change its shape.
  function sizes() {
    try {
      const stored = JSON.parse(localStorage.getItem(SIZES_KEY) || "{}");
      return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    } catch (_) { return {}; }
  }
  function rememberSize(source, wide, result) {
    try {
      const stored = sizes();
      const name = `${key(source)}@${wide}`;
      delete stored[name];
      stored[name] = [result.width, result.height];
      const names = Object.keys(stored);
      for (const old of names.slice(0, Math.max(0, names.length - SIZES_KEPT))) delete stored[old];
      localStorage.setItem(SIZES_KEY, JSON.stringify(stored));
    } catch (_) { /* Private mode or a full store: the place keeps its default field. */ }
  }
  function setSize(place, width, height) {
    place.style.setProperty("--diagram-width", String(width));
    place.style.setProperty("--diagram-height", String(height));
    place.classList.add("has-size");
  }

  // ---- A diagram's place -----------------------------------------------------
  // The answer around a diagram is the model's and never translated, its
  // attributes included (data-i18n-skip, i18n.js): the app's own words in
  // it go through App.t here.
  function say(text) {
    return window.App && window.App.t ? window.App.t(text) : text;
  }

  function sourceOf(place) {
    const code = place.querySelector(":scope > pre > code");
    return code ? code.textContent.replace(/\n$/, "") : "";
  }

  // The width a place offers its drawing; one not laid out yet (a hidden
  // panel) is taken to be as wide as the last place that was.
  function widthOf(place) {
    const width = place.clientWidth;
    if (width > 0) lastWidth = width;
    return width > 0 ? width : lastWidth;
  }

  // The viewer gets whichever of the two layouts of a turned flowchart
  // (draw()) is larger in a window of this size: the model's own sideways
  // one has room there.
  function forViewer(shown) {
    if (!shown.other) return shown;
    const room = [Math.max(200, window.innerWidth - 64), Math.max(200, window.innerHeight - 120)];
    const fit = result => Math.min(room[0] / result.width, room[1] / result.height);
    return fit(shown.other) > fit(shown) ? shown.other : shown;
  }

  // ---- Enlarged ---------------------------------------------------------------
  // A public page (Share, Watch) has no viewer of the app's: a dialog of its
  // own shows the drawing as large as the window allows, up to twice its
  // size. One that would be too small to read there (diagram.css,
  // --diagram-min-scale) stands at the readable size and scrolls in the
  // dialog, by touch, wheel or the arrow keys. Escape, the cross and a
  // click beside it close it; the focus goes back to the diagram.
  const GROWS = 2;
  const READABLE = 0.75;
  let ownViewer = null;
  function viewerOfPage() {
    if (ownViewer) return ownViewer;
    const dialog = document.createElement("dialog");
    dialog.className = "md-diagram-viewer";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "md-diagram-viewer-close";
    close.setAttribute("aria-label", say("Close preview"));
    close.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    const stage = document.createElement("div");
    stage.className = "md-diagram-viewer-stage";
    stage.tabIndex = 0;
    const image = document.createElement("img");
    image.alt = "";
    stage.append(image);
    dialog.append(close, stage);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("close", () => {
      const back = ownViewer.opener;
      ownViewer.opener = null;
      if (back && back.isConnected) back.focus({ preventScroll: true });
    });
    document.body.append(dialog);
    ownViewer = { dialog, stage, image, opener: null };
    return ownViewer;
  }
  function enlarge(shown, opener) {
    const viewer = viewerOfPage();
    const { dialog, stage, image } = viewer;
    viewer.opener = opener;
    const name = shown.title || say(shown.kind === "svg" ? "Picture" : "Diagram");
    dialog.setAttribute("aria-label", name);
    image.alt = name;
    image.src = `data:image/svg+xml;base64,${shown.data}`;
    if (!dialog.open) dialog.showModal();
    const room = [Math.max(120, stage.clientWidth - 32), Math.max(120, stage.clientHeight - 32)];
    const fit = Math.min(room[0] / shown.width, room[1] / shown.height, GROWS);
    const scale = Math.max(fit, READABLE);
    image.style.width = `${Math.round(shown.width * scale)}px`;
    image.style.height = `${Math.round(shown.height * scale)}px`;
    stage.scrollTo(0, 0);
    stage.focus({ preventScroll: true });
  }

  // The name a drawing is downloaded under: its title, else what it is.
  function fileName(shown) {
    const words = String(shown.title || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
    return `${words.slice(0, 60).replace(/-+$/, "") || (shown.kind === "svg" ? "picture" : "diagram")}.svg`; // i18n-ignore
  }

  // In the app's viewer a drawing keeps what it was made from: its code to
  // copy, and the file to download (a picture as the model wrote it, less
  // what could run; a diagram as drawn).
  function viewerActions(place, shown) {
    const attachments = window.App && window.App.attachments;
    const actions = [];
    if (navigator.clipboard && navigator.clipboard.writeText) {
      actions.push({ label: "Copy code", done: "Copied", run: () => navigator.clipboard.writeText(sourceOf(place)) });
    }
    if (attachments && attachments.save) {
      const bytes = () => shown.kind === "svg" ? shown.file : Uint8Array.from(atob(shown.data), mark => mark.charCodeAt(0));
      actions.push({ label: "Download",
        run: () => attachments.save(new Blob([bytes()], { type: "image/svg+xml" }), fileName(shown)) });
    }
    return actions;
  }

  // The field the diagram is drawn into (diagram.css): there from the first
  // frame, so the drawing takes the place of its field, not room below it.
  // A click enlarges it: in /app in the picture viewer (attachments.js),
  // elsewhere in a dialog of its own (enlarge()).
  function figureOf(place) {
    let figure = place.querySelector(":scope > .md-diagram-figure");
    if (figure) return figure;
    figure = document.createElement("div");
    figure.className = "md-diagram-figure";
    const image = document.createElement("img");
    image.alt = "";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "md-diagram-open";
    open.setAttribute("aria-label", say(isMarkup(sourceOf(place)) ? "Open picture" : "Open diagram"));
    open.disabled = true;
    open.append(image);
    open.addEventListener("click", () => {
      const shown = place._diagram && forViewer(place._diagram);
      if (!shown) return;
      const viewer = window.App && window.App.attachments && window.App.attachments.openStored;
      if (viewer) {
        viewer({ name: fileName(shown), title: shown.title || say(shown.kind === "svg" ? "Picture" : "Diagram"),
          mime: "image/svg+xml", data: shown.data, drawing: true, width: shown.width, height: shown.height,
          trigger: open, actions: viewerActions(place, shown) });
      } else if (typeof HTMLDialogElement === "function") {
        enlarge(shown, open);
      }
    });
    figure.append(open);
    place.prepend(figure);
    return figure;
  }

  // A drawing wider than its place pans sideways in it (diagram.css). A side
  // that hides more of it fades out instead of ending in a cut, so the reader
  // sees that it goes on; the classes follow the place's size and scroll.
  // A place that grows or shrinks by a step (a turned phone, a panel
  // opened beside the chat) gets the drawing for its new width once it has
  // settled.
  function watchPan(place) {
    if (place._diagramPan) return;
    let later = 0;
    place._diagramPan = () => {
      const hidden = place.scrollWidth - place.clientWidth;
      place.classList.toggle("is-cut-start", hidden > 1 && place.scrollLeft > 1);
      place.classList.toggle("is-cut-end", hidden > 1 && place.scrollLeft < hidden - 1);
    };
    place.addEventListener("scroll", place._diagramPan, { passive: true });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        place._diagramPan();
        clearTimeout(later);
        if (place.clientWidth > 0 && place.isConnected && span(place.clientWidth) !== place._diagramSpan) {
          later = setTimeout(() => { if (place.isConnected) fill(place); }, 200);
        }
      }).observe(place);
    }
    place._diagramPan();
  }

  function show(place, result, theme, wide) {
    const figure = figureOf(place);
    const image = figure.querySelector("img");
    const open = figure.querySelector(".md-diagram-open");
    if (open) open.disabled = false;
    place._diagram = result;
    image.alt = result.title || say(result.kind === "svg" ? "Picture" : "Diagram");
    image.src = `data:image/svg+xml;base64,${result.data}`;
    setSize(place, result.width, result.height);
    place.dataset.drawn = theme;
    place._diagramSpan = wide;
    place.classList.remove("is-code");
    place.classList.add("is-drawn");
    // A picture is scaled into its place (diagram.css), never panned.
    if (result.kind !== "svg") watchPan(place);
  }

  function fill(place) {
    const theme = themeName();
    const source = sourceOf(place);
    const picture = isMarkup(source);
    place.classList.toggle("is-picture", picture);
    const wide = picture ? 0 : span(widthOf(place));
    if (place.dataset.drawn === theme && place._diagramSpan === wide) return;
    const entry = request(source, theme, wide);
    if (entry.state === "drawn") {
      show(place, entry.picture, theme, wide);
    } else if (entry.state === "failed") {
      // What cannot be read stays what the model wrote: a code block.
      if (!place.dataset.drawn) place.classList.add("is-code");
    } else if (!place._diagramWaits) {
      if (!place.dataset.drawn) {
        const known = picture ? sizeOfSvg(source) : sizes()[`${place.dataset.diagram}@${wide}`];
        if (picture && known) setSize(place, known.width, known.height);
        else if (Array.isArray(known) && known[0] > 0 && known[1] > 0) setSize(place, known[0], known[1]);
        figureOf(place);
      }
      place._diagramWaits = true;
      entry.done.then(() => {
        // Mermaid may finish after the chat has stopped aligning its question.
        // A far turn can keep its outer height while its contents grow.
        const turn = place.closest(".thread-history-turn");
        const restore = turn && window.App?.chatScroll?.preserveAbove?.(turn.classList.contains("is-far") ? turn : place);
        place._diagramWaits = false;
        // Only a drawing the reader waited for comes into view; one that is
        // there at once (drawn before) stands.
        if (!place.dataset.drawn) place.classList.add("is-arriving");
        // In view, what stands below glides to the drawing's own height.
        const box = place.getBoundingClientRect(), glide = window.App?.threadGlide;
        if (!restore && box.height && box.bottom > 0 && box.top < window.innerHeight && glide?.fits(place)) glide.run(place, () => fill(place));
        else fill(place);
        restore?.();
      });
    }
  }

  // An <img> that shows an SVG source, such as a file the agent shared
  // (agent-workspace.js): drawn for the theme on screen and again when it
  // changes (start()). Resolves with the picture; rejects when the source
  // is none, and the <img> stays as it was.
  function paint(img, source) {
    const theme = themeName();
    img._svgSource = source;
    const entry = request(source, theme);
    const show = () => {
      if (entry.state !== "drawn") throw new Error("no picture");
      if (img._svgSource === source) {
        img.src = `data:image/svg+xml;base64,${entry.picture.data}`;
        img.dataset.svgDrawn = theme;
      }
      return entry.picture;
    };
    return entry.state === "pending" ? entry.done.then(show) : Promise.resolve().then(show);
  }

  // A code block the server rendered (public pages) becomes a place: a
  // diagram, or a picture (public_markdown.py names a block "svg" only when
  // its code is one <svg> element).
  function adopt(root) {
    root.querySelectorAll("pre > code.language-mermaid, pre > code.language-svg").forEach(code => {
      const pre = code.parentElement;
      if (pre.parentElement && pre.parentElement.classList.contains("md-diagram")) return;
      const place = document.createElement("div");
      place.className = "md-diagram";
      place.dataset.diagram = key(code.textContent.replace(/\n$/, ""));
      pre.replaceWith(place);
      place.append(pre);
    });
  }

  function render(root) {
    if (!root || !root.querySelectorAll) return;
    adopt(root);
    root.querySelectorAll(".md-diagram[data-diagram]").forEach(fill);
  }

  function start() {
    render(document);
    // The app and the public pages mark dark mode on <body> or <html>.
    let lastTheme = themeName();
    const repaint = () => {
      if (!window.document?.documentElement) return;
      const theme = themeName();
      if (theme === lastTheme) return;
      lastTheme = theme;
      document.querySelectorAll(".md-diagram.is-drawn").forEach(place => {
        if (place.dataset.drawn !== theme) fill(place);
      });
      document.querySelectorAll("img[data-svg-drawn]").forEach(img => {
        if (img.dataset.svgDrawn !== theme && img._svgSource) paint(img, img._svgSource).catch(() => {});
      });
    };
    const watcher = new MutationObserver(repaint);
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    if (document.body) watcher.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  window.ConsensusDiagram = { key, isSvg, request, settled, warm, render, paint,
    parts: { SVG, themeName, isSvg, parseSvg, measure, kindOf, sourceKind } };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
