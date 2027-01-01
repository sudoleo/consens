/**
 * Settling and deleting chats wherever they live (static/js/connect-archive.js):
 * one request a chat, what each computer said, and what stayed as it was.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.window.close()); vi.restoreAllMocks(); });

function boot({ devices = [{ id: "mac", name: "Mac", online: true }], old = [], answer = () => [200, {}], pages = {} } = {}) {
  const calls = [];
  let open = 0;
  const seen = { most: 0 };
  const ctx = loadScripts(["static/js/connect-archive.js", "static/js/connect-archive-work.js"], { before(window) {
    window.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
    window.App = {
      t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
      connect: { allowed: () => ["claude"], status: () => "ready", devices: () => devices, knows: id => !old.includes(place(id)?.device || id),
        chat: id => place(id), chatComputer: id => devices.find(device => device.id === place(id).device)?.name,
        archivePage: async (device, cursor) => { const page = pages[device]?.[cursor || ""]; if (!page) throw new Error("away"); return page; },
        fetch: async (url, options) => {
          calls.push([options.method, url, options.body ? JSON.parse(options.body) : null]);
          seen.most = Math.max(seen.most, open += 1);
          await new Promise(resolve => setTimeout(resolve, 1));
          open -= 1;
          const [status, body] = answer(url, options);
          return { ok: status < 400, status, json: async () => body };
        } },
    };
  } });
  const place = id => { const [, device] = /^pc_([a-z]+)_/.exec(id || "") || []; return device ? { device } : null; };
  contexts.push(ctx);
  return { ...ctx, calls, seen, archive: ctx.window.App.connectArchive };
}
const sets = outcome => Object.fromEntries(Object.entries(outcome).map(([name, ids]) => [name, [...ids]]));

describe("chats on a computer, settled and deleted", () => {
  it.each(["archive", "unarchive", "delete"])("does not send %s after signing out while waiting for the token", async action => {
    const { archive, calls, window } = boot();
    const result = archive.send(action, ["pc_mac_a"]);
    window.auth.currentUser = null;
    await expect(result).rejects.toMatchObject({ stale: true });
    expect(calls).toEqual([]);
  });

  it("knows which chats live where", () => {
    const { archive } = boot({ old: ["mini"] });
    expect(archive.split(["b1", "pc_mac_a", "b2"])).toEqual({ here: ["b1", "b2"], there: ["pc_mac_a"] });
    expect([archive.can("b1"), archive.can("pc_mac_a"), archive.can("pc_mini_a")]).toEqual([true, true, false]);
  });

  it("asks one chat at a time, a few together, and tells done from gone and failed", async () => {
    const ids = Array.from({ length: 30 }, (_, index) => `pc_mac_${index}`);
    const { archive, calls, seen } = boot({ answer: url => (url.includes("_3/") ? [404, { code: "chat_not_found" }] : url.includes("_4/") ? [503, { code: "device_offline" }] : [200, {}]) });
    const outcome = sets(await archive.send("archive", ids));
    expect(calls).toHaveLength(30);
    expect(calls[0]).toEqual(["PATCH", "/bookmarks/pc_mac_0/archive", { archived: true }]);
    expect(seen.most).toBeLessThanOrEqual(8);
    expect([outcome.missing, outcome.failed, outcome.done.length]).toEqual([["pc_mac_3"], ["pc_mac_4"], 28]);
  });

  it("counts a chat that is gone as deleted, and one a program does not know as failed", async () => {
    const { archive, calls } = boot({ answer: url => [404, { code: url.includes("_a") ? "chat_not_found" : "not_found" }] });
    expect(sets(await archive.send("delete", ["pc_mac_a", "pc_mac_b"]))).toEqual({ done: ["pc_mac_a"], missing: [], failed: ["pc_mac_b"] });
    expect(calls[0]).toEqual(["DELETE", "/chats/pc_mac_a", null]);
  });

  it("goes no further once the account has changed", async () => {
    const { archive, calls, window } = boot({ answer: () => { window.auth.currentUser = null; return [200, {}]; } });
    const ids = Array.from({ length: 20 }, (_, index) => `pc_mac_${index}`);
    await expect(archive.send("archive", ids)).rejects.toMatchObject({ stale: true });
    expect(calls.length).toBeLessThanOrEqual(8);
  });

  it("says why chats stayed: the computer is away, or its program is older", () => {
    expect(boot({ devices: [{ id: "mac", name: "Mac", online: false }] }).archive.why(["b1", "pc_mac_a"]))
      .toBe("Mac isn’t reachable, so its chats stayed as they were.");
    expect(boot({ old: ["mac"] }).archive.why(["pc_mac_a"])).toBe("The consens app on Mac needs an update for that. Its chats stayed as they were.");
    expect(boot().archive.why(["b1", "pc_mac_a"])).toBe("");
  });

  it("reads every archive to its end and names the computers that did not answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { archive } = boot({
      devices: [{ id: "mac", name: "Mac", online: true }, { id: "mini", name: "Mini", online: true }, { id: "away", name: "Away", online: false }],
      pages: { mac: { "": { bookmarks: [{ id: "pc_mac_a", archived: true }], has_more: true, next_cursor: "n" },
        n: { bookmarks: [{ id: "pc_mac_b", archived: true }, { id: "pc_mac_c" }] } } } });
    const shown = [];
    const left = await archive.load(chats => shown.push(...chats.map(chat => chat.id)));
    expect(shown).toEqual(["pc_mac_a", "pc_mac_b"]);
    expect(left.sort()).toEqual(["Away", "Mini"]);
  });

  it("finds old project chats past page ten, even with short pages", async () => {
    const mac = {};
    for (let n = 0; n < 12; n++) mac[n || ""] = { bookmarks: [{ id: "pc_mac_" + n, archived: true }],
      has_more: n < 11, next_cursor: String(n + 1) };
    const { archive } = boot({ pages: { mac } });
    const ids = [];
    expect(await archive.load(chats => ids.push(...chats.map(item => item.id)))).toEqual([]);
    expect(ids).toHaveLength(12);
    expect(ids.at(-1)).toBe("pc_mac_11");
  });

  it("stops a broken cursor instead of giving the archive the same chats over and over", async () => {
    const mac = { "": { bookmarks: [{ id: "a", archived: true }], has_more: true, next_cursor: "n" },
      n: { bookmarks: [{ id: "b", archived: true }], has_more: true, next_cursor: "n" } };
    const { archive } = boot({ pages: { mac } });
    const ids = [];
    await archive.load(chats => ids.push(...chats.map(item => item.id)));
    expect(ids).toEqual(["a", "b"]);
  });

  it("does not fetch another page for a closed dialog", async () => {
    const { archive, window } = boot();
    const page = window.App.connect.archivePage = vi.fn(async () => ({
      bookmarks: [{ id: "a", archived: true }], has_more: true, next_cursor: "next",
    }));
    await archive.load(() => false);
    expect(page).toHaveBeenCalledTimes(1);
  });
});
