/**
 * The number at "Archived chats" (static/js/archive-count.js): asked for when
 * a row is looked at, kept from then on, counted along with what this page and
 * the account's other devices do, and gone with the account.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.window.close()); vi.useRealTimers(); vi.restoreAllMocks(); });

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const BODY = `<button id="menu" data-archive-count><span>Archived chats</span><span class="archive-count"></span></button>
  <button id="row" data-archive-count><span>Archived chats</span><span class="archive-count"></span></button>`;

function boot({ here = 12, computers = null } = {}) {
  const asked = [];
  const answers = { here };
  const ctx = loadScripts(["static/js/archive-count.js"], { body: BODY, before(window) {
    window.auth = { currentUser: { uid: "a", getIdToken: async () => "token" } };
    window.bookmarksData = [{ id: "listed" }];
    window.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]), format: { number: value => value.toLocaleString("en") },
      ...(computers ? { connectArchive: { load: computers } } : {}) };
    window.fetch = async url => {
      asked.push(url);
      const value = typeof answers.here === "function" ? await answers.here() : answers.here;
      return value === null ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ count: value }) };
    };
  } });
  ctx.window.console.warn = () => {};
  contexts.push(ctx);
  const shown = () => ["menu", "row"].map(id => ctx.document.querySelector(`#${id} .archive-count`).textContent);
  const name = () => ctx.document.getElementById("menu").getAttribute("aria-label");
  return { ...ctx, asked, answers, shown, name, count: ctx.window.App.archiveCount };
}

describe("the number at Archived chats", () => {
  it("is asked for with the first look, stands at every row and is there at once the second time", async () => {
    const page = boot({ here: 1204 });
    expect(page.asked).toEqual([]);
    page.count.show();
    expect(page.shown()).toEqual(["", ""]);
    await flush();
    expect(page.shown()).toEqual(["1,204", "1,204"]);
    expect(page.name()).toBe("Archived chats, 1,204");
    expect(page.document.getElementById("menu").classList.contains("has-count")).toBe(true);
    page.count.show();
    expect(page.shown()[0]).toBe("1,204");
    await flush();
    expect(page.asked).toEqual(["/bookmarks/archived/count"]);
  });

  it("says nothing for an empty archive or a failed question, and asks again after one", async () => {
    const page = boot({ here: 0 });
    page.count.show();
    await flush();
    expect(page.shown()[0]).toBe("");
    expect(page.name()).toBeNull();
    page.count.mark(["one"], true);
    expect(page.name()).toBe("Archived chats, 1");

    const failed = boot({ here: null });
    failed.count.show();
    await flush();
    expect(failed.shown()[0]).toBe("");
    failed.answers.here = 3;
    failed.count.show();
    await flush();
    expect(failed.shown()[0]).toBe("3");
  });

  it("counts along with what this page does, each chat once", async () => {
    const page = boot({ here: 2 });
    page.count.mark(["early"], true);
    expect(page.shown()[0]).toBe("");
    page.count.show();
    await flush();
    page.count.mark(["x", "y"], true);
    expect(page.shown()[0]).toBe("4");
    // The account's line brings the word of it back.
    page.count.heard("x", true);
    expect(page.shown()[0]).toBe("4");
    page.count.mark(["x"], false);
    page.count.heard("x", false);
    expect(page.shown()[0]).toBe("3");
    page.count.show();
    await flush();
    expect(page.asked).toHaveLength(1);
  });

  it("asks once more when something changed during the question", async () => {
    let release;
    const page = boot({ here: () => new Promise(resolve => { release = resolve; }) });
    page.count.show();
    await flush();
    const first = release;
    page.count.mark(["x"], true);
    await flush();
    first(5);
    await flush();
    expect(page.shown()[0]).toBe("");
    release(6);
    await flush();
    expect(page.shown()[0]).toBe("6");
    expect(page.asked).toHaveLength(2);
  });

  it("asks again with the next look when another device did what it cannot count", async () => {
    const page = boot({ here: 2 });
    page.count.show();
    await flush();
    // A new answer in a chat of the list changes nothing here.
    page.count.heard("listed", false);
    page.count.show();
    await flush();
    expect(page.asked).toHaveLength(1);
    page.count.heard("other", true);
    expect(page.asked).toHaveLength(1);
    page.answers.here = 3;
    page.count.show();
    expect(page.shown()[0]).toBe("2");
    await flush();
    expect(page.shown()[0]).toBe("3");
    // What the dialog has read is known: a follow-up asked elsewhere takes it out.
    page.count.exact(["p", "q"]);
    page.count.heard("p", false);
    expect(page.shown()[0]).toBe("1");
    expect(page.asked).toHaveLength(2);
    page.window.dispatchEvent(new page.window.Event("consensio:computer-changed"));
    page.count.show();
    await flush();
    expect(page.asked).toHaveLength(3);
  });

  it("adds the chats on the user's computers and does not wait long for one", async () => {
    const quick = boot({ here: 2, computers: async show => { show([{ id: "pc_a" }]); show([{ id: "pc_a" }, { id: "pc_b" }]); return []; } });
    quick.count.show();
    await flush();
    expect(quick.shown()[0]).toBe("4");

    vi.useFakeTimers();
    let answer;
    const slow = boot({ here: 2, computers: show => new Promise(resolve => { answer = () => { show([{ id: "pc_a" }]); resolve([]); }; }) });
    slow.window.setTimeout = setTimeout;
    slow.count.show();
    await vi.advanceTimersByTimeAsync(2000);
    expect(slow.shown()[0]).toBe("");
    await vi.advanceTimersByTimeAsync(1500);
    expect(slow.shown()[0]).toBe("2");
    answer();
    await vi.advanceTimersByTimeAsync(1);
    expect(slow.shown()[0]).toBe("3");
  });

  it("belongs to one account: a logout or another one empties it, also under way", async () => {
    let release;
    const page = boot({ here: 7 });
    page.count.show();
    await flush();
    page.count.reset();
    expect(page.shown()).toEqual(["", ""]);
    page.answers.here = () => new Promise(resolve => { release = resolve; });
    page.count.show();
    await flush();
    page.window.auth.currentUser = { uid: "b", getIdToken: async () => "token" };
    release(7);
    await flush();
    expect(page.shown()[0]).toBe("");
    page.answers.here = 1;
    page.count.show();
    await flush();
    expect(page.shown()[0]).toBe("1");
    page.window.auth.currentUser = null;
    page.count.show();
    expect(page.shown()[0]).toBe("");
    await flush();
    expect(page.asked).toHaveLength(3);
  });
});
