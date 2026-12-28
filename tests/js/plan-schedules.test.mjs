import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

/** What Claude and ChatGPT do on a schedule (plan-schedules.js), as the page Scheduled says it. */
const KEY = "consensio.planSchedules.v1";
const RAN = "2026-12-20T08:00:00.000Z";
const TASK = {
  id: "t1", source: "claude_app", name: "Morning news", about: "", prompt: "SECRET PROMPT", rhythm: { every: "day", n: 1, times: ["08:00"], days: [], dates: [] },
  enabled: true, next: "2026-12-25T07:00:00.000Z", last: RAN, over: false, folder: "news", model: "claude-opus-5-6", url: "", where: "computer",
  runs: [{ at: RAN, due: null, state: "done", text: "Two new articles.", needs: "", url: "" }],
};
const READY = [{ id: "claude_app", state: "ready" }];

function boot({ device = {}, tasks = [TASK], sources = READY, key = "allowed", answer, plans = ["claude", "chatgpt"], stored } = {}) {
  const devices = [{ id: "d1", name: "Mac", online: true, schedules: true, providers: { chatgpt: { state: "ready" } }, ...device }];
  const ask = vi.fn(answer || (async () => ({ tasks, sources })));
  const { window } = loadScripts(["static/js/plan-schedules.js"], {
    before(w) {
      if (stored) w.localStorage.setItem(KEY, JSON.stringify(stored));
      w.App = {
        connect: { planOf: id => /^plan:([a-z]+):/.exec(id)?.[1] || "", status: () => "ready", devices: () => devices, allowed: () => plans, user: () => "u1", subscribe: () => () => {}, load: async () => {}, ask },
        connectAccess: { refresh: async () => {}, of: () => ({ key: { state: key } }), ready: async () => true },
      };
    },
  });
  return { window, ask, devices, schedules: window.App.planSchedules };
}
const rhythm = (every, extra = {}) => ({ rhythm: { every, n: 1, times: ["08:00"], days: [], dates: [], ...extra } });

describe("scheduled tasks of the plans", () => {
  it("asks an approved computer with a signature and keeps everything but the prompt in the browser", async () => {
    const { window, ask, schedules } = boot();
    await schedules.load();
    expect(ask).toHaveBeenCalledWith("d1", "POST", "/schedules", {}, { sign: true });
    const [item] = schedules.items();
    expect([item.key, item.plan, item.computer, item.prompt, item.away]).toEqual(["plan:d1:t1", "claude", "Mac", "SECRET PROMPT", false]);
    expect(window.localStorage.getItem(KEY)).toContain("Morning news");
    expect(window.localStorage.getItem(KEY)).not.toContain("SECRET PROMPT");
  });

  it("reads the computers once the account says which plans it has, also when the page asked before", async () => {
    const plans = [];
    const { window, ask, schedules } = boot({ plans });
    let tell;
    window.App.connect.subscribe = listener => { tell = listener; return () => {}; };
    const drawn = vi.fn();
    schedules.subscribe(drawn);
    await schedules.load();
    tell({ account: true });
    expect(ask).not.toHaveBeenCalled();
    plans.push("claude");
    tell({ account: true });
    await vi.waitFor(() => expect(schedules.items()).toHaveLength(1));
    await vi.waitFor(() => expect(drawn).toHaveBeenCalled());
    tell();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("drops what it does not know and links to nothing but claude.ai", async () => {
    const { schedules } = boot({ tasks: [
      { ...TASK, source: "elsewhere" }, { ...TASK, name: "" }, null, "x",
      { ...TASK, url: "javascript:alert(1)", rhythm: { every: "<b>", days: [9, "1"], times: "08:00" }, runs: [{ at: "never" }, { at: RAN, state: "odd", url: "https://claude.ai.example.com/x" }] },
    ] });
    await schedules.load();
    expect(schedules.items()).toHaveLength(1);
    const [item] = schedules.items();
    expect([item.url, item.rhythm.every, item.rhythm.days, item.runs.length, item.runs[0].state, item.runs[0].url]).toEqual(["", "other", [], 1, "", ""]);
  });

  it("opens only a run whose conversation the computer has, and only with a program that can", async () => {
    const id = "0123456789abcdef";
    const runs = [{ ...TASK.runs[0], id, opens: true }, { ...TASK.runs[0], id }, { ...TASK.runs[0], id: "../x", opens: true }];
    const { schedules } = boot({ device: { takes: true }, tasks: [{ ...TASK, runs }, { ...TASK, id: "t2", source: "chatgpt_app", runs }] });
    await schedules.load();
    expect(schedules.items().map(item => [item.takes, item.runs.map(run => run.id)])).toEqual([[true, [id, undefined, undefined]], [true, [undefined, undefined, undefined]]]);
    const before = boot({ tasks: [{ ...TASK, runs }] });
    await before.schedules.load();
    expect(before.schedules.items()[0].takes).toBe(false);
  });

  it("shows the last list while the computer is away and none of another account", async () => {
    const stored = { uid: "u1", seen: {}, devices: { d1: { at: Date.now() - 3600_000, name: "Mac", sources: READY, tasks: [TASK] } } };
    const away = boot({ device: { online: false }, stored });
    await away.schedules.load();
    expect(away.ask).not.toHaveBeenCalled();
    expect(away.schedules.items().map(item => item.away)).toEqual([true]);
    expect(away.schedules.notes()[0].key).toBe("away:d1");
    const other = boot({ device: { online: false }, stored: { ...stored, uid: "someone else" } });
    expect(other.schedules.items()).toEqual([]);
    expect(other.window.localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps nothing in a browser that is no longer allowed", async () => {
    const stored = { uid: "u1", seen: {}, devices: { d1: { at: 1, name: "Mac", sources: READY, tasks: [TASK] } } };
    const { window, ask, schedules } = boot({ key: "none", stored });
    await schedules.load();
    expect(ask).not.toHaveBeenCalled();
    expect(schedules.items()).toEqual([]);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(schedules.notes()[0].key).toBe("closed:d1");
  });

  it("says what is missing: an old program, a source that failed, chatgpt.com", async () => {
    const old = boot({ device: { schedules: false } });
    await old.schedules.load();
    expect(old.ask).not.toHaveBeenCalled();
    expect(old.schedules.notes().map(note => note.key)).toEqual(["old:d1", "chatgpt"]);
    expect(old.schedules.notes()[1]).toMatchObject({ words: "What you scheduled on chatgpt.com can only be seen there.",
      link: { label: "Open chatgpt.com", href: "https://chatgpt.com/" } });
    const failed = boot({ sources: [{ id: "claude_cloud", state: "failed" }], plans: ["claude"] });
    await failed.schedules.load();
    expect(failed.schedules.notes().map(note => note.key)).toEqual(["failed:d1"]);
    expect(failed.schedules.items()).toHaveLength(1);
    const offline = boot({ answer: async () => { throw new Error("gone"); }, plans: ["claude"] });
    await offline.schedules.load();
    expect(offline.schedules.notes().map(note => note.key)).toEqual(["failed:d1"]);
  });

  it("keeps the confirmed computer on a local schedule through disconnect and reconnect", async () => {
    const task = { ...TASK, id: "a".repeat(32), source: "consens", when: { every: "daily", time: "12:00" }, model_id: "plan:claude:opus", runs: [] };
    const { schedules, devices } = boot({ device: { plans: true }, answer: async (id, method, path) => ({
      tasks: path === "/planned" && id === "d1" ? [task] : [], sources: READY,
    }) });
    devices.push({ ...devices[0], id: "d2", name: "Laptop" });
    for (const online of [true, false, true]) {
      devices[0].online = online;
      await schedules.load({ force: true });
      expect(schedules.items()).toEqual([expect.objectContaining({ key: `plan:d1:${task.id}`, device: "d1", computer: "Mac", away: !online })]);
    }
  });

  it("says that a task runs twice as long as both of it are at work", async () => {
    const ours = { ...TASK, id: "a".repeat(32), source: "consens", prompt: "SECRET\n  PROMPT", when: { every: "daily", time: "08:00" }, model_id: "plan:claude:opus", runs: [] };
    const twice = async (tasks, own) => {
      const { schedules } = boot({ device: { plans: true, takes: true }, plans: ["claude"], answer: async (_id, _method, path) => (path === "/planned" ? { tasks: own } : { tasks, sources: READY }) });
      await schedules.load();
      return [schedules.items().filter(item => item.twin).length, schedules.notes().map(({ words }) => words)];
    };
    expect(await twice([TASK], [ours])).toEqual([2, ["“Morning news” runs twice, in consens and in the app it comes from. Pause it there."]]);
    expect(await twice([TASK, { ...TASK, id: "t2" }], [ours])).toEqual([3, ["2 tasks run twice, in consens and in the app they come from. Pause them there."]]);
    for (const [other, own] of [[{ enabled: false }, {}], [{}, { enabled: false }], [{ prompt: "Another" }, {}], [{ cut: true }, {}], [{ prompt: "" }, { prompt: "" }]]) {
      expect(await twice([{ ...TASK, ...other }], [{ ...ours, ...own }])).toEqual([0, []]);
    }
  });

  it("knows a task it took over by where it came from, whatever its words are now", async () => {
    const id = "0123456789abcdef";
    const ours = { ...TASK, id: "a".repeat(32), source: "consens", prompt: "Changed", taken: id, when: { every: "daily", time: "08:00" }, model_id: "plan:claude:opus", runs: [] };
    const seen = async (other = {}, own = {}) => {
      const { schedules } = boot({ device: { plans: true, takes: true }, plans: ["claude"], answer: async (_id, _method, path) => (path === "/planned" ? { tasks: [{ ...ours, ...own }] } : { tasks: [{ ...TASK, id, ...other }], sources: READY }) });
      await schedules.load();
      const theirs = schedules.items().find(item => item.source !== "consens");
      const mine = schedules.items().find(item => item.source === "consens");
      expect(schedules.moved(mine)).toBe(false);
      return [theirs.taken, Boolean(theirs.twin), schedules.notes().length, schedules.moved(theirs)];
    };
    expect(await seen()).toEqual([true, true, 1, true]);
    // Paused over there it runs once, and is still not offered again.
    expect(await seen({ enabled: false })).toEqual([true, false, 0, true]);
    expect(await seen({}, { taken: "fedcba9876543210" })).toEqual([false, false, 0, false]);
    // Paused here it still runs over there.
    expect(await seen({}, { enabled: false })).toEqual([true, false, 0, false]);
  });

  it("says why a run cannot be opened, where others can", async () => {
    const id = "0123456789abcdef", [run] = TASK.runs;
    const said = async (task, device = { takes: true }) => {
      const { schedules } = boot({ device, tasks: [{ ...TASK, source: "claude_app", ...task }] });
      await schedules.load();
      return schedules.closedText(schedules.items()[0]);
    };
    expect(await said({ runs: [{ ...run, id, opens: true }] })).toBe("");
    expect(await said({ runs: [{ ...run, id, opens: true }, run] })).toMatch(/^Runs without an arrow/);
    expect(await said({ runs: [run] })).toMatch(/^These runs/);
    expect(await said({ runs: [{ ...run, state: "running" }] })).toBe("");
    expect(await said({ source: "claude_cowork", runs: [run] })).toMatch(/Cowork/);
    expect(await said({ source: "claude_cloud", runs: [run] })).toBe("");
    expect(await said({ runs: [run] }, {})).toBe("");
  });

  it("leads on from chatgpt.com to a task here where the computer can do one, until the account puts that away", async () => {
    const { window, schedules } = boot();
    window.App.planTasks = { targets: () => [{ plan: "claude", off: "" }, { plan: "chatgpt", off: "" }] };
    window.App.watchSheet = { open: vi.fn() };
    const drawn = vi.fn();
    schedules.subscribe(drawn);
    await schedules.load();
    const [note] = schedules.notes();
    expect(note).toMatchObject({ key: "chatgpt", words: "Tasks from chatgpt.com can’t be shown here. Create them in consens and you’ll see their results here too.", link: { href: "https://chatgpt.com/" } });
    const started = () => {};
    note.action.run(null, started);
    expect(window.App.watchSheet.open).toHaveBeenCalledWith({ plan: "chatgpt", trigger: null, source: "watch_page", onStarted: started });
    window.App.planTasks = { targets: () => [{ plan: "chatgpt", off: "Signed out" }] };
    expect(schedules.notes()[0].words).toBe("What you scheduled on chatgpt.com can only be seen there.");
    drawn.mockClear();
    note.dismiss.run();
    expect([schedules.notes(), drawn.mock.calls.length]).toEqual([[], 1]);
    // It stays away after signing out, and only for this account.
    window.localStorage.removeItem(KEY);
    schedules.reset();
    expect(schedules.items() && schedules.notes().map(({ key }) => key)).not.toContain("chatgpt");
    window.App.connect.user = () => "u2";
    schedules.reset();
    expect(schedules.items() && schedules.notes().map(({ key }) => key)).toContain("chatgpt");
  });

  it("asks for the reader once per run", async () => {
    const run = { ...TASK.runs[0], state: "needs", needs: "Sign in again." };
    const { schedules } = boot({ tasks: [{ ...TASK, runs: [run] }] });
    await schedules.load();
    const [item] = schedules.items();
    expect(schedules.attention(item)).toBe("needs");
    schedules.look(item);
    expect(schedules.attention(item)).toBe("");
    expect(schedules.attention({ ...item, runs: [{ ...run, at: "2026-12-21T08:00:00.000Z" }] })).toBe("needs");
  });

  it("says the rhythm in words", () => {
    const { schedules: { rhythmText } } = boot();
    expect([
      rhythm("day"), rhythm("day", { n: 3 }), rhythm("week", { days: [1, 2, 3, 4, 5] }), rhythm("week", { days: [6, 7] }), rhythm("week", { days: [2] }),
      rhythm("week", { days: [1, 3] }), rhythm("week", { n: 2, days: [1] }), rhythm("hour", { n: 4, times: [] }), rhythm("hour", { times: [], days: [1, 2, 3, 4, 5] }),
      rhythm("month", { dates: [15] }), rhythm("event", { times: [] }), rhythm("other", { times: [] }),
    ].map(rhythmText)).toEqual([
      "Daily at 08:00", "Every 3 days at 08:00", "Weekdays at 08:00", "Weekends at 08:00", "Weekly on Tuesday at 08:00",
      "Mon, Wed at 08:00", "Every 2 weeks, Mon at 08:00", "Every 4 hours", "Weekdays, Every hour",
      "Monthly on day 15 at 08:00", "On an event", "On its own schedule",
    ]);
  });

  it("tells the model's words from ours", () => {
    const { schedules: { line, modelText } } = boot();
    expect(line(TASK)).toEqual({ words: "Two new articles.", own: true });
    expect(line({ ...TASK, runs: [{ at: RAN, state: "stopped", text: "", needs: "" }] })).toEqual({ words: "The last run did not finish.", own: false });
    expect(line({ ...TASK, runs: [], last: "" })).toEqual({ words: "It has not run yet.", own: false });
    expect(["claude-opus-5-6", "gpt-5.6-codex", "custom"].map(modelText)).toEqual(["Claude Opus 5.6", "GPT-5.6 Codex", "custom"]);
  });
});
