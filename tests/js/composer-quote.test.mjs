/**
 * composer-quote.js -- "Ask about this".
 *
 * The Python contracts assert that the strings exist in the source. What
 * actually matters is the shape of the text that leaves the composer: the
 * typed question first, the passage below it, and a hard cap so a quote cannot
 * eat the run's word budget.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const COMPOSER = `
  <div id="composerQuote" hidden>
    <span id="composerQuoteText"></span>
    <button id="composerQuoteRemove" type="button">remove</button>
  </div>
  <textarea id="questionInput"></textarea>
`;

function boot() {
  const { window, document } = loadScripts(["static/js/dictated-text.js", "static/js/composer-quote.js"], {
    body: COMPOSER,
  });
  return { window, document, quote: window.App.quote };
}

describe("App.quote", () => {
  let ctx;
  beforeEach(() => {
    ctx = boot();
  });

  it("starts empty and hidden", () => {
    expect(ctx.quote.has()).toBe(false);
    expect(ctx.quote.text()).toBe("");
    expect(ctx.document.getElementById("composerQuote").hidden).toBe(true);
  });

  it("shows the passage in the composer once set", () => {
    ctx.quote.set("The models disagree about the timeline.");

    expect(ctx.quote.has()).toBe(true);
    expect(ctx.document.getElementById("composerQuote").hidden).toBe(false);
    expect(ctx.document.getElementById("composerQuoteText").textContent).toBe(
      "The models disagree about the timeline."
    );
  });

  it("collapses runs of spaces and caps blank lines at one", () => {
    ctx.quote.set("  one   two \r\n\r\n\r\n\r\n three  ");

    // Spaces adjacent to a line break survive: the normalizer collapses
    // horizontal whitespace and vertical whitespace separately, and the box
    // renders with textContent, where a trailing space is invisible.
    expect(ctx.quote.text()).toBe("one two \n\n three");
  });

  it("normalizes CRLF so a pasted passage does not carry \\r into the run", () => {
    ctx.quote.set("first\r\nsecond");

    expect(ctx.quote.text()).toBe("first\nsecond");
  });

  it("truncates beyond the cap with an ellipsis", () => {
    ctx.quote.set("x".repeat(2000));

    const text = ctx.quote.text();
    expect(text.length).toBe(1201); // 1200 chars + the ellipsis
    expect(text.endsWith("…")).toBe(true);
  });

  it("keeps a longer side answer across passage initialization and draft restoration", () => {
    const answer = "a".repeat(1996) + " END";
    ctx.quote.whole(answer, 5000);
    ctx.quote.set(ctx.quote.snapshot());
    const saved = JSON.parse(JSON.stringify(ctx.quote.snapshot()));
    ctx.quote.clear();
    ctx.quote.set(saved);
    const message = ctx.quote.compose("When?");
    expect(ctx.quote.split(message).quote).toBe(answer);
    ctx.quote.set(ctx.quote.draft(message).quote);
    expect(ctx.quote.compose("When?")).toBe(message);
    ctx.quote.whole("b".repeat(5100), 5000);
    ctx.quote.set(ctx.quote.snapshot());
    expect(ctx.quote.text()).toBe("b".repeat(5000) + "…");
  });

  it("puts the typed question first and the passage below it", () => {
    ctx.quote.set("Only 3 of 6 models cited a source.");

    expect(ctx.quote.compose("Which ones?")).toBe(
      "Which ones?\n\nQuoted from the previous answer:\n“Only 3 of 6 models cited a source.”"
    );
  });

  it("asks for a comment when the user typed nothing", () => {
    ctx.quote.set("A claim without a source.");

    expect(ctx.quote.compose("")).toBe(
      "Please comment on this passage from the previous answer:\n“A claim without a source.”"
    );
  });

  it("builds exactly the shared format the server cuts off before memory evidence checks", () => {
    const format = JSON.parse(readFileSync(resolve(process.cwd(), "tests/fixtures/composer_quote_format.json"), "utf8"));
    expect({ ...ctx.quote.format }).toEqual({
      typedMarker: format.typedMarker, quoteOnlyPrefix: format.quoteOnlyPrefix, close: format.close,
    });
    ctx.quote.set("A passage.");
    expect(ctx.quote.compose("Why?")).toBe(`Why?${format.typedMarker}A passage.${format.close}`);
    expect(ctx.quote.compose("")).toBe(`${format.quoteOnlyPrefix}A passage.${format.close}`);
  });

  it("numbers only the images still present, keeping links out of the author's words", () => {
    const { quote, window } = ctx;
    const items = [{ text: "First", comment: "Why?", link: "abc" }, { text: "Second", comment: "", link: "def" }];
    quote.set(items);
    const picture = passage => ({ name: "same.png", mime: "image/png", data: "QQ==", passage });
    window.pendingAttachments = [picture("def"), picture("abc"), picture("def")];
    const saved = JSON.parse(JSON.stringify(quote.snapshot()));
    quote.clear();
    quote.set(saved);
    const message = quote.compose("");
    expect(message).toBe("↳ [1] Why?" + quote.format.typedMarker + "[1] First\n📎 Image 2\n[2] Second\n📎 Image 1, Image 3”");
    expect(quote.split(message).items.map(item => item.images)).toEqual([[2], [1, 3]]);
    expect(quote.authored(message)).toEqual(["Why?"]);
    expect(quote.reword(message, "See here")).toBe("See here\n\n" + message);
    window.pendingAttachments.shift();
    expect(quote.split(quote.compose("")).items.map(item => item.images)).toEqual([[1], [2]]);
    window.pendingAttachments = [];
    expect(quote.compose("")).not.toContain("📎");
  });

  it("returns the question untouched when there is no quote", () => {
    expect(ctx.quote.compose("Plain question")).toBe("Plain question");
    expect(ctx.quote.compose(undefined)).toBe("");
  });

  it("preserves indentation and trailing whitespace when quoting or editing queued text", () => {
    const text = "    print('2³')  \n";
    ctx.quote.set("A passage.");
    const original = ctx.quote.compose(text);
    expect(ctx.quote.split(original)).toEqual({ typed: text, quote: "A passage." });
    expect(ctx.quote.reword(original, text)).toBe(original);
    ctx.quote.set([{ text: "One.", comment: "Where?" }, { text: "Two." }]);
    expect(ctx.quote.split(ctx.quote.compose(text)).typed).toBe(text);
  });

  it("round trips independent comments, a normal numbered question and multiline sources", () => {
    const items = [
      { text: "Source A\n[2] is a literal\n\n› here", comment: "Why?\n\n[2] Which edition?" },
      { text: "Second.", comment: "" },
      { text: "Last.", comment: "A link please." },
    ];
    const typed = "My numbered list\n\n[1] Use euros\n[2] And dates";
    ctx.quote.set(items);
    const message = ctx.quote.compose(typed);
    const [own, quoted] = message.split(ctx.quote.format.typedMarker);
    expect(own).toContain("Which edition?");
    expect(own).not.toContain("Source A");
    expect(quoted).toContain("[3] Last.");
    expect(ctx.quote.split(message)).toMatchObject({ typed, items });
    const backup = ctx.quote.snapshot();
    ctx.quote.clear();
    expect(ctx.quote.has()).toBe(false);
    ctx.quote.set(backup);
    expect(ctx.quote.compose(typed)).toBe(message);
    ctx.quote.set([{ text: "A" }, { text: "B" }]);
    expect(ctx.quote.split(ctx.quote.compose(typed)).typed).toBe(typed);
    expect(ctx.quote.compose("")).toMatch(/^Please comment on this passage/);
    expect(ctx.quote.split(ctx.quote.compose("")).items).toHaveLength(2);
  });

  it("keeps a single comment tied to its source during recovery, without DOM references", () => {
    const { document, quote, window } = ctx;
    const comment = "In winter too?";
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("questionInput"));
    quote.apply([{ text: "Vienna", comment, range }]);
    const backup = quote.snapshot();
    expect(backup).toEqual([{ text: "Vienna", comment }]);
    expect(quote.split(quote.compose(""))).toMatchObject({ typed: "", items: backup });
    backup[0].comment = "Changed.";
    expect(quote.compose("")).toContain(comment);
    quote.set("a".repeat(1199) + "📎x");
    expect(quote.text().endsWith("a…")).toBe(true);
    expect(window.App.quote.snapshot()).toBe(quote.text());
  });

  it("distinguishes identical words in two places, but reopens the same place", () => {
    const { window, document, quote } = ctx;
    let editing;
    window.App.passages = { enabled: () => true, render() {}, edit: item => { editing = item; } };
    const text = document.createTextNode("here and here");
    document.body.append(text);
    function point(start) {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + 4);
      quote.add("here", range);
      return range;
    }
    point(0);
    const last = point(9);
    expect(editing).toBeUndefined();
    point(9);
    expect(editing.range.startOffset).toBe(last.startOffset);
    expect(quote.snapshot()).toHaveLength(2);
  });

  it("hides the box again on clear", () => {
    ctx.quote.set("something");
    ctx.quote.clear();

    expect(ctx.quote.has()).toBe(false);
    expect(ctx.document.getElementById("composerQuote").hidden).toBe(true);
  });

  it("clears through the remove button and hands focus back to the field", () => {
    ctx.quote.set("something");

    ctx.document.getElementById("composerQuoteRemove").click();

    expect(ctx.quote.has()).toBe(false);
    expect(ctx.document.activeElement.id).toBe("questionInput");
  });

  it("survives a page that has no composer markup at all", () => {
    const bare = loadScripts(["static/js/dictated-text.js", "static/js/composer-quote.js"]);

    expect(() => bare.window.App.quote.set("text")).not.toThrow();
    expect(bare.window.App.quote.text()).toBe("text");
  });

  it("splits a sent message back into typed question and quote at the first marker", () => {
    const { typedMarker, quoteOnlyPrefix, close } = ctx.quote.format;

    expect(ctx.quote.split("Just a question.")).toEqual({ typed: "Just a question.", quote: "" });
    expect(ctx.quote.split(`Why?${typedMarker}A passage${typedMarker}inside.${close}`)).toEqual({
      typed: "Why?", quote: `A passage${typedMarker}inside.`.trim(),
    });
    expect(ctx.quote.split(`${quoteOnlyPrefix}A passage.${close}`)).toEqual({ typed: "", quote: "A passage." });
  });

  it("gives the words typed after Ask about this to that passage alone", () => {
    ctx.window.App.passages = { enabled: () => true, render() {} };
    const { quote } = ctx;
    const field = ctx.document.getElementById("questionInput");
    quote.add("First.");
    quote.claim();
    // Alone, the question stands above it as ever.
    expect(quote.compose("Why?")).toBe("Why?" + quote.format.typedMarker + "First." + quote.format.close);
    field.value = "Why?";
    quote.add("Second.");
    quote.claim();
    expect(field.value).toBe("");
    expect(quote.askedNumber()).toBe(2);
    const message = quote.compose("How?");
    expect(quote.split(message)).toMatchObject({ typed: "", items: [{ text: "First.", comment: "Why?" }, { text: "Second.", comment: "How?" }] });
    // A failed send brings all of it back, and it composes to the same words.
    const kept = quote.snapshot();
    quote.clear();
    quote.set(JSON.parse(JSON.stringify(kept)));
    expect(quote.compose("How?")).toBe(message);
  });

  it("keeps a dictated comment dictated through the message and back", () => {
    const { window: w } = ctx, { quote } = ctx, field = ctx.document.getElementById("questionInput");
    w.App.passages = { enabled: () => true, render() {} };
    quote.add("First.");
    quote.claim();
    w.App.dictated.insert(field, "Read the male", 0, 0);
    quote.add("Second.");
    expect(quote.spoken()).toEqual(["Read the male"]);
    const message = quote.compose("Typed"), spoken = quote.spoken();
    quote.clear();
    const back = quote.unpack([message], spoken);
    quote.set(JSON.parse(JSON.stringify(back.quote)));
    expect([back.text, quote.spoken()]).toEqual(["Typed", ["Read the male"]]);
    expect(quote.authored(message)).toEqual(["Typed", "Read the male"]);
    quote.set(quote.unpack([message]).quote);
    expect(quote.spoken()).toEqual([]);
  });

  it("leaves a question that was there before the first passage alone", () => {
    ctx.window.App.passages = { enabled: () => true, render() {} };
    const { quote } = ctx;
    const field = ctx.document.getElementById("questionInput");
    field.value = "Compare these.";
    quote.add("First.");
    quote.claim();
    quote.add("Second.");
    quote.claim();
    expect(field.value).toBe("Compare these.");
    expect(quote.askedNumber()).toBe(0);
    expect(quote.split(quote.compose(field.value)).typed).toBe("Compare these.");
  });
});
