import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ROOT, loadScripts } from "./helpers/appWindow.mjs";
import { later } from "./helpers/navigation.mjs";

// /app#chat=<id> (chat-address.js): a reload opens the chat that was read,
// Back and Forward go from chat to chat, and nothing about it is painted
// after the start screen.
const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

const META = `<meta id="appBootstrapConfig" data-firebase-api-key="k" data-model-families="[]" data-max-run-families="6"
    data-consensus-presets="[]" data-default-consensus-preset="&quot;fast&quot;">`;
const BODY = `
  <aside id="appSidebar" class="sidebar"><button id="newRunButton"></button>
    <div id="bookmarksContainer"><div class="bookmark" data-id="b1"><p>One</p></div></div></aside>
  <main id="appMain" class="container"><div class="input-section"><textarea id="questionInput"></textarea></div></main>`;
const token = uid => `x.${Buffer.from(JSON.stringify({ user_id: uid })).toString("base64url")}.y`;

function load(address = "/app", { signedIn = true, chats = ["b1", "b2", "b3"], drafts, native = false } = {}) {
  let body = null;
  const ctx = loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/composer-autosize.js", "static/js/app-bootstrap.js",
    "static/js/run-registry.js", "static/js/chat-address.js", "static/js/dictated-text.js", "static/js/composer-drafts.js"], { body: BODY, before(window) {
    // The head bundle runs before there is a body.
    window.document.head.innerHTML = META;
    body = window.document.body;
    body.classList.add("is-hero");
    body.remove();
    if (native) window.document.documentElement.classList.add("native-chat");
    window.history.replaceState(null, "", address);
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    if (signedIn) window.localStorage.setItem("id_token", token("u1"));
    if (drafts) window.sessionStorage.setItem("consensio.composerDrafts.v1", JSON.stringify({ uid: "u1", drafts }));
    window.open = vi.fn();
  } });
  contexts.push(ctx);
  const { window, document } = ctx;
  document.documentElement.append(body);
  const registry = window.App.runRegistry;
  const opened = [];
  // What firebase.js does: announce, load, show; the registry gives back a
  // chat it cannot get. `slow` holds the answer for a chat until it resolves.
  const slow = {};
  window.openBookmark = (id, options) => registry.choose(id, async wanted => {
    opened.push([id, options?.quiet === true]);
    registry.beginOpening(id);
    await slow[id];
    if (!wanted()) return undefined;
    if (!chats.includes(id)) return false;
    document.body.classList.remove("is-hero", "chat-opening");
    document.querySelectorAll(".thread-opening").forEach(node => node.remove());
    registry.showSavedView({ bookmarkId: id }, { bookmarkId: id, chatId: `c-${id}` });
    return true;
  }, options);
  document.getElementById("newRunButton").addEventListener("click", () => {
    registry.clearVisible();
    document.body.classList.add("is-hero");
  });
  const auth = uid => {
    window.__consensioAuthState = { known: true, uid };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid } }));
  };
  const at = () => window.location.pathname + window.location.search + window.location.hash;
  const go = async step => { window.history.go(step); await later(40); };
  // The bundles of the page are there.
  const ready = async (uid = "u1") => { document.dispatchEvent(new window.Event("DOMContentLoaded")); auth(uid); await later(); };
  return Object.assign(ctx, { registry, opened, slow, auth, at, go, ready, shown: () => registry.getSelectedConversationIdentity()?.bookmarkId || "" });
}

describe("the address of a chat", () => {
  it("drops the helper target if a different account arrives during startup", async () => {
    const ctx = load(`/app#chat=b1&question=${"a".repeat(32)}`);
    const openQuestion = vi.fn();
    ctx.window.App.connectPanel = { openQuestion };
    await ctx.ready("other");
    expect(openQuestion).not.toHaveBeenCalled();
  });

  it("uses a notification target once and leaves only the chat in history", async () => {
    const key = "a".repeat(32);
    const ctx = load(`/app#chat=b1&question=${key}`);
    const openQuestion = vi.fn();
    ctx.window.App.connectPanel = { openQuestion };
    await ctx.ready();
    expect(ctx.at()).toBe("/app#chat=b1");
    expect(openQuestion.mock.calls).toEqual([["b1", key]]);
  });

  it("follows what is on screen, and Back and Forward go from chat to chat", async () => {
    const ctx = load();
    await ctx.ready();
    expect(ctx.at()).toBe("/app");
    await ctx.window.openBookmark("b1");
    await ctx.window.openBookmark("b2");
    await later();
    expect(ctx.at()).toBe("/app#chat=b2");
    await ctx.go(-1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
    await ctx.go(1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b2", "b2"]);
    await ctx.go(-2);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app", ""]);
    // Going back wrote no entry of its own.
    await ctx.go(2);
    expect(ctx.shown()).toBe("b2");
  });

  it("Back leaves a chat that still loads for the one before it", async () => {
    const ctx = load();
    await ctx.ready();
    await ctx.window.openBookmark("b1");
    await later();
    let answer;
    const quick = ctx.window.openBookmark;
    // As firebase.js: a load that is over by then draws nothing.
    ctx.window.openBookmark = async (id, options) => {
      if (id !== "b2") return quick(id, options);
      ctx.registry.beginOpening(id);
      await new Promise(resolve => { answer = resolve; });
      if (ctx.registry.opening() !== id) return undefined;
      ctx.registry.showSavedView({ bookmarkId: id }, { bookmarkId: id, chatId: id });
      return true;
    };
    ctx.window.openBookmark("b2");
    await later();
    await ctx.go(-1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
    answer();
    await later();
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);

    // Forward to it and back to the start screen before it is there.
    await ctx.go(-1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app", ""]);
    await ctx.go(2);
    expect(ctx.registry.opening()).toBe("b2");
    await ctx.go(-2);
    answer();
    await later();
    expect([ctx.at(), ctx.shown(), ctx.registry.opening()]).toEqual(["/app", "", ""]);
  });

  it("opens a chat this browser has kept before Firebase answers, and leaves it if nobody is signed in", async () => {
    for (const uid of ["u1", null]) {
      const ctx = load("/app#chat=b1");
      ctx.window.App.authState = { expecting: "u1" };
      ctx.window.App.keptChats = { view: async id => (id === "b1" ? { turns: [] } : null) };
      ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
      await later();
      expect(ctx.shown()).toBe("b1");
      // As firebase.js clears the page of somebody who is signed out.
      if (!uid) ctx.registry.clearAll();
      ctx.auth(uid);
      await later();
      expect(ctx.opened).toEqual([["b1", true]]);
      expect([ctx.at(), ctx.shown()]).toEqual(uid ? ["/app#chat=b1", "b1"] : ["/app", ""]);
    }
  });

  it("waits for Firebase with a chat this browser has not kept", async () => {
    const ctx = load("/app#chat=b1");
    ctx.window.App.authState = { expecting: "u1" };
    ctx.window.App.keptChats = { view: async () => null };
    ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
    await later();
    expect(ctx.opened).toEqual([]);
    ctx.auth("u1");
    await later();
    expect(ctx.shown()).toBe("b1");
  });

  it("goes back to the chat on screen when the next one cannot be opened, without a step", async () => {
    const ctx = load();
    await ctx.ready();
    await ctx.window.openBookmark("b1");
    await later();
    await ctx.window.openBookmark("gone");
    await later(60);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
    // Nor is the open chat left when it fails to load again.
    ctx.registry.beginOpening("b1");
    ctx.registry.failOpening();
    await later(60);
    expect(ctx.at()).toBe("/app#chat=b1");
    await ctx.go(-1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app", ""]);
  });

  it("three chats chosen in a row leave the last one, with its address and its draft", async () => {
    const ctx = load("/app", { drafts: [["b1", "one"], ["b3", "three"]] });
    await ctx.ready();
    const all = ["b1", "b2", "b3"].map(id => ctx.window.openBookmark(id));
    await Promise.all(all);
    await later();
    expect([ctx.at(), ctx.shown(), ctx.document.getElementById("questionInput").value]).toEqual(["/app#chat=b3", "b3", "three"]);
    await ctx.window.openBookmark("b1");
    expect(ctx.document.getElementById("questionInput").value).toBe("one");
  });

  it("only replaces in the iPhone app, whose back gesture is its own", async () => {
    const ctx = load("/app", { native: true });
    await ctx.ready();
    const before = ctx.window.history.length;
    await ctx.window.openBookmark("b1");
    await ctx.window.openBookmark("b2");
    await later();
    expect(ctx.at()).toBe("/app#chat=b2");
    expect(ctx.window.history.length).toBe(before);
  });

  it("gives none to a temporary chat or to a message still on its way", async () => {
    const ctx = load();
    await ctx.ready();
    ctx.registry.showSavedView({}, { bookmarkId: "t1", chatId: "c", temporary: true });
    await later();
    expect(ctx.at()).toBe("/app");
    const run = ctx.registry.create({ question: "Q", bookmarkId: "n1", config: { executionMode: "agent" }, metadata: { unsent: true } });
    await later();
    expect(ctx.at()).toBe("/app");
    ctx.registry.update(run.runId, context => { context.metadata.unsent = false; });
    await later();
    expect(ctx.at()).toBe("/app#chat=n1");
  });

  it("a window over the chat goes first, and the step back is taken back", async () => {
    const ctx = load();
    await ctx.ready();
    await ctx.window.openBookmark("b1");
    await ctx.window.openBookmark("b2");
    await later();
    const dialog = ctx.document.createElement("dialog");
    dialog.setAttribute("open", "");
    ctx.document.body.append(dialog);
    ctx.window.App.modalDialog = { close: node => node.removeAttribute("open") };
    await ctx.go(-1);
    expect(dialog.hasAttribute("open")).toBe(false);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b2", "b2"]);
    await ctx.go(-1);
    expect(ctx.shown()).toBe("b1");
  });

  it("the app's own windows go first too, and one that is saving stays", async () => {
    const ctx = load();
    await ctx.ready();
    const { window, document } = ctx;
    window.eval(readFileSync(path.join(ROOT, "static/js/memory-edit.js"), "utf8"));
    await ctx.window.openBookmark("b1");
    await ctx.window.openBookmark("b2");
    await later();
    const memory = document.getElementById("memoryEditBackdrop");
    memory.hidden = false;
    await ctx.go(-1);
    expect([memory.hidden, ctx.at(), ctx.shown()]).toEqual([true, "/app#chat=b2", "b2"]);

    // Gmail & Calendar, as agent-google.js builds it.
    const google = document.createElement("div");
    google.className = "agent-google-overlay";
    google.innerHTML = '<section role="dialog"></section>';
    let saving = true;
    google.addEventListener("keydown", event => { if (event.key === "Escape" && !saving) google.hidden = true; });
    document.body.append(google);
    await ctx.go(-1);
    expect([google.hidden, ctx.shown()]).toEqual([false, "b2"]);
    saving = false;
    await ctx.go(-1);
    expect([google.hidden, ctx.shown()]).toEqual([true, "b2"]);
    await ctx.go(-1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
  });

  it("leaves the other fragments to their owners", async () => {
    const ctx = load("/app#connect");
    await ctx.ready();
    await ctx.window.openBookmark("b1");
    await later();
    expect(ctx.at()).toBe("/app#connect");
  });

  it("stands again after Watches, whose way back is no step to another chat", async () => {
    const ctx = load();
    await ctx.ready();
    await ctx.window.openBookmark("b1");
    await later();
    ctx.window.history.pushState({ watchPage: true }, "", "/app/watches");
    // A row clicked there: watch.js goes back while the chat opens.
    ctx.window.App.chatAddress.returning();
    ctx.window.history.back();
    await ctx.window.openBookmark("b2");
    await later(40);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b2", "b2"]);
    await ctx.go(-1);
    expect(ctx.shown()).toBe("b1");
  });

  it.each([["the browser's way back", false], ["the page's own", true]])("leads from a project's page to the chat it was opened from, by %s", async (_, own) => {
    const ctx = load();
    const { window, registry } = ctx;
    await ctx.ready();
    // Back from a page that laid nothing, or whose chat somebody chose: what is on screen counts.
    for (const [from, laid] of [["b1", true], ["", true], ["b1", false]]) {
      if (from) await window.openBookmark(from); else ctx.document.getElementById("newRunButton").click();
      await later();
      window.history.pushState({ watchPage: true }, "", "/app/project#p");
      // project-page.js, whose word ends with the next choice.
      await window.openBookmark("b3", { quiet: true, unasked: true });
      const intent = registry.intent();
      window.App.projectPage = { before: () => (laid && registry.intent() === intent ? from : null) };
      if (own) window.App.chatAddress.returning();
      window.history.back();
      await later(40);
      expect([ctx.at(), ctx.shown()]).toEqual(laid ? [from ? `/app#chat=${from}` : "/app", from] : ["/app#chat=b3", "b3"]);
    }
  });

  it("stays on the page before a project's when a step back only closes the drawer", async () => {
    const ctx = load(), { window, document } = ctx, { chatAddress } = window.App;
    await ctx.ready();
    window.App.chatScroll = { closeMenu: () => document.getElementById("appSidebar").classList.remove("active") };
    await window.openBookmark("b1");
    await later(40);
    window.history.pushState({ watchPage: 1, at: chatAddress.further() }, "", "/app/projects");
    window.history.pushState({ watchPage: 2, up: true, at: chatAddress.further() }, "", "/app/project#p");
    // Two of its chats, one after the other.
    for (const id of ["b2", "b3"]) {
      chatAddress.onward(id);
      await window.openBookmark(id);
      await later(40);
      expect(ctx.at()).toBe(`/app#chat=${id}`);
      await ctx.go(-1);
      expect(ctx.at()).toBe("/app/project#p");
    }
    await ctx.go(-1);
    document.getElementById("appSidebar").classList.add("active");
    await ctx.go(-1);
    await later(40);
    expect([ctx.at(), document.querySelector(".sidebar.active")]).toEqual(["/app/projects", null]);
    await ctx.go(-1);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
  });

  it("opens a chat in a tab of its own with the middle button", () => {
    const ctx = load();
    ctx.document.querySelector(".bookmark p").dispatchEvent(new ctx.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(ctx.window.open).toHaveBeenCalledWith("/app#chat=b1", "_blank", "noopener");
  });
});

describe("a load at a chat's address", () => {
  it("paints the chat's screen first, with its draft, and then the chat", async () => {
    const ctx = load("/app#chat=b1", { drafts: [["new", "for a new chat"], ["b1", "half a thought"]] });
    await later(0);
    const body = ctx.document.body;
    expect(body.classList.contains("is-hero")).toBe(false);
    expect(ctx.document.querySelectorAll("#appMain > .thread-opening")).toHaveLength(1);
    expect(ctx.document.getElementById("questionInput").value).toBe("half a thought");
    expect(ctx.registry.opening()).toBe("b1");
    await ctx.ready();
    expect(ctx.opened).toEqual([["b1", true]]);
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
    expect(ctx.document.getElementById("questionInput").value).toBe("half a thought");
  });

  it.each([["a chat that is gone", { chats: [] }, "u1"], ["nobody signed in any more", {}, null]])(
    "%s: the start screen and a clean address", async (_, options, uid) => {
      const ctx = load("/app#chat=b1", options);
      await later(0);
      await ctx.ready(uid);
      expect(ctx.document.body.classList.contains("is-hero")).toBe(true);
      expect(ctx.document.body.classList.contains("chat-opening")).toBe(false);
      expect(ctx.document.querySelector(".thread-opening")).toBeNull();
      expect([ctx.at(), ctx.registry.opening()]).toEqual(["/app", ""]);
    });

  it("a guest sees the start screen from the first frame", async () => {
    const ctx = load("/app#chat=b1", { signedIn: false });
    await later(0);
    expect(ctx.document.body.classList.contains("is-hero")).toBe(true);
    expect(ctx.at()).toBe("/app");
  });

  it.each([["the session ran out", true], ["a guest", false]])("%s: the chat of a notification opens after the sign-in", async (_, signedIn) => {
    const ctx = load("/app#chat=b1", { signedIn });
    await later(0);
    await ctx.ready(null);
    expect([ctx.at(), ctx.opened]).toEqual(["/app", []]);
    ctx.auth("u1");
    await later();
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b1", "b1"]);
    // Once, not after every sign-in.
    ctx.document.getElementById("newRunButton").click();
    ctx.auth(null);
    ctx.auth("u1");
    await later();
    expect([ctx.at(), ctx.opened.length]).toEqual(["/app", 1]);
  });

  it("a question typed before the sign-in comes before the chat of a notification", async () => {
    const ctx = load("/app", { signedIn: false });
    await ctx.ready(null);
    ctx.window.App.chatAddress.afterSignIn("b1");
    ctx.document.getElementById("questionInput").value = "What now?";
    ctx.auth("u1");
    await later();
    expect([ctx.at(), ctx.opened]).toEqual(["/app", []]);
  });

  it("something chosen before it could open ends it for good", async () => {
    const ctx = load("/app#chat=b1");
    await later(0);
    ctx.document.getElementById("newRunButton").click();
    await later(1);
    expect([ctx.at(), ctx.window.App.chatAddress.expected()]).toEqual(["/app", ""]);
    // Watches and back, still before anybody is signed in.
    ctx.window.history.pushState({ watchPage: true }, "", "/app/watches");
    await ctx.go(-1);
    await ctx.ready();
    expect([ctx.at(), ctx.shown(), ctx.opened]).toEqual(["/app", "", []]);
  });

  it("a chat chosen before it could open wins", async () => {
    const ctx = load("/app#chat=b1");
    await later(0);
    const other = ctx.window.openBookmark("b2");
    await ctx.ready();
    await other;
    await later();
    expect([ctx.at(), ctx.shown()]).toEqual(["/app#chat=b2", "b2"]);
    expect(ctx.opened).toEqual([["b2", false]]);
  });
});
