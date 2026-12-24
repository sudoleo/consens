/**
 * Until Firebase has answered, the account this browser expects counts
 * (static/js/auth-session-state.js): what was begun for it goes on once
 * Firebase names the same one, and is late for anybody else.
 */
import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function boot(session = { known: false, verified: true, uid: "u1" }) {
  const { window } = loadScripts(["static/js/auth-session-state.js"], { before(win) { win.App = { expectedSession: () => session }; } });
  return { window, state: window.App.authState };
}

describe("the account a page expects", () => {
  it("is current before Firebase answers and stays so when it names the same one", () => {
    const { state } = boot();
    const begun = state.generation;
    expect(state.expecting).toBe("u1");
    expect(state.isCurrent("u1", begun, undefined)).toBe(true);
    expect(state.isCurrent("u2", begun, undefined)).toBe(false);
    // Firebase has its user a moment before it says so.
    expect(state.isCurrent("u1", begun, "u1")).toBe(true);
    expect(state.isCurrent("u1", begun, "u2")).toBe(false);
    state.setIdentity("u1");
    expect(state.expecting).toBeNull();
    expect(state.isCurrent("u1", begun, "u1")).toBe(true);
    expect(state.isCurrent("u1", begun, undefined)).toBe(false);
  });

  it("is late once somebody else, nobody or no answer comes", () => {
    for (const end of [page => page.state.setIdentity("u2"), page => page.state.setIdentity(null), page => page.state.publish(null),
      page => page.window.dispatchEvent(new page.window.Event("consensio:auth-unavailable"))]) {
      const page = boot(), begun = page.state.generation;
      end(page);
      expect(page.state.expecting).toBeNull();
      expect(page.state.isCurrent("u1", begun, undefined)).toBe(false);
    }
    // The same person signs in again on this page: a new session.
    const { state } = boot();
    const begun = state.generation;
    state.setIdentity(null);
    state.setIdentity("u1");
    expect(state.isCurrent("u1", begun, "u1")).toBe(false);
  });

  it("is nobody without a confirmed session", () => {
    expect(boot({ known: false, verified: false, uid: "u1" }).state.expecting).toBeNull();
    expect(boot({ known: false, verified: true, uid: null }).state.expecting).toBeNull();
  });
});
