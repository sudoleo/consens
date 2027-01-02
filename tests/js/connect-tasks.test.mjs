/**
 * What the user's computers are working on, as the page keeps it
 * (static/js/connect-tasks.js, docs/connect.md "Many tasks at once"): one
 * stream per computer, believed only field by field, taken up again when it
 * breaks and left alone by an account that is not its own.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const HEX = (number) => number.toString(16).padStart(32, "0");
const chat = (number, device = MAC) => `pc_${device}_${HEX(number)}`;

function boot({ devices = [{ id: MAC, online: true }], runs = [], shown = "" } = {}) {
  const streams = [];
  const state = { devices, runs, shown, status: "ready", listener: null, sync: vi.fn(), addRows: vi.fn(), keepAhead: vi.fn(), request: vi.fn(async () => ({})), ask: vi.fn(async () => ({})), forget: vi.fn(), turn: "old", load: vi.fn(), answer: 200 };
  const { window, document } = loadScripts(["static/js/run-clock.js", "static/js/connect-tasks.js"], {
    body: '<button id="toggleSidebarButton"></button><p id="answerStatus"></p><div id="bookmarksContainer"></div>',
    before(win) {
      win.bookmarksData = [];
      win.auth = { currentUser: { getIdToken: async () => "token" } };
      win.fetch = vi.fn(async (url, { signal }) => ({ ok: state.answer === 200, status: state.answer, body: state.answer === 200 ? {} : null, url, signal }));
      win.App = {
        connect: {
          PROVIDERS: { claude: { name: "Claude" }, chatgpt: { name: "ChatGPT" } },
          status: () => state.status, devices: () => state.devices, load: state.load, request: state.request, ask: state.ask, signs: (id) => id === chat(1),
          chatId: (device, id) => (/^[0-9a-f]{32}$/.test(id || "") ? `pc_${device}_${id}` : ""),
          chat: (id) => { const [, device, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device, chat: own } : null; },
          setAuthor() {}, gist: () => "", planOf: () => "claude", deviceName: () => "Mac", card: () => null, freeAgain: (at) => Date.parse(at) <= Date.now(),
          subscribe(listener) { state.listener = listener; },
        },
        chatList: { sync: state.sync }, bookmarkUi: { addListRows: state.addRows, keepAhead: state.keepAhead },
        runRegistry: { list: () => state.runs, visible: () => null, cancel: vi.fn(),
          getSelectedConversationIdentity: () => (state.shown ? { bookmarkId: state.shown, turnId: state.turn } : null) },
        connectChats: { forget: state.forget },
        // Stays open until the test ends it, like a line to a computer.
        readEventStream: (response, onEvent) => new Promise((resolve) => {
          streams.push({ url: response.url, signal: response.signal, say: (data) => onEvent("tasks", { tasks: [], gone: [], ...data }), end: resolve });
        }),
      };
    },
  });
  return { window, document, state, streams, tasks: window.App.connectTasks };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const said = (number, state, more = {}) => ({ id: HEX(number), title: `Task ${number}`, state, provider: "claude", ...more });

describe("App.connectTasks", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("lets a question to several models wait as long as all of them do", async () => {
    const asked = (...states) => [{ id: "several", kind: "tool", name: "ask_several", helpers: states.map((state) => ({ state })) }];
    const run = { runId: "r", status: "running", bookmark: { id: chat(9), title: "Compare" }, startedAt: Date.now(), config: { executionMode: "agent", planDevice: MAC }, metadata: { agentActivity: asked("queued", "queued") } };
    const { tasks, window } = boot({ runs: [run] });
    const now = (events) => { run.metadata.agentActivity = events; window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change")); return tasks.get(chat(9)).state; };
    expect(tasks.get(chat(9)).state).toBe("queued");
    expect(now(asked("running", "queued"))).toBe("running");
    expect(now(asked("queued", "done"))).toBe("running");
  });

  it("hears that the backups of a computer have grown, until they have not", async () => {
    const { tasks, streams, window } = boot();
    const load = vi.fn();
    window.App.later = { ready: () => false, load };
    await settle();
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [] });
    expect(tasks.saved(MAC)).toBeFalsy();
    streams[0].say({ strain: null, saved: { bytes: 12e9 } });
    expect([tasks.saved(MAC), tasks.strain(MAC)]).toEqual([{ bytes: 12e9 }, null]);
    expect(load.mock.calls).toEqual([["connect-strain", { quiet: true }]]);
    streams[0].say({ tasks: [said(1, "done")] });
    expect(tasks.saved(MAC)).toEqual({ bytes: 12e9 });
    streams[0].say({ strain: null, saved: null });
    expect(tasks.saved(MAC)).toBeNull();
  });

  it("hears that its computer is short of memory, and loads what shows it with the first word", async () => {
    const { tasks, streams, window } = boot();
    const load = vi.fn();
    window.App.later = { ready: () => false, load };
    await settle();
    // An older program never says a word of it.
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(1, "running")] });
    expect(tasks.strain(MAC)).toBeNull();
    expect(load).not.toHaveBeenCalled();
    const heard = vi.fn();
    tasks.subscribe(heard);
    streams[0].say({ strain: { level: "tight", since: "2026-12-25T10:00:00Z", freed: 2e9, ended: [{ kind: "project", chat: HEX(1), bytes: 3e9 }, { kind: "else", bytes: "x" }] } });
    expect(tasks.strain(MAC)).toEqual({ level: "tight", easy: null, since: "2026-12-25T10:00:00Z", freed: 2e9, ended: [{ kind: "project", chat: HEX(1), bytes: 3e9 }, { kind: "command", chat: "", bytes: 0 }] });
    expect(load.mock.calls).toEqual([["connect-strain", { quiet: true }]]);
    expect(heard).toHaveBeenLastCalledWith({});
    // Whatever else moves leaves it standing, and only its own word takes it away.
    streams[0].say({ tasks: [said(1, "done")] });
    streams[0].say({ steps: [] });
    expect(tasks.strain(MAC).level).toBe("tight");
    streams[0].say({ strain: null });
    expect(tasks.strain(MAC)).toBeNull();
    for (const strain of ["critical", { level: "good" }, { level: 2 }, []]) { streams[0].say({ strain }); expect(tasks.strain(MAC)).toBeNull(); }
    // The whole state without it says that it is over.
    streams[0].say({ strain: { level: "critical" } });
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [] });
    expect(tasks.strain(MAC)).toBeNull();
  });

  it("lets a question that waits for memory begin on a click, and only such a one", async () => {
    const { tasks, streams, state } = boot();
    await settle();
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(1, "queued", { request: "r:1", short: "memory" }), said(2, "queued", { request: "r2" }), said(3, "running", { request: "r3", short: "memory" })] });
    expect([1, 2, 3].map((number) => tasks.get(chat(number)).short)).toEqual(["memory", "", ""]);
    expect([1, 2].map((number) => tasks.line(tasks.get(chat(number))))).toEqual(["Starts as soon as there is memory free", "Starts as soon as there is room"]);
    streams[0].say({ tasks: [said(4, "queued", { request: "r4", short: "easy" })] });
    expect(tasks.line(tasks.get(chat(4)))).toBe("Waiting because you’re going easy on your computer");
    streams[0].say({ tasks: [said(5, "queued", { request: "r5", short: "folder" })] });
    expect(tasks.line(tasks.get(chat(5)))).toBe("Waiting for this folder to be free");
    tasks.begin(chat(5));
    tasks.begin(chat(3));
    expect(state.request).not.toHaveBeenCalled();
    tasks.begin(chat(1));
    expect(state.request.mock.calls).toEqual([["POST", `/connect/d/${MAC}/agent/chats/${HEX(1)}/requests/r%3A1/start`, {}]]);
  });

  it("keeps a queued worker's project even if the first page of chats has not loaded", async () => {
    const { window, streams, state } = boot();
    await settle();
    const row = { id: chat(4), task: { by: chat(3) }, title: "Test" };
    window.App.connect.readEntry = () => row;
    streams[0].say({ all: true, rows: [row], tasks: [said(4, "queued", { request: "r", short: "easy" })] });
    expect(state.addRows).toHaveBeenCalledWith([row]);
  });

  it("can reconstruct a folder project when its coordinator rests behind the first page", async () => {
    const { window, streams, state, tasks } = boot();
    await settle();
    const lead = { id: chat(3), coordinates: true }, worker = { id: chat(4), task: { by: lead.id } };
    window.App.connect.readEntry = row => row;
    streams[0].say({ all: true, rows: [worker, lead], tasks: [said(4, "failed", { later: "2027-01-03T08:00:00Z" })] });
    expect(state.addRows).toHaveBeenCalledWith([worker, lead]);
    expect(tasks.get(worker.id).state).toBe("later");
  });

  it("tells what another plan takes over at once from what waits for its own", async () => {
    const { streams, tasks } = boot();
    await settle();
    expect(tasks.heard([MAC])).toBe(false);
    const later = "2027-01-03T08:00:00Z";
    streams[0].say({ all: true, tasks: [said(1, "failed", { later, balance: "moves" }), said(2, "failed", { later, balance: "waits" }), said(3, "failed", { later }), said(4, "running", { balance: "moves" })] });
    expect([1, 2, 3, 4].map((number) => tasks.get(chat(number)).balance)).toEqual(["moves", "waits", "", ""]);
    expect([tasks.heard([MAC]), tasks.heard(["e".repeat(16)])]).toEqual([true, true]);
  });

  it("never starts a waiting request from a previous turn", async () => {
    const run = { runId: "r", requestIdentity: "new", status: "running", bookmark: { id: chat(1) }, config: { executionMode: "agent", planDevice: MAC },
      metadata: { agentActivity: [{ kind: "status", status: "queued" }] } };
    const { tasks, streams, state } = boot({ runs: [run] });
    await settle();
    streams[0].say({ tasks: [said(1, "queued", { request: "old", short: "easy" })] });
    expect(tasks.get(chat(1)).short).toBe("");
    tasks.begin(chat(1));
    expect(state.request).not.toHaveBeenCalled();
  });

  it("draws the list only when a task changes how it stands, not for its steps", async () => {
    const { tasks, streams, state } = boot();
    await settle();
    expect(streams.map((stream) => stream.url)).toEqual([`/connect/d/${MAC}/tasks`]);
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(1, "running"), said(2, "queued"), said(3, "failed"), said(4, "done")] });
    const synced = state.sync.mock.calls.length;
    const heard = vi.fn();
    tasks.subscribe(heard);
    streams[0].say({ steps: [{ id: HEX(1), step: { kind: "progress", text: "Reading" } }, { id: HEX(9), step: null }] });
    expect(tasks.get(chat(9))).toBeNull();
    expect(tasks.get(chat(1)).step.text).toBe("Reading");
    expect(state.sync.mock.calls.length).toBe(synced);
    expect(heard.mock.calls).toEqual([[{ steps: [chat(1)] }]]);
    streams[0].say({ tasks: [said(1, "done")] });
    expect(heard).toHaveBeenLastCalledWith({});
    expect(state.sync.mock.calls.length).toBe(synced + 1);
    streams[0].say({ gone: [HEX(1)] });
    expect(tasks.get(chat(1))).toBeNull();
  });

  it("shows the sentence the chat shows, and the step where the program sends none", async () => {
    const { window, tasks, streams } = boot();
    window.App.agentActivity = { sentenceOf: (text) => (text ? `${text.split("\n")[0]}!` : ""), stepWords: () => "Running the tests…" };
    await settle();
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(1, "running", { said: "The bug is in the sign-in\nMore" }), said(2, "running", { step: { kind: "tool", name: "vm_exec" } })] });
    expect([1, 2].map((number) => tasks.line(tasks.get(chat(number))))).toEqual(["The bug is in the sign-in!", "Running the tests"]);
    streams[0].say({ steps: [{ id: HEX(1), step: null, said: "It works now" }] });
    expect(tasks.line(tasks.get(chat(1)))).toBe("It works now!");
    // It is said once and stands through the steps after it.
    streams[0].say({ steps: [{ id: HEX(1), step: { kind: "tool", name: "vm_exec" } }] });
    expect(tasks.line(tasks.get(chat(1)))).toBe("It works now!");
  });

  it("fetches the answer of a task that ends while the page is there, not of those that ended before", async () => {
    const { streams, state } = boot();
    await settle();
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(1, "running"), said(2, "done"), said(3, "running")] });
    streams[0].say({ tasks: [said(1, "running"), said(2, "done"), said(3, "failed")] });
    expect(state.keepAhead).not.toHaveBeenCalled();
    streams[0].say({ tasks: [said(1, "done")] });
    streams[0].say({ tasks: [said(1, "done")] });
    expect(state.keepAhead.mock.calls).toEqual([[chat(1)]]);
  });

  it("says at the button of the closed list that another chat is done or waits, never the one in front", async () => {
    const { streams, state, window, document } = boot();
    const button = document.getElementById("toggleSidebarButton");
    const status = document.getElementById("answerStatus");
    await settle();
    // What was there before the page came is shown, not said.
    streams[0].say({ all: true, tasks: [said(1, "running"), said(2, "running"), said(3, "done")] });
    expect(button.dataset.news).toBe("done");
    expect(status.textContent).toBe("");
    streams[0].say({ tasks: [said(1, "done")], gone: [HEX(3)] });
    expect(button.dataset.news).toBe("done");
    expect(button.getAttribute("aria-description")).toBe("Done, not opened yet");
    expect(status.textContent).toBe("“Task 1” is done.");
    // Somebody waiting comes before something finished.
    streams[0].say({ tasks: [said(2, "running", { waiting: true })] });
    expect(button.dataset.news).toBe("you");
    expect(status.textContent).toBe("“Task 2” is waiting for you.");
    // Its card stands in the chat itself.
    state.shown = chat(2);
    window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
    expect(button.dataset.news).toBe("done");
    streams[0].say({ gone: [HEX(1)] });
    expect(button.dataset.news).toBeUndefined();
    expect(button.hasAttribute("aria-description")).toBe(false);
  });

  it("counts whole minutes, and nothing in the first one", async () => {
    const { tasks, window } = boot();
    window.App.format = { duration: ms => `${ms / 60000} min` };
    const ran = seconds => tasks.age({ since: Date.now() - seconds * 1000 });
    expect([ran(0), ran(59), ran(61), ran(200), tasks.age({ since: 0 })]).toEqual(["", "", "1 min", "3 min", ""]);
  });

  it("knows a message sent on another page once, from the first time it is heard, and none of its own", async () => {
    const { tasks, streams } = boot();
    await settle();
    const since = new Date().toISOString();
    streams[0].say({ all: true, tasks: [said(1, "running", { since })] });
    const first = tasks.sentAt(chat(1));
    expect(first).toBeGreaterThan(0);
    streams[0].say({ tasks: [said(1, "running", { since: new Date(Date.now() + 5000).toISOString() })] });
    expect(tasks.sentAt(chat(1))).toBe(first);
    expect(tasks.sentAt(chat(9))).toBe(0);
    streams[0].say({ tasks: [said(1, "done")] });
    expect(tasks.sentAt(chat(1))).toBe(0);
  });

  it("attaches helper questions to the current attempt only", async () => {
    const run = { runId: "own", requestIdentity: "r", status: "running", bookmark: { id: chat(1) },
      config: { executionMode: "agent", planDevice: MAC }, metadata: {} };
    const { tasks, streams } = boot({ runs: [run] });
    await settle();
    const key = "a".repeat(32);
    const asks = request => streams[0].say({ tasks: [said(1, "running", { request, waiting: true, questions: [key, "bad", null] })] });
    asks("old");
    expect(tasks.get(chat(1)).state).toBe("running");
    asks("r");
    expect(tasks.get(chat(1))).toMatchObject({ state: "asking", questions: [key], request: "r" });
  });

  it("says that a task waits for the person, also when one of its helpers asks", async () => {
    const { tasks, streams } = boot();
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running", { waiting: true }), said(2, "queued", { waiting: true })] });
    expect(tasks.line(tasks.get(chat(1)))).toBe("Needs you");
    streams[0].say({ tasks: [said(1, "running", { waiting: true, asks: "Do you still use Analytics?" })] });
    expect(tasks.line(tasks.get(chat(1)))).toBe("Do you still use Analytics?");
  });

  it("takes only known fields, bounded, and nothing that is no task", async () => {
    const { tasks, streams } = boot();
    await settle();
    streams[0].say({ all: true, tasks: [
      said(1, "running", { title: "x".repeat(5000), provider: "evil", extra: "no", step: { kind: "tool", name: "command", command: { a: 1 }, html: "<b>" } }),
      said(2, "exploded"), { ...said(3, "running"), id: "../../etc" }, null, "text",
    ] });
    expect(tasks.all().map((task) => task.id)).toEqual([chat(1)]);
    const [task] = tasks.all();
    expect(task.title).toHaveLength(300);
    expect(task.plan).toBe("");
    expect(task).not.toHaveProperty("extra");
    expect(task.step).toEqual({ kind: "tool", name: "command", status: "", command: "" });
  });

  it("begins again after a break, slower each time, and leaves a program without the stream alone", async () => {
    const { streams, state, window } = boot();
    await settle();
    streams[0].end();
    await settle();
    expect(streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams).toHaveLength(2);
    streams[1].end();
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(streams).toHaveLength(3);
    state.answer = 404;
    streams[2].end();
    await vi.advanceTimersByTimeAsync(4000);
    const asked = window.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(9 * 60000);
    expect(window.fetch.mock.calls.length).toBe(asked);
  });

  it("knows an answer of a chat begun elsewhere from the one that was asked for here", async () => {
    const { tasks, streams } = boot();
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running", { request: "theirs" }), said(2, "done", { request: "theirs" })] });
    expect(tasks.another(chat(1), "mine")).toBe(true);
    expect(tasks.another(chat(1), "theirs")).toBe(false);
    expect(tasks.another(chat(2), "mine")).toBe(false);
    expect(tasks.another(chat(3), "mine")).toBe(false);
  });

  it("ends the lines of the account before and forgets what they said", async () => {
    const { tasks, streams, state } = boot();
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running")] });
    state.devices = [];
    state.listener({ account: true });
    expect(streams[0].signal.aborted).toBe(true);
    // Said into a line that is over.
    streams[0].say({ tasks: [said(2, "running")] });
    state.devices = [{ id: "e".repeat(16), online: true }];
    state.listener({});
    await settle();
    expect(tasks.all()).toEqual([]);
    expect(streams[1].url).toContain("e".repeat(16));
  });

  it("tells the computer once that the answer on screen was seen, and never one it does not show", async () => {
    const { tasks, streams, state } = boot({ shown: chat(1) });
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "done", { turn: "new", gist: "Forty-two" }), said(2, "done")] });
    // Another page asked on in this chat; here the answer before still stands.
    expect(state.request).not.toHaveBeenCalled();
    expect(tasks.get(chat(1)).state).toBe("done");
    state.turn = "new";
    tasks.look();
    tasks.look();
    expect(state.request.mock.calls).toEqual([["POST", `/connect/d/${MAC}/chats/${HEX(1)}/seen`, { turn: "new" }]]);
    expect(tasks.get(chat(1))).toBeNull();
    expect(tasks.gist(chat(1))).toBe("Forty-two");
    expect(tasks.get(chat(2)).state).toBe("done");
  });

  it("shows a corrected preview even after the answer was read", async () => {
    const { tasks, streams, window } = boot();
    await settle();
    window.App.connect.readEntry = () => ({ id: chat(1) });
    streams[0].say({ tasks: [said(1, "done", { gist: "Draft" })] });
    streams[0].say({ gone: [HEX(1)] });
    streams[0].say({ rows: [{ id: HEX(1), gist: "Finished" }] });
    expect(tasks.gist(chat(1))).toBe("Finished");
  });

  it("takes a correction missed offline from the same chat list entry, never from an older answer", async () => {
    const { tasks, streams, window } = boot();
    await settle();
    const timestamp = "2026-12-29T11:00:00Z";
    streams[0].say({ all: true, now: new Date(Date.now() - 1500).toISOString(), tasks: [said(1, "done", { gist: "Draft", ended_at: timestamp })] });
    streams[0].say({ all: true, now: new Date().toISOString(), tasks: [] });
    window.App.connect.gist = () => "Corrected";
    tasks.listed(MAC, [{ id: chat(1), timestamp: "2026-12-28T11:00:00Z" }]);
    expect(tasks.gist(chat(1))).toBe("Draft");
    tasks.listed(MAC, [{ id: chat(1), timestamp }]);
    expect(tasks.gist(chat(1))).toBe("Corrected");
  });

  it("keeps the chat behind the page of its project up to date, but calls nothing there seen", async () => {
    const { tasks, streams, state, window, document } = boot({ shown: chat(1) });
    const refresh = window.App.bookmarkUi.refresh = vi.fn();
    await settle();
    document.body.className = "is-watch-view";
    streams[0].say({ all: true, tasks: [said(1, "running", { request: "own" })] });
    expect(refresh).not.toHaveBeenCalled();
    document.body.className = "is-watch-view is-project-view is-project-laid";
    streams[0].say({ tasks: [said(1, "done", { request: "own", turn: "new" })] });
    expect(refresh.mock.calls).toEqual([[chat(1)]]);
    state.turn = "new";
    tasks.look();
    expect(state.request).not.toHaveBeenCalled();
    expect(tasks.get(chat(1)).state).toBe("done");
    document.body.className = "";
    tasks.look();
    expect(state.request.mock.calls).toEqual([["POST", `/connect/d/${MAC}/chats/${HEX(1)}/seen`, { turn: "new" }]]);
  });

  it("takes in what came while this page still wrote the answer before", async () => {
    const run = { runId: "r", status: "running", requestIdentity: "first", bookmark: { id: chat(1), title: "Lead" }, config: { executionMode: "agent", planDevice: MAC }, metadata: {} };
    const { streams, window } = boot({ runs: [run] });
    window.App.runRegistry.visible = () => run;
    const refresh = window.App.bookmarkUi.refresh = vi.fn();
    const moves = () => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
    await settle();
    moves();
    // Woken again at once: the second answer is over before the page has the first.
    streams[0].say({ all: true, tasks: [said(1, "running", { request: "second" })] });
    streams[0].say({ tasks: [said(1, "done", { request: "second", turn: "two" })] });
    expect(refresh).not.toHaveBeenCalled();
    run.status = "completed";
    run.consensus = { completedTurn: { turn_id: "one" } };
    moves();
    moves();
    expect(refresh.mock.calls).toEqual([[chat(1)]]);
  });

  it("says how an answer begins in words, and never in the source of a picture or of data", async () => {
    const { tasks } = boot();
    const line = (gist) => tasks.line({ state: "done", gist });
    for (const words of ["Forty-two", "42", "a < b and b > c", "Closed the <div> in the header.", "Array<string> it is", "Let me explain (briefly).", "From Rome: 90 €", "https://a.example/a/very/long/address/that/goes/on/and/on/and/on/for/long", "[Draft] Three ideas", "Class starts at 9 (Monday)", "Two reasons:"]) {
      expect(line(words)).toBe(words);
    }
    expect(line('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" role="img"><title>A cat</title><pa…')).toBe("Picture");
    expect(line('Here is the logo: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20…')).toBe("Here is the logo");
    expect(line('<svg width="9"><path d="M0 0"/></svg> The logo has three parts.')).toBe("The logo has three parts.");
    expect(line("![](data:image/png;base64,iVBORw0KGgo")).toBe("Picture");
    expect(line("<p>The offer is <b>good</b>.</p>")).toBe("The offer is good.");
    for (const source of ['{"city": "Rome", "price": 90}', '[{"a": 1}]', "<!DOCTYPE html> <html lang=\"en\"> <head> <title>Rome</title>", "<div>", "const a = 1; export default a;", "def main(args): return 1", "from os import path", "{", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA"]) {
      expect(line(source)).toBe("Code");
    }
    expect(line("")).toBe("");
    expect(tasks.line({ state: "running", said: "", step: { kind: "progress", text: "x" } })).toBeTruthy();
  });

  it("knows a stopped answer from a finished one, and lets a deleted chat go", async () => {
    const { tasks, streams, state } = boot();
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running"), said(2, "running")] });
    streams[0].say({ tasks: [said(2, "done", { gist: "Two" })] });
    streams[0].say({ gone: [HEX(1), HEX(2)], deleted: [HEX(2)] });
    expect(tasks.gist(chat(1))).toBe("");
    expect(state.forget.mock.calls).toEqual([[chat(2)]]);
  });

  it("gives its lines back when nobody looks, and takes them up with the next look", async () => {
    const { streams, window, document } = boot();
    await settle();
    let shown = "hidden";
    Object.defineProperty(document, "visibilityState", { get: () => shown });
    document.dispatchEvent(new window.Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(59000);
    expect(streams[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(streams[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(600000);
    expect(streams).toHaveLength(1);
    shown = "visible";
    document.dispatchEvent(new window.Event("visibilitychange"));
    await settle();
    expect(streams).toHaveLength(2);
  });

  it("keeps the line in the background until the last task is over, for whoever wants to be told", async () => {
    const { streams, window, document } = boot();
    window.App.runNotify = { enabled: () => true };
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running")] });
    Object.defineProperty(document, "visibilityState", { get: () => "hidden" });
    document.dispatchEvent(new window.Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(3600000);
    expect(streams.at(-1).signal.aborted).toBe(false);
    streams.at(-1).say({ tasks: [said(1, "done")] });
    expect(streams.at(-1).signal.aborted).toBe(true);
  });

  it("stays at rest while nobody looks, also when the computer comes back", async () => {
    const { streams, state, window, document } = boot();
    await settle();
    let shown = "hidden";
    Object.defineProperty(document, "visibilityState", { get: () => shown });
    document.dispatchEvent(new window.Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(61000);
    for (const online of [false, true]) {
      state.devices = [{ id: MAC, online }];
      state.listener();
      await settle();
    }
    expect(streams).toHaveLength(1);
    shown = "visible";
    document.dispatchEvent(new window.Event("visibilitychange"));
    await settle();
    expect(streams).toHaveLength(2);
  });

  it("keeps a still-running archived task out of the sidebar across snapshots", async () => {
    const { streams, state, window, tasks } = boot();
    await settle();
    window.App.connect.readEntry = row => row;
    streams[0].say({ all: true, rows: [{ id: chat(4), archived: true }], tasks: [said(4, "running")] });
    streams[0].say({ tasks: [said(4, "running")] });
    expect(tasks.get(chat(4)).state).toBe("running");
    expect(state.addRows).not.toHaveBeenCalled();
  });

  it("never recreates an archived project result as a loose sidebar entry", async () => {
    const { streams, state, window, tasks } = boot();
    await settle();
    window.App.connect.readEntry = row => row;
    window.bookmarksData = [{ id: chat(4) }];
    streams[0].say({ all: true, tasks: [said(4, "done")] });
    window.bookmarksData = [];
    streams[0].say({ rows: [{ id: chat(4), archived: true }], tasks: [said(4, "done")] });
    streams[0].say({ tasks: [said(5, "running")] });
    expect(tasks.get(chat(4))).toBeFalsy();
    // Old Connect sends the unread tasks again without any archive metadata.
    streams[0].say({ all: true, tasks: [said(4, "done"), said(6, "done"), said(7, "failed")] });
    expect(state.addRows.mock.calls.flat(2).map(row => row.id)).toEqual([chat(5)]);
  });

  it("gives a chat that began elsewhere its row, once", async () => {
    const { streams, state, window } = boot();
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running")] });
    expect(state.addRows.mock.calls[0][0].map((row) => row.id)).toEqual([chat(1)]);
    window.bookmarksData = [{ id: chat(1) }];
    streams[0].say({ tasks: [said(1, "running")] });
    expect(state.addRows).toHaveBeenCalledTimes(1);
  });

  it("asks the computer for its list when a chat it never heard of is over or looked at already", async () => {
    const { streams, state, window } = boot();
    const again = vi.fn();
    window.App.connectChats = { again, forget() {} };
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "done")] });
    expect(again).not.toHaveBeenCalled();
    streams[0].say({ tasks: [said(2, "done")] });
    expect(again.mock.calls).toEqual([[MAC]]);
    // Not again for one it asked about, one in the list, one deleted, or one whose beginning it saw.
    window.bookmarksData = [{ id: chat(3) }];
    streams[0].say({ tasks: [said(2, "done"), said(3, "done")] });
    streams[0].say({ gone: [HEX(4)], deleted: [HEX(4)] });
    streams[0].say({ tasks: [said(5, "running")] });
    streams[0].say({ gone: [HEX(5)] });
    expect(again).toHaveBeenCalledTimes(1);
    streams[0].say({ gone: [HEX(6)] });
    expect(again).toHaveBeenCalledTimes(2);
    expect(state.addRows.mock.calls.flat(2).map(row => row.id)).toEqual([chat(5)]);
  });

  it("shows until when a task waits in place of what it said before", async () => {
    const { window, tasks, streams } = boot();
    window.App.agentActivity = { sentenceOf: text => text || "", stepWords: step => `Waiting until ${step.ends_at}…` };
    await settle();
    const step = { kind: "tool", name: "wait", status: "running", ends_at: "2026-12-31T16:14:33.602Z" };
    streams[0].say({ all: true, tasks: [said(1, "running", { said: "Still green.", step })] });
    expect(tasks.line(tasks.get(chat(1)))).toBe("Waiting until 2026-12-31T16:14:33.602Z");
    streams[0].say({ steps: [{ id: HEX(1), step: { ...step, status: "succeeded" } }] });
    expect(tasks.line(tasks.get(chat(1)))).toBe("Still green.");
  });

  it("knows of this page's question before the computer does, and never lists a temporary one", async () => {
    const run = (number, config = {}) => ({ runId: `run-${number}`, status: "running", question: `Q${number}`, startedAt: Date.now(),
      bookmark: { id: chat(number) }, metadata: {}, config: { executionMode: "agent", planDevice: MAC, ...config } });
    const { tasks, state } = boot({ runs: [run(1), run(2, { temporary: true })] });
    await settle();
    expect(tasks.all().map((task) => [task.id, task.state])).toEqual([[chat(1), "running"]]);
    tasks.stop(chat(1));
    expect(state.request).not.toHaveBeenCalled();
  });

  it("says which project a chat works in itself, also for the runs of this page", async () => {
    const run = { runId: "run-1", status: "running", question: "Q", startedAt: Date.now(), bookmark: { id: chat(1) }, metadata: {}, config: { executionMode: "agent", planDevice: MAC } };
    const { tasks, streams } = boot({ runs: [run] });
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running", { works_in: "a00000000001" }), said(2, "running", { works_in: 7 }), said(3, "running")] });
    expect(tasks.all().map((task) => task.worksIn)).toEqual(["a00000000001", "", ""]);
  });

  it("puts a task back when the computer could not stop it", async () => {
    const { tasks, streams, state, window } = boot();
    window.App.showPopup = vi.fn();
    await settle();
    streams[0].say({ all: true, tasks: [said(1, "running", { request: "r:1" })] });
    state.request.mockRejectedValueOnce(new Error("offline"));
    tasks.stop(chat(1));
    expect(tasks.get(chat(1))).toBeNull();
    await settle();
    expect(tasks.get(chat(1)).state).toBe("running");
    expect(window.App.showPopup).toHaveBeenCalledOnce();
  });

  it("lets a cut-off task go on with one click, once, and puts it back when the computer did not take it", async () => {
    const { tasks, streams, state, window } = boot();
    window.App.showPopup = vi.fn();
    const check = { source: "other", model_id: "plan:chatgpt:x" };
    window.App.planChecker = { wish: vi.fn(() => check) };
    await settle();
    const soon = new Date(Date.now() + 60000).toISOString();
    streams[0].say({ all: true, tasks: [said(1, "failed", { code: "interrupted", resumable: true, turn: "t1" }), said(2, "failed", { code: "signed_out" }), said(3, "failed", { code: "limit_reached", resumable: true, resets_at: soon })] });
    expect([1, 2, 3].map((number) => tasks.canResume(tasks.get(chat(number))))).toEqual([true, false, false]);
    // The reason stands with the time: a row has no title of a card above it.
    window.App.connect.card = () => ({ title: "Your Claude plan is used up", body: "It is free again today at 14:00." });
    expect(tasks.line(tasks.get(chat(3)))).toBe("Your Claude plan is used up. It is free again today at 14:00.");
    tasks.resume(chat(2));
    tasks.resume(chat(3));
    tasks.resume(chat(1));
    tasks.resume(chat(1));
    expect(tasks.get(chat(1)).state).toBe("queued");
    expect(state.ask).toHaveBeenCalledOnce();
    const [device, method, path, body, how] = state.ask.mock.calls[0];
    expect([device, method, path, body.question, how]).toEqual([MAC, "POST", `/agent/chats/${HEX(1)}/resume`, "Continue.", { sign: true }]);
    expect(body.turn).toBe("t1");
    expect([body.check, window.App.planChecker.wish.mock.calls]).toEqual([check, [["claude", MAC, undefined, chat(1)]]]);
    expect(body.client_request_id).toMatch(/^resume-/);
    streams[0].say({ tasks: [said(3, "failed", { code: "limit_reached", resumable: true, resets_at: "2026-01-01T00:00:00Z" })] });
    expect(tasks.canResume(tasks.get(chat(3)))).toBe(true);
    state.ask.mockRejectedValueOnce(new Error("offline"));
    tasks.resume(chat(3));
    await settle();
    expect(tasks.get(chat(3)).state).toBe("failed");
    expect(window.App.showPopup).toHaveBeenCalledOnce();
    // A reason the computer gave is said as such.
    window.App.connect.card = ({ code, plan }, { device }) => (code === "signed_out" && plan === "claude" && device === MAC ? { title: "Claude is signed out" } : null);
    state.ask.mockRejectedValueOnce(Object.assign(new Error("409"), { code: "signed_out" }));
    tasks.resume(chat(3));
    await settle();
    expect(window.App.showPopup).toHaveBeenLastCalledWith("Claude is signed out");
  });

  // What an answer left to decide stands with the chat's entry (docs/connect.md "Offene Fragen").
  describe("a chat with an open question", () => {
    const ASKED = [{ id: "aaaaaaaa", question: "Auch für Mac?", options: ["Ja", "Nein"] }];
    function asking(options) {
      const env = boot(options), { window } = env;
      // As open-questions.js lays them over the tasks.
      window.App.openQuestions = { over(tasks) {
        for (const entry of window.bookmarksData) if (entry.questions) tasks.set(entry.id, { device: "", since: 0, ended: 0, step: null, said: "", helpers: [], ...tasks.get(entry.id), id: entry.id, state: "asking", behind: tasks.get(entry.id)?.state || "", asks: entry.questions[0].question });
        return tasks;
      } };
      window.App.connect.readEntry = (raw, device) => ({ ...raw, id: window.App.connect.chatId(device, raw.id) });
      return env;
    }

    it("needs the person while it rests, and still works where it does", async () => {
      const { tasks, streams, window, document } = asking();
      await settle();
      window.bookmarksData = [{ id: chat(1), questions: ASKED }, { id: chat(2), questions: ASKED }];
      streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(2, "running")] });
      expect([1, 2].map(number => tasks.get(chat(number)).state)).toEqual(["asking", "asking"]);
      expect([1, 2].map(number => tasks.works(chat(number)))).toEqual([false, true]);
      expect([1, 2].map(number => tasks.rests(chat(number)))).toEqual([true, false]);
      expect(document.getElementById("toggleSidebarButton").dataset.news).toBe("you");
    });

    it("loses it once its computer names it no more, also when it was answered on another device", async () => {
      const { tasks, streams, window } = asking();
      await settle();
      window.bookmarksData = [{ id: chat(1), questions: ASKED }, { id: chat(2), questions: ASKED }, { id: "consens", questions: ASKED }];
      // An older program says nothing of questions, and takes none away.
      streams[0].say({ all: true, tasks: [] });
      expect(window.bookmarksData.every(entry => entry.questions)).toBe(true);
      streams[0].say({ all: true, tasks: [], asking: [HEX(2)] });
      expect(window.bookmarksData.map(entry => Boolean(entry.questions))).toEqual([false, true, true]);
      expect(tasks.get(chat(1))).toBeNull();
    });

    it("gets its row when the list on this page does not reach back to it", async () => {
      const { streams, state } = asking();
      await settle();
      streams[0].say({ all: true, tasks: [], asking: [HEX(3)], rows: [{ id: HEX(3), title: "Old", questions: ASKED }, { id: HEX(4), title: "At rest" }] });
      expect(state.addRows.mock.calls.flat(2).map(row => row.id)).toEqual([chat(3)]);
    });
  });

  // What a project chat gave to others stands with its entry (docs/connect.md "Koordinierender Chat").
  describe("a project chat and its tasks", () => {
    const LEAD = chat(9), ORDER = "o2";
    const given = (number, more = {}) => ({ id: chat(number), title: `Task ${number}`, task: { by: LEAD, serves: [ORDER], begun: "2026-12-28T10:00:00Z", state: "", ...more } });

    it("belong together until the person writes in the task or pins it", () => {
      const { tasks } = boot();
      expect([given(1), given(1, { taken: true }), { ...given(1), pinned: true }, { id: chat(2) }, undefined].map(tasks.partOf)).toEqual([LEAD, "", "", "", ""]);
    });

    it("stands for what its tasks need first, then for what is at work, and says how many are done", async () => {
      const { tasks, streams, window } = boot();
      window.App.t = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
      await settle();
      window.bookmarksData = [{ id: LEAD, coordinates: true, orders: [{ id: "o1" }, { id: ORDER }] }, given(1, { state: "done" }), given(2, { begun: "2026-12-28T10:01:00Z" }), given(3), given(4, { serves: ["o1"], state: "done" })];
      const done = { state: "done", at: 5 };
      expect(tasks.whole(LEAD, done)).toBe(done);
      streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(2, "running"), said(3, "queued")] });
      const since = Date.parse("2026-12-28T10:00:00Z");
      // Its own answer has ended, the order goes on.
      expect(tasks.whole(LEAD, done)).toEqual({ state: "running", at: since, since, asks: "", alone: done, progress: "1 of 3 done" });
      streams[0].say({ tasks: [said(2, "done"), said(3, "running", { waiting: true, asks: "Which one?" })] });
      expect(tasks.whole(LEAD, done)).toMatchObject({ state: "asking", asks: "Which one?", progress: "2 of 3 done" });
      // What it asks itself, or that it broke off, comes first.
      const own = { state: "asking" }, failed = { state: "failed" };
      expect(tasks.whole(LEAD, own)).toBe(own);
      expect(tasks.whole(LEAD, failed)).toMatchObject({ state: "asking" });
      streams[0].say({ tasks: [said(3, "queued")] });
      expect(tasks.whole(LEAD, failed)).toBe(failed);
      expect(tasks.whole(LEAD, done).state).toBe("queued");
      // The dot at the closed list means one that did not get done: its row has it until that chat was opened.
      streams[0].say({ tasks: [said(2, "failed", { code: "provider_error" })] });
      expect(tasks.whole(LEAD, done)).toMatchObject({ state: "failed", alone: done });
    });

    it("keeps the dot at the closed list for what is not said here already", async () => {
      const { tasks, streams, window, document, state } = boot({ shown: LEAD });
      const dot = () => document.getElementById("toggleSidebarButton").dataset.news;
      window.bookmarksData = [{ id: LEAD, coordinates: true }, given(1), given(2)];
      await settle();
      // The project chat is open: what its task asks stands over the field there.
      streams[0].say({ all: true, now: new Date().toISOString(), tasks: [said(1, "running", { waiting: true })] });
      expect(dot()).toBeUndefined();
      state.shown = "";
      tasks.tell();
      expect(dot()).toBe("you");
      // One that ended while the others go on is the project chat's to tell.
      streams[0].say({ tasks: [said(1, "done", { quiet: true })] });
      expect(dot()).toBeUndefined();
      streams[0].say({ tasks: [said(2, "done")] });
      expect(dot()).toBe("done");
    });
  });
});
