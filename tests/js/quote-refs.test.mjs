/**
 * The way back from a part of an answer to the words it answers
 * (static/js/quote-refs.js, static/js/quote-back.js). The marks and what else shows an answer:
 * tests/fixtures/quote_refs.json, shared with tests/test_quote_refs.py and
 * tests/connect/quote_refs.test.mjs.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const { strip: STRIPS } = JSON.parse(readFileSync("tests/fixtures/quote_refs.json", "utf8"));
const windows = [];
afterEach(() => { windows.splice(0).forEach((window) => window.close()); vi.restoreAllMocks(); });

const ITEMS = [{ text: "The line stays.", comment: "why?" }, { text: "What if\n\nI forgot?", comment: "" }, { text: "The row turns.", comment: "good" }];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function boot(html, { items = ITEMS, growing = false } = {}) {
  const { window, document } = loadScripts(["static/js/quote-refs.js", "static/js/quote-back.js"], {
    body: `<main id="appMain"><div id="threadAskText" data-question="now"></div><div id="agentAnswerBody"></div>
      <div class="thread-history-turn"><div class="thread-history-question"><p data-question="before"></p></div><div class="old"></div></div>
      <div class="elsewhere"></div><textarea id="field"></textarea></main>`,
    before(win) {
      win.App = { t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        quote: { split: (question) => (question === "now" ? { items } : question === "before" ? { items: [{ text: "Older one", comment: "" }, { text: "Older two", comment: "" }] } : {}) },
        popover: { register: vi.fn(), unregister: vi.fn(), opened: vi.fn(), closed: vi.fn() } };
    },
  });
  windows.push(window);
  const draw = (at, words, still = growing) => {
    const next = document.createElement("div");
    next.innerHTML = words;
    window.App.quoteRefs.place(next, still);
    document.querySelector(at).replaceChildren(...next.childNodes);
    return settle();
  };
  await draw("#agentAnswerBody", html);
  const body = document.getElementById("agentAnswerBody");
  const refs = (at = body) => [...at.querySelectorAll(".quote-mark")].map((ref) => (ref.hidden ? null : ref.dataset.words));
  const send = (node, type, more = {}) => node.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), more));
  const pop = () => document.querySelector(".quote-pop-words")?.textContent ?? null;
  const now = vi.spyOn(window.performance, "now");
  let clock = 1000;
  now.mockImplementation(() => clock);
  // As a finger or a mouse does it, for so long.
  const press = (node, ms) => { send(node, "pointerdown", { button: 0 }); const during = pop(); clock += ms; send(node, "pointerup"); send(node, "click"); clock += 1000; return during; };
  return { window, document, body, refs, draw, send, pop, press };
}

describe("a part of an answer that answers a quoted passage", () => {
  it("shows the quote it means, in a paragraph, a heading and a list", async () => {
    const { body, refs } = await boot("<p>First.</p><p>↳ [1] Kept.</p><h2>↳ [2] Later</h2><ol><li><p><strong>↳ [3] Rows:</strong> done.</p></li></ol>");
    expect(refs()).toEqual(["The line stays.", "What if I forgot?", "The row turns."]);
    // The answer's own words are what they would be without them.
    expect([...body.children].map((one) => one.textContent)).toEqual(["First.", "Kept.", "Later", "Rows: done."]);
    expect(body.querySelector(".quote-ref").getAttribute("aria-label")).toBe("Show quote: The line stays.");
  });

  it("shows two where it answers two, and a line of its own", async () => {
    const { body, refs } = await boot("<p>↳ [1] [3]\nBoth.</p><p>↳ [2]</p><p>Alone.</p>");
    expect(refs()).toEqual(["The line stays.", "The row turns.", "What if I forgot?"]);
    expect(body.textContent).toBe("Both.Alone.");
  });

  it("invents none: an unknown number, one passage only, and a message without any", async () => {
    const { refs, draw, document } = await boot("<p>↳ [7] What?</p><p>See [1] and ↳ [2] here.</p><pre><code>↳ [1] x</code></pre>");
    expect(refs()).toEqual([null]);
    await draw(".elsewhere", "<p>↳ [1] A preview.</p>");
    expect(refs(document.querySelector(".elsewhere"))).toEqual([null]);
    const single = await boot("<p>↳ [1] Yes.</p>", { items: [ITEMS[0]] });
    expect(single.refs()).toEqual([null]);
  });

  it("belongs to the message its answer follows", async () => {
    const { refs, draw, document } = await boot("<p>↳ [2] Now.</p>");
    await draw(".old", "<p>↳ [2] Then.</p>");
    expect([refs(), refs(document.querySelector(".old"))]).toEqual([["What if I forgot?"], ["Older two"]]);
  });

  it("does not show a mark that is still being written", async () => {
    const { body, refs, draw } = await boot("<p>Kept.</p><p>↳</p>", { growing: true });
    expect(body.textContent).toBe("Kept.");
    await draw("#agentAnswerBody", "<p>Kept.</p><p>↳ [1</p>", true);
    expect([body.textContent, refs()]).toEqual(["Kept.", []]);
    await draw("#agentAnswerBody", "<p>Kept.</p><p>↳ [1] Ye</p>", true);
    expect([body.textContent, refs()]).toEqual(["Kept.Ye", ["The line stays."]]);
  });

  it("shows it while it is held, and stays after a tap", async () => {
    const { body, press, pop, send, document } = await boot("<p>↳ [1] Kept.</p><p>↳ [2] Later.</p>");
    const [one, two] = body.querySelectorAll(".quote-ref");
    expect([press(one, 900), pop()]).toEqual(["The line stays.", null]);
    expect([press(one, 80), pop(), one.getAttribute("aria-expanded")]).toEqual(["The line stays.", "The line stays.", "true"]);
    expect(document.querySelector(".quote-pop-comment").textContent).toBe("You: why?");
    // Another one takes its place, the same one closes it, and so does a press beside it.
    press(two, 80);
    expect([pop(), one.getAttribute("aria-expanded"), document.querySelectorAll(".quote-pop").length]).toEqual(["What if\n\nI forgot?", "false", 1]);
    press(two, 80);
    expect(pop()).toBeNull();
    press(one, 80);
    send(body, "pointerdown", { button: 0 });
    expect(pop()).toBeNull();
    // A finger that scrolls lets go of it.
    send(one, "pointerdown", { button: 0 });
    send(one, "pointercancel");
    expect(pop()).toBeNull();
  });

  it("opens by the keyboard, and Escape closes it and nothing else", async () => {
    const { body, pop, send, document, window } = await boot("<p>↳ [1] Kept.</p>");
    const ref = body.querySelector(".quote-ref"), heard = vi.fn();
    document.addEventListener("keydown", heard);
    ref.focus();
    ref.click();
    expect(pop()).toBe("The line stays.");
    const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    ref.dispatchEvent(escape);
    expect([pop(), escape.defaultPrevented, heard.mock.calls.length, document.activeElement === ref]).toEqual([null, true, 0, true]);
    // The caret stays in the draft.
    document.getElementById("field").focus();
    const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true });
    ref.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(send(ref, "contextmenu")).toBe(false);
  });

  it("goes with the answer it stood in", async () => {
    const { body, press, pop, draw } = await boot("<p>↳ [1] Kept.</p>");
    press(body.querySelector(".quote-ref"), 80);
    await draw("#agentAnswerBody", "<p>Another chat.</p>");
    expect(pop()).toBeNull();
  });

  it("stays out of what is copied", async () => {
    const { window } = await boot("<p>x</p>");
    for (const [from, to] of STRIPS) expect(window.App.quoteRefs.strip(from)).toBe(to);
  });
});

it("fetches the line with the first mark only, and draws what already stands there", async () => {
  const { window, document } = loadScripts(["static/js/quote-refs.js"], {
    body: '<main id="appMain"><div id="threadAskText" data-question="now"></div><div id="agentAnswerBody"></div></main>',
    before(win) { win.App = { t: (text) => text, quote: { split: () => ({ items: ITEMS }) }, later: { ready: () => false, load: vi.fn(() => Promise.resolve(true)) } }; },
  });
  windows.push(window);
  const body = document.getElementById("agentAnswerBody");
  body.innerHTML = "<p>No mark, only [1].</p>";
  window.App.quoteRefs.place(body);
  expect(window.App.later.load).not.toHaveBeenCalled();
  body.innerHTML = "<p>↳ [1] Kept.</p>";
  window.App.quoteRefs.place(body);
  expect(window.App.later.load).toHaveBeenCalledWith("quote-back", { quiet: true });
  expect([body.textContent, body.querySelector(".quote-mark").hidden]).toEqual(["Kept.", true]);
  window.eval(readFileSync("static/js/quote-back.js", "utf8"));
  expect([body.querySelector(".quote-mark").hidden, body.querySelector(".quote-ref").dataset.words]).toEqual([false, "The line stays."]);
});
