/**
 * Commands by name: the palette (command-palette.js), the shortcuts
 * (commands.js, shortcuts.js), the "/" menu and arrow up (composer-slash.js), and the
 * saved prompts behind them (saved-prompts.js).
 */
import { afterEach, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

const FILES = ["static/js/app-core.js", "static/js/composer-keys.js", "static/js/chat-search.js", "static/js/commands.js", "static/js/shortcuts.js", "static/js/saved-prompts.js", "static/js/command-palette.js", "static/js/composer-slash.js"];
const BODY = `<button id="newRunButton"></button><button id="bookmarkSearchTrigger"></button><button id="sideChatButton" hidden></button><button class="sidebar-toggle"></button>
  <div id="threadHistory"><p data-question="First?"></p><p data-question="Second?"></p></div><p id="threadAskText" data-question="Third?"></p>
  <div class="chat-input-container"><textarea id="questionInput"></textarea><button id="attachPromptsOption" hidden></button></div>`;
const PROMPT = { id: "sp_1", name: "Review a contract", text: "Read this contract and list the risks." };
const CHATS = [{ id: "b1", title: "Trip to Rome" }, { id: "b2", title: "New bicycle", query: "Which one?" }, { id: "b3", title: "Résumé" }];

function boot({ platform = "MacIntel", signedIn = true, answer } = {}) {
  const calls = [];
  const ctx = loadScripts(FILES, { body: BODY, before(window) {
    Object.defineProperty(window.navigator, "platform", { configurable: true, get: () => platform });
    window.auth = { currentUser: signedIn ? { uid: "a", getIdToken: async () => "token" } : null };
    window.localStorage.setItem("consens.savedPrompts.v1", JSON.stringify({ uid: "a", prompts: [PROMPT] }));
    window.App = { modalDialog: {
      bind(dialog, config) { dialog._config = config; },
      open(dialog, { focus } = {}) { dialog.setAttribute("open", ""); focus?.focus(); },
      close(dialog) { dialog.removeAttribute("open"); dialog._config?.onClose?.(); } }, toast: vi.fn() };
    window.CSS = { escape: value => value };
    window.bookmarksData = CHATS;
    window.openBookmark = vi.fn();
    window.Element.prototype.scrollIntoView = () => {};
    window.fetch = async (path, options = {}) => {
      calls.push([options.method, path, options.body && JSON.parse(options.body)]);
      const data = answer?.(path, options) || {};
      return { ok: !data.status, status: data.status || 200, text: async () => JSON.stringify(data), json: async () => data };
    };
  } });
  contexts.push(ctx);
  const { window, document } = ctx;
  const field = document.getElementById("questionInput");
  field.focus();
  const press = (key, init = {}, target = document.activeElement) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const type = (text, input = document.activeElement) => {
    input.value = text;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const clicked = id => { const run = vi.fn(); document.querySelector(id).addEventListener("click", run); return run; };
  return { ...ctx, calls, field, press, type, clicked, App: window.App };
}
const names = ctx => [...ctx.document.querySelectorAll(".palette-name")].map(node => node.textContent);
const slash = ctx => [...ctx.document.querySelectorAll("#slashMenu:not([hidden]) .slash-name")].map(node => node.textContent);
const palette = ctx => ctx.document.getElementById("commandPalette");

it.each([["MacIntel", { metaKey: true }, { ctrlKey: true }], ["Win32", { ctrlKey: true }, { metaKey: true }]])(
  "opens the palette with the platform's own key only (%s)", (platform, own, other) => {
    // On a Mac, Ctrl+K deletes to the end of the line in any field.
    const ctx = boot({ platform });
    expect(ctx.press("k", other)).toBe(false);
    expect(palette(ctx)).toBeNull();
    expect(ctx.press("k", own)).toBe(true);
    expect(palette(ctx).open).toBe(true);
    ctx.press("k", own);
    expect(palette(ctx).open).toBe(false);
  });

it("finds chats and commands by the starts of their words, without accents", () => {
  const ctx = boot();
  ctx.press("k", { metaKey: true });
  expect(names(ctx).slice(0, 4)).toEqual(["Trip to Rome", "New bicycle", "Résumé", "New chat"]);
  ctx.type("resume");
  expect(names(ctx)).toEqual(["Résumé"]);
  ctx.type("rome trip");
  expect(names(ctx)).toEqual(["Trip to Rome"]);
  ctx.type("new");
  expect(names(ctx).slice(0, 1)).toEqual(["New chat"]);
  expect(names(ctx)).toContain("New bicycle");
  ctx.type("zzz");
  expect(names(ctx)).toEqual([]);
});

it("finds projects by name, their page, and what can be done with the open chat", () => {
  const ctx = boot();
  const pinned = vi.fn(), renamed = vi.fn();
  ctx.document.body.insertAdjacentHTML("beforeend", '<button id="sidebarProjects"></button>');
  ctx.App.watch = { openProject: vi.fn(), openProjects: vi.fn() };
  ctx.App.chatProjects = { all: () => [{ id: "p1", name: "Move to Leipzig" }], nameOf: () => "" };
  let open = "";
  ctx.App.chatTitle = { chat: () => open, can: () => Boolean(open), rename: renamed };
  ctx.App.chatRow = { actions: id => (id ? [{ action: "pin", label: "Pin", run: pinned }] : []) };
  ctx.press("k", { metaKey: true });
  ctx.type("rename");
  expect(names(ctx)).toEqual([]);
  ctx.type("project");
  expect(names(ctx).slice(0, 3)).toEqual(["Projects", "New project", "Move to Leipzig"]);
  ctx.type("leipz");
  expect(names(ctx)).toEqual(["Move to Leipzig"]);
  ctx.press("Enter");
  expect(ctx.App.watch.openProject).toHaveBeenCalledWith("p1", { focus: true });
  open = "b1";
  for (const [words, name, ran] of [["rename", "Rename this chat", renamed], ["pin", "Pin this chat", pinned]]) {
    ctx.press("k", { metaKey: true });
    ctx.type(words);
    expect(names(ctx)).toContain(name);
    expect(names(ctx)).not.toContain("Unpin this chat");
    ctx.press("Enter");
    expect(ran).toHaveBeenCalledTimes(1);
  }
});

it("lists the newest chats first, wherever they are kept", () => {
  const ctx = boot();
  const at = day => `2026-12-${day}T10:00:00Z`;
  ctx.window.bookmarksData = [{ id: "b1", title: "Trip to Rome", timestamp: at(20) }, { id: "b2", title: "Trip to Oslo", timestamp: at(10) },
    { id: "pc_mac_1", title: "Trip on the Mac", timestamp: at(15) }];
  ctx.press("k", { metaKey: true });
  expect(names(ctx).slice(0, 3)).toEqual(["Trip to Rome", "Trip on the Mac", "Trip to Oslo"]);
  ctx.type("trip");
  expect(names(ctx).slice(0, 3)).toEqual(["Trip to Rome", "Trip on the Mac", "Trip to Oslo"]);
});

it("keeps the marked row when the words of the chats arrive under it", async () => {
  const hit = { bookmark_id: "b3", turn_id: "t", place: "answer", before: "a ", match: "bicycle", after: " ride" };
  const ctx = boot({ answer: path => path === "/bookmarks/search" ? { results: [hit] } : {} });
  ctx.App.chatScroll = { returnTo: vi.fn() };
  ctx.press("k", { metaKey: true });
  ctx.type("bicycle");
  expect(names(ctx)).toEqual(["New bicycle"]);
  await vi.waitFor(() => expect(names(ctx)).toEqual(["New bicycle", "Résumé"]));
  expect(ctx.document.querySelector('.palette-row[aria-selected="true"] .palette-name').textContent).toBe("New bicycle");
  ctx.press("ArrowDown");
  ctx.press("Enter");
  expect(palette(ctx).open).toBe(false);
  expect(ctx.window.openBookmark).toHaveBeenCalledWith("b3", expect.objectContaining({ turnId: expect.any(String) }));
  expect(ctx.App.chatScroll.returnTo).toHaveBeenCalled();
});

it("runs a shortcut through its button, and only while the button is there", () => {
  const ctx = boot();
  const started = ctx.clicked("#newRunButton");
  expect(ctx.document.getElementById("newRunButton").getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+O");
  expect(ctx.press("o", { metaKey: true })).toBe(false);
  expect(ctx.press("O", { metaKey: true, shiftKey: true })).toBe(true);
  expect(started).toHaveBeenCalledTimes(1);
  ctx.document.getElementById("newRunButton").disabled = true;
  expect(ctx.press("O", { metaKey: true, shiftKey: true })).toBe(false);
  // Shift makes the slash on a German keyboard.
  expect(ctx.press("/", { metaKey: true, shiftKey: true })).toBe(true);
  expect(ctx.document.getElementById("shortcutsDialog").open).toBe(true);
  // What a command would change lies behind the dialog.
  ctx.document.getElementById("newRunButton").disabled = false;
  expect(ctx.press("O", { metaKey: true, shiftKey: true })).toBe(false);
});

it.each([["MacIntel", "⇧⌘O", "⌘K"], ["Win32", "Ctrl+Shift+O", "Ctrl+K"]])("gives a button's hint the keys that do the same (%s)", (platform, start, search) => {
  const { document } = boot({ platform });
  expect(document.getElementById("newRunButton").dataset.shortcut).toBe(start);
  expect(document.getElementById("bookmarkSearchTrigger").dataset.shortcut).toBe(search);
});

it("goes to the chat that waits for the person: a question, then a failure, then an unread answer", () => {
  const ctx = boot();
  const next = () => ctx.press("ArrowDown", { altKey: true, shiftKey: true });
  const task = (id, state, ended = 0, since = 1) => ({ id, state, ended, since });
  let tasks = [task("busy", "running"), task("late", "done", 9), task("early", "done", 5), task("broken", "failed", 7), task("asks", "asking"), task("asks too", "asking", 0, 2)];
  let open = "";
  ctx.App.agentChat = { openChat: () => open };
  expect(next()).toBe(false);
  ctx.App.connectTasks = { all: () => tasks };
  const visited = [];
  ctx.window.openBookmark = id => { visited.push(id); open = id; tasks = tasks.filter(one => one.id !== id || one.state === "asking"); };
  for (let i = 0; i < 6; i += 1) expect(next()).toBe(true);
  // Both questions are still open, and what is behind them has its turn.
  expect(visited).toEqual(["asks", "asks too", "broken", "asks", "asks too", "early"]);
  expect(ctx.press("ArrowDown", { altKey: true })).toBe(false);
  ctx.type("Words move the caret");
  expect(next()).toBe(false);
  expect(ctx.App.commands.keysOf({ keys: { key: "ArrowDown", alt: true, shift: true } })).toBe("⌥⇧↓");
});

it("offers the skills of a chat on the user's computer and writes their name into the field", () => {
  const ctx = boot();
  ctx.type("/lett");
  expect(slash(ctx)).toEqual([]);
  ctx.App.connectTools = { skills: () => ["letters"] };
  ctx.type("");
  ctx.type("/lett");
  expect(slash(ctx)).toEqual(["/letters"]);
  ctx.press("Enter");
  expect(ctx.field.value).toBe("/letters ");
  // The name stands there now: the list stays away and Enter sends again.
  expect(slash(ctx)).toEqual([]);
  expect(ctx.press("Enter")).toBe(false);
});

it("offers prompts and commands after a slash and leaves every other message alone", () => {
  const ctx = boot();
  const started = ctx.clicked("#newRunButton");
  ctx.type("/");
  expect(slash(ctx).slice(0, 2)).toEqual(["Review a contract", "/new"]);
  expect(slash(ctx)).not.toContain("/side");
  ctx.type("/contr");
  expect(slash(ctx)).toEqual(["Review a contract"]);
  expect(ctx.press("Enter")).toBe(true);
  expect(ctx.field.value).toBe(PROMPT.text);
  ctx.type("/new");
  expect(ctx.press("Enter")).toBe(true);
  expect(ctx.field.value).toBe("");
  expect(started).toHaveBeenCalledTimes(1);
  for (const text of ["/etc/hosts is empty", "/etc", "a /new", "/new\nline"]) {
    ctx.type(text);
    expect(slash(ctx), text).toEqual([]);
    expect(ctx.press("Enter"), text).toBe(false);
  }
  ctx.type("");
  ctx.type("/new");
  expect(ctx.press("Escape")).toBe(true);
  expect(ctx.press("Enter")).toBe(false);
  ctx.type("/ne");
  expect(slash(ctx)).toEqual([]);
});

it("does not recall the old chat's question while opening another chat", () => {
  const ctx = boot();
  ctx.App.runRegistry = { opening: () => "new-chat" };
  ctx.press("ArrowUp");
  expect(ctx.field.value).toBe("");
  ctx.App.runRegistry.opening = () => "";
  expect(ctx.press("ArrowUp")).toBe(true);
  expect(ctx.field.value).toBe("Third?");
});

it("brings earlier questions back with the arrow and never over typed words", () => {
  const ctx = boot();
  expect(ctx.press("ArrowDown")).toBe(false);
  ctx.press("ArrowUp");
  expect(ctx.field.value).toBe("Third?");
  ctx.press("ArrowUp");
  ctx.press("ArrowUp");
  expect(ctx.field.value).toBe("First?");
  expect(ctx.press("ArrowUp")).toBe(true);
  expect(ctx.field.value).toBe("First?");
  ctx.press("ArrowDown");
  expect(ctx.field.value).toBe("Second?");
  ctx.type("Second? Really");
  expect(ctx.press("ArrowUp")).toBe(false);
  expect(ctx.field.value).toBe("Second? Really");
  ctx.type("Third?");
});

it("goes on with the arrow into messages the page has not loaded yet", async () => {
  const ctx = boot();
  const asks = [];
  ctx.App.followup = { waitingQuestions: () => asks, further: vi.fn(async () => (asks.length ? false : Boolean(asks.push("Zeroth?")))) };
  for (let i = 0; i < 4; i += 1) ctx.press("ArrowUp");
  await vi.waitFor(() => expect(ctx.field.value).toBe("Zeroth?"));
  expect(ctx.press("ArrowUp")).toBe(true);
  await Promise.resolve();
  expect(ctx.field.value).toBe("Zeroth?");
  // Typed on while the page was on its way: the words stay.
  ctx.App.followup.further = async () => { ctx.type("Zeroth? More"); return true; };
  ctx.press("ArrowUp");
  await Promise.resolve();
  expect(ctx.field.value).toBe("Zeroth? More");
});

it("has the messages written into a running answer too, but not an agent's", () => {
  const ctx = boot();
  ctx.document.getElementById("threadAskText").insertAdjacentHTML("afterend", `<p class="agent-user-note" data-own><span>You</span><span class="agent-user-note-text">Only the deposit</span></p>
    <p class="agent-user-note"><span>Agent</span><span class="agent-user-note-text">On it</span></p>`);
  ctx.press("ArrowUp");
  expect(ctx.field.value).toBe("Only the deposit");
  ctx.press("ArrowUp");
  expect(ctx.field.value).toBe("Third?");
});

it("waits for a separate shortcut to save the prompt being composed", async () => {
  const prompt = { name: "契約", text: "日本語" };
  const ctx = boot({ answer: () => ({ prompt: { id: "sp_2", ...prompt } }) });
  ctx.App.savedPrompts.open({ text: prompt.text });
  ctx.document.getElementById("savedPromptName").value = prompt.name;
  const field = ctx.document.getElementById("savedPromptText");
  for (const ime of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    expect(ctx.press("Enter", { metaKey: true, ...ime }, field)).toBe(false);
  }
  await Promise.resolve();
  expect(ctx.calls.filter(([method]) => method === "POST")).toEqual([]);
  expect(ctx.press("Enter", { metaKey: true }, field)).toBe(true);
  await vi.waitFor(() => expect(ctx.calls.filter(([method]) => method === "POST")).toEqual([
    ["POST", "/prompts", prompt],
  ]));
});

it("saves a prompt, keeps it for the next visit and forgets it at logout", async () => {
  const made = { id: "sp_2", name: "Mail", text: "Write a mail." };
  const ctx = boot({ answer: (path, { method }) => method === "POST" ? { prompt: made } : { prompts: [PROMPT] } });
  ctx.type("Write a mail.");
  expect(ctx.App.commands.run("save-prompt")).toBe(true);
  const dialog = ctx.document.getElementById("savedPromptsDialog");
  expect(ctx.document.getElementById("savedPromptText").value).toBe("Write a mail.");
  // Half-written: a click beside the dialog keeps it.
  expect(dialog._config.keepOpen()).toBe(true);
  dialog.querySelector('[data-action="save"]').click();
  expect(ctx.calls.filter(call => call[0] === "POST")).toEqual([]);
  ctx.document.getElementById("savedPromptName").value = "Mail";
  dialog.querySelector('[data-action="save"]').click();
  await vi.waitFor(() => expect(ctx.App.savedPrompts.list()).toEqual([PROMPT, made]));
  expect(ctx.calls.find(call => call[0] === "POST")).toEqual(["POST", "/prompts", { name: "Mail", text: "Write a mail." }]);
  expect(JSON.parse(ctx.window.localStorage.getItem("consens.savedPrompts.v1")).prompts).toHaveLength(2);
  ctx.window.auth.currentUser = null;
  ctx.window.dispatchEvent(new ctx.window.CustomEvent("consensio:auth-state", { detail: { uid: "" } }));
  expect(ctx.App.savedPrompts.list()).toEqual([]);
  expect(ctx.window.localStorage.getItem("consens.savedPrompts.v1")).toBeNull();
});

it("puts a deleted prompt back when the server refuses", async () => {
  const ctx = boot({ answer: (path, { method }) => method === "DELETE" ? { status: 500 } : { prompts: [PROMPT] } });
  ctx.App.savedPrompts.open();
  const dialog = ctx.document.getElementById("savedPromptsDialog");
  dialog.querySelector(".prompt-edit").click();
  dialog.querySelector('[data-action="delete"]').click();
  expect(ctx.App.savedPrompts.list()).toEqual([]);
  await vi.waitFor(() => expect(ctx.App.savedPrompts.list()).toEqual([PROMPT]));
  expect(ctx.App.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
});

it("stops the answer with Escape, unless the key or the draft means something else", () => {
  const ctx = boot();
  const cancel = vi.fn(() => true);
  ctx.App.runRegistry = { visible: () => ({ runId: "r1" }), cancel };
  expect(ctx.press("Escape")).toBe(false);
  ctx.window.isRunActive = () => true;
  // A draft stays what it is; so does the shortcut to the field.
  ctx.type("half a thought");
  expect(ctx.press("Escape")).toBe(false);
  ctx.type("");
  ctx.press("Escape", { shiftKey: true });
  expect(ctx.press("Escape", { isComposing: true })).toBe(false);
  // The menu takes the key that closes it, and only the next one stops.
  ctx.type("/new");
  expect(slash(ctx).length).toBeGreaterThan(0);
  ctx.press("Escape");
  expect(cancel).not.toHaveBeenCalled();
  ctx.type("");
  expect(ctx.press("Escape")).toBe(true);
  expect(cancel).toHaveBeenCalledWith("r1", "user");
  // Outside the field a draft does not count: Stop, not Send.
  ctx.type("half a thought");
  ctx.field.blur();
  expect(ctx.press("Escape", {}, ctx.document.body)).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(2);
});

it("does not stop a chat behind the usage page with Escape from the sidebar", () => {
  const ctx = boot();
  const cancel = vi.fn(() => true);
  ctx.App.runRegistry = { visible: () => ({ runId: "r1" }), cancel };
  ctx.window.isRunActive = () => true;
  const button = ctx.document.createElement("button");
  const sidebar = ctx.document.createElement("aside");
  sidebar.id = "appSidebar";
  ctx.document.body.append(sidebar);
  sidebar.append(button);
  ctx.document.body.classList.add("is-watch-view");
  button.focus();
  ctx.press("Escape");
  expect(cancel).not.toHaveBeenCalled();
  ctx.document.body.classList.remove("is-watch-view");
  ctx.press("Escape");
  expect(cancel).toHaveBeenCalledWith("r1", "user");
});

it("keeps the chat shortcuts beside a docked reader and leaves the reader its keys", () => {
  const ctx = boot();
  const dialog = ctx.document.createElement("dialog");
  dialog.className = "answer-reader-dialog is-docked";
  dialog.open = true;
  ctx.document.body.append(dialog);
  const started = ctx.clicked("#newRunButton");
  const shortcut = { metaKey: true, shiftKey: true };
  expect(ctx.press("O", shortcut, dialog)).toBe(false);
  expect(ctx.press("O", shortcut, ctx.field)).toBe(true);
  expect(started).toHaveBeenCalledOnce();
  expect(ctx.press("k", { metaKey: true }, ctx.field)).toBe(true);
  expect(palette(ctx).open).toBe(true);
  expect(ctx.press("O", shortcut, ctx.field)).toBe(false);
  expect(started).toHaveBeenCalledOnce();
  ctx.App.modalDialog.close(palette(ctx));
  dialog.classList.remove("is-docked");
  expect(ctx.press("k", { metaKey: true }, ctx.field)).toBe(false);
});

it("a dialog that closes on Escape does not stop the answer behind it", () => {
  const ctx = boot();
  const cancel = vi.fn(() => true);
  ctx.App.runRegistry = { visible: () => ({ runId: "r1" }), cancel };
  ctx.window.isRunActive = () => true;
  const dialog = ctx.document.createElement("dialog");
  dialog.setAttribute("open", "");
  ctx.document.body.append(dialog);
  dialog.addEventListener("keydown", () => dialog.removeAttribute("open"));
  ctx.press("Escape", {}, dialog);
  expect(cancel).not.toHaveBeenCalled();
});

it("goes to the next chat with Option and an arrow, except where that moves the caret", () => {
  const { window, field, press, document } = boot();
  const steps = [];
  window.App.chatList = { neighbour: step => step > 0, openNeighbour: step => steps.push(step) };
  expect(press("ArrowDown", { altKey: true })).toBe(true);
  // Nothing above it, and a plain arrow is not a shortcut.
  expect(press("ArrowUp", { altKey: true })).toBe(false);
  document.body.tabIndex = -1;
  press("ArrowDown", {}, document.body);
  field.value = "Two\nlines";
  expect(press("ArrowDown", { altKey: true })).toBe(false);
  expect(steps).toEqual([1]);
});
