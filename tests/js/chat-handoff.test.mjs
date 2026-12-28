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
  const app = loadScripts(["static/js/attachments.js", "static/js/chat-handoff.js"], {
    body: '<button id="attachTrigger"></button><div id="attachMenu"><button id="attachUploadOption"></button></div><input id="attachFileInput" type="file"><div id="attachmentBar"></div>',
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
        confirm: vi.fn(async () => true),
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]),
        connect: { deviceName: () => "Mac", chat: id => (id?.startsWith("pc_") ? { device: "mac", chat: id.slice(7) } : null), carry: (to, body) => answer(to, body) },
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
  const handoff = app.window.App.chatHandoff;
  return { ...app, sent, moved, context, carry: async (run, to = "", back = "") => {
    const route = { to, back, title: "Eggs", current: () => !run.controllers.query.signal.aborted };
    const historyTurns = [...run.basis.historyTurns, ...(run.basis.currentTurn ? [run.basis.currentTurn] : [])];
    const plan = await handoff.prepare({ ...run, historyTurns }, route);
    return plan && handoff.carry(run, route, plan);
  } };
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
    const { carry, sent, context } = boot({ files: [...made, { id: hex(50), status: "ready", size: 3 }] });
    await carry(context([turn(1, { attachments: [{ id: hex(50), name: "plan.txt", mime: "text/plain", size: 3 }] }),
      turn(2, { agent_settings: { model_id: "gpt", project: { access: "folder" } } })]));
    const brought = sent.filter(({ url }) => url).map(({ url, body }) => [url, body.name, body.carried]);
    expect(brought).toEqual([["/agent/chats/new/files", "plan.txt", { id: hex(50), turn_id: hex(1), answer: false }],
      ["/agent/chats/new/files", "1.csv", { id: hex(101), turn_id: hex(1), answer: true }]]);
  });

  it.each([["", 4], ["mac", 10]])("previews the same selection it copies to %s, before any file or conversation leaves", async (to, count) => {
    const file = (n, size = 5) => ({ id: hex(100 + n), name: `file-${n}.txt`, mime: "text/plain", size });
    const files = [...Array.from({ length: 11 }, (_, n) => ({ ...file(n + 1), status: "ready" })),
      { ...file(13, 6 * 1024 * 1024), status: "ready" }, { ...file(12), kind: "vm_file", status: "ready", turn_id: hex(2) }];
    const { carry, context, sent, window, moved } = boot({ files });
    const run = context([turn(1, { attachments: [file(11)] }),
      ...Array.from({ length: 5 }, (_, i) => turn(i + 2, { attachments: [file(9 - 2 * i), file(10 - 2 * i)],
        agent_settings: { project: { access: "folder" } }, changes: { files: [{ path: "src/edited.js" }] } })),
      turn(7, { attachments: [file(13, 6 * 1024 * 1024)] })]);
    window.App.connectGit = { snapshot: () => [{ folder: "", total: 1, ahead: 1, pushed: true, unpushed: 1, files: [{ path: "new.js" }], commits: [{ id: "deadbee", title: "Work" }] }] };
    const source = JSON.stringify(run);
    window.App.confirm.mockResolvedValueOnce(false);
    expect(await carry(run, to)).toBeNull();
    expect(sent).toEqual([]);
    expect(moved).toEqual([]);
    expect(JSON.stringify(run)).toBe(source);
    expect(window.fetch.mock.calls.map(([url, opts]) => [url, opts.method])).toEqual([["/agent/chats/c1/files", "GET"]]);
    const { body } = window.App.confirm.mock.calls[0][0];
    for (const word of ["src/edited.js", "new.js", "deadbee", "1 commit not pushed", "file-12.txt", "file-13.txt", "5 MiB", "permissions"]) expect(body).toContain(word);
    const [taken, left] = body.split("Stays behind");
    expect(left).toContain("file-13.txt");
    expect(left).toContain("file-12.txt");
    for (let n = 1; n <= 11; n++) expect(n <= count ? taken : left).toContain(file(n).name);
    await carry(run, to);
    expect(sent.filter(one => one.url).map(one => one.body.name).sort()).toEqual(Array.from({ length: count }, (_, n) => file(n + 1).name).sort());
    expect(JSON.stringify(sent)).not.toMatch(/edited\.js|new\.js|deadbee|file-12/);
  });

  it.each(["", "mac"])("reserves slots for supported results when going to %s", async to => {
    const files = ["budget.xlsx", "archive.zip", "slides.pptx", "clip.gif", "index.html", "rows.csv", "readme.md", "notes.docx"]
      .map((name, i) => ({ id: hex(50 + i), name, kind: "vm_file", status: "ready", size: 12, turn_id: hex(1) }));
    const { carry, context, sent, window } = boot({ files });
    await carry(context([turn(1)]), to);
    expect(sent.filter(item => item.url).map(item => item.body.name).sort()).toEqual(files.slice(to ? 0 : 4).map(file => file.name).sort());
    if (!to) {
      const [copied, left] = window.App.confirm.mock.calls[0][0].body.split("Stays behind");
      for (const file of files.slice(0, 4)) expect(left).toContain(file.name + " · unsupported file type");
      for (const file of files.slice(4)) expect(copied).toContain(file.name);
    }
  });

  it.each(["", "mac"])("carries an imported answer file onward to %s without reclassifying the attachments", async to => {
    const files = ["answer.txt", "question.txt", "unrelated.txt"].map((name, i) =>
      ({ id: hex(50 + i), name, mime: "text/plain", kind: "upload", status: "ready", size: 12, turn_id: hex(i === 2 ? 2 : 1) }));
    const { carry, context, sent, window } = boot({ files });
    window.App.connect.project = () => ({ access: "folder" });
    const run = context([turn(1, { attachments: [files[1]], changes: { project: false, files: [] } })]);
    await window.App.chatHandoff.prepare({ ...run, historyTurns: [run.basis.currentTurn] }, { to, only: true, current: () => true });
    const preview = window.App.confirm.mock.calls[0][0].body;
    expect(preview).toContain("answer.txt");
    expect(preview).not.toContain("unrelated.txt");
    expect(sent).toHaveLength(0);
    await carry(run, to);
    expect(sent.filter(item => item.url).map(item => [item.body.name, item.body.carried.answer]).sort())
      .toEqual([["answer.txt", true], ["question.txt", false]]);
  });

  it("respects the server’s attachment metadata filter and per-question limit before assigning slots", async () => {
    const files = ["application/octet-stream", "Text/Markdown; charset=utf-8", "image/jpg", "text/plain", "text/csv"].map((mime, i) =>
      ({ id: hex(50 + i), name: ["notes.log", "one.md", "two.jpg", "three.txt", "four.csv"][i], mime, status: "ready", size: 5 }));
    const { carry, context, sent, window } = boot({ files });
    await carry(context([turn(1, { attachments: files.slice(4) }), turn(2, { attachments: files.slice(0, 4) })]));
    const [copied, left] = window.App.confirm.mock.calls[0][0].body.split("Stays behind");
    expect(left).toContain("notes.log · unsupported file type");
    expect(left).toContain("three.txt · limit of 2 files per question");
    expect(copied).toContain("four.csv");
    expect(sent.filter(item => item.url).map(item => item.body.name).sort()).toEqual(["four.csv", "one.md", "two.jpg"]);
  });

  it("detects missing, expired and incomplete files, and never fetches a preview's bytes", async () => {
    const files = [1, 2, 3].map(n => ({ id: hex(n), name: `f${n}`, mime: "text/plain", status: "ready", size: 5 }));
    files[0].expires_at = "2020-01-01";
    files[1].status = "pending";
    const { carry, context, sent, window } = boot({ files: files.slice(0, 2) });
    await carry(context([turn(1, { attachments: files.slice(2) }), turn(2, { attachments: files.slice(0, 2) })]));
    expect(window.App.confirm.mock.calls[0][0].body).toContain("f1 · unavailable\nf2 · unavailable\nf3 · unavailable");
    expect(sent).toHaveLength(1);
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/agent/chats/c1/files", "/agent/chats/carried"]);
  });

  it("describes a return and the larger fallback before either request, using the same snapshot", async () => {
    const file = { id: hex(50), name: "before.txt", mime: "text/plain", size: 5, status: "ready" };
    const { carry, context, sent, window } = boot({ files: [file], answers: [[409, { error: "Moved on" }]] });
    const run = context([turn(1, { attachments: [file], carried: { chat: BACK, entry: BACK } }), turn(2, { changes: { project: true, files: [{ path: "secret" }] } })]);
    window.App.confirm.mockImplementation(async ({ body }) => {
      expect(sent).toEqual([]);
      const [part, full] = body.split("If the original chat has changed");
      expect(part).toContain("1 question and answer");
      expect(part).not.toContain("before.txt");
      expect(full).toContain("2 questions and answers");
      expect(full).toContain("before.txt");
      expect(full).toContain("Git status is unavailable");
      return true;
    });
    await carry(run, "mac", BACK);
    expect(sent.map(({ body }) => body.turns?.length || body.name)).toEqual([1, 2, "before.txt"]);
    expect(window.fetch.mock.calls.filter(([url, opts]) => opts.method === "GET" && url.endsWith("/files"))).toHaveLength(1);
  });

  it("shows truncation, and only the preview until a separate send", async () => {
    const { context, sent, window } = boot();
    const turns = Array.from({ length: 120 }, (_, n) => turn(n));
    turns.at(-1).consensus = "a".repeat(220000);
    const run = context(turns);
    const route = { to: "", back: "", only: true, current: () => true };
    expect(await window.App.chatHandoff.prepare(run, route)).toBeNull();
    const [{ body, confirmLabel, cancelLabel }] = window.App.confirm.mock.calls[0];
    expect(body).toContain("100 questions and answers");
    expect(body).toContain("Earlier messages");
    expect(body).toContain("shortened");
    expect(confirmLabel).toBe("Close");
    expect(cancelLabel).toBeNull();
    expect(sent).toEqual([]);
  });

  it("does not ask again for a complete chat, and drops a stale confirmation", async () => {
    const { carry, context, window, sent } = boot();
    await carry(context([turn(1)]));
    expect(window.App.confirm).not.toHaveBeenCalled();
    const run = context([turn(2, { agent_settings: { project: { access: "all" } } })]);
    window.App.confirm.mockImplementation(async () => { run.controllers.query.abort(); return true; });
    expect(await carry(run)).toBeNull();
    expect(sent).toHaveLength(1);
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
