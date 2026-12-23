/**
 * The words inside the chats on the user's own computers
 * (static/js/connect-search.js): every computer that can searches its own,
 * and the chats at consens never wait for one.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));
const later = ms => new Promise(resolve => setTimeout(resolve, ms));
const hit = (id, match = "Rome") => ({ bookmark_id: id, turn_id: "t1", place: "answer", before: "", match, after: "" });
const MAC = { id: "mac", name: "Mac", online: true }, MINI = { id: "mini", name: "Mini", online: true };

function boot({ devices = [MAC], old = [], find, status = "ready", chats = ["pc_mac_a", "pc_mini_b"], allowed = ["claude"] } = {}) {
  const asked = [];
  const changed = vi.fn();
  const ctx = loadScripts(["static/js/connect-search.js"], { before(window) {
    window.bookmarksData = chats.map(id => ({ id }));
    window.App = {
      t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
      bookmarkUi: { addListRows: vi.fn(rows => window.bookmarksData.push(...rows)) },
      connect: { allowed: () => allowed, status: () => status, load: vi.fn(async () => { status = "ready"; }), devices: () => devices,
        knows: id => !old.includes(id), chat: id => { const [, device] = /^pc_([a-z]+)_/.exec(id || "") || []; return device ? { device } : null; },
        findIn: vi.fn(async (device, body, { signal }) => { asked.push([device, body]); return find(device, body, signal); }) },
    };
  } });
  contexts.push(ctx);
  return { ...ctx, App: ctx.window.App, asked, changed, finder: ctx.window.App.connectSearch.finder(changed), at: next => { devices = next; } };
}

describe("searching the chats on the user's computers", () => {
  it("asks once the typing rests, follows the computer to the end and shows each part as it comes", async () => {
    const { finder, asked, changed, App } = boot({ find: async (device, { cursor }) => (cursor
      ? { results: [hit("pc_mac_c")], bookmarks: [{ id: "pc_mac_c" }, { id: "pc_mac_z", archived: true }] }
      : { results: [hit("pc_mac_a")], bookmarks: [{ id: "pc_mac_a" }], next_cursor: "n1" }) });
    finder.look("ro");
    finder.look("rome");
    expect(finder.asking()).toBe(true);
    expect(asked).toEqual([]);
    await vi.waitFor(() => expect(finder.asking()).toBe(false));
    expect(asked).toEqual([["mac", { query: "rome" }], ["mac", { query: "rome", cursor: "n1" }]]);
    expect([...finder.hits().keys()]).toEqual(["pc_mac_a", "pc_mac_c"]);
    expect(changed.mock.calls.length).toBeGreaterThanOrEqual(3);
    // One that is not in the list yet comes into it, an archived one does not.
    expect(App.bookmarkUi.addListRows.mock.calls).toEqual([[[{ id: "pc_mac_c" }]]]);
    expect(finder.note()).toBe("");
  });

  it("drops what an earlier word finds late, and everything once the field is empty", async () => {
    const waiting = [];
    const { finder } = boot({ find: (_, body, signal) => new Promise(resolve => waiting.push({ body, signal, resolve })) });
    finder.look("rome");
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    finder.look("tax");
    expect(waiting[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[0].resolve({ results: [hit("pc_mac_a")] });
    await later(5);
    expect(finder.hits().size).toBe(0);
    finder.look("");
    waiting[1].resolve({ results: [hit("pc_mac_a", "tax")] });
    await later(5);
    expect([finder.hits().size, finder.asking(), finder.note()]).toEqual([0, false, ""]);
  });

  it("keeps the rows of a shorter word until the longer one is through", async () => {
    let go;
    const { finder } = boot({ find: (_, { query }) => (query === "rom" ? { results: [hit("pc_mac_a")] } : new Promise(resolve => { go = resolve; })) });
    finder.look("rom");
    await vi.waitFor(() => expect(finder.hits().size).toBe(1));
    await vi.waitFor(() => expect(finder.asking()).toBe(false));
    finder.look("rome");
    expect(finder.hits().size).toBe(1);
    await vi.waitFor(() => expect(go).toBeDefined());
    go({ results: [] });
    await vi.waitFor(() => expect(finder.hits().size).toBe(0));
  });

  it.each([
    ["is away", { devices: [{ ...MAC, online: false }] }, "Mac isn’t reachable. Its chats are only found by their name."],
    ["has an older program", { old: ["mac"] }, "Chats on Mac are only found by their name until the consens app there is updated."],
    ["breaks off", { find: async () => { throw new Error("gone"); } }, "Mac isn’t reachable. Its chats are only found by their name."],
    ["is one of two that are away", { devices: [{ ...MAC, online: false }, { ...MINI, online: false }] }, "Chats on 2 of your computers are only found by their name right now."],
  ])("says one quiet sentence when a computer %s", async (_, options, sentence) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { finder, asked, changed } = boot({ find: async () => ({ results: [] }), ...options });
    finder.look("rome");
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await vi.waitFor(() => expect(finder.note()).toBe(sentence));
    if (!options.find) expect(asked).toEqual([]);
  });

  it("says nothing of a computer without chats here, and asks nobody without a plan", async () => {
    const away = boot({ devices: [{ ...MAC, online: false }], chats: [] });
    away.finder.look("rome");
    await vi.waitFor(() => expect(away.changed).toHaveBeenCalled());
    expect(away.finder.note()).toBe("");
    const none = boot({ allowed: [] });
    none.finder.look("rome");
    expect(none.finder.asking()).toBe(false);
  });

  it("shows what one computer found while another one still looks", async () => {
    const { finder } = boot({ devices: [MAC, MINI], find: device => (device === "mac" ? { results: [hit("pc_mac_a")] } : new Promise(() => {})) });
    finder.look("rome");
    await vi.waitFor(() => expect([...finder.hits().keys()]).toEqual(["pc_mac_a"]));
    expect(finder.asking()).toBe(true);
    finder.reset();
    expect(finder.asking()).toBe(false);
  });
});
