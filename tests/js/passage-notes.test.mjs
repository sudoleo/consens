/**
 * passage-notes.js: several passages with a mouse. What a real page draws (the
 * numbers beside the text, the field under it) is in
 * tests/e2e/test_passages_frontend.py; here is what happens to the words.
 */
import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `<main id="appMain"><div class="thread-history-answer-body"><p>An older answer with the same words.</p></div>
  <div id="agentAnswerBody"><p>The night <b>train</b>
    leaves at eight. <button>1 source</button>It arrives early.</p><p>The same words.</p></div></main>
  <div class="input-section"><figure id="composerQuote" hidden><blockquote id="composerQuoteText"></blockquote><button id="composerQuoteRemove"></button></figure>
  <textarea id="questionInput"></textarea></div>`;

function boot({ mouse = true, native = null } = {}) {
  const { window: w } = loadScripts(["static/js/composer-quote.js", "static/js/passage-notes.js", "static/js/native-passages.js"], {
    body: BODY,
    before: window => {
      window.matchMedia = () => ({ matches: mouse, addEventListener() {} });
      window.ResizeObserver = class { observe() {} disconnect() {} };
      window.App = { native, t: (text, vars) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]), closeIcon: () => "",
        attachments: { bindPassage() {} },
        modalDialog: { bind() {}, open() {}, close() {} }, motion: { ms: () => 0, ease: () => "" } };
      window.Range.prototype.getClientRects = () => [];
      window.Element.prototype.animate ||= () => {};
    },
  });
  const d = w.document;
  const lines = () => [...d.querySelectorAll(".passage-line")].map(line => [".passage-number", ".passage-line-source", ".passage-line-note"].map(part => line.querySelector(part).textContent));
  const key = (name, more) => d.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more }));
  const type = words => { d.activeElement.value = words; d.activeElement.dispatchEvent(new w.Event("input", { bubbles: true })); };
  return { w, d, quote: w.App.quote, lines, key, type };
}
const change = (d, index) => d.querySelectorAll(".passage-line-words")[index].click();

describe("passages with a mouse", () => {
  it("stand in a list over the field, each with its comment", () => {
    const { d, quote, lines, key, type } = boot();
    quote.set([{ text: "leaves at eight", comment: "" }, { text: "arrives early", comment: "How early?" }]);
    expect(lines()).toEqual([["1", "leaves at eight", ""], ["2", "arrives early", "How early?"]]);
    const outside = vi.fn();
    d.addEventListener("keydown", outside);
    change(d, 0);
    expect(d.activeElement.getAttribute("aria-label")).toBe("Comment on passage 1");
    type("Half a tho");
    expect(quote.snapshot()[0].comment, "a reload in this moment keeps it").toBe("Half a tho");
    key("Escape");
    expect(quote.snapshot()[0].comment).toBe("");
    expect(d.activeElement.id).toBe("questionInput");
    change(d, 0);
    type(" From where? ");
    key("Enter", { shiftKey: true });
    key("Enter", { isComposing: true });
    expect(d.querySelector(".passage-field")).not.toBeNull();
    key("Enter");
    expect(outside, "no key of it reaches the page: Escape stops an answer there").not.toHaveBeenCalled();
    expect(lines()[0]).toEqual(["1", "leaves at eight", "From where?"]);
    expect(d.querySelectorAll(".passage-number.has-comment")).toHaveLength(2);
  });

  it("keep the words a click elsewhere interrupts, and leave one by one", () => {
    const { w, d, quote, lines, type } = boot();
    quote.set([{ text: "leaves at eight", comment: "" }, { text: "arrives early", comment: "" }]);
    change(d, 1);
    type("Why?");
    d.body.dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
    expect([d.querySelector(".passage-field"), lines()[1][2]]).toEqual([null, "Why?"]);
    d.querySelector('[aria-label="Remove passage 1"]').click();
    expect(lines()).toEqual([["1", "arrives early", "Why?"]]);
    expect(d.activeElement.getAttribute("aria-label")).toBe("Remove passage 1");
    d.activeElement.click();
    expect([quote.has(), d.getElementById("composerQuote").hidden, d.activeElement.id]).toEqual([false, true, "questionInput"]);
  });

  it("find their place in the answers again, the newest first", () => {
    const { w } = boot();
    const items = ["night train leaves", "eight. It arrives", "same words", "not there"].map(text => ({ text, comment: "" }));
    w.App.passageNotes.find(items);
    expect(items.map(({ range }) => range && String(range).replace(/\s+/g, " "))).toEqual(["night train leaves", "eight. 1 sourceIt arrives", "same words", undefined]);
    expect(items[2].range.startContainer.parentElement.closest("#agentAnswerBody")).not.toBeNull();
  });

  it("are a finger's card and sheet without a mouse, and the app's alone in the app", () => {
    const touch = boot({ mouse: false });
    touch.quote.set([{ text: "leaves at eight", comment: "" }]);
    expect([touch.lines(), touch.d.querySelector("#composerQuote").className, touch.d.querySelectorAll(".passage-pin").length]).toEqual([[], "has-passages", 1]);
    const app = boot({ native: { can: () => true } });
    expect(app.w.App.passageNotes).toBeUndefined();
    app.quote.add("leaves at eight", null);
    app.quote.add("arrives early", null);
    expect(app.quote.snapshot(), "one passage where the app's own field is not").toBe("arrives early");
  });
});
