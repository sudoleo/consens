import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/** A conversation goes on with a model of the other side (chat-handoff.js): what leaves, what stays, and what a failure leaves behind. */
const hex = number => String(number).padStart(32, "0");
const turn = (number, more = {}) => ({ turn_id: hex(number), question: `Q${number}`, consensus: `A${number}`, status: "completed",
  agent_settings: { model_id: "gpt", label: "GPT" }, agent_review: { claims: ["No"] }, agent_activity: [{ name: "command" }], changes: { files: [] }, ...more });
const OLD = "c1", BACK = `pc_mac_${hex(900)}`;

function boot({ answers = [], files = [], older = [] } = {}) {
  const sent = [], replies = [...answers];
  let run = null;
  const say = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data), blob: async () => new app.window.Blob(["x"]) });
  const moved = [];
  const app = loadScripts(["static/js/chat-handoff.js"], {
    before(window) {
      window.crypto.randomUUID ??= () => crypto.randomUUID();
      window.TextEncoder ??= TextEncoder;
      window.CSS ??= { escape: text => text };
      window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      const answer = async (to, body) => {
        sent.push({ to, body: JSON.parse(JSON.stringify(body)) });
        const [status, data] = replies.shift() || [201, { chat_id: to ? BACK : "new", bookmark_meta: { id: "b_new", title: "T" } }];
        return { response: say(status, data), data };
      };
      window.fetch = vi.fn(async (url, { method, body } = {}) => {
        if (url === "/agent/chats/carried") { const { response } = await answer("", JSON.parse(body)); return response; }
        if (method === "POST") { sent.push({ url, body: JSON.parse(body) }); return say(201, { file: { id: hex(777), name: "again" } }); }
        return url.endsWith("/files") ? say(200, { files }) : say(200, {});
      });
      window.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]),
        connect: { chat: id => (id?.startsWith("pc_") ? { device: "mac", chat: id.slice(7) } : null), carry: (to, body) => answer(to, body) },
        runRegistry: { isAuthCurrent: () => true, isVisible: () => false, move: (id, value) => moved.push(value), update: (id, change) => change(run) },
        agentChat: { modelLabel: id => id }, readJson: response => response.json(), httpError: (_, data) => new Error(data.error),
        withRequestDeadline: operation => operation(new window.AbortController().signal),
        chatPages: { turns: () => [], older: vi.fn(async () => older.splice(0)) },
        bookmarkUi: { added: vi.fn(), replacePendingBookmarkWithReady: vi.fn() },
        temporaryChat: { adopt: vi.fn(() => true) }, chatProjects: { join: vi.fn() },
      };
    },
  });
  // As agent-chat.js send leaves it: the newest turn already says where it goes on.
  const context = (turns, more = {}) => (run = { runId: "r1", question: "Next", auth: { uid: "u1" }, historyTurns: turns.length ? turns.with(-1, { ...turns.at(-1), carried: { chat: OLD, entry: "b_old" } }) : [], attachmentMeta: [], metadata: {}, config: {},
    basis: { chatId: OLD, bookmarkId: "b_old", title: "Eggs", historyTurns: turns.slice(0, -1), currentTurn: turns.at(-1) }, controllers: { query: new app.window.AbortController() }, ...more });
  return { ...app, sent, moved, context, carry: (run, to = "", back = "") => app.window.App.chatHandoff.carry(run, { to, back, title: "Eggs" }) };
}

describe("a conversation changes sides (chat-handoff.js)", () => {
  it.each(["", "mac"])("omits a withheld repair and its files when moving to %s", async to => {
    const { carry, context, sent } = boot();
    const hidden = { status: "failed", question: "repair never sent", attachments: [{ id: hex(111), name: "private.txt" }] };
    const run = context([turn(1), turn(2, { ...hidden, error_code: "checkout_changed" }),
      turn(3, { ...hidden, agent_failure: { code: "checkout_changed" } }), turn(4, { ...hidden, withheld: true }),
      turn(5, { status: "failed", consensus: "" })]);
    await carry(run, to);
    expect(sent[0].body.turns.map(t => t.id)).toEqual([hex(1), hex(5)]);
    expect(JSON.stringify(sent)).not.toMatch(/repair never sent|private.txt/);
    expect(run.basis.historyTurns).toHaveLength(4);
  });

  it("takes along what was said and who said it, and nothing that acted or was noted about it", async () => {
    const { carry, sent, moved, context } = boot();
    expect(await carry(context([turn(1), turn(2, { status: "failed", consensus: "" })]))).toBe("new");
    const { body } = sent[0];
    expect(body).toMatchObject({ title: "Eggs", temporary: false, from: { chat: OLD, entry: "b_old" } });
    expect(body.from).not.toHaveProperty("more");
    expect(body.turns).toEqual([
      { id: hex(1), question: "Q1", answer: "A1", status: "completed", label: "GPT", model_id: "gpt", attachments: [], sources: [] },
      { id: hex(2), question: "Q2", answer: "", status: "failed", label: "GPT", model_id: "gpt", attachments: [], sources: [] }]);
    expect(moved).toEqual([expect.objectContaining({ chatId: "new", bookmarkId: "b_new" })]);
  });

  it("takes along what an answer of the computer says about it, and nothing of the kind with one of consens", async () => {
    const { carry, sent, context, window } = boot(), { App } = window, told = { reaches: true, folder: "shop" };
    App.later = { load: vi.fn(async () => { App.planShare = { names: vi.fn(() => told) }; return true; }) };
    await carry(context([turn(1), turn(2, { plan_chat: BACK, made_images: 2 }), turn(3, { answer_origin: "plan" })]));
    expect(App.later.load).toHaveBeenCalledWith("share", { quiet: true });
    expect(sent[0].body.turns.map(one => one.place_names)).toEqual([undefined, told, told]);
    expect(sent[0].body.turns.map(one => one.made_images)).toEqual([undefined, 2, undefined]);
    App.later.load = async () => { App.planShare = undefined; return false; };
    await carry(context([turn(4, { plan_chat: BACK })]));
    expect(sent[1].body.turns[0]).not.toHaveProperty("place_names");
  });

  it("takes no schedule, proposal or limit alarm to the other computer", async () => {
    const { carry, context, sent } = boot();
    const planned = turn(1, { agent_watch: { device: "mac", text: "At noon" }, agent_settings: { label: "Claude", planned: { task: hex(1) } } });
    const waiting = turn(2, { status: "failed", agent_failure: { code: "limit_reached", later: "2026-03-02T12:00:00Z" } });
    await carry(context([planned, waiting], { basis: { chatId: BACK, historyTurns: [planned], currentTurn: waiting } }), "laptop");
    expect(sent[0].to).toBe("laptop");
    expect(sent[0].body.from.chat).toBe(BACK);
    expect(sent[0].body.turns.map(turn => turn.id)).toEqual([hex(1), hex(2)]);
    expect(JSON.stringify(sent[0].body.turns)).not.toMatch(/agent_watch|planned|agent_failure|later/);
  });

  it("knows of its earlier messages which chat they are from", async () => {
    const { carry, context } = boot(), run = context([turn(1, { left_chat: "c0" }), turn(2)]);
    await carry(run);
    expect(run.historyTurns.map(one => one.left_chat)).toEqual(["c0", OLD]);
  });

  it("takes along what the user added while it was being answered, and no other step", async () => {
    const { carry, sent, context } = boot();
    await carry(context([turn(1, { agent_activity: [{ kind: "tool", name: "command", text: "ls" }, { kind: "progress", text: "In euros", from_user: true }, { kind: "progress", text: "Looking" }] })]));
    expect(sent[0].body.turns[0].question).toBe("Q1\n\nIn euros");
  });

  it("stands in the same project, and where it goes back to, the chat stays in its own", async () => {
    const { carry, sent, context, window } = boot(), config = { projectId: "p_abcdefghijkl" }, { join } = window.App.chatProjects;
    await carry(context([turn(1)], { config }));
    expect(sent[0].body.project_id).toBe("p_abcdefghijkl");
    expect(join).not.toHaveBeenCalled();
    await carry(context([turn(1)], { config }), "mac");
    expect(sent[1].body).not.toHaveProperty("project_id");
    expect(join).toHaveBeenCalledWith(BACK, "p_abcdefghijkl");
    await carry(context([turn(1, { carried: { chat: BACK, entry: BACK } }), turn(2)], { config }), "mac", BACK);
    expect(sent[2].body.chat).toBe(hex(900));
    expect(join).toHaveBeenCalledTimes(1);
  });

  it("begins an ordinary first message where nothing was said before it", async () => {
    const { carry, sent, moved, context } = boot();
    expect(await carry(context([]))).toBe("");
    expect(sent).toEqual([]);
    expect(moved).toEqual([expect.objectContaining({ chatId: "", bookmarkId: expect.stringMatching(/^b_agent_[0-9a-f]{32}$/) })]);
  });

  it("takes the newest of a long one, fetches the pages before, and says that the beginning is missing", async () => {
    const long = "ä".repeat(150000);
    const { carry, sent, context, window } = boot({ older: [turn(1, { consensus: long }), turn(2, { consensus: long })] });
    await carry(context([turn(3, { consensus: long, earlier: { chat: OLD, cursor: "x" } }), turn(4, { consensus: long }), turn(5)]));
    expect(window.App.chatPages.older).toHaveBeenCalledTimes(1);
    expect(sent[0].body.turns.map(one => one.question)).toEqual(["Q3", "Q4", "Q5"].slice(3 - sent[0].body.turns.length));
    expect(sent[0].body.from.more).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(sent[0].body)).length).toBeLessThan(1000000);
  });

  it("adds only what is new to the chat it came from, and makes another where that one went on", async () => {
    const turns = [turn(1, { carried: { chat: BACK, entry: BACK } }), turn(2)];
    const back = boot();
    expect(await back.carry(back.context(turns), "mac", BACK)).toBe(BACK);
    expect(back.sent[0].body).toMatchObject({ chat: hex(900), after: hex(1), turns: [{ id: hex(2) }] });
    const gone = boot({ answers: [[409, { error: "Moved on" }]] });
    await gone.carry(gone.context(turns), "mac", BACK);
    expect(gone.sent.map(({ body }) => [body.chat, body.turns.length])).toEqual([[hex(900), 1], [undefined, 2]]);
    // The plan was used up before it answered: nothing is new, and it goes on there all the same.
    const failed = boot(), run = failed.context([turns[0]]);
    expect(await failed.carry(run, "mac", BACK)).toBe(BACK);
    expect(failed.sent[0].body).toMatchObject({ chat: hex(900), after: hex(1), turns: [{ id: hex(1) }] });
    expect(run.historyTurns[0].carried).toBeNull();
  });

  it("asks with the same request again after a lost answer, and leaves everything where it was", async () => {
    const { carry, sent, moved, context } = boot({ answers: [[503, { error: "Not now" }]] });
    await expect(carry(context([turn(1)]))).rejects.toThrow("Not now");
    expect(moved).toEqual([]);
    await carry(context([turn(1)]));
    expect(sent[1].body.request).toBe(sent[0].body.request);
    await carry(context([turn(1)]));
    expect(sent[2].body.request).not.toBe(sent[0].body.request);
  });

  it("brings files under their own ids, but never the results of work in a project", async () => {
    const made = [1, 2].map(number => ({ id: hex(100 + number), name: `${number}.csv`, kind: "vm_file", status: "ready", size: 5, turn_id: hex(number) }));
    const { carry, sent, context } = boot({ files: made });
    await carry(context([turn(1, { attachments: [{ id: hex(50), name: "plan.txt", mime: "text/plain", size: 3 }] }),
      turn(2, { agent_settings: { model_id: "gpt", project: { access: "folder" } } })]));
    const brought = sent.filter(({ url }) => url).map(({ url, body }) => [url, body.name, body.carried]);
    expect(brought).toEqual([["/agent/chats/new/files", "plan.txt", { id: hex(50), turn_id: hex(1), answer: false }],
      ["/agent/chats/new/files", "1.csv", { id: hex(101), turn_id: hex(1), answer: true }]]);
  });

  it("keeps a temporary conversation temporary, and one that was left goes nowhere", async () => {
    const { carry, sent, moved, context, window } = boot();
    const run = () => context([turn(1)], { config: { temporary: true }, metadata: { temporaryToken: "t" } });
    await carry(run());
    expect(sent[0].body).toMatchObject({ temporary: true });
    expect(sent[0].body).not.toHaveProperty("bookmark_id");
    expect(window.App.temporaryChat.adopt).toHaveBeenCalledWith("t", "new");
    window.App.temporaryChat.adopt = () => false;
    expect(await carry(run())).toBeNull();
    expect(moved).toHaveLength(1);
  });
});
