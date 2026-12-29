import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function boot() {
  return loadScripts([
    "static/vendor/marked/12.0.2/marked.min.js",
    "static/vendor/dompurify/3.5.2/dist/purify.min.js",
    "static/js/answer-shapes.js",
    "static/js/markdown-stream.js",
  ]);
}

const ANSWER = [
  "# Plan", "", "Intro paragraph with **bold** text.", "", "- first item", "- second item", "",
  "- loose item after a blank line", "", "```js", "const a = 1;", "", "const b = 2;", "```", "",
  "| A | B |", "|---|---|", "| 1 | 2 |", "", "> quoted", "> still quoted", "", "1. one", "2. two", "",
  "    indented code", "", "Closing sentence.", "",
].join("\n");

function stream(window, document, text, step) {
  const el = document.createElement("div");
  let parsed = 0;
  for (let end = step; end < text.length + step; end += step) {
    parsed += window.renderMarkdownStream(el, text.slice(0, Math.min(end, text.length)));
  }
  return { el, parsed };
}

describe("incremental streamed Markdown", () => {
  it.each([
    [[20], false, 1],
    [[7], false, 1],
    [[4, 8], false, 1],
    [[4, 2], false, 0],
    [[4, 20], true, 0],
    [[20], true, 0],
  ])(
    "warms only an unused lexer in at most two idle periods (%j ms, used by last call %s)", (times, used, expected) => {
      const idle = [];
      let calls = 0;
      const { window, document, dom } = loadScripts([
        "static/vendor/marked/12.0.2/marked.min.js",
        "static/vendor/dompurify/3.5.2/dist/purify.min.js",
        "static/js/markdown-stream.js",
      ], { body: '<div id="agentAnswerBody"></div>', before(w) {
        w.requestIdleCallback = run => { idle.push(run); };
      } });
      window.dispatchEvent(new window.Event("load"));
      const lexer = window.marked.lexer;
      window.marked.lexer = text => { calls++; return lexer(text); };
      times.forEach((time, i) => {
        if (used && i === times.length - 1) window.renderMarkdownFragment("Already here.");
        idle.shift()({ timeRemaining: () => time });
      });
      expect(idle).toHaveLength(0);
      expect(calls).toBe(expected);
      expect(document.getElementById("agentAnswerBody").childNodes.length).toBe(0);
      dom.window.close();
    });

  it("keeps a repeated paragraph when the previous tail becomes final", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    window.renderMarkdownStream(el, "Hallo");
    const first = el.firstChild;
    window.renderMarkdownStream(el, "Hallo\n\nHallo");
    expect(el.firstChild).toBe(first);
    expect([...el.querySelectorAll("p")].map(p => p.textContent)).toEqual(["Hallo", "Hallo"]);
  });

  it.each([1, 7, 30, 400])("ends identical to a full render when chunks are %i chars", step => {
    const { window, document } = boot();
    const { el } = stream(window, document, ANSWER, step);
    const full = document.createElement("div");
    window.injectMarkdown(full, ANSWER, []);
    expect(el.innerHTML).toBe(full.innerHTML);
  });

  it.each([1, 7, 400])("makes pictures with nothing but blank lines between them one group, chunks of %i chars", step => {
    const { window, document } = boot();
    const at = name => `![${name}](picture:${name})`;
    const text = `Three:\n\n${at("p1")}\n\n${at("p2")} ${at("p3")}\n\n\n${at("p4")}\n\nWords.\n\n${at("p5")}\n\nThe end.\n`;
    const groups = root => [...root.querySelectorAll(".md-picture-line")].map(line => [...line.querySelectorAll(".md-picture")].map(one => one.dataset.picture));
    const live = document.createElement("div");
    // Never a first picture alone that has to make room for the next.
    for (let end = step; end < text.length + step; end += step) {
      window.renderMarkdownStream(live, text.slice(0, end));
      expect([0, 4]).toContain((groups(live)[0] || []).length);
    }
    const full = document.createElement("div");
    window.injectMarkdown(full, text, []);
    expect(groups(live)).toEqual([["p1", "p2", "p3", "p4"], ["p5"]]);
    expect(live.innerHTML).toBe(full.innerHTML);
  });

  it("parses each finished block once, so work stays linear in the answer length", () => {
    const { window, document } = boot();
    const long = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} with a few words of content.`).join("\n\n") + "\n";
    const { parsed } = stream(window, document, long, 30);
    // Quadratic re-parsing would be ~length^2 / (2 * step), about 1.3M chars here.
    expect(parsed).toBeLessThan(long.length * 5);
  });

  it("sanitizes unseen blocks together while preserving the visible paragraph", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    window.renderMarkdownStream(el, "Already here.");
    const first = el.firstElementChild;
    const sanitize = window.DOMPurify.sanitize;
    let calls = 0;
    window.DOMPurify.sanitize = (...args) => { calls++; return sanitize(...args); };
    const text = "Already here.\n\n" + "A paragraph with **content**.\n\n".repeat(75) + "End.\n";
    window.renderMarkdownStream(el, text);
    expect(el.firstElementChild).toBe(first);
    expect(el.querySelectorAll("strong")).toHaveLength(75);
    expect(calls).toBe(3); // visible paragraph, backlog, open tail
    const full = document.createElement("div");
    window.injectMarkdown(full, text, []);
    expect(el.innerHTML).toBe(full.innerHTML);
  });

  it("adds plain words to the last list item without parsing the preceding items again", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const prefix = "1. **Start.** Find the ticket.\n2. **Continue.** Check";
    window.renderMarkdownStream(el, prefix);
    const text = el.querySelector("li:last-child").lastChild;
    const before = el._markdownWrites;
    for (const tail of [" the", " the frühere", " the frühere Verbindung 2"]) {
      expect(window.renderMarkdownStream(el, prefix + tail)).toBe(0);
      expect(el.querySelector("li:last-child").lastChild).toBe(text);
      const expected = document.createElement("div");
      window.renderMarkdownStream(expected, prefix + tail);
      expect(el.innerHTML).toBe(expected.innerHTML);
    }
    expect(el._markdownWrites).toBe(before + 3);
    const more = prefix + " the frühere Verbindung 2. [Read more](https://example.org).\n3. **End.** Done.";
    expect(window.renderMarkdownStream(el, more)).toBeGreaterThan(0);
    expect(el.querySelector("a").textContent).toBe("Read more");
    expect(el.querySelectorAll("li")).toHaveLength(3);
  });

  it.each(["", "Hier sind die Möglichkeiten.\n\n"])("keeps earlier bullets out of the parser after %j", lead => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const intro = lead + Array.from({ length: 80 }, (_, i) => `- **Route ${i}** durch die Stadt.`).join("\n");
    window.renderMarkdownStream(el, intro);
    const first = el.querySelector("strong");
    let text = intro;
    for (const extra of ["\n- Nächste", " Möglichkeit.", "\n- **Abfahrt", "** um", " fünf.", "\n- Rückfahrt\n- Ende"]) {
      text += extra;
      const parsed = window.renderMarkdownStream(el, text);
      expect(parsed).toBeLessThan(80);
      expect(el.querySelector("strong")).toBe(first);
      const fresh = document.createElement("div");
      window.renderMarkdownStream(fresh, text);
      expect(el.innerHTML).toBe(fresh.innerHTML);
    }
    const writes = el._markdownWrites;
    expect(window.renderMarkdownStream(el, text)).toBe(0);
    expect(el._markdownWrites).toBe(writes);
  });

  it("reuses numbered steps through split markers without restarting their counter", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    let text = Array.from({ length: 60 }, (_, i) => `${i + 5}. **Step ${i + 5}.** Take the train.\n`).join("");
    window.renderMarkdownStream(el, text);
    const first = el.querySelector("li");
    for (const extra of ["65.", " **", "Next", " stop.**", " Get off here.\n", "66. **Arrival.** Walk home.\n"]) {
      text += extra;
      expect(window.renderMarkdownStream(el, text)).toBeLessThan(80);
      expect(el.querySelector("li")).toBe(first);
      const fresh = document.createElement("div");
      window.renderMarkdownStream(fresh, text);
      expect(el.innerHTML).toBe(fresh.innerHTML);
    }
    expect(el.querySelector("ol.md-steps").start).toBe(5);
  });

  it.each([
    ["- One\n- Two", "\n\n- Three"],
    ["- One\n\n- Two\n- Three\n- ", "Four"],
    ["- One\n- Two", "\n  - Three"],
    ["- One\n- Two", "\n* Other list"],
    ["- One\n- Two", "\n- [ ] Three"],
    ["- One\n- Two", "\n- [Link](https://example.org)"],
    ["- One\n- Two", "\n- العربية"],
    ["- One\n- Two", "\n- <img src='https://example.org/a'>"],
    ["- One\n- Two", "\n\nNext paragraph"],
    ["1. **One** here\n2. **Two** there", "\n3. Three"],
    ["1. **One.** Here\n2. **Two** there", "\n3. **Three**"],
    ["1. **One.** Here\n2. **Two.**", "\n3. **Three**"],
    ["1. **One.** Here\n2. **Two.** There", "\n3. **Three** und weiter\n4. **Four**"],
    ["1. First\n2. Second", "\n3) Third"],
    ["1. First\n2. Second", "\n3. Third\n\nParagraph"],
    ["Ein [Link", " mit Titel](https://example.org)"],
    ["www.example.org", " and here."],
    ["An **open", " mark."],
  ])("matches a fresh render across a change of structure in %s + %s", (before, extra) => {
    const { window, document } = boot();
    const el = document.createElement("div"), fresh = document.createElement("div");
    window.renderMarkdownStream(el, before);
    window.renderMarkdownStream(el, before + extra);
    window.renderMarkdownStream(fresh, before + extra);
    expect(el.innerHTML).toBe(fresh.innerHTML);
  });

  it("rechecks markup, unfinished marks and arbitrary decorators on list growth", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const decorate = root => root.querySelector("li").setAttribute("title", root.textContent.trim());
    window.renderMarkdownStream(el, "- One", { decorate });
    window.renderMarkdownStream(el, "- One word", { decorate });
    expect(el.querySelector("li").title).toBe("One word");
    for (const [before, after] of [
      ["- One", " <img src='https://example.org/a'>"],
      ["- **One", " two"],
      ["- One [a link", " in brackets"],
      ["- One", " [two](https://example.org)"],
      ["- One", "\n- Two"],
      ["- [ ] Buy", " the tickets"],
    ]) {
      window.renderMarkdownStream(el, before);
      window.renderMarkdownStream(el, before + after);
      const expected = document.createElement("div");
      window.renderMarkdownStream(expected, before + after);
      expect(el.innerHTML).toBe(expected.innerHTML);
      expect(el.querySelector("img")).toBeNull();
    }
  });

  it.each(["```", "~~~"])("extends literal code in %s without reparsing or replacing the selection", fence => {
    const { window, document } = boot();
    const el = document.createElement("div");
    document.body.append(el);
    let text = fence + "js\nconst name = 'Zürich';";
    window.renderMarkdownStream(el, text);
    const code = el.querySelector("code").firstChild;
    const selection = window.getSelection();
    selection.setBaseAndExtent(code, 6, code, 10);
    for (const extra of ["\n", "\n\n", "  const x = ", "'<img src=x>';", "\n", "a & b", "\n"]) {
      text += extra;
      expect(window.renderMarkdownStream(el, text)).toBe(0);
      expect(el.querySelector("code").firstChild).toBe(code);
      expect(selection.toString()).toBe("name");
      expect(el.querySelector("img")).toBeNull();
      const fresh = document.createElement("div");
      window.renderMarkdownStream(fresh, text);
      expect(el.innerHTML).toBe(fresh.innerHTML);
    }
    text += fence + "\n\nEnd";
    expect(window.renderMarkdownStream(el, text)).toBeGreaterThan(0);
    expect(el.querySelector("p").textContent).toBe("End");
  });

  it("shows an opened bold span as bold before its closing asterisks arrive", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    window.renderMarkdownStream(el, "**Send it, after two");
    expect(el.textContent).not.toContain("*");
    expect(el.querySelector("strong")?.textContent).toBe("Send it, after two");
    window.renderMarkdownStream(el, "**Send it, after two fixes.** Then **");
    expect(el.textContent).not.toContain("*");
    window.renderMarkdownStream(el, "```\nconst a = 2 ** 3;");
    expect(el.textContent).toContain("2 ** 3");
  });

  it("keeps finished nodes stable and starts over when the text does not just grow", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    window.renderMarkdownStream(el, "First block.\n\nSecond");
    window.renderMarkdownStream(el, "First block.\n\nSecond block.\n\nThird");
    const first = el.firstElementChild;
    window.renderMarkdownStream(el, "First block.\n\nSecond block.\n\nThird block.\n");
    expect(el.firstElementChild).toBe(first);
    window.renderMarkdownStream(el, "Replaced text.");
    expect(el.textContent.trim()).toBe("Replaced text.");
    // Someone else writing into the element invalidates the reuse.
    el.innerHTML = "<p>foreign</p>";
    window.renderMarkdownStream(el, "Replaced text. More.");
    expect(el.textContent).not.toContain("foreign");
  });

  it("sanitizes streamed blocks like a full render", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    window.renderMarkdownStream(el, "Text ![x](https://evil.example/p) <img src=//evil.example/a>\n\nNext");
    expect(el.querySelector("img")).toBeNull();
    expect(el.innerHTML).not.toContain("evil.example");
  });

  it("gives each streamed block its final inline form before it is shown", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const decorate = holder => holder.querySelectorAll("a").forEach(link => link.classList.add("decorated"));
    window.renderMarkdownStream(el, "See [one](https://a.example/).\n\nAnd [two](https://b.example/", { decorate });
    window.renderMarkdownStream(el, "See [one](https://a.example/).\n\nAnd [two](https://b.example/).\n\nMore\n", { decorate });
    window.renderMarkdownStream(el, "See [one](https://a.example/).\n\nAnd [two](https://b.example/).\n\nMore text", { decorate });
    expect(el.querySelectorAll("a")).toHaveLength(2);
    expect([...el.querySelectorAll("a")].every(link => link.classList.contains("decorated"))).toBe(true);
  });

  it("keeps the growing block's nodes, a link in it and a selection in it while it streams", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    document.body.append(el);
    const text = "See [the pricing page](https://a.example/p) for the plan that suits a team of five, and more words follow here.";
    window.renderMarkdownStream(el, text.slice(0, 60));
    const paragraph = el.querySelector("p");
    const link = el.querySelector("a");
    const words = link.nextSibling;
    expect(words.nodeType).toBe(window.Node.TEXT_NODE);
    const selection = window.getSelection();
    selection.setBaseAndExtent(link.firstChild, 4, words, 5);
    const chosen = selection.toString();
    for (let end = 61; end <= text.length; end += 3) window.renderMarkdownStream(el, text.slice(0, end));
    window.renderMarkdownStream(el, text);
    // Rebuilding the block for every chunk dropped the link under the finger
    // and the selection with it.
    expect(el.querySelector("p")).toBe(paragraph);
    expect(el.querySelector("a")).toBe(link);
    expect(link.nextSibling).toBe(words);
    expect(selection.toString()).toBe(chosen);
    expect(el.textContent.trim()).toBe(text.replace("[the pricing page](https://a.example/p)", "the pricing page"));
  });

  it("shows a table that is still streaming as quiet rows, and the table only once it is complete", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const head = "Intro.\n\n| Plan | Typical cost | Funding |\n|---|---|---|\n";
    window.renderMarkdownStream(el, `${head}| Small | 20 | none |\n| Lar`);
    // A table growing row by row changed its column widths with every row,
    // so its header slid sideways under the reader's eye.
    expect(el.querySelector("table")).toBeNull();
    const pending = el.querySelector(".stream-table-pending");
    expect(pending.getAttribute("aria-hidden")).toBe("true");
    expect(pending.querySelectorAll(".skeleton")).toHaveLength(3);
    window.renderMarkdownStream(el, `${head}| Small | 20 | none |\n| Large | 3,000 | grants |\n`);
    expect(el.querySelector(".stream-table-pending")).toBe(pending);
    expect(pending.querySelectorAll(".skeleton")).toHaveLength(3);
    window.renderMarkdownStream(el, `${head}| Small | 20 | none |\n| Large | 3,000 | grants |\n\nAfter the table.\n`);
    expect(el.querySelector(".stream-table-pending")).toBeNull();
    expect(el.querySelectorAll("table tbody tr")).toHaveLength(2);
    // A pipe inside code is no table.
    const code = document.createElement("div");
    window.renderMarkdownStream(code, "```\n| not | a table |\n");
    expect(code.querySelector(".stream-table-pending")).toBeNull();
  });

  it("renders a fixed text in full into the nodes on screen", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const text = "First paragraph with a [link](https://a.example/).\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    window.renderMarkdownStream(el, text);
    const first = el.firstElementChild;
    const link = el.querySelector("a");
    window.morphMarkdown(el, text);
    const full = document.createElement("div");
    window.injectMarkdown(full, text, []);
    expect(el.innerHTML).toBe(full.innerHTML);
    expect(el.firstElementChild).toBe(first);
    expect(el.querySelector("a")).toBe(link);
    expect(window.isPlainMarkdown(el, text)).toBe(true);
  });

  it("commits a table at the first word of the next paragraph and appends its words without parsing", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const table = "| Route | Cost |\n|---|---:|\n" + "| North to south | 25 |\n".repeat(36) + "\n";
    window.renderMarkdownStream(el, table);
    window.renderMarkdownStream(el, table + "Über");
    const first = el.querySelector("td");
    expect(first?.textContent).toBe("North to south");
    for (const tail of ["Über den", "Über den Preis", "Über den Preis entscheiden"]) {
      expect(window.renderMarkdownStream(el, table + tail)).toBe(0);
      expect(el.querySelector("td")).toBe(first);
      const full = document.createElement("div");
      window.injectMarkdown(full, table + tail, []);
      expect(el.innerHTML).toBe(full.innerHTML);
    }
  });

  it("never morphs a claim mark into another element, so its listeners go with it", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    el.innerHTML = '<p><span class="cx-claim is-major" role="button" tabindex="0">Hello</span> world.</p>';
    const paragraph = el.firstChild;
    const mark = paragraph.firstChild;
    window.morphMarkdown(el, "<span>Hello</span> world.");
    expect(el.firstChild).toBe(paragraph);
    expect(el.querySelector("span")).not.toBe(mark);
    expect(el.querySelector("span").getAttribute("role")).toBeNull();
    expect(mark.isConnected).toBe(false);
  });

  it("brings a selection back after the text under it was written anew", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    document.body.append(el);
    const text = "The tower is **330 m** tall. A ticket costs 29 euros.";
    window.injectMarkdown(el, text, []);
    const selection = window.getSelection();
    const words = el.querySelector("p").lastChild;
    selection.setBaseAndExtent(words, 3, words, 18);
    const chosen = selection.toString();
    window.keepTextSelection(el, () => {
      window.injectMarkdown(el, text, []);
      const badge = document.createElement("button");
      badge.className = "claim-badge";
      badge.textContent = "2/3";
      el.querySelector("p").prepend(badge);
    });
    expect(selection.toString()).toBe(chosen);
    expect(el.contains(selection.anchorNode)).toBe(true);
  });

  it("parses each render once, from DOMPurify's own nodes", () => {
    const { window, document } = boot();
    const descriptor = Object.getOwnPropertyDescriptor(window.Element.prototype, "innerHTML");
    let parses = 0;
    Object.defineProperty(window.Element.prototype, "innerHTML", {
      configurable: true, get: descriptor.get,
      set(value) { parses += 1; descriptor.set.call(this, value); }
    });
    const el = document.createElement("div");
    window.injectMarkdown(el, "Text with **bold** and a [link](https://a.example/).\n\n| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |", []);
    window.renderMarkdownStream(document.createElement("div"), "Streaming *text* and more");
    expect(parses).toBe(0);
    expect(el.querySelector("strong")?.textContent).toBe("bold");
    expect(el.querySelector(".markdown-table-wrap table")).not.toBeNull();
  });

  it("never promotes a paragraph to a larger lead once more text follows", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    el.className = "consensus-answer-body";
    window.renderMarkdownStream(el, "Short first paragraph.\n\nSecond paragraph follows.\n\nThird");
    expect(el.classList.contains("has-lead")).toBe(false);
  });

  it("keeps a list's number back until its words follow, and the heading above in its node", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    // A heading at the end waits for what follows it (it may open two sections side by side).
    window.renderMarkdownStream(el, "| A | B |\n|---|---|\n| 1 | 2 |\n\n### Steps\n\n");
    expect(el.querySelector("h3")).toBeNull();
    window.renderMarkdownStream(el, "| A | B |\n|---|---|\n| 1 | 2 |\n\n### Steps\n\n1");
    expect(el.querySelector("p")).toBeNull();
    const heading = el.querySelector("h3");
    expect(heading.textContent).toBe("Steps");
    window.renderMarkdownStream(el, "| A | B |\n|---|---|\n| 1 | 2 |\n\n### Steps\n\n1. **Ask**");
    expect(el.querySelector("ol li").textContent).toBe("Ask");
    window.renderMarkdownStream(el, "| A | B |\n|---|---|\n| 1 | 2 |\n\n### Steps\n\n1. **Ask** offers\n2. **Go** now\n\nMore.");
    // The table's block was fixed under the heading: the heading stayed the same node.
    expect(el.querySelector("h3")).toBe(heading);
  });

  const PAIR = "It depends on three things.\n\n## For buying\n\n- You build wealth over the years\n- Nobody can give you notice\n\n"
    + "## For renting\n\n- You can move when the job asks\n- No repairs to pay for\n- The capital stays free\n\n"
    + "## How to compare\n\nCount every cost, not only the rate.\n";
  const SECTIONS = "It depends.\n\n## For buying\n\n- Wealth\n- Safety\n\nOne more thing about buying.\n\n## Next\n\nDone.\n";

  it("looks ahead to a pair only once across a backlog of paragraphs", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const lexer = window.marked.lexer;
    let passes = 0;
    window.marked.lexer = (text, ...args) => {
      // After the pair, a new lookahead includes the last two blocks for
      // context. Only one pass should ever include the paragraph backlog.
      if (text.includes("A paragraph.") && text.includes("## For buying")) passes++;
      return lexer(text, ...args);
    };
    window.renderMarkdownStream(el, "A paragraph.\n\n".repeat(35) + PAIR);
    expect(passes).toBe(1);
    expect(el.querySelectorAll(".md-facing-side")).toHaveLength(2);
    expect(el.textContent).toContain("Count every cost");
  });

  it("holds two sections as quiet rows until they stand side by side, then never moves them", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    let firstFacing = null, sawHeadingBefore = false, sawRows = false;
    for (let end = 1; end <= PAIR.length; end += 3) {
      window.renderMarkdownStream(el, PAIR.slice(0, end));
      const facing = el.querySelector(".md-facing");
      if (!firstFacing && facing) firstFacing = facing;
      if (firstFacing) expect(el.querySelector(".md-facing")).toBe(firstFacing);
      if (!firstFacing && [...el.querySelectorAll("h2")].some(h => h.textContent.startsWith("For"))) sawHeadingBefore = true;
      if (el.querySelector(".stream-sections-pending")) sawRows = true;
    }
    expect(sawRows).toBe(true);
    expect(sawHeadingBefore).toBe(false);
    expect(firstFacing.querySelectorAll(".md-facing-side")).toHaveLength(2);
    window.morphMarkdown(el, PAIR);
    expect(el.querySelector(".md-facing")).toBe(firstFacing);
  });

  // marked reads an indenting tab as four blanks: the held heading stood
  // where the text marked read it, not in the answer.
  it("holds the pair in the right place after code indented with tabs", () => {
    const { window, document } = boot();
    const code = "```go\nfunc main() {\n\tif ok {\n\t\tfmt.Println(1)\n\t}\n}\n```\n\n";
    const text = code + PAIR;
    const el = document.createElement("div");
    let firstFacing = null, halfHeading = false;
    for (let end = code.length; end <= text.length; end += 3) {
      window.renderMarkdownStream(el, text.slice(0, end));
      const facing = el.querySelector(".md-facing");
      if (!firstFacing && facing) firstFacing = facing;
      if (!firstFacing && [...el.querySelectorAll("h2")].some(h => h.textContent.startsWith("For"))) halfHeading = true;
    }
    expect(halfHeading).toBe(false);
    expect(firstFacing?.querySelectorAll(".md-facing-side")).toHaveLength(2);
    expect(el.querySelector(".md-facing")).toBe(firstFacing);
  });

  it("stands two sections side by side as soon as the rule below them has its line", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    const before = PAIR.slice(0, PAIR.indexOf("## How to compare"));
    // A lone "---" may still become something else and waits.
    window.renderMarkdownStream(el, `${before}---`);
    expect(el.querySelector(".md-facing")).toBeNull();
    expect(el.querySelector(".stream-sections-pending")).not.toBeNull();
    window.renderMarkdownStream(el, `${before}---\n`);
    const facing = el.querySelector(".md-facing");
    expect(facing).not.toBeNull();
    window.renderMarkdownStream(el, `${before}---\n\nCount every cost, not only the rate.\n`);
    expect(el.querySelector(".md-facing")).toBe(facing);
  });

  it("lets sections that are no pair appear as they are, and ends as a full render", () => {
    const { window, document } = boot();
    for (const text of [SECTIONS, PAIR]) {
      for (const step of [1, 7, 30]) {
        const { el } = stream(window, document, text, step);
        const full = document.createElement("div");
        window.injectMarkdown(full, text, []);
        expect(el.innerHTML, `${step}`).toBe(full.innerHTML);
      }
    }
    const { el } = stream(window, document, SECTIONS, 5);
    expect(el.querySelector(".md-facing, .stream-sections-pending")).toBeNull();
  });

  it("never turns a paragraph into a heading while its list's first dash arrives", () => {
    const { window, document } = boot();
    const el = document.createElement("div");
    window.renderMarkdownStream(el, "**What you need:**\n-");
    expect(el.querySelector("h2")).toBeNull();
    // Nested, the dash under an item made the item a heading.
    const nested = document.createElement("div");
    window.renderMarkdownStream(nested, "- a\n  - b\n      -");
    expect(nested.querySelector("h2")).toBeNull();
    const paragraph = el.querySelector("p");
    window.renderMarkdownStream(el, "**What you need:**\n- Your ID");
    expect(el.querySelector("p")).toBe(paragraph);
    expect(el.querySelector("ul li").textContent).toBe("Your ID");
  });
});
