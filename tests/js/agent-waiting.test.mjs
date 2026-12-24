/**
 * A message that waits to be read, taken back or changed (static/js/agent-chat.js
 * withdraw): the run or the user's computer says whether it still had it, so it
 * is either gone or read, never both and never lost.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `<textarea id="questionInput"></textarea><button id="sendButton"></button><div id="threadHistory"></div><div id="agentQueue" hidden></div>
  <div id="agentModelControls"><div class="select-wrapper agent-model-picker"><select id="agentModelDropdown"></select></div>
  <div class="select-wrapper agent-effort-control"><select id="agentReasoningEffort"></select></div><button id="agentModelsRetry" hidden></button></div>
  <section id="agentAnswer" hidden><div id="agentAnswerActivity"></div><div id="agentAnswerBody"></div><p id="agentAnswerError" hidden></p>
  <div id="agentPlanCard" hidden></div><button id="agentRecover" hidden></button></section>`;
const DEVICE = "dev_1", CHAT = "c".repeat(32), OWN = `pc_${DEVICE}_${CHAT}`;
const SENT = "consensio.sentNotes.v1";
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });

// `remove`: what the DELETE is answered with. `knows`: the program on the computer has the way.
async function boot({ own = false, knows = 1, remove = async () => json(200, { status: "withdrawn" }), post = async () => json(200, { status: "added" }) } = {}) {
  const calls = [];
  const run = {};
  ctx = loadScripts(["user-settings", "run-mode", "run-registry", "composer-drafts", "token-budget", "model-picker", "request-deadline", "connect",
    "agent-activity", "composer-quote", "line-notes", "hold-guard", "agent-chat"].map(name => `static/js/${name}.js`), {
    body: BODY,
    before(w) {
      w.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      w.auth = { currentUser: { uid: "owner", getIdToken: async () => "token" } };
      w.App = { agentAccess: { uid: "owner", allowed: true }, showPopup: vi.fn(), toast: vi.fn(), followup: { renderStoredTurns: vi.fn() }, modelPrefs: [], aiConsent: { ensure: async () => true },
        getModelOptionLabel: option => option?.textContent || "", createModelMark: () => w.document.createElement("i"), trackAppEvent: vi.fn() };
      w.injectMarkdown = (element, markdown) => { element.textContent = markdown; };
      w.acceptPersistedConsensusBookmark = vi.fn();
      w.sendQuestion = vi.fn();
      w.fetch = vi.fn(async (url, options = {}) => {
        const path = String(url), method = options.method || "GET";
        if (/\/notes(\/|$)/.test(path)) {
          calls.push([method, path, options.body ? JSON.parse(options.body) : null]);
          return method === "DELETE" ? remove(path) : post(path);
        }
        const data = path === "/agent/connect" ? { enabled: true, devices: [{ id: DEVICE, name: "Mac", platform: "macos", online: true, chats: knows,
          providers: { claude: { state: "ready", models: [{ id: "m1", label: "M1", efforts: [], default: true }], usage: [] } } }] }
          : path.endsWith("/chats") ? { chat: { id: CHAT } }
            : path === "/agent/models" ? { default_model_id: "x", models: [{ id: "x", label: "X", provider: "gemini", reasoning_efforts: ["default"] }] } : {};
        return json(200, data);
      });
      w.streamSSERequest = vi.fn((_url, _payload, _signal, handlers) => new Promise(resolve => Object.assign(run, { handlers, resolve })));
    },
  });
  const { window: w, document: d } = ctx;
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  w.App.connect.setAccess("owner", { claude: true });
  w.App.runMode.set("compare");
  w.App.runMode.set("agent");
  await vi.waitFor(() => expect(w.App.connect.status()).toBe("ready"));
  await vi.waitFor(() => expect(d.getElementById("agentModelDropdown").disabled).toBe(false));
  if (own) w.App.agentChat.choosePlan({ model_id: "plan:claude:m1", device_id: DEVICE });
  const field = d.getElementById("questionInput"), queue = d.getElementById("agentQueue");
  field.value = "Question";
  const sending = w.App.agentChat.send();
  await vi.waitFor(() => expect(run.handlers).toBeDefined());
  run.handlers.activity.receive({ version: 1, step_id: "completion:0", id: "completion:0/status", kind: "status", status: "working", text: "Working" });
  const context = w.App.runRegistry.visible();
  const say = async words => { field.value = words; await w.App.agentChat.steer(); };
  const button = (name, row = 0) => queue.querySelectorAll(".agent-queue-item")[row]?.querySelector(`.agent-queue-${name}`);
  const ended = async (more = {}) => {
    const turn = { id: "b".repeat(32), question: "Question", consensus: "Answer", mode: "Agent", execution_mode: "agent", status: "completed",
      ...(own ? { agent_settings: { device_id: DEVICE }, plan_chat: OWN } : {}), ...more };
    run.resolve({ ok: true, data: { response: "Answer", chat_id: own ? OWN : CHAT, turn_id: turn.id, turn, bookmark_meta: { id: own ? OWN : "saved" } } });
    await sending;
    await new Promise(resolve => setTimeout(resolve, 10));
  };
  const read = (id, text) => run.handlers.activity.receive({ version: 1, step_id: "completion:3", id: `completion:3/note-${id}`, kind: "progress", text, from_user: true });
  return { w, d, calls, field, queue, context, say, button, ended, read, words: () => context.metadata.queue.map(item => item.text), deletes: () => calls.filter(([method]) => method === "DELETE") };
}

describe.each([["at consens", false, CHAT], ["on the user's computer", true, CHAT]])("a waiting message %s", (_, own) => {
  it("is taken back where the run is and goes out nowhere", async () => {
    const { w, calls, queue, say, button, ended, field, deletes, context } = await boot({ own });
    await say("Also the prices");
    const id = calls[0][2].note_id;
    button("remove").click();
    button("remove")?.click();
    await vi.waitFor(() => expect(queue.hidden).toBe(true));
    expect(deletes()).toHaveLength(1);
    const chat = own ? CHAT : context.metadata.chatId;
    expect(deletes()[0][1]).toBe(`${own ? `/connect/d/${DEVICE}` : ""}/agent/chats/${chat}/requests/${encodeURIComponent(context.requestIdentity)}/notes/${id}`);
    expect(field.value).toBe("");
    expect(JSON.parse(w.localStorage.getItem(SENT))).toContainEqual([id, "withdrawn"]);
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it("comes back with its comments on changed lines as comments", async () => {
    const { w, calls, queue, say, button, field } = await boot({ own });
    const note = { path: "src/a.js", first: 3, last: 3, before: false, lines: [["+", "x"]], text: "why?" };
    w.App.lineNotes.set([note]);
    await say("Look at @src/a.js");
    expect(calls[0][2].text).toBe("Look at @src/a.js\n\nComments on changed lines:\n\n[1] src/a.js, line 3\n| +x\n↳ why?");
    expect([queue.querySelector(".agent-queue-text").textContent, w.App.lineNotes.has()]).toEqual(["Look at @src/a.js", false]);
    button("edit").click();
    await vi.waitFor(() => expect(field.value).toBe("Look at @src/a.js"));
    expect(w.App.lineNotes.list()).toEqual([note]);
  });

  it("comes back into the field to be changed, before what was typed there since", async () => {
    const { queue, say, button, field } = await boot({ own });
    await say("Also the prices");
    field.value = "New thought";
    button("edit").click();
    await vi.waitFor(() => expect(field.value).toBe("Also the prices\n\nNew thought"));
    expect(queue.hidden).toBe(true);
  });

  it("stays the agent's when it was read first: no copy comes back", async () => {
    const { w, say, button, field, ended, read, calls, words } = await boot({ own, remove: async () => json(409, { code: "note_read" }) });
    await say("Also the prices");
    button("edit").click();
    await vi.waitFor(() => expect(w.App.toast).toHaveBeenCalledWith({ message: "The agent already has this message." }));
    expect(field.value).toBe("");
    // Nothing left to press on a message that is the agent's.
    expect([button("edit"), button("remove")]).toEqual([null, null]);
    read(calls[0][2].note_id, "Also the prices");
    expect(words()).toEqual([]);
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(field.value).toBe("");
  });

  it("waits on when nobody answers, and says so", async () => {
    const { w, say, button, queue, words } = await boot({ own, remove: async () => { throw new TypeError("offline"); } });
    await say("Also the prices");
    button("remove").click();
    await vi.waitFor(() => expect(w.App.toast).toHaveBeenCalledWith({ message: "The message couldn’t be taken back. Try again.", tone: "error" }));
    expect(words()).toEqual(["Also the prices"]);
    expect(queue.querySelector(".agent-queue-item").dataset.state).toBe("waiting");
  });

  it("is decided before anything goes out when the response ends meanwhile", async () => {
    let answer;
    const { w, say, button, ended, field } = await boot({ own, remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Also the prices");
    button("edit").click();
    await vi.waitFor(() => expect(answer).toBeDefined());
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(field.value).toBe("");
    answer(json(200, { status: "withdrawn" }));
    await vi.waitFor(() => expect(field.value).toBe("Also the prices"));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(field.value).toBe("Also the prices");
  });
});

describe("a message that waits for the end", () => {
  it("leaves without a request when the run never had it", async () => {
    const { say, button, deletes, field, queue } = await boot({ post: async () => json(409, { code: "not_running" }) });
    await say("Afterwards");
    expect(queue.querySelector(".agent-queue-state").textContent).toBe("Sends after this response");
    button("edit").click();
    expect(field.value).toBe("Afterwards");
    expect(deletes()).toEqual([]);
  });

  it.each([["cut", async () => { throw new TypeError("cut"); }], ["away", async () => json(503, { code: "device_offline" })]])(
    "is asked for at the user's computer when the line broke: %s", async (_, post) => {
      const { say, button, deletes, w, field } = await boot({ own: true, post, remove: async () => json(409, { code: "note_read" }) });
      await say("Did it arrive?");
      button("edit").click();
      await vi.waitFor(() => expect(w.App.toast).toHaveBeenCalledWith({ message: "The agent already has this message." }));
      expect(deletes()).toHaveLength(1);
      expect(field.value).toBe("");
    });

  it("cannot be taken back where the program is too old to say whether it was read", async () => {
    const { say, button, words } = await boot({ own: true, knows: false, post: async () => json(503, { code: "device_offline" }) });
    await say("Did it arrive?");
    expect([button("edit"), button("remove")]).toEqual([null, null]);
    expect(words()).toEqual(["Did it arrive?"]);
  });

  it("stays one that may have arrived for a page that is loaded anew, also while it is still on its way", async () => {
    let answer;
    const { say, w } = await boot({ own: true, knows: false, post: () => new Promise(resolve => { answer = resolve; }) });
    const kept = () => JSON.parse(w.sessionStorage.getItem("agent_pending_runs_owner"))[0].queue[0];
    const saying = say("Maybe there");
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(kept()).toMatchObject({ text: "Maybe there", unsure: true });
    answer(json(503, { code: "device_offline" }));
    await saying;
    expect(kept()).toMatchObject({ state: "queued", unsure: true });
  });

  it("says after a reload that it waits, not that the user takes it back", async () => {
    const { w, d, context } = await boot({ own: true });
    // As restoreQueue brings it back, before it is sent into the run once more.
    context.metadata.queue = [{ key: 9, text: "Later", state: "queued", noteId: "note-9", unsure: true }];
    w.App.agentChat.project(context);
    const shown = d.getElementById("agentAnswerActivity").textContent;
    expect(shown).toContain("Later");
    expect(shown).toContain("Sends after this response");
    expect(shown).not.toContain("Taking it back");
  });

  it("is asked for at the run when nobody knows whether it arrived", async () => {
    const { say, button, deletes, w, field } = await boot({ post: async () => { throw new TypeError("cut"); }, remove: async () => json(409, { code: "note_read" }) });
    await say("Did it arrive?");
    button("edit").click();
    await vi.waitFor(() => expect(w.App.toast).toHaveBeenCalled());
    expect(deletes()).toHaveLength(1);
    expect(field.value).toBe("");
  });

  it("goes out again by itself, the same message, as soon as the line is back", async () => {
    let cut = true;
    const { say, calls, queue } = await boot({ post: async () => { if (cut) throw new TypeError("cut"); return json(200, { status: "added" }); } });
    await say("Did it arrive?");
    expect(queue.querySelector(".agent-queue-state").textContent).toBe("Goes out as soon as the connection is back");
    cut = false;
    await vi.waitFor(() => expect(queue.querySelector(".agent-queue-state").textContent).toBe("Read before the next step"), { timeout: 5000 });
    const sent = calls.filter(([method]) => method === "POST").map(([, , body]) => body);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("goes out again also when the timer is up before the clock is", async () => {
    let cut = true;
    const { w, say, calls } = await boot({ post: async () => { if (cut) throw new TypeError("cut"); return json(200, { status: "added" }); } });
    const now = w.Date.now();
    w.Date.now = () => now;
    await say("Did it arrive?");
    cut = false;
    await vi.waitFor(() => expect(calls.filter(([method]) => method === "POST")).toHaveLength(2), { timeout: 5000 });
  });

  it("says what it waits for once that takes more than a moment", async () => {
    const { w, context, say, queue } = await boot();
    const label = () => queue.querySelector(".agent-queue-state").textContent;
    context.metadata.agentActivity.push({ kind: "tool", id: "one", name: "vm_exec", status: "running" });
    await say("Also the prices");
    expect(label()).toBe("Read before the next step");
    context.metadata.queue[0].waits -= 5000;
    w.App.runRegistry.update(context.runId, () => {});
    await say("And the dates");
    expect(label()).toBe("Waits for the running command");
  });

  it("takes one of several and leaves the others", async () => {
    const { say, button, words, w, ended, field } = await boot();
    await say("One");
    await say("Two");
    button("remove").click();
    await vi.waitFor(() => expect(words()).toEqual(["Two"]));
    await ended();
    await vi.waitFor(() => expect(w.sendQuestion).toHaveBeenCalledTimes(1));
    expect(field.value).toBe("Two");
  });

  it("does not go out from a second tab that still has it", async () => {
    const { w, say, calls, ended, field } = await boot();
    await say("Also the prices");
    w.localStorage.setItem(SENT, JSON.stringify([[calls[0][2].note_id, "withdrawn"]]));
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(field.value).toBe("");
  });

  it("says nothing and gives nothing back after another account signed in", async () => {
    let answer;
    const { w, say, button, field } = await boot({ remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Private");
    button("edit").click();
    await vi.waitFor(() => expect(answer).toBeDefined());
    w.auth.currentUser = { uid: "other", getIdToken: async () => "other" };
    w.App.runRegistry.clearAll("logout");
    answer(json(200, { status: "withdrawn" }));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(field.value).toBe("");
    expect(w.App.toast).not.toHaveBeenCalled();
  });
});

it("offers nothing where the program on the computer is older", async () => {
  const { say, queue, button } = await boot({ own: true, knows: 0 });
  await say("Also the prices");
  expect(queue.querySelector(".agent-queue-state").textContent).toBe("Read before the next step");
  expect([button("edit"), button("remove")]).toEqual([null, null]);
});
