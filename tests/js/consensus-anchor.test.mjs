/**
 * consensus-anchor.js -- deterministic text anchoring for the claim markers.
 *
 * This is the module the claim ledger stands on: an anchor that misses its
 * passage means a highlighted sentence lands in the wrong place, or nowhere.
 * It is pure text/DOM work with no network, so it can be exercised directly.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// The real caller passes the markdown stripper; the anchoring logic under test
// only needs it to be a function that returns plain text.
const stripMarkdown = (value) =>
  String(value || "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/[*_`]/g, "");

function boot(extraScripts = []) {
  const { window, document } = loadScripts([
    "static/js/consensus-anchor.js",
    ...extraScripts
  ]);
  return { window, document, anchor: window.App.consensusAnchor.create(stripMarkdown) };
}

describe("consensusAnchor.normalizeForSearch", () => {
  let anchor;
  beforeEach(() => {
    anchor = boot().anchor;
  });

  it("folds case, curly quotes and runs of whitespace", () => {
    expect(anchor.normalizeForSearch('  The  “Tower”\n is\t330 m  ')).toBe(
      'the "tower" is 330 m'
    );
  });

  it("treats every quote flavour as the same character", () => {
    const variants = ['„x"', "‘x’", "«x»", '"x"'];
    const normalized = variants.map((v) => anchor.normalizeForSearch(v));

    expect(new Set(normalized).size).toBe(1);
  });

  it("survives null and undefined", () => {
    expect(anchor.normalizeForSearch(null)).toBe("");
    expect(anchor.normalizeForSearch(undefined)).toBe("");
  });
});

describe("consensusAnchor.findRangesInText", () => {
  let anchor;
  beforeEach(() => {
    anchor = boot().anchor;
  });

  it("maps a normalized needle back onto the raw offsets", () => {
    const raw = "The  tower   is 330 m tall.";
    const needle = anchor.normalizeForSearch("tower is 330 m");

    const range = anchor.findRangeInText(raw, needle);

    expect(raw.slice(range.start, range.end)).toBe("tower   is 330 m");
  });

  it.each([
    ["İstanbul", "İstanbul"],
    ["ΟΔΟΣ", "ΟΔΟΣ"],
    ["𐐀 test", "𐐀 test"],
    ["İ İ İstanbul: son", "son"],
    ["😀 İ ‘İklim’ değişiyor.", '‘İklim’ değişiyor.'],
  ])("keeps valid DOM offsets after Unicode case expansion: %s", (raw, quote) => {
    const { document, anchor } = boot();
    const node = document.createTextNode(raw);
    const found = anchor.findRangeInTextNode(node, anchor.normalizeForSearch(quote));
    expect(found).toEqual({ start: raw.indexOf(quote), end: raw.indexOf(quote) + quote.length });
    const range = document.createRange();
    range.setStart(node, found.start);
    range.setEnd(node, found.end);
    expect(range.toString()).toBe(quote);
  });

  it("finds every non-overlapping occurrence", () => {
    const raw = "yes and yes and yes";

    const ranges = anchor.findRangesInText(raw, "yes");

    expect(ranges).toHaveLength(3);
    expect(ranges.map((r) => raw.slice(r.start, r.end))).toEqual([
      "yes",
      "yes",
      "yes",
    ]);
  });

  it("returns nothing for an empty needle instead of matching everywhere", () => {
    expect(anchor.findRangesInText("any text", "")).toEqual([]);
    expect(anchor.findRangeInText("any text", "")).toBeNull();
  });

  it("returns null when the passage is not there", () => {
    expect(anchor.findRangeInText("one two three", "four")).toBeNull();
  });

  it("matches across a line break, because the source wrapped mid-sentence", () => {
    const raw = "the tower is\n330 m tall";

    const range = anchor.findRangeInText(raw, "tower is 330 m");

    expect(range).not.toBeNull();
    expect(raw.slice(range.start, range.end)).toBe("tower is\n330 m");
  });
});

describe("consensusAnchor.searchVariants", () => {
  let anchor;
  beforeEach(() => {
    anchor = boot().anchor;
  });

  it("offers a tag-free variant, because the rendered DOM has no [S1]", () => {
    const variants = anchor.searchVariants("The tower is 330 m tall.[S1]");

    expect(variants.some((v) => v.includes("[s1]"))).toBe(true);
    expect(variants).toContain("the tower is 330 m tall.");
  });

  it("pulls the punctuation back to the word when the tag is dropped", () => {
    // Old bookmarks render as "statement[S1]." -- the space left behind by the
    // removed tag must not survive, or the anchor misses again.
    const variants = anchor.searchVariants("A statement [S1].");

    expect(variants).toContain("a statement.");
  });

  it("ranks full passages ahead of the eight-word fallbacks", () => {
    const long = "one two three four five six seven eight nine ten";

    const variants = anchor.searchVariants(long);
    const full = variants.indexOf(long);
    const short = variants.indexOf("one two three four five six seven eight");

    expect(full).toBeGreaterThanOrEqual(0);
    expect(short).toBeGreaterThan(full);
  });

  it("does not shorten a passage that is already short", () => {
    expect(anchor.searchVariants("one two three")).toEqual(["one two three"]);
  });

  it("strips leading and trailing ellipses from a clipped quote", () => {
    expect(anchor.searchVariants("…the middle of a sentence…")).toContain(
      "the middle of a sentence"
    );
  });

  it("emits no duplicates when markup makes the variants identical", () => {
    const variants = anchor.searchVariants("plain sentence");

    expect(new Set(variants).size).toBe(variants.length);
  });
});

describe("consensusAnchor.locateAnchor", () => {
  it("finds the passage inside a rendered answer and skips the source chips", () => {
    const { window, document, anchor } = boot();
    const root = document.createElement("div");
    root.innerHTML =
      "<p>The tower is 330 m tall<sup class=\"src-ref\">1</sup> today.</p>" +
      "<p>Unrelated paragraph.</p>";
    document.body.appendChild(root);

    const hit = anchor.locateAnchor(root, "The tower is 330 m tall today.");

    expect(hit).not.toBeNull();
    // The "1" of the source chip is not part of the flat view, so the anchor
    // matches straight across it -- that is the whole point of MARK_SKIP_SELECTOR.
    expect(hit.flat).toBe("The tower is 330 m tall today.");
    expect(hit.flat.slice(hit.start, hit.end)).toBe(
      "The tower is 330 m tall today."
    );
    expect(hit.block.tagName).toBe("P");
    expect(window.App.consensusAnchor).toBeDefined();
  });

  it("finds a sentence whose formula is already rendered by KaTeX", () => {
    // The stored anchor carries the LaTeX SOURCE, the answer shows a .katex
    // block whose text the flat view skips. Without a formula-free variant
    // such a claim can never be marked -- it lands in the Key claims list
    // with its raw LaTeX on display.
    const { document, anchor } = boot(["static/js/math-render.js"]);
    const root = document.createElement("div");
    root.innerHTML =
      "<p>Der Zuwachs betraegt <span class=\"katex\">17,5 %</span> gegenueber Q1.</p>";
    document.body.appendChild(root);

    const hit = anchor.locateAnchor(
      root,
      String.raw`Der Zuwachs betraegt \(17{,}5\%\) gegenueber Q1.`
    );

    expect(hit).not.toBeNull();
    expect(hit.flat.slice(hit.start, hit.end)).toBe(
      "Der Zuwachs betraegt  gegenueber Q1."
    );
  });

  it("returns null rather than guessing when the passage is absent", () => {
    const { document, anchor } = boot();
    const root = document.createElement("div");
    root.innerHTML = "<p>Nothing relevant here.</p>";
    document.body.appendChild(root);

    expect(anchor.locateAnchor(root, "A claim that was never made.")).toBeNull();
  });

  // The server counts anchor_occurrence over whole equal sentences
  // (consensus_engine._sentence_reference). A sentence that merely contains
  // the anchor is not one of them; counting it put the mark on the sentence
  // before.
  function answer(html) {
    const { document, anchor } = boot();
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.appendChild(root);
    const marked = (hit) => {
      const bounds = anchor.sentenceBounds(hit.flat, hit.start, hit.end, hit.breaks);
      return hit.flat.slice(bounds.start, bounds.end);
    };
    return { root, anchor, marked };
  }

  it("counts whole sentences for the occurrence, not one that contains the anchor", () => {
    const { root, anchor } = answer(
      "<p>In short, the tower is 330 m tall. The tower is 330 m tall.</p>"
    );

    const hit = anchor.locateAnchor(root, "The tower is 330 m tall.", 0);

    expect(hit.start).toBe(hit.flat.indexOf("The tower"));
  });

  it("finds the second whole sentence past one that only contains it", () => {
    const { root, anchor } = answer(
      "<p>The tower is 330 m tall. In short, the tower is 330 m tall. The tower is 330 m tall.</p>"
    );

    const hit = anchor.locateAnchor(root, "The tower is 330 m tall.", 1);

    expect(hit.start).toBe(hit.flat.lastIndexOf("The tower"));
  });

  // marked writes "\n" between blocks, also inside a list item or a quote
  // around its paragraph, and a list item holds its sublist. A block around
  // other blocks counts only its own text: else every sentence inside was
  // found twice and anchor_occurrence 1 named the first one again.
  it.each([
    ["paragraphs", '<p id="first">The tower is 330 m tall.</p>\n<p>Paris is the capital.</p>\n<p id="second">The tower is 330 m tall.</p>\n'],
    ["a quote", '<blockquote>\n<p id="first">The tower is 330 m tall.</p>\n</blockquote>\n<p id="second">The tower is 330 m tall.</p>\n'],
    ["a sublist", '<ul>\n<li id="first">The tower is 330 m tall.\n<ul>\n<li id="second">The tower is 330 m tall.</li>\n</ul>\n</li>\n</ul>\n'],
    ["a loose list", '<ul>\n<li>\n<p id="first">The tower is 330 m tall.</p>\n</li>\n<li>\n<p id="second">The tower is 330 m tall.</p>\n</li>\n</ul>\n'],
  ])("finds each of two equal sentences in its own block across %s", (_kind, html) => {
    const { root, anchor } = answer(html);

    for (const [occurrence, id] of [[0, "first"], [1, "second"]]) {
      const hit = anchor.locateAnchor(root, "The tower is 330 m tall.", occurrence);
      const block = root.querySelector(`#${id}`);
      expect(hit.block).toBe(block);
      expect(hit.slices.every((slice) => block.contains(slice.node))).toBe(true);
      expect(hit.flat.slice(hit.start, hit.end)).toBe("The tower is 330 m tall.");
    }
  });

  it("keeps the first hit for an old anchor without a sentence reference", () => {
    const { root, anchor } = answer(
      "<p>In short, the tower is 330 m tall. The tower is 330 m tall.</p>"
    );

    const hit = anchor.locateAnchor(root, "The tower is 330 m tall.");

    expect(hit.start).toBe(hit.flat.indexOf("the tower"));
  });

  it("marks a sentence with inline code, and only that sentence", () => {
    const { root, anchor, marked } = answer(
      "<p>The CLI is fast. <code>npm</code> installs packages quickly.</p>"
    );

    const hit = anchor.locateAnchor(root, "`npm` installs packages quickly.", 0);

    expect(hit).not.toBeNull();
    expect(marked(hit)).toBe("npm installs packages quickly.");
    // The code itself is never wrapped: it has no slice of its own.
    expect(hit.slices.map((slice) => slice.node.nodeValue)).toEqual([
      "The CLI is fast. ",
      " installs packages quickly.",
    ]);
  });

  it("tells two sentences apart that differ only in their code", () => {
    const { root, anchor } = answer(
      "<p><code>npm</code> is a tool. <code>pip</code> is a tool.</p>"
    );

    const hit = anchor.locateAnchor(root, "`pip` is a tool.", 0);

    expect(hit.flat.slice(hit.start, hit.end)).toBe("pip is a tool.");
  });

  it.each([
    ["code", "<code>useEffect</code> runs after render."],
    ["a lower-case link", '<a href="https://example.com/">iOS</a> runs on the phone.'],
    ["lower-case bold", "<strong>npm</strong> ships with Node."],
  ])("ends the sentence before one that starts with %s", (_kind, second) => {
    const { root, anchor, marked } = answer(`<p>The tower is tall. ${second}</p>`);

    const first = anchor.locateAnchor(root, "The tower is tall.", 0);

    expect(marked(first)).toBe("The tower is tall.");
    const text = root.textContent.slice("The tower is tall. ".length);
    const hit = anchor.locateAnchor(root, text, 0);
    expect(marked(hit)).toBe(text);
  });

  it("still joins a sentence that goes on in lower case after a source chip", () => {
    // [S1] sits between the full stop and the space; the server does not split
    // there when a lower-case word follows, so the chip is no boundary.
    const { root, anchor, marked } = answer(
      '<p>The tower is tall.<sup class="src-ref">1</sup> and so on, it said.</p>'
    );

    const hit = anchor.locateAnchor(root, "The tower is tall.", 0);

    expect(marked(hit)).toBe("The tower is tall. and so on, it said.");
  });
});

describe("consensusAnchor.locateAnchor where the page shows less than the Markdown", () => {
  function page(html) {
    const { document, anchor } = boot();
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.appendChild(root);
    const words = (text, occurrence = 0) => {
      const hit = anchor.locateAnchor(root, text, occurrence);
      return hit && hit.flat.slice(hit.start, hit.end);
    };
    return { anchor, root, words };
  }

  // answer-shapes.js dropTitleStop takes the stop out of the list's DOM.
  it.each([
    ["a colon in the title", "**Antrag stellen:** Die Bank zahlt bis zu 70 %."],
    ["a colon after it", "**Antrag stellen**: Die Bank zahlt bis zu 70 %."],
    ["a dash after it", "**Antrag stellen** \u2013 Die Bank zahlt bis zu 70 %."],
  ])("finds a step whose title lost %s", (_kind, source) => {
    const { words } = page("<ol><li><strong>Antrag stellen</strong> Die Bank zahlt bis zu 70 %.</li></ol>");

    expect(words(source)).toBe("Antrag stellen Die Bank zahlt bis zu 70 %.");
  });

  it("finds both sentences of one bold passage", () => {
    const { words } = page("<p><strong>Ja, das lohnt sich. Es rechnet sich bald.</strong> Danach sparst du.</p>");

    expect(words("**Ja, das lohnt sich.")).toBe("Ja, das lohnt sich.");
    expect(words("Es rechnet sich bald.**")).toBe("Es rechnet sich bald.");
  });

  it("prefers a literal sign over the reading without it", () => {
    const { words } = page("<p>Das Muster a b ist leer.</p><p>Das Muster a ~~ b ist leer.</p>");

    expect(words("Das Muster a ~~ b ist leer.")).toBe("Das Muster a ~~ b ist leer.");
  });

  it("ends a sentence at a hard line break", () => {
    const { anchor, root } = page("<p>Tarif S kostet 9 Euro<br>Tarif M kostet 19 Euro<br>Tarif L kostet 29 Euro</p>");
    const hit = anchor.locateAnchor(root, "Tarif M kostet 19 Euro", 0);
    const bounds = anchor.sentenceBounds(hit.flat, hit.start, hit.end, hit.breaks);

    expect(hit.flat.slice(bounds.start, bounds.end)).toBe("Tarif M kostet 19 Euro");
  });
});

describe("consensusAnchor.sentenceBounds", () => {
  it("does not treat currency abbreviations as sentence endings", () => {
    const { anchor } = boot();
    const text =
      "Der Umsatz stieg von 5,7 Mrd. $ in Q1 auf 6,7 Mrd. $ in Q2. Danach blieb er stabil.";
    const start = text.indexOf("$ in Q1");
    const end = text.indexOf("Mrd. $ in Q2") + "Mrd.".length;

    const bounds = anchor.sentenceBounds(text, start, end);

    expect(text.slice(bounds.start, bounds.end)).toBe(
      "Der Umsatz stieg von 5,7 Mrd. $ in Q1 auf 6,7 Mrd. $ in Q2."
    );
  });

  it("keeps a German ordinal date inside its sentence", () => {
    const { anchor } = boot();
    const text = "Die WM ist vorbei. Das Rennen ist für den 10. Oktober 2026 angesetzt. Danach folgt die Saisonpause.";
    const start = text.indexOf("Rennen");
    const bounds = anchor.sentenceBounds(text, start, start + 6);
    expect(text.slice(bounds.start, bounds.end)).toBe("Das Rennen ist für den 10. Oktober 2026 angesetzt.");
  });

  it("still recognizes a quantity abbreviation at a real sentence end", () => {
    const { anchor } = boot();
    const text = "Der Umsatz liegt bei 40 Mio. Danach steigt die Prognose weiter.";
    const start = text.indexOf("Umsatz");
    const end = text.indexOf("Mio.") + "Mio.".length;

    const bounds = anchor.sentenceBounds(text, start, end);

    expect(text.slice(bounds.start, bounds.end)).toBe(
      "Der Umsatz liegt bei 40 Mio."
    );
  });
});
