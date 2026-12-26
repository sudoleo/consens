/**
 * The selection toolbar (asking, and Remember / Correct behind its dots) belongs to every
 * answer, including the Agent answer that is currently on screen, not only to
 * answers that already moved into the chat history.
 */
import { afterEach, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

function boot(body, more = {}) {
  const ctx = loadScripts(["static/js/memory-edit.js"], { body: body + '<textarea id="questionInput"></textarea>', before(window) {
    window.auth = { currentUser: null };
    window.App = { t: key => key, quote: { set() {}, claim() {}, focusComposer() {} }, ...more };
    window.Range.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, bottom: 20, right: 60, width: 50, height: 10 });
  } });
  ctx.window.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
  contexts.push(ctx);
  return ctx;
}

function select(ctx, element) {
  const range = ctx.document.createRange();
  range.selectNodeContents(element);
  const selection = ctx.window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  element.dispatchEvent(new ctx.window.KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
}

it.each([
  ["the current Agent answer", '<div id="agentAnswerBody"><p id="text">A current agent statement.</p></div>'],
  ["an earlier answer in the chat", '<div class="thread-history-answer"><p id="text">An earlier statement.</p></div>'],
])("offers Ask about this for %s", (_label, body) => {
  const ctx = boot(body);
  select(ctx, ctx.document.getElementById("text"));
  const menu = ctx.document.getElementById("memorySelectionMenu");
  expect(menu.hidden).toBe(false);
  expect(menu.querySelector('[data-selection-action="ask"]').hidden).toBe(false);
});

it("comes for a finger's selection too when it arrived after the finger", async () => {
  const ctx = boot('<div id="agentAnswerBody"><p id="text">A current agent statement.</p></div>', { later: { pointer: () => "touch" } });
  // Loaded to the end: from here on only the finger's selection can bring it.
  await vi.waitFor(() => expect(ctx.document.readyState).toBe("complete"));
  const range = ctx.document.createRange();
  range.selectNodeContents(ctx.document.getElementById("text"));
  ctx.window.getSelection().addRange(range);
  ctx.document.dispatchEvent(new ctx.window.Event("selectionchange"));
  await vi.waitFor(() => expect(ctx.document.getElementById("memorySelectionMenu").hidden).toBe(false));
});

it("leaves answer selections to UIKit while keeping the web question field usable", () => {
  const ctx = boot('<div id="agentAnswerBody"><p>Vienna</p></div>');
  const { window, document } = ctx;
  document.documentElement.classList.add("native-selection-menu");
  select(ctx, document.querySelector("#agentAnswerBody p"));
  const menu = document.getElementById("memorySelectionMenu");
  expect(menu.hidden).toBe(true);
  expect(window.App.selectionMenu.open("guest")).toEqual({ ask: "Ask about this" });

  window.getSelection().removeAllRanges();
  window.auth.currentUser = { uid: "first" };
  const input = document.getElementById("questionInput");
  input.value = "My question";
  input.setSelectionRange(0, input.value.length);
  input.dispatchEvent(new window.KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
  expect(menu.hidden).toBe(false);
  expect(menu.querySelector('[data-selection-action="ask"]').hidden).toBe(true);
});

it("keeps the two memory actions behind the dots until they are asked for", () => {
  const ctx = boot('<div id="agentAnswerBody"><p id="text">A current agent statement.</p></div>');
  const { window, document } = ctx;
  const shown = () => [...document.querySelectorAll("#memorySelectionMenu button:not([hidden])")]
    .map(button => button.dataset.selectionAction || button.dataset.memoryIntent);
  select(ctx, document.getElementById("text"));
  expect(shown()).toEqual(["ask"]);

  window.auth.currentUser = { uid: "first" };
  select(ctx, document.getElementById("text"));
  expect(shown()).toEqual(["ask", "more"]);
  const more = document.querySelector('[data-selection-action="more"]');
  more.click();
  expect(shown()).toEqual(["add", "correct"]);
  expect(document.activeElement.dataset.memoryIntent).toBe("add");

  select(ctx, document.getElementById("text"));
  expect(shown()).toEqual(["ask", "more"]);
  expect(more.getAttribute("aria-expanded")).toBe("false");
});

it("keeps the memory actions when the tap on the dots ends the selection", async () => {
  const ctx = boot('<div id="agentAnswerBody"><p id="text">A current agent statement.</p></div>');
  const { window, document } = ctx;
  window.auth.currentUser = { uid: "first" };
  const press = target => {
    const event = new window.Event("pointerdown", { bubbles: true });
    event.pointerType = "touch";
    target.dispatchEvent(event);
  };
  const text = document.getElementById("text");
  const menu = document.getElementById("memorySelectionMenu");
  press(text);
  select(ctx, text);
  press(menu);
  document.querySelector('[data-selection-action="more"]').click();
  document.activeElement.blur();
  window.getSelection().removeAllRanges();
  document.dispatchEvent(new window.Event("selectionchange"));
  await new Promise(resolve => setTimeout(resolve, 450));
  expect(menu.hidden).toBe(false);
  press(text);
  expect(menu.hidden).toBe(true);
});

it("only acts once on the current range and account, and sends titles to UIKit", () => {
  const ctx = boot('<div id="agentAnswerBody"><p>Same</p><p>Same</p></div>');
  const { window, document } = ctx;
  const [first, second] = document.querySelectorAll("#agentAnswerBody p");
  const asked = [];
  window.App.quote.set = text => asked.push(text);
  const menu = window.App.selectionMenu;
  select(ctx, first);
  expect(menu.open("guest")).toEqual({ ask: "Ask about this" });
  select(ctx, second);
  menu.choose("guest", "ask");
  expect(asked).toEqual([]);
  window.auth.currentUser = { uid: "first" };
  window.App.authState = { generation: 1 };
  expect(menu.open("user")).toEqual({ ask: "Ask about this", add: "Remember", correct: "Correct memory" });
  window.App.authState.generation++;
  menu.choose("user", "ask");
  expect(asked).toEqual([]);
  // A newer app draws whatever the page lists; the older one knows its keys.
  window.App.sideButton = { beside: () => ({ chatId: "c" }) };
  window.App.sideChat = { open: vi.fn() };
  expect(menu.open("list", { list: true }).map(item => [item.action, item.title, Boolean(item.symbol)])).toEqual([
    ["ask", "Ask about this", true], ["side", "Ask on the side", true],
    ["add", "Remember", true], ["correct", "Correct memory", true],
  ]);
  menu.choose("list", "side");
  expect(window.App.sideChat.open).toHaveBeenCalledOnce();
  select(ctx, second);
  menu.open("active");
  menu.choose("active", "ask");
  select(ctx, second);
  menu.choose("active", "ask");
  expect(asked).toEqual(["Same"]);
});

it("does not offer to quote your own question or change memory as a guest", () => {
  const ctx = boot('<div class="thread-ask-text" id="own">My question</div>');
  select(ctx, ctx.document.getElementById("own"));
  const menu = ctx.window.App.selectionMenu;
  expect(menu.open("guest")).toBeNull();
  ctx.window.auth.currentUser = { uid: "first" };
  expect(menu.open("user")).toEqual({ add: "Remember", correct: "Correct memory" });
});

it("does not quote a previous account's selection after a silent account change", () => {
  const ctx = boot('<div id="agentAnswerBody"><p>Private words</p></div>');
  const { window, document } = ctx;
  const quotes = [];
  window.App.sideButton = { beside: () => ({ chatId: "c" }) };
  window.App.sideChat = { open: ({ quote }) => quotes.push(quote) };
  window.auth.currentUser = { uid: "first" };
  select(ctx, document.querySelector("#agentAnswerBody p"));
  const button = document.querySelector('[data-selection-action="side"]');
  expect(button.hidden).toBe(false);
  window.auth.currentUser = { uid: "next" };
  button.click();
  expect(quotes).toEqual([]);
});

it("takes Escape before the side chat and returns focus to its field", () => {
  const ctx = boot('<aside class="side-chat"><div class="thread-history-answer"><p>Words</p></div><textarea class="side-chat-input"></textarea></aside>');
  const { window, document } = ctx;
  window.auth.currentUser = { uid: "first" };
  const field = document.querySelector(".side-chat-input");
  field.focus();
  select(ctx, document.querySelector(".thread-history-answer p"));
  const menu = document.getElementById("memorySelectionMenu");
  expect(menu.hidden).toBe(false);
  const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  field.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(menu.hidden).toBe(true);
  expect(document.activeElement).toBe(field);
});
