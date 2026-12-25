import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function boot(scripts = []) {
  let status = null;
  let metadata = {};
  let consensus = null;
  let hidden = false;
  const result = loadScripts([...scripts, "static/js/tab-status.js"], {
    before(window) {
      window.document.title = "consens.io";
      Object.defineProperty(window.document, "hidden", { configurable: true, get: () => hidden });
      window.App = { runRegistry: { visible: () => (status ? { status, metadata, consensus } : null) } };
    },
  });
  const { window } = result;
  return {
    window,
    title: () => window.document.title,
    run(next, data = {}) { status = next; metadata = data; window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change")); },
    end(saved) { consensus = saved; this.run("succeeded"); },
    hide() { hidden = true; window.document.dispatchEvent(new window.Event("visibilitychange")); },
    show() { hidden = false; window.document.dispatchEvent(new window.Event("visibilitychange")); },
  };
}

describe("tab status", () => {
  it("names a running and a finished run only while the page is hidden", () => {
    const app = boot();
    app.run("running");
    expect(app.title()).toBe("consens.io");
    app.hide();
    expect(app.title()).toBe("Working… · consens.io");
    app.run("succeeded");
    expect(app.title()).toBe("Answer ready · consens.io");
    app.show();
    expect(app.title()).toBe("consens.io");
  });

  it.each([["limit_reached", "Limit reached"], ["cut_short", "Ended"], ["declined", "Ended"], ["crashed", "Failed"]])("says how an answer without its end is over (%s)", (code, words) => {
    const app = boot(["static/js/agent-activity.js"]);
    app.hide();
    app.run("running");
    app.end({ completedTurn: { status: "failed", agent_failure: { code } } });
    expect(app.title()).toBe(`${words} · consens.io`);
  });

  it("says that a run paused by a reviewer waits for the user, also when it paused before", () => {
    const app = boot();
    app.run("running", { hold: { id: "a1b2c3d4e5f6" } });
    app.hide();
    expect(app.title()).toBe("Paused · consens.io");
    app.run("running", { hold: null });
    expect(app.title()).toBe("Working… · consens.io");
    // The reviewers' check of the answer, in the word of the activity's head.
    app.run("running", { agentReview: { mode: "audit", status: "running" } });
    expect(app.title()).toBe("Reviewing… · consens.io");
  });

  it("says that the agent waits for the user when it asked them something (ask_user)", () => {
    const app = boot();
    app.run("running", { hold: { id: "a1b2c3d4e5f6", ask: "browser" } });
    app.hide();
    expect(app.title()).toBe("Waiting for you · consens.io");
  });

  // A pause of a chat not
  // on screen ran into its timeout while the tab said nothing.
  it("says that a run of another chat waits for the user", () => {
    let runs = [];
    const result = loadScripts(["static/js/tab-status.js"], {
      before(window) {
        window.document.title = "consens.io";
        Object.defineProperty(window.document, "hidden", { configurable: true, get: () => true });
        window.App = { runRegistry: { visible: () => runs[0] || null, list: () => runs } };
      },
    });
    const { window } = result;
    const emit = () => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
    runs = [{ status: "running", metadata: {} }, { status: "running", metadata: { hold: { id: "a1b2c3d4e5f6" } } }];
    emit();
    expect(window.document.title).toBe("Paused · consens.io");
    // The agent's own question to the user comes first.
    runs = [...runs, { status: "running", metadata: { hold: { id: "0123456789ab", ask: "browser" } } }];
    emit();
    expect(window.document.title).toBe("Waiting for you · consens.io");
    // A pause of a run that ended is over.
    runs = [{ status: "running", metadata: {} }, { status: "failed", metadata: { hold: { id: "a1b2c3d4e5f6" } } }];
    emit();
    expect(window.document.title).toBe("Working… · consens.io");
  });

  it("cuts a long question before an emoji, never through it", () => {
    const app = boot(["static/js/app-core.js"]);
    app.window.App.setAppTitle(`${"a".repeat(62)}\u{1F600} and more words behind it`);
    expect(app.title()).toBe(`${"a".repeat(62)}… | consens.io`);
  });

  // Each projection of the visible run sets the page title again
  // (App.setAppTitle from run-view.js and agent-chat.js), right after the
  // registry event: a Compare run did it with every streamed chunk and wiped
  // "Working…", and its last projection wiped "Answer ready" at once.
  it("keeps its label in front of the title a projection sets while the page is hidden", () => {
    const app = boot(["static/js/app-core.js"]);
    const project = () => app.window.App.setAppTitle("Price of gold");
    app.run("running");
    project();
    app.hide();
    expect(app.title()).toBe("Working… · Price of gold | consens.io");
    project();
    expect(app.title()).toBe("Working… · Price of gold | consens.io");
    app.run("succeeded");
    project();
    expect(app.title()).toBe("Answer ready · Price of gold | consens.io");
    app.show();
    expect(app.title()).toBe("Price of gold | consens.io");
  });

  it("says of an answer that met a limit neither that it is ready nor that it failed", () => {
    const { window } = boot(["static/js/agent-activity.js"]);
    window.App.planOffer = { spent: code => code === "agent_tokens_exhausted" };
    const { state } = window.App.tabStatus;
    const saved = (code, words = "") => ({ status: "succeeded", consensus: { completedTurn: { status: "failed", error_code: code, consensus: words, agent_failure: { code } } } });
    expect(state(saved("limit_reached"))).toBe("limited");
    expect(state(saved("limit_reached", "Half of it."))).toBe("limited");
    expect(state(saved("provider_error"))).toBe("failed");
    expect(state(saved("cancelled", "Half of it."))).toBe("ready");
    expect(state({ status: "failed", consensus: { error: { code: "agent_tokens_exhausted" } } })).toBe("limited");
    expect(state({ status: "failed", consensus: { error: { code: "provider_busy" } } })).toBe("failed");
  });

  // run-notify.js tells the same states in a system notification.
  it("names a run's state once for every place that tells it", () => {
    const { state } = boot().window.App.tabStatus;
    expect([
      { status: "starting", metadata: {} },
      { status: "running", metadata: { agentReview: { status: "running" } } },
      { status: "running", metadata: { hold: { id: "a1b2c3d4e5f6" } } },
      { status: "running", metadata: { hold: { id: "a1b2c3d4e5f6", ask: "browser" } } },
      { status: "succeeded", metadata: {} },
      { status: "failed", metadata: {} },
      { status: "canceled", metadata: {} },
    ].map(state)).toEqual(["working", "reviewing", "paused", "asking", "ready", "failed", null]);
  });

  it("does not announce a run that was already done before the tab was left", () => {
    const app = boot();
    app.run("succeeded");
    app.hide();
    expect(app.title()).toBe("consens.io");
  });
});
