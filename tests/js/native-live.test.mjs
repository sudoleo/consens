import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/native-live.js: which runs stand on the iPhone's Lock Screen,
// and that none stays there which nobody can end.
// In turns, not in time: on a busy machine five milliseconds may pass in one.
const settle = async (turns = 12) => { for (let n = 0; n < turns; n += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
const agent = (more = {}) => ({ runId: "r1", status: "running", startedAt: 1000, bookmark: { id: "c1" }, metadata: {},
  config: { executionMode: "agent", agentSettings: { model_id: "sonnet" } }, ...more });

function boot({ active = true, capable = true, hidden = false, answers = [], allowed = true } = {}) {
  const state = { runs: [], hidden, active, waits: [], open: 0 };
  const calls = { live: [], requests: [] };
  const { window } = loadScripts(["static/js/tab-status.js", "static/js/native-live.js"], {
    before(w) {
      Object.defineProperty(w.document, "hidden", { configurable: true, get: () => state.hidden });
      const later = w.setTimeout.bind(w);
      w.setTimeout = (work, ms) => { state.waits.push(ms); state.open += 1; return later(() => { state.open -= 1; work(); }, 0); };
      w.App = {
        t: text => text,
        native: {
          can: name => capable && name === "live-activity",
          liveActivity: async (...args) => {
            calls.live.push(args);
            if (args[0] === "start" && !allowed) throw new Error("");
            return { ok: true, token: "0a", environment: "production" };
          },
        },
        push: {
          active: () => state.active,
          request: async (...args) => {
            calls.requests.push(args);
            const status = answers.shift();
            if (status) throw Object.assign(new Error(""), { status });
          },
        },
        connect: { planOf: id => id === "my-plan" ? "claude" : null },
        runRegistry: { list: () => state.runs, visible: () => null },
      };
    },
  });
  return {
    ...calls, state,
    async emit(...runs) {
      state.runs = runs;
      window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
      // Until no pause of its own is left, however slowly the computer runs them.
      do await settle(); while (state.open);
    },
  };
}

describe("a running answer on the Lock Screen", () => {
  it("stands from the start of the run to its answer, and the server gets its address", async () => {
    const app = boot();
    await app.emit(agent());
    await app.emit(agent({ metadata: { hold: { id: "h" } } }));
    expect(app.live).toEqual([["start", "c1", 1000]]);
    expect(app.requests).toEqual([["PUT", "live", { chat: "c1", token: "0a", environment: "production" }]]);
    // The answer stands, the reviewers go on.
    await app.emit(agent({ metadata: { agentReview: { status: "running" } } }));
    expect(app.live.slice(1)).toEqual([["end", "c1"]]);
    await app.emit(agent({ status: "succeeded" }));
    expect(app.live).toHaveLength(2);
  });

  it("goes with a run that fails, is stopped or is gone", async () => {
    for (const after of [[agent({ status: "failed" })], [agent({ status: "canceled" })], []]) {
      const app = boot();
      await app.emit(agent());
      await app.emit(...after);
      expect(app.live.at(-1)).toEqual(["end", "c1"]);
    }
  });

  it("is taken away again when the server cannot follow it", async () => {
    for (const answers of [[404], [500], [409, 409, 409]]) {
      const tries = answers.length;
      const app = boot({ answers });
      await app.emit(agent());
      expect(app.requests).toHaveLength(tries);
      expect(app.live.map(([action]) => action)).toEqual(["start", "end"]);
      // Not again for the same run.
      await app.emit(agent());
      expect(app.live).toHaveLength(2);
    }
  });

  it("waits for a server that has not heard of the run yet", async () => {
    const app = boot({ answers: [409, 409] });
    await app.emit(agent());
    await vi.waitFor(() => expect(app.requests).toHaveLength(3));
    expect(app.state.waits).toEqual(expect.arrayContaining([1000, 3000]));
    expect(app.live).toEqual([["start", "c1", 1000]]);
  });

  it("is there only where someone can end it", async () => {
    for (const [options, run] of [
      [{ active: false }, agent()], [{ capable: false }, agent()], [{ hidden: true }, agent()],
      [{}, agent({ config: { executionMode: "agent", temporary: true } })],
      [{}, agent({ config: { executionMode: "agent", agentSettings: { model_id: "my-plan" } } })],
      [{}, agent({ config: { executionMode: "consensus" } })],
      [{}, agent({ bookmark: {} })], [{}, agent({ status: "succeeded" })],
    ]) {
      const app = boot(options);
      await app.emit(run);
      expect(app.live).toEqual([]);
    }
  });

  it("asks once where iOS allows none", async () => {
    const app = boot({ allowed: false });
    await app.emit(agent());
    await app.emit(agent());
    await app.emit(agent({ status: "succeeded" }));
    expect(app.live).toEqual([["start", "c1", 1000]]);
    expect(app.requests).toEqual([]);
  });

  it("leaves the display to the chat's next run", async () => {
    const app = boot();
    await app.emit(agent());
    app.live.length = 0;
    await app.emit(agent({ runId: "r2", startedAt: 2000 }));
    expect(app.live).toEqual([["end", "c1"], ["start", "c1", 2000]]);
    await app.emit(agent({ status: "succeeded" }), agent({ runId: "r2", startedAt: 2000 }));
    expect(app.live).toHaveLength(2);
  });
});
