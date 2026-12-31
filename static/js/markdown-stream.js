// =====================================================================
// markdown-stream.js
// Markdown-Rendering (sanitised) + SSE-Streaming-Helfer.
// Exporte: window.injectMarkdown, window.morphMarkdown,
// window.isPlainMarkdown, window.keepTextSelection,
// window.renderMarkdownFragment,
// window.renderMarkdownStream, window.resetMarkdownStream,
// window.createStreamRenderer, window.streamSSERequest.
// App.readEventStream (readSSEStream, auch fuer connect-tasks.js).
// Call-time-Abhaengigkeiten: DOMPurify, marked (static/vendor), window.ConsensusMath,
// window.ConsensusDiagram (diagram-render.js), window.ConsensusCode
// (code-highlight.js),
// window.linkifySourceTags,
// window.currentEvidenceSources, window.App.taskChecks (task-checks.js).
// =====================================================================

function reportMarkdownFallback(missingDependency) {
  window.App?.reportCriticalError?.({
    type: "dependency_unavailable",
    phase: "markdown_render",
    message: "Markdown renderer unavailable; displaying unformatted text.",
    details: missingDependency
  });
}

// Model output is untrusted: an injected instruction (web page, file, mail,
// calendar event) could make the model emit markup that loads a remote URL
// with private data in it the moment the answer renders. Nothing in a model
// answer may therefore trigger a request on its own: no remote images, media,
// <style> blocks or CSS with url()/functions. Links still need a click.
// SVG <image>/<feImage> and MathML <mglyph> load their href/src like an <img>.
//
// An answer is something to read, never a part of the app. The app finds its
// own elements by id (document.getElementById, window.<name>), and an answer
// stands in the same document, in the history even before the composer: an
// element of the answer with the composer's id would be the one the app
// reads the next message from. So every id and name in an answer gets a
// prefix (SANITIZE_NAMED_PROPS, "user-content-"), and an answer has no
// controls: a field, a button or a dialog of its own could pass for the
// app's. Nor does it reach the app's: a label's "for" names the app's id as
// it stands (the prefix covers only id and name), and a click on it is a
// click on that button or switch.
const MODEL_HTML_CONFIG = {
  FORBID_TAGS: ["style", "video", "audio", "source", "picture", "track", "form", "input", "link", "meta",
    "image", "feimage", "mglyph",
    "textarea", "select", "option", "optgroup", "button", "datalist", "fieldset", "output", "dialog"],
  FORBID_ATTR: ["srcset", "poster", "background", "ping", "for"],
  SANITIZE_NAMED_PROPS: true
};

// What an answer's own style attribute may set: how its words and boxes look
// where they stand. Nothing that takes an element out of its place or lays
// it over the app (position, margins, sizes, transforms, z-index): a box over
// the composer could pass for the app's.
const ANSWER_STYLE_PROPERTIES = new Set(["color", "background-color", "font-weight", "font-style",
  "text-align", "vertical-align"]);
const ANSWER_STYLE_FAMILIES = ["text-decoration", "border", "padding"];

function keepsItsPlace(property) {
  return ANSWER_STYLE_PROPERTIES.has(property)
    || ANSWER_STYLE_FAMILIES.some(family => property === family || property.startsWith(`${family}-`));
}

// The browser's own parser reads the declarations (element.style), never a
// pattern over the attribute's text: what it does not know is no declaration.
function keepAnswerStyle(el) {
  const style = el.style;
  if (!style || typeof style.removeProperty !== "function") { el.removeAttribute("style"); return; }
  for (const property of Array.from(style)) {
    if (!keepsItsPlace(property)) style.removeProperty(property);
  }
  const kept = style.cssText;
  if (kept) el.setAttribute("style", kept); else el.removeAttribute("style");
}

// The same for classes: the app's stylesheets stand in this document, and one
// of their names lays a box over the page as well as a style of its own does.
// What stays are the names the renderer below writes itself.
const ANSWER_CLASS = /^(?:language-.+|md-(?:task|picture|diagram|footnote(?:-label|-ref)?))$/;

function keepAnswerClasses(el) {
  const names = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  const kept = names.filter(name => ANSWER_CLASS.test(name));
  if (kept.length === names.length) return;
  if (kept.length) el.setAttribute("class", kept.join(" ")); else el.removeAttribute("class");
}

// The browser's own URL parser decides: it drops tabs and newlines and reads
// "\" as "/", so "/<tab>/host" or "/\host" would leave the site, and it
// resolves "..", so "/static/../api/x" is no file. Of this site only its
// files load: every other path is an endpoint that acts on the request, and
// a VM path ("/home/sprite/plot.png") is a note like a file name.
function isInlineImageSource(src) {
  if (/^data:image\//i.test(src)) return true;
  if (!src.startsWith("/")) return false;
  try {
    const url = new URL(src, window.location.href);
    return url.origin === window.location.origin && url.pathname.startsWith("/static/");
  } catch (error) {
    return false;
  }
}

const LOCAL_IMAGE_ADDRESS = /^(?:file:|[a-z]:[/\\])/i;

function protectedPictureHint() {
  const message = "consens can’t show this image from a protected path. Folders such as .claude and .git can contain credentials or settings. You can attach a safe image directly in the chat.";
  return window.App?.t ? window.App.t(message) : message;
}

function protectedPicturePath(src) {
  if (!src || (!LOCAL_IMAGE_ADDRESS.test(src) && /^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(src))) return false;
  try {
    const path = decodeURIComponent(src.split(/[?#]/, 1)[0]).replace(/\p{Cf}/gu, "").normalize("NFKC").toUpperCase().toLowerCase();
    return /(?:^|[/\\])\.(?:ssh|aws|gnupg|consens|claude|codex|kube|docker|git)(?:[/\\]|$)/.test(path);
  } catch { return false; }
}

// Runs while the nodes still belong to DOMPurify's inert document: an <img>
// starts loading as soon as it is adopted into the page, even detached.
function neutralizeRemoteMedia(root) {
  const doc = root.ownerDocument || document;
  root.querySelectorAll("[class]").forEach(keepAnswerClasses);
  root.querySelectorAll("img").forEach(img => {
    const src = (img.getAttribute("src") || "").trim();
    if (isInlineImageSource(src)) return;
    const note = doc.createElement("span");
    note.className = "blocked-remote-image";
    // Saved answers can still contain the original path. This is only
    // display text. Connect decides what may be read (places.mjs, KEYS).
    if (protectedPicturePath(src)) {
      note.textContent = protectedPictureHint();
      img.replaceWith(note);
      return;
    }
    const alt = (img.getAttribute("alt") || "").trim();
    note.textContent = alt ? `[Image not loaded: ${alt}]` : "[External image not loaded]";
    // A file name or a path of the agent's VM, never loadable here: an
    // answer whose pictures the app shows itself hides it (agent-workspace.css).
    if (!/^(?:https?:)?\/\//i.test(src)) note.classList.add("is-local-ref");
    // A follow-up may refer to a picture already shared in this chat.
    // Keep a relative name for matching only. It must never become a URL.
    try {
      const path = decodeURIComponent(src).replace(/^\.\//, "");
      if (path && !/[:\\?#\x00-\x1f]/.test(path) && !path.split("/").some(part => !part || part === "." || part === "..")) {
        note.dataset.localPicture = path.normalize("NFC");
      }
    } catch { /* malformed escapes leave the blocked image alone */ }
    img.replaceWith(note);
  });
  // Alone on its line (once every image of it is a note), the line goes with it.
  root.querySelectorAll("p > .is-local-ref").forEach(note => {
    if (note.parentElement.textContent.trim() === note.textContent) note.parentElement.classList.add("local-ref-line");
  });
  root.querySelectorAll("[style]").forEach(el => {
    if (/[()\\]|url|image|@import|expression/i.test(el.getAttribute("style") || "")) {
      el.removeAttribute("style");
      return;
    }
    keepAnswerStyle(el);
  });
  // SVG's fill, stroke, mask, filter, clip-path and markers take url(...):
  // one that points outside the answer (not "#id") goes, like a remote
  // image. They are CSS values: an escape ("\75 rl(") spells url( without
  // the letters, and mask takes image-set("…") too, so an attribute with a
  // backslash or an image function goes as well, as in style.
  root.querySelectorAll("svg, svg *").forEach(el => {
    for (const { name, value } of [...el.attributes]) {
      if (/\\|(?:image|image-set|cross-fade|element|src)\s*\(/i.test(value)
        || (/url\(/i.test(value) && [...value.matchAll(/url\(\s*['"]?\s*([^)'"]*)/gi)]
          .some(match => !match[1].trim().startsWith("#")))) el.removeAttribute(name);
    }
  });
}

function plainTextFragment(text) {
  const fragment = document.createDocumentFragment();
  if (text) fragment.append(document.createTextNode(text));
  return fragment;
}

// --- Checklists ---------------------------------------------------------
// "- [ ] Pack the passport" is a checklist item. marked draws its box as a
// form field, which MODEL_HTML_CONFIG rightly forbids, so the box vanished
// and the item read as a plain bullet. marked leaves a marker instead;
// the box itself is a button made here, never by the model's markup.
// task-checks.js (App.taskChecks) decides which boxes can be ticked and
// keeps the ticks of a saved answer.
const taskReadyParsers = new WeakSet();

function ensureTaskMarkers(marked) {
  if (typeof marked?.use !== "function" || taskReadyParsers.has(marked)) return;
  taskReadyParsers.add(marked);
  marked.use({ renderer: {
    checkbox(checked) {
      return `<span class="md-task" data-checked="${checked ? "true" : "false"}"></span>`;
    }
  } });
}

// Only "~~words~~" is struck through. marked also takes a single tilde,
// which models write for "about": everything between "~80 Mrd." and
// "~2,09 $" was struck through, and the bold around one of them fell apart
// into stars. The share page (markdown-it) knows only the double tilde too.
const strikeReadyParsers = new WeakSet();
const STRIKE = /^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?=[^~]|$)/;

function ensureDoubleTildeStrike(marked) {
  if (typeof marked?.use !== "function" || strikeReadyParsers.has(marked)) return;
  strikeReadyParsers.add(marked);
  marked.use({ tokenizer: {
    // Undefined, not false: false hands the text on to marked's own rule.
    del(src) {
      const match = STRIKE.exec(src);
      return match ? { type: "del", raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) } : undefined;
    }
  } });
}

// The item's own words, without the lists nested in it.
function taskLabel(item) {
  const copy = item.cloneNode(true);
  copy.querySelectorAll("ul, ol").forEach(list => list.remove());
  return copy.textContent.replace(/\s+/g, " ").trim().slice(0, 200) || "Checklist item";
}

// A marker becomes a box only where marked puts one: first in its list item
// (or in the item's first paragraph). Any other is dropped.
function enhanceTaskLists(root) {
  root.querySelectorAll?.("span.md-task").forEach(marker => {
    const host = marker.parentElement;
    const item = host?.tagName === "LI" ? host
      : host?.tagName === "P" && host.parentElement?.tagName === "LI" && host === host.parentElement.firstElementChild
        ? host.parentElement : null;
    if (!item || marker !== host.firstChild) {
      marker.remove();
      return;
    }
    const box = (root.ownerDocument || document).createElement("button");
    box.type = "button";
    box.className = "md-task-box";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", marker.dataset.checked === "true" ? "true" : "false");
    // Only the answer of a saved turn can be ticked (App.taskChecks.apply).
    box.disabled = true;
    marker.replaceWith(box);
    box.setAttribute("aria-label", taskLabel(item));
    item.classList.add("md-task-item");
    item.parentElement?.classList.add("md-task-list");
  });
}

function syncTaskBoxes(el) {
  if (el?.querySelector?.(".md-task-box")) window.App?.taskChecks?.apply?.(el);
}

// --- Pictures in the answer -------------------------------------------------
// The agent places a picture it showed (show_image, vm_share_file) with
// "![what it shows](picture:p2)" (Max: pictures always hung under
// the answer, often in poor style). Here that is an empty place;
// agent-workspace.js puts that picture of the turn into it, and a place that
// names none of them takes no room (agent-workspace.css). Nothing loads from
// the reference itself. A line of only pictures is a block of its own, as
// wide as the answer, not a paragraph of reading width.
const pictureReadyParsers = new WeakSet();
const PICTURE_REF = /^picture:([A-Za-z0-9_-]{1,64})$/;

function ensurePictureRefs(marked) {
  if (typeof marked?.use !== "function" || pictureReadyParsers.has(marked)) return;
  pictureReadyParsers.add(marked);
  marked.use({ renderer: {
    image(href) {
      const src = String(href || "").trim();
      // DOMPurify removes file: and drive-letter sources before the media check.
      if (LOCAL_IMAGE_ADDRESS.test(src) && protectedPicturePath(src)) return escapeHtml(protectedPictureHint());
      const match = PICTURE_REF.exec(src);
      return match ? `<span class="md-picture" data-picture="${match[1]}"></span>` : false;
    }
  } });
}

function liftPictureLines(root) {
  root.querySelectorAll?.("p").forEach(line => {
    const nodes = Array.from(line.childNodes).filter(node => node.nodeType !== Node.TEXT_NODE || node.data.trim());
    if (!nodes.length || !nodes.every(node => node.nodeType === Node.ELEMENT_NODE && node.matches(".md-picture"))) return;
    const block = (root.ownerDocument || document).createElement("div");
    block.className = "md-picture-line";
    block.append(...nodes);
    line.replaceWith(block);
  });
  // One after the other with nothing between them they are one group, also when
  // the model gave each a paragraph of its own.
  for (const block of root.querySelectorAll?.(".md-picture-line") || []) {
    let next = block.nextSibling;
    while (next?.nodeType === Node.TEXT_NODE && !next.data.trim()) next = next.nextSibling;
    if (!block.parentNode || !next?.matches?.(".md-picture-line")) continue;
    next.prepend(...block.childNodes);
    block.remove();
  }
}

// --- Diagrams and pictures ----------------------------------------------------
// A ```mermaid block is a diagram and an SVG a picture (diagram-render.js
// draws either as an image). An SVG is a ```svg block, an ```xml block or
// one without a language whose code is an <svg> element, or such an element
// standing in the text itself, which would otherwise be markup in the page.
// Here each becomes its place: the code as marked would write it, in a
// .md-diagram named after its source, so the same drawing in the next render
// is the same node and keeps its image. A block whose end has not arrived
// carries data-open instead and is never drawn: half a diagram is a syntax
// error. Without diagram-render.js the block stays code.
const diagramReadyParsers = new WeakSet();
const DIAGRAM_LANGUAGE = /^mermaid(?:\s|$)/i;
const SVG_LANGUAGE = /^svg(?:\s|$)/i;
const SVG_HOST_LANGUAGE = /^(?:xml)?(?:\s|$)/i;

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, mark => `&#${mark.charCodeAt(0)};`);
}

// Whether a fenced code token of marked ends with its closing fence.
function fenceClosed(raw) {
  const lines = String(raw || "").replace(/\n+$/, "").split("\n");
  const fence = lines[0].match(/^ {0,3}(`{3,}|~{3,})/);
  if (!fence || lines.length < 2) return false;
  const last = lines[lines.length - 1].trim();
  return last.length >= fence[1].length && last === fence[1][0].repeat(last.length);
}

// "mermaid", "svg" or "" for a token of marked.
function drawingKind(token) {
  if (token?.type === "svgElement") return token.markup ? "" : "svg";
  if (token?.type !== "code") return "";
  const language = String(token.lang || "").trim();
  if (DIAGRAM_LANGUAGE.test(language)) return "mermaid";
  if (SVG_LANGUAGE.test(language)) return "svg";
  // An indented block is code by its form; only a fence says what it holds.
  const fenced = /^ {0,3}(`{3,}|~{3,})/.test(String(token.raw || ""));
  return fenced && SVG_HOST_LANGUAGE.test(language) && window.ConsensusDiagram?.isSvg?.(token.text) ? "svg" : "";
}

function diagramToken(token) {
  return Boolean(drawingKind(token));
}

// Whether a drawing's source is complete: a fence that is closed, an
// element whose </svg> arrived.
function drawingClosed(token) {
  return token.type === "svgElement" ? token.closed : fenceClosed(token.raw);
}

// An <svg> element at the start of a line, up to its matching </svg>
// (inner <svg> elements nest). Words after </svg> on its line are the
// paragraph below the picture. No "<" outside quotes in a tag. As on the
// share page (public_markdown.py), an element a finished text never closes
// is no picture: its paragraph stays text, markup and all. Only while a
// stream writes it (renderMarkdownFragment's `growing`) does it run to the
// end of the text.
const SVG_ELEMENT_START = /^ {0,3}<svg[\s>]/;
const SVG_TAG = /<(\/?)svg\b(?:"[^"]*"|'[^']*'|[^'"<>])*?(\/?)>/gi;
let svgStillWritten = false;

function svgElement(src, lexer) {
  if (!SVG_ELEMENT_START.test(src)) return undefined;
  SVG_TAG.lastIndex = 0;
  let depth = 0;
  for (let tag = SVG_TAG.exec(src); tag; tag = SVG_TAG.exec(src)) {
    if (tag[1]) depth -= 1;
    else if (!tag[2]) depth += 1;
    if (depth <= 0) {
      const end = SVG_TAG.lastIndex;
      const line = src.indexOf("\n", end);
      const raw = line === -1 ? src : src.slice(0, line + 1);
      const after = src.slice(end, line === -1 ? src.length : line).trim();
      const token = { type: "svgElement", raw, text: src.slice(0, end).trim(), closed: true, after, tokens: [] };
      if (after) lexer.inline(after, token.tokens);
      return token;
    }
  }
  if (svgStillWritten) return { type: "svgElement", raw: src, text: src.trim(), closed: false };
  const paragraph = lexer.tokenizer.paragraph(src);
  return paragraph ? { type: "svgElement", raw: paragraph.raw, text: paragraph.text, markup: true } : undefined;
}

function parseMarkdown(md, growing) {
  svgStillWritten = growing;
  try {
    return window.marked.parse(md);
  } finally {
    svgStillWritten = false;
  }
}

function ensureDiagramBlocks(marked) {
  if (typeof marked?.use !== "function" || diagramReadyParsers.has(marked)) return;
  diagramReadyParsers.add(marked);
  const place = token => {
    const diagrams = window.ConsensusDiagram;
    if (!diagrams) return false;
    const kind = drawingKind(token);
    const name = drawingClosed(token) ? `data-diagram="${escapeHtml(diagrams.key(token.text))}"` : "data-open";
    return `<div class="md-diagram" ${name}><pre><code class="language-${kind}">${escapeHtml(token.text)}\n</code></pre></div>\n`;
  };
  // An extension's renderer gets the token (its raw text says whether the
  // fence is closed); marked 12's own code renderer gets only the code.
  marked.use({ extensions: [{
    name: "code",
    renderer(token) {
      return diagramToken(token) ? place(token) : codeBlock(token);
    }
  }, {
    name: "svgElement",
    level: "block",
    start(src) {
      const found = /(^|\n) {0,3}<svg[\s>]/.exec(src);
      return found ? found.index + found[1].length : undefined;
    },
    tokenizer(src) {
      return window.ConsensusDiagram ? svgElement(src, this.lexer) : undefined;
    },
    renderer(token) {
      if (token.markup) return `<p>${escapeHtml(token.text)}</p>\n`;
      return token.after ? `${place(token)}<p>${this.parser.parseInline(token.tokens)}</p>\n` : place(token);
    }
  }] });
}

// --- Footnotes ----------------------------------------------------------------
// Some models cite with footnotes ("… 18 %.[^1]" and "[^1]: Polymarket – …"
// at the end); marked knows none, so the reader saw "[^1]" and the
// definitions ran together in one paragraph. A reference becomes a raised
// number where it stands, a definition its own quiet line, whose links become
// source pills like any other (sources.js). The number is the model's label,
// not a count of references: a block parsed while the answer streams never
// sees the rest of the text, so a number must not depend on it. For the same
// reason a reference is not turned into its source's pill: its definition
// arrives last, and every paragraph above would wrap anew under the reader's
// eyes. Without this, "[^1]: url" was a link definition and vanished.
const footnoteReadyParsers = new WeakSet();
const FOOTNOTE_LABEL = "[^\\]\\s]{1,64}";
const FOOTNOTE_DEFINITION = new RegExp(`^ {0,3}\\[\\^(${FOOTNOTE_LABEL})\\]:[ \\t]*([^\\n]*)(?:\\n|$)((?:(?: {2,}|\\t)[^\\n]*\\S[^\\n]*(?:\\n|$))*)`);
const FOOTNOTE_DEFINITION_START = new RegExp(`(^|\\n) {0,3}\\[\\^${FOOTNOTE_LABEL}\\]:`);
const FOOTNOTE_REFERENCE = new RegExp(`^\\[\\^(${FOOTNOTE_LABEL})\\]`);

function ensureFootnotes(marked) {
  if (typeof marked?.use !== "function" || footnoteReadyParsers.has(marked)) return;
  footnoteReadyParsers.add(marked);
  marked.use({ extensions: [{
    name: "footnoteDefinition",
    level: "block",
    start(src) {
      const found = FOOTNOTE_DEFINITION_START.exec(src);
      return found ? found.index + found[1].length : undefined;
    },
    tokenizer(src) {
      const match = FOOTNOTE_DEFINITION.exec(src);
      if (!match) return undefined;
      const text = [match[2], ...match[3].split("\n").map(line => line.trim())].filter(Boolean).join("\n");
      const token = { type: "footnoteDefinition", raw: match[0], label: match[1], tokens: [] };
      this.lexer.inline(text, token.tokens);
      return token;
    },
    renderer(token) {
      return `<p class="md-footnote"><sup class="md-footnote-label">${escapeHtml(token.label)}</sup> `
        + `${this.parser.parseInline(token.tokens)}</p>\n`;
    }
  }, {
    name: "footnoteRef",
    level: "inline",
    start(src) {
      const index = src.indexOf("[^");
      return index === -1 ? undefined : index;
    },
    tokenizer(src) {
      const match = FOOTNOTE_REFERENCE.exec(src);
      return match ? { type: "footnoteRef", raw: match[0], label: match[1] } : undefined;
    },
    renderer(token) {
      return `<sup class="md-footnote-ref">${escapeHtml(token.label)}</sup>`;
    }
  }] });
}

// --- Syntax tones -------------------------------------------------------------
// A finished code block that names its language gets its tones from
// code-highlight.js. Here it gets its name (data-code, from language and
// code): the same block in the next render is the same node and is read
// once, not on every chunk and every re-render of the answer. A block still
// being written has none and stays plain text that grows.
const CODE_LANGUAGE = /^[a-z0-9+#._-]{1,24}$/;

function codeBlock(token) {
  const tones = window.ConsensusCode;
  const language = String(token.lang || "").trim().split(/\s+/)[0].toLowerCase();
  if (!tones || token.type !== "code" || !CODE_LANGUAGE.test(language) || !fenceClosed(token.raw)) return false;
  return `<pre data-code="${escapeHtml(tones.key(language, `${token.text}\n`))}"><code class="language-${language}">`
    + `${escapeHtml(token.text)}\n</code></pre>\n`;
}

// A block still being written stands as a quiet field (diagram.css), a
// picture's in its size once that is known; only a running stream marks it,
// so a block the finished answer never closed shows its code.
function markOpenDiagrams(nodes) {
  for (const node of nodes) {
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const open = node.matches(".md-diagram[data-open]") ? [node] : node.querySelectorAll(".md-diagram[data-open]");
    for (const place of open) {
      place.classList.add("is-pending");
      window.ConsensusDiagram?.warm?.(place.textContent, place);
    }
  }
}

// --- Copying a code block -------------------------------------------------
// Each code block carries a copy button in its corner. An icon
// without text, so the answer's text (claims, selections, the copied answer)
// stays as it was; one listener on the document copies, because a morph
// keeps or swaps nodes without their listeners.
const toolIcon = body => `<svg viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
const COPY_MARK = '<rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.75"></rect><path d="M10.75 5.25V4A1.75 1.75 0 0 0 9 2.25H4A1.75 1.75 0 0 0 2.25 4v5A1.75 1.75 0 0 0 4 10.75h1.25"></path>';
const COPY_ICON = toolIcon(COPY_MARK);
const COPIED_ICON = toolIcon(`<path d="M3.25 8.5l3 3 6.5-7"></path>`);
const COPY_LABEL = "Copy code";

function copyLabel(text) {
  return window.App?.t ? window.App.t(text) : text;
}

// `pages`: the render of an answer whose text is fixed (pageLine).
function addCopyButtons(root, { pages = false } = {}) {
  root.querySelectorAll?.("pre").forEach(pre => {
    if (!pre.querySelector(":scope > code")) return;
    pageLine(pre, pages);
    if (pre.querySelector(":scope > .code-copy")) return;
    const button = (pre.ownerDocument || document).createElement("button");
    button.type = "button";
    button.className = "code-copy";
    // The answer around it is never translated (data-i18n-skip); its label is.
    button.setAttribute("aria-label", copyLabel(COPY_LABEL));
    button.title = copyLabel(COPY_LABEL);
    button.innerHTML = COPY_ICON;
    pre.classList.add("has-copy");
    // Before the code: beside a long block it stays in view (base.css).
    pre.prepend(button);
  });
}

// --- An HTML block as a page ----------------------------------------------
// Under a finished ```html block stands a quiet line with "View as page": it
// opens the code as a page that runs, on the stage of the file viewer
// (attachments.js showWrittenPage), in the sandbox of a page the agent
// shared (app/core/html_page.py). The code of a model never runs in this
// page. The line is there as soon as the block is closed (data-code,
// codeBlock), so nothing below it moves later; its button comes with the
// render of the fixed answer, not while the answer is still being written.
// The button's word is drawn from an attribute (base.css), so the answer's
// text (claims, selections, the copied answer) stays as it was.
const PAGE_LABEL = "View as page";

// A glyph of a line is parsed once and copied for each line: rendering an
// answer parses the answer and nothing else.
function lineGlyph(markup) {
  const template = document.createElement("template");
  template.innerHTML = markup;
  return template.content.firstElementChild;
}
const PAGE_GLYPH = lineGlyph(toolIcon(`<path d="M5.5 3.4v9.2l7-4.6z"></path>`));

function pageLine(pre, withButton) {
  if (!pre.matches("pre[data-code]") || !pre.querySelector(":scope > code.language-html")) return;
  const doc = pre.ownerDocument || document;
  let line = pre.nextElementSibling;
  if (!line?.classList.contains("md-code-tools")) {
    line = doc.createElement("div");
    line.className = "md-block-tools md-code-tools";
    pre.after(line);
  }
  if (!withButton || line.firstElementChild) return;
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "md-block-tool code-page";
  button.setAttribute("aria-label", copyLabel(PAGE_LABEL));
  button.dataset.word = copyLabel(PAGE_LABEL);
  button.append(doc.importNode(PAGE_GLYPH, true));
  line.append(button);
}

function openPage(button) {
  const code = button.closest(".md-code-tools")?.previousElementSibling?.querySelector?.(":scope > code");
  if (!code) return;
  const source = code.textContent;
  // Read by a parser that runs nothing and loads nothing.
  const read = new DOMParser().parseFromString(source, "text/html");
  window.App?.attachments?.openStored?.({ name: "page.html", title: read.title.trim() || copyLabel("Page"),
    mime: "text/html", htmlSource: source, outside: outsideLoads(read) });
}

// How many files a page asks for at another address: scripts, stylesheets,
// pictures, frames. None of them loads where the page runs, and the viewer
// says so. A count for the reader; the policy of the page's answer is what
// keeps them out.
const LOADING = ["script[src]", "link[rel~=stylesheet][href]", "img[src]", "iframe[src]", "video[src]", "audio[src]",
  "source[src]", "embed[src]", "object[data]"];
function outsideLoads(read) {
  const here = /^(?:data:|blob:|about:|javascript:|#|$)/i;
  return new Set(Array.from(read.querySelectorAll(LOADING.join(",")),
    node => (node.getAttribute("src") || node.getAttribute("href") || node.getAttribute("data") || "").trim())
    .filter(address => !here.test(address))).size;
}

// The same button beside a message that was sent (index.html, thread-history.js):
// a phone has Copy in the message's own menu (agent-chat.js).
const ASK_COPY_LABEL = "Copy message";
function askCopyButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "thread-ask-copy";
  button.setAttribute("aria-label", copyLabel(ASK_COPY_LABEL));
  button.title = copyLabel(ASK_COPY_LABEL);
  button.innerHTML = COPY_ICON;
  return button;
}

async function copyBeside(button) {
  const asks = button.classList.contains("thread-ask-copy");
  const words = asks ? button.parentElement?.querySelector("[data-question]")?.dataset.question
    : button.parentElement?.querySelector(":scope > code")?.textContent.replace(/\n$/, "");
  if (!words) return;
  const label = asks ? ASK_COPY_LABEL : COPY_LABEL;
  try {
    await navigator.clipboard.writeText(words);
  } catch (error) {
    window.App?.showPopup?.("Copy to clipboard failed.");
    return;
  }
  const done = copyLabel("Copied");
  button.classList.add("is-copied");
  button.innerHTML = COPIED_ICON;
  button.setAttribute("aria-label", done);
  button.title = done;
  clearTimeout(button._copiedTimer);
  button._copiedTimer = setTimeout(() => {
    button.classList.remove("is-copied");
    button.innerHTML = COPY_ICON;
    button.setAttribute("aria-label", copyLabel(label));
    button.title = copyLabel(label);
  }, 1600);
}

document.addEventListener("click", event => {
  const button = event.target?.closest?.(".code-copy, .thread-ask-copy, .code-page, .table-copy");
  if (!button) return;
  if (button.matches(".code-copy, .thread-ask-copy")) copyBeside(button);
  else if (button.classList.contains("code-page")) openPage(button);
  else copyTable(button);
});

// A model's headings stand under the chat's h1 and the turn's h2 "Answer":
// a screen reader hears its "# Title" as level 3. The look stays with the
// tag.
function nestModelHeadings(root) {
  root.querySelectorAll?.("h1, h2, h3, h4, h5, h6").forEach(heading => {
    heading.setAttribute("aria-level", String(Math.min(6, Number(heading.tagName[1]) + 2)));
  });
}

// The first paragraph compiles marked's block and inline patterns. Only
// warm the lexer in spare time, without creating or inserting DOM. The
// load frame can already be full. Try once more, never force a timeout.
let markdownStarted = false;
if (window.requestIdleCallback) window.addEventListener("load", () => {
  let retried = false;
  window.requestIdleCallback(function warm(deadline) {
    if (markdownStarted || document.hidden || !document.getElementById("agentAnswerBody")) return;
    if (deadline.timeRemaining() >= 7) window.marked?.lexer?.("a **b**.");
    else if (!retried) {
      retried = true;
      window.requestIdleCallback(warm);
    }
  });
}, { once: true });

// Lookahead and rendering must agree about block boundaries, even when
// the very first packet of an answer already contains an SVG diagram.
function ensureMarkdownExtensions() {
  markdownStarted = true;
  const marked = window.marked;
  ensureTaskMarkers(marked);
  ensureDoubleTildeStrike(marked);
  ensurePictureRefs(marked);
  ensureDiagramBlocks(marked);
  ensureFootnotes(marked);
}

// Markdown -> sanitized nodes of this document, parsed once: DOMPurify hands
// over its own DOM instead of a string that would be parsed again for the
// media check and once more for the page.
function renderMarkdownFragment(md, { growing = false } = {}) {
  const prepared = window.ConsensusMath
    ? window.ConsensusMath.prepareMarkdown(md)
    : (md || "");
  const missing = [
    typeof window.marked?.parse !== "function" ? "marked" : "",
    typeof window.DOMPurify?.sanitize !== "function" ? "DOMPurify" : ""
  ].filter(Boolean);
  if (missing.length) {
    // A CDN or local-network failure must not turn a usable model answer into
    // an unhandled Promise rejection. Plain text is safe and keeps the run
    // readable until the dependency is available again.
    reportMarkdownFallback(missing.join(", "));
    return plainTextFragment(prepared);
  }
  try {
    ensureMarkdownExtensions();
    let fragment = window.DOMPurify.sanitize(parseMarkdown(prepared, growing),
      { ...MODEL_HTML_CONFIG, RETURN_DOM_FRAGMENT: true });
    if (typeof fragment === "string") {
      // A sanitizer that only returns markup: an inert template parses it.
      const template = document.createElement("template");
      template.innerHTML = fragment;
      fragment = template.content;
    }
    neutralizeRemoteMedia(fragment);
    const adopted = fragment.ownerDocument === document ? fragment : document.adoptNode(fragment);
    liftPictureLines(adopted);
    enhanceTaskLists(adopted);
    window.App?.quoteRefs?.place(adopted, growing);
    window.AnswerShapes?.steps(adopted, { growing });
    nestModelHeadings(adopted);
    window.AnswerShapes?.directions(adopted);
    return adopted;
  } catch (error) {
    reportMarkdownFallback("render error");
    return plainTextFragment(prepared);
  }
}

function isNumericTableValue(value) {
  const normalized = String(value || "")
    .replace(/\u00a0/g, " ")
    .trim();
  if (!normalized) return false;
  // "−0,50 %": models also write the typographic minus (U+2212).
  return /^\(?[+\-−]?\s*(?:[$€£¥]\s*)?(?:\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:[.,]\d+)?(?:\s*%)?\)?$/.test(normalized);
}

// A dash where a row has no value ("–", also the hyphen and the long dash).
function isBlankTableValue(value) {
  return /^[-–—−]$/.test(String(value || "").trim());
}

function markNumericTableColumns(table) {
  const rows = Array.from(table.tBodies || [])
    .flatMap(body => Array.from(body.rows || []));
  if (!rows.length) return;

  const columnCount = Math.max(...rows.map(row => row.cells.length), 0);
  for (let column = 0; column < columnCount; column += 1) {
    const cells = rows
      .map(row => row.cells[column])
      .filter(Boolean);
    // A dash is a gap in the column, not a value of another kind: it does
    // not count against the numbers, and it stands where they stand, in the
    // quiet tone. Left-aligned it sat at the far side of its column, beside
    // the number of the column before.
    const blanks = cells.filter(cell => isBlankTableValue(cell.textContent));
    const numericCount = cells.filter(cell => isNumericTableValue(cell.textContent)).length;
    // Allow one label row such as "Total" in an otherwise numeric column.
    if (numericCount < Math.max(2, cells.length - blanks.length - 1)) continue;

    Array.from(table.rows || []).forEach(row => {
      const cell = row.cells[column];
      if (!cell) return;
      if (cell.closest("thead") || isNumericTableValue(cell.textContent)) {
        cell.classList.add("is-numeric");
      } else if (!blanks.includes(cell)) {
        // The one word among the numbers ("unlimited", "Total") stands
        // where they stand, for the same reason as the dash. It stays a
        // word: it may break, and it is not set in figures.
        cell.classList.add("is-among-numbers");
      }
    });
    blanks.forEach(cell => cell.classList.add("is-numeric", "is-blank"));
  }
}

// The side a table wider than the answer goes on to: there it runs out
// softly instead of ending in half a word (as a panning diagram does,
// diagram-render.js watchPan).
function watchTablePan(wrapper) {
  const mark = () => {
    const hidden = wrapper.scrollWidth - wrapper.clientWidth;
    wrapper.classList.toggle("is-cut-start", hidden > 1 && wrapper.scrollLeft > 1);
    wrapper.classList.toggle("is-cut-end", hidden > 1 && wrapper.scrollLeft < hidden - 1);
  };
  wrapper.addEventListener("scroll", mark, { passive: true });
  // Also the first look: the table is wrapped before it stands in the page,
  // and it grows once its font is there.
  if (typeof ResizeObserver !== "function") return;
  const observer = new ResizeObserver(mark);
  observer.observe(wrapper);
  if (wrapper.firstElementChild) observer.observe(wrapper.firstElementChild);
}

// --- Copying a table --------------------------------------------------------
// Under each table of an answer stands a quiet line that copies it, as CSV
// or as Markdown. The cells are read when the answer is rendered: before a
// shape is drawn from them (figures and two sides are no table any more,
// answer-shapes.js) and before pills, marks and formulas stand in them. So
// the copy is the table the model wrote, whatever it became on the page.
// The line holds no text (its words are drawn from attributes, base.css):
// the answer's text (claims, selections, the copied answer) stays as it was.
const TABLE_COPIES = [["csv", "CSV", "Copy table as CSV"], ["markdown", "Markdown", "Copy table as Markdown"]];
const TABLE_GLYPH = lineGlyph(toolIcon(`<g class="md-tool-copy">${COPY_MARK}</g><path class="md-tool-copied" d="M3.25 8.5l3 3 6.5-7"></path>`));

// A cell's words: as plain text, a line break where the cell has one, or as
// the inline Markdown they were written in.
function cellWords(node, markdown) {
  let words = "";
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.nodeValue.replace(/\s+/g, " ");
      words += markdown ? text.replace(/\|/g, "\\|") : text;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = child.tagName;
      if (tag === "BR") { words += markdown ? "<br>" : "\n"; continue; }
      if (tag === "CODE" && !child.childElementCount && child.textContent) {
        const code = child.textContent;
        // HTML parsing never yields NUL. Guard literal spaces from the
        // per-line trim in tableCells until the surrounding prose is clean.
        if (!markdown) { words += "\0" + code + "\0"; continue; }
        // A literal run needs a longer delimiter, separated at either edge.
        let length = 1;
        for (const run of code.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
        const delimiter = "`".repeat(length);
        const pad = /^`|`$/.test(code) || (code.startsWith(" ") && code.endsWith(" ") && code.trim()) ? " " : "";
        words += delimiter + pad + code.replace(/\|/g, "\\|") + pad + delimiter;
        continue;
      }
      const inner = cellWords(child, markdown);
      const href = tag === "A" ? child.getAttribute("href") : "";
      if (!markdown || !inner.trim()) words += inner;
      else if (tag === "STRONG" || tag === "B") words += `**${inner}**`;
      else if (tag === "EM" || tag === "I") words += `*${inner}*`;
      else if (tag === "DEL" || tag === "S") words += `~~${inner}~~`;
      else if (tag === "CODE") words += `\`${inner}\``;
      else words += href ? `[${inner}](${href})` : inner;
    }
  }
  return words;
}

// The table as written: its rows of cells, the first one the heading, as
// text and as Markdown, and how each column is aligned. A cell across
// several columns or rows leaves the others empty, so every value stays in
// its column.
function tableCells(table) {
  const rows = Array.from(table.rows || []);
  const read = markdown => {
    const grid = rows.map(() => []);
    rows.forEach((row, at) => {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        while (grid[at][column] !== undefined) column += 1;
        const words = cellWords(cell, markdown).split("\n").map(line => line.trim()).join("\n").trim().replace(/\0/g, "");
        const across = Math.max(1, cell.colSpan || 1);
        // A span, including rowspan="0", cannot cross a row group.
        const down = cell.rowSpan || rows.length;
        for (let row = 0; row < down; row += 1) {
          if (rows[at + row]?.parentNode !== rows[at].parentNode) break;
          for (let step = 0; step < across; step += 1) grid[at + row][column + step] = row || step ? "" : words;
        }
        column += across;
      }
    });
    return grid.map(cells => Array.from(cells, value => value ?? ""));
  };
  const aligns = rows.length ? Array.from(rows[0].cells).flatMap(cell =>
    Array(cell.colSpan || 1).fill((cell.getAttribute("align") || "").toLowerCase())) : [];
  return { text: read(false), markdown: read(true), aligns };
}

// A value with a comma, a quote or a line break stands in quotes, its own
// quotes doubled ("1,5 %", 'the "small" one').
function tableCsv(rows) {
  const quote = String.fromCharCode(34);
  const field = value => (value.includes(quote) || /[,\r\n]/.test(value)
    ? quote + value.split(quote).join(quote + quote) + quote : value);
  return rows.map(row => row.map(field).join(",")).join("\n");
}

function tableMarkdown(rows, aligns) {
  const width = Math.max(...rows.map(row => row.length));
  const columns = Array.from({ length: width }, (_, column) => column);
  const line = cells => "| " + columns.map(column => cells[column] || "").join(" | ") + " |";
  const rule = { left: ":---", center: ":---:", right: "---:" };
  return [line(rows[0]), line(columns.map(column => rule[aligns[column]] || "---")), ...rows.slice(1).map(line)].join("\n");
}

// The same cells as a table, for a target that takes one (a spreadsheet, a
// mail): pasted there, the CSV would land in a single column.
function tableHtml(rows) {
  const cell = (value, tag) => "<" + tag + ">" + escapeHtml(value).replace(/\n/g, "<br>") + "</" + tag + ">";
  const row = (cells, tag) => "<tr>" + cells.map(value => cell(value, tag)).join("") + "</tr>";
  return "<table><thead>" + row(rows[0], "th") + "</thead><tbody>"
    + rows.slice(1).map(cells => row(cells, "td")).join("") + "</tbody></table>";
}

// The line stands after `place`: the table's scroll region, or the shape
// drawn from the table.
function addTableTools(place, cells) {
  if (!place?.parentNode || !cells?.text.length || place.parentElement?.closest("td, th")) return;
  const doc = place.ownerDocument || document;
  const line = doc.createElement("div");
  line.className = "md-block-tools md-table-tools";
  line.append(doc.importNode(TABLE_GLYPH, true));
  for (const [format, word, label] of TABLE_COPIES) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "md-block-tool table-copy";
    button.dataset.format = format;
    button.dataset.word = word;
    // The answer around it is never translated (data-i18n-skip); its label is.
    button.setAttribute("aria-label", copyLabel(label));
    button.title = copyLabel(label);
    line.append(button);
  }
  line.tableCells = cells;
  place.after(line);
}

async function copyTable(button) {
  const line = button.closest(".md-table-tools");
  const cells = line?.tableCells;
  if (!cells) return;
  const markdown = button.dataset.format === "markdown";
  const text = markdown ? tableMarkdown(cells.markdown, cells.aligns) : tableCsv(cells.text);
  try {
    const rich = !markdown && window.App?.answerCopy?.write;
    if (rich) await rich({ text, html: tableHtml(cells.text) });
    else await navigator.clipboard.writeText(text);
  } catch (error) {
    window.App?.showPopup?.("Copy to clipboard failed.");
    return;
  }
  const label = copyLabel(TABLE_COPIES.find(([format]) => format === button.dataset.format)?.[2] || "");
  line.querySelectorAll(".is-copied").forEach(other => other.classList.remove("is-copied"));
  line.classList.add("is-copied");
  button.classList.add("is-copied");
  button.setAttribute("aria-label", copyLabel("Copied"));
  button.title = copyLabel("Copied");
  clearTimeout(line._copiedTimer);
  line._copiedTimer = setTimeout(() => {
    line.classList.remove("is-copied");
    button.classList.remove("is-copied");
    button.setAttribute("aria-label", label);
    button.title = label;
  }, 1600);
}

// Shapes the answer draws (figures, two sides, a timeline, bars, steps) come
// from answer-shapes.js, the same rules the public pages draw with.
function enhanceMarkdownTables(root) {
  const tables = Array.from(root?.querySelectorAll?.("table") || []);
  tables.forEach((table, index) => {
    if (table.closest(".markdown-table-wrap")) return;
    const shapes = window.AnswerShapes;
    // The app renders the same shapes without the browser's export row.
    const cells = window.App?.native ? null : tableCells(table);
    const parent = table.parentNode;
    const before = table.previousSibling;
    if (shapes?.replaceTable(table)) {
      addTableTools(before ? before.nextSibling : parent.firstChild, cells);
      return;
    }

    table.classList.add("markdown-table");
    markNumericTableColumns(table);
    shapes?.decorateTable(table);
    window.AnswerShapes?.markShortCells(table);

    const headings = Array.from(table.querySelectorAll("thead th"))
      .map(cell => cell.textContent.trim())
      .filter(Boolean)
      .slice(0, 3);
    const wrapper = document.createElement("div");
    wrapper.className = "markdown-table-wrap";
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute(
      "aria-label",
      // The answer is never translated (data-i18n-skip), its label is.
      headings.length
        ? window.App.t("Table: {headings}", { headings: headings.join(", ") })
        : window.App.t("Table {number}", { number: index + 1 })
    );
    wrapper.tabIndex = 0;

    table.parentNode.insertBefore(wrapper, table);
    wrapper.appendChild(table);
    watchTablePan(wrapper);
    addTableTools(wrapper, cells);
  });
}

// Utils: Markdown → HTML (sanitised) + deine Addons
function injectMarkdown(el, md, evidenceSources = window.currentEvidenceSources, { host = el } = {}) {
  // A model's words stay in the language it wrote them in (i18n.js).
  el.setAttribute("data-i18n-skip", "");
  el.replaceChildren(renderMarkdownFragment(md));

  enhanceMarkdownTables(el);
  window.AnswerShapes?.facingSections(el);

  addCopyButtons(el, { pages: true });

  const linked = Array.isArray(evidenceSources) && evidenceSources.length && window.linkifySourceTags;
  if (linked) window.linkifySourceTags(el, evidenceSources);

  if (window.ConsensusMath) window.ConsensusMath.render(el, host);
  window.ConsensusDiagram?.render(el);
  window.ConsensusCode?.render(el);
  noteMarkdownWrite(el, linked ? null : md);
  syncTaskBoxes(el);
}

// Every write of rendered Markdown into `el` counts up `el._markdownWrites`:
// renderers that decorate the text (claim marks) tell from it whether their
// decoration is still there. A morphed render keeps the first node, so the
// node itself no longer says that the text was written again.
function noteMarkdownWrite(el, plainMd) {
  el._markdownWrites = (el._markdownWrites || 0) + 1;
  // What a plain render of `md` left in `el`: the review renderer can mark
  // it as it is instead of rendering the same text again (isPlainMarkdown).
  el._plainMarkdown = typeof plainMd === "string"
    ? { md: plainMd, writes: el._markdownWrites, first: el.firstChild, last: el.lastChild, count: el.childNodes.length }
    : null;
}

// True while `el` still holds exactly what injectMarkdown(el, md, []) wrote:
// no other write since and nothing marked or turned into pills.
function isPlainMarkdown(el, md) {
  const plain = el?._plainMarkdown;
  return Boolean(plain) && plain.md === md && plain.writes === el._markdownWrites
    && el.firstChild === plain.first && el.lastChild === plain.last
    && el.childNodes.length === plain.count && !el.querySelector(".cx-claim, .claim-badge, .src-ref, .agent-correction");
}

// --- Morphing a shown answer into its next render -----------------------
// Replacing the nodes of an answer the reader is in dropped their selection,
// the link under their finger and the hover of a source pill. A morph keeps
// every node whose kind did not change: text that only grows is appended to
// (a selection inside it stays), elements keep their identity and take the
// new render's attributes. Nodes of another kind are taken from the new
// render as they are, so the result equals it node for node.
// tableCells: what the line under a table copies (addTableTools).
const CARRIED_PROPERTIES = ["sourceData", "sourceGroup", "tableCells"];
// Claim marks carry their own listeners and state: they never become another
// element, the new render's node takes their place.
const MARK_NODES = ".cx-claim, .cx-spot, .claim-badge, .agent-correction";
// A picture's place keeps the picture agent-workspace.js put into it, a
// diagram's the drawing of diagram-render.js and a code block the tones of
// code-highlight.js: the same place in the next render is the same node,
// with what it holds. A diagram or code block still being written has no
// name yet and is morphed like any element.
const KEPT_NODES = ".md-picture, .md-diagram[data-diagram], pre[data-code]";

function sameNodeKind(live, next) {
  if (live.nodeType !== next.nodeType) return false;
  if (live.nodeType !== Node.ELEMENT_NODE) return true;
  return live.tagName === next.tagName && live.namespaceURI === next.namespaceURI
    && !live.matches(MARK_NODES) && !next.matches(MARK_NODES)
    && live.matches(KEPT_NODES) === next.matches(KEPT_NODES)
    && live.getAttribute("data-picture") === next.getAttribute("data-picture")
    && live.getAttribute("data-diagram") === next.getAttribute("data-diagram")
    && live.getAttribute("data-code") === next.getAttribute("data-code");
}

function morphNode(live, next) {
  if (live.nodeType !== Node.ELEMENT_NODE) {
    const before = live.nodeValue || "";
    const after = next.nodeValue || "";
    if (before === after) return;
    if (live.nodeType === Node.TEXT_NODE && after.startsWith(before)) live.appendData(after.slice(before.length));
    else live.nodeValue = after;
    return;
  }
  if (live.matches(KEPT_NODES)) return;
  for (const attribute of Array.from(live.attributes)) {
    // The light belongs to the letters on screen. Removing it here makes
    // the browser restyle every lit list item twice for each new word.
    if (attribute.name === "data-lit" && window.App?.streamReveal?.lit?.(live)) continue;
    if (!next.hasAttribute(attribute.name)) live.removeAttribute(attribute.name);
  }
  for (const attribute of Array.from(next.attributes)) {
    if (live.getAttribute(attribute.name) !== attribute.value) live.setAttribute(attribute.name, attribute.value);
  }
  for (const key of CARRIED_PROPERTIES) {
    if (key in next || key in live) live[key] = next[key];
  }
  morphNodes(live, Array.from(live.childNodes), Array.from(next.childNodes));
}

// Turns the run of `current` nodes in `parent` into `wanted` and returns the
// nodes that stand there afterwards.
function morphNodes(parent, current, wanted) {
  const end = current.length ? current[current.length - 1].nextSibling : null;
  const result = [];
  let index = 0;
  for (const next of wanted) {
    const live = current[index];
    if (live && sameNodeKind(live, next)) {
      morphNode(live, next);
      result.push(live);
      index += 1;
    } else {
      parent.insertBefore(next, live || end);
      result.push(next);
    }
  }
  for (; index < current.length; index += 1) current[index].remove();
  return result;
}

// Renders `md` in full like injectMarkdown(el, md, []), but into the nodes
// `el` already shows. `decorate` gives the render its final inline form
// before it is compared (source pills), as for streamed blocks.
function morphMarkdown(el, md, { decorate } = {}) {
  el.setAttribute("data-i18n-skip", "");
  const next = document.createElement("div");
  injectMarkdown(next, md, [], { host: el });
  decorate?.(next);
  morphNodes(el, Array.from(el.childNodes), Array.from(next.childNodes));
  delete el._markdownStream;
  noteMarkdownWrite(el, decorate ? null : md);
  // The morph gave each box the state written in the text; a ticked box
  // gets its tick back before the frame is drawn.
  syncTaskBoxes(el);
}

// --- A selection that outlives a re-render ------------------------------
// The reader's selection inside `root`, kept across `change` as positions in
// its prose. Claim badges and source pills are drawn on top of the text and
// may come and go with the change, so their text does not count.
const SELECTION_SKIP = ".quote-mark, .claim-badge, .src-ref, .src-ref-sep";

function proseNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (!node.parentElement?.closest(SELECTION_SKIP)) nodes.push(node);
  }
  return nodes;
}

function proseOffset(root, container, offset) {
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(container, offset);
  let total = 0;
  for (const node of proseNodes(root)) {
    if (!range.intersectsNode(node)) continue;
    total += node === range.endContainer ? range.endOffset : node.length;
  }
  return total;
}

function prosePoint(offset, nodes) {
  let total = 0;
  for (const node of nodes) {
    if (offset <= total + node.length) return [node, Math.max(0, offset - total)];
    total += node.length;
  }
  const last = nodes[nodes.length - 1];
  return last ? [last, last.length] : null;
}

function keepTextSelection(root, change) {
  // Nothing in it, nothing selected in it: asking the selection forced a
  // style pass inside the click on Send for the new, empty answer.
  if (!root?.firstChild) return change();
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  const inside = node => Boolean(node) && root.contains(node);
  if (!root || !selection || !selection.rangeCount || selection.isCollapsed
      || !inside(selection.anchorNode) || !inside(selection.focusNode)) return change();
  const anchor = proseOffset(root, selection.anchorNode, selection.anchorOffset);
  const focus = proseOffset(root, selection.focusNode, selection.focusOffset);
  const result = change();
  try {
    const kept = inside(selection.anchorNode) && inside(selection.focusNode)
      && proseOffset(root, selection.anchorNode, selection.anchorOffset) === anchor
      && proseOffset(root, selection.focusNode, selection.focusOffset) === focus;
    if (!kept) {
      const nodes = proseNodes(root);
      const from = prosePoint(anchor, nodes);
      const to = prosePoint(focus, nodes);
      if (from && to) selection.setBaseAndExtent(from[0], from[1], to[0], to[1]);
    }
  } catch (_) { /* A selection the browser refuses stays as it is. */ }
  return result;
}

window.injectMarkdown = injectMarkdown;
// The same sanitized nodes for a Markdown file in the preview (file-viewer.js).
window.renderMarkdownFragment = renderMarkdownFragment;
window.isPlainMarkdown = isPlainMarkdown;
window.morphMarkdown = morphMarkdown;
window.keepTextSelection = keepTextSelection;

// --- Incremental Markdown for a growing answer -------------------------
// Re-parsing the whole answer on every streamed chunk makes the total work
// quadratic in its length. A streamed answer only ever grows at its end, so
// the text is cut into top-level blocks at blank lines outside code fences
// and display math. Finished blocks are parsed exactly once; only the last,
// still growing block is rendered again, and morphed into the nodes shown
// for it: a link in the paragraph that is being written stays clickable and
// a selection in it stays. A block boundary is committed only once the line
// after the blank line is complete, so a list or paragraph that continues
// across a blank line is never split early. Loose lists and indented
// continuations stay in one block. The caller renders the complete text once
// (morphMarkdown) when it is fixed, so constructs that span blocks
// (reference links, footnotes) are exact in the final answer.
const LIST_OR_INDENT = /^(?:\s|[-*+]\s|\d{1,9}[.)]\s|>)/;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// A fence inside a list item or a quote stands behind its indent or marker.
const NESTED_FENCE_LINE = /^(?:[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t])*(`{3,}|~{3,})(.*)$/;
// Containers whose tags may stand paragraphs apart: cut at the blank line
// between, their text stood outside until the full render put it back.
const HTML_BOX = "details|div|section|article|center|blockquote|table|ul|ol|dl";
const HTML_BOX_START = new RegExp(`^ {0,3}<(?:${HTML_BOX})(?=[\\s>])`, "i");
const HTML_BOX_TAG = new RegExp(`<(/?)(?:${HTML_BOX})(?=[\\s>])[^>]*>`, "gi");

// The open fence after `line`, "" for none. A longer fence shows a shorter
// one as text, and only a bare line of the same sign closes it.
function fenceAfter(line, fence, pattern = FENCE_LINE) {
  const match = line.match(pattern);
  if (!match) return fence;
  const [, marks, rest] = match;
  if (fence) return marks[0] === fence[0] && marks.length >= fence.length && !rest.trim() ? "" : fence;
  return marks[0] === "`" && rest.includes("`") ? "" : marks;
}

function boxDepth(line, depth) {
  if (!depth && !HTML_BOX_START.test(line)) return 0;
  for (const [, closing] of line.matchAll(HTML_BOX_TAG)) depth += closing ? -1 : 1;
  return Math.max(0, depth);
}

function nextStreamBlockEnd(text, from) {
  let fence = "";
  let math = false;
  let boxes = 0;
  let position = from;
  let sawContent = false;
  let pictures = false;
  // A line may also begin with a price class: "$$ = 20–40 €".
  const opensMath = line => line.startsWith("$$") && (window.ConsensusMath?.openingAt
    ? Boolean(window.ConsensusMath.openingAt(line, 0)?.open)
    : !(line.length > 2 && line.endsWith("$$")));
  while (position < text.length) {
    const newline = text.indexOf("\n", position);
    if (newline === -1) return -1;
    const line = text.slice(position, newline);
    const wasFenced = fence;
    fence = fenceAfter(line, fence);
    if (wasFenced || fence) {
      // Code: neither a formula nor a boundary.
    } else if (math) {
      if (line.trim().endsWith("$$")) math = false;
    } else if (opensMath(line.trim())) {
      math = true;
    } else if (!line.trim() && sawContent && !boxes) {
      // A letter at the left edge already rules out a continued list,
      // quote or gallery. Commit the preceding block (often a large table)
      // now, instead of parsing it again with every word of the next line.
      let next = newline + 1;
      while (next < text.length && text[next] === "\n") next += 1;
      const nextEnd = text.indexOf("\n", next);
      if (nextEnd === -1) return /^\p{L}/u.test(text.slice(next)) ? next : -1;
      const follows = text.slice(next, nextEnd);
      if (!LIST_OR_INDENT.test(follows) && !(pictures && PICTURE_LINE.test(follows))) return next;
    } else {
      boxes = boxDepth(line, boxes);
    }
    if (line.trim()) {
      sawContent = true;
      // The next line of pictures belongs to this one (liftPictureLines).
      pictures = PICTURE_LINE.test(line);
    }
    position = newline + 1;
  }
  return -1;
}

// `decorate` gives a block its final inline form before it is shown (for
// example source pills): changing it afterwards re-wrapped lines under the eye.
// `host`: the element on the page these nodes go to.
function renderStreamFragment(md, decorate, host, { growing = false } = {}) {
  const holder = document.createElement("div");
  holder.append(renderMarkdownFragment(md, { growing }));
  enhanceMarkdownTables(holder);
  // A pair of sections is fixed as one block (sectionsAhead).
  window.AnswerShapes?.facingSections(holder);
  addCopyButtons(holder);
  if (window.ConsensusMath) window.ConsensusMath.render(holder, host);
  window.ConsensusDiagram?.render(holder);
  window.ConsensusCode?.render(holder);
  decorate?.(holder);
  return Array.from(holder.childNodes);
}

// Where the text after the last code block starts; -1 while one is open.
// What is held back below looks only at that part: code keeps every sign.
function proseStart(text) {
  let fence = "";
  let start = 0;
  let position = 0;
  while (position < text.length) {
    const newline = text.indexOf("\n", position);
    const next = newline === -1 ? text.length : newline + 1;
    const before = fence;
    fence = fenceAfter(text.slice(position, newline === -1 ? text.length : newline), fence, NESTED_FENCE_LINE);
    if (before && !fence) start = next;
    position = next;
  }
  return fence ? -1 : start;
}

const NEW_TEXT_BLOCK = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)|#{1,6}(?=[ \t]))/;
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
// "[S1]" and "[^2]" are complete as they stand, no link is awaited.
const CITATION_LABEL = /^(?:\^.*|S?\d+(?:\s*,\s*S?\d+)*)$/;
const OPEN_TAG = /^<(?:\/?|\/?[a-z][a-z0-9-]*|\/?[a-z][a-z0-9-]*(?:\s+[\w:-]+=(?:"[^"]*"|'[^']*'))*\s+(?:[\w:-]+(?:=(?:"[^"]*|'[^']*|"[^"]*"|'[^']*')?)?)?|https?:[^\s<>]*)$/i;
const FULL_TAG = /^<(?:\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?|https?:[^\s<>]*)>/i;
const MAX_LABEL = 160;
const MAX_ADDRESS = 2048;
const MAX_CODE_SPAN = 200;

// Where the link or citation that opens at `at` ends: a position, -1 while
// it is still arriving, or 0 when "[" is only a bracket.
function linkEnd(text, at) {
  let depth = 0;
  let label = at;
  for (; label < text.length; label += 1) {
    const char = text[label];
    if (char === "\\") label += 1;
    else if (char === "[") depth += 1;
    else if (char === "]" && --depth === 0) break;
    if (label - at > MAX_LABEL) return 0;
  }
  if (label >= text.length) return -1;
  if (label + 1 === text.length) return CITATION_LABEL.test(text.slice(at + 1, label)) ? 0 : -1;
  if (text[label + 1] !== "(") return 0;
  depth = 0;
  for (let i = label + 1; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\n" || i - label > MAX_ADDRESS) return 0;
    if (char === "\\") i += 1;
    else if (char === "(") depth += 1;
    else if (char === ")" && --depth === 0) return i + 1;
    else if (/\s/.test(char) && /^\s+[^\s"'(]/.test(text.slice(i, i + 40))) return 0;
  }
  return -1;
}

// Marks the stream has opened but not closed yet would stand there raw until
// their other half arrives: "**bold", "*word", "`git log", "[Title](https://",
// "$\frac{a". Emphasis and code are shown as if they were closed; a link, a
// tag and a formula, which are nothing before they are whole, wait. Only the
// last text block can hold such a mark. The final render shows the real text.
function finishOpenMarks(text) {
  // A drawing written without a fence is shown as code while it grows.
  if (/(?:^|\n) {0,3}<svg[\s>](?![\s\S]*<\/svg>)/i.test(text)) return text;
  let start = text.length;
  while (start > 0) {
    const lineStart = start < 2 ? 0 : text.lastIndexOf("\n", start - 2) + 1;
    if (start < text.length && !text.slice(lineStart, start).trim()) break;
    start = lineStart;
  }
  let open = [];
  let cut = text.length;
  let code = "";
  const math = window.ConsensusMath;
  for (let i = start; i < text.length;) {
    if (i === start || text[i - 1] === "\n") {
      const block = text.slice(i, i + 200).split("\n", 1)[0].match(NEW_TEXT_BLOCK);
      if (block) {
        open = [];
        i += block[0].length;
        continue;
      }
    }
    const char = text[i];
    if (char === "\\" || char === "$") {
      const formula = math?.openingAt?.(text, i);
      if (formula?.end) { i = formula.end; continue; }
      if (formula) {
        math.warm();
        cut = i;
        break;
      }
      if (char === "\\" && i + 1 === text.length) { cut = i; break; }
      i += char === "\\" ? 2 : 1;
      continue;
    }
    if (char === "`") {
      const run = text.slice(i).match(/^`+/)[0];
      let end = i + run.length;
      for (;;) {
        end = text.indexOf(run, end);
        if (end === -1 || text[end + run.length] !== "`") break;
        while (text[end] === "`") end += 1;
      }
      if (end !== -1) { i = end + run.length; continue; }
      const rest = text.slice(i + run.length);
      if (rest.length <= MAX_CODE_SPAN && !rest.includes("\n")) {
        // A run of another length at the end is half of the closing one.
        const words = rest.replace(/[\s`]+$/, "");
        cut = words ? i + run.length + words.length : i;
        code = words ? run : "";
        break;
      }
      i += run.length;
      continue;
    }
    if (char === "[" || (char === "!" && text[i + 1] === "[")) {
      const end = linkEnd(text, char === "!" ? i + 1 : i);
      if (end === -1) { cut = i; break; }
      i = end || i + 1;
      continue;
    }
    if (char === "<") {
      const tag = text.slice(i, i + MAX_ADDRESS);
      const full = tag.match(FULL_TAG);
      if (!full && OPEN_TAG.test(tag)) { cut = i; break; }
      i += full ? full[0].length : 1;
      continue;
    }
    if (char === "*" || char === "_" || char === "~") {
      let end = i;
      while (text[end] === char) end += 1;
      if (markRun(text, char, i, end, open) === i) { cut = i; break; }
      i = end;
      continue;
    }
    i += 1;
  }
  let shown = text.slice(0, cut);
  while (open.length && !shown.slice(open[open.length - 1].end).trim()) shown = shown.slice(0, open.pop().at);
  if (!open.length && !code) return shown;
  const words = shown.replace(/\s+$/, "");
  return words + code + open.reverse().map(mark => mark.char.repeat(mark.size)).join("") + shown.slice(words.length);
}

// One run of "*", "_" or "~" from `at` to `end`: closes marks in `open`, opens
// one, or is only text (CommonMark's flanking rules, as marked reads them).
// Returns where to read on; `at` for half a closing pair, which is not shown.
function markRun(text, char, at, end, open) {
  const before = at > 0 ? text[at - 1] : " ";
  const after = end < text.length ? text[end] : " ";
  const last = end === text.length;
  const blankBefore = /\s/.test(before), blankAfter = /\s/.test(after);
  const signBefore = PUNCTUATION.test(before), signAfter = PUNCTUATION.test(after);
  let opens = !blankAfter && (!signAfter || blankBefore || signBefore);
  let closes = !blankBefore && (!signBefore || blankAfter || signAfter);
  let size = end - at;
  if (char === "~") {
    if (size !== 2 && !(last && size === 1)) return end;
    opens = size === 2 && !blankAfter;
    closes = !blankBefore;
  } else if (char === "_") {
    const word = WORD_CHAR.test(before) && WORD_CHAR.test(after);
    opens = opens && !word;
    closes = closes && !word;
  } else if (WORD_CHAR.test(before) && (size === 1 || /\d/.test(after))) {
    // "3*4" and "x**2" are products and powers.
    opens = false;
  }
  const partner = () => {
    for (let index = open.length - 1; index >= 0; index -= 1) if (open[index].char === char) return index;
    return -1;
  };
  if (closes) {
    for (let index = partner(); size && index !== -1; index = partner()) {
      const mark = open[index];
      if (size < 2 && (char === "~" || mark.size === 2)) {
        // Half of the closing pair: the other half is the next chunk.
        if (last) open.length = index + 1;
        return last ? at : end;
      }
      const pair = char === "~" || (mark.size >= 2 && size >= 2) ? 2 : 1;
      open.length = index + 1;
      mark.size -= pair;
      size -= pair;
      if (mark.size <= 0) open.pop();
    }
    if (!size) return end;
  } else if (opens && !blankBefore && partner() !== -1) {
    // "**„Quote“**and": closes nothing for marked either, both stay text.
    open.splice(partner(), 1);
    return end;
  }
  if ((opens || (last && !WORD_CHAR.test(before))) && size <= 3) open.push({ char, size, at: end - size, end });
  return end;
}

// A table that is still streaming stands as quiet rows in its place until it
// is complete, then appears at once. Each new row changed the automatic
// column widths, so the header the reader was on slid sideways, by up to 4 cm
// for the first data row.
const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-*:?\s*)*\|?\s*$/;

// Where the table that is still arriving starts in `text`, -1 without one. A
// blank line or a new block has ended one before it: in a list, what follows
// a table is part of the same block.
function pendingTableStart(text) {
  if (!text.includes("|")) return -1;
  let start = -1;
  let position = 0;
  let mathEnd = 0;
  while (position < text.length) {
    const newline = text.indexOf("\n", position);
    const line = text.slice(position, newline === -1 ? text.length : newline);
    if (position >= mathEnd && window.ConsensusMath?.openingAt) {
      const at = line.search(/\$\$|\\(?:\[|\(|begin\{)/);
      if (at !== -1 && !TABLE_ROW.test(line)) {
        const formula = window.ConsensusMath.openingAt(text, position + at);
        if (formula) mathEnd = formula.end || text.length;
      }
    }
    if (position >= mathEnd && TABLE_ROW.test(line)) {
      if (start === -1) start = position;
    } else if (newline !== -1 && (!line.trim() || NEW_TEXT_BLOCK.test(line))) {
      start = -1;
    }
    if (newline === -1) break;
    position = newline + 1;
  }
  return start;
}

function pendingTable(rows) {
  const box = document.createElement("div");
  box.className = "stream-table-pending";
  box.setAttribute("aria-hidden", "true");
  for (let row = 0; row < Math.max(1, rows); row += 1) {
    const bar = document.createElement("span");
    bar.className = "skeleton";
    box.append(bar);
  }
  return box;
}

// A checklist item whose box is still arriving showed "[" for a moment, or a
// bullet that then turned into a box. "- [ ]" already stands as its box;
// "- [" and "- [x" wait for the next chunk, because they may still become a
// link ("- [Title](url)").
const OPEN_TASK = /(^|\n)([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX]?)(\]?)[ \t]*$/;

function holdOpenTask(text) {
  const match = text.match(OPEN_TASK);
  if (!match) return text;
  const start = match.index + match[1].length;
  // An item needs a word after its box to be one; a zero-width space is it.
  return match[4] ? `${text.slice(0, start)}${match[2]}[${match[3] || " "}] ​` : text.slice(0, start);
}

// A picture the agent places ("![…](picture:p2)") showed its raw marks until
// its line was complete: an image still arriving waits for the next chunk.
const OPEN_IMAGE = /!\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/;
// Its first sign alone, where one may begin: at a line's start or after another.
const OPEN_IMAGE_SIGN = /(^|\n|\))([ \t]*)!$/;
// Lines of only pictures at the end wait until something else follows: with
// nothing but blank lines between them they are one group
// (agent-workspace.js markGalleries), which drawn picture by picture jumped
// from one large picture to two, then to three.
const PICTURES_ONLY = String.raw`[ \t]*(?:!\[[^\]\n]*\]\(picture:[^)\s]*\)[ \t]*)+`;
const OPEN_PICTURE_LINES = new RegExp(String.raw`(^|\n)(?:${PICTURES_ONLY}\n(?:[ \t]*\n)*)*${PICTURES_ONLY}(?:\n[ \t]*)*$`);
const PICTURE_LINE = new RegExp(`^${PICTURES_ONLY}$`);

function holdOpenImage(text) {
  const match = text.match(OPEN_IMAGE);
  if (match) text = text.slice(0, match.index);
  else text = text.replace(OPEN_IMAGE_SIGN, "$1$2");
  const lines = text.match(OPEN_PICTURE_LINES);
  return lines ? text.slice(0, lines.index + lines[1].length) : text;
}

// A last line that is only the start of a list item or a rule ("1", "1.",
// "-", "*", "1. **") stood for a chunk as something else: a paragraph, or
// after a paragraph "-" even turned it into a heading. It waits for the
// words after it. At any indent: "- a\n    -" made the item a heading too.
const OPEN_ITEM_START = /(^|\n)[ \t]*(?:\d{1,9}[.)]?|[-*+=_]+)(?:[ \t]+\**)?[ \t]*$/;

function holdOpenItemStart(text) {
  const match = text.match(OPEN_ITEM_START);
  return match ? text.slice(0, match.index + match[1].length) : text;
}

function renderStreamTail(text, decorate, host) {
  let from = proseStart(text);
  if (from === -1) {
    // "```js" is a code block only once its line has ended, until then a word;
    // and "``" as the last line of one is the start of its closing fence.
    const above = text.slice(0, text.lastIndexOf("\n") + 1);
    const wait = proseStart(above);
    if (wait !== -1) {
      text = above;
      from = wait;
    } else if (/^[ \t]*(?:`+|~+)$/.test(text.slice(above.length))) {
      text = above;
    }
  }
  // A code block is being written: its tones load before it is finished.
  if (from !== 0) window.ConsensusCode?.warm?.();
  let shown = text;
  let table = -1;
  if (from !== -1) {
    const prose = holdOpenItemStart(holdOpenImage(text.slice(from)));
    table = pendingTableStart(prose);
    shown = text.slice(0, from) + (table === -1
      ? holdOpenItemStart(finishOpenMarks(holdOpenTask(prose)))
      : finishOpenMarks(prose.slice(0, table)));
    if (table !== -1) text = prose.slice(table);
  }
  const nodes = table === -1 || shown.trim() ? renderStreamFragment(shown, decorate, host, { growing: true }) : [];
  markOpenDiagrams(nodes);
  if (table === -1) return nodes;
  const rows = text.split("\n").filter(line => TABLE_ROW.test(line) && !TABLE_RULE.test(line)).length;
  nodes.push(pendingTable(rows));
  return nodes;
}

// A finished diagram is drawn a moment after its block arrived, and its
// size is only known then: text that streamed on below it meanwhile jumped
// when the drawing came. The end of the first finished diagram or picture
// from `from` on whose image is not there yet, so the stream shows the text
// only up to it and what follows comes below the drawing; the length of
// `text` when nothing is waited for. marked's own lexer finds the block:
// its `text` is the source the place is drawn from.
function streamHold(text, from) {
  const diagrams = window.ConsensusDiagram;
  if (!diagrams?.settled || typeof window.marked?.lexer !== "function" || !/mermaid|<svg/i.test(text.slice(from))) return text.length;
  try {
    for (const { token, end } of lexedBlocks(text.slice(from), from)) {
      if (diagramToken(token) && drawingClosed(token) && !diagrams.settled(token.text)) return Math.min(end, text.length);
    }
  } catch (_) { /* A text marked cannot read holds nothing back. */ }
  return text.length;
}

// marked's tokens with where they stand in `text` (from `base` on). Their
// raw is not that text: marked reads "\r\n" and "\r" as "\n" and a tab that
// indents a line as four blanks (Lexer.lex, blockTokens), so lengths summed
// from raw ran ahead after Go or Makefile code, and a held heading showed
// half.
function lexedBlocks(text, base = 0) {
  ensureMarkdownExtensions();
  const at = markedPositions(text);
  const blocks = [];
  let position = 0;
  for (const token of window.marked.lexer(text)) {
    const end = position + token.raw.length;
    blocks.push({ token, start: base + at(position), end: base + at(end) });
    position = end;
  }
  return blocks;
}

// Position in `text` of each position in the text marked reads.
function markedPositions(text) {
  if (!/[\r\t]/.test(text)) return position => position;
  const origin = [];
  // "start": the blanks a line begins with, "tabs": the tabs after them.
  let indent = "start";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\r" || char === "\n") {
      origin.push(i);
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      indent = "start";
    } else if (char === "\t" && indent !== "none") {
      origin.push(i, i, i, i);
      indent = "tabs";
    } else {
      origin.push(i);
      if (char !== " " || indent === "tabs") indent = "none";
    }
  }
  return position => (position < origin.length ? origin[position] : text.length);
}

// Two sections side by side (answer-shapes.js facingSections) arrive one
// after the other: the first would stand full width until the second came
// and then narrow under the reader's eye. So a heading that may open such a
// pair waits, with its list and the next section, as quiet rows (like a
// table) until what follows decides: then the pair appears at once as two
// sides, or the sections as they are. The rule itself is facingSections',
// asked on the finished tokens, so the stream and the full render agree.
// Returns { hold, pair }: where the undecided text starts (-1 for none), and
// the text range of a pair that is decided and may be fixed in one block.
// `back` is where to read from for the section before (a third section next
// to the pair makes a series); `decided` remembers verdicts by position.
function sectionsAhead(text, from, back = from, decided = new Map(), { pairs = true } = {}) {
  const none = { hold: -1, pair: null };
  const shapes = window.AnswerShapes;
  if (!shapes?.facingSections || typeof window.marked?.lexer !== "function"
      || !/(^|\n) {0,3}#{1,6}(\s|$)/.test(text.slice(from))) return none;
  let blocks;
  try { blocks = lexedBlocks(text.slice(back), back).filter(block => block.token.type !== "space"); } catch (_) { return none; }
  // A token is complete once another one follows it; the last may still grow,
  // so its kind is read from how it begins: "## " is a heading of level 2,
  // "- word" a bullet list, a lone "#" or "-" may still become anything. A
  // rule whose line has ended ("---\n") stays a rule, whatever follows.
  const complete = index => index < blocks.length - 1;
  const kind = index => {
    const block = blocks[index];
    if (!block) return "open";
    if (complete(index)) {
      const { token } = block;
      if (token.type === "heading") return `h${token.depth}`;
      if (token.type === "list") return token.ordered ? "other" : "list";
      return token.type === "hr" ? "hr" : "other";
    }
    const raw = block.token.raw;
    const heading = raw.match(/^ {0,3}(#{1,6})[ \t]/);
    if (heading) return `h${heading[1].length}`;
    if (/^ {0,3}[-*+_][-*+_ \t]*$/.test(raw) || /^ {0,3}#{1,6}$/.test(raw)) return "open";
    if (block.token.type === "hr") return "hr";
    return /^ {0,3}[-*+][ \t]+\S/.test(raw) ? "list" : "other";
  };
  const verdict = index => {
    const depth = blocks[index].token.depth;
    const level = at => (/^h\d$/.test(kind(at)) ? Number(kind(at)[1]) : 0);
    if (!complete(index)) return "hold";
    if (kind(index + 1) === "open") return "hold";
    if (kind(index + 1) !== "list") return "no";
    if (!complete(index + 1) || kind(index + 2) === "open") return "hold";
    if (level(index + 2) !== depth) return "no";
    if (!complete(index + 2) || kind(index + 3) === "open") return "hold";
    if (kind(index + 3) !== "list") return "no";
    if (!complete(index + 3) || kind(index + 4) === "open") return "hold";
    if (kind(index + 4) !== "hr" && !(level(index + 4) && level(index + 4) <= depth)) return "no";
    // A third section next to it: what follows that one decides as well.
    if (level(index + 4) === depth && (kind(index + 5) === "open"
        || (kind(index + 5) === "list" && !complete(index + 5)))) return "hold";
    const first = Math.max(0, index - 2), last = Math.min(index + 5, blocks.length - 2);
    const holder = document.createElement("div");
    holder.append(renderMarkdownFragment(text.slice(blocks[first].start, blocks[last].end)));
    shapes.facingSections(holder);
    const title = renderMarkdownFragment(blocks[index].token.raw).textContent.trim();
    return holder.querySelector(".md-facing .md-facing-head")?.textContent.trim() === title ? "pair" : "no";
  };
  for (let index = 0; index < blocks.length; index += 1) {
    const { token, start } = blocks[index];
    if (start < from || token.type !== "heading") continue;
    let result = decided.get(start);
    if (!result) {
      result = verdict(index);
      if (result !== "hold") decided.set(start, result);
    }
    if (result === "hold") return { hold: start, pair: null };
    if (result === "pair" && pairs) return { hold: -1, pair: { start, end: blocks[index + 4].start } };
  }
  return none;
}

// Quiet rows for the held sections: one per line that has arrived.
function pendingSections(text) {
  const box = pendingTable(Math.min(16, text.split("\n").filter(line => line.trim()).length));
  box.classList.add("stream-sections-pending");
  return box;
}

// In prose a space separates the new words from any markup already on
// screen. The text node itself must match the end of the source: a link,
// held mark or checkbox (whose accessible name grows with it) needs a parse.
function extendWords(block, previous, extra) {
  const paragraph = block.tagName === "P";
  if (!paragraph && (!["OL", "UL"].includes(block.tagName) || block.classList.contains("md-task-list"))) return false;
  const host = paragraph ? block : block.lastElementChild;
  const leaf = host?.lastChild;
  if (leaf?.nodeType !== Node.TEXT_NODE || !/\p{L}[.,!?…:;]?$/u.test(leaf.data)
      || !previous.endsWith(leaf.data) || !/^(?: [\p{L}\p{N}][\p{L}\p{N}\p{M}]*[.,!?…:;]?)+$/u.test(extra)) return false;
  leaf.appendData(extra);
  return true;
}

// Markdown keeps even a hundred items in one open block. In a tight,
// single-line list only its last item can still have an unfinished mark.
// Reparse it with the arriving lines, through the same parser and sanitizer.
// A loose list, task, nested block, reference or HTML can
// change earlier items and must be reconsidered as a whole.
function growList(el, state, list, previous, extra) {
  if (!["UL", "OL"].includes(list.tagName) || list.hasAttribute("dir") || list.classList.contains("md-task-list")) return 0;
  const count = list.childElementCount;
  if (count < 2) return 0;
  // An introduction and the list below it can share an uncommitted block.
  const blank = previous.lastIndexOf("\n\n");
  const start = blank >= state.committed ? blank + 2 : state.committed;
  const source = previous.slice(start);
  const visible = text => holdOpenItemStart(text).replace(/\n$/, "");
  const current = visible(source);
  const simple = line => (list.tagName === "OL" ? /^\d{1,9}\. /.test(line) : line[0] === source[0] && /^[-*+] /.test(line))
    && /^\*{0,2}\p{L}[\p{L}\p{N}\p{M} *.,!?…:;’'()–—-]*$/u.test(line.slice(line.indexOf(" ") + 1));
  // A list can continue across a blank line. Count before the append, or
  // the new items could conceal that the source starts partway through it.
  const lines = current.split("\n");
  if (lines.length !== count || !lines.every(simple)) return 0;
  const suffix = source.slice(current.lastIndexOf("\n") + 1) + extra;
  if (suffix.includes("\n\n")) return 0;
  const items = visible(suffix).split("\n");
  if (!items.every(simple)) return 0;
  const [next, newline, more] = renderStreamTail(suffix, state.decorate, el);
  // A bold title can change the shape and punctuation of every numbered
  // step. Keep the list's own start number, but never mix different shapes.
  if (more || newline?.nodeValue !== "\n" || next?.tagName !== list.tagName || next.className !== list.className
      || next.hasAttribute("dir") || next.childElementCount !== items.length) return 0;
  // marked separates the items and their closing tag with bare newlines.
  const last = list.lastElementChild;
  if (last.tagName !== "LI" || last.nextSibling?.nodeValue !== "\n" || next.firstChild?.nodeValue !== "\n") return 0;
  morphNodes(list, [last, last.nextSibling], Array.from(next.childNodes).slice(1));
  return suffix.length;
}

// In a freestanding open fence the code is literal text. marked supplies
// a final newline, removing up to two trailing newlines from the source.
// Insert before that newline so a selection in earlier lines stays put.
// Indentation, a possible closing fence or an SVG need the full renderer.
function extendCode(pre, tail, extra) {
  if (pre.tagName !== "PRE" || pre.hasAttribute("data-code")) return false;
  const opening = /^(?:```|~~~)[a-z0-9+#._-]*\n/i.exec(tail);
  if (!opening) return false;
  const code = pre.querySelector(":scope > code");
  const leaf = code?.firstChild;
  if (code?.tagName !== "CODE" || leaf?.nodeType !== Node.TEXT_NODE || leaf.nextSibling) return false;
  const before = tail.slice(opening[0].length);
  const after = before + extra;
  if (/[\r\t\0`~]|<svg/i.test(after)) return false;
  const visible = text => text.replace(/\n{1,2}$/, "");
  const old = visible(before);
  if (leaf.data !== old + "\n") return false;
  const added = visible(after).slice(old.length);
  if (added) leaf.insertData(old.length, added);
  return true;
}

function extendStream(el, state, md) {
  const previous = state.md;
  const block = el.lastElementChild;
  if (!previous || md.length <= previous.length || !block || !state.tail.includes(block) || !md.startsWith(previous)
      || state.tailText !== previous.slice(state.committed) + "\u0000") return null;
  const extra = md.slice(previous.length);
  let parsed = 0;
  if (!extendWords(block, previous, extra) && !extendCode(block, previous.slice(state.committed), extra)) {
    parsed = growList(el, state, block, previous, extra);
    if (!parsed) return null;
  }
  state.tailText = md.slice(state.committed) + "\u0000";
  state.md = md;
  noteMarkdownWrite(el, null);
  return parsed;
}

// Renders `md` into `el`, reusing the blocks of the previous call when `md`
// only grew. Returns the number of characters that were parsed.
function renderMarkdownStream(el, md, { decorate, plainWords = !decorate } = {}) {
  if (!el.hasAttribute("data-i18n-skip")) el.setAttribute("data-i18n-skip", "");
  md = String(md || "");
  let state = el._markdownStream;
  // Anyone else writing into the element (a full render, a review re-render)
  // invalidates the reuse; so does text that did not only grow.
  if (!state || !md.startsWith(state.committedText) || el.childNodes.length !== state.nodeCount) {
    el.replaceChildren();
    state = el._markdownStream = { committedText: "", committed: 0, tail: [], tailText: "", nodeCount: 0,
      starts: [], decided: new Map() };
  }
  if (plainWords && state.decorate === decorate) {
    const parsed = extendStream(el, state, md);
    if (parsed !== null) return parsed;
  }
  state.decorate = decorate;
  let parsed = 0;
  // These boundaries are absolute offsets in this chunk. A backlog can
  // contain hundreds of paragraphs before a heading or diagram. Look ahead
  // once, then resume only when we have consumed a pair of facing sections.
  const limit = streamHold(md, state.committed);
  let shown, held, pair;
  for (;;) {
    if (pair === undefined || (pair && state.committed >= pair.end)) {
      const back = state.starts.length > 1 ? state.starts[state.starts.length - 2] : 0;
      const ahead = sectionsAhead(md, state.committed, back, state.decided);
      held = ahead.hold === -1 ? "" : md.slice(ahead.hold);
      shown = md.slice(0, Math.min(limit, ahead.hold === -1 ? md.length : ahead.hold));
      pair = ahead.pair;
    }
    let end;
    if (pair && state.committed === pair.start) {
      end = pair.end;
    } else {
      end = nextStreamBlockEnd(shown, state.committed);
      // A pair that does not start on a block boundary still gets its own block.
      if (pair && state.committed < pair.start && (end === -1 || end > pair.start)) end = pair.start;
    }
    if (end === -1 || end > shown.length) break;
    // Previously unseen blocks can share one parse and sanitization.
    // Keep individual boundaries for the next lookahead. A visible tail
    // and a facing pair each keep their own morph and decoration.
    state.starts.push(state.committed);
    while (!state.tail.length && (!pair || end < pair.start)) {
      const next = nextStreamBlockEnd(shown, end);
      if (next === -1 || (pair && next > pair.start)) break;
      state.starts.push(end);
      end = next;
    }
    const block = shown.slice(state.committed, end);
    // The block the reader saw growing becomes final in its own nodes. The
    // shown tail may already hold what follows the block (a heading under a
    // table that was still pending): those nodes stay for the next tail and
    // are morphed there, not removed and drawn again.
    const final = renderStreamFragment(block, decorate, el);
    const kept = state.tail.slice(final.length);
    morphNodes(el, state.tail.slice(0, final.length), final);
    state.tail = kept;
    // The following paragraph can have exactly the same text as this one.
    state.tailText = null;
    parsed += block.length;
    state.committed = end;
    state.committedText = shown.slice(0, end);
  }
  const tailText = shown.slice(state.committed);
  const tailKey = `${tailText}\u0000${held}`;
  if (tailKey !== state.tailText) {
    const nodes = tailText.trim() ? renderStreamTail(tailText, decorate, el) : [];
    if (held.trim()) nodes.push(pendingSections(held));
    state.tail = morphNodes(el, state.tail, nodes);
    state.tailText = tailKey;
    parsed += tailText.length;
  }
  if (parsed) {
    el._markdownWrites = (el._markdownWrites || 0) + 1;
    el._plainMarkdown = null;
    syncTaskBoxes(el);
  }
  state.nodeCount = el.childNodes.length;
  // Streaming animation can be enabled in the middle of this answer.
  // The reveal continues after the words that already stand.
  state.md = md;
  return parsed;
}

// Drop the incremental state so the next render starts from scratch.
function resetMarkdownStream(el) {
  if (!el) return;
  delete el._markdownStream;
}

window.renderMarkdownStream = renderMarkdownStream;
window.resetMarkdownStream = resetMarkdownStream;

// === Streaming (SSE) Helpers ===
function coerceStreamText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(coerceStreamText).join("");
  if (value && typeof value === "object") {
    for (const key of ["text", "output_text", "content", "delta"]) {
      const text = coerceStreamText(value[key]);
      if (text) return text;
    }
  }
  return "";
}

// Rendert eintreffende Text-Deltas gedrosselt als Markdown in ein Element.
function createStreamRenderer(outputEl, isActiveFn) {
  const RENDER_INTERVAL_MS = 120;
  let text = "";
  let renderTimer = null;
  let lastRenderAt = 0;
  let started = false;
  const decided = new Map();

  function render() {
    renderTimer = null;
    if (isActiveFn && !isActiveFn()) return;
    lastRenderAt = Date.now();
    const ahead = sectionsAhead(text, 0, 0, decided, { pairs: false });
    outputEl.replaceChildren(renderMarkdownFragment(ahead.hold === -1 ? text : text.slice(0, ahead.hold), { growing: true }));
    enhanceMarkdownTables(outputEl);
    window.AnswerShapes?.facingSections(outputEl);
    if (ahead.hold !== -1) outputEl.append(pendingSections(text.slice(ahead.hold)));
    addCopyButtons(outputEl);
    if (window.ConsensusMath) window.ConsensusMath.render(outputEl);
    markOpenDiagrams([outputEl]);
    window.ConsensusDiagram?.render(outputEl);
    window.ConsensusCode?.render(outputEl);
    syncTaskBoxes(outputEl);
  }

  return {
    append(chunk) {
      chunk = coerceStreamText(chunk);
      if (!chunk) return;
      if (isActiveFn && !isActiveFn()) return;
      if (!started) {
        started = true;
        outputEl.classList.add("is-streaming");
      }
      text += chunk;
      const elapsed = Date.now() - lastRenderAt;
      if (elapsed >= RENDER_INTERVAL_MS) {
        if (renderTimer) clearTimeout(renderTimer);
        render();
      } else if (!renderTimer) {
        renderTimer = setTimeout(render, RENDER_INTERVAL_MS - elapsed);
      }
    },
    // Reasoning-Modelle: solange noch kein Antworttext eintrifft, den
    // "Typing"-Indikator auf "Reasoning" umstellen, damit sichtbar ist,
    // dass das Modell arbeitet (statt scheinbar zu haengen).
    markReasoning() {
      if (started) return;
      if (isActiveFn && !isActiveFn()) return;
      const label = outputEl.querySelector(".thinking.typing-indicator");
      if (!label || label.dataset.text === "Reasoning") return;
      label.dataset.text = "Reasoning";
      label.setAttribute("aria-label", "Reasoning");
      if (label.firstChild && label.firstChild.nodeType === Node.TEXT_NODE) {
        label.firstChild.nodeValue = "Reasoning";
      }
    },
    stop() {
      if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
      }
      outputEl.classList.remove("is-streaming");
    }
  };
}
window.createStreamRenderer = createStreamRenderer;

async function readSSEStream(response, onEvent, onProgress) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let skipLF = false;

  // SSE permits LF, CRLF and CR, including CRLF split across byte chunks.
  function normalizeLines(text) {
    let normalized = "";
    for (const char of text) {
      if (skipLF && char === "\n") { skipLF = false; continue; }
      skipLF = char === "\r";
      normalized += skipLF ? "\n" : char;
    }
    return normalized;
  }

  // Comment frames (": keepalive", the server's 2 KiB padding) carry no
  // data and are dropped here. `id:` (the Agent's per-run sequence number)
  // is passed on as the third argument.
  function dispatch(rawEvent) {
    let eventName = "message";
    let eventId;
    const dataLines = [];
    rawEvent.split("\n").forEach(line => {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("id:")) {
        eventId = line.slice(3).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^\s/, ""));
      }
    });
    if (!dataLines.length) return;
    let parsed;
    try {
      parsed = JSON.parse(dataLines.join("\n"));
    } catch (_) {
      return;
    }
    return onEvent(eventName, parsed, eventId);
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onProgress?.();
      buffer += normalizeLines(decoder.decode(value, { stream: true }));
      let separatorIndex;
      while ((separatorIndex = buffer.indexOf("\n\n")) !== -1) {
        const rawEvent = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        // The application final/error frame is authoritative. Waiting for EOF
        // can turn an already completed response into a later network failure.
        if (dispatch(rawEvent) === true) return;
      }
    }
    buffer += normalizeLines(decoder.decode());
    if (buffer.trim()) dispatch(buffer);
  } finally {
    // Do not let a stalled/rejected transport cleanup replace the result.
    try { Promise.resolve(reader.cancel?.()).catch(() => {}); } catch (_) {}
    try { reader.releaseLock?.(); } catch (_) {}
  }
}
window.App = window.App || {};
window.App.askCopyButton = askCopyButton;
window.App.readEventStream = readSSEStream;

// Führt einen POST-Request aus, der wahlweise als SSE-Stream (stream:true)
// oder als normales JSON beantwortet wird (z. B. Fehler/Limits vor Streamstart).
// deltaRenderers: { eventName: streamRenderer } für die Live-Anzeige.
// requestOptions: { headers, onResponse(response) (die Antwort-Header sind da),
// onProgress() (je gelesenem Byte-Block) }.
// Rückgabe: { ok, status, data, streamed } – data hat dieselbe Struktur wie
// die bisherige JSON-Antwort (final-Event des Streams bzw. JSON-Body).
async function streamSSERequest(url, payload, signal, deltaRenderers, requestOptions = {}) {
  const renderers = deltaRenderers || {};
  let failureKind = "request_failed";
  try {
    // A chat of the user's own plan streams from their computer (connect.js).
    const own = window.App?.connect?.stream?.(url, { ...payload, stream: true }) || null;
    const init = { method: "POST", headers: { "Content-Type": "application/json", ...requestOptions.headers }, signal };
    const answered = await (own ? own.send(init) : fetch(url, { ...init, body: JSON.stringify({ ...payload, stream: true }) }));
    const response = own ? own.response(answered) : answered;
    requestOptions.onResponse?.(response);

    failureKind = "stream_read_failed";
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("text/event-stream") || !response.body) {
      const rawBody = await response.text();
      let data;
      try {
        data = rawBody ? JSON.parse(rawBody) : {};
      } catch (_) {
        // A proxy's or portal's HTML page is no sentence for the reader:
        // only its status and that it was unreadable travel on.
        data = { error_code: "http_error", unreadable: true };
      }
      if (!data || typeof data !== "object") data = {};
      if (data.unreadable || (!response.ok && !data.error && !data.detail)) {
        const failure = response.ok ? { message: "", unreadable: true } : window.App?.httpError?.(response, data);
        data.error = window.App?.userError?.(failure) || "consens.io can’t be reached right now. Try again in a moment.";
      }
      return { ok: response.ok && !data.unreadable, status: response.status, data, streamed: false };
    }

    let finalData = null;
    await readSSEStream(response, (eventName, raw, eventId) => {
      const data = own ? own.frame(eventName, raw) : raw;
      if (own && !data) return;
      if (eventName === "final" || eventName === "error") {
        finalData = data;
        return true;
      }
      failureKind = "stream_handler_failed";
      try {
        if (eventName === "reasoning") {
          Object.values(renderers).forEach(renderer => renderer && renderer.markReasoning && renderer.markReasoning());
          return;
        }
        const renderer = renderers[eventName];
        if (!renderer || !data) return;
        // Only the Agent stream numbers its frames (`id:`, agent-chat.js dedupe).
        if (renderer.receive) { eventId === undefined ? renderer.receive(data) : renderer.receive(data, eventId); return; }
        const deltaText = coerceStreamText(data.text);
        if (deltaText) {
          renderer.append(deltaText);
        } else if (data.reasoning && renderer.markReasoning) {
          // Reasoning-Marker auf einem benannten Event (z. B. delta):
          // nur den zugehörigen Renderer markieren, nicht alle.
          renderer.markReasoning();
        }
      } catch (error) {
        // Keep handler failures distinct from failures of reader.read().
        throw Object.assign(new Error(error?.message || "Stream rendering failed."), {
          name: error?.name || "Error", streamFailureKind: "stream_handler_failed"
        });
      } finally {
        failureKind = "stream_read_failed";
      }
    }, requestOptions.onProgress);

    if (!finalData) {
      throw Object.assign(new Error("Connection lost before the response was completed."), {
        streamFailureKind: "stream_incomplete"
      });
    }
    return { ok: true, status: response.status, data: finalData, streamed: true };
  } catch (error) {
    throw Object.assign(new Error(error?.message || "The request failed."), {
      name: error?.name || "Error", streamFailureKind: error?.streamFailureKind || failureKind
    });
  } finally {
    Object.values(renderers).forEach(renderer => renderer?.stop?.());
  }
}
window.streamSSERequest = streamSSERequest;
