/**
 * The cloud computer at work for a chat on the user's own computer
 * (static/js/connect-cloud.js, docs/connect.md "Der Cloud-Rechner als Helfer"):
 * a click on its row shows its screen beside the chat, what it asks stands
 * there, and the answer goes to consens alone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16), ORDER = "a".repeat(32), OTHER = "b".repeat(32);
const helper = (state = "running", more = {}) => ({ id: ORDER, request: "req-1", title: "Compare the flights", provider: "consens", family: "cloud",
  label: "Cloud computer", state, since: new Date().toISOString(), ended_at: null, step: null, gist: "", code: null, ...more });
const hold = (ask, more = {}) => ({ hold: { id: `${ask}0000001`.slice(0, 12), ask, request: `Please: ${ask}`, revision: 1, at: new Date().toISOString(), timeout_seconds: 1800, ...more } });

class FakeRFB {
  constructor() { this.listeners = {}; }
  addEventListener(name, run) { this.listeners[name] = run; }
  focus() {}
  disconnect() {}
}

function boot({ workspace = true, answer = () => ({}) } = {}) {
  const state = { watches: [], sockets: [], posts: [], card: vi.fn(), fail: false };
  const { window, document } = loadScripts(["static/js/hold-guard.js", "static/js/connect-hold.js", "static/js/connect-helpers.js", "static/js/helper-window.js", "static/js/workspace-view.js", "static/js/connect-cloud.js"], {
    body: `<div id="rows"></div>`,
    before(win) {
      win.Date = Date;
      if (workspace) win.document.body.classList.add("viewer-has-workspace");
      win.WebSocket = class {
        constructor() { this.readyState = 1; this.listeners = []; state.sockets.push(this); }
        send() {}
        close() {}
        addEventListener(name, run) { if (name === "message") this.listeners.push(run); }
        says(message) { for (const run of this.listeners) run({ data: JSON.stringify(message), stopImmediatePropagation() {} }); }
      };
      win.auth = { currentUser: { uid: "one", getIdToken: async () => "token" } };
      win.fetch = vi.fn(async (url, options = {}) => {
        if (state.fail && url.startsWith("/agent/chats/")) throw new TypeError("offline");
        const body = JSON.parse(options.body || "null");
        state.posts.push([url, body, options.headers?.Authorization]);
        const { status = 200, ...said } = answer(url, body);
        return { ok: status < 400, status, json: async () => said };
      });
      win.App = {
        t: (text, values = {}) => String(text ?? "").replace(/\{(\w+)\}/g, (_, name) => values[name]), createModelMark: () => win.document.createElement("i"), later: { load: vi.fn(async () => true) },
        connect: { PROVIDERS: { claude: { family: "Claude" } }, chatId: (device, id) => `pc_${device}_${id}` },
        connectTasks: { line: () => "Reading a page", offset: () => 0 },
        withRequestDeadline: (work) => work(new AbortController().signal), showPopup: vi.fn(),
        agentActivity: { stepWords: (item) => (item.kind === "tool" ? `Does ${item.name}` : ""), dispose() {} },
        agentLive: { sequence: () => ({ last: 0, accept: () => true }),
          watch(options) {
            const own = { options, stopped: false };
            own.finished = new Promise((resolve) => { own.finish = resolve; });
            state.watches.push(own);
            return { reconnect() {}, stop() { own.stopped = true; }, finished: own.finished };
          } },
        agentChat: { askCard(asked, { decide, save, shell }) {
          state.card(asked.ask, asked.request);
          const { card, body, title } = shell("agent-ask-card", "<svg></svg>");
          title.textContent = asked.request;
          const input = win.document.createElement("textarea");
          const button = (label, run) => Object.assign(win.document.createElement("button"), { textContent: label, onclick: run });
          const said = Object.assign(win.document.createElement("p"), { className: "agent-hold-clock", hidden: true });
          body.append(...(asked.ask === "secret" ? [input, button("Save", () => save(input))] : asked.ask === "choice" ? [button("Second", () => decide("choose", 1))] : [button("Allow", () => decide("continue"))]), said);
          return card;
        } },
      };
    },
  });
  const { App } = window;
  App.workspaceView._setLoader(async () => FakeRFB);
  const rows = App.connectHelpers.create();
  document.getElementById("rows").append(rows);
  const heard = (raw) => App.connectHelpers.update(rows, App.connectHelpers.read([raw]), MAC);
  const find = (selector) => document.querySelector(`.workspace-view ${selector}`);
  const turn = () => vi.advanceTimersByTimeAsync(0);
  const press = async (label) => { [...document.querySelectorAll(".workspace-view .agent-hold button")].find((one) => one.textContent === label).click(); await turn(); };
  return { window, document, App, state, heard, find, turn, press, rows,
    async show(raw = helper()) { heard(raw); rows.firstElementChild.click(); await turn(); state.sockets.at(-1)?.says({ state: "ready" }); await turn(); },
    async says(type, data) { state.watches.at(-1).options.deliver(type, data, 1); await turn(); } };
}

const decisions = (state) => state.posts.filter(([url]) => url.startsWith("/agent/chats/"));
const holders = (state) => state.posts.filter(([url]) => url === "/agent/workspace/control").map(([, body]) => body.holder);

describe("App.connectCloud", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("opens its screen beside the chat on the click and never before, and says there what it does", async () => {
    const { document, state, heard, show, says, find, rows } = boot();
    heard(helper("running", { waiting: true }));
    expect([document.querySelector(".workspace-view"), state.watches.length]).toEqual([null, 0]);
    expect([rows.querySelector(".helper-name").textContent, Boolean(rows.querySelector(".helper-mark .model-picker-consens-mark"))]).toEqual(["Compare the flights", true]);
    await show();
    expect(document.getElementById("helperDialog")).toBe(null);
    // It is a chat of its own at consens, under the id it has here.
    expect([state.watches[0].options.chatId, state.watches[0].options.requestId]).toEqual([ORDER, ORDER]);
    expect([find(".workspace-view-errand").hidden, find(".workspace-view-errand-title").textContent, find(".workspace-view-hint").hidden]).toEqual([false, "Compare the flights", true]);
    await says("activity", { kind: "tool", name: "browser", status: "running" });
    expect(find(".workspace-view-status").textContent).toBe("Does browser");
  });

  it("gives the browser to the person when it asks for them, and says that hand-back was its own", async () => {
    const { window, App, state, show, says, find, turn } = boot();
    const handed = [];
    window.addEventListener("consensio:workspace-handback", (event) => handed.push(event.detail?.errand));
    await show();
    await says("hold", hold("browser"));
    expect([holders(state), find(".workspace-view-turn").hidden, find(".workspace-view-turn-request").textContent]).toEqual([["user"], false, "Please: browser"]);
    // What a chat of consens says beside it changes nothing here.
    App.workspaceView.agentWaits(null);
    expect(find(".workspace-view-turn-request").textContent).toBe("Please: browser");
    find(".workspace-view-turn-button").click();
    await turn();
    expect([holders(state), handed]).toEqual([["user", "agent"], [true]]);
    // Asked once: it is not taken again for the same question.
    await says("activity", { kind: "tool", name: "browser", status: "running" });
    expect(holders(state)).toEqual(["user", "agent"]);
    await says("hold", { hold: null });
    expect(find(".workspace-view-turn").hidden).toBe(true);
    expect(decisions(state)).toEqual([]);
  });

  it("does not open a pending helper in another account", async () => {
    const { App, state, window } = boot();
    const loading = App.connectCloud.open(helper(), MAC);
    window.auth.currentUser = { uid: "other" };
    await loading;
    expect(state.watches).toHaveLength(0);
  });

  it("keeps a changed decision when the reply to its previous revision arrives", async () => {
    const { window, show, says, press, turn, find } = boot();
    await show();
    await says("hold", hold("confirm"));
    await vi.advanceTimersByTimeAsync(600);
    let resolve;
    window.fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await press("Allow");
    await says("hold", hold("confirm", { revision: 2 }));
    resolve({ ok: true });
    await turn();
    expect(find(".agent-hold").hidden).toBe(false);
  });

  it("puts any other question on a card there, answered at consens with one click", async () => {
    const { state, show, says, find, press, turn } = boot();
    await show();
    await says("hold", hold("confirm", { mcp: { hash: "h1" } }));
    expect(find(".agent-hold").hidden).toBe(false);
    // Nobody can have read it yet (hold-guard.js).
    await press("Allow");
    expect(decisions(state)).toEqual([]);
    await vi.advanceTimersByTimeAsync(600);
    await press("Allow");
    expect(decisions(state)).toEqual([[`/agent/chats/${ORDER}/requests/${ORDER}/hold`, { id: "confirm00000", action: "continue", revision: 1, mcp_hash: "h1" }, "Bearer token"]]);
    expect(find(".agent-hold").hidden).toBe(true);
    await says("hold", hold("choice"));
    await vi.advanceTimersByTimeAsync(600);
    await press("Second");
    expect(decisions(state).at(-1)[1]).toEqual({ id: "choice000000", action: "choose", revision: 1, choice: 1 });
    await turn();
  });

  it("keeps a card whose answer got lost, and lets one go that was settled elsewhere", async () => {
    let status = 200;
    const { App, state, show, says, find, press } = boot({ answer: () => (status === 200 ? {} : { status, code: "hold_over" }) });
    await show();
    await says("hold", hold("confirm"));
    await vi.advanceTimersByTimeAsync(600);
    state.fail = true;
    await press("Allow");
    expect([find(".agent-hold").hidden, find(".agent-hold-clock").textContent]).toEqual([false, "Your decision did not reach the server. Try again."]);
    state.fail = false;
    status = 409;
    await press("Allow");
    expect(find(".agent-hold").hidden).toBe(true);
    expect(App.showPopup).not.toHaveBeenCalled();
    await says("hold", hold("choice"));
    await vi.advanceTimersByTimeAsync(600);
    await press("Second");
    expect(App.showPopup).toHaveBeenCalledWith("Too late: this question was already settled.");
  });

  it("sends a key to the workspace alone", async () => {
    const { document, state, show, says, press } = boot();
    await show();
    await says("hold", hold("secret", { secret: "API_KEY" }));
    await vi.advanceTimersByTimeAsync(600);
    await press("Save");
    expect(decisions(state)).toEqual([]);
    document.querySelector(".workspace-view .agent-hold textarea").value = "sk-1";
    await press("Save");
    expect(decisions(state)).toEqual([[`/agent/chats/${ORDER}/requests/${ORDER}/secret`, { id: "secret000000", value: "sk-1" }, "Bearer token"]]);
  });

  it("forgets a cloud key on replacement, expiry or closing the workspace", async () => {
    const { App, state, show, says, find, press } = boot();
    await show();
    const card = id => hold("secret", { id, secret: "TEST_KEY" });
    await says("hold", card("aaaaaaaaaaaa"));
    await vi.advanceTimersByTimeAsync(600);
    const first = find(".agent-hold textarea");
    first.value = "synthetic-value-A";
    state.fail = true;
    await press("Save");
    expect(first.value).toBe("synthetic-value-A");
    await says("hold", card("bbbbbbbbbbbb"));
    expect(first.value).toBe("");
    const second = find(".agent-hold textarea");
    expect(second.value).toBe("");
    second.value = "synthetic-value-B";
    await says("hold", { hold: null, id: "aaaaaaaaaaaa" });
    expect(find(".agent-hold textarea")).toBe(second);
    expect(second.value).toBe("synthetic-value-B");
    await says("hold", { hold: null, id: "bbbbbbbbbbbb" });
    expect(second.value).toBe("");
    await says("hold", card("cccccccccccc"));
    const third = find(".agent-hold textarea");
    third.value = "synthetic-value-C";
    App.workspaceView.close();
    expect(third.value).toBe("");
    expect(decisions(state)).toEqual([]);
  });

  it("stays as it is when the work is over, and gives the view back to the chats of consens", async () => {
    const { document, App, state, heard, show, says, find, turn } = boot();
    await show();
    await says("hold", hold("choice"));
    state.watches[0].finish({ ok: true, data: {} });
    await turn();
    expect([find(".workspace-view-errand-state").textContent, find(".agent-hold").hidden, find(".workspace-view-errand-title").textContent]).toEqual(["Done", true, "Compare the flights"]);
    App.workspaceView.agentStep("Reading Docs");
    expect(find(".workspace-view-status").textContent).toBe("Reading Docs");
    App.workspaceView.close();
    expect(state.watches[0].options.signal.aborted).toBe(true);
    // Its row now opens its words.
    App.modalDialog = { bind() {}, open: vi.fn(), close() {} };
    App.connectReader = { open: vi.fn(() => ({ chat: "pc", helper: helper("done"), device: MAC, uid: "one", events: [], earlier: [], text: "", turn: null, load() {}, close() {} })) };
    heard(helper("done", { gist: "Lufthansa" }));
    document.querySelector(".helper-row").click();
    expect(App.modalDialog.open).toHaveBeenCalledTimes(1);
  });

  it.each([["failed", {}, "Not finished"], ["failed", { code: "cancelled" }, "Stopped"], ["done", {}, "Done"]])("hears from the user's computer that it is over: %s %o", async (state, more, says) => {
    const { heard, show, find } = boot();
    await show();
    heard(helper(state, more));
    expect(find(".workspace-view-errand-state").textContent).toBe(says);
  });

  it("follows it from the start once its turn in the line has come", async () => {
    const { state, heard, show, find, turn } = boot();
    await show(helper("queued", { request: "" }));
    expect(find(".workspace-view-errand-state").textContent).toBe("Starting…");
    expect(await state.watches[0].options.recover()).toBe("running");
    heard(helper());
    await turn();
    expect([state.watches.length, state.watches[0].stopped, find(".workspace-view-errand-state").textContent]).toEqual([2, true, ""]);
    expect(await state.watches[1].options.recover()).toBe(null);
    // The one that was let go says nothing any more.
    state.watches[0].finish(null);
    await turn();
    expect(find(".workspace-view-errand-state").textContent).toBe("");
  });

  it("shows the newest order, and nothing of an account that logged out", async () => {
    const { window, document, state, show } = boot();
    await show();
    await show({ ...helper(), id: OTHER, title: "Book the hotel" });
    expect([state.watches[0].options.signal.aborted, state.watches[1].options.chatId, document.querySelectorAll(".workspace-view .agent-hold").length]).toEqual([true, OTHER, 1]);
    window.auth.currentUser = null;
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: null } }));
    expect([state.watches[1].options.signal.aborted, document.querySelector(".workspace-view:not(.is-leaving)")]).toEqual([true, null]);
    await expect(state.watches[1].options.headers()).rejects.toThrow();
  });

  it("opens the helper's window where this page has no workspace", async () => {
    const { App, heard, document, state } = boot({ workspace: false });
    App.modalDialog = { bind() {}, open: vi.fn(), close() {} };
    App.connectReader = { open: vi.fn(() => ({ chat: "pc", helper: { ...helper(), plan: "consens" }, device: MAC, uid: "one", events: [], earlier: [], text: "", turn: null, load() {}, close() {} })) };
    App.agentActivity.render = vi.fn();
    heard(helper());
    document.querySelector(".helper-row").click();
    expect([App.modalDialog.open.mock.calls.length, state.watches.length]).toEqual([1, 0]);
    expect(document.querySelector("#helperDialog .helper-label").textContent).toBe("Cloud computer · consens");
  });
});
