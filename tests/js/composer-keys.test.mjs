import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// Typing and pasting reach the message field from anywhere in the chat, and
// nothing the person does elsewhere loses its keys (composer-keys.js).
const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

const BODY = `<aside id="appSidebar" class="sidebar"><div id="bookmarksContainer">
    <div class="bookmark" data-id="b1"><p role="button" tabindex="0">Rome</p><button class="bookmark-menu-button"></button></div></div>
    <input id="chatSearch"></aside>
  <main id="appMain"><p id="answer">An answer to read.</p><button id="copy"></button>
    <div id="agentHold"><button id="allow"></button></div>
    <textarea id="questionInput"></textarea></main>
  <div id="menu" role="menu" hidden></div><dialog id="settings"></dialog><div id="panel"><button id="inPanel"></button></div>`;

function boot({ mouse = true, attachments } = {}) {
  const ctx = loadScripts(["static/js/composer-keys.js"], { body: BODY, before(window) {
    window.matchMedia = () => ({ matches: mouse, addEventListener() {} });
    window.App = { attachments, popover: { anyOpen: () => ctx.menuOpen === true } };
  } });
  contexts.push(ctx);
  const { window, document } = ctx;
  const field = document.getElementById("questionInput");
  const at = id => document.getElementById(id);
  const press = (key, init = {}, target = document.activeElement) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const inField = () => document.activeElement === field;
  const paste = ({ text = "", files = [] }, target = document.activeElement) => {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    event.clipboardData = { files, types: [], getData: type => (type === "text/plain" ? text : "") };
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return Object.assign(ctx, { at, field, press, inField, paste });
}

describe("typing with the caret elsewhere", () => {
  it("goes into the field, and the browser writes the letter itself", () => {
    const ctx = boot();
    const event = ctx.press("H");
    expect(ctx.inField()).toBe(true);
    // Prevented, an accent, an input method or undo would break.
    expect(event.defaultPrevented).toBe(false);
  });

  it.each([["an @ with Option", "@", { altKey: true }], ["a dead key", "Dead", {}], ["an input method", "Process", { keyCode: 229 }]])(
    "takes %s", (_, key, init) => {
      const ctx = boot();
      ctx.press(key, init);
      expect(ctx.inField()).toBe(true);
    });

  it.each([["the space bar", " ", {}], ["Cmd+C", "c", { metaKey: true }], ["Ctrl+F", "f", { ctrlKey: true }],
    ["an arrow", "ArrowDown", {}], ["Tab", "Tab", {}], ["Page down", "PageDown", {}]])("leaves %s alone", (_, key, init) => {
    const ctx = boot();
    ctx.press(key, init);
    expect(ctx.inField()).toBe(false);
  });

  it("leaves marked words, other fields, a card's buttons and a panel their keys", () => {
    const ctx = boot();
    ctx.window.getSelection().selectAllChildren(ctx.at("answer"));
    ctx.press("a", {}, ctx.document.body);
    expect(ctx.inField()).toBe(false);
    ctx.window.getSelection().removeAllRanges();
    for (const id of ["chatSearch", "allow", "inPanel"]) {
      ctx.at(id).focus();
      ctx.press("a");
      expect(ctx.document.activeElement.id).toBe(id);
    }
  });

  it("waits behind a menu, a window and an open drawer", () => {
    const ctx = boot();
    const blocked = () => { ctx.press("a", {}, ctx.document.body); return !ctx.inField(); };
    ctx.menuOpen = true;
    expect(blocked()).toBe(true);
    ctx.menuOpen = false;
    ctx.at("menu").hidden = false;
    expect(blocked()).toBe(true);
    ctx.at("menu").hidden = true;
    ctx.at("settings").setAttribute("open", "");
    expect(blocked()).toBe(true);
    ctx.at("settings").removeAttribute("open");
    ctx.at("appSidebar").classList.add("active");
    expect(blocked()).toBe(true);
    ctx.at("appSidebar").classList.remove("active");
    expect(blocked()).toBe(false);
  });

  it("never opens a phone's keyboard", () => {
    const ctx = boot({ mouse: false });
    ctx.press("a");
    expect(ctx.window.App.composerKeys.arrive()).toBe(false);
    expect(ctx.inField()).toBe(false);
  });
});

describe("pasting with the caret elsewhere", () => {
  it("attaches a picture and writes words at the end of the draft", () => {
    const taken = vi.fn(clipboard => clipboard.files.length > 0);
    const ctx = boot({ attachments: { paste: taken } });
    expect(ctx.paste({ files: [{ name: "a.png" }] })).toBe(true);
    expect(taken).toHaveBeenCalledTimes(1);
    ctx.field.value = "See ";
    ctx.field.blur();
    expect(ctx.paste({ text: "this" })).toBe(true);
    expect(ctx.field.value).toBe("See this");
    expect(ctx.inField()).toBe(true);
  });

  it("leaves another field its own paste", () => {
    const ctx = boot();
    ctx.at("chatSearch").focus();
    expect(ctx.paste({ text: "Rome" })).toBe(false);
    expect(ctx.field.value).toBe("");
  });
});

describe("opening a chat", () => {
  const click = (ctx, target, init) => target.dispatchEvent(new ctx.window.MouseEvent("click", { bubbles: true, ...init }));
  const later = () => new Promise(resolve => setTimeout(resolve, 5));

  it("with the mouse puts the caret into the field, with the keyboard it stays in the list", async () => {
    const ctx = boot();
    const row = ctx.document.querySelector(".bookmark p");
    row.focus();
    click(ctx, row, { detail: 0 });
    await later();
    expect(ctx.document.activeElement).toBe(row);
    click(ctx, row, { detail: 1 });
    await later();
    expect(ctx.inField()).toBe(true);
  });

  it("not when several chats are being picked or the row's menu opens", async () => {
    const ctx = boot();
    ctx.window.App.chatSelect = { active: () => true };
    click(ctx, ctx.document.querySelector(".bookmark p"), { detail: 1 });
    await later();
    expect(ctx.inField()).toBe(false);
    ctx.window.App.chatSelect = null;
    click(ctx, ctx.document.querySelector(".bookmark-menu-button"), { detail: 1 });
    await later();
    expect(ctx.inField()).toBe(false);
  });
});
