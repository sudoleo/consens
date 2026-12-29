import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/native-live.js: which runs stand on the iPhone's Lock Screen,
// and that none stays there which nobody can end. `together`: the app has one
// display for all of them.
// In turns, not in time: on a busy machine five milliseconds may pass in one.
const settle = async (turns = 12) => { for (let n = 0; n < turns; n += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
const agent = (more = {}) => ({ runId: "r1", status: "running", startedAt: 1000, bookmark: { id: "c1" }, metadata: {},
  config: { executionMode: "agent", agentSettings: { model_id: "sonnet" } }, ...more });

function boot({ active = true, capable = true, hidden = false, answers = [], allowed = true, together = false } = {}) {
  const state = { runs: [], hidden, active, auth: { generation: 1 }, waits: [], open: 0 };
  const calls = { live: [], requests: [] };
  const { window } = loadScripts(["static/js/tab-status.js", "static/js/native-live.js"], {
    before(w) {
      Object.defineProperty(w.document, "hidden", { configurable: true, get: () => state.hidden });
      const later = w.setTimeout.bind(w);
      w.setTimeout = (work, ms) => { state.waits.push(ms); state.open += 1; return later(() => { state.open -= 1; work(); }, 0); };
      w.App = {
        t: text => text,
        authState: state.auth,
        native: {
          can: name => capable && (name === "live-activity" || (together && name === "live-runs")),
          liveRuns: async (...args) => {
            calls.live.push(args);
            if (args[0] === "start" && !allowed) throw new Error("");
            return { ok: true, key: "k1", token: "0b", environment: "production" };
          },
          liveActivity: async (...args) => {
            calls.live.push(args);
            if (args[0] === "start" && !allowed) throw new Error("");
            return { ok: true, token: "0a", environment: "production" };
          },
        },
        push: {
          active: () => state.active,
          deviceId: () => "phone-1",
          request: async (...args) => {
            calls.requests.push(args);
            const answer = answers.shift();
            const status = typeof answer === "function" ? await answer() : answer;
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

describe("one display for all running answers", () => {
  const START = ["start", "c1", 1000];
  const other = more => agent({ runId: "r2", startedAt: 2000, bookmark: { id: "c2" }, ...more });

  it("is brought up once, and the server does the rest", async () => {
    const app = boot({ together: true });
    await app.emit(agent());
    expect(app.live).toEqual([START]);
    expect(app.requests).toEqual([["PUT", "live", { device: "phone-1", key: "k1", token: "0b", environment: "production" }]]);
    await app.emit(agent({ metadata: { hold: { id: "h" } } }), other());
    await app.emit(agent({ status: "succeeded" }), other());
    await app.emit(agent({ status: "succeeded" }), other({ status: "failed" }));
    expect(app.live).toEqual([START]);
    expect(app.requests).toHaveLength(1);
    // Nothing ran here in between: the person may have swiped the last one away.
    await app.emit(agent({ runId: "r3", startedAt: 3000 }));
    expect(app.live.at(-1)).toEqual(["start", "c1", 3000]);
  });

  it("does not end the next display when the previous registration is refused late", async () => {
    let refuse;
    const pending = new Promise(resolve => { refuse = () => resolve(409); });
    const app = boot({ together: true, answers: [409, 409, () => pending] });
    await app.emit(agent());
    expect(app.requests).toHaveLength(3);
    await app.emit();
    await app.emit(other());
    refuse();
    await settle();
    expect(app.live.at(-1)).toEqual(["start", "c2", 2000]);
  });

  it("stops retrying when notifications have been switched off", async () => {
    const app = boot({ together: true, answers: [() => { app.state.active = false; return 409; }] });
    await app.emit(agent());
    expect(app.live).toEqual([START]);
    expect(app.requests).toHaveLength(1);
  });

  it("does not retry for another account on the same phone", async () => {
    const app = boot({ together: true, answers: [() => { app.state.auth.generation++; return 409; }] });
    await app.emit(agent());
    expect(app.live).toEqual([START]);
    expect(app.requests).toHaveLength(1);
  });

  it("also stands for a run with the person's own plan", async () => {
    const app = boot({ together: true });
    await app.emit(agent({ bookmark: { id: "pc_abc_1" }, config: { executionMode: "agent", agentSettings: { model_id: "my-plan" } } }));
    expect(app.live).toEqual([["start", "pc_abc_1", 1000]]);
  });

  it("goes again when the server knows of no run, and is not asked for twice", async () => {
    const app = boot({ together: true, answers: [409, 409, 409] });
    await app.emit(agent());
    await app.emit(agent());
    expect(app.requests).toHaveLength(3);
    // Each time the one that stands then.
    expect(app.live).toEqual([START, START, START, ["end"]]);
    // Over before it is asked again.
    const over = boot({ together: true, answers: [() => { over.state.runs = [agent({ status: "succeeded" })]; return 409; }] });
    await over.emit(agent());
    expect([over.requests.length, over.live.at(-1)]).toEqual([1, ["end"]]);
    // Nobody knows whether the server follows it: the app asks when it is opened.
    const unheard = boot({ together: true, answers: [503] });
    await unheard.emit(agent());
    expect(unheard.live).toEqual([START]);
    const refused = boot({ together: true, allowed: false });
    await refused.emit(agent());
    await refused.emit(agent());
    expect([refused.live, refused.requests]).toEqual([[START], []]);
  });

  it("is there only where someone can end it", async () => {
    for (const [options, run] of [
      [{ active: false }, agent()], [{ hidden: true }, agent()],
      [{}, agent({ config: { executionMode: "agent", temporary: true } })],
      [{}, agent({ config: { executionMode: "consensus" } })],
      [{}, agent({ bookmark: {} })], [{}, agent({ status: "succeeded" })],
    ]) {
      const app = boot({ together: true, ...options });
      await app.emit(run);
      expect(app.live).toEqual([]);
    }
  });
});
