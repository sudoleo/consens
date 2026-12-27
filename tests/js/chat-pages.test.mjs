import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The turns of a chat as far back as this page has them (chat-pages.js).

let app;
afterEach(() => app?.dom.window.close());

const turn = (n, mark) => ({ turn_id: `t${n}`, question: `Q${n}`, consensus: `A${n}`, position: n, ...(mark ? { earlier: { chat: "c", cursor: mark } } : {}) });
const range = (from, to, mark) => Array.from({ length: to - from + 1 }, (_, i) => turn(from + i, i ? "" : mark));
const ids = turns => turns.map(item => item.turn_id).join(" ");

function boot(pages = {}) {
  const earlierPage = vi.fn(async (chat, cursor) => {
    const page = pages[cursor];
    if (page instanceof Error) throw page;
    return page;
  });
  app = loadScripts(["static/js/chat-pages.js"], { before(window) { window.App = { bookmarkUi: { earlierPage } }; } });
  const { window } = app;
  return { window, earlierPage, pages: window.App.chatPages };
}

describe("the pages of a chat", () => {
  it("puts an earlier page in front, once, and knows when the chat begins", async () => {
    const { pages, earlierPage } = boot({ "before-5": { turns: range(3, 5), cursor: "before-3" }, "before-3": { turns: range(1, 2), cursor: "" } });
    pages.learn("c", range(5, 7, "before-5"));
    const [one, two] = await Promise.all([pages.older("c"), pages.older("c")]);
    expect(earlierPage).toHaveBeenCalledTimes(1);
    expect(ids(one)).toBe("t3 t4");
    expect(two).toEqual(one);
    expect(pages.has("c", "t1")).toBe(false);
    await pages.older("c");
    expect(ids(pages.turns("c"))).toBe("t1 t2 t3 t4 t5 t6 t7");
    expect(pages.turns("c")[0].earlier).toBeUndefined();
    // Not here, and it cannot come any more.
    expect(pages.has("c", "gone")).toBe(true);
    expect(pages.has("other", "t1")).toBe(false);
    expect(await pages.older("c")).toEqual([]);
  });

  it("does not prepend an older page of another conversation", async () => {
    const { pages } = boot({ x: { turns: range(1, 2), cursor: "", chatId: "other" } });
    const first = range(3, 5, "x");
    first[0].earlier.chatId = "expected";
    pages.learn("c", first);
    await expect(pages.older("c")).rejects.toThrow();
    expect(pages.turns("c")).toEqual(first);
  });

  it("keeps the last usable cursor on a cycle and can retry from there", async () => {
    const replies = { x: { turns: range(3, 4), cursor: "y" }, y: { turns: [], cursor: "x" } };
    const { pages } = boot(replies);
    pages.learn("c", range(5, 6, "x"));
    await pages.older("c");
    await expect(pages.older("c")).rejects.toThrow();
    expect(pages.turns("c")[0].earlier.cursor).toBe("y");
    replies.y = { turns: range(1, 2), cursor: "" };
    expect(ids(await pages.until("c"))).toBe("t1 t2 t3 t4 t5 t6");
  });

  it("shows a turn once even if two copies come together at the seam", async () => {
    const { pages } = boot({ x: { turns: [turn(1), turn(2), turn(2), turn(3)], cursor: "" } });
    pages.learn("c", range(3, 5, "x"));
    expect(ids(await pages.until("c"))).toBe("t1 t2 t3 t4 t5");
  });

  it("stops a lookup when another account opens a chat under the same key", async () => {
    const old = Promise.withResolvers();
    const { pages, earlierPage, window } = boot({ x: old.promise, y: { turns: range(1, 2), cursor: "" } });
    const sign = uid => window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid } }));
    sign("one");
    pages.learn("c", range(5, 7, "x"));
    const lookup = pages.until("c");
    sign("two");
    pages.learn("c", range(3, 4, "y"));
    old.resolve({ turns: range(1, 4), cursor: "" });
    expect(await lookup).toEqual([]);
    expect(earlierPage).toHaveBeenCalledTimes(1);
    expect(ids(pages.turns("c"))).toBe("t3 t4");
  });

  it("gives any copy of the newest turns the ones before it, also after new messages", async () => {
    const { pages } = boot({ x: { turns: range(1, 4), cursor: "" } });
    pages.learn("c", range(5, 8, "x"));
    await pages.older("c");
    // The server's newest page has moved on by two.
    expect(ids(pages.join(range(7, 10, "y")))).toBe("t1 t2 t3 t4 t5 t6 t7 t8 t9 t10");
    expect(ids(pages.join(range(7, 11, "y")))).toBe("t1 t2 t3 t4 t5 t6 t7 t8 t9 t10 t11");
  });

  it("closes no gap: where too much is new in between, only the new part counts", async () => {
    const { pages } = boot();
    pages.learn("c", range(1, 4, "x"));
    expect(ids(pages.join(range(9, 12, "y")))).toBe("t9 t10 t11 t12");
    expect(pages.turns("c")[0].earlier.cursor).toBe("y");
  });

  it("goes back as far as a turn, or to the start", async () => {
    const all = { d: { turns: range(7, 8), cursor: "c" }, c: { turns: range(5, 6), cursor: "b" }, b: { turns: range(1, 4), cursor: "" } };
    const { pages, earlierPage } = boot(all);
    pages.learn("c", range(9, 10, "d"));
    await pages.until("c", "t6");
    expect(earlierPage).toHaveBeenCalledTimes(2);
    expect(ids(await pages.until("c"))).toBe("t1 t2 t3 t4 t5 t6 t7 t8 t9 t10");
  });

  it("goes on after a page that failed, and past one with nothing to show", async () => {
    const pagesOf = { x: new Error("offline"), y: { turns: [], cursor: "z" }, z: { turns: range(1, 2), cursor: "" } };
    const { pages } = boot(pagesOf);
    pages.learn("c", range(3, 4, "x"));
    await expect(pages.older("c")).rejects.toThrow("offline");
    pagesOf.x = pagesOf.y;
    expect(ids(await pages.until("c"))).toBe("t1 t2 t3 t4");
  });

  it("takes over what a turn says later, and nothing of another account", async () => {
    let answer;
    const { pages, window } = boot({ x: new Promise(resolve => { answer = resolve; }) });
    const account = uid => window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid } }));
    account("one");
    pages.learn("c", range(3, 4, "x"));
    pages.learn("branch", range(3, 4));
    pages.changed("c", { turn_id: "t3", agent_review: { status: "completed" } });
    expect(pages.turns("branch")[0]).toEqual(turn(3));
    expect(pages.turns("c")[0]).toMatchObject({ question: "Q3", agent_review: { status: "completed" }, earlier: { cursor: "x" } });
    const late = pages.older("c");
    account("one");
    expect(pages.turns("c")).toHaveLength(2);
    account("two");
    answer({ turns: range(1, 2), cursor: "" });
    expect(await late).toEqual([]);
    expect(pages.turns("c")).toEqual([]);
  });
});
