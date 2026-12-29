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

function boot({ mouse = true, attachments, composer } = {}) {
  const ctx = loadScripts(["static/js/composer-keys.js"], { body: BODY, before(window) {
    window.matchMedia = () => ({ matches: mouse, addEventListener() {} });
    window.App = { attachments, composer, popover: { anyOpen: () => ctx.menuOpen === true } };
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
  const paste = ({ text = "", files = [], items = [] }, target = document.activeElement) => {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    event.clipboardData = { files, items, types: [], getData: type => (type === "text/plain" ? text : "") };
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

  it("also while the field fades in with a chat that was just opened", () => {
    const ctx = boot();
    ctx.field.checkVisibility = options => !options?.opacityProperty;
    ctx.press("H");
    expect(ctx.inField()).toBe(true);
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

  it("leaves a button reached with Tab its keys, not one that was clicked", () => {
    const ctx = boot();
    const copy = ctx.at("copy");
    const matches = copy.matches.bind(copy);
    let ring = false;
    copy.matches = selector => (selector === ":focus-visible" ? ring : matches(selector));
    copy.focus();
    // The browser shows the ring with the first key after the click.
    ring = true;
    ctx.press("H");
    expect(ctx.inField()).toBe(true);
    copy.focus();
    ctx.press("H");
    expect(ctx.document.activeElement).toBe(copy);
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

  it("leaves the small line of a narrow window alone until somebody writes", () => {
    const ctx = boot();
    ctx.window.App.composer = { isNarrow: () => true, expand: vi.fn() };
    expect(ctx.window.App.composerKeys.arrive()).toBe(false);
    expect(ctx.inField()).toBe(false);
    ctx.press("a", {}, ctx.document.body);
    expect(ctx.inField()).toBe(true);
    expect(ctx.window.App.composer.expand).toHaveBeenCalled();
  });

  it("takes back its own caret when the window gets narrow, never one in use", () => {
    const ctx = boot();
    let narrow = false;
    ctx.window.App.composer = { isNarrow: () => narrow, expand: vi.fn() };
    const shrink = () => { narrow = true; ctx.window.dispatchEvent(new ctx.window.Event("resize")); narrow = false; };
    const said = () => ctx.field.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
    expect(ctx.window.App.composerKeys.arrive()).toBe(true);
    // The page's own word that the field is empty is nobody typing.
    said();
    shrink();
    expect(ctx.inField()).toBe(false);
    ctx.window.App.composerKeys.arrive();
    ctx.field.value = "a";
    said();
    ctx.field.value = "";
    shrink();
    expect(ctx.inField()).toBe(true);
    ctx.field.blur();
    ctx.window.App.composerKeys.arrive();
    ctx.field.dispatchEvent(new ctx.window.Event("pointerdown", { bubbles: true }));
    shrink();
    expect(ctx.inField()).toBe(true);
  });

  it("releases the untouched caret when the narrow layout arrives after resize", () => {
    let narrow = false, change;
    const ctx = boot({ composer: { isNarrow: () => narrow, onNarrowChange: fn => { change = fn; }, expand: vi.fn() } });
    expect(ctx.window.App.composerKeys.arrive()).toBe(true);
    ctx.window.dispatchEvent(new ctx.window.Event("resize"));
    expect(ctx.inField()).toBe(true);
    narrow = true;
    change();
    expect(ctx.inField()).toBe(false);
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

  it("forwards a file offered only through clipboard items", () => {
    const taken = vi.fn(() => true);
    const ctx = boot({ attachments: { paste: taken } });
    const items = [{ kind: "file" }];
    expect(ctx.paste({ items })).toBe(true);
    expect(taken).toHaveBeenCalledWith(expect.objectContaining({ items }));
  });

  it("drops extra trailing empty lines only at the end of a desktop draft", () => {
    const ctx = boot();
    expect(ctx.paste({ text: "  One\r\n\r\nTwo\r\n \r\n\r\n" })).toBe(true);
    expect(ctx.field.value).toBe("  One\n\nTwo");
    expect(ctx.paste({ text: " three\n\n\n" })).toBe(true);
    expect(ctx.field.value).toBe("  One\n\nTwo three");
    expect(ctx.paste({ text: "one break\r\n" })).toBe(false);
    expect(ctx.paste({ text: "\n\n" })).toBe(false);
    ctx.field.setSelectionRange(0, 3);
    expect(ctx.paste({ text: "Keep\n\n\n" })).toBe(false);
    const touch = boot({ mouse: false });
    expect(touch.paste({ text: "Touch\n\n\n" }, touch.field)).toBe(false);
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

describe("a question of the AI", () => {
  function asked(kind, inner, more = {}) {
    const ctx = boot(more);
    const host = ctx.at("agentHold");
    host.dataset.id = "h1";
    host.innerHTML = `<section class="agent-hold-card agent-ask-card ${kind}">${inner}</section>`;
    ctx.window.App.composerKeys.number(host.firstElementChild);
    ctx.settling = false;
    // What lies uppermost at a point; jsdom has no layout.
    ctx.top = null;
    ctx.document.elementFromPoint = () => ctx.top || ctx.asking;
    for (const button of host.querySelectorAll("button")) {
      button.getBoundingClientRect = () => { ctx.asking = button; return { left: 10, top: 10, width: 40, height: 20 }; };
    }
    ctx.window.App.holdGuard = { settling: node => node === host && ctx.settling };
    ctx.clicks = [];
    host.addEventListener("click", event => ctx.clicks.push(event.target.textContent));
    return ctx;
  }
  const CHOICES = `<div class="agent-hold-actions"><button class="agent-ask-choice">Red</button><button class="agent-ask-choice">Blue</button></div>`;

  it.each(["is-choice", "is-question"])("is answered with its digit from the empty field and from the page (%s)", kind => {
    const ctx = asked(kind, CHOICES);
    expect([...ctx.document.querySelectorAll(".agent-ask-choice")].map(button => button.dataset.key)).toEqual(["1", "2"]);
    ctx.field.focus();
    expect(ctx.press("2").defaultPrevented).toBe(true);
    ctx.field.blur();
    ctx.press("1");
    expect(ctx.clicks).toEqual(["Blue", "Red"]);
    // No third answer: the digit is a letter like any other.
    expect(ctx.press("3").defaultPrevented).toBe(false);
  });

  it("leaves a digit in a message alone, one meant for a menu, and one that came before the card could be read", () => {
    const ctx = asked("is-question", CHOICES);
    ctx.field.focus();
    ctx.field.value = "Room ";
    expect(ctx.press("1").defaultPrevented).toBe(false);
    ctx.field.value = "";
    ctx.menuOpen = true;
    ctx.press("1");
    ctx.menuOpen = false;
    ctx.press("1", { metaKey: true });
    ctx.settling = true;
    // It is swallowed, or the field would hold a "1" when the card is ready.
    expect(ctx.press("1").defaultPrevented).toBe(true);
    expect(ctx.clicks).toEqual([]);
  });

  it("is not answered by a digit while it cannot be seen", () => {
    const ctx = asked("is-question", CHOICES);
    const host = ctx.at("agentHold");
    ctx.field.focus();
    const says = () => { const taken = ctx.press("1").defaultPrevented; return [taken, ctx.clicks.length]; };
    // Something lies over it, or it is scrolled out of its card.
    ctx.top = ctx.at("answer");
    expect(says()).toEqual([false, 0]);
    ctx.top = null;
    // Another view covers the chat.
    ctx.document.querySelector(".agent-ask-choice").checkVisibility = () => false;
    expect(says()).toEqual([false, 0]);
    ctx.document.querySelector(".agent-ask-choice").checkVisibility = () => true;
    // Another chat loads: the card is still the one of the chat before.
    ctx.window.App.runRegistry = { opening: () => "b2" };
    expect(says()).toEqual([false, 0]);
    ctx.window.App.runRegistry = { opening: () => "" };
    // Answered, on its way out.
    delete host.dataset.id;
    expect(says()).toEqual([false, 0]);
    host.dataset.id = "h1";
    expect(says()).toEqual([true, 1]);
  });

  it("takes several answers, and sends them with Enter", () => {
    const ctx = asked("is-question", `<div class="agent-ask-rows"><button class="agent-ask-row" role="checkbox" aria-checked="false">Red</button>
      <button class="agent-ask-row" role="checkbox" aria-checked="false">Blue</button></div>
      <div class="agent-hold-actions"><button class="btn agent-hold-continue">Send answer</button></div>`);
    ctx.field.focus();
    expect(ctx.press("Enter").defaultPrevented).toBe(false);
    ctx.press("2");
    ctx.document.querySelectorAll(".agent-ask-row")[1].setAttribute("aria-checked", "true");
    ctx.press("Enter");
    expect(ctx.clicks).toEqual(["Blue", "Send answer"]);
  });

  it.each([["a permission", "is-command"], ["a confirmation", "is-confirm"], ["a key", "is-secret"], ["the browser", "is-browser"], ["a pause", ""]])("never lets %s through on one key", (_, kind) => {
    const ctx = asked(kind, `<div class="agent-hold-actions"><button class="agent-ask-choice agent-hold-deny">Stop here</button>
      <button class="agent-ask-choice agent-hold-continue">Allow once</button></div>`);
    ctx.field.focus();
    for (const key of ["1", "2", "Enter", "y"]) ctx.press(key);
    expect(ctx.clicks).toEqual([]);
    expect(ctx.document.querySelector("[data-key]")).toBeNull();
  });

  it("stays with its buttons on a phone", () => {
    const ctx = asked("is-choice", CHOICES, { mouse: false });
    ctx.press("1", {}, ctx.field);
    expect(ctx.clicks).toEqual([]);
  });
});
