// =====================================================================
// sources.js
// Evidence-/Quellen-Tags: Chips, [S1]-Linkifizierung, Merge & Rewrite der
// Quell-IDs ueber alle Modellantworten hinweg.
// Exporte: window.linkifySourceTags, window.mergeEvidenceSources,
// window.rewriteSourceTags, window.registerResponseSources,
// window.prepareResponseSources, window.renderModelResponseWithSources,
// window.linkifyAgentSources, window.isBareSourceLink, window.markMissingAnswerLinks,
// window.App.{prepareResponseSourcesForEvidence, sourceTeaser, sourceSheet,
// sourceRefs}.
// Call-time-Abhaengigkeiten: window.renderEvidenceSources (optional),
// window.currentEvidenceSources (geteilter State).
// =====================================================================

function getSourceSiteName(src) {
  const rawUrl = src && src.url ? String(src.url) : "";
  if (!rawUrl && !(src && src.title)) return "";
  try {
    const url = new URL(rawUrl);
    const hostParts = url.hostname
      .toLowerCase()
      .replace(/^(www|m|amp)\./, "")
      .split(".");
    const sldSuffixes = new Set(["co", "com", "org", "net", "ac", "gov"]);
    const nameIndex = hostParts.length >= 3 && sldSuffixes.has(hostParts[hostParts.length - 2])
      ? hostParts.length - 3
      : hostParts.length - 2;
    return hostParts[Math.max(0, nameIndex)] || rawUrl;
  } catch (e) {
    return (src && (src.title || src.url)) ? String(src.title || src.url) : "source";
  }
}

function getSafeSourceHref(src) {
  if (!src || !src.url) return "";
  try {
    const url = new URL(String(src.url));
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch (e) {
    return "";
  }
}

function getSourceTitle(src, fallbackLabel) {
  return (src && (src.title || src.url)) ? String(src.title || src.url) : fallbackLabel;
}

function getSourceHost(src) {
  if (!src || !src.url) return "";
  try {
    return new URL(String(src.url)).hostname.replace(/^www\./, "");
  } catch (e) {
    return "";
  }
}

// Mirror the public Topic/Share pages: prepend a real site favicon (fetched
// through our privacy-preserving proxy) so inline citation chips carry the
// source's identity, not just its name. The icon is decorative; if it fails to
// load we drop it and the chip falls back to text only.
function prependSourceFavicon(el, src) {
  const host = getSourceHost(src);
  if (!host) return;
  const fav = document.createElement("img");
  fav.className = "source-favicon";
  // Before src: an engine may start loading as soon as src is set.
  fav.loading = "lazy";
  fav.src = "/api/topics/favicon?d=" + encodeURIComponent(host);
  fav.alt = "";
  fav.setAttribute("aria-hidden", "true");
  fav.setAttribute("referrerpolicy", "no-referrer");
  fav.width = 13;
  fav.height = 13;
  fav.addEventListener("error", function () {
    fav.remove();
    el.classList.remove("has-favicon");
  });
  el.insertBefore(fav, el.firstChild);
  el.classList.add("has-favicon");
}

function createSourceChip(src, fallbackLabel) {
  const href = getSafeSourceHref(src);
  const el = href ? document.createElement("a") : document.createElement("span");
  el.className = "source-link";
  el.textContent = getSourceSiteName(src) || fallbackLabel;
  el.title = getSourceTitle(src, fallbackLabel);
  // In an answer (data-i18n-skip) only App.t translates a label (docs/i18n.md).
  el.setAttribute("aria-label", window.App.t("Source: {title}", { title: el.title }));

  if (href) {
    el.href = href;
    el.target = "_blank";
    el.rel = "noopener noreferrer";
  }

  prependSourceFavicon(el, src);

  return el;
}

function getSourceRefs(sourceText, sources) {
  const refs = [];
  // "[s1]" as well: linkifySourceTags finds it, and a tag without refs
  // would leave its place empty.
  const sourceTagRegex = /\[((?:S?\d+)(?:,\s*S?\d+)*)\]/gi;
  const sourceList = Array.isArray(sources) ? sources : [];
  const normalizeId = value => {
    const match = String(value ?? '').trim().match(/^S?(\d+)$/i);
    return match ? Number(match[1]) : null;
  };

  String(sourceText || "").replace(sourceTagRegex, (match, innerContent) => {
    innerContent.split(",").forEach(part => {
      const token = part.trim();
      const idNum = parseInt(token.replace(/^S/i, ""), 10);
      const matches = sourceList.filter(source => source && normalizeId(source.id ?? source.source_id) === idNum);
      const legacy = sourceList[idNum - 1];
      refs.push({
        token,
        // Explicit IDs are authoritative, including sparse catalogs. Duplicate
        // IDs stay unresolved; a reserved missing ID must not borrow its neighbor.
        src: matches.length === 1 ? matches[0] : matches.length ? null
          : legacy && legacy.id == null && legacy.source_id == null ? legacy : null
      });
    });
    return match;
  });

  return refs;
}

function appendInlineSourceRefs(fragment, refs) {
  refs.forEach((ref, idx) => {
    if (idx > 0) fragment.appendChild(document.createTextNode(" "));
    fragment.appendChild(createSourceChip(ref.src, ref.token));
  });
}

// --- Source pills in chat prose ---------------------------------------------
// Consensus and Agent answers are prose. A citation there is a quiet inline
// pill: favicon + short domain, baseline-aligned, so the reader sees WHICH
// source backs a sentence without decoding a footnote number. Adjacent
// citations collapse into one pill ("njaped.no +2"); the hover/focus teaser
// lists all of them. The display number stays on the element
// (data-source-number / data-source-numbers) — the sources drawer and the
// teaser index still address sources by it.
// Model answers keep their own `.source-link` chips (scannable evidence).

function sourceNumberFromToken(token) {
  const num = parseInt(String(token || "").replace(/^S/i, ""), 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

// Short, readable domain for the pill: the host without "www.".
function getSourcePillLabel(src, token) {
  const host = getSourceHost(src);
  if (host) return host;
  if (src && src.title) return String(src.title);
  const number = sourceNumberFromToken(token);
  return number ? `Source ${number}` : String(token || "Source");
}

// A citation in brackets ("([WSJ](url))") brings the model's name for its
// source; the pill shows that name instead of the domain.
function sourceRefLabel(entry) {
  return entry?.label || getSourcePillLabel(entry?.src, entry?.token);
}

// The same globe for sources without (or with a failed) favicon as on the
// public pages (source-pill.css draws it): never a broken-image icon, and no
// 8-px letter. The proxy answers unknown hosts with a
// globe too.
function createSourceGlyph() {
  const glyph = document.createElement("span");
  glyph.className = "src-ref-glyph";
  glyph.setAttribute("aria-hidden", "true");
  return glyph;
}

function createSourceRefIcon(src) {
  const host = getSourceHost(src);
  if (!host) return createSourceGlyph();
  // Same privacy-preserving proxy as the model-answer chips and the public
  // pages: the browser only ever talks to consens.io.
  const fav = document.createElement("img");
  fav.className = "src-ref-favicon";
  // Before src, as in prependSourceFavicon.
  fav.loading = "lazy";
  fav.decoding = "async";
  fav.src = "/api/topics/favicon?d=" + encodeURIComponent(host);
  fav.alt = "";
  fav.setAttribute("aria-hidden", "true");
  fav.setAttribute("referrerpolicy", "no-referrer");
  fav.width = 14;
  fav.height = 14;
  fav.addEventListener("error", () => {
    if (!fav.parentNode) return;
    // Keep the same grid cell and size when the network fails.
    const globe = createSourceGlyph();
    for (const cls of fav.classList) if (cls !== "src-ref-favicon") globe.classList.add(cls);
    fav.replaceWith(globe);
  });
  return fav;
}

// Keep the row on its globes until every logo is ready for the same paint.
// Hidden history uses lazy images, so no deadline runs before the first result.
function showSourceSitesTogether(stack) {
  const pending = new Set(stack.querySelectorAll("img"));
  if (!pending.size) return;
  stack.classList.add("is-loading-sites");
  let deadline;
  function reveal() {
    clearTimeout(deadline);
    for (const img of pending) img.replaceWith(createSourceGlyph());
    pending.clear();
    stack.classList.remove("is-loading-sites");
  }
  function ready(img) {
    if (!pending.delete(img)) return;
    if (!pending.size) reveal();
    else deadline ??= setTimeout(reveal, 2500);
  }
  for (const img of pending) {
    const loaded = async () => {
      try { if (img.decode) await img.decode(); }
      catch { if (!img.naturalWidth) img.replaceWith(createSourceGlyph()); }
      ready(img);
    };
    if (img.complete && img.naturalWidth) loaded();
    else {
      img.addEventListener("load", loaded, { once: true });
      img.addEventListener("error", () => ready(img), { once: true });
    }
  }
}

// The icons identify sites. The button and its sheet count individual
// pages, including multiple citations hosted on the same site.
function sourceSiteStack(sources, previous) {
  const sites = new Map();
  for (const source of sources) {
    const host = getSourceHost(source);
    if (!host || sites.has(host) || !getSafeSourceHref(source)) continue;
    sites.set(host, source);
    if (sites.size === 3) break;
  }
  // A review can redraw the controls several times for the same answer.
  const hosts = [...sites.keys()].join("\n");
  if (previous?._hosts === hosts) return previous;
  const stack = document.createElement("span");
  stack._hosts = hosts;
  stack.className = "answer-source-sites";
  stack.setAttribute("aria-hidden", "true");
  for (const source of sites.values()) {
    const site = document.createElement("span");
    site.append(createSourceRefIcon(source));
    stack.append(site);
  }
  showSourceSitesTogether(stack);
  return stack;
}

// Entries: [{src, number, token}] in citation order, unique by number/token.
function sourceRefEntries(refs) {
  const entries = [];
  const seen = new Set();
  (refs || []).forEach(ref => {
    if (!ref) return;
    const number = ref.number != null ? sourceNumberFromToken(ref.number) : sourceNumberFromToken(ref.token);
    const key = number || String(ref.token || "");
    if (seen.has(key)) return;
    seen.add(key);
    const entry = { src: ref.src || null, number, token: ref.token != null ? String(ref.token) : String(number || "") };
    if (ref.label) entry.label = String(ref.label);
    entries.push(entry);
  });
  return entries;
}

function sourceRefAriaLabel(entries) {
  const first = entries[0] || {};
  const label = sourceRefLabel(first);
  const more = entries.length - 1;
  return more > 0
    ? window.App.t("Source: {label} (and {more} more)", { label, more })
    : window.App.t("Source: {label}", { label });
}

// The final sources often only bring a title or a new number. Keep the
// focused pill and its decoded icon (or the globe after a failed load).
function fillSourceRef(el, refs, options = {}) {
  const entries = sourceRefEntries(refs);
  if (!entries.length) return el;
  const first = entries[0];
  const label = sourceRefLabel(first);
  const href = getSafeSourceHref(first.src);
  if (el.sourceGroup?.length !== entries.length || el.getAttribute("href") !== href
      || el.children[1]?.textContent !== label) {
    const text = document.createElement("span");
    text.className = "src-ref-label";
    text.textContent = label;
    el.replaceChildren(createSourceRefIcon(first.src), text);
    if (entries.length > 1) {
      const more = document.createElement("span");
      more.className = "src-ref-more";
      more.textContent = `+${entries.length - 1}`;
      el.append(more);
    }
  }
  const set = (name, value) => {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  const compact = options.compact ?? el.classList.contains("is-compact");
  el.classList.toggle("is-compact", Boolean(compact));
  el.classList.toggle("is-group", entries.length > 1);
  set("data-source-number", first.number ? String(first.number) : "");
  if (entries.length > 1) set("data-source-numbers", entries.map(entry => entry.number || entry.token).join(" "));
  else delete el.dataset.sourceNumbers;
  // The styled teaser also opens on keyboard focus. A title would produce a
  // second browser tooltip after a long hover.
  el.removeAttribute("title");
  set("aria-label", sourceRefAriaLabel(entries));
  // Die Nummer allein ist keine Identitaet: ein archivierter Turn nummeriert
  // seine EIGENE Quellenliste, waehrend window.currentEvidenceSources schon
  // dem naechsten Lauf gehoert. Der Teaser liest deshalb die aufgeloesten
  // Quellen vom Element und nicht noch einmal die Nummer nach.
  el.sourceData = first.src || null;
  el.sourceGroup = entries;
  if (href && el.tagName === "A") {
    set("href", href);
    set("target", "_blank");
    set("rel", "noopener noreferrer");
  }
  return el;
}

function createSourceRef(refs, options = {}) {
  const list = Array.isArray(refs) ? refs : [refs];
  const entries = sourceRefEntries(list);
  const href = getSafeSourceHref(entries[0]?.src);
  const el = href ? document.createElement("a") : document.createElement("span");
  el.className = "src-ref";
  if (!href) el.tabIndex = 0;
  return fillSourceRef(el, entries, options);
}

function appendNumberedSourceRefs(fragment, refs, options = {}) {
  if (!refs || !refs.length) return;
  // An unresolved ID does not get a domain of its own inside a pill that has
  // real sources; alone it still shows where the model cited something.
  const resolved = refs.filter(ref => ref && ref.src);
  fragment.appendChild(createSourceRef(resolved.length ? resolved : refs, options));
}

// Plain-text form for copy paths: "(njaped.no, uci.org)". A compact pill's
// first domain is already written in the sentence before it.
function sourceRefPlainText(ref) {
  const entries = ref?.sourceGroup?.length ? ref.sourceGroup
    : [{ src: ref?.sourceData || null, token: ref?.dataset?.sourceNumber || ref?.textContent || "" }];
  const labels = entries.map(sourceRefLabel);
  const shown = ref?.classList?.contains("is-compact") ? labels.slice(1) : labels;
  const unique = [...new Set(shown.filter(Boolean))];
  return unique.length ? ` (${unique.join(", ")})` : "";
}

function sourceRefUrls(ref) {
  const entries = ref?.sourceGroup?.length ? ref.sourceGroup : [{ src: ref?.sourceData || null }];
  return entries.map(entry => getSafeSourceHref(entry.src)).filter(Boolean);
}

// Is the cited domain already written right before the citation ("über
// njaped.no [S1]")? Then the pill shows only the favicon: no duplicate, and
// the model's prose stays untouched (anchors and claim marks still match).
function textEndsWithSourceHost(text, src) {
  const host = getSourceHost(src);
  if (!host || !text) return false;
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s(\\[{"'„“«/])(?:https?://)?(?:www\\.)?${escaped}/?[.,;:!?]*\\s*$`, "i").test(text);
}

// Does a link's visible label just repeat its own domain ("[njaped.no](https://njaped.no/)")?
function labelIsSourceHost(label, src) {
  const host = getSourceHost(src);
  if (!host) return false;
  const value = String(label || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  return value === host.toLowerCase();
}

// Agent prose: separate links/tags that end up side by side ("[S1][S2]",
// "url1, url2") become one pill. Only whitespace, commas and semicolons may
// stand between them — anything else is prose and keeps them apart.
function mergeAdjacentSourceRefs(containerEl) {
  const refs = Array.from(containerEl.querySelectorAll(".src-ref"));
  const removed = new Set();
  refs.forEach(ref => {
    if (removed.has(ref) || !ref.isConnected) return;
    let group = ref.sourceGroup || [];
    const between = [];
    let node = ref.nextSibling;
    let merged = false;
    while (node) {
      if (node.nodeType === Node.TEXT_NODE && /^[\s,;]*$/.test(node.nodeValue)) {
        between.push(node);
        node = node.nextSibling;
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains("src-ref-sep")) {
        between.push(node);
        node = node.nextSibling;
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains("src-ref") && !removed.has(node)) {
        group = group.concat(node.sourceGroup || []);
        between.forEach(item => item.remove());
        between.length = 0;
        removed.add(node);
        const next = node.nextSibling;
        node.remove();
        merged = true;
        node = next;
        continue;
      }
      break;
    }
    if (merged) fillSourceRef(ref, group);
    unwrapCitationParens(ref);
  });
}

// The text right before or after a node in its paragraph. A sentence mark
// (consensus-insights.js wrapFlatRange) puts the text around a link into
// spans of its own, so the bracket of "([WSJ](url))" is often no sibling.
function textBeside(node, forward) {
  const beside = forward ? node.nextSibling : node.previousSibling;
  if (node.parentElement && beside?.nodeType === Node.TEXT_NODE && beside.nodeValue) return beside;
  const block = node.parentElement?.closest("p, li, td, th, dt, dd, blockquote, h1, h2, h3, h4, h5, h6")
    || node.parentElement;
  if (!block) return null;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    acceptNode: text => text.nodeValue && !node.contains(text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
  });
  walker.currentNode = node;
  return forward ? walker.nextNode() : walker.previousNode();
}

// Brackets that hold nothing but this node ("([WSJ](url))", "(pill)"): the
// text nodes that carry them, or null.
function citationBrackets(node, pattern = { open: /\($/, close: /^\)/ }) {
  const before = textBeside(node, false);
  const after = textBeside(node, true);
  return before && after && pattern.open.test(before.nodeValue) && pattern.close.test(after.nodeValue)
    ? { before, after } : null;
}

// "(url1, url2)" ended as "(pill)": brackets that hold nothing but the
// citation go, and a terminal citation follows the sentence punctuation —
// the same rule a single bracketed URL already gets.
function unwrapCitationParens(ref) {
  const brackets = citationBrackets(ref, { open: /\(\s*$/, close: /^\s*\)/ });
  if (!brackets) return;
  const { before, after } = brackets;
  before.nodeValue = before.nodeValue.replace(/[ \t]*\(\s*$/, "");
  after.nodeValue = after.nodeValue.replace(/^\s*\)/, "");
  const punctuation = after.nodeValue.match(/^([.!?]+)(?=\s|$)/);
  if (punctuation) {
    before.nodeValue += punctuation[1];
    after.nodeValue = after.nodeValue.slice(punctuation[1].length);
  }
}

// Die Quellen-Pille gehoert dem Konsens-Fliesstext — und der hat mehr
// als eine Adresse: die ID gibt es nur einmal (der Live-Lauf), die Klasse
// tragen auch die archivierten Turns im Thread. Die Kernaussagen-Liste
// darunter zitiert woertlich denselben Text und muss deshalb dieselbe Form
// sprechen; ein `.source-link`-Chip mitten in einer Claim-Zeile waere ein
// zweites Vokabular fuer dieselbe Quelle.
const NUMBERED_REF_SELECTOR =
  "#consensusAnswerBody, .consensus-answer-body, .consensus-claims-fallback";

function wantsNumberedRefs(containerEl) {
  if (!containerEl || typeof containerEl.closest !== "function") return false;
  return Boolean(
    containerEl.matches?.(NUMBERED_REF_SELECTOR)
    || containerEl.closest(NUMBERED_REF_SELECTOR)
    || containerEl.querySelector?.(NUMBERED_REF_SELECTOR)
  );
}

// Modelle setzen Quellen-Tags nicht immer typografisch korrekt: häufig kommt
// `[S1].`, obwohl eine Fussnote am Satzende hinter Punkt/Frage-/Ausrufezeichen
// steht. Normalisiert nur echte Satzendzeichen und lässt Code sowie
// satzinterne Referenzen unangetastet.
function normalizeTerminalSourceTagOrder(markdown) {
  const sourceRun = String.raw`\[((?:S?\d+)(?:,\s*S?\d+)*)\]`;
  const pattern = new RegExp(
    String.raw`[ \t]*(${sourceRun})([.!?]+(?:["'”’)\]}]+)?)(?=\s|$)`,
    "gi"
  );
  return String(markdown || "").replace(pattern, "$3$1");
}

function createSourceListCluster(refs) {
  const uniqueRefs = [];
  const seen = new Set();

  refs.forEach(ref => {
    const key = normalizeEvidenceUrl(ref.src && ref.src.url) || String(ref.src?.title || ref.token || "").trim().toLowerCase();
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    uniqueRefs.push(ref);
  });

  const details = document.createElement("details");
  details.className = "source-list-cluster";
  details.open = true;

  const summary = document.createElement("summary");
  summary.className = "source-list-summary";
  summary.textContent = `${uniqueRefs.length} sources`;
  details.appendChild(summary);

  const list = document.createElement("ol");
  list.className = "source-list";

  uniqueRefs.forEach(ref => {
    const item = document.createElement("li");
    item.className = "source-list-item";

    const href = getSafeSourceHref(ref.src);
    const title = getSourceTitle(ref.src, ref.token);
    const link = href ? document.createElement("a") : document.createElement("span");
    link.className = "source-list-link";
    link.textContent = title;
    link.title = title;

    if (href) {
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }

    item.appendChild(link);

    const siteName = getSourceSiteName(ref.src);
    if (siteName && siteName !== title) {
      const meta = document.createElement("span");
      meta.className = "source-list-meta";
      meta.textContent = siteName;
      item.appendChild(meta);
    }

    list.appendChild(item);
  });

  details.appendChild(list);
  return details;
}

function linkifySourceTags(containerEl, sources) {
  if (!containerEl || !sources || !sources.length) return;
  // New consensus prose has no source-reference syntax. In particular, a
  // mathematical/numeric [1] must not acquire a citation from the model catalogue.
  // Original model answers and saved legacy consensus keep their own links.
  if (containerEl.closest?.('[data-source-references="none"]')) return;

  const numbered = wantsNumberedRefs(containerEl);
  const ignoredParents = new Set(["A", "CODE", "PRE", "SCRIPT", "STYLE", "TEXTAREA"]);
  const sourceRunRegex = /(?:\[((?:S?\d+)(?:,\s*S?\d+)*)\](?:[\s,;:]*(?=\[S?\d))?)+/gi;
  const sourceGroupThreshold = 6;
  // The text of a node with its formulas blanked out, same length: a pill
  // in "\(x \in [0, 1]\)" would split the formula, and KaTeX sets none of it.
  const searchable = new Map();
  const hasRun = text => {
    const found = sourceRunRegex.test(text);
    sourceRunRegex.lastIndex = 0;
    return found;
  };
  const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const value = node.nodeValue || "";
      if (!hasRun(value)) return NodeFilter.FILTER_REJECT;
      let parent = node.parentElement;
      while (parent && parent !== containerEl) {
        if (ignoredParents.has(parent.tagName) || parent.classList.contains("md-picture")) return NodeFilter.FILTER_REJECT;
        parent = parent.parentElement;
      }
      const blanked = outsideMath(value, plain => plain, math => FORMULA_BLANK.repeat(math.length));
      if (!hasRun(blanked)) return NodeFilter.FILTER_REJECT;
      searchable.set(node, blanked);
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  textNodes.forEach(node => {
    const text = node.nodeValue || "";
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;

    searchable.get(node).replace(sourceRunRegex, (match, innerContent, offset) => {
      if (offset > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, offset)));
      }

      const refs = getSourceRefs(match, sources);
      if (numbered) {
        // Steht die Domain schon direkt davor ("procyclingstats.com [S2]"),
        // zeigt die Pille nur das Favicon. Der Text selbst bleibt unberuehrt:
        // Anker und Claim-Marken suchen ihn woertlich.
        const before = offset > 0 ? text.slice(0, offset) : (node.previousSibling?.textContent || "");
        const compact = textEndsWithSourceHost(before, refs[0]?.src);
        // Fallback fuer alte Bookmarks/Snapshots, deren Markdown noch
        // `Aussage [S1].` enthaelt: Satzzeichen im selben Textknoten vor die
        // Quellen-Pille ziehen und den Leerraum davor entfernen. Eine
        // Favicon-Pille bleibt dagegen an ihrer Domain stehen.
        const tail = text.slice(offset + match.length);
        const punctuation = compact ? null : tail.match(/^([.!?]+(?:["'”’)\]}]+)?)(?=\s|$)/);
        if (punctuation) {
          const previous = fragment.lastChild;
          if (previous?.nodeType === Node.TEXT_NODE) {
            previous.nodeValue = previous.nodeValue.replace(/[ \t]+$/, "");
          }
          fragment.appendChild(document.createTextNode(punctuation[1]));
        }
        // A pill never needs a cluster: one run of tags is one pill with
        // "+N", and the teaser lists every source behind it.
        appendNumberedSourceRefs(fragment, refs, { compact });
        if (punctuation) {
          lastIndex = offset + match.length + punctuation[1].length;
          return match;
        }
      } else if (refs.length >= sourceGroupThreshold) {
        fragment.appendChild(createSourceListCluster(refs));
      } else {
        appendInlineSourceRefs(fragment, refs);
      }

      lastIndex = offset + match.length;
      return match;
    });

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    node.parentNode.replaceChild(fragment, node);
  });
}
window.linkifySourceTags = linkifySourceTags;

// The form under which an Agent source is one source: http(s) only, no
// credentials, no fragment; '' for anything else.
function canonicalAgentSourceUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    url.hash = '';
    return url.href;
  } catch (_) { return ''; }
}

// --- Links that only cite -------------------------------------------------
// "… behind Kimi. [Artificial Analysis](url), [Trending Topics](url)": links
// that only follow a finished sentence, to the end of their line, name the
// sources of what was said and are part of no sentence. Like a link alone in
// brackets, such a link becomes a pill with its words. As words with a pill
// behind them every source stood there twice, name and domain, and the name
// read as the start of a new sentence.
// A line of nothing but two or more links is a line of sources and cites the
// same way. One link alone in its line keeps its words (there the name is
// what the line says), and so does a link inside a sentence ("Laut
// [Reuters](url) …").
// While an answer streams, the next link of the run is for a moment only
// half written ("…, [Trending To"): it counts as the link it is about to
// be, so the pill before it does not turn back into words in between.
// The mark stands for one link or pill in the text of a line (U+FFFC).
const CITATION_MARK = String.fromCharCode(0xFFFC);
const AFTER_CITATION = new RegExp(`^(?:[\\s,;]*${CITATION_MARK})*[\\s,;]*(?:\\[[^\\]\\n]*(?:\\]\\((?:${CITATION_MARK}|[^)\\s]*))?)?$`);
const SENTENCE_END = /[.!?:…]["'”“’»«)\]]*\s*$/;

// The line without the marks at its end, the blanks, commas and semicolons
// between them and the blanks before the first (public_markdown.py
// _said_before_citations). Read once from the end, not with a pattern for
// that tail: an engine that backtracks through it tries every split of the
// blanks between two marks wherever words follow the marks, twice the time
// per link (Python's took 10 s for 24). V8 gets through it fast; how every
// browser's engine does is not something a line of links should depend on.
function saidBeforeCitations(line) {
  const blank = char => /\s/.test(char);
  let start = line.length, first = line.length;
  while (start && (line[start - 1] === ',' || line[start - 1] === ';' || line[start - 1] === CITATION_MARK
    || blank(line[start - 1]))) {
    start -= 1;
    if (line[start] === CITATION_MARK) first = start;
  }
  if (first === line.length) return line;
  while (first > start && blank(line[first - 1])) first -= 1;
  return line.slice(0, first);
}

function isCitationLink(node) {
  return node.matches('.src-ref') || (node.matches('a[href]') && !node.querySelector('img, svg')
    && Boolean(canonicalAgentSourceUrl(node.getAttribute('href'))));
}

// The line a link stands in, to one side of it, as text: every link or pill
// to a source in it as one mark. A line ends at a break or at a block inside
// the paragraph (a list below a list item's own words).
function flowBeside(link, forward) {
  const block = link.parentElement?.closest('p, li, td, th, dt, dd, blockquote, h1, h2, h3, h4, h5, h6')
    || link.parentElement;
  const parts = [];
  const read = node => {
    if (node.nodeType === Node.TEXT_NODE) parts.push(node.nodeValue);
    if (node.nodeType !== Node.ELEMENT_NODE) return true;
    if (node.matches('ul, ol, p, div, table, pre, blockquote, br, hr, h1, h2, h3, h4, h5, h6')) return false;
    if (node.matches('.claim-badge, .src-ref-sep')) return true;
    if (node.matches('a, .src-ref')) {
      parts.push(isCitationLink(node) ? CITATION_MARK : node.textContent);
      return true;
    }
    const children = Array.from(node.childNodes);
    return (forward ? children : children.reverse()).every(child => read(child));
  };
  const text = () => (forward ? parts : parts.reverse()).join('');
  for (let node = link; node && node !== block; node = node.parentNode) {
    for (let next = forward ? node.nextSibling : node.previousSibling; next;
      next = forward ? next.nextSibling : next.previousSibling) {
      if (!read(next)) return text();
    }
  }
  return text();
}

function onlyCites(link) {
  const after = flowBeside(link, true);
  if (!AFTER_CITATION.test(after)) return false;
  const before = flowBeside(link, false);
  const said = saidBeforeCitations(before);
  if (said.trim()) return SENTENCE_END.test(said);
  // Nothing but links in the line: with another one beside it, written or
  // being written.
  return before.includes(CITATION_MARK) || after.includes(CITATION_MARK) || after.includes('[');
}

// A link whose label is its own address or just its site's name
// ("[njaped.no](https://njaped.no/)"), that stands alone in brackets
// ("([WSJ](url))") or only cites (onlyCites): linkifyAgentSources puts a
// pill in its place, and the label leaves the text. Sentence marks keep out
// of such a link (consensus-insights.js wrapFlatRange); a mark inside it
// left the page with the label, and its hover card opened in the corner of
// the screen.
function isBareSourceLink(link) {
  if (!link?.matches?.('a[href]') || link.matches('.src-ref, .source-link') || link.querySelector('img, svg')) return false;
  const url = canonicalAgentSourceUrl(link.getAttribute('href'));
  const label = link.textContent.trim();
  return Boolean(url) && (canonicalAgentSourceUrl(label) === url || labelIsSourceHost(label, { url })
    || Boolean(citationBrackets(link)) || onlyCites(link));
}
window.isBareSourceLink = isBareSourceLink;

// Agent prose cites URLs across independent model catalogs. Display numbers
// belong to this answer's deduplicated list, never to the currently active run.
// This is a DOM projection: the original Markdown and its review hash stay intact.
function linkifyAgentSources(containerEl, sources) {
  if (!containerEl || !sources?.length) return;
  const canonical = canonicalAgentSourceUrl;
  const refs = new Map(sources.map((src, index) => [canonical(src.url), {src, token: String(index + 1)}]));
  refs.delete('');
  const skip = 'a, code, pre, script, style, textarea, .katex, mjx-container, .md-picture';
  const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT, {
    acceptNode: node => /\[S\d+(?:,\s*S?\d+)*\]/i.test(node.nodeValue || '') && !node.parentElement?.closest(skip)
      ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    // A run of tags ("[S1][S2], [S3]") is one citation: one pill, and the
    // sentence punctuation moves in front of the whole run.
    for (const match of text.matchAll(/(?:\[S\d+(?:,\s*S?\d+)*\](?:[\s,;]*(?=\[S\d))?)+/gi)) {
      fragment.append(document.createTextNode(text.slice(offset, match.index)));
      const resolved = getSourceRefs(match[0].toUpperCase(), sources).map(ref => refs.get(canonical(ref.src?.url)));
      const before = match.index > 0 ? text.slice(0, match.index) : (node.previousSibling?.textContent || '');
      offset = match.index + match[0].length;
      if (resolved.length && resolved.every(Boolean)) {
        // "über njaped.no [S1]": the domain is already in the sentence, so
        // the pill shows only its favicon and stays next to it.
        const compact = textEndsWithSourceHost(before, resolved[0].src);
        const punctuation = !compact && text.slice(offset).match(/^([.!?]+)(?=\s|$)/);
        if (punctuation) {
          fragment.lastChild.nodeValue = fragment.lastChild.nodeValue.replace(/[ \t]+$/, '');
          fragment.append(document.createTextNode(punctuation[1]));
          offset += punctuation[1].length;
        }
        appendNumberedSourceRefs(fragment, resolved, { compact });
      } else fragment.append(document.createTextNode(match[0]));
    }
    fragment.append(document.createTextNode(text.slice(offset)));
    node.replaceWith(fragment);
  }
  for (const link of containerEl.querySelectorAll('a[href]')) {
    if (link.classList.contains('src-ref')) {
      // Keep focused/hovered references alive during streamed activity updates.
      const group = link.sourceGroup?.length ? link.sourceGroup : [{src: {url: link.getAttribute('href')}}];
      const mapped = group.map(entry => refs.get(canonical(entry.src?.url)));
      if (mapped.some(Boolean)) {
        fillSourceRef(link, mapped.map((entry, index) => entry ? { ...entry, label: group[index].label } : group[index]));
      }
      continue;
    }
    if (link.closest('code, pre, .katex, mjx-container, .md-picture') || link.querySelector('img, svg')) continue;
    const ref = refs.get(canonical(link.getAttribute('href')));
    if (!ref) continue;
    const label = link.textContent.trim();
    const rawUrl = canonical(label) === canonical(link.getAttribute('href'));
    const existingCitation = link.classList.contains('source-link');
    // "[njaped.no](https://njaped.no/)": the label only repeats the domain the
    // pill shows anyway. The pill takes the label's place instead of
    // following it, so the domain is not written twice.
    const hostLabel = !rawUrl && !existingCitation && labelIsSourceHost(label, ref.src);
    const named = !rawUrl && !existingCitation && !hostLabel;
    // A link alone in brackets is a citation ("([WSJ](url))", as most models
    // write one): the brackets go, and the pill carries its words in place
    // of the domain. A named link inside a sentence keeps its words.
    const brackets = (rawUrl || hostLabel || named) && citationBrackets(link);
    // So is a named link that only cites.
    const cited = named && (Boolean(brackets) || onlyCites(link));
    const before = brackets ? brackets.before : link.previousSibling;
    const after = brackets ? brackets.after : link.nextSibling;
    if (brackets) {
      before.nodeValue = before.nodeValue.replace(/[ \t]*\($/, '');
      after.nodeValue = after.nodeValue.slice(1);
    } else if (rawUrl && before?.nodeType === Node.TEXT_NODE) {
      before.nodeValue = before.nodeValue.replace(/[ \t]+$/, '');
    }
    const fragment = document.createDocumentFragment();
    if (named && !cited) fragment.append(...link.childNodes);
    // As in Consensus, a terminal citation follows the sentence punctuation.
    // A domain that stands in the sentence itself keeps its place.
    const punctuation = !(hostLabel && !brackets) && after?.nodeType === Node.TEXT_NODE
      && after.nodeValue.match(/^([.!?]+)(?=\s|$)/);
    if (punctuation) {
      fragment.append(document.createTextNode(punctuation[1]));
      after.nodeValue = after.nodeValue.slice(punctuation[1].length);
    }
    // A review's mark may hold the sentence's end by itself: the pill follows it there too.
    const marked = !punctuation && !(hostLabel && !brackets) && after?.nodeType === Node.ELEMENT_NODE
      && after.matches('.cx-claim') && /^[.!?]+$/.test(after.textContent)
      && !/^\S/.test(after.nextSibling?.textContent || '') && after;
    if (marked) fragment.append(marked);
    fragment.append(createSourceRef(cited ? { ...ref, label: label.replace(/\s+/g, ' ') } : ref));
    link.replaceWith(fragment);
  }
  mergeAdjacentSourceRefs(containerEl);
}
window.linkifyAgentSources = linkifyAgentSources;

// Links of an agent answer that lead nowhere (the review's ``links``,
// agent_answer_links.py): the app opened each link once after the answer, and
// the site said there is no such page. Struck through, the reason on hover
// and for screen readers; still a link, so the reader can try it. Attributes
// only: the answer's nodes stay as the morph left them. A link no longer
// listed loses its mark.
const MISSING_LINK_REASON = 'Page not found: the app opened this link after the answer, and the site says there is no such page.';
function markMissingAnswerLinks(containerEl, review) {
  if (!containerEl) return;
  const missing = new Set((review?.links?.missing || []).map(item => canonicalAgentSourceUrl(item?.url)).filter(Boolean));
  for (const link of containerEl.querySelectorAll('a[href]')) {
    if (!link.classList.contains('src-ref') && missing.has(canonicalAgentSourceUrl(link.getAttribute('href')))) {
      const label = link.textContent.trim();
      link.classList.add('answer-link-missing');
      link.title = window.App.t(MISSING_LINK_REASON);
      link.setAttribute('aria-label', window.App.t('{label}, page not found', { label }));
      link.dataset.missingLink = 'true';
    } else if (link.dataset.missingLink) {
      link.classList.remove('answer-link-missing');
      link.removeAttribute('title');
      link.removeAttribute('aria-label');
      delete link.dataset.missingLink;
    }
  }
}
window.markMissingAnswerLinks = markMissingAnswerLinks;

// Identity key for merging sources across runs. Same contract as the backend's
// canonical_source_url (app/services/source_catalog.py): only the parts that
// carry no meaning are normalized. The URL parser lowercases scheme and host
// and supplies "/" for an empty path; the fragment is dropped. Path, trailing
// slash and query stay exactly as given, because /Report?key=AbC and
// /report?key=abc can be different documents.
function normalizeEvidenceUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(String(url).trim());
    u.hash = "";
    return u.href;
  } catch (e) {
    return String(url).trim();
  }
}

// Pure run-local merge. Parallel callbacks pass the Evidence list from their
// RunContext; only the visible-view adapter writes the compatibility global.
function mergeEvidenceSourcesInto(existingSources, incomingSources) {
  const evidenceSources = Array.isArray(existingSources)
    ? existingSources.map(source => ({ ...source }))
    : [];
  const idMap = {};
  // A source's own ID names it, also in a sparse list ([S2, S3] without S1,
  // like getSourceRefs): its place in the list does not. Only a source
  // without one is called by its place, and never over another's own ID.
  const byPlace = {};
  (incomingSources || []).forEach((src, idx) => {
    const localId = String(src.id || `S${idx + 1}`);
    const key = normalizeEvidenceUrl(src.url) || String(src.title || "").trim().toLowerCase();
    let existingIndex = evidenceSources.findIndex(existing => {
      const existingKey = normalizeEvidenceUrl(existing.url) || String(existing.title || "").trim().toLowerCase();
      return existingKey && existingKey === key;
    });

    if (existingIndex === -1) {
      existingIndex = evidenceSources.length;
      evidenceSources.push({
        ...src,
        id: `S${existingIndex + 1}`
      });
    }

    const globalNumber = existingIndex + 1;
    const names = src.id ? idMap : byPlace;
    const numeric = localId.replace(/^S/i, "");
    names[localId] = globalNumber;
    names[numeric] = globalNumber;
    if (/^\d+$/.test(numeric)) names[`S${numeric}`] = globalNumber;
  });
  Object.keys(byPlace).forEach(name => {
    if (!(name in idMap)) idMap[name] = byPlace[name];
  });

  return { evidenceSources, idMap };
}

function mergeEvidenceSources(incomingSources) {
  const merged = mergeEvidenceSourcesInto(window.currentEvidenceSources, incomingSources);
  window.App.state.set("currentEvidenceSources", merged.evidenceSources, "evidence");
  if (window.renderEvidenceSources) {
    window.renderEvidenceSources(merged.evidenceSources);
  }
  return merged.idMap;
}

// Alte OpenRouter-Snapshots koennen einen reinen Block aus Quellenmarken vor
// dem ersten Wort enthalten, weil ein Provider fuer alle Annotationen 0/0 als
// Position geliefert hat. Diese Texte sind bereits in Bookmarks gespeichert
// und laufen nicht noch einmal durch citations.py. Nur dieser eindeutige
// Legacy-Fall wird repariert: hinter die erste vollstaendige Aussage, niemals
// in den Consensus-Pfad (der diese Modellantwort-Hilfe nicht aufruft).
function normalizeLeadingModelSourceTags(markdown) {
  const source = String(markdown || "");
  const leading = source.match(
    /^(?:[ \t]*\[(?:S?\d+)(?:,\s*S?\d+)*\])+(?:[ \t]*\r?\n[ \t]*)?/i
  );
  if (!leading) return source;

  const tags = (leading[0].match(/\[(?:S?\d+)(?:,\s*S?\d+)*\]/gi) || []).join(" ");
  const body = source.slice(leading[0].length).replace(/^[ \t]+/, "");
  if (!body || !tags) return source;

  const sentence = /[.!?\u2026](?:["'\u201d\u2019)\]}]+)?(?=\s|$)/.exec(body);
  const paragraph = /\r?\n\s*\r?\n/.exec(body);
  const end = sentence
    ? sentence.index + sentence[0].length
    : (paragraph ? paragraph.index : body.length);
  return `${body.slice(0, end).replace(/[ \t]+$/, "")} ${tags}${body.slice(end)}`;
}

// Fenced (``` and ~~~) and inline code, read as math-render.js reads it:
// "nums = [1, 2]" there is the model's code, never a citation, and the
// rewritten text is what the comparison saves (source_catalog.py leaves
// code alone the same way).
const SOURCE_TAG_CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;
function outsideCode(markdown, rewrite) {
  return String(markdown || "").split(SOURCE_TAG_CODE)
    .map((part, index) => index % 2 ? part : rewrite(part)).join("");
}

// Formulas as math-render.js sets them: "[0, 1]" in "$x \in [0, 1]$" is an
// interval, never a citation, and "$$x \in [0, 1].$$" keeps its point
// where it is (source_catalog.py leaves formulas alone the same way).
const FORMULA_BLANK = "\u0000";
function outsideMath(text, rewrite, onMath) {
  const math = window.ConsensusMath;
  return typeof math?.outsideMath === "function"
    ? math.outsideMath(text, rewrite, onMath)
    : rewrite(String(text || ""));
}

function rewriteSourceTags(markdown, idMap) {
  const rewritten = markdown && idMap && Object.keys(idMap).length
    ? outsideCode(markdown, prose => outsideMath(prose, plain => plain.replace(/\[((?:S?\d+)(?:,\s*S?\d+)*)\]/gi, (match, inner) => {
      const mapped = inner.split(",").map(part => {
        const token = part.trim();
        const numeric = token.replace(/^S/i, "");
        return idMap[token] || idMap[numeric] || null;
      }).filter(Boolean);
      return mapped.length ? `[${mapped.join(", ")}]` : match;
    })))
    : markdown;
  return outsideCode(normalizeLeadingModelSourceTags(rewritten),
    prose => outsideMath(prose, normalizeTerminalSourceTagOrder));
}

function registerResponseSources(markdown, incomingSources) {
  const idMap = mergeEvidenceSources(incomingSources || []);
  return rewriteSourceTags(markdown || "", idMap);
}

function prepareResponseSourcesForEvidence(markdown, incomingSources, existingSources) {
  const sources = Array.isArray(incomingSources) ? incomingSources : [];
  const merged = mergeEvidenceSourcesInto(existingSources, sources);
  const idMap = merged.idMap;
  const mappedSources = [];
  const seen = new Set();

  sources.forEach((src, idx) => {
    if (!src || typeof src !== "object") return;
    const localId = String(src.id || `S${idx + 1}`);
    const numericId = localId.replace(/^S/i, "");
    const globalNumber =
      idMap[localId] ||
      idMap[numericId] ||
      idMap[`S${idx + 1}`] ||
      idMap[String(idx + 1)];
    const mapped = {
      id: globalNumber ? `S${globalNumber}` : localId,
      title: src.title || src.url || "",
      url: src.url || "",
      provider: src.provider || ""
    };
    const key = normalizeEvidenceUrl(mapped.url) || String(mapped.title || mapped.id || "").trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    mappedSources.push(mapped);
  });

  return {
    markdown: rewriteSourceTags(markdown || "", idMap),
    sources: mappedSources,
    evidenceSources: merged.evidenceSources
  };
}

function prepareResponseSources(markdown, incomingSources) {
  const prepared = prepareResponseSourcesForEvidence(
    markdown,
    incomingSources,
    window.currentEvidenceSources
  );
  window.App.state.set("currentEvidenceSources", prepared.evidenceSources, "evidence");
  window.renderEvidenceSources?.(prepared.evidenceSources);
  return prepared;
}

window.App = window.App || {};
window.App.prepareResponseSourcesForEvidence = prepareResponseSourcesForEvidence;

function renderModelResponseWithSources(outputEl, markdown, incomingSources) {
  const prepared = prepareResponseSources(markdown, incomingSources || []);
  const box = outputEl?.closest?.(".response-box");
  if (box) {
    box.dataset.consensusAnswer = prepared.markdown || "";
    box.dataset.consensusSources = JSON.stringify(prepared.sources || []);
  }
  window.injectMarkdown(outputEl, prepared.markdown);
  return prepared.markdown;
}

// --- Teaser on hover ------------------------------------------------------
// A pill names the domain, not the page. Hovering it answers "which page,
// saying what" without leaving the sentence — the same bargain the marked
// passages in the consensus already make: look closer, stay in place. For a
// grouped pill ("+2") the teaser lists every source behind it. Click still
// opens the (first) source; keyboard focus opens the same accessible teaser.

const sourceTeaser = (function () {
  let el = null;
  let anchor = null;
  let hideTimer = null;

  function ensure() {
    if (el) return el;
    el = document.createElement("div");
    el.id = "sourceTeaser";
    el.className = "source-teaser";
    el.setAttribute("role", "tooltip");
    el.hidden = true;
    document.body.appendChild(el);
    return el;
  }

  function lookup(number) {
    const list = Array.isArray(window.currentEvidenceSources) ? window.currentEvidenceSources : [];
    return getSourceRefs(`[S${number}]`, list)[0]?.src || null;
  }

  function fill(node, src, number) {
    node.innerHTML = "";

    const head = document.createElement("div");
    head.className = "source-teaser-head";

    if (Number.isFinite(number)) {
      const index = document.createElement("span");
      index.className = "source-teaser-index";
      index.textContent = String(number);
      head.appendChild(index);
    }

    const host = getSourceHost(src);
    if (host) {
      const fav = document.createElement("img");
      fav.className = "source-teaser-favicon";
      fav.src = "/api/topics/favicon?d=" + encodeURIComponent(host);
      fav.alt = "";
      fav.setAttribute("aria-hidden", "true");
      fav.setAttribute("referrerpolicy", "no-referrer");
      fav.width = 14;
      fav.height = 14;
      fav.addEventListener("error", () => fav.remove());
      head.appendChild(fav);

      const hostEl = document.createElement("span");
      hostEl.className = "source-teaser-host";
      hostEl.textContent = host;
      head.appendChild(hostEl);
    }

    node.appendChild(head);

    const title = document.createElement("div");
    title.className = "source-teaser-title";
    title.textContent = getSourceTitle(src, Number.isFinite(number) ? "Source " + number : getSourcePillLabel(src));
    node.appendChild(title);

    const snippet = src && (src.snippet || src.text);
    if (snippet) {
      const body = document.createElement("div");
      body.className = "source-teaser-snippet";
      body.textContent = String(snippet);
      node.appendChild(body);
    }
  }

  // One pill, several sources: the teaser is where they are all named.
  function fillGroup(node, entries) {
    node.innerHTML = "";
    const head = document.createElement("div");
    head.className = "source-teaser-head";
    head.textContent = `${entries.length} sources`;
    node.appendChild(head);

    const list = document.createElement("ol");
    list.className = "source-teaser-list";
    entries.forEach(entry => {
      const src = entry.src;
      const item = document.createElement("li");
      item.className = "source-teaser-item";
      const meta = document.createElement("div");
      meta.className = "source-teaser-item-head";
      if (entry.number) {
        const index = document.createElement("span");
        index.className = "source-teaser-index";
        index.textContent = String(entry.number);
        meta.appendChild(index);
      }
      const label = getSourcePillLabel(src, entry.token);
      const icon = createSourceRefIcon(src);
      icon.classList.add("source-teaser-favicon");
      meta.appendChild(icon);
      const hostEl = document.createElement("span");
      hostEl.className = "source-teaser-host";
      hostEl.textContent = label;
      meta.appendChild(hostEl);
      item.appendChild(meta);
      const title = document.createElement("div");
      title.className = "source-teaser-title is-single-line";
      title.textContent = getSourceTitle(src, label);
      item.appendChild(title);
      list.appendChild(item);
    });
    node.appendChild(list);
  }

  function place(node, target) {
    const rect = target.getBoundingClientRect();
    node.style.visibility = "hidden";
    node.hidden = false;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const margin = 8;

    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));

    // Above the citation by default; below it when the top of the viewport
    // is closer than the popup is tall.
    let top = rect.top - height - 8;
    node.classList.toggle("is-below", top < margin);
    if (top < margin) top = rect.bottom + 8;

    node.style.left = Math.round(left + window.scrollX) + "px";
    node.style.top = Math.round(top + window.scrollY) + "px";
    node.style.visibility = "";
  }

  function show(target) {
    if (target.classList.contains('agent-correction')) { hide(); return; }
    const number = parseInt(target.dataset.sourceNumber || "", 10);
    // A pill that carries its own source needs no number (the sources of a
    // step in the Agent's activity, agent-activity.js).
    const own = Object.prototype.hasOwnProperty.call(target, 'sourceData');
    if (!Number.isFinite(number) && !own) return;
    const src = own ? target.sourceData : lookup(number);
    if (!src) { hide(); return; }

    // Also repair restored/legacy refs whose HTML still carries a title.
    target.removeAttribute('title');

    window.clearTimeout(hideTimer);
    hideTimer = null;
    if (anchor && anchor !== target) unlinkDescription(anchor);
    anchor = target;
    const node = ensure();
    const group = (target.sourceGroup || []).filter(entry => entry && entry.src);
    if (group.length > 1) fillGroup(node, group);
    else fill(node, src, number);
    const descriptions = new Set((target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
    descriptions.add(node.id);
    target.setAttribute('aria-describedby', [...descriptions].join(' '));
    place(node, target);
    node.classList.add("is-visible");
  }

  function unlinkDescription(target) {
    const descriptions = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== 'sourceTeaser');
    if (descriptions.length) target.setAttribute('aria-describedby', descriptions.join(' '));
    else target.removeAttribute('aria-describedby');
  }

  function hide() {
    if (!el) return;
    if (anchor) unlinkDescription(anchor);
    anchor = null;
    el.classList.remove("is-visible");
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (el && !el.classList.contains("is-visible")) el.hidden = true;
    }, 160);
  }

  document.addEventListener("pointerover", event => {
    const ref = event.target.closest?.(".src-ref");
    if (ref) {
      if (ref !== anchor) show(ref);
      return;
    }
    if (anchor && !event.target.closest?.("#sourceTeaser")) hide();
  });

  document.addEventListener("pointerdown", () => hide());
  document.addEventListener('focusin', event => {
    const ref = event.target.closest?.('.src-ref');
    if (ref) show(ref);
  });
  document.addEventListener('focusout', event => {
    if (anchor === event.target) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && anchor) hide();
  });
  window.addEventListener("scroll", () => { if (anchor) hide(); }, { passive: true });
  window.addEventListener("resize", () => { if (anchor) hide(); });

  return { hide };
})();

// ---- Every source behind a pill, to open ----------------------------------
// The teaser above is a tooltip: it names, it cannot be clicked, and a phone
// never shows it. So
//   - on touch the first tap on any pill opens this list of every source
//     behind it (a single one with its excerpt), each one a link;
//   - with a mouse or the keyboard a grouped pill opens the same list at the
//     pill; a single pill still opens its source, the teaser previews it.
// On a phone it is a sheet of App.popover (grip, finger, focus); in a
// narrow window above a phone's width a card in the middle of the screen
// over the scrim, like the sentence card (the same backdrop, so the page
// behind holds still: foundation.css); elsewhere a popover at the pill. It
// is one of App.popover's layers: opening another closes it; Escape, a tap
// beside it or the cross close it, and focus goes back to the pill.
// openList: every source of an answer in the same sheet (Sources under an
// answer on a phone).
const sourceSheet = (function () {
  let root = null;
  let backdrop = null;
  let opener = null;
  let modal = false;
  let sheet = false;
  let lastPointer = "";

  const phone = () => Boolean(window.matchMedia?.("(max-width: 768px)").matches);
  const sheetPhone = () => Boolean(window.App?.popover?.phone?.());

  function ensure() {
    if (root?.isConnected) return root;
    backdrop = document.createElement("div");
    backdrop.className = "claim-sheet-backdrop source-sheet-backdrop";
    backdrop.hidden = true;
    backdrop.addEventListener("click", () => close());
    root = document.createElement("div");
    root.id = "sourceSheet";
    root.className = "source-sheet";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-labelledby", "sourceSheetTitle");
    root.hidden = true;
    root.addEventListener("keydown", onKeyDown);
    // A source chosen opens in its own tab; the list has done its job.
    root.addEventListener("click", event => {
      if (event.target.closest?.(".source-sheet-link")) close({ restoreFocus: false });
    });
    document.body.append(backdrop, root);
    window.App?.popover?.register(root, { close: () => close({ restoreFocus: false }) });
    return root;
  }

  // A pill inside an open dialog (the answer reader is a modal <dialog>)
  // gets its list inside that dialog: everything outside the top dialog is
  // inert and painted under it, so a list on <body> never showed there.
  // Elsewhere the list lives on <body>.
  function hostFor(ref) {
    return ref.closest?.("dialog[open]") || document.body;
  }
  function inDialog() {
    return root?.parentElement?.localName === "dialog";
  }

  function entriesOf(ref) {
    const group = (ref.sourceGroup || []).filter(entry => entry && entry.src);
    if (group.length) return group;
    const src = Object.prototype.hasOwnProperty.call(ref, "sourceData") ? ref.sourceData : null;
    const number = sourceNumberFromToken(ref.dataset.sourceNumber);
    return src ? [{ src, number, token: String(number || "") }] : [];
  }

  function item(entry, single) {
    const li = document.createElement("li");
    li.className = "source-sheet-item";
    const href = getSafeSourceHref(entry.src);
    const box = document.createElement(href ? "a" : "div");
    box.className = href ? "source-sheet-link" : "source-sheet-entry";
    if (href) {
      box.href = href;
      box.target = "_blank";
      box.rel = "noopener noreferrer";
    }
    const label = getSourcePillLabel(entry.src, entry.token);
    const meta = document.createElement("span");
    meta.className = "source-sheet-meta";
    const icon = createSourceRefIcon(entry.src);
    icon.classList.add("source-sheet-icon");
    const host = document.createElement("span");
    host.className = "source-sheet-host";
    host.textContent = label;
    meta.append(icon, host);
    const title = document.createElement("span");
    title.className = "source-sheet-name";
    title.textContent = getSourceTitle(entry.src, label);
    box.append(meta, title);
    const snippet = single && (entry.src.snippet || entry.src.text);
    if (snippet) {
      const text = document.createElement("span");
      text.className = "source-sheet-snippet";
      text.textContent = String(snippet);
      box.append(text);
    }
    li.append(box);
    return li;
  }

  function focusables() {
    return root ? Array.from(root.querySelectorAll(".source-sheet-close, .source-sheet-link")) : [];
  }

  function place(ref) {
    root.style.left = root.style.top = root.style.width = "";
    // In a dialog the list stands in the window's frame (the dialog does
    // not scroll with the page); on the page it moves with the page.
    const fixed = inDialog() && !modal;
    root.style.position = fixed ? "fixed" : "";
    if (modal) return;
    const rect = ref.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    root.style.width = width + "px";
    const scrollX = fixed ? 0 : window.scrollX, scrollY = fixed ? 0 : window.scrollY;
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
    root.style.left = Math.round(left + scrollX) + "px";
    const height = root.offsetHeight;
    const below = rect.bottom + 8 + height <= window.innerHeight - 12 || rect.top - 8 - height < 12;
    root.style.top = Math.round((below ? rect.bottom + 8 : rect.top - 8 - height) + scrollY) + "px";
    root.style.setProperty("--popover-shift", below ? "-4px" : "4px");
    root.style.setProperty("--popover-origin-y", below ? "0%" : "100%");
  }

  function open(ref, { asModal = false } = {}) {
    return show(entriesOf(ref), ref, { asModal });
  }

  function openList(sources, { trigger = null } = {}) {
    const entries = (sources || []).filter(src => src && getSafeSourceHref(src))
      .map((src, index) => ({ src, number: index + 1, token: String(index + 1) }));
    return show(entries, trigger, { asModal: false, all: true });
  }

  function show(entries, ref, { asModal = false, all = false } = {}) {
    if (!entries.length) return false;
    ensure();
    if (!root.hidden) close({ restoreFocus: false });
    const host = (ref && hostFor(ref)) || document.body;
    if (root.parentElement !== host) host.append(backdrop, root);
    sourceTeaser.hide();
    opener = ref;
    sheet = !asModal && sheetPhone();
    modal = asModal;
    root.replaceChildren();
    const head = document.createElement("div");
    head.className = "source-sheet-head";
    const heading = document.createElement("span");
    heading.id = "sourceSheetTitle";
    heading.className = "source-sheet-heading";
    heading.textContent = all ? "Sources" : entries.length > 1 ? `${entries.length} sources` : "Source";
    const cross = document.createElement("button");
    cross.type = "button";
    cross.className = "close-button source-sheet-close";
    cross.setAttribute("aria-label", "Close sources");
    cross.innerHTML = window.App?.closeIcon?.() || "";
    cross.addEventListener("click", () => close());
    head.append(heading, cross);
    const list = document.createElement("ul");
    list.className = "source-sheet-list";
    entries.forEach(entry => list.append(item(entry, entries.length === 1)));
    root.append(head, list);
    root.classList.toggle("is-modal", modal);
    if (modal) root.setAttribute("aria-modal", "true");
    else root.removeAttribute("aria-modal");
    window.App?.popover?.opened(root, { trigger: modal ? null : ref });
    root.hidden = false;
    window.App?.motion?.resume?.(backdrop);
    backdrop.hidden = !modal;
    ref?.setAttribute("aria-expanded", "true");
    // A sheet takes the focus itself (popover.js); a tap beside it lands on
    // its scrim.
    if (sheet) return true;
    if (ref) place(ref);
    // In a card over the page the cross takes focus (like the sentence
    // card); at the pill the first source does, as in a menu.
    (modal ? cross : root.querySelector(".source-sheet-link") || cross).focus({ preventScroll: true });
    setTimeout(() => document.addEventListener("pointerdown", onOutside, true), 0);
    return true;
  }

  function close({ restoreFocus = true } = {}) {
    if (!root || root.hidden) return;
    window.App?.popover?.closed(root);
    root.hidden = true;
    if (backdrop && !backdrop.hidden) {
      window.App?.motion?.hold?.(backdrop);
      backdrop.hidden = true;
    }
    document.removeEventListener("pointerdown", onOutside, true);
    const back = opener;
    opener = null;
    back?.removeAttribute("aria-expanded");
    if (restoreFocus && back?.isConnected) back.focus({ preventScroll: true });
  }

  function onOutside(event) {
    if (!root || root.hidden || modal) return;
    if (root.contains(event.target) || event.target === opener || opener?.contains(event.target)) return;
    close({ restoreFocus: false });
  }

  function onKeyDown(event) {
    if (event.defaultPrevented || event.isComposing) return;
    const items = focusables();
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") {
      // The card keeps the focus inside, a sheet too (popover.js); at the
      // pill Tab moves on and closes.
      if (sheet) return;
      if (!modal) { close({ restoreFocus: false }); return; }
      event.preventDefault();
      items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
    }
  }

  document.addEventListener("pointerdown", event => { lastPointer = event.pointerType || ""; }, true);
  document.addEventListener("keydown", () => { lastPointer = ""; }, true);
  // A pill is one line high, so the words, links and marks of the lines
  // beside it keep theirs (source-pill.css). A finger that lands on plain
  // words just above or below it still means it: 44 px around its middle.
  function pillNear(event) {
    const target = event.target;
    if (!(target instanceof Element) || target.closest("a, button, input, textarea, select, summary, [role='button'], [tabindex]")) return null;
    const scope = target.closest(".consensus-answer-body, .markdown-content, .answer-reader-answer, #modelAnswerReader");
    if (!scope) return null;
    let best = null, distance = Infinity;
    for (const pill of scope.querySelectorAll(".src-ref")) {
      const rect = pill.getBoundingClientRect();
      if (!rect.width) continue;
      const middle = rect.top + rect.height / 2;
      const reach = Math.max(0, (44 - rect.width) / 2);
      if (event.clientX < rect.left - reach || event.clientX > rect.right + reach) continue;
      const away = Math.abs(event.clientY - middle);
      if (away <= 22 && away < distance) { best = pill; distance = away; }
    }
    return best;
  }

  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const touch = lastPointer === "touch" || lastPointer === "pen";
    const ref = event.target.closest?.(".src-ref") || (touch ? pillNear(event) : null);
    if (!ref || ref.classList.contains('agent-correction')) return;
    const group = (ref.sourceGroup || []).filter(entry => entry && entry.src);
    if (!touch && group.length < 2) return;
    if (open(ref, { asModal: touch && phone() && !sheetPhone() })) event.preventDefault();
  });
  window.addEventListener("resize", () => { if (root && !root.hidden && !modal) close({ restoreFocus: false }); });

  // In the answer reader the list lives in the reader's <dialog> and goes
  // with it. Android's back (a cancel on the dialog) and Escape close the
  // top layer first, the list; when the reader closes anyway (its cross, a
  // back the browser does not let us hold, a layout change that closes or
  // re-opens the dialog), the list closes with it. A list left open in a
  // closed dialog kept its backdrop, and the backdrop held the page still
  // (foundation.css).
  const inHost = event => Boolean(root && !root.hidden && event.target === root.parentElement);
  document.addEventListener("cancel", event => {
    if (!inHost(event) || !event.cancelable) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, true);
  document.addEventListener("close", event => {
    if (!inHost(event)) return;
    const active = document.activeElement;
    const lost = !active || active === document.body || root.contains(active);
    const back = opener;
    close({ restoreFocus: false });
    // The reader gives focus back to its own control when it closes; only a
    // focus the closing left nowhere goes to the pill, if it is still shown.
    if (lost && back?.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
  }, true);

  return { open, openList, close, isOpen: () => Boolean(root && !root.hidden) };
})();

window.mergeEvidenceSources = mergeEvidenceSources;
window.rewriteSourceTags = rewriteSourceTags;
window.registerResponseSources = registerResponseSources;
window.prepareResponseSources = prepareResponseSources;
window.renderModelResponseWithSources = renderModelResponseWithSources;
window.App.sourceTeaser = sourceTeaser;
window.App.sourceSheet = sourceSheet;
// The display text "domain +2" is neither a list of sites nor a citation.
window.App.sourceRefs = Object.freeze({ plainText: sourceRefPlainText, urls: sourceRefUrls, stack: sourceSiteStack });
