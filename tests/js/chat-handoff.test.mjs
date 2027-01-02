import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/** A conversation goes on with a model of the other side (chat-handoff.js): what leaves, what stays, and what a failure leaves behind. */
const hex = number => String(number).padStart(32, "0");
const turn = (number, more = {}) => ({ turn_id: hex(number), question: `Q${number}`, consensus: `A${number}`, status: "completed",
  agent_settings: { model_id: "gpt", label: "GPT" }, agent_review: { claims: ["No"] }, agent_activity: [{ name: "command" }], changes: { files: [] }, ...more });
const OLD = "c1", NEW = hex(901), BACK = `pc_mac_${hex(900)}`;

function boot({ answers = [], files = [], older = [], upload, download, target } = {}) {
  const sent = [], replies = [...answers];
  let run = null;
  const say = (status, data, size = 1) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data), blob: async () => new app.window.Blob(["x".repeat(size)]) });
  const moved = [], stored = [];
  const app = loadScripts(["static/js/reactions.js", "static/js/attachments.js", "static/js/composer-quote.js", "static/js/chat-handoff.js"], {
    body: '<button id="attachTrigger"></button><div id="attachMenu"><button id="attachUploadOption"></button></div><input id="attachFileInput" type="file"><div id="attachmentBar" data-max-files="5"></div>',
    before(window) {
      window.crypto.randomUUID ??= () => crypto.randomUUID();
      window.TextEncoder ??= TextEncoder;
      window.CSS ??= { escape: text => text };
      window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      const answer = async (to, body) => {
        sent.push({ to, body: JSON.parse(JSON.stringify(body)) });
        const [status, data] = replies.shift() || [201, { chat_id: to ? `pc_${to}_${hex(900)}` : NEW, bookmark_meta: { id: "b_new", title: "T" } }];
        return { response: say(status, data), data };
      };
      window.fetch = vi.fn(async (url, { method, body } = {}) => {
        if (url === "/agent/chats/carried") { const { response } = await answer("", JSON.parse(body)); return response; }
        if (method === "POST") {
          const parsed = JSON.parse(body), { name, carried } = parsed;
          sent.push({ url, body: parsed });
          const file = { id: carried?.id || hex(777), name, size: Buffer.from(parsed.data.split(",")[1], "base64").length, status: "ready",
            ...(carried?.answer ? { turn_id: carried.turn_id } : {}) };
          const response = (await upload?.(file, say)) || say(201, { file });
          if (response.ok) stored.push((await response.json()).file);
          return response;
        }
        if (url === `/agent/chats/${NEW}/files`) return target?.(stored, say) || say(200, { files: stored });
        if (url.endsWith("/files")) return say(200, { files });
        return download?.(say) || say(200, {}, files.find(file => url.endsWith(file.id))?.size);
      });
      window.App = {
        confirm: vi.fn(async () => true),
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]),
        connect: { deviceName: () => "Mac", chat: id => (id?.startsWith("pc_") ? { device: id.split("_")[1], chat: id.slice(-32) } : null), carry: (to, body) => answer(to, body) },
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
    expect(await carry(context([turn(1), turn(2, { status: "failed", consensus: "" })]))).toBe(NEW);
    const { body } = sent[0];
    expect(body).toMatchObject({ title: "Eggs", temporary: false, from: { chat: OLD, entry: "b_old" } });
    expect(body.from).not.toHaveProperty("more");
    expect(body.turns).toEqual([
      { id: hex(1), question: "Q1", answer: "A1", status: "completed", label: "GPT", model_id: "gpt", attachments: [], sources: [] },
      { id: hex(2), question: "Q2", answer: "", status: "failed", label: "GPT", model_id: "gpt", attachments: [], sources: [] }]);
    expect(moved).toEqual([expect.objectContaining({ chatId: NEW, bookmarkId: "b_new" })]);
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

  it("carries the project role and copy restrictions to the next computer", async () => {
    const { carry, context, sent, window: { App } } = boot();
    const turns = [turn(1), turn(2)];
    const transfer = () => carry(context(turns, { basis: { chatId: BACK, historyTurns: [turns[0]], currentTurn: turns[1] } }), "laptop");
    App.chatProjects = { handsOut: id => id === BACK };
    await transfer();
    expect(sent[0].body.coordinates).toBe(true);
    App.chatProjects = {};
    App.connect.project = id => ({ copy: id === BACK });
    await transfer();
    expect(sent[1].body.isolated).toBe(true);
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

  it("leaves a reaction behind, whose words are for the model", async () => {
    const { window, carry, context, sent } = boot();
    const text = window.App.reactions.compose("👍", "Looking at trains");
    expect(text).toContain("[Reaction");
    await carry(context([turn(1, { agent_activity: [{ kind: "progress", from_user: true, text }] })]));
    expect(sent[0].body.turns[0].question).toBe("Q1");
  });

  it("takes along what the user added while it was being answered, and no other step", async () => {
    const { carry, sent, context } = boot();
    await carry(context([turn(1, { agent_activity: [{ kind: "tool", name: "command", text: "ls" }, { kind: "progress", text: "In euros", from_user: true }, { kind: "progress", text: "Looking" }] })]));
    expect(sent[0].body.turns[0].question).toBe("Q1\n\nIn euros");
  });

  it("numbers pictures across the question and two additions, skipping documents", async () => {
    const files = ["image/jpeg", "text/plain", "image/png", "image/webp"].map((mime, i) =>
      ({ id: hex(i + 10), name: "same", status: "ready", size: 5, mime }));
    const { carry, context, sent, window } = boot({ files });
    const { quote } = window.App;
    const caption = text => {
      quote.set([{ text, comment: "", link: text }]);
      return quote.compose("", [{ mime: "image/png", data: "QQ==", passage: text }]);
    };
    await carry(context([turn(1, { question: caption("First"), attachments: files.slice(0, 2),
      agent_activity: ["Second", "Third"].map((text, i) => ({ from_user: true, text: caption(text), note_files: [files[i + 2]] })) })]));
    const [carried] = sent[0].body.turns;
    expect(quote.split(carried.question).items.map(item => item.images)).toEqual([[1], [2], [3]]);
    expect(carried.attachments.map(item => item.id)).toEqual(files.map(item => item.id));
  });

  it.each(["", "mac"])("carries the newest pictures first and renumbers only those included for %s", async to => {
    const files = Array.from({ length: 7 }, (_, i) =>
      ({ id: hex(40 + i), name: "shot-" + i + ".png", mime: "image/png", status: i === 4 ? "lost" : "ready", size: 5 }));
    const { carry, context, sent, window } = boot({ files });
    const { quote } = window.App;
    const caption = file => {
      quote.set([{ text: file.name, comment: "why", link: file.id }]);
      return quote.compose("", [{ ...file, data: "QQ==", passage: file.id }]);
    };
    await carry(context([turn(1, { question: caption(files[0]), attachments: [files[0]],
      agent_activity: files.slice(1).map(file => ({ from_user: true, text: caption(file), note_files: [file] })) })]), to);
    const [carried] = sent[0].body.turns;
    const expected = files.filter((_, i) => i !== 4 && (to || i !== 0));
    expect(carried.attachments.map(file => file.id)).toEqual(expected.map(file => file.id));
    const items = quote.split(carried.question).items;
    expect(items).toHaveLength(7);
    for (const [i, file] of files.entries()) {
      const n = expected.indexOf(file);
      expect(items[i].images || []).toEqual(n < 0 ? [] : [n + 1]);
    }
    const left = window.App.confirm.mock.calls[0][0].body.split("Stays behind")[1];
    expect(left).toContain(files[4].name);
    if (!to) expect(left).toContain(files[0].name);
  });

  it("keeps additions outside a quotation, including a quotation without a question", async () => {
    const { carry, sent, context, window } = boot();
    const { frame, split } = window.App.quote;
    await carry(context(["Plan it", ""].map((words, i) => turn(i + 1, {
      question: frame(words, "Train"), agent_activity: [{ from_user: true, text: "Friday only" }],
    }))));
    expect(sent[0].body.turns.map(one => split(one.question))).toEqual([
      { typed: "Plan it\n\nFriday only", quote: "Train" },
      { typed: "Friday only", quote: "Train" },
    ]);
  });

  it("keeps the finished answer while a review is pending and leaves a partial answer failed", async () => {
    const { carry, sent, context } = boot();
    await carry(context([turn(1, { status: "pending", agent_answer_fixed: true }), turn(2, { status: "failed" })]));
    expect(sent[0].body.turns.map(one => one.status)).toEqual(["completed", "failed"]);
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

  it("reserves the original request beside the latest messages even when reports exhaust the byte budget", async () => {
    const long = "ä".repeat(150000);
    const { carry, sent, context, window } = boot({ older: [turn(1, { consensus: long }), turn(2, { consensus: long })] });
    await carry(context([turn(3, { consensus: long, earlier: { chat: OLD, cursor: "x" } }), turn(4, { consensus: long }), turn(5)]));
    expect(window.App.chatPages.older).toHaveBeenCalledTimes(1);
    expect(sent[0].body.turns.map(one => one.question)).toEqual(["Q1", "Q3", "Q4", "Q5"]);
    expect(sent[0].body.from.more).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(sent[0].body)).length).toBeLessThan(1000000);
  });

  it("leaves files of the quoted request behind, and waits for confirmation even if only two turns fit", async () => {
    const file = { id: hex(51), name: "origin.txt", mime: "text/plain", status: "ready", size: 12 };
    const { carry, sent, context, window } = boot({ files: [file, { ...file, id: hex(52), name: "result.txt", kind: "vm_file", turn_id: hex(1) }] });
    const first = turn(1, { question: "Keep it local." + "a".repeat(9000) + "No edits.", consensus: "界".repeat(190000), attachments: [file] });
    const last = turn(2, { consensus: "界".repeat(190000) + "last words" });
    window.App.confirm.mockResolvedValueOnce(false);
    expect(await carry(context([first, last]))).toBeNull();
    expect(sent).toEqual([]);
    const preview = window.App.confirm.mock.calls[0][0].body;
    expect(preview).toContain("No edits.");
    expect(preview).toContain("result.txt · outside the excerpt");
    expect(preview).toContain("origin.txt · outside the excerpt");
    await carry(context([first, last]));
    expect(sent).toHaveLength(1);
    expect(sent[0].body.from.more).toBe(true);
    expect(sent[0].body.turns[0].attachments).toEqual([]);
    expect(sent[0].body.turns.at(-1).answer).toMatch(/last words$/);
  });

  it("asks about the first request beyond 100 turns and keeps the end of the last report", async () => {
    const first = turn(1, { question: "Keep it local. Only quote `make`.", agent_activity: [{ from_user: true, text: "No changes." }] });
    const turns = Array.from({ length: 119 }, (_, n) => turn(n + 2));
    turns[0].earlier = { chat: OLD, cursor: "before" };
    turns.at(-1).consensus = "a".repeat(220000) + "final result";
    const { carry, context, sent, window } = boot({ older: [first] });
    await carry(context(turns));
    expect(window.App.confirm.mock.calls[0][0].body).toContain(first.question);
    const { body } = sent[0];
    expect(body.turns).toHaveLength(100);
    expect(body.turns[0]).toMatchObject({ question: first.question + "\n\nNo changes.", answer: "[…]", attachments: [] });
    expect(body.turns.at(-1).question).toBe("Q120");
    expect(body.turns.at(-1).answer).toMatch(/^\[…\].*final result$/);
    expect(body.from.more).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/agent_activity|command|project|permission/);
  });

  it("keeps a previous gap on the next transfer without preventing a return", async () => {
    const first = turn(1, { question: "Do not edit.", carried: { chat: BACK, entry: BACK, more: true } });
    const onwards = boot();
    await onwards.carry(onwards.context([first, turn(2)]));
    expect(onwards.sent[0].body.from.more).toBe(true);
    expect(onwards.window.App.confirm.mock.calls[0][0].body).toContain(first.question);
    const home = boot();
    await home.carry(home.context([first]), "mac", BACK);
    expect(home.sent[0].body.chat).toBe(hex(900));
    expect(home.sent[0].body.from.more).toBeUndefined();
  });

  it.each([true, false])("returns across a page boundary when the preceding page is cached: %s", async cached => {
    const seam = turn(1, { carried: { chat: BACK, entry: BACK } });
    const fresh = Array.from({ length: 50 }, (_, n) => turn(n + 2));
    fresh[0].earlier = { chat: OLD, cursor: "before" };
    const home = boot({ older: [seam] });
    if (cached) home.window.App.chatPages.turns = () => [seam, ...fresh];
    await home.carry(home.context(fresh), "mac", BACK);
    expect(home.sent[0].body).toMatchObject({ chat: hex(900), after: hex(1) });
    expect(home.sent[0].body.turns.map(t => t.id)).toEqual(fresh.map(t => t.id || t.turn_id));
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

  const uploads = [1, 2, 3].map(n => ({ id: hex(30 + n), name: `file-${n}.txt`, mime: "text/plain", status: "ready", size: 5 }));
  it.each([[422, 0], [200, 0], [200, 4], [408, 0], [503, 0]])("distinguishes confirmed read failure from uncertainty (%s, %s)", async (status, size) => {
    const { carry, context, sent, window } = boot({ files: uploads, download: say => say(status, {}, size) });
    const run = () => carry(context([turn(1, { attachments: [uploads[0]] })]), "mac");
    await expect(run()).rejects.toThrow("file-1.txt");
    expect(window.App.confirm).not.toHaveBeenCalled();
    if (status === 408 || status === 503) {
      await expect(run()).rejects.toThrow("file-1.txt");
      expect(window.App.confirm).not.toHaveBeenCalled();
    } else {
      expect(await run()).toBe(BACK);
      expect(window.App.confirm.mock.calls[0][0].body).toContain("file-1.txt");
    }
    expect(sent.filter(item => item.url)).toEqual([]);
  });

  it("restores missing files when a deleted cloud chat is recreated with the same id", async () => {
    let refused = false;
    const { carry, context, sent } = boot({ files: uploads, target: (_, say) => say(200, { files: [] }), upload: (file, say) => {
      if (!refused && file.id === uploads[1].id) { refused = true; return say(400, {}); }
    } });
    const run = () => carry(context([turn(1, { attachments: uploads.slice(0, 2) })]));
    await expect(run()).rejects.toThrow("file-2.txt");
    expect(await run()).toBe(NEW);
    expect(sent.filter(item => item.url).map(item => item.body.name).sort()).toEqual(["file-1.txt", "file-1.txt", "file-2.txt", "file-2.txt"]);
  });

  it("does not rely on the old receipt if the destination list cannot be checked", async () => {
    let refused = false;
    const { carry, context, moved } = boot({ files: uploads, target: (_, say) => say(503, {}), upload: (file, say) => {
      if (!refused && file.id === uploads[1].id) { refused = true; return say(400, {}); }
    } });
    const run = () => carry(context([turn(1, { attachments: uploads.slice(0, 2) })]));
    await expect(run()).rejects.toThrow("file-2.txt");
    await expect(run()).rejects.toThrow();
    expect(moved).toEqual([]);
  });

  it("uses a replacement on the same computer only on the next send, with no inherited receipts", async () => {
    const next = `pc_mac_${hex(905)}`;
    const answers = [BACK, next, next].map(chat_id => [201, { chat_id }]);
    let refused = false;
    const { carry, context, sent } = boot({ answers, files: uploads, upload: (file, say) => {
      if (!refused && file.id === uploads[1].id) { refused = true; return say(400, {}); }
    } });
    const run = () => carry(context([turn(1, { attachments: uploads.slice(0, 2) })]), "mac");
    await expect(run()).rejects.toThrow("file-2.txt");
    await expect(run()).rejects.toThrow(/changed/);
    expect(sent.filter(item => item.url)).toHaveLength(2);
    expect(await run()).toBe(next);
    expect(new Set(sent.filter(item => !item.url).map(item => item.body.request)).size).toBe(1);
    expect(sent.filter(item => item.url?.includes(next))).toHaveLength(2);
  });

  it("discards a temporary replacement as well if the person leaves before sending again", async () => {
    const next = `pc_mac_${hex(905)}`;
    const answers = [BACK, next].map(chat_id => [201, { chat_id, temporary: true }]);
    const { carry, context, window } = boot({ answers, files: uploads, upload: (_, say) => say(400, {}) });
    const discard = vi.fn();
    Object.assign(window.App.temporaryChat, { discard, current: () => null });
    const run = () => carry(context([turn(1, { attachments: [uploads[0]] })], { config: { temporary: true }, metadata: { temporaryToken: "t" } }), "mac");
    await expect(run()).rejects.toThrow("file-1.txt");
    await expect(run()).rejects.toThrow(/changed/);
    window.dispatchEvent(new window.CustomEvent("consensio:temporary-chat"));
    expect(discard.mock.calls).toEqual([[BACK, "u1"], [next, "u1"]]);
  });

  it("can leave out a repeatedly broken source stream before any upload", async () => {
    const { carry, context, window, sent } = boot({ files: uploads, download: say => ({
      ...say(200, {}), blob: async () => { throw new TypeError("stream closed"); },
    }) });
    const run = () => carry(context([turn(1, { attachments: [uploads[0]] })]));
    await expect(run()).rejects.toThrow("file-1.txt");
    expect(await run()).toBe(NEW);
    expect(window.App.confirm).toHaveBeenCalledTimes(1);
    expect(sent.filter(item => item.url)).toHaveLength(0);
  });

  it.each([401, 429, 422])("does not offer to omit files during a temporary refusal (%s)", async status => {
    const { carry, context, window } = boot({ files: uploads, upload: (_, say) => say(status, {}),
      target: (_, say) => say(200, { files: [{ ...uploads[0], status: "processing" }] }) });
    for (let n = 0; n < 2; n++) await expect(carry(context([turn(1, { attachments: [uploads[0]] })]))).rejects.toThrow("file-1.txt");
    expect(window.App.confirm).not.toHaveBeenCalled();
  });

  it("only sends without a repeatedly rejected result after explicit consent", async () => {
    const clip = { ...uploads[0], name: "clip.mp4", mime: "application/octet-stream", kind: "vm_file", turn_id: hex(1) };
    const { carry, context, sent, window, moved } = boot({ files: [clip], upload: (_, say) => say(400, {}) });
    const run = () => context([turn(1)]);
    await expect(carry(run())).rejects.toThrow("clip.mp4");
    expect(window.App.confirm).not.toHaveBeenCalled();
    window.App.confirm.mockResolvedValueOnce(false);
    await expect(carry(run())).rejects.toThrow("clip.mp4");
    expect(window.App.confirm).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining("clip.mp4") }));
    expect(moved).toEqual([]);
    expect(await carry(run())).toBe(NEW);
    expect(window.App.confirm).toHaveBeenCalledTimes(2);
    expect(new Set(sent.filter(item => !item.url).map(item => item.body.request)).size).toBe(1);
  });

  it("does not offer to skip an uncertain receipt", async () => {
    const { carry, context, window } = boot({ files: uploads, upload: (_, say) => say(503, {}) });
    for (let i = 0; i < 2; i++) await expect(carry(context([turn(1, { attachments: [uploads[0]] })]))).rejects.toThrow("file-1.txt");
    expect(window.App.confirm).not.toHaveBeenCalled();
  });

  it("uses the current confirmed list when a missing source expires", async () => {
    const files = [uploads[0]];
    const { carry, context, sent, window } = boot({ files, upload: (_, say) => say(422, {}) });
    const run = () => context([turn(1, { attachments: [uploads[0]] })]);
    await expect(carry(run())).rejects.toThrow("file-1.txt");
    files.pop();
    expect(await carry(run())).toBe(NEW);
    expect(window.App.confirm.mock.calls[0][0].body).toContain("file-1.txt · unavailable");
    expect(sent[2].body.request).toBe(sent[0].body.request);
    expect(sent.filter(item => item.url)).toHaveLength(1);
  });

  it.each(["", "mac"])("abandons only an import that has moved on (%s)", async to => {
    const dest = to ? BACK : NEW;
    const answers = to ? [] : [[201, { chat_id: dest }], [409, { error: "conflict" }]];
    let attempts = 0;
    const { carry, context, sent, moved } = boot({ answers, files: uploads, upload: (_, say) => {
      if (++attempts === 1) return say(503, {});
      if (attempts === 2 && to) return say(409, { code: "chat_moved_on" });
    } });
    const run = () => carry(context([turn(1, { attachments: [uploads[0]] })]), to);
    await expect(run()).rejects.toThrow("file-1.txt");
    await expect(run()).rejects.toThrow(/changed/);
    expect(moved).toEqual([]);
    expect(await run()).toBe(dest);
    const requests = sent.filter(item => !item.url).map(item => item.body.request);
    expect(requests[1]).toBe(requests[0]);
    expect(requests[2]).not.toBe(requests[0]);
  });

  it.each(["leave", "abort"])("discards the unfinished temporary destination on %s", async how => {
    const { carry, context, window } = boot({ answers: [[201, { chat_id: NEW, temporary: true }]], files: uploads, upload: (_, say) => say(422, {}) });
    const discard = vi.fn();
    Object.assign(window.App.temporaryChat, { discard, current: () => null });
    const run = context([turn(1, { attachments: [uploads[0]] })], { config: { temporary: true }, metadata: { temporaryToken: "t" } });
    await expect(carry(run)).rejects.toThrow("file-1.txt");
    expect(discard).not.toHaveBeenCalled();
    if (how === "abort") run.controllers.query.abort();
    window.dispatchEvent(new window.CustomEvent("consensio:temporary-chat"));
    expect(discard).toHaveBeenCalledExactlyOnceWith(NEW, "u1");
  });

  it("reuses one import and its late receipt, retrying only the refused file", async () => {
    let refused = false;
    const { carry, context, sent, window, moved } = boot({ files: uploads, answers: [[503, { error: "lost reply" }]], upload: async (file, say) => {
      if (file.id === uploads[1].id) await new Promise(resolve => window.setTimeout(resolve, 50000));
      if (file.id === uploads[2].id && !refused) { refused = true; return say(409, {}); }
    } });
    const run = () => context([turn(1, { attachments: uploads.slice(2) }), turn(2, { attachments: uploads.slice(0, 2) })]);
    const copies = () => sent.filter(item => item.url).map(item => item.body.name).sort();
    await expect(carry(run())).rejects.toThrow("lost reply");
    const ticks = new Map(), normal = window.setTimeout.bind(window);
    vi.spyOn(window, "setTimeout").mockImplementation((callback, ms) => {
      if (![45000, 50000].includes(ms)) return normal(callback, ms);
      ticks.set(ms, callback);
      return ms;
    });
    const pending = carry(run());
    await vi.waitFor(() => expect(copies()).toHaveLength(3));
    expect(await carry(run())).toBeNull();
    ticks.get(45000)();
    await expect(pending).rejects.toThrow(/file-2.txt.*file-3.txt/s);
    expect(moved).toEqual([]);
    const repeated = carry(run());
    await vi.waitFor(() => expect(copies()).toHaveLength(4));
    expect(moved).toEqual([]);
    ticks.get(50000)();
    expect(await repeated).toBe(NEW);
    expect(copies()).toEqual(["file-1.txt", "file-2.txt", "file-3.txt", "file-3.txt"]);
    expect(new Set(sent.filter(item => !item.url).map(item => item.body.request)).size).toBe(1);
    expect(moved).toHaveLength(1);
  });

  it.each(["", "mac"])("accepts a resized image only from the destination that converts it (%s)", async to => {
    const picture = { ...uploads[0], mime: "image/png", name: "photo.png" };
    const { carry, context } = boot({ files: [picture], upload: (file, say) =>
      say(201, { file: { ...file, mime: "image/jpeg", name: "photo.jpg", size: 3 } }) });
    const sending = carry(context([turn(1, { attachments: [picture] })]), to);
    if (to) await expect(sending).rejects.toThrow("photo.png");
    else expect(await sending).toBe(NEW);
  });

  it("rejects mismatched receipts and never moves outstanding copies to another target", async () => {
    const { context, carry, sent, moved } = boot({ files: uploads, answers: [[201, { chat_id: NEW }], [201, { chat_id: hex(902) }]],
      upload: (file, say) => say(201, { file: { ...file, id: hex(999) } }) });
    const run = () => context([turn(1, { attachments: uploads.slice(0, 1) })]);
    await expect(carry(run())).rejects.toThrow("file-1.txt");
    await expect(carry(run())).rejects.toThrow();
    expect(sent.filter(item => item.url)).toHaveLength(1);
    expect(moved).toEqual([]);
  });

  it("rejects an unexpected return chat before any file is copied", async () => {
    const { carry, context, sent, moved } = boot({ files: uploads, answers: [[201, { chat_id: `pc_mac_${hex(903)}` }]] });
    const run = context([turn(1, { carried: { chat: BACK, entry: BACK } }), turn(2, { attachments: uploads })]);
    await expect(carry(run, "mac", BACK)).rejects.toThrow();
    expect(sent).toHaveLength(1);
    expect(moved).toEqual([]);
  });

  it("keeps the assigned ids of confirmed files on a repeated message", async () => {
    let refused = false;
    const { carry, context, sent } = boot({ files: uploads, upload: (file, say) => {
      if (file.name === uploads[1].name && !refused) { refused = true; return say(409, {}); }
      return say(201, { file: { ...file, id: file.name === uploads[0].name ? hex(701) : hex(702) } });
    } });
    const run = () => context([turn(1)], { metadata: { fileIds: uploads.slice(0, 2).map(file => file.id) }, attachmentMeta: uploads });
    const first = run();
    await expect(carry(first)).rejects.toThrow("file-2.txt");
    expect(first.metadata.fileIds).toEqual(uploads.slice(0, 2).map(file => file.id));
    const retry = run();
    expect(await carry(retry)).toBe(NEW);
    expect(retry.metadata.fileIds).toEqual([hex(701), hex(702)]);
    expect(sent.filter(item => item.url).map(item => item.body.name)).toEqual(["file-1.txt", "file-2.txt", "file-2.txt"]);
  });

  it.each(["cancel", "account"])("discards late confirmations after %s, even for the same source and destination", async change => {
    const delayed = Promise.withResolvers();
    const { context, carry, sent, moved, window } = boot({ files: uploads, upload: () => delayed.promise });
    const run = () => context([turn(1, { attachments: uploads.slice(0, 1) })]);
    const old = run(), pending = carry(old);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    if (change === "cancel") old.controllers.query.abort();
    else window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: null } }));
    delayed.resolve();
    expect(await pending).toBeNull();
    expect(moved).toEqual([]);
    expect(await carry(run())).toBe(NEW);
    expect(sent[2].body.request).not.toBe(sent[0].body.request);
    expect(sent.filter(item => item.url)).toHaveLength(2);
  });

  it("brings files under their own ids, but never the results of work in a project", async () => {
    const made = [1, 2].map(number => ({ id: hex(100 + number), name: `${number}.csv`, kind: "vm_file", status: "ready", size: 5, turn_id: hex(number) }));
    const { carry, sent, context } = boot({ files: [...made, { id: hex(50), status: "ready", size: 3 }] });
    await carry(context([turn(1, { attachments: [{ id: hex(50), name: "plan.txt", mime: "text/plain", size: 3 }] }),
      turn(2, { agent_settings: { model_id: "gpt", project: { access: "folder" } } })]));
    const brought = sent.filter(({ url }) => url).map(({ url, body }) => [url, body.name, body.carried]);
    expect(brought).toEqual([[`/agent/chats/${NEW}/files`, "plan.txt", { id: hex(50), turn_id: hex(1), answer: false }],
      [`/agent/chats/${NEW}/files`, "1.csv", { id: hex(101), turn_id: hex(1), answer: true }]]);
  });

  it.each([["", 5], ["mac", 10]])("previews the same selection it copies to %s, before any file or conversation leaves", async (to, count) => {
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
    const files = ["application/octet-stream", "Text/Markdown; charset=utf-8", "image/jpg", "text/plain", "image/png", "image/webp", "text/plain", "text/csv"].map((mime, i) =>
      ({ id: hex(50 + i), name: ["notes.log", "one.md", "two.jpg", "three.txt", "four.png", "five.webp", "six.txt", "next.csv"][i], mime, status: "ready", size: 5 }));
    const { carry, context, sent, window } = boot({ files });
    await carry(context([turn(1, { attachments: files.slice(7) }), turn(2, { attachments: files.slice(0, 7) })]));
    const [copied, left] = window.App.confirm.mock.calls[0][0].body.split("Stays behind");
    expect(left).toContain("notes.log · unsupported file type");
    expect(left).toContain("six.txt · limit of 5 files per question");
    expect(left).toContain("next.csv · limit of 5 files");
    expect(copied).toContain("five.webp");
    expect(sent.filter(item => item.url).map(item => item.body.name).sort()).toEqual(["five.webp", "four.png", "one.md", "three.txt", "two.jpg"]);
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
    expect(window.App.temporaryChat.adopt).toHaveBeenCalledWith("t", NEW);
    window.App.temporaryChat.adopt = () => false;
    expect(await carry(run())).toBeNull();
    expect(moved).toHaveLength(1);
  });
});

it("answer evidence: a handoff keeps the choice and names the actual answer", async () => {
  const { carry, sent, context } = boot();
  const agent_settings = { model_id: "plan:claude:opus", label: "Claude Opus 5.7", answered_model: "claude-opus-5-7", rerouted: { to: "Claude Opus 5.7" } };
  await carry(context([turn(1, { agent_settings })]));
  expect(sent[0].body.turns[0]).toMatchObject({ label: "Claude Opus 5.7", model_id: "plan:claude:opus", answered_model: "claude-opus-5-7" });
});

it.each(["plan:claude:opus", ""])("an old handoff cannot turn a choice into a version %s", async model_id => {
  const { carry, sent, context } = boot();
  const agent_settings = { model_id, label: "Claude Opus 5.6", rerouted: { to: "Claude Opus 5.4" } };
  await carry(context([turn(1, { agent_settings })]));
  expect(sent[0].body.turns[0].label).toBe("Claude Opus");
});

it("a comparison carries only the proven headings, including in its answer", async () => {
  const { carry, sent, context } = boot();
  const first = "## Claude Opus 5.6\n\n", second = "\n\n## GPT\n\n";
  const consensus = first + "Yes" + second + "OK";
  const agent_settings = { model_id: "plan:claude:opus", several: [
    { model_id: "plan:claude:opus", label: "Claude Opus 5.6", at: [first.length, first.length + 3] },
    { model_id: "plan:chatgpt:gpt", label: "GPT", at: [consensus.length - 2, consensus.length] },
  ] };
  await carry(context([turn(1, { agent_settings, consensus })]));
  expect(sent[0].body.turns[0]).toMatchObject({ label: "Claude Opus, GPT", model_id: "", answer: "## Claude Opus\n\nYes\n\n## GPT\n\nOK" });
});
