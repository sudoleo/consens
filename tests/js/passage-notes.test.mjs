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
  <div id="attachmentBar" data-max-files="5"></div><button id="attachTrigger"></button>
  <div id="attachMenu"></div><button id="attachUploadOption"></button><input id="attachFileInput" type="file">
  <textarea id="questionInput"></textarea></div>`;

function boot({ mouse = true, native = null } = {}) {
  const { window: w } = loadScripts(["static/js/attachments.js", "static/js/composer-quote.js", "static/js/passage-notes.js", "static/js/native-passages.js"], {
    body: BODY,
    before: window => {
      window.auth = { currentUser: { uid: "u" } };
      window.matchMedia = () => ({ matches: mouse, addEventListener() {} });
      window.ResizeObserver = class { observe() {} disconnect() {} };
      window.App = { native, t: (text, vars) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]), closeIcon: () => "",
        modalDialog: { bind() {}, open(dialog) { dialog.open = true; }, close(dialog) { dialog.open = false; } }, motion: { ms: () => 0, ease: () => "" } };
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

  it("replaces a picture at the limit without warning about the old copy", async () => {
    const { d, w, quote } = boot({ mouse: false });
    if (d.readyState === "loading") await new Promise(resolve => d.addEventListener("DOMContentLoaded", resolve));
    quote.set([{ text: "leaves at eight", comment: "", link: "train" }]);
    w.pendingAttachments = Array.from({ length: 5 }, () =>
      ({ name: "train.png", mime: "image/png", data: "QQ==", passage: "train", size: 1 }));
    w.renderAttachmentChips();
    w.App.passages.edit();
    d.querySelector(".passage-image").click();
    const paste = new w.Event("paste", { bubbles: true, cancelable: true });
    paste.clipboardData = { files: [new w.File(["B"], "next.png", { type: "image/png" })] };
    d.querySelector(".passage-row textarea").dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(w.pendingAttachments.at(-1).data).toBe("Qg=="));
    expect(d.querySelectorAll(".passage-images img")).toHaveLength(5);
    expect(d.getElementById("attachmentLimitNotice")).toBeNull();
    d.querySelector(".passage-done").click();
    expect(w.pendingAttachments).toHaveLength(5);
    expect(w.pendingAttachments.at(-1).name).toBe("next.png");
  });

  it("keeps focus when another picture loads and labels the pending one", () => {
    const { d, w, quote } = boot({ mouse: false });
    quote.set([{ text: "leaves at eight", comment: "", link: "train" }]);
    const photo = { name: "train.png", mime: "image/png", data: "QQ==", passage: "train" };
    w.pendingAttachments = [photo, { ...photo, data: "", loading: true }];
    w.App.passages.edit();
    const [ready, pending] = d.querySelectorAll(".passage-image");
    expect.soft(pending.getAttribute("aria-label")).toMatch(/loading.*train.png/i);
    ready.focus();
    w.pendingAttachments[1] = { ...photo };
    w.dispatchEvent(new w.Event("consensio:attachments-change"));
    expect(d.activeElement === ready).toBe(true);
    expect(d.querySelectorAll(".passage-images img")).toHaveLength(2);
    ready.click();
    expect(d.activeElement).toBe(d.querySelector(".passage-image"));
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
