/**
 * The helpers of a chat on the user's computer (static/js/connect-helpers.js,
 * docs/connect.md "Helpers"): rows kept while their words change, a computer
 * believed only field by field, and the window that follows one helper.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const HEX = (number) => number.toString(16).padStart(32, "0");
const helper = (number, state = "running", more = {}) => ({ id: HEX(number), request: `req-${number}`, title: `Helper ${number}`, provider: "claude",
  label: "Claude Opus 5.6", state, since: new Date(Date.now() - 192000).toISOString(), ended_at: null, step: null, gist: "", code: null, ...more });

function card(win, hold, { shell, status, actions, button, decide, provider }, answers) {
  const { card: node, body, title } = shell("agent-ask-card is-plain", "<svg></svg>");
  title.textContent = hold.access ? `May ${provider} run ${hold.access.command}?` : hold.request;
  body.append(status(), actions(...answers.map(([label, action, more]) => button(label, "x", () => decide(action, more)))));
  return node;
}

function boot({ answers = {} } = {}) {
  const state = { watch: null, asked: [], finish: null, answers, notes: [], holds: [] };
  const { window, document } = loadScripts(["static/js/request-deadline.js", "static/js/connect-reader.js", "static/js/hold-guard.js", "static/js/connect-hold.js", "static/js/connect-helpers.js", "static/js/helper-window.js", "static/js/connect-rounds.js"], {
    before(win) {
      win.Date = Date;
      win.auth = { currentUser: { uid: "one", getIdToken: async () => "token" } };
      win.morphMarkdown = (node, text) => { node.textContent = text; };
      win.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), createModelMark: (family) => Object.assign(win.document.createElement("i"), { title: family }),
        connect: {
          PROVIDERS: { claude: { family: "Claude" }, chatgpt: { family: "OpenAI" } },
          knows: () => state.knows !== false,
          chatId: (device, id) => (/^[0-9a-f]{32}$/.test(id || "") ? `pc_${device}_${id}` : ""),
          card: (failure) => ({ title: failure.code, body: "" }), readChanges: (changes) => changes || null,
          fetch: vi.fn(async (url, options = {}) => {
            state.asked.push(`${options.method || "GET"} ${url}`);
            const kind = options.method === "DELETE" ? "back" : /\/(stop|notes|now|hold)$/.exec(url)?.[1] || "conversation";
            if (kind === "hold") state.holds.push({ url, sign: options.sign, ...JSON.parse(options.body) });
            if (kind === "notes") state.notes.push(JSON.parse(options.body));
            const answer = await (typeof state.answers[kind] === "function" ? state.answers[kind](options) : state.answers[kind]);
            return { ok: Boolean(answer) && !answer.code, status: !answer ? 503 : answer.code ? answer.http || 403 : 200, json: async () => answer };
          }),
        },
        // As connect-access.js builds it, as far as its caller can tell.
        connectAccess: {
          ready: vi.fn(async () => true), changes: vi.fn(), unproven: () => "", refused: (device, code) => `refused: ${code}`,
          card: (hold, given) => card(win, hold, given, [["Don’t allow", "deny"], hold.auto ? ["Not again", "auto"] : ["Always", "always"], ["Allow once", "continue"]]),
          question: (hold, given) => card(win, hold, given, hold.choices.map((label, choice) => [label, "choose", { choice }])),
        },
        connectTasks: { line: (task) => (task.state === "done" ? task.gist : task.step?.name || "thinking"), offset: () => 0 },
        agentActivity: { receive: (events, event) => events.push(event), render: vi.fn(), renderTurn: vi.fn(), dispose: vi.fn() },
        agentLive: {
          sequence: () => ({ last: 0, accept: () => true }),
          watch: (options) => {
            state.watch = options;
            return { reconnect() {}, stop() {}, finished: new Promise((resolve) => { state.finish = resolve; }) };
          },
        },
        modalDialog: {
          bind(dialog, { onClose }) { state.onClose = onClose; },
          open(dialog) { dialog.setAttribute("open", ""); },
          close(dialog) { dialog.removeAttribute("open"); state.onClose(); },
        },
        showPopup: vi.fn(),
      };
    },
  });
  return { window, document, state, helpers: window.App.connectHelpers };
}

describe("App.connectHelpers", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("bounds a silent computer and retries without reopening", async () => {
    const { document, state, helpers } = boot();
    state.answers.conversation = () => new Promise(() => {});
    helpers.open(helpers.read([helper(1, "done")])[0], MAC);
    await vi.advanceTimersByTimeAsync(16000);
    const retry = document.querySelector(".helper-retry");
    expect(state.asked).toHaveLength(1);
    expect(retry?.hidden).toBe(false);
    state.answers.conversation = { turns: [{ client_request_id: "req-1", assistant_response: "Ready" }] };
    retry.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector(".helper-answer").textContent).toBe("Ready");
    expect(retry.hidden).toBe(true);
  });

  it("bounds an empty history without cutting off a live answer", async () => {
    const { document, state, helpers } = boot({ answers: { conversation: { turns: [] } } });
    helpers.open(helpers.read([helper(1)])[0], MAC);
    await vi.advanceTimersByTimeAsync(3000);
    expect(document.querySelector(".helper-hint").textContent).toContain("Waiting for your computer");
    await vi.advanceTimersByTimeAsync(12500);
    expect(document.querySelector(".helper-retry").hidden).toBe(false);
    expect(document.querySelector(".helper-loading").hidden).toBe(true);
    state.watch.deliver("delta", { text: "On it" }, 1);
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelector(".helper-retry").hidden).toBe(true);
    expect(document.querySelector(".helper-answer").textContent).toBe("On it");
  });

  function waiting() {
    const { helpers, document, window, state } = boot();
    const rows = helpers.create();
    document.body.append(rows);
    let arrive;
    const download = new Promise(resolve => { arrive = resolve; });
    const load = vi.fn(() => download);
    window.App.later = { ready: () => false, load };
    const update = more => helpers.update(rows, helpers.read([helper(1), helper(2, "running", more)]), MAC);
    update();
    expect(load).not.toHaveBeenCalled();
    return { document, window, state, rows, update, load, arrive };
  }

  it("opens only the latest choice, with updates that arrived while loading", async () => {
    const { document, rows, update, state, arrive } = waiting();
    rows.firstChild.click();
    rows.lastChild.click();
    update({ title: "Current task" });
    expect(state.asked).toEqual([]);
    expect(document.querySelector(".helper-loading").hidden).toBe(false);
    arrive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("#helperDialogTitle").textContent).toBe("Current task");
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0]).toContain(HEX(2));
  });

  it.each(["input", "account", "chat", "removed", "escape", "offline"])("does not steal focus or read a helper after %s", async reason => {
    const { document, window, rows, state, arrive } = waiting();
    rows.firstChild.click();
    if (reason === "input") document.body.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    if (reason === "account") window.auth.currentUser = { uid: "other" };
    if (reason === "chat") window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type: "opening" } }));
    if (reason === "removed") rows.remove();
    if (reason === "escape") document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    arrive(reason !== "offline");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("#helperDialog").hasAttribute("open")).toBe(reason === "offline");
    expect(document.querySelector(".helper-retry").hidden).toBe(reason !== "offline");
    expect(state.asked).toEqual([]);
  });

  it("believes only what a helper can be", () => {
    const { helpers } = boot();
    expect(helpers.read(null)).toEqual([]);
    expect(helpers.read([{ id: "../x", state: "running" }, helper(1, "angry"), null, helper(2)]).map((item) => item.title)).toEqual(["Helper 2"]);
    expect(helpers.read(Array.from({ length: 99 }, (_, index) => helper(index + 1)))).toHaveLength(16);
    expect(helpers.read([helper(3, "running", { title: { html: "<b>" } })])[0].title).toBe("");
  });

  it("identifies each reply separately, even if the same helper continues", () => {
    const { helpers } = boot();
    const [known] = helpers.read([helper(1, "done", { answered_model: "claude-opus-5-6" })]);
    const [again] = helpers.read([helper(1)]);
    expect([known.label, again.label]).toEqual(["Claude Opus 5.6", "Claude Opus"]);
  });

  it("shows a read-only helper in its row and window only for an explicit flag", () => {
    const { helpers, document } = boot();
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "running", { read_only: true }), helper(2, "running", { read_only: "true" })]), MAC);
    expect(rows.children[0].querySelector(".helper-words").textContent).toBe("Read-only · thinking");
    expect(rows.children[1].textContent).not.toContain("Read-only");
    rows.children[0].click();
    expect(document.querySelector(".helper-label").textContent).toBe("Claude Opus · Read-only");
  });

  it("keeps its rows and writes only what changed, and the clock counts by itself", async () => {
    const { helpers, document } = boot();
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1), helper(2, "queued", { provider: "chatgpt" })]), MAC);
    const [first, second] = rows.children;
    expect(first.querySelector(".helper-time").textContent).toBe("3:12");
    expect(second.querySelector(".helper-time").textContent).toBe("");
    expect(second.querySelector("i").title).toBe("OpenAI");
    await vi.advanceTimersByTimeAsync(2000);
    expect(first.querySelector(".helper-time").textContent).toBe("3:14");
    const ended = new Date(Date.now() - 60000).toISOString();
    helpers.update(rows, helpers.read([helper(1, "done", { gist: "312 rows", since: new Date(Date.now() - 168000).toISOString(), ended_at: ended }), helper(2)]), MAC);
    expect(rows.children[0]).toBe(first);
    expect(first.querySelector(".helper-words").textContent).toBe("312 rows");
    expect(first.querySelector(".helper-sign").getAttribute("aria-label")).toBe("Done");
    await vi.advanceTimersByTimeAsync(5000);
    expect(first.querySelector(".helper-time").textContent).toBe("1:48");
  });

  it("says a time that is over in words where it is asked for", () => {
    const { helpers, document, window } = boot();
    window.App.format = { duration: (ms, how) => `${ms}ms ${how.ended}` };
    const place = document.createElement("span");
    const at = ago => new Date(Date.now() - ago).toISOString();
    const [quick, running] = helpers.read([helper(1, "done", { since: at(60300), ended_at: at(60000) }), helper(2, "running", { since: at(5000) })]);
    helpers.keepTime(place, quick, MAC, { words: true });
    expect(place.textContent).toBe("1000ms true");
    helpers.keepTime(place, running, MAC, { words: true });
    expect(place.textContent).toBe("0:05");
  });

  it("says of a helper that asks that it waits for the person", () => {
    const { helpers, document } = boot();
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "running", { waiting: true }), helper(2, "done", { waiting: true })]), MAC);
    expect([...rows.children].map((row) => row.querySelector(".helper-sign").dataset.state)).toEqual(["asking", "done"]);
    expect(rows.children[0].querySelector(".helper-words").textContent).toBe("Waiting for you");
    helpers.update(rows, helpers.read([helper(1)]), MAC);
    expect(rows.children[0].querySelector(".helper-sign").dataset.state).toBe("running");
  });

  it("shows the first of many and the rest behind one line, which says when one of them asks", () => {
    const { helpers, document } = boot();
    const rows = helpers.create();
    document.body.append(rows);
    const seen = () => [...rows.querySelectorAll(".helper-row")].filter((row) => !row.hidden).length;
    const many = (count, more = {}) => helpers.read(Array.from({ length: count }, (_, index) => helper(index + 1, "running", index === count - 1 ? more : {})));
    helpers.update(rows, many(6), MAC);
    expect([seen(), rows.querySelector(".helper-more")]).toEqual([6, null]);
    helpers.update(rows, many(9), MAC);
    expect([seen(), rows.lastElementChild.textContent]).toEqual([5, "4 more helpers"]);
    helpers.update(rows, many(9, { waiting: true }), MAC);
    expect(rows.lastElementChild.textContent).toBe("4 more helpers · Waiting for you");
    rows.lastElementChild.click();
    expect([seen(), rows.querySelector(".helper-more")]).toEqual([9, null]);
    expect(document.activeElement).toBe(rows.children[5]);
    helpers.update(rows, many(10), MAC);
    expect(seen()).toBe(10);
  });

  it("knows one that went on once, where it stood and as it is now", () => {
    const { helpers } = boot();
    const all = helpers.once(helpers.read([helper(1, "done"), helper(2), helper(1, "running", { request: "again" })]));
    expect(all.map(({ title, state, request }) => [title, state, request])).toEqual([["Helper 1", "running", "again"], ["Helper 2", "running", "req-2"]]);
  });

  it("writes to one that is over, which goes on under what it said before", async () => {
    const first = { client_request_id: "req-1", question: "Read the statements", consensus: "312 rows.", status: "completed" };
    const { helpers, document, state, window } = boot({ answers: { conversation: { turns: [first] }, notes: { status: "added" } } });
    const rows = helpers.create();
    document.body.append(rows);
    const at = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
    helpers.update(rows, helpers.read([helper(1, "done", { wakes: true })]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    const find = (name) => document.querySelector(`#helperDialog ${name}`);
    const field = find(".helper-write input"), send = find(".helper-send");
    expect([find(".helper-foot").hidden, send.classList.contains("is-stop"), send.disabled]).toEqual([false, false, true]);
    field.value = "And December?";
    find("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.asked.at(-1)).toBe(`POST /agent/chats/pc_${MAC}_${HEX(1)}/requests/req-1/notes`);
    const { items, hurry } = window.App.agentActivity.renderTurn.mock.lastCall[2].steering;
    expect([items.map(({ text, change }) => [text, change]), hurry]).toEqual([[["And December?", null]], null]);

    state.answers.conversation = { turns: [first], running: { client_request_id: "again", question: "And December?", asked_by: "user" } };
    // An older step of the same answer still has it as it was.
    helpers.update(rows, helpers.read([helper(1, "running", { request: "again", since: at(0) })]), MAC);
    helpers.update(rows, helpers.read([helper(1, "done")]), MAC);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.watch.requestId).toBe("again");
    const rounds = () => [...find(".helper-earlier").children].map((node) => [node.querySelector(".agent-user-message")?.textContent, node.querySelector(".helper-answer")?.textContent]);
    expect(rounds()).toEqual([[undefined, "312 rows."], ["And December?", undefined]]);
    expect(find(".helper-task > p").textContent).toBe("Read the statements");
    expect(window.App.agentActivity.render.mock.lastCall[1].steering.items).toEqual([]);
    expect(send.classList.contains("is-stop")).toBe(true);
    state.finish({ data: { turn: { client_request_id: "again", question: "And December?", asked_by: "user", consensus: "40 more.", status: "completed" } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("#helperDialog .helper-body > .helper-answer").textContent).toBe("40 more.");
    expect(rounds()).toHaveLength(2);

    // Once more, this time the agent.
    state.answers.conversation = { turns: [first, { client_request_id: "again", question: "And December?", asked_by: "user", consensus: "40 more.", status: "completed" }], running: { client_request_id: "third", question: "Sum it up", asked_by: "agent" } };
    helpers.update(rows, helpers.read([helper(1, "running", { request: "third", since: at(1) })]), MAC);
    await vi.advanceTimersByTimeAsync(0);
    expect(rounds()).toEqual([[undefined, "312 rows."], ["And December?", "40 more."], ["AgentSum it up", undefined]]);
    find(".close-button").click();
    expect(find(".helper-earlier").childElementCount).toBe(0);
  });

  it("knows what one that went on has read, also when the window was closed meanwhile", async () => {
    const first = { client_request_id: "req-1", question: "Read the statements", consensus: "312 rows.", status: "completed" };
    const { helpers, document, state } = boot({ answers: { conversation: { turns: [first] }, notes: { status: "added" } } });
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "done", { wakes: true })]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    const dialog = document.getElementById("helperDialog"), field = dialog.querySelector("form textarea, form input");
    const write = async (text) => { field.value = text; dialog.querySelector("form").requestSubmit(); await vi.advanceTimersByTimeAsync(0); };
    await write("And December?");
    await write("And in euros?");
    dialog.querySelector(".close-button").click();
    state.answers.conversation = { turns: [first, { client_request_id: "again", question: "And December?", asked_by: "user", consensus: "40 more.", status: "completed" }] };
    helpers.update(rows, helpers.read([helper(1, "done", { wakes: true, request: "again", since: new Date(Date.now() + 1000).toISOString() })]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(dialog.querySelector(".helper-unread").textContent).toBe("The helper was done before it could read this: “And in euros?”");
  });

  it("has no field for one that is over and cannot go on", async () => {
    const { helpers, document } = boot({ answers: { conversation: { turns: [{ client_request_id: "req-1", question: "x", consensus: "y", status: "completed" }] } } });
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "done")]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("#helperDialog .helper-foot").hidden).toBe(true);
  });

  it("opens a helper at work, follows it to its answer and lets go when closed", async () => {
    const { helpers, document, state } = boot({ answers: { conversation: { turns: [], running: { question: "Read the statements" } }, stop: { status: "ok" } } });
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1)]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    const dialog = document.getElementById("helperDialog");
    expect(dialog.querySelector(".helper-task > p").textContent).toBe("Read the statements");
    expect(state.watch).toMatchObject({ chatId: `pc_${MAC}_${HEX(1)}`, requestId: "req-1" });
    state.watch.deliver("delta", { text: "312 " }, 1);
    state.watch.deliver("delta", { text: "rows" }, 2);
    await vi.advanceTimersByTimeAsync(200);
    expect(dialog.querySelector(".helper-answer").textContent).toBe("312 rows");
    dialog.querySelector(".helper-send").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.asked.at(-1)).toBe(`POST /agent/chats/pc_${MAC}_${HEX(1)}/requests/req-1/stop`);
    state.finish({ data: { turn: { consensus: "312 rows, all read.", status: "completed" } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(dialog.querySelector(".helper-answer").textContent).toBe("312 rows, all read.");
    expect(dialog.querySelector(".helper-foot").hidden).toBe(true);
    dialog.querySelector(".close-button").click();
    expect(state.watch.signal.aborted).toBe(true);
    expect(dialog.querySelector(".helper-answer").textContent).toBe("");
  });

  it("says so when the computer is away, and takes a queued helper up once it starts", async () => {
    const { helpers, document, state } = boot();
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "queued", { request: "" })]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    const dialog = document.getElementById("helperDialog");
    expect(dialog.querySelector(".helper-note").hidden).toBe(false);
    state.answers.conversation = { turns: [], running: { question: "Go" } };
    helpers.update(rows, helpers.read([helper(1)]), MAC);
    await vi.advanceTimersByTimeAsync(0);
    expect(dialog.querySelector(".helper-note").hidden).toBe(true);
    expect(state.watch.requestId).toBe("req-1");
  });

  const working = (more = {}) => {
    const made = boot({ answers: { conversation: { turns: [], running: { question: "Read the statements" } }, notes: { status: "added", id: "abc123" }, now: { status: "now" }, ...more } });
    const rows = made.helpers.create();
    made.document.body.append(rows);
    const tell = (...helpers) => made.helpers.update(rows, made.helpers.read(helpers), MAC);
    tell(helper(1));
    rows.firstElementChild.click();
    const dialog = made.document.getElementById("helperDialog");
    const write = (text) => {
      dialog.querySelector(".helper-write input").value = text;
      dialog.querySelector(".helper-write").dispatchEvent(new made.window.Event("submit", { cancelable: true }));
    };
    const drawn = () => made.window.App.agentActivity.render.mock.lastCall[1].steering;
    return { ...made, rows, tell, dialog, write, drawn };
  };
  const settled = () => vi.advanceTimersByTimeAsync(200);

  it("matches the wake-up by note id before a late receipt, even with identical follow-up text", async () => {
    const first = { client_request_id: "req-1", question: "Start", consensus: "Done.", status: "completed" };
    let receipt;
    const { helpers, document, state, window } = boot({ answers: { conversation: { turns: [first] },
      notes: () => state.notes.length === 1 ? new Promise(resolve => { receipt = resolve; }) : { status: "added" } } });
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "done", { wakes: true })]), MAC);
    rows.firstElementChild.click();
    await settled();
    const dialog = document.getElementById("helperDialog");
    for (let i = 0; i < 2; i += 1) {
      dialog.querySelector(".helper-write input").value = "And December?";
      dialog.querySelector("form").requestSubmit();
      await settled();
    }
    const [firstNote, secondNote] = state.notes;
    const [, second] = window.App.agentActivity.renderTurn.mock.lastCall[2].steering.items;
    state.answers.conversation = { turns: [first], running: { client_request_id: "again", question: firstNote.text, asked_by: "user", asked_note_id: firstNote.note_id } };
    helpers.update(rows, helpers.read([helper(1, "running", { request: "again", since: new Date().toISOString() })]), MAC);
    await settled();
    receipt({ status: "added", id: firstNote.note_id });
    await settled();
    const shown = () => window.App.agentActivity.render.mock.lastCall[1].steering.items.map(item => item.key);
    expect(shown()).toEqual([second.key]);
    state.watch.deliver("activity", { id: `m/note-${secondNote.note_id}`, text: secondNote.text, from_user: true }, 1);
    await settled();
    expect(shown()).toEqual([]);
    expect(state.watch.requestId).toBe("again");
    expect(state.notes).toHaveLength(2);
  });

  it.each([true, false])("keeps a note in flight when the helper ends before the receipt (receipt first: %s)", async receiptFirst => {
    let finish;
    const { state, write, dialog, tell, window } = working({ notes: () => new Promise(resolve => { finish = resolve; }) });
    await settled();
    write("Check December");
    await settled();
    const id = state.notes[0].note_id;
    const first = { client_request_id: "req-1", question: "Start", consensus: "Done.", status: "completed" };
    tell(helper(1, "done", { wakes: true }));
    state.finish({ data: { turn: first } });
    await settled();
    const unread = dialog.querySelector(".helper-unread");
    expect(unread.hidden).toBe(true);
    const steering = () => window.App.agentActivity.renderTurn.mock.lastCall[2].steering;
    expect(steering().items.map(item => item.text)).toEqual(["Check December"]);
    if (receiptFirst) {
      finish({ status: "added", id });
      await settled();
      expect(unread.hidden).toBe(true);
    }
    const next = { client_request_id: "again", asked_by: "user", question: "Check December", asked_note_id: id };
    state.answers.conversation = { turns: [first], running: next };
    tell(helper(1, "running", { request: "again", since: new Date().toISOString() }));
    await settled();
    if (!receiptFirst) finish({ status: "added", id });
    await settled();
    expect(unread.hidden).toBe(true);
    expect(window.App.agentActivity.render.mock.lastCall[1].steering.items).toEqual([]);
    state.finish({ data: { turn: { ...next, consensus: "Checked.", status: "completed" } } });
    await settled();
    expect(unread.hidden).toBe(true);
    expect(state.notes).toHaveLength(1);
  });

  it("restores unread messages from earlier and final rounds, once by id and only while unread", async () => {
    const turns = [
      { client_request_id: "first", question: "Start", unread_notes: [{ id: "heard", text: "Use July" }, { id: "a", text: "First" }] },
      { client_request_id: "second", asked_by: "user", question: "Use July", asked_note_id: "heard",
        unread_notes: [{ id: "a", text: "First" }, { id: "b", text: "Second" }, { id: "read", text: "Delivered" }] },
      { client_request_id: "req-1", question: "Continue", agent_activity: [{ id: "x/note-read", from_user: true }],
        unread_notes: [{ id: "c", text: "Last" }, null, { id: "bad", text: {} }] },
    ];
    const { dialog, rows } = working({ conversation: { turns } });
    await settled();
    const unread = dialog.querySelector(".helper-unread");
    expect(unread.textContent).toBe("The helper was done before it could read this: “First\nSecond\nLast”");
    dialog.querySelector(".close-button").click();
    rows.firstElementChild.click();
    await settled();
    expect(unread.textContent).toBe("The helper was done before it could read this: “First\nSecond\nLast”");
  });

  it.each([true, false])("counts one message per user round, including a late wake (id: %s)", async withId => {
    const { dialog, state, tell, write } = working();
    await settled();
    write("Check again");
    write("Check again");
    await settled();
    const first = { client_request_id: "req-1", question: "Start", consensus: "Done." };
    state.finish({ data: { turn: first } });
    await settled();
    const next = { client_request_id: "again", asked_by: "user", question: withId ? "Check again…" : "Check again",
      ...(withId ? { asked_note_id: state.notes[1].note_id } : {}) };
    state.answers.conversation = { turns: [first], running: next };
    tell(helper(1, "running", { request: "again", since: new Date().toISOString() }));
    await settled();
    const unread = dialog.querySelector(".helper-unread");
    expect(unread.textContent).toBe("The helper was done before it could read this: “Check again”");
    state.finish({ data: { turn: { ...next, consensus: "Checked." } } });
    await settled();
    expect(unread.textContent).toBe("The helper was done before it could read this: “Check again”");
    state.answers.conversation = { turns: [first, next, { client_request_id: "third", asked_by: "user",
      question: "Same text", asked_note_id: state.notes[withId ? 0 : 1].note_id, consensus: "Done." }] };
    tell(helper(1, "done", { request: "third", since: new Date().toISOString() }));
    await settled();
    expect(unread.hidden).toBe(true);
  });

  it("keeps a draft selectable when a completed helper stops accepting messages", async () => {
    const turn = { client_request_id: "req-1", question: "Start", consensus: "Done." };
    const { dialog, state, tell, rows, window } = working({ conversation: { turns: [turn] } });
    await settled();
    const field = dialog.querySelector(".helper-write input"), send = dialog.querySelector(".helper-send");
    tell(helper(1, "done", { wakes: true }));
    expect(dialog.querySelector(".helper-foot").hidden).toBe(false);
    window.App.copyText = vi.fn(async () => true);
    field.focus();
    field.value = "  Keep this <b>intact</b>  ";
    field.dispatchEvent(new window.Event("input"));
    tell(helper(1, "done"));
    const preview = dialog.querySelector(".helper-draft-text");
    const copy = dialog.querySelector(".helper-copy");
    expect(dialog.querySelector("form").hidden).toBe(true);
    expect([field.readOnly, send.disabled]).toEqual([true, true]);
    expect(window.document.activeElement).toBe(preview);
    expect(preview.textContent).toBe(field.value);
    expect(preview.children).toHaveLength(0);
    dialog.querySelector("form").requestSubmit();
    send.click();
    expect(window.App.copyText).not.toHaveBeenCalled();
    copy.click();
    copy.click();
    expect(window.App.copyText).toHaveBeenCalledExactlyOnceWith(field.value, copy);
    dialog.querySelector(".close-button").click();
    expect(preview.textContent).toBe("");
    expect(copy.isConnected).toBe(false);
    rows.firstElementChild.click();
    await settled();
    expect([dialog.querySelector(".helper-foot").hidden, preview.textContent, field.readOnly]).toEqual([false, "  Keep this <b>intact</b>  ", true]);
    expect(dialog.querySelector(".helper-copy")).not.toBe(copy);
    expect(state.notes).toEqual([]);
    preview.focus();
    tell(helper(1, "done", { wakes: true }));
    expect(window.document.activeElement).toBe(field);
    expect([field.readOnly, send.disabled, dialog.querySelector(".helper-draft").hidden]).toEqual([false, false, true]);
    expect(field.value).toBe("  Keep this <b>intact</b>  ");
    send.click();
    await settled();
    tell(helper(1, "done"));
    expect(dialog.querySelector(".helper-unread").textContent).toContain("Keep this");
    expect(state.notes).toHaveLength(1);
  });

  it("keeps the typed draft when the plan limit ends the work", async () => {
    const { dialog, state, window } = working();
    await settled();
    const field = dialog.querySelector(".helper-write input");
    field.value = "Keep this";
    field.dispatchEvent(new window.Event("input"));
    dialog.querySelector(".helper-send").focus();
    state.finish({ data: { turn: { status: "failed", agent_failure: { code: "limit_reached" } } } });
    await settled();
    expect([dialog.querySelector(".helper-foot").hidden, field.value, field.readOnly]).toEqual([false, "Keep this", true]);
    expect(dialog.querySelector(".helper-send").disabled).toBe(true);
    expect(window.document.activeElement).toBe(dialog.querySelector(".helper-draft-text"));
    window.App.copyText = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const copy = dialog.querySelector(".helper-copy");
    copy.click();
    await settled();
    expect(dialog.querySelector(".helper-draft-text").textContent).toBe("Keep this");
    copy.click();
    dialog.querySelector("form").requestSubmit();
    await settled();
    expect(window.App.copyText).toHaveBeenCalledTimes(2);
    expect(state.notes).toEqual([]);
    expect(state.asked.some(path => path.endsWith("/stop"))).toBe(false);
  });

  it("keeps a message returned for editing after the last step", async () => {
    let finish;
    const { dialog, state, write, drawn, rows } = working({ back: () => new Promise(resolve => { finish = resolve; }) });
    await settled();
    write("First");
    await settled();
    drawn().items[0].change(true);
    dialog.querySelector(".helper-write input").value = "Second";
    state.finish({ data: { turn: { status: "completed", consensus: "Done." } } });
    await settled();
    finish({ status: "withdrawn" });
    await settled();
    const preview = dialog.querySelector(".helper-draft-text");
    expect(preview.textContent).toBe("First Second");
    dialog.querySelector(".close-button").click();
    rows.firstElementChild.click();
    await settled();
    expect(dialog.querySelector(".helper-write input").value).toBe("First Second");
  });

  it.each([["too_many_notes", "Too many"], ["not_possible", "cannot"], ["other", "Not sent"]])(
    "distinguishes a refused message (%s) from the end of the run and retries the same id", async (code, reason) => {
      const { state, write, drawn, dialog } = working({ notes: { http: 409, code } });
      await settled();
      write("More");
      await settled();
      expect(dialog.querySelector(".helper-unread").hidden).toBe(true);
      expect(drawn().label).toContain(reason);
      expect(drawn().items.map(item => item.text)).toEqual(["More"]);
      state.answers.notes = { status: "added" };
      drawn().hurry.run();
      await settled();
      expect(state.notes[1]).toEqual(state.notes[0]);
    });

  it("marks a message unread when the helper really was over", async () => {
    const { write, drawn, dialog } = working({ notes: { http: 409, code: "not_running" } });
    await settled();
    write("More");
    await settled();
    expect(drawn().items).toEqual([]);
    expect(dialog.querySelector(".helper-unread").textContent).toContain("More");
  });

  it("takes a message to a helper at once and follows it until the helper read it", async () => {
    const { state, write, drawn, dialog } = working();
    await settled();
    write("  Leave out December.  ");
    expect(dialog.querySelector(".helper-write input").value).toBe("");
    expect(drawn()).toMatchObject({ items: [{ text: "Leave out December.", row: false }], label: "Sending…", hurry: null });
    await settled();
    expect(state.asked.at(-1)).toBe(`POST /agent/chats/pc_${MAC}_${HEX(1)}/requests/req-1/notes`);
    expect(drawn().label).toBe("Read before the next step");
    drawn().hurry.run();
    expect(drawn().label).toBe("Sending now…");
    await settled();
    expect(state.asked.at(-1)).toBe(`POST /agent/chats/pc_${MAC}_${HEX(1)}/requests/req-1/notes/${state.notes[0].note_id}/now`);
    const [{ key }] = drawn().items;
    state.watch.deliver("activity", { kind: "progress", id: `m2/note-${state.notes[0].note_id}`, text: "Leave out December.", from_user: true }, 1);
    await settled();
    expect(drawn()).toMatchObject({ items: [], keys: { [`m2/note-${state.notes[0].note_id}`]: key } });
  });

  it("takes a message back that the helper has not read, or gives it back to be changed", async () => {
    const { window, state, write, drawn, dialog } = working({ back: { status: "withdrawn" } });
    window.App.toast = vi.fn();
    const field = dialog.querySelector(".helper-write input");
    await settled();
    write("Leave out December.");
    expect(drawn().items[0].change).toBeNull();
    await settled();
    field.value = "And the fees";
    drawn().items[0].change(true);
    expect(drawn().items[0].change).toBeNull();
    await settled();
    expect(state.asked.at(-1)).toBe(`DELETE /agent/chats/pc_${MAC}_${HEX(1)}/requests/req-1/notes/${state.notes[0].note_id}`);
    expect([drawn().items, field.value]).toEqual([[], "Leave out December. And the fees"]);
    // Read first: it stays, and nothing comes back.
    state.answers.back = { code: "note_read" };
    field.value = "";
    write("Too late");
    await settled();
    drawn().items[0].change(true);
    await settled();
    expect([drawn().items.length, field.value]).toEqual([1, ""]);
    expect(window.App.toast).toHaveBeenCalledWith({ message: "The agent already has this message." });
    // A program that does not know how offers nothing.
    state.knows = false;
    write("Another");
    await settled();
    expect(drawn().items.map(item => item.change)).toEqual([null, null]);
  });

  it("has one button: words go out, an empty field stops, and a second tap on Send never does", async () => {
    const { window, state, dialog } = working();
    await settled();
    const field = dialog.querySelector(".helper-write input"), button = dialog.querySelector(".helper-send");
    const asked = (end) => state.asked.filter((line) => line.endsWith(end)).length;
    expect(button.getAttribute("aria-label")).toBe("Stop helper");
    field.value = "Leave out December.";
    field.dispatchEvent(new window.Event("input"));
    expect(button.getAttribute("aria-label")).toBe("Send message");
    button.click();
    expect(button.getAttribute("aria-label")).toBe("Stop helper");
    button.click();
    dialog.querySelector(".helper-write").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await vi.advanceTimersByTimeAsync(700);
    expect([asked("/notes"), asked("/stop")]).toEqual([1, 0]);
    button.click();
    await settled();
    expect(asked("/stop")).toBe(1);
  });

  it("keeps words nobody sent yet with their helper", async () => {
    const { dialog, rows } = working();
    await settled();
    const field = dialog.querySelector(".helper-write input");
    field.value = "Not done typing";
    dialog.querySelector(".close-button").click();
    field.value = "";
    rows.firstElementChild.click();
    await settled();
    expect(field.value).toBe("Not done typing");
  });

  it("says it waits where the step can't be broken off", async () => {
    const { write, drawn } = working({ now: { status: "waiting" } });
    await settled();
    write("One more thing");
    await settled();
    drawn().hurry.run();
    await settled();
    expect(drawn().label).toBe("Read before the next step");
  });

  it("keeps a message the computer did not take, beside new words, and what the helper never read", async () => {
    const { state, write, dialog, drawn, rows } = working({ notes: undefined });
    await settled();
    write("Leave out December.");
    await settled();
    expect(dialog.querySelector(".helper-write input").value).toBe("");
    expect(drawn()).toMatchObject({ items: [{ text: "Leave out December." }], label: "Not sent. Is your computer on?" });
    state.answers.notes = { status: "added", id: "abc123" };
    write("And in euros.");
    await settled();
    const items = () => drawn().items.map((item) => item.text);
    expect(items()).toEqual(["Leave out December.", "And in euros."]);
    // Sent again it is the same message: it may have arrived the first time.
    drawn().hurry.run();
    await settled();
    expect(state.notes[2]).toEqual(state.notes[0]);
    expect(drawn().label).toBe("Read before the next step");
    // The window closes and opens: both still wait there.
    const reopen = async () => {
      dialog.querySelector(".close-button").click();
      rows.firstElementChild.click();
      await settled();
    };
    await reopen();
    expect(items()).toEqual(["Leave out December.", "And in euros."]);
    // The plan is used up: what went wrong and what was not read are two things.
    const turn = { client_request_id: "req-1", consensus: "", status: "failed", agent_failure: { code: "limit_reached" }, agent_activity: [] };
    state.finish({ data: { turn } });
    await settled();
    const unread = () => dialog.querySelector(".helper-unread").textContent;
    expect(dialog.querySelector(".helper-note").textContent).toContain("limit_reached");
    expect(unread()).toBe("The helper was done before it could read this: “Leave out December.\nAnd in euros.”");
    state.answers.conversation = { turns: [turn], running: null };
    await reopen();
    expect(unread()).toContain("And in euros.");
  });

  it("says of a helper whose account nobody confirmed where that is done, in its row and when it is opened", async () => {
    const turn = { client_request_id: "req-1", consensus: "", status: "failed", agent_failure: { code: "helper_account" }, agent_activity: [] };
    const { tell, dialog, rows } = working({ conversation: { turns: [turn], running: null } });
    await settled();
    tell(helper(1, "failed", { code: "helper_account" }));
    await settled();
    const words = "Account not confirmed. Open the task under Scheduled.";
    expect(rows.querySelector(".helper-words").textContent).toContain(words);
    expect(dialog.querySelector(".helper-note").textContent).toBe(words);
  });

  it("knows a message by its id when the helper read it and ended before the computer's answer came", async () => {
    let answer;
    const { window, state, write, dialog, drawn } = working({ notes: () => new Promise((resolve) => { answer = resolve; }) });
    await settled();
    write("Leave out December.");
    await settled();
    const [{ key }] = drawn().items;
    state.finish({ data: { turn: { consensus: "Done.", status: "completed", agent_activity: [{ kind: "progress", id: `m2/note-${state.notes[0].note_id}`, text: "Leave out December.", from_user: true }] } } });
    await settled();
    answer({ status: "added", id: "abc123" });
    await settled();
    expect(dialog.querySelector(".helper-unread").hidden).toBe(true);
    expect(window.App.agentActivity.renderTurn.mock.calls.at(-1)[2]).toMatchObject({ steering: { keys: { [`m2/note-${state.notes[0].note_id}`]: key } } });
  });

  it("reads a helper once at a time, and an answer that was found stays", async () => {
    const waiting = [];
    const { state, tell, dialog } = working({ conversation: () => new Promise((resolve) => waiting.push(resolve)) });
    await settled();
    expect(waiting).toHaveLength(1);
    tell(helper(1, "queued"));
    tell(helper(1, "running"));
    await settled();
    expect(waiting).toHaveLength(1);
    waiting.shift()({ turns: [{ client_request_id: "req-1", question: "Go", consensus: "312 rows" }], running: null });
    await settled();
    expect(dialog.querySelector(".helper-answer").textContent).toBe("312 rows");
    expect(waiting).toHaveLength(0);
    expect(state.watch).toBeNull();
  });

  it("draws no ring around its text when the page gave it the keys, only for whoever comes with Tab", async () => {
    const { window, dialog } = working();
    await settled();
    const body = dialog.querySelector(".helper-body");
    const press = (target, key) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
    body.blur();
    body.focus();
    expect(body.hasAttribute("data-handed")).toBe(true);
    press(body, "ArrowDown");
    expect(body.hasAttribute("data-handed")).toBe(false);
    body.blur();
    press(window.document.body, "Tab");
    body.focus();
    expect(body.hasAttribute("data-handed")).toBe(false);
  });

  it("empties and closes with the account, and sends nothing with the next one's sign-in", async () => {
    const { window, state, dialog, write } = working();
    await settled();
    state.watch.deliver("delta", { text: "Rent 1.240" }, 1);
    await settled();
    write("Private words");
    window.auth.currentUser = { uid: "two", getIdToken: async () => "other" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "two" } }));
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(dialog.querySelector(".helper-body").textContent).not.toContain("Rent");
    expect(dialog.querySelector("h2").textContent).toBe("");
    expect(state.watch.signal.aborted).toBe(true);
    const asked = state.asked.length;
    await expect(state.watch.headers()).rejects.toThrow();
    await settled();
    expect(state.asked).toHaveLength(asked);
  });

  it("lists what one of several changed in its copy, once it is over", async () => {
    const turn = { id: "t1", client_request_id: "req-1", consensus: "Done.", status: "completed" };
    const { helpers, document, window, state } = boot({ answers: { conversation: { turns: [], running: { question: "Go" } } } });
    const follow = vi.fn(async () => {});
    window.App.projectChanges = { follow, clear: vi.fn() };
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "running", { copy: true }), helper(2)]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(follow).not.toHaveBeenCalled();
    state.finish({ data: { turn } });
    await vi.advanceTimersByTimeAsync(0);
    expect(follow.mock.calls.map(([, { chat }]) => chat)).toEqual([`pc_${MAC}_${HEX(1)}`]);
    helpers.open(helpers.read([helper(2, "done")])[0], MAC);
    await vi.advanceTimersByTimeAsync(0);
    expect(follow).toHaveBeenCalledOnce();
  });

  it("shows a model of consens with its own mark, and lets it be stopped but not written to", async () => {
    const { helpers, document, state } = boot({ answers: { conversation: { turns: [], running: { question: "Check the sources" } }, stop: { status: "ok" } } });
    const rows = helpers.create();
    document.body.append(rows);
    helpers.update(rows, helpers.read([helper(1, "running", { provider: "consens", family: "gemini", label: "Gemini 3 Pro" }), helper(2)]), MAC);
    expect(rows.children[0].querySelector("i").title).toBe("gemini");
    rows.children[0].click();
    await vi.advanceTimersByTimeAsync(0);
    const dialog = document.getElementById("helperDialog");
    expect(dialog.querySelector(".helper-label").textContent).toBe("Gemini 3 Pro · consens");
    expect(dialog.querySelector(".helper-write input").hidden).toBe(true);
    const description = dialog.querySelector(".helper-body").getAttribute("aria-describedby");
    expect(document.getElementById(description)?.textContent).toContain("can’t receive messages");
    dialog.querySelector(".helper-send").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.asked.at(-1)).toMatch(/\/requests\/req-1\/stop$/);
    dialog.querySelector(".close-button").click();
    rows.children[1].click();
    expect(dialog.querySelector(".helper-write input").hidden).toBe(false);
    expect(dialog.querySelector(".helper-body").hasAttribute("aria-describedby")).toBe(false);
  });

  const HOLD = { id: "a".repeat(12), plan: true, proof: true, access: { kind: "command", command: "git push" } };
  async function asking({ unread = false, ...options }) {
    const made = boot(options);
    const rows = made.helpers.create();
    made.document.body.append(rows);
    made.helpers.update(rows, made.helpers.read([helper(1, "running", { waiting: true })]), MAC);
    rows.firstElementChild.click();
    await vi.advanceTimersByTimeAsync(0);
    const foot = made.document.querySelector(".helper-foot");
    const press = async (label) => { [...foot.querySelectorAll(".agent-hold button")].find((one) => one.textContent === label).click(); await vi.advanceTimersByTimeAsync(0); };
    if (!unread) await read();
    return { ...made, foot, press, host: foot.querySelector(".agent-hold") };
  }
  // Longer than a card takes no answer (hold-guard.js).
  const read = () => vi.advanceTimersByTimeAsync(600);
  const running = (hold) => ({ turns: [], running: { question: "Read", hold } });

  it("shows a question found on reconnect without waiting for the helper to speak again", async () => {
    const { state, host, press } = await asking({ answers: { conversation: running(null), hold: { status: "decided" } } });
    state.answers.conversation = running(HOLD);
    expect(await state.watch.recover()).toBe("running");
    expect(host.hidden).toBe(false);
    await read();
    expect(state.watch.paused()).toBe(true);
    await press("Don’t allow");
    expect(state.watch.paused()).toBe(false);
    expect(state.holds.map(({ action }) => action)).toEqual(["deny"]);
    await state.watch.recover();
    expect(host.hidden).toBe(true);
  });

  it("removes a question answered elsewhere when only the saved state comes back", async () => {
    const { state, host } = await asking({ answers: { conversation: running(HOLD) } });
    state.answers.conversation = running(null);
    await state.watch.recover();
    expect(host.hidden).toBe(true);
  });

  it("does not display a decision from another request in a helper's chat", async () => {
    const { host, state } = await asking({ answers: { conversation: running(HOLD) } });
    expect(host.hidden).toBe(false);
    state.answers.conversation = { turns: [], running: { client_request_id: "later", hold: HOLD } };
    expect(await state.watch.recover()).toBeNull();
    expect(host.hidden).toBe(true);
    const other = await asking({ answers: state.answers });
    expect(other.host.hidden).toBe(true);
  });

  it("keeps the saved question when live history catches up with an answered one", async () => {
    const { state, host, press } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    await press("Don’t allow");
    expect(host.hidden).toBe(true);
    const next = { ...HOLD, id: "c".repeat(12) };
    state.answers.conversation = running(next);
    await state.watch.recover();
    expect(host.hidden).toBe(false);
    await read();
    state.watch.deliver("hold", { hold: HOLD }, 1);
    state.watch.deliver("hold", { hold: null, id: HOLD.id }, 2);
    expect(host.hidden).toBe(false);
    await press("Allow once");
    expect(state.holds.map(one => one.id)).toEqual([HOLD.id, next.id]);
  });

  it("ignores the close event for an earlier question after reconnect", async () => {
    const { state, host } = await asking({ answers: { conversation: running(HOLD) } });
    state.watch.deliver("hold", { hold: null, id: "another" }, 2);
    expect(host.hidden).toBe(false);
    state.watch.deliver("hold", { hold: null, id: HOLD.id }, 3);
    expect(host.hidden).toBe(true);
  });

  it("keeps a resumed helper's card when the previous request recovers late", async () => {
    const { state, helpers, document, host, press } = await asking({ answers: { conversation: running(null), hold: { status: "decided" } } });
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    state.answers.conversation = () => pending;
    const recover = state.watch.recover();
    await vi.advanceTimersByTimeAsync(0);
    state.answers.conversation = running(HOLD);
    const rows = document.querySelector(".helper-row").parentElement;
    helpers.update(rows, helpers.read([helper(1, "running", { request: "again", since: new Date().toISOString() })]), MAC);
    await read();
    expect(state.watch.requestId).toBe("again");
    finish(running(null));
    await recover;
    await press("Allow once");
    expect(state.holds[0]?.url).toMatch(/requests\/again\/hold$/);
    expect(host.hidden).toBe(true);
  });

  for (const byButton of [false, true]) {
    it(`sends a follow-up typed during a pending ${byButton ? "click" : "reply"} as a note after success`, async () => {
      const pending = Promise.withResolvers();
      const { state, foot, window, press } = await asking({ answers: {
        conversation: running(HOLD), hold: () => pending.promise, notes: { status: "added" },
      } });
      const field = foot.querySelector("input");
      const type = text => { field.value = text; field.dispatchEvent(new window.Event("input")); };
      if (byButton) await press("Allow once");
      else {
        type("Yes");
        foot.querySelector("form").requestSubmit();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(state.holds).toHaveLength(1);
      type("And then blue");
      pending.resolve({ status: "decided" });
      await vi.advanceTimersByTimeAsync(0);
      foot.querySelector("form").requestSubmit();
      await vi.advanceTimersByTimeAsync(0);
      expect(state.notes.map(note => note.text)).toEqual(["And then blue"]);
      expect(state.holds).toHaveLength(1);
    });
  }

  it("keeps a draft typed during a failed decision with the question that still needs an answer", async () => {
    const pending = Promise.withResolvers();
    const { state, foot, window, press } = await asking({ answers: { conversation: running(HOLD), hold: () => pending.promise } });
    await press("Allow once");
    const field = foot.querySelector("input");
    field.value = "Only with the tests";
    field.dispatchEvent(new window.Event("input"));
    pending.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    state.watch.deliver("hold", { hold: null, id: HOLD.id }, 5);
    await read();
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect([state.notes, state.holds.length]).toEqual([[], 1]);
    expect(window.App.agentActivity.render.mock.lastCall[1].steering.items[0].text).toBe("Only with the tests");
  });

  it("a pending signature never authorizes the next run, even if it reuses a card ID", async () => {
    let allow;
    const { state, helpers, document, press, window } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    window.App.connectAccess.ready.mockImplementation(() => new Promise(resolve => { allow = resolve; }));
    await press("Allow once");
    helpers.update(document.querySelector(".helper-rows"), helpers.read([helper(1, "running", { request: "again" })]), MAC);
    await read();
    allow(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.holds).toEqual([]);
  });

  it("a late approval cannot send a reply under the next account or change its identical question", async () => {
    const { state, foot, window, document } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    const pending = Promise.withResolvers();
    window.App.connectAccess.ready.mockReturnValueOnce(pending.promise);
    const field = foot.querySelector("input");
    const submit = text => {
      field.value = text;
      field.dispatchEvent(new window.Event("input"));
      foot.querySelector("form").requestSubmit();
    };
    submit("Private reply");
    expect(window.App.connectAccess.ready).toHaveBeenCalledOnce();
    window.auth.currentUser = { uid: "two", getIdToken: async () => "other" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "two" } }));
    document.querySelector(".helper-rows").firstElementChild.click();
    await read();
    pending.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect([state.holds, state.notes, field.value]).toEqual([[], [], ""]);
    expect(foot.textContent).not.toContain("Private reply");
    submit("Second account");
    await vi.advanceTimersByTimeAsync(0);
    expect(state.holds).toEqual([expect.objectContaining({ id: HOLD.id, text: "Second account" })]);
  });

  it("a failed reply cannot be retried as a note or an answer to a later identical question", async () => {
    const { state, foot, window } = await asking({ answers: { conversation: running(HOLD) } });
    const field = foot.querySelector("input");
    field.value = "Use the branch";
    foot.querySelector("form").requestSubmit();
    field.value = "Other words";
    await vi.advanceTimersByTimeAsync(0);
    const steering = () => window.App.agentActivity.render.mock.lastCall[1].steering;
    const retry = steering().hurry;
    state.watch.deliver("hold", { hold: { ...HOLD, id: "b".repeat(12) } }, 6);
    await read();
    retry.run();
    await vi.advanceTimersByTimeAsync(0);
    expect([state.notes, state.holds.length, field.value]).toEqual([[], 1, "Other words"]);
    expect(steering().hurry).toBeNull();
    expect(steering().items[0].text).toBe("Use the branch");
  });

  it("restoring replies to two different questions never sends them together", async () => {
    const { state, foot, window } = await asking({ answers: { conversation: running(HOLD) } });
    const field = foot.querySelector("input");
    const items = () => window.App.agentActivity.render.mock.lastCall[1].steering.items;
    const type = text => { field.value = text; field.dispatchEvent(new window.Event("input")); };
    const submit = () => foot.querySelector("form").requestSubmit();
    type("Old reply");
    const next = { ...HOLD, id: "c".repeat(12) };
    state.watch.deliver("hold", { hold: next }, 6);
    await read();
    submit();
    type("New reply");
    submit();
    type("More");
    await vi.advanceTimersByTimeAsync(0);
    expect(items().map(item => item.text)).toEqual(["Old reply", "New reply"]);
    type("");
    items()[0].change(true);
    expect(field.value).toBe("Old reply");
    items()[0].change(true);
    expect(field.value).toBe("New reply");
    expect(items().map(item => item.text)).toEqual(["Old reply"]);
    state.answers.hold = { status: "decided" };
    state.holds.length = 0;
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.holds).toEqual([expect.objectContaining({ id: next.id, text: "New reply" })]);
    expect(items().map(item => item.text)).toEqual(["Old reply"]);
    expect(state.notes).toEqual([]);
  });

  it("keeps a draft with its original question when another device answers first", async () => {
    const { state, foot, window } = await asking({ answers: { conversation: running(HOLD) } });
    const field = foot.querySelector("input");
    field.value = "Only with the tests";
    field.dispatchEvent(new window.Event("input"));
    state.watch.deliver("hold", { hold: { ...HOLD, id: "c".repeat(12) } }, 6);
    await read();
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect([state.notes, state.holds, field.value]).toEqual([[], [], ""]);
    const { items, hurry } = window.App.agentActivity.render.mock.lastCall[1].steering;
    expect([items[0].text, hurry]).toEqual(["Only with the tests", null]);
    items[0].change(true);
    expect(field.value).toBe("Only with the tests");
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect([state.notes, state.holds, field.value]).toEqual([[], [], ""]);
    field.value = "New answer";
    field.dispatchEvent(new window.Event("input"));
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.holds).toEqual([expect.objectContaining({ id: "c".repeat(12), text: "New answer" })]);
  });

  it("keeps the next question usable while the previous decision is still travelling", async () => {
    const replies = [];
    const { state, host, press } = await asking({ answers: { conversation: running(HOLD), hold: () => new Promise(resolve => replies.push(resolve)) } });
    await press("Allow once");
    const next = { ...HOLD, id: "c".repeat(12) };
    state.watch.deliver("hold", { hold: next }, 3);
    await read();
    expect(host.querySelector("button").disabled).toBe(false);
    await press("Don’t allow");
    expect(state.holds.map(one => one.id)).toEqual([HOLD.id, next.id]);
    replies[0]({ code: "device_offline" });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector("button").disabled).toBe(true);
    expect(host.querySelector(".agent-hold-clock").hidden).toBe(true);
    replies[1]({ status: "decided" });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.hidden).toBe(true);
  });

  it("rechecks a helper question after sign-in, even for a refusal", async () => {
    const { state, window, host, press } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    let finish;
    window.auth.currentUser.getIdToken = () => new Promise(resolve => { finish = resolve; });
    await press("Don’t allow");
    state.watch.deliver("hold", { hold: { ...HOLD, id: "c".repeat(12) } }, 4);
    finish("verified");
    await read();
    expect(state.holds).toEqual([]);
    expect(host.querySelector("button").disabled).toBe(false);
  });

  it("puts a helper's question over the field and sends the answer to the helper's own chat", async () => {
    const { host, state, press, window, document } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    expect(host.hidden).toBe(false);
    const section = host.querySelector("section");
    expect(document.getElementById(section.getAttribute("aria-labelledby")).textContent).toBe("May Claude Opus run git push?");
    expect(document.getElementById("agentHoldTitle")).toBeNull();
    await press("Always");
    expect(window.App.connectAccess.ready).toHaveBeenCalledWith(MAC);
    expect(state.holds).toEqual([{ url: `/agent/chats/pc_${MAC}_${HEX(1)}/requests/req-1/hold`, sign: true, id: HOLD.id, revision: 0, action: "always" }]);
    expect(host.hidden).toBe(true);
    // The stream brings it once more, from before the answer, and then the next one.
    state.watch.deliver("hold", { hold: { ...HOLD } }, 5);
    await vi.advanceTimersByTimeAsync(200);
    expect(host.hidden).toBe(true);
    state.watch.deliver("hold", { hold: { id: "b".repeat(12), plan: true, proof: false, ask: "choice", request: "Which year?", choices: ["2025", "2026"] } }, 6);
    await read();
    expect(host.querySelector("h2").textContent).toBe("Which year?");
    await press("2026");
    expect(state.holds[1]).toMatchObject({ sign: false, action: "choose", choice: 1 });
    expect(host.hidden).toBe(true);
  });

  it("returns focus to the helper when another device answers the question", async () => {
    const { host, state, document } = await asking({ answers: { conversation: running(HOLD) } });
    const choice = host.querySelector("button");
    choice.focus();
    expect(document.activeElement).toBe(choice);
    state.watch.deliver("hold", { hold: null }, 5);
    expect(host.hidden).toBe(true);
    expect(host.querySelector("button")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".helper-body"));
    expect(state.holds).toEqual([]);
  });

  it("Full auto is switched on for the chat the helper works for, and that answers its question", async () => {
    const { host, state, press, window } = await asking({ answers: { conversation: running({ ...HOLD, auto: true }) } });
    const autoAt = vi.fn().mockResolvedValueOnce("Not now.").mockResolvedValueOnce("");
    window.App.connectAccess.autoAt = autoAt;
    window.App.agentChat = { openChat: () => "pc_main" };
    await press("Not again");
    expect([host.hidden, host.querySelector("button").disabled]).toEqual([false, false]);
    await press("Not again");
    expect(autoAt.mock.calls).toEqual([[MAC, "pc_main"], [MAC, "pc_main"]]);
    expect([host.hidden, state.holds]).toEqual([true, []]);
  });

  it("a click never answers another question than the one it was made under", async () => {
    const OTHER = { ...HOLD, id: "c".repeat(12), access: { kind: "command", command: "rm -rf build" } };
    const { host, state, window, document } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    const old = [...host.querySelectorAll("button")].find((one) => one.textContent === "Allow once");
    state.watch.deliver("hold", { hold: OTHER }, 5);
    expect(host.querySelector("h2").textContent, "drawn with the event, not some time after it").toBe("May Claude Opus run rm -rf build?");
    old.click();
    await read();
    const reader = { ...state, hold: OTHER, helper: { request: "r" }, redraw: vi.fn() };
    expect(await window.App.connectHold.decide(reader, "continue", {}, window.App.holdGuard.seen(HOLD))).toBe(false);
    expect([state.holds, reader.redraw.mock.calls.length, document.querySelector("#helperDialog").hasAttribute("open")]).toEqual([[], 0, true]);
  });

  it("nobody can have read a card that has just come up, so it takes no click, no Enter and no words", async () => {
    const { host, foot, state, press } = await asking({ unread: true, answers: { conversation: running(HOLD), hold: { status: "decided" } } });
    const yes = [...host.querySelectorAll("button")].find((one) => one.textContent === "Allow once");
    expect([yes.disabled, yes.getAttribute("aria-disabled")]).toEqual([false, "true"]);
    await press("Allow once");
    const enter = new yes.ownerDocument.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    expect(yes.dispatchEvent(enter)).toBe(false);
    const field = foot.querySelector("input");
    field.value = "Yes";
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect([state.holds, state.notes, field.value]).toEqual([[], [], "Yes"]);
    await read();
    expect(yes.hasAttribute("aria-disabled")).toBe(false);
    await press("Allow once");
    expect(state.holds.map(({ action }) => action)).toEqual(["continue"]);
  });

  it("a yes given while the browser was being approved never goes to what came meanwhile", async () => {
    for (const next of [{ ...HOLD, id: "c".repeat(12) }, { ...HOLD, revision: 1 }]) {
      let allow;
      const { host, state, press, window, document } = await asking({ answers: { conversation: running(HOLD), hold: { status: "decided" } } });
      window.App.connectAccess.ready.mockImplementation(() => new Promise((resolve) => { allow = resolve; }));
      await press("Allow once");
      state.watch.deliver("hold", { hold: next }, 5);
      allow(true);
      await vi.advanceTimersByTimeAsync(0);
      expect([state.holds, host.hidden]).toEqual([[], false]);
      await read();
      expect(host.querySelector("button").disabled).toBe(false);
      document.body.replaceChildren();
    }
  });

  it("an answer in words that did not arrive stands there to be sent again when the field has other words", async () => {
    let answer = null;
    const { state, foot, window, document } = await asking({ answers: { conversation: running(HOLD), hold: () => answer } });
    window.App.connectAccess.refused = () => "Allow this browser first";
    const field = foot.querySelector("input");
    field.value = "Use the branch";
    foot.querySelector("form").requestSubmit();
    field.value = "And then";
    await vi.advanceTimersByTimeAsync(0);
    expect(field.value).toBe("And then");
    const steering = () => window.App.agentActivity.render.mock.lastCall[1].steering;
    expect([steering().items.map(({ text }) => text), steering().label]).toEqual([["Use the branch"], "Allow this browser first"]);
    answer = { status: "decided" };
    steering().hurry.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.holds.at(-1)).toMatchObject({ id: HOLD.id, action: "steer", text: "Use the branch" });
    expect([steering().items, state.notes]).toEqual([[], []]);
    // Closed before the answer came.
    answer = null;
    state.watch.deliver("hold", { hold: { ...HOLD, id: "d".repeat(12) } }, 9);
    await read();
    field.value = "Only the docs";
    foot.querySelector("form").requestSubmit();
    document.querySelector("#helperDialog .close-button").click();
    await vi.advanceTimersByTimeAsync(0);
    document.querySelector(".helper-row").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(steering().items.map(({ text }) => text)).toEqual(["Only the docs"]);
  });

  it("an answer in words that did not arrive before the helper ended is not left in a field nobody sees", async () => {
    let refuse;
    const { state, foot, document } = await asking({ answers: { conversation: running(HOLD), hold: () => new Promise(resolve => { refuse = resolve; }) } });
    const field = foot.querySelector("input");
    field.value = "Use the branch";
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    state.finish({ data: { turn: { consensus: "Done.", status: "completed", agent_activity: [] } } });
    await vi.advanceTimersByTimeAsync(0);
    refuse(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(field.value).toBe("");
    expect(document.querySelector(".helper-unread").textContent).toContain("Use the branch");
  });

  it("says why a message was refused, where it is not the computer being away", async () => {
    const { foot, window } = await asking({ answers: { conversation: running(null), notes: { code: "device_unknown" } } });
    window.App.connectAccess.unproven = vi.fn((_device, code) => (code ? "Allow this browser first" : ""));
    foot.querySelector("input").value = "Hello";
    foot.querySelector("form").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect(window.App.connectAccess.unproven).toHaveBeenCalledWith(MAC, "device_unknown");
    expect(window.App.agentActivity.render.mock.lastCall[1].steering.label).toBe("Allow this browser first");
  });

  it("a no needs no approval, and what did not arrive can be answered again", async () => {
    let answer = { code: "device_offline" };
    const { host, press, window } = await asking({ answers: { conversation: running(HOLD), hold: () => answer } });
    await press("Don’t allow");
    expect(window.App.connectAccess.ready).not.toHaveBeenCalled();
    expect(host.querySelector(".agent-hold-clock").textContent).toBe("refused: device_offline");
    expect(host.querySelector("button").disabled).toBe(false);
    answer = { code: "hold_over" };
    await press("Don’t allow");
    expect(host.hidden).toBe(true);
  });

  it("an answer that came after another device's says that it did not count", async () => {
    const { host, press, window } = await asking({ answers: { conversation: running(HOLD), hold: { code: "hold_over" } } });
    window.App.showPopup = vi.fn();
    await press("Don’t allow");
    expect(host.hidden).toBe(true);
    expect(window.App.showPopup.mock.calls).toEqual([["Too late: this question was already settled."]]);
  });

  it("nothing is sent while this browser is not approved", async () => {
    const { host, state, press, window } = await asking({ answers: { conversation: running(HOLD) } });
    window.App.connectAccess.ready.mockResolvedValue(false);
    await press("Allow once");
    expect(state.holds).toEqual([]);
    expect([host.hidden, host.querySelector("button").disabled]).toEqual([false, false]);
  });

  it("words in the field answer the question, and come back when they did not arrive", async () => {
    let answer = null;
    const { host, state, foot, document } = await asking({ answers: { conversation: running(HOLD), hold: () => answer } });
    const field = foot.querySelector("input");
    expect(field.placeholder).toBe("Or answer in your own words");
    const say = async () => { field.value = "Use the branch"; foot.querySelector("form").requestSubmit(); await vi.advanceTimersByTimeAsync(0); };
    await say();
    expect(field.value).toBe("Use the branch");
    answer = { status: "decided" };
    await say();
    expect(field.value).toBe("");
    expect(state.holds.at(-1)).toMatchObject({ action: "steer", text: "Use the branch" });
    expect(state.notes).toEqual([]);
    expect([host.hidden, field.placeholder]).toEqual([true, "Write to the helper"]);
    expect(document.querySelector("#helperDialog").hasAttribute("open")).toBe(true);
  });
});
