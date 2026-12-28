/**
 * What came of a message in a project chat, under its answer
 * (static/js/order-tasks.js, docs/connect.md "Koordinierender Chat").
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const chat = (number) => `pc_${MAC}_${String(number).padStart(32, "0")}`;
const MAIN = chat(9);

function boot({ items = [], live = [], device = {}, pending = false, keep = null } = {}) {
  const state = { live, pending, heard: true, changed: null };
  const calls = { open: vi.fn(), keep: vi.fn(() => keep) };
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/task-rows.js", "static/js/order-tasks.js"], {
    body: '<div class="answer"><div id="body">Four chats are at work.</div><div id="actions"></div></div>',
    before(win) {
      win.bookmarksData = items;
      win.openBookmark = calls.open;
      win.App = {
        connect: { PROVIDERS: {}, chat: (id) => ({ device: MAC, chat: id }), devices: () => [{ id: MAC, online: true, ...device }], subscribe() {} },
        connectTasks: { get: (id) => state.live.find((task) => task.id === id) || null, heard: () => state.heard, canResume: () => false, stop: vi.fn(), subscribe(listener) { state.changed = listener; } },
        streamReveal: { pending: () => state.pending }, chatScroll: { preserveAbove: calls.keep },
      };
    },
  });
  const body = document.getElementById("body");
  const under = (turn) => window.App.orderTasks.under(body, turn);
  // As it is read below the answer, and what stands below that.
  const read = () => {
    const node = document.querySelector(".order-tasks");
    return node && [node.querySelector(".order-state").textContent, ...[...node.querySelectorAll(".tasks-row")].map((row) => `${row.querySelector(".tasks-name").textContent}: ${row.querySelector(".tasks-time").textContent}`)];
  };
  return { window, document, body, state, calls, under, read };
}
const task = (number, serves, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, task: { by: MAIN, serves, begun: `2026-12-28T10:0${number}:00Z`, state, code: "", ...more } });
const now = (number, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, state, plan: "", since: 1, ended: 0, ...more });
const turn = (more = {}) => ({ id: "t1", plan_chat: MAIN, status: "completed", ...more });

afterEach(() => new Promise((resolve) => setTimeout(resolve)));

describe("the tasks of an order", () => {
  it("stand under the answer in the order they were begun, each with its word, and above them how far it is", () => {
    const { under, read, document, calls } = boot({ items: [task(3, ["t1"], "running"), task(1, ["t1"], "done"), task(2, ["t0", "t1"], "running"), task(4, ["t0"], "done"), { id: chat(5), title: "One's own" }],
      live: [now(2, "asking"), now(3, "running")] });
    under(turn());
    expect(read()).toEqual(["1 of 3 done", "Chat 1: Done", "Chat 2: Needs you", "Chat 3: Working"]);
    expect([...document.querySelector(".answer").children].map((node) => node.id || node.className)).toEqual(["body", "order-tasks", "actions"]);
    document.querySelectorAll(".order-tasks .tasks-open")[1].click();
    expect(calls.open).toHaveBeenCalledWith(chat(2));
  });

  it("say of a single one nothing above it, and of all that are done just that", () => {
    const one = boot({ items: [task(1, ["t1"], "running")], live: [now(1, "running")] });
    one.under(turn());
    expect(one.read()).toEqual(["", "Chat 1: Working"]);
    expect(one.document.querySelector(".order-state").hidden).toBe(true);
    const two = boot({ items: [task(1, ["t1"], "done"), task(2, ["t1"], "done")] });
    two.under(turn());
    expect(two.read()).toEqual(["All 2 done", "Chat 1: Done", "Chat 2: Done"]);
  });

  it("are known from the answer where the list of chats does not reach that far back", () => {
    const { under, read } = boot({ items: [task(2, ["t1"], "running")], live: [now(2, "running")] });
    under(turn({ tasks: [{ ...task(1, ["t1"], "failed", { code: "limit_reached" }) }, { ...task(2, ["t1"], "done"), title: "Before it was renamed" }, task(3, ["t1"], "stopped")] }));
    expect(read()).toEqual(["0 of 3 done", "Chat 1: Limit reached", "Chat 2: Working", "Chat 3: Stopped"]);
  });

  it("go on where they stand, and one that a later answer began comes in at the end", async () => {
    const { under, read, state, window, document, calls } = boot({ items: [task(1, ["t1"], "running")], live: [now(1, "running")] });
    under(turn());
    const row = document.querySelector(".tasks-row");
    state.live = [now(1, "done"), now(2, "running")];
    window.bookmarksData.unshift(task(2, ["t1"], "running"));
    state.changed({ steps: [chat(1)] });
    expect(read()).toEqual(["", "Chat 1: Working"]);
    state.changed({});
    await vi.waitFor(() => expect(read()).toEqual(["1 of 2 done", "Chat 1: Done", "Chat 2: Working"]));
    expect(document.querySelector(".tasks-row")).toBe(row);
    expect(calls.keep).toHaveBeenCalled();
  });

  it("move nothing that is being read further down", () => {
    const restore = vi.fn();
    const { under, state, window, document } = boot({ items: [task(1, ["t1"], "running")], live: [now(1, "running")], keep: restore });
    under(turn());
    expect(restore).not.toHaveBeenCalled();
    const moves = document.querySelector(".order-tasks").animate = vi.fn();
    window.bookmarksData.unshift(task(2, ["t1"], "running"));
    under(turn());
    expect([restore.mock.calls.length, moves.mock.calls.length, state.live.length]).toEqual([1, 0, 1]);
  });

  it("wait for the answer's last words, and go with it", () => {
    const { under, read, state, document } = boot({ items: [task(1, ["t1"], "done")], pending: true });
    under(turn({ status: "pending" }));
    under(turn());
    expect(read()).toBeNull();
    state.pending = false;
    under(turn());
    expect(read()).toEqual(["", "Chat 1: Done"]);
    under(turn({ id: "t2" }));
    expect(read()).toBeNull();
    under(turn());
    under(null);
    expect(document.querySelector(".order-tasks")).toBeNull();
  });

  it("claim nothing of a computer that is away", () => {
    const { under, read } = boot({ items: [task(1, ["t1"], "running"), task(2, ["t1"], "done")], device: { online: false } });
    under(turn());
    expect(read()).toEqual(["1 of 2 done", "Chat 1: ", "Chat 2: Done"]);
  });

  it("are at work until the computer has said what it does", () => {
    const { under, read, state } = boot({ items: [task(1, ["t1"], "running")] });
    state.heard = false;
    under(turn());
    expect(read()).toEqual(["", "Chat 1: Working"]);
    state.heard = true;
    under(turn());
    expect(read()).toEqual(["", "Chat 1: "]);
  });
});
