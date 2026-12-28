/**
 * Which chat is wanted, decided in one place (run-registry.js choose): the
 * loader (firebase.js openBookmark), the address (chat-address.js), the drafts
 * (composer-drafts.js) and the registry run here together; the server and
 * Watches (watch.js) are doubles.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";
import { all, chat, held, later, load } from "./helpers/navigation.mjs";

it("drops a pending row as soon as another chat is on screen", async () => {
  const ctx = load("/app", all());
  await ctx.settled();
  for (const id of ["a", "b", "c"]) {
    const title = ctx.document.createElement("p");
    title.setAttribute("role", "button");
    ctx.row(id).append(title);
  }
  const marked = id => {
    expect([...ctx.document.querySelectorAll(".bookmark.is-active")]).toEqual([ctx.row(id)]);
    expect([...ctx.document.querySelectorAll("[aria-current=true]")]).toEqual([ctx.row(id).firstChild]);
  };
  await ctx.open("b");
  await ctx.open("c");
  const store = held();
  ctx.App.keptChats = { view: () => store };
  const pending = ctx.open("a");
  marked("a");
  await ctx.open("b");
  expect(ctx.at()[0]).toBe("b");
  marked("b");
  store.give(null);
  expect(await pending).toBeUndefined();
  marked("b");
});

describe("a chat on a computer that is away", () => {
  it.each([false, true])("retries a disconnected relay once for a chat with no copy, unless left (%s)", async leave => {
    const ctx = load("/app#chat=a", { ...all(), a: "offline" });
    await ctx.settled();
    expect(ctx.at()).toEqual(["", "a", "#chat=a"]);
    expect(ctx.asked).toEqual(["a"]);
    ctx.server.a = chat("a");
    if (leave) await ctx.open("b");
    await later(2100);
    const id = leave ? "b" : "a";
    expect(ctx.asked).toEqual(["a", id]);
    expect(ctx.at()).toEqual([id, "", `#chat=${id}`]);
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
  });

  it.each([false, true])("gives a restarting computer one last chance on page load, unless another chat wins (%s)", async leave => {
    const ctx = load("/app#chat=a", all());
    ctx.away.add("a");
    await ctx.settled();
    expect(ctx.at()).toEqual(["", "a", "#chat=a"]);
    ctx.waking[0]();
    await later();
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
    if (leave) await ctx.open("b");
    await later(1200);
    expect(ctx.waking).toHaveLength(leave ? 1 : 2);
    ctx.away.clear();
    if (!leave) ctx.waking[1]();
    await later();
    const id = leave ? "b" : "a";
    expect(ctx.at()).toEqual([id, "", `#chat=${id}`]);
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
  });

  it("does not take the screen from the one chosen while it was asked for", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    ctx.away.add("a");
    const first = ctx.open("a");
    await ctx.open("b");
    ctx.away.clear();
    ctx.waking[0]();
    expect(await first).toBeUndefined();
    await later();
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);

    // Nor does it say anything about itself any more.
    ctx.away.add("a");
    const again = ctx.open("a");
    ctx.document.getElementById("newRunButton").click();
    ctx.waking[1]();
    await again;
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
    expect(ctx.at()).toEqual(["", "", ""]);
  });

  it("gives the start screen back when it stays away and another chat was left loading for it", async () => {
    const slow = held();
    const ctx = load("/app", { ...all(), b: slow });
    await ctx.settled();
    const loading = ctx.open("b");
    ctx.away.add("a");
    const first = ctx.open("a");
    ctx.waking[0]();
    expect(await first).toBe(false);
    expect(ctx.App.showPopup).toHaveBeenCalledWith("This chat is on Mac. The computer isn’t reachable right now.");
    slow.give(chat("b"));
    await loading;
    await later(60);
    expect(ctx.at()).toEqual(["", "", ""]);
    expect([ctx.hero(), ctx.document.querySelector(".thread-opening")]).toEqual([true, null]);
  });

  it("is let go of by a message sent in the chat on screen", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("b");
    ctx.away.add("a");
    const first = ctx.open("a");
    ctx.registry.stay();
    ctx.away.clear();
    ctx.waking[0]();
    await first;
    expect(ctx.at()[0]).toBe("b");
  });

  it("is still opened when a run comes back by itself meanwhile", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    ctx.away.add("a");
    const first = ctx.open("a");
    ctx.registry.create({ unasked: true, question: "Q", bookmarkId: "c", config: { executionMode: "agent" } });
    ctx.away.clear();
    ctx.waking[0]();
    expect(await first).toBe(true);
    expect(ctx.at()[0]).toBe("a");
  });
});

describe("a chat deleted here", () => {
  it("is not waited for when Back leads to it while another one loads", async () => {
    const slow = held();
    const ctx = load("/app", { ...all(), c: slow });
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    await later();
    ctx.remove("a");
    const loading = ctx.open("c");
    await later();
    const waiting = ctx.registry.whenOpened();
    await ctx.go(-2);
    expect(await Promise.race([waiting, later(60).then(() => "still waiting")])).toBe(false);
    slow.give(chat("c"));
    expect(await loading).toBeUndefined();
    await later();
    expect(ctx.registry.awaited()).toBe(false);
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);
    expect(ctx.document.querySelector(".thread-opening")).toBeNull();
  });

  it("leaves no choice open when nothing else loads", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    await later();
    ctx.remove("a");
    await ctx.go(-1);
    expect(ctx.registry.awaited()).toBe(false);
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);
    // What nobody chose may come to the screen again.
    expect(await ctx.open("b", { unasked: true })).toBe(true);
  });
});

describe("Forward to a chat whose computer does not answer", () => {
  it("keeps the chats after it, whatever happens in the background meanwhile", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    for (const id of ["a", "b", "c"]) { await ctx.open(id); await later(); }
    await ctx.go(-2);
    ctx.away.add("b");
    ctx.forgetView("b");
    const length = ctx.window.history.length;
    await ctx.go(1);
    ctx.registry.create({ background: true, unasked: true, question: "Q", bookmarkId: "z", config: { executionMode: "agent" } });
    await later();
    expect([ctx.window.location.hash, ctx.window.history.length]).toEqual(["#chat=b", length]);
    ctx.waking[0]();
    await later();
    expect([ctx.at(), ctx.window.history.length]).toEqual([["a", "", "#chat=a"], length]);
    await ctx.go(1);
    expect(ctx.at()).toEqual(["c", "", "#chat=c"]);
  });
});

describe("Watches, opened by hand", () => {
  it("stays, with the menu, when the chat behind it gets its answer by itself", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await later();
    ctx.App.watch.open();
    ctx.document.querySelector(".sidebar").classList.add("active");
    ctx.App.watch.leave.mockClear();
    ctx.App.chatScroll.closeMenu.mockClear();
    ctx.App.usageLimit.hide.mockClear();
    ctx.window.scrollTo = vi.fn();
    ctx.forgetView("a");
    ctx.server.a = chat("a", [...chat("a").turns, { id: "t2", question: "Next", status: "completed", consensus: "new" }]);
    expect(await ctx.open("a", { unasked: true })).toBe(true);
    await later();
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    expect(ctx.watching()).toBe(true);
    for (const untouched of [ctx.App.watch.leave, ctx.App.chatScroll.closeMenu, ctx.App.usageLimit.hide, ctx.window.scrollTo]) {
      expect(untouched).not.toHaveBeenCalled();
    }
  });

  it("ends what was still asked for, and keeps what it stands over", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await later();
    ctx.away.add("b");
    const first = ctx.open("b");
    ctx.App.watch.open();
    ctx.away.clear();
    ctx.waking[0]();
    expect(await first).toBeUndefined();
    expect(ctx.watching()).toBe(true);
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
  });

  it("opened before the step back from it arrived, does not stop the addresses", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    ctx.App.watch.open();
    ctx.window.history.replaceState({ chatStep: 0 }, "", "/app");
    ctx.App.chatAddress.returning();
    ctx.document.body.classList.remove("is-watch-view");
    ctx.App.watch.open();
    await ctx.open("a");
    await later();
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
  });

  // The first message of a new chat gets its address only once the server has it.
  it("gives back the chat that got its address behind it", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    const run = ctx.registry.create({ question: "Q", bookmarkId: "n", config: { executionMode: "agent" }, metadata: { unsent: true } });
    await later();
    ctx.App.watch.open();
    ctx.registry.update(run.runId, context => { context.metadata.unsent = false; });
    const length = ctx.window.history.length;
    await ctx.go(-1);
    expect([ctx.at(), ctx.window.history.length]).toEqual([["n", "", "#chat=n"], length]);
    await ctx.go(1);
    expect(ctx.watching()).toBe(true);
  });

  it("is still reached with Forward when that chat gets its address only after Back", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    const run = ctx.registry.create({ question: "Q", bookmarkId: "n", config: { executionMode: "agent" }, metadata: { unsent: true } });
    await later();
    ctx.App.watch.open();
    await ctx.go(-1);
    ctx.registry.update(run.runId, context => { context.metadata.unsent = false; });
    await later();
    expect(ctx.at()).toEqual(["n", "", "#chat=n"]);
    await ctx.go(1);
    expect(ctx.watching()).toBe(true);
    // A chat chosen after that is a step again.
    await ctx.go(-1);
    await ctx.open("a");
    await later();
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["n", "", "#chat=n"]);
  });
});

describe("a step to a chat that is gone, from a first message still on its way", () => {
  it("leaves that message's address in the entry, and what Forward leads to", async () => {
    const ctx = load("/app", { ...all(), a: chat("a") });
    await ctx.settled();
    for (const id of ["a", "b"]) { await ctx.open(id); await later(); }
    await ctx.go(-1);
    ctx.forgetView("a");
    ctx.forgetView("b");
    ctx.document.getElementById("newRunButton").click();
    await later();
    const run = ctx.registry.create({ question: "Q", bookmarkId: "n", config: { executionMode: "agent" }, metadata: { unsent: true } });
    await later();
    ctx.server.a = "gone";
    const length = ctx.window.history.length;
    await ctx.go(-1);
    ctx.registry.update(run.runId, context => { context.metadata.unsent = false; });
    await later();
    expect([ctx.at(), ctx.window.history.length]).toEqual([["n", "", "#chat=n"], length]);
    await ctx.go(1);
    expect(ctx.at()).toEqual(["", "", ""]);
  });
});

describe("an address typed by hand", () => {
  const typeIn = async (ctx, id) => { ctx.window.location.hash = `#chat=${id}`; await later(); };

  it("is a step of its own: Back leads to where it was typed", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await typeIn(ctx, "a");
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["", "", ""]);
    await ctx.go(1);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    await typeIn(ctx, "b");
    await ctx.open("c");
    await later();
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);
    await ctx.go(-2);
    expect(ctx.at()).toEqual(["", "", ""]);
  });

  it("is told from the chat behind a page that was loaded at its own address", async () => {
    const ctx = load("/app/watches", all());
    await ctx.settled();
    // As watch.js closes such a page.
    ctx.document.body.classList.remove("is-watch-view");
    ctx.window.history.replaceState(null, "", "/app");
    ctx.App.chatAddress.sync();
    await ctx.open("a");
    await later();
    // Over the chat lies the menu: Back closes it and takes its step back.
    ctx.document.querySelector(".sidebar").classList.add("active");
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["", "", ""]);
  });
});

describe("Back while the chat of the load is on its way", () => {
  it("opens the chat of the address, not the one that comes late", async () => {
    const slow = held();
    const page = load("/app#chat=b", { ...all(), b: slow }, { behind: "/app#chat=a" });
    await page.settled();
    expect(page.registry.opening()).toBe("b");
    await page.go(-1);
    slow.give(chat("b"));
    await later();
    expect(page.at()).toEqual(["a", "", "#chat=a"]);
  });

  it("also before that chat was asked for", async () => {
    const page = load("/app#chat=b", all(), { behind: "/app#chat=a" });
    await page.go(-1);
    expect(page.registry.opening()).toBe("a");
    await page.settled();
    expect(page.at()).toEqual(["a", "", "#chat=a"]);
    expect(page.asked).toEqual(["a"]);
  });

  it("also when its row was clicked before that", async () => {
    const slow = held();
    const page = load("/app#chat=b", { ...all(), b: slow }, { behind: "/app#chat=a" });
    page.open("b");
    await page.go(-1);
    slow.give(chat("b"));
    await page.settled();
    expect(page.at()).toEqual(["a", "", "#chat=a"]);
    expect(page.drawn.map(([id]) => id)).toEqual(["a"]);
  });

  it("goes to the start screen when that is what the address says", async () => {
    const slow = held();
    const page = load("/app#chat=b", { ...all(), b: slow }, { behind: "/app" });
    await page.settled();
    await page.go(-1);
    slow.give(chat("b"));
    await later();
    expect(page.at()).toEqual(["", "", ""]);
    expect(page.hero()).toBe(true);
  });
});

describe("a run picked up again in its own chat", () => {
  const longer = chat("a", [...chat("a").turns, { id: "t2", question: "Next", status: "completed", consensus: "the new answer" }]);
  const follower = { unasked: true, question: "Next", bookmarkId: "a", config: { executionMode: "agent" }, metadata: { historyMissing: true } };

  it("gives way to the whole chat once it is over", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    const run = ctx.registry.create(follower);
    ctx.registry.setStatus(run.runId, "succeeded");
    ctx.server.a = longer;
    await ctx.open("a", { unasked: true });
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    expect(ctx.registry.visible()).toBeNull();
  });

  it("is not drawn over by the check of the chat it took over", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    const slow = held();
    ctx.server.a = slow;
    const check = ctx.open("a");
    const run = ctx.registry.create(follower);
    slow.give(longer);
    await check;
    expect(ctx.registry.visible()).toBe(run);
  });
});

describe("a chat deleted in another tab", () => {
  const saved = ctx => Object.fromEntries(JSON.parse(ctx.window.sessionStorage.getItem("consensio.composerDrafts.v1"))?.drafts || []);

  const file = name => ({ name, data: "eA==", mime: "text/plain", size: 1 });
  const withDraft = (text = "") => load("/app", all(), {
    files: ["static/js/attachments.js", "static/js/file-kinds.js"],
    before(window) {
      window.document.body.insertAdjacentHTML("beforeend", `<button id="attachTrigger"></button><div id="attachMenu"></div>
        <button id="attachUploadOption"></button><input id="attachFileInput" type="file"><div id="attachmentBar"></div>`);
      if (text) window.sessionStorage.setItem("consensio.composerDrafts.v1", JSON.stringify({ uid: "u1", drafts: [["a", text]] }));
    },
  });
  const files = ctx => ctx.window.pendingAttachments.map(f => f.name);
  const fresh = ctx => ctx.document.getElementById("newRunButton").click();

  it.each(["new", "b"])("parks a fresh follow-up under New after a single external deletion and switching to %s", async target => {
    const ctx = withDraft();
    await ctx.settled();
    ctx.type("already here");
    await ctx.open("a");
    const run = ctx.registry.create({ bookmarkId: "a", config: { executionMode: "agent" } });
    ctx.registry.show(run.runId);
    ctx.App.bookmarkUi.gone("a");
    ctx.type("after deletion");
    ctx.window.pendingAttachments.push(file("draft.txt"));
    ctx.registry.setStatus(run.runId, "succeeded");
    if (target === "new") fresh(ctx);
    else {
      await ctx.open(target);
      expect([ctx.typed(), files(ctx)]).toEqual(["", []]);
    }
    expect(saved(ctx)).toEqual({ new: "after deletion\n\nalready here" });
    if (target !== "new") fresh(ctx);
    expect([ctx.typed(), files(ctx)]).toEqual(["after deletion\n\nalready here", ["draft.txt"]]);
  });

  it.each(["failed open", "return to run"])("still rescues fresh edits after a %s in a deleted chat", async via => {
    const ctx = withDraft();
    await ctx.settled();
    await ctx.open("a");
    const run = ctx.registry.create({ bookmarkId: "a", config: { executionMode: "agent" } });
    ctx.registry.show(run.runId);
    ctx.App.bookmarkUi.gone("a");
    ctx.type("first");
    if (via === "failed open") {
      ctx.server.b = null;
      expect(await ctx.open("b")).toBe(false);
    } else {
      await ctx.open("b");
      ctx.registry.show(run.runId);
    }
    expect(ctx.at()[0]).toBe("a");
    ctx.type("second");
    ctx.window.pendingAttachments.push(file("second.txt"));
    await ctx.open("c");
    fresh(ctx);
    expect([ctx.typed(), files(ctx)]).toEqual(["second\n\nfirst", ["second.txt"]]);
    expect(saved(ctx)).toEqual({ new: "second\n\nfirst" });
  });

  it("saves only fresh input under New on pagehide during a deleted run", async () => {
    const ctx = withDraft("old");
    await ctx.settled();
    await ctx.open("a");
    const run = ctx.registry.create({ bookmarkId: "a", config: { executionMode: "agent" } });
    ctx.registry.show(run.runId);
    ctx.App.composerDrafts.addFiles("a", [file("old.txt")]);
    ctx.App.bookmarkUi.gone("a");
    ctx.window.dispatchEvent(new ctx.window.Event("pagehide"));
    expect(saved(ctx)).toEqual({});
    ctx.type("fresh");
    ctx.window.pendingAttachments.push(file("new.txt"));
    ctx.window.dispatchEvent(new ctx.window.Event("pagehide"));
    expect(saved(ctx)).toEqual({ new: "fresh" });
    expect(ctx.App.composerDrafts.files().map(([key, files]) => [key, files.map(f => f.name)])).toEqual([["new", ["new.txt"]]]);
  });

  it("rescues a failed send returned after leaving a deleted chat", async () => {
    const ctx = withDraft();
    await ctx.settled();
    await ctx.open("a");
    const run = ctx.registry.create({ bookmarkId: "a", config: { executionMode: "agent" } });
    ctx.registry.show(run.runId);
    ctx.App.bookmarkUi.gone("a");
    await ctx.open("b");
    ctx.type("only b");
    ctx.App.composerDrafts.giveBack(run, { text: "question", files: [file("question.txt")] });
    expect([ctx.typed(), files(ctx)]).toEqual(["only b", []]);
    fresh(ctx);
    expect([ctx.typed(), files(ctx)]).toEqual(["question", ["question.txt"]]);
    expect(saved(ctx)).toEqual({ new: "question", b: "only b" });
  });

  it.each(["refresh", "gone"])("keeps a follow-up when deletion during a run is confirmed by %s", async via => {
    const ctx = withDraft();
    await ctx.settled();
    await ctx.open("a");
    const run = ctx.registry.create({ bookmarkId: "a", config: { executionMode: "agent" } });
    ctx.registry.show(run.runId);
    expect(ctx.registry.isExecuting(run.runId)).toBe(true);
    ctx.type("follow-up");
    ctx.window.pendingAttachments.push(file("draft.txt"));
    ctx.App.bookmarkUi.gone("a");
    expect(ctx.typed()).toBe("follow-up");
    ctx.registry.setStatus(run.runId, "succeeded");
    ctx.server.a = "gone";
    ctx.forgetView("a");
    await ctx.App.bookmarkUi[via]("a");
    fresh(ctx);
    expect([ctx.typed(), files(ctx)]).toEqual(["follow-up", ["draft.txt"]]);
    expect(saved(ctx)).toEqual({ new: "follow-up" });
  });

  it("moves only fresh files with words from a visible chat, preserving the existing new draft", async () => {
    const ctx = withDraft();
    await ctx.settled();
    ctx.type("new before");
    ctx.window.pendingAttachments.push(file("before.txt"));
    await ctx.open("a");
    ctx.App.composerDrafts.addFiles("a", [file("restored.txt")]);
    ctx.type("words");
    ctx.window.pendingAttachments.push(file("fresh.txt"));
    ctx.App.bookmarkUi.gone("a");
    expect([ctx.typed(), files(ctx)]).toEqual(["words\n\nnew before", ["fresh.txt", "before.txt"]]);
    expect(saved(ctx)).toEqual({ new: ctx.typed() });
  });

  it("returns to the previous chat before rescuing the failed opening's words and files", async () => {
    const ctx = withDraft();
    await ctx.settled();
    await ctx.open("b");
    ctx.type("b only");
    ctx.window.pendingAttachments.push(file("b.txt"));
    const slow = ctx.server.a = held();
    const opening = ctx.open("a");
    ctx.type("words");
    ctx.window.pendingAttachments.push(file("fresh.txt"));
    const restored = [];
    ctx.window.addEventListener("consensio:run-registry-change", event => {
      if (event.detail.type === "opening-failed") restored.push([ctx.App.composerDrafts.current(), ctx.typed(), files(ctx)]);
    });
    slow.give("gone");
    expect(await opening).toBe(false);
    expect(restored).toEqual([["b", "b only", ["b.txt"]]]);
    expect([ctx.typed(), files(ctx)]).toEqual(["b only", ["b.txt"]]);
    expect(saved(ctx)).toEqual({ new: "words", b: "b only" });
    fresh(ctx);
    expect([ctx.typed(), files(ctx)]).toEqual(["words", ["fresh.txt"]]);
  });

  it.each([false, true])("rescues a failed send without the stored draft (returned in background %s)", async background => {
    const ctx = withDraft("stored");
    await ctx.settled();
    await ctx.open("a");
    if (background) await ctx.open("b");
    ctx.App.composerDrafts.giveBack({ bookmark: { id: "a" }, config: {}, metadata: {} },
      { text: "question", files: [file("question.txt")] });
    ctx.App.bookmarkUi.gone("a");
    if (background) fresh(ctx);
    expect([ctx.typed(), files(ctx)]).toEqual(["question", ["question.txt"]]);
    expect(saved(ctx)).toEqual({ new: "question" });
  });

  it.each([false, true])("keeps edits after switching chats (came back %s)", async back => {
    const ctx = withDraft();
    await ctx.settled();
    await ctx.open("a");
    ctx.type("typed here");
    ctx.window.pendingAttachments.push(file("fresh.txt"));
    await ctx.open("b");
    ctx.type("b only");
    if (back) await ctx.open("a");
    ctx.App.bookmarkUi.gone("a");
    if (!back) {
      expect([ctx.typed(), files(ctx)]).toEqual(["b only", []]);
      fresh(ctx);
    }
    expect([ctx.typed(), files(ctx)]).toEqual(["typed here", ["fresh.txt"]]);
    expect(saved(ctx)).toEqual({ new: "typed here", b: "b only" });
  });

  it("keeps words landed from another chat without reviving an old draft", async () => {
    const ctx = withDraft("stored");
    await ctx.settled();
    await ctx.open("a");
    ctx.App.composerDrafts.land({ text: "dictated" });
    ctx.App.bookmarkUi.gone("a");
    expect(ctx.typed()).toBe("dictated");
    expect(saved(ctx)).toEqual({ new: "dictated" });
  });

  it("rescues words typed while opening the missing chat, leaving the previous chat alone", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    ctx.type("new chat draft");
    await ctx.open("b");
    ctx.type("only b");
    const slow = ctx.server.a = held();
    const opening = ctx.open("a");
    ctx.type("fresh words");
    slow.give("gone");
    expect(await opening).toBe(false);
    await later();
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);
    expect(ctx.typed()).toBe("only b");
    expect(saved(ctx)).toEqual({ b: "only b", new: "fresh words\n\nnew chat draft" });
    ctx.document.getElementById("newRunButton").click();
    expect(ctx.typed()).toBe("fresh words\n\nnew chat draft");
  });

  it.each([true, false])("leaves a deleted chat, keeping inputs apart (next choice succeeds %s)", async succeeds => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    ctx.type("still writing in a");
    const slow = ctx.server.b = held();
    const opening = ctx.open("b");
    ctx.type("only b");
    ctx.App.bookmarkUi.gone("a");
    expect(ctx.typed()).toBe("only b");
    expect(ctx.hero()).toBe(false);
    slow.give(succeeds ? chat("b") : null);
    expect(await opening).toBe(succeeds);
    await later();
    expect(ctx.at()).toEqual(succeeds ? ["b", "", "#chat=b"] : ["", "", ""]);
    expect(ctx.hero()).toBe(!succeeds);
    expect(ctx.typed()).toBe(succeeds ? "only b" : "still writing in a");
    expect(saved(ctx)).toEqual({ b: "only b", new: "still writing in a" });
  });

  it.each([true, false])("does not revive an untouched draft or move the previous input (cached %s)", async cached => {
    const ctx = withDraft("stale draft");
    await ctx.settled();
    await ctx.open("a");
    expect(ctx.typed()).toBe("stale draft");
    await ctx.open("b");
    ctx.type("only b");
    if (!cached) ctx.forgetView("a");
    ctx.server.a = "gone";
    await ctx.open("a");
    await later();
    expect(ctx.at()[0]).toBe(cached ? "" : "b");
    expect(ctx.typed()).toBe(cached ? "" : "only b");
    expect(saved(ctx)).toEqual({ b: "only b" });
    await ctx.open("b");
    expect(ctx.typed()).toBe("only b");
  });

  it("keeps only the edited words when a restored draft and its quote belonged to the missing chat", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    let quote = "";
    ctx.App.quote = { snapshot: () => quote, set: value => { quote = value; } };
    await ctx.open("a");
    ctx.type("stale draft");
    quote = "old quote";
    ctx.document.getElementById("newRunButton").click();
    ctx.forgetView("a");
    const slow = ctx.server.a = held();
    const opening = ctx.open("a");
    expect([ctx.typed(), quote]).toEqual(["stale draft", "old quote"]);
    ctx.type("replacement");
    slow.give("gone");
    await opening;
    expect([ctx.typed(), quote]).toEqual(["replacement", ""]);
    expect(saved(ctx)).toEqual({ new: "replacement" });
    expect(ctx.window.sessionStorage.getItem("consensio.composerDrafts.v1")).not.toContain("old quote");
  });

  it("rescues fresh words from the visible chat just once", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    ctx.type("still writing in a");
    ctx.App.bookmarkUi.gone("a");
    ctx.App.bookmarkUi.gone("a");
    expect(ctx.typed()).toBe("still writing in a");
    expect(saved(ctx)).toEqual({ new: "still writing in a" });
  });

  it("ignores an old account's late deletion after a switch", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    const slow = ctx.server.a = held();
    const opening = ctx.open("a");
    ctx.type("private to u1");
    ctx.window.auth.currentUser.uid = "u2";
    ctx.App.expectedSession = () => ({ verified: true, uid: "u2" });
    ctx.registry.clearAll("auth_reset");
    ctx.type("private to u2");
    slow.give("gone");
    await opening;
    await later(500);
    expect(ctx.typed()).toBe("private to u2");
    expect(saved(ctx)).toEqual({ new: "private to u2" });
  });

  it("is not left standing from memory: the page says so and goes to the start screen", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    await later();
    ctx.server.a = "gone";
    await ctx.go(-1);
    expect(ctx.App.showPopup).toHaveBeenCalledWith("This chat no longer exists.");
    expect(ctx.at()).toEqual(["", "", ""]);
    expect([ctx.hero(), ctx.row("a")]).toEqual([true, null]);
    // Its entry is the start screen's now, and Forward still leads to b.
    await ctx.go(1);
    expect(ctx.at()).toEqual(["b", "", "#chat=b"]);
  });

  it("drops a deleted chat's draft while preserving the other input", async () => {
    const ctx = withDraft("private draft");
    await ctx.settled();
    await ctx.open("a");
    expect(ctx.typed()).toBe("private draft");
    await ctx.open("b");
    ctx.type("other draft");
    const slow = held();
    ctx.server.a = slow;
    const back = ctx.open("a");
    await ctx.open("b");
    slow.give("gone");
    await back;
    expect(ctx.typed()).toBe("other draft");
    expect(ctx.window.sessionStorage.getItem("consensio.composerDrafts.v1")).not.toContain("private draft");
  });

  it("does not disturb the chat chosen meanwhile, and is not shown again", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    const slow = held();
    ctx.server.a = slow;
    const back = ctx.open("a");
    await ctx.open("c");
    slow.give("gone");
    await back;
    expect(ctx.at()[0]).toBe("c");
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
    const before = ctx.drawn.length;
    expect(await ctx.open("a")).toBe(false);
    expect(ctx.drawn).toHaveLength(before);
    expect(ctx.App.showPopup).not.toHaveBeenCalled();
  });

  it("is left also when the choice made meanwhile comes to nothing", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    const slow = held(), broken = held();
    Object.assign(ctx.server, { a: slow, c: broken });
    ctx.open("a");
    await later();
    const other = ctx.open("c");
    slow.give("gone");
    await later();
    broken.give(null);
    expect(await other).toBe(false);
    await later();
    expect(ctx.at()[0]).toBe("");
    expect(ctx.hero()).toBe(true);
  });

  it("does not cut off the chats that Forward still leads to", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    for (const id of ["a", "b", "c"]) { await ctx.open(id); await later(); }
    await ctx.go(-2);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    // Not in memory any more, so it is asked for.
    ctx.forgetView("b");
    ctx.server.b = "gone";
    const length = ctx.window.history.length;
    await ctx.go(1);
    expect(ctx.window.history.length).toBe(length);
    expect(ctx.at()).toEqual(["a", "", "#chat=a"]);
    await ctx.go(1);
    expect(ctx.at()).toEqual(["c", "", "#chat=c"]);
  });
});

describe("a chat on screen whose new answer comes by itself", () => {
  const longer = chat("a", [...chat("a").turns, { id: "t2", question: "Next", status: "completed", consensus: "new" }]);
  it("shows no skeleton and leaves the reader where they are", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    ctx.forgetView("a");
    ctx.App.chatScroll.opened.mockClear();
    const slow = held();
    ctx.server.a = slow;
    const comes = ctx.open("a", { unasked: true });
    expect([ctx.registry.opening(), ctx.document.querySelector(".thread-opening")]).toEqual(["", null]);
    slow.give(longer);
    expect(await comes).toBe(true);
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    expect(ctx.App.chatScroll.opened).not.toHaveBeenCalled();
  });

  it("gets what the check found also after a choice that came to nothing", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    const slow = held(), broken = held();
    Object.assign(ctx.server, { a: slow, c: broken });
    const check = ctx.open("a");
    await later();
    const other = ctx.open("c");
    slow.give(longer);
    await later();
    expect(ctx.drawn.at(-1)).toEqual(["a", 1]);
    broken.give(null);
    expect(await other).toBe(false);
    await check;
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
  });

  it.each([["the older one first", ["old", "fresh"]], ["the newer one first", ["fresh", "old"]]])(
    "gets the newer of two checks on their way at once, %s", async (_, order) => {
      const ctx = load("/app", all());
      await ctx.settled();
      await ctx.open("a");
      const checks = { old: held(), fresh: held() }, views = { old: chat("a"), fresh: longer };
      ctx.server.a = checks.old;
      ctx.open("a");
      await later();
      ctx.server.a = checks.fresh;
      ctx.open("a");
      await later();
      for (const check of order) { checks[check].give(views[check]); await later(); }
      expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
      // It is also what is kept of the chat.
      await ctx.open("b");
      ctx.server.a = held();
      ctx.open("a");
      expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    });

  it("is built with the answer that comes while the phone menu closes", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    ctx.window.innerWidth = 390;
    ctx.document.querySelector(".sidebar").classList.add("active");
    let frame;
    ctx.window.requestAnimationFrame = run => { frame = run; };
    ctx.server.a = longer;
    ctx.keepAhead("a");
    const opening = ctx.open("a");
    await later();
    frame();
    await later();
    await opening;
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
  });
});

describe("a chat settled from its row", () => {
  const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");
  // What the server answers is given by hand: the ids it could not settle.
  async function settle(ctx, undo = false) {
    let answer;
    const { window, document, registry } = ctx;
    const from = FIREBASE.indexOf("const settlingBookmarks"), to = FIREBASE.indexOf("// The archive's Unarchive", from);
    const offList = FIREBASE.indexOf("function glideRows(");
    window.bookmarksData = [{ id: "a" }];
    window.matchMedia = () => ({ matches: false });
    let notice;
    ctx.App.toast = said => { notice = said; };
    const settleBookmarks = Function("window", "document", "auth", "bookmarkRunExecuting", "activeBookmarkId", "leaveDeletedChat",
      "sendArchived", "trackAppEvent", "addListRows", `${FIREBASE.slice(offList, FIREBASE.indexOf("const listTime", offList))}
      ${FIREBASE.slice(from, to)} return settleBookmarks;`)(
      window, document, window.auth, () => false, () => registry.getSelectedConversationIdentity()?.bookmarkId, ctx.leaveDeletedChat,
      () => new Promise(resolve => { answer = failed => resolve({ failed: new Set(failed), missing: new Set() }); }), () => {}, () => {});
    const settling = settleBookmarks(["a"]);
    if (undo) {
      answer([]);
      await settling;
      notice.action.onAction();
    }
    return async failed => { answer(failed); await later(); };
  }

  it("shares one line and one Undo with those settled just before it", async () => {
    const said = [], sent = [];
    const window = { bookmarksData: ["a", "b", "c", "d"].map(id => ({ id })), matchMedia: () => ({ matches: false }), App: { t: (text, { n }) => text.replace("{n}", n), toast(line) { said.at(-1)?.onExpire(); said.push(line); } } };
    const document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], body: { classList: { contains: () => false } } };
    const from = FIREBASE.indexOf("const settlingBookmarks"), to = FIREBASE.indexOf("// The archive's Unarchive", from), offList = FIREBASE.indexOf("function glideRows(");
    const settle = Function("window", "document", "auth", "bookmarkRunExecuting", "activeBookmarkId", "leaveDeletedChat", "sendArchived", "trackAppEvent", "addListRows",
      `${FIREBASE.slice(offList, FIREBASE.indexOf("const listTime", offList))} ${FIREBASE.slice(from, to)} return settleBookmarks;`)(
      window, document, { currentUser: {} }, () => false, () => "", () => {},
      async (ids, archived) => { sent.push([...ids, archived]); return { failed: new Set(), missing: new Set() }; }, () => {}, () => {});
    await Promise.all(["a", "b", "c"].map(id => settle([id], { stay: true })));
    expect(said.map(line => [line.key, line.message.split(".")[0]])).toEqual([["settled", "Chat settled"], ["settled", "2 chats settled"], ["settled", "3 chats settled"]]);
    await said.at(-1).action.onAction();
    expect(sent.at(-1)).toEqual(["a", "b", "c", false]);
    await settle(["d"]);
    expect(said.at(-1).message).toBe("Chat settled. You’ll find it under Archived chats.");
  });

  it.each([["when it cannot be settled", false, ["a"]], ["with Undo", true, []]])("comes back on screen %s", async (_, undo, failed) => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    const answer = await settle(ctx, undo);
    expect(ctx.at()[0]).toBe("");
    await answer(failed);
    expect(ctx.at()[0]).toBe("a");
  });

  it.each([["when it cannot be settled", false, ["a"]], ["with Undo", true, []]])("does not take a new chat's place %s", async (_, undo, failed) => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    const answer = await settle(ctx, undo);
    ctx.document.getElementById("newRunButton").click();
    await answer(failed);
    expect(ctx.at()[0]).toBe("");
  });
});

describe("a chat whose last message was stopped here a moment ago", () => {
  const RUNNING = { id: "t2", question: "Next", client_request_id: "r2", position: 2 };
  const stopped = (consensus = "") => ({ id: "t2", question: "Next", status: "failed", error_code: "cancelled", consensus });
  const running = () => ({ ...chat("a"), running: RUNNING });
  const closed = consensus => chat("a", [...chat("a").turns, stopped(consensus)]);
  async function opened(server) {
    const ctx = load("/app", { ...all(), a: server });
    ctx.App.agentChat = { stoppedHere: turn => (turn?.client_request_id === "r2" ? stopped("Hello") : null) };
    await ctx.settled();
    await ctx.open("a");
    return ctx;
  }

  it("has it while the server still counts it as running, and once more as the server saved it", async () => {
    const ctx = await opened(running());
    expect(ctx.drawn).toEqual([["a", 2]]);
    // Unchanged, it is not drawn again, and it is not kept.
    await later(400);
    expect(ctx.asked.filter(id => id === "a").length).toBeGreaterThan(1);
    expect([ctx.drawn.length, ctx.seen("a")]).toEqual([1, undefined]);
    ctx.server.a = closed("Hello and more");
    await later(20_000);
    expect(ctx.drawn).toEqual([["a", 2], ["a", 2]]);
    expect(ctx.seen("a").turns.at(-1).consensus).toBe("Hello and more");
    const asked = ctx.asked.length;
    await later(60_000);
    expect(ctx.asked).toHaveLength(asked);
  });

  it("is not drawn over the answer to the message sent right after it", async () => {
    const ctx = await opened(running());
    const run = ctx.registry.create({ question: "And now?", bookmarkId: "a", config: { executionMode: "agent" } });
    ctx.registry.setStatus(run.runId, "succeeded");
    ctx.server.a = closed("Hello and more");
    await later(20_000);
    expect(ctx.registry.visible()).toBe(run);
    expect(ctx.drawn).toHaveLength(1);
  });

  it("is asked for a few times only, and no longer once it is left", async () => {
    const ctx = await opened(running());
    await later(60_000);
    const asked = ctx.asked.length;
    expect(asked).toBeLessThan(8);
    await later(60_000);
    expect(ctx.asked).toHaveLength(asked);
    // Opened again it starts over.
    await ctx.open("b");
    await ctx.open("a");
    await ctx.open("b");
    const left = ctx.asked.length;
    await later(60_000);
    expect(ctx.asked).toHaveLength(left);
    expect(ctx.at()[0]).toBe("b");
  });

  it("follows a message that runs elsewhere as before", async () => {
    const ctx = load("/app", { ...all(), a: running() });
    ctx.App.agentChat = { stoppedHere: () => null };
    await ctx.settled();
    await ctx.open("a");
    expect(ctx.drawn).toEqual([["a", 1]]);
    expect(ctx.seen("a").running.id).toBe("t2");
  });
});

describe("a chat whose answer ends while it is asked for", () => {
  const longer = chat("a", [...chat("a").turns, { id: "t2", question: "Next", status: "completed", consensus: "the new answer" }]);
  it.each([["the mouse button goes down", "press"], ["its row is clicked", "open"]])("is asked for once more after %s", async (_, how) => {
    const old = held();
    const ctx = load("/app", { ...all(), a: old });
    await ctx.settled();
    const opening = ctx[how]("a");
    ctx.server.a = longer;
    ctx.keepAhead("a");
    old.give(chat("a"));
    await (how === "press" ? ctx.open("a") : opening);
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
  });

  it("is not drawn as it was before, by the check of the chat on screen", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    await ctx.open("a");
    await ctx.open("b");
    const old = held();
    ctx.server.a = old;
    const check = ctx.open("a");
    await later();
    ctx.server.a = longer;
    ctx.keepAhead("a");
    old.give(chat("a", [{ id: "t1", question: "Q", status: "running", consensus: "" }]));
    await check;
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    // Nor kept for the next time.
    await ctx.open("b");
    const slow = held();
    ctx.server.a = slow;
    const again = ctx.open("a");
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
    slow.give(longer);
    await again;
  });

  it("is not kept as it was when two of its answers end one after the other", async () => {
    const ctx = load("/app", all());
    await ctx.settled();
    const old = held();
    ctx.server.a = old;
    ctx.keepAhead("a");
    await later();
    ctx.server.a = longer;
    ctx.keepAhead("a");
    await later();
    old.give(chat("a"));
    await later();
    ctx.server.a = held();
    ctx.open("a");
    expect(ctx.drawn.at(-1)).toEqual(["a", 2]);
  });
});
