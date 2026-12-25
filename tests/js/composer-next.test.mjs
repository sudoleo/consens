import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/composer-next.js: what the person may write next, in grey in the
// empty field after an answer. Tab takes it, and only there and then.
const BODY = '<section class="input-section"><div class="chat-input-container">'
  + '<figure id="composerQuote" class="composer-quote" hidden></figure>'
  + '<textarea id="questionInput" aria-describedby="agentComposerMessage"></textarea>'
  + '<button id="after">Send</button></div></section>';
const WORDS = "ja, bau beides";
const contexts = [];

function boot({ turn = { turn_id: "t1", suggested_next: WORDS }, touch = false, setting, guest = false, storage = {}, open = true } = {}) {
  const state = { turn, setting, guest, run: null, answering: false, opening: null, selected: true, quoted: false, covered: false, change: null, began: vi.fn() };
  const ctx = loadScripts(["static/js/composer-next.js"], { body: BODY, before(window) {
    Object.entries(storage).forEach(([key, value]) => window.sessionStorage.setItem(key, value));
    window.setTimeout = (fn, ms) => setTimeout(fn, ms);
    window.clearTimeout = id => clearTimeout(id);
    window.performance.now = () => performance.now();
    window.matchMedia = query => ({ matches: query.includes("coarse") && touch, addEventListener() {} });
    window.App = {
      t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
      userSettings: { get: name => (name === "suggest_next" ? state.setting : undefined), onChange: (_, listener) => { state.change = listener; } },
      isGuestComposer: () => state.guest,
      agentChat: { isSelected: () => state.selected, answering: () => state.answering, shownTurn: () => state.turn },
      runRegistry: { visible: () => state.run, opening: () => state.opening },
      quote: { has: () => state.quoted }, composerKeys: { covered: () => state.covered },
      isComposingKey: event => event.isComposing, composerInvite: { began: state.began },
    };
  } });
  contexts.push(ctx);
  const { window, document } = ctx;
  const field = document.getElementById("questionInput");
  const next = window.App.nextMessage;
  const shown = () => document.querySelector(".next-message")?.querySelector(".next-message-text").textContent ?? "";
  const changed = (more = {}) => { Object.assign(state, more); window.dispatchEvent(new window.Event("consensio:run-registry-change")); };
  const press = (key, init = {}, target = field) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const type = text => { field.value = text; field.dispatchEvent(new window.Event("input", { bubbles: true })); };
  if (open) next.free(true);
  return { ...ctx, state, field, next, shown, changed, press, type, told: () => document.querySelector('[role="status"]')?.textContent || "" };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); });
afterEach(() => { vi.useRealTimers(); contexts.splice(0).forEach(ctx => ctx.window.close()); });

describe("what the field shows", () => {
  it("shows the words of the last answer, as text and never as the field's value", () => {
    const { shown, field, document, next } = boot({ turn: { turn_id: "t1", suggested_next: "<b>zeig</b>  mir\nmehr" } });
    expect(shown()).toBe("<b>zeig</b> mir mehr");
    expect(document.querySelector(".next-message b")).toBe(null);
    expect(field.value).toBe("");
    expect(next.text()).toBe("<b>zeig</b> mir mehr");
  });

  it("shows words that come a moment after the answer, for this answer alone", () => {
    const { shown, next, changed } = boot({ turn: { turn_id: "t2" } });
    expect(shown()).toBe("");
    next.heard("", "t1", "zu spät");
    expect(shown()).toBe("");
    next.heard("", "t2", WORDS);
    expect(shown()).toBe(WORDS);
    changed({ turn: { turn_id: "t3" } });
    expect(shown()).toBe("");
  });

  it("keeps the words of a chat on the computer to that chat", () => {
    const { shown, next } = boot({ turn: { turn_id: "t1", plan_chat: "pc_a_1" } });
    next.heard("pc_a_2", "t1", "anderer Chat");
    expect(shown()).toBe("");
    next.heard("pc_a_1", "t1", WORDS);
    expect(shown()).toBe(WORDS);
  });

  it.each([
    ["while an answer is written", { answering: true }],
    ["after a question that failed", { run: { consensus: {} } }],
    ["while another chat loads", { opening: "b2" }],
    ["outside Agent", { selected: false }],
    ["for a guest", { guest: true }],
    ["for a quoted passage", { quoted: true }],
  ])("shows nothing %s", (_, more) => {
    const { shown, changed } = boot();
    expect(shown()).toBe(WORDS);
    changed(more);
    expect(shown()).toBe("");
  });

  it("shows nothing while something stands in the message's way", () => {
    const { shown, next } = boot();
    next.free(false);
    expect(shown()).toBe("");
  });

  it("goes and comes with the setting, and a message asks for words only while it is on", () => {
    const { shown, state, next } = boot();
    expect(next.asked()).toEqual({ suggest_next: true });
    state.setting = false;
    state.change();
    expect(shown()).toBe("");
    expect(next.asked()).toEqual({});
  });

  it.each([["too long", "a".repeat(161)], ["with signs nobody sees", "ja\u202e nein"], ["no text", 7]])("refuses words %s", (_, words) => {
    expect(boot({ turn: { turn_id: "t1", suggested_next: words } }).shown()).toBe("");
  });
});

describe("typing", () => {
  it("takes the words away and gives them back with the empty field", async () => {
    const { shown, type } = boot();
    type("n");
    expect(shown()).toBe("");
    type("");
    // Emptied by the page here, as when a message goes out: not at once.
    expect(shown()).toBe("");
    await vi.advanceTimersByTimeAsync(500);
    expect(shown()).toBe(WORDS);
  });

  it("does not flash them when a message goes out", async () => {
    const { shown, type, changed } = boot();
    type("etwas anderes");
    type("");
    changed({ answering: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(shown()).toBe("");
  });

  it("lets words lapse that come while somebody writes something else", async () => {
    const { shown, type, next } = boot({ turn: { turn_id: "t1" } });
    type("ich schreibe");
    next.heard("", "t1", WORDS);
    type("");
    await vi.advanceTimersByTimeAsync(500);
    expect(shown()).toBe("");
  });
});

describe("the keys", () => {
  it("takes the words with Tab, the caret at their end, and leaves the next Tab to the page", () => {
    const { field, press, shown, state } = boot();
    field.focus();
    expect(press("Tab")).toBe(true);
    expect(field.value).toBe(WORDS);
    expect([field.selectionStart, field.selectionEnd]).toEqual([WORDS.length, WORDS.length]);
    expect(shown()).toBe("");
    expect(state.began).toHaveBeenCalledWith("suggestion");
    expect(press("Tab")).toBe(false);
  });

  it("leaves every other Tab alone", () => {
    const { field, press, state, document, changed } = boot();
    field.focus();
    expect(press("Tab", { shiftKey: true })).toBe(false);
    for (const held of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }, { repeat: true }]) expect(press("Tab", held)).toBe(false);
    expect(press("Tab", {}, document.getElementById("after"))).toBe(false);
    state.covered = true;
    expect(press("Tab")).toBe(false);
    changed({ covered: false, turn: { turn_id: "t2" } });
    expect(press("Tab")).toBe(false);
    expect(field.value).toBe("");
  });

  it("leaves a Tab that a menu took", () => {
    const { field, press } = boot();
    field.addEventListener("keydown", event => event.preventDefault(), { once: true });
    press("Tab");
    expect(field.value).toBe("");
  });

  it("puts them away with Escape for this answer, also after the page is loaded again", () => {
    const { press, shown, changed, window } = boot();
    expect(press("Escape")).toBe(true);
    expect(shown()).toBe("");
    expect(press("Escape")).toBe(false);
    changed();
    expect(shown()).toBe("");
    const storage = { "consensio.nextMessage.putAway": window.sessionStorage.getItem("consensio.nextMessage.putAway") };
    expect(boot({ storage }).shown()).toBe("");
    expect(boot({ storage, turn: { turn_id: "t2", suggested_next: "weiter" } }).shown()).toBe("weiter");
  });
});

describe("the button and the screen reader", () => {
  it("takes the words by its button, which Tab never stops at and which leaves the field its caret", () => {
    const { document, field, window } = boot({ touch: true });
    const button = document.querySelector(".next-message-take");
    expect(button.tabIndex).toBe(-1);
    expect(button.getAttribute("aria-label")).toBe("Use the suggested message");
    const down = new window.Event("pointerdown", { bubbles: true, cancelable: true });
    button.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    button.click();
    expect(field.value).toBe(WORDS);
    expect(document.activeElement).toBe(field);
  });

  it("says words and key once to who is in the field, and describes the field by them", async () => {
    const { document, field, told, next, type, changed } = boot({ turn: { turn_id: "t1" } });
    field.focus();
    next.heard("", "t1", WORDS);
    expect(told()).toBe(`Suggested next message: “${WORDS}”. Press Tab to use it.`);
    expect(field.getAttribute("aria-describedby")).toBe("agentComposerMessage nextMessageNote");
    type("n");
    expect(field.getAttribute("aria-describedby")).toBe("agentComposerMessage");
    type("");
    await vi.advanceTimersByTimeAsync(500);
    expect(document.querySelector(".next-message")).not.toBe(null);
    expect(told()).toBe("");
    // Elsewhere on the page nobody is interrupted.
    field.blur();
    changed({ turn: { turn_id: "t2", suggested_next: "weiter" } });
    expect(told()).toBe("");
    expect(document.getElementById("nextMessageNote").textContent).toContain("weiter");
  });

  it("names no key on a touch screen", () => {
    const { document } = boot({ touch: true });
    expect(document.getElementById("nextMessageNote").textContent).toBe(`Suggested next message: “${WORDS}”`);
  });
});
