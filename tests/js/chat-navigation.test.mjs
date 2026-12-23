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

describe("a chat on a computer that is away", () => {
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
    await ctx.go(-1);
    expect(ctx.at()).toEqual(["n", "", "#chat=n"]);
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
    expect(ctx.App.showPopup).toHaveBeenCalledWith("This chat no longer exists.");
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
    window.bookmarksData = [{ id: "a" }];
    window.matchMedia = () => ({ matches: false });
    let notice;
    ctx.App.toast = said => { notice = said; };
    const settleBookmarks = Function("window", "document", "auth", "bookmarkRunExecuting", "activeBookmarkId", "collapseBookmarkRow", "leaveDeletedChat",
      "sendArchived", "trackAppEvent", "addListRows", `${FIREBASE.slice(from, to)} return settleBookmarks;`)(
      window, document, window.auth, () => false, () => registry.getSelectedConversationIdentity()?.bookmarkId, () => {}, ctx.leaveDeletedChat,
      () => new Promise(resolve => { answer = failed => resolve({ failed: new Set(failed), missing: new Set() }); }), () => {}, () => {});
    const settling = settleBookmarks(["a"]);
    if (undo) {
      answer([]);
      await settling;
      notice.action.onAction();
    }
    return async failed => { answer(failed); await later(); };
  }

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
