/**
 * The first requests of a signed-in start (static/js/early-requests.js): sent
 * from the head with the account's stored token, taken once by the account they
 * were asked for, and asked again where the token was refused.
 */
import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const SECOND = 1000;
const token = (claims = {}) => `x.${Buffer.from(JSON.stringify({ user_id: "u1", email_verified: true,
  exp: Math.floor(Date.now() / SECOND) + 1800, ...claims })).toString("base64url")}.y`;
const ok = body => ({ ok: true, status: 200, json: async () => body });

function boot({ stored = token(), session = {}, chat = "", agent = true, path = "/app", answer = async url => ok(url) } = {}) {
  const fetch = vi.fn(answer);
  const app = loadScripts(["static/js/early-requests.js"], { before(window) {
    window.history.replaceState(null, "", path);
    if (stored) window.localStorage.setItem("id_token", stored);
    window.fetch = fetch;
    window.App = { expectedSession: () => ({ known: false, account: true, verified: true, uid: "u1", ...session }),
      expectsAgent: () => agent, chatAddress: { expected: () => chat } };
  } });
  return { fetch, asked: () => fetch.mock.calls.map(([url]) => url), take: app.window.App.earlyRequests.take, window: app.window };
}
const START = ["/user_status", "/bookmarks?limit=35", "/api/my/settings"];

describe("App.earlyRequests", () => {
  it("asks for the start of the account this browser remembers, and for the chat of the address", () => {
    const page = boot({ chat: "b1" });
    expect(page.asked()).toEqual([...START, "/agent/models", "/bookmarks/b1", "/bookmarks/b1/conversation?order=newest&limit=20"]);
    for (const [, options] of page.fetch.mock.calls) expect(options.headers.Authorization).toBe(`Bearer ${page.window.localStorage.getItem("id_token")}`);
    expect(boot({ agent: false }).asked()).toEqual(START);
    // A chat on the user's own computer is asked for there.
    expect(boot({ agent: false, chat: `pc_mac_${"a".repeat(32)}` }).asked()).toEqual(START);
  });

  it("asks nothing without a token that is good for this account and still lasts", () => {
    const soon = Math.floor(Date.now() / SECOND) + 30;
    for (const page of [boot({ stored: "" }), boot({ stored: "no token" }), boot({ stored: token({ user_id: "u2" }) }),
      boot({ stored: token({ exp: soon }) }), boot({ stored: token({ email_verified: false }) }),
      boot({ session: { verified: false } }), boot({ session: { known: true } }), boot({ path: "/app/watches" })]) {
      expect(page.asked()).toEqual([]);
    }
  });

  it("gives each answer once, and only to its own account", async () => {
    const page = boot(), again = vi.fn();
    expect(page.take("/user_status", "u2", again)).toBeNull();
    expect(page.take("/user_status", "u1", again)).toBeNull();
    expect(await (await page.take("/api/my/settings", "u1", again)).json()).toBe("/api/my/settings");
    expect(page.take("/api/my/settings", "u1", again)).toBeNull();
    expect(page.take("/somewhere", "u1", again)).toBeNull();
    expect(again).not.toHaveBeenCalled();
  });

  it("asks again where the token was refused or the line broke, and passes any other answer on", async () => {
    const answers = { "/user_status": async () => ({ ok: false, status: 401 }), "/agent/models": async () => { throw new TypeError("Failed to fetch"); },
      "/api/my/settings": async () => ({ ok: false, status: 503 }), "/bookmarks?limit=35": async () => ok("early") };
    const page = boot({ answer: url => answers[url]() }), again = async () => ok("again");
    expect(await (await page.take("/user_status", "u1", again)).json()).toBe("again");
    expect(await (await page.take("/agent/models", "u1", again)).json()).toBe("again");
    expect((await page.take("/api/my/settings", "u1", again)).status).toBe(503);
  });

  it("lets an answer go that lay there too long", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const page = boot();
      const now = page.window.Date.now;
      page.window.Date.now = () => now() + 16 * SECOND;
      expect(page.take("/user_status", "u1", vi.fn())).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
