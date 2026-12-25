import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

/**
 * A deletion still offering its Undo when the reader logs out happens before
 * the account's token goes: chats, a watch and a project alike; without the
 * token the request never leaves and the thing comes back at the next login.
 * performLogout is cut out of firebase.js (an ES module with
 * Firebase imports) and run against stand-ins, like the bookmark write queue.
 */
function logoutHarness({ watchCommit, projectSettle = () => Promise.resolve() }) {
  const source = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");
  const start = source.indexOf("async function performLogout()");
  const end = source.indexOf("async function openLogoutConfirm()", start);
  const events = [];
  const window = {
    App: {
      userSettings: { flush: () => Promise.resolve(true) },
      runRegistry: { cancelAll: () => events.push("cancel-runs") },
      watchDashboard: { commitPending: () => { events.push("watch-commit"); return watchCommit(); } },
      chatProjects: { settle: () => { events.push("project-settle"); return projectSettle(); } },
      toast: vi.fn(),
    },
  };
  const performLogout = Function(
    "window", "trackAppEvent", "settleUndoableBookmarkDeletes", "fetch", "signOut", "auth",
    "setActiveAuthIdentity", "resetLoadedRunAfterLogout", "clearAuthenticatedUiState", "clearLocalProviderKeys",
    `${source.slice(start, end)}\nreturn performLogout;`
  )(
    window,
    () => {},
    () => { events.push("chat-deletes"); return Promise.resolve(); },
    async () => ({ ok: true }),
    async () => { events.push("sign-out"); },
    {},
    () => {},
    () => events.push("reset-ui"),
    () => {},
    () => {}
  );
  return { performLogout, events, window };
}

describe("logout with a deletion still pending", () => {
  it("sends the watch's DELETE and waits for it before signing out", async () => {
    let answer;
    const { performLogout, events } = logoutHarness({
      watchCommit: () => new Promise(resolve => { answer = () => { events.push("watch-deleted"); resolve(); }; }),
    });
    const loggingOut = performLogout();
    await vi.waitFor(() => expect(typeof answer).toBe("function"));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(events).not.toContain("sign-out");
    answer();
    await loggingOut;
    expect(events.indexOf("watch-commit")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("watch-deleted")).toBeLessThan(events.indexOf("sign-out"));
    expect(events.indexOf("chat-deletes")).toBeLessThan(events.indexOf("sign-out"));
  });

  it("sends a deleted project's DELETE and waits for it before signing out", async () => {
    let answer;
    const { performLogout, events } = logoutHarness({
      watchCommit: () => Promise.resolve(),
      projectSettle: () => new Promise(resolve => { answer = () => { events.push("project-deleted"); resolve(); }; }),
    });
    const loggingOut = performLogout();
    await vi.waitFor(() => expect(typeof answer).toBe("function"));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(events).not.toContain("sign-out");
    answer();
    await loggingOut;
    expect(events.indexOf("project-deleted")).toBeLessThan(events.indexOf("sign-out"));
  });

  it("signs out after at most three seconds when the DELETE hangs", async () => {
    vi.useFakeTimers();
    try {
      const { performLogout, events } = logoutHarness({ watchCommit: () => new Promise(() => {}) });
      const loggingOut = performLogout();
      await vi.advanceTimersByTimeAsync(3100);
      await loggingOut;
      expect(events).toContain("sign-out");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a session that ended", () => {
  it("is said when it ended elsewhere, not after the reader's own logout", async () => {
    const source = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");
    const start = source.indexOf("const endedSession = {");
    const toast = vi.fn();
    const stored = new Map();
    const localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
    const endedSession = Function("window", "localStorage", "forgetStored", "LEFT_KEY", `${source.slice(start, source.indexOf("async function openLogoutConfirm()", start))}\nreturn endedSession;`)(
      { App: { toast } }, localStorage, key => stored.delete(key), "left");
    // The page's first word about a guest is no end of a session.
    endedSession.note(null);
    endedSession.leave();
    endedSession.note("uid-1");
    expect(toast).not.toHaveBeenCalled();
    endedSession.note("uid-1");
    expect(toast).toHaveBeenCalledWith({ message: "Your session has ended. Log in again.", tone: "error" });
    endedSession.note("uid-1", true);
    expect(toast).toHaveBeenLastCalledWith({ message: "Your session has ended. Log in again, and what you typed is back.", tone: "error" });
    // The logout of this browser holds in its other tabs too, until somebody logs in.
    expect(endedSession.onPurpose()).toBe(true);
    endedSession.stay();
    expect(endedSession.onPurpose()).toBe(false);
    localStorage.getItem = () => { throw new Error("blocked"); };
    expect(endedSession.onPurpose()).toBe(true);
    // Every way out of the page's own says so before it signs out.
    const ways = [...source.matchAll(/^.*\bsignOut\(auth\).*$/gm)].map(match => source.slice(match.index - 80, match.index));
    expect(ways.length).toBe(4);
    expect(ways.filter(before => before.includes("endedSession.leave();"))).toHaveLength(3);
  });
});
